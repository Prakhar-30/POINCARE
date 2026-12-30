-- ============================================================================
-- Migration 010: the database reads the chain itself (existing testnet project)
--
-- Run in the Supabase SQL editor after migration_009, together with deploying the `indexer`,
-- `explain` and `dca-keeper` functions and the matching site, then run cron.sql.
-- A NEW project (Base mainnet) does not need this file or the ones before it: run baseline.sql.
--
-- What changes: swaps, liquidity and samples are copied from the hook's events once a minute, so
-- nothing on the site can be made up by a caller and the public `record` function goes away. The
-- wallets table stops being readable. No row is deleted.
-- ============================================================================
begin;

-- one transaction can hold several swaps, so a row is one event (older rows keep log_index 0)
alter table public.swaps     add column if not exists log_index integer not null default 0;
alter table public.lp_events add column if not exists log_index integer not null default 0;
alter table public.lp_events add column if not exists block_number bigint;
alter table public.swaps     drop constraint if exists swaps_tx_hash_key;
alter table public.lp_events drop constraint if exists lp_events_tx_hash_key;
alter table public.swaps     add constraint swaps_event_key     unique (tx_hash, log_index);
alter table public.lp_events add constraint lp_events_event_key unique (tx_hash, log_index);
create index if not exists wallets_first_seen_idx on public.wallets (first_seen);

drop view if exists public.v_wallet_totals;
drop view if exists public.v_pool_totals;
drop view if exists public.v_pool_totals_by_hook;
do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- ---- server-side helpers (service role only) --------------------------------------------------

-- Where the indexer resumes, per contract.
create table if not exists public.index_cursor (
  contract   text primary key,
  last_block bigint not null,
  updated_at timestamptz not null default now()
);

-- Usage counters and run locks. Small: one row per slot or lease name.
create table if not exists public.usage_slots (
  slot         text primary key,
  window_start timestamptz not null default now(),
  used         integer not null default 0
);
create table if not exists public.leases (
  lease      text primary key,
  held_until timestamptz not null
);

-- True while `slot` has been taken at most `max_uses` times in the current window. One atomic
-- statement, so parallel callers cannot all slip through.
create or replace function public.take_slot(slot text, max_uses integer, window_sec integer)
returns boolean language sql security definer set search_path = '' as $$
  insert into public.usage_slots as u (slot, window_start, used) values (take_slot.slot, now(), 1)
  on conflict (slot) do update set
    window_start = case when u.window_start < now() - make_interval(secs => window_sec) then now() else u.window_start end,
    used         = case when u.window_start < now() - make_interval(secs => window_sec) then 1 else least(u.used, max_uses) + 1 end
  returning used <= max_uses;
$$;

-- True if nobody holds `lease`; then it is ours for `seconds`, so two runs never overlap.
create or replace function public.try_lease(lease text, seconds integer)
returns boolean language sql security definer set search_path = '' as $$
  with taken as (
    insert into public.leases as l (lease, held_until) values (try_lease.lease, now() + make_interval(secs => seconds))
    on conflict (lease) do update set held_until = excluded.held_until where l.held_until < now()
    returning 1)
  select exists (select 1 from taken);
$$;

-- ---- daily totals -----------------------------------------------------------------------------
-- The site polls totals every few seconds per visitor, so they are added up once by the indexer
-- instead of over every swap on every read.
create table if not exists public.pool_daily (
  hook        text    not null,
  day         date    not null,             -- UTC
  volume      numeric not null,
  kept        numeric not null,             -- what the trend spread kept for LPs, USDC
  swaps       bigint  not null,
  paid_volume numeric not null,             -- volume that paid the spread
  primary key (hook, day)
);

create or replace function public.refresh_pool_daily(for_hook text, from_day date)
returns void language sql security definer set search_path = '' as $$
  insert into public.pool_daily (hook, day, volume, kept, swaps, paid_volume)
  select hook, (ts at time zone 'utc')::date, sum(notional_usdc), sum(lvr_captured_usdc), count(*), coalesce(sum(notional_usdc) filter (where with_trend), 0)
  from public.swaps where hook = for_hook and ts >= from_day::timestamp at time zone 'utc'
  group by 1, 2
  on conflict (hook, day) do update set volume = excluded.volume, kept = excluded.kept, swaps = excluded.swaps, paid_volume = excluded.paid_volume;
$$;

create or replace view public.v_pool_totals_by_hook with (security_invoker = true) as
select d.hook, sum(d.kept)::numeric as lvr_avoided, sum(d.volume)::numeric as volume_usdc, sum(d.swaps)::bigint as swap_count,
  coalesce((select sum(s.notional_usdc) from public.swaps s where s.hook = d.hook and s.ts > now() - interval '24 hours'), 0)::numeric as volume_24h,
  sum(d.paid_volume)::numeric as paid_volume
from public.pool_daily d group by d.hook;

-- ---- visitors ---------------------------------------------------------------------------------
-- `wallets` holds every address that ever connected, trades or not, so nobody can list it: the
-- site gets counts, and one wallet's own row by its address.
create or replace function public.touch_wallet(addr text)
returns void language plpgsql security definer set search_path = '' as $$
declare a text := lower(addr);
begin
  if a is null or a !~ '^0x[0-9a-f]{40}$' then
    raise exception 'touch_wallet: not an address' using errcode = '22023';
  end if;
  update public.wallets set last_seen = now(), visit_count = visit_count + 1
  where address = a and last_seen < now() - interval '30 minutes';
  if found or exists (select 1 from public.wallets where address = a) then return; end if;
  -- new addresses cost nothing to make up, so a flood of them stops here
  if public.take_slot('new-wallets', 60, 60) then
    insert into public.wallets (address) values (a) on conflict do nothing;
  end if;
end $$;

create or replace function public.wallet_totals()
returns table (total_wallets integer, new_7d integer, returning_wallets integer, active_24h integer)
language sql stable security definer set search_path = '' as $$
  select count(*)::int, count(*) filter (where first_seen > now() - interval '7 days')::int,
    count(*) filter (where visit_count > 1)::int, count(*) filter (where last_seen > now() - interval '24 hours')::int
  from public.wallets;
$$;

create or replace function public.wallet_profile(addr text)
returns table (address text, first_seen timestamptz, last_seen timestamptz, visit_count integer)
language sql stable security definer set search_path = '' as $$
  select w.address, w.first_seen, w.last_seen, w.visit_count from public.wallets w where w.address = lower(addr);
$$;

-- ---- who may do what --------------------------------------------------------------------------
-- Row security on every table, a read policy only where the site reads, and grants spelled out:
-- new Supabase projects no longer grant anything by default. Only the service role writes.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  foreach t in array array['swaps', 'lp_events', 'detector_samples', 'ai_notes', 'pool_daily', 'dca_orders', 'dca_fills'] loop
    execute format('drop policy if exists "public read" on public.%I', t);
    execute format('create policy "public read" on public.%I for select using (true)', t);
  end loop;
end $$;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant select on public.swaps, public.lp_events, public.detector_samples, public.ai_notes, public.pool_daily,
  public.dca_orders, public.dca_fills, public.v_pool_totals_by_hook to anon, authenticated;
grant execute on function public.touch_wallet(text), public.wallet_totals(), public.wallet_profile(text) to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;

-- ---- carry the existing history over ----------------------------------------------------------
insert into public.index_cursor (contract, last_block) select dca, last_block from public.dca_index_cursor on conflict do nothing;
-- the pool resumes a minute past the newest recorded swap: earlier rows are the replayed market
-- history, whose dates the chain does not know
insert into public.index_cursor (contract, last_block)
  select hook, max(block_number) + 60 from public.swaps where hook is not null and block_number is not null group by hook on conflict do nothing;
select public.refresh_pool_daily(h, '2000-01-01') from (select distinct hook as h from public.swaps where hook is not null) x;

commit;
