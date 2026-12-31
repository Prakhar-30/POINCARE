-- ============================================================================
-- Migration 012 (testnet project): hardening from the Dec 30 infrastructure simulations.
-- The Base project gets all of this from baseline.sql. Run after 011, before deploying functions
-- built from this commit (they call release_lease and advance_cursor).
--
--  - try_lease clamps its duration; release_lease frees it when the run that holds it ends
--  - advance_cursor keeps the indexer cursor monotonic across overlapping runs
--  - refresh_pool_daily recomputes days from scratch (a reorged-out swap no longer lingers)
--  - touch_wallet: on-chain wallets always count; a spent budget stops before writing
--  - wallet_profile returns whole days only
--  - sequences closed to the public key; 2 s statement timeout for anon and authenticated
-- ============================================================================
begin;

alter table public.leases add column holder uuid;
drop function public.try_lease(text, integer);
create function public.try_lease(lease text, seconds integer, holder uuid default null)
returns boolean language sql security definer set search_path = '' as $$
  with taken as (
    insert into public.leases as l (lease, held_until, holder)
    values (try_lease.lease, now() + make_interval(secs => least(greatest(seconds, 1), 600)), try_lease.holder)
    on conflict (lease) do update set held_until = excluded.held_until, holder = excluded.holder where l.held_until < now()
    returning 1)
  select exists (select 1 from taken);
$$;

create function public.release_lease(lease text, holder uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.leases l where l.lease = release_lease.lease and l.holder = release_lease.holder;
$$;

create function public.advance_cursor(contract text, block bigint)
returns void language sql security definer set search_path = '' as $$
  insert into public.index_cursor as c (contract, last_block) values (advance_cursor.contract, block)
  on conflict (contract) do update set last_block = greatest(c.last_block, excluded.last_block), updated_at = now();
$$;

create or replace function public.refresh_pool_daily(for_hook text, from_day date)
returns void language sql security definer set search_path = '' as $$
  -- recompute from scratch: a day that lost swaps to a reorg is corrected or removed
  delete from public.pool_daily where hook = for_hook and day >= from_day;
  insert into public.pool_daily (hook, day, volume, kept, swaps, paid_volume)
  select hook, (ts at time zone 'utc')::date, sum(notional_usdc), sum(lvr_captured_usdc), count(*), coalesce(sum(notional_usdc) filter (where with_trend), 0)
  from public.swaps where hook = for_hook and ts >= from_day::timestamp at time zone 'utc'
  group by 1, 2
  on conflict (hook, day) do update set volume = excluded.volume, kept = excluded.kept, swaps = excluded.swaps, paid_volume = excluded.paid_volume;
$$;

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
  -- a wallet seen on chain is real: never dropped by the flood budget
  if exists (select 1 from public.swaps where trader = a) or exists (select 1 from public.lp_events where wallet = a)
     or exists (select 1 from public.dca_orders where owner = a) then
    insert into public.wallets (address) values (a) on conflict do nothing;
    return;
  end if;
  -- budget already spent this window: stop without writing, so a flood cannot hammer one row
  if exists (select 1 from public.usage_slots where slot = 'new-wallets' and used >= 60
             and window_start >= now() - interval '60 seconds') then return; end if;
  -- new addresses cost nothing to make up, so a flood of them stops here
  if public.take_slot('new-wallets', 60, 60) then
    insert into public.wallets (address) values (a) on conflict do nothing;
  end if;
end $$;

create or replace function public.wallet_profile(addr text)
returns table (address text, first_seen timestamptz, last_seen timestamptz, visit_count integer)
language sql stable security definer set search_path = '' as $$
  -- whole days only: anyone can look up a public trader's address, so no visit times to the minute
  select w.address, date_trunc('day', w.first_seen), date_trunc('day', w.last_seen), w.visit_count
  from public.wallets w where w.address = lower(addr);
$$;

create index if not exists swaps_trader_idx on public.swaps (trader);

revoke all on function public.try_lease(text, integer, uuid), public.release_lease(text, uuid), public.advance_cursor(text, bigint) from public, anon, authenticated;
grant execute on function public.try_lease(text, integer, uuid), public.release_lease(text, uuid), public.advance_cursor(text, bigint) to service_role;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter role anon set statement_timeout = '2s';
alter role authenticated set statement_timeout = '2s';

commit;
