-- ============================================================================
-- Poincaré database, complete: run once on a NEW Supabase project (Base mainnet)
--
-- Dashboard -> SQL -> New query -> paste -> Run, then cron.sql. One project serves one network,
-- so mainnet and testnet share no table, key or function. scripts/test-schema.sh checks that this
-- file and the testnet's migrations end in the same schema.
-- ============================================================================
begin;

-- ---- the pool ---------------------------------------------------------------------------------

create table public.wallets (
  address     text primary key constraint wallets_address_fmt check (address ~ '^0x[0-9a-f]{40}$'),
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  visit_count integer not null default 1
);
create index wallets_first_seen_idx on public.wallets (first_seen);

create table public.swaps (
  id                bigint generated always as identity primary key,
  tx_hash           text not null,
  log_index         integer not null default 0,
  block_number      bigint,
  ts                timestamptz not null default now(),
  hook              text,
  trader            text not null,
  zero_for_one      boolean not null,              -- input is currency0; read `side` instead
  side              text not null,
  amount_in         numeric not null,              -- token units, not wei
  amount_out        numeric not null,
  price             numeric not null,              -- USDC per WETH
  notional_usdc     numeric not null,
  kappa             numeric not null default 0,
  trend             text not null default 'none',
  spread_frac       numeric not null default 0,
  with_trend        boolean not null default false,
  lvr_captured_usdc numeric not null default 0,    -- what the spread kept for LPs
  constraint swaps_event_key    unique (tx_hash, log_index),
  constraint swaps_tx_hash_fmt  check (tx_hash ~ '^0x[0-9a-fA-F]{64}$'),
  constraint swaps_trader_fmt   check (trader ~ '^0x[0-9a-f]{40}$'),
  constraint swaps_hook_fmt     check (hook is null or hook ~ '^0x[0-9a-f]{40}$'),
  constraint swaps_side_enum    check (side in ('buy_weth', 'sell_weth')),
  constraint swaps_trend_enum   check (trend in ('none', 'up', 'down')),
  constraint swaps_amounts_pos  check (amount_in >= 0 and amount_out >= 0 and price >= 0),
  constraint swaps_notional_rng check (notional_usdc >= 0 and notional_usdc < 1e12),
  constraint swaps_kappa_rng    check (kappa >= 0 and kappa <= 1 and spread_frac >= 0 and spread_frac <= 1),
  constraint swaps_lvr_rng      check (lvr_captured_usdc >= 0 and lvr_captured_usdc <= notional_usdc),
  constraint swaps_block_pos    check (block_number is null or block_number > 0)
);
create index swaps_hook_ts_idx        on public.swaps (hook, ts desc);
create index swaps_hook_trader_ts_idx on public.swaps (hook, trader, ts desc);
create index swaps_trader_idx         on public.swaps (trader);

create table public.lp_events (
  id           bigint generated always as identity primary key,
  tx_hash      text not null,
  log_index    integer not null default 0,
  block_number bigint,
  ts           timestamptz not null default now(),
  hook         text,
  wallet       text not null,
  kind         text not null,
  shares       numeric not null default 0,
  amount0      numeric not null default 0,         -- USDC
  amount1      numeric not null default 0,         -- WETH
  value_usdc   numeric not null default 0,
  constraint lp_events_event_key unique (tx_hash, log_index),
  constraint lp_tx_hash_fmt check (tx_hash ~ '^0x[0-9a-fA-F]{64}$'),
  constraint lp_wallet_fmt  check (wallet ~ '^0x[0-9a-f]{40}$'),
  constraint lp_hook_fmt    check (hook is null or hook ~ '^0x[0-9a-f]{40}$'),
  constraint lp_kind_enum   check (kind in ('add', 'remove')),
  constraint lp_amounts_pos check (shares >= 0 and amount0 >= 0 and amount1 >= 0 and value_usdc >= 0 and value_usdc < 1e12)
);
create index lp_events_hook_wallet_ts_idx on public.lp_events (hook, wallet, ts desc);

create table public.detector_samples (
  id           bigint generated always as identity primary key,
  hook         text not null,
  block_number bigint not null,
  ts           timestamptz not null default now(),
  price        numeric not null,                   -- USDC per WETH
  r            numeric not null default 0,
  s_pos        numeric not null default 0,
  s_neg        numeric not null default 0,
  d            numeric not null default 0,
  sigma        numeric not null default 0,
  kappa        numeric not null default 0,
  trend        text not null default 'none',
  fee          numeric not null default 0,
  unique (hook, block_number),
  constraint ds_hook_fmt   check (hook ~ '^0x[0-9a-f]{40}$'),
  constraint ds_block_pos  check (block_number > 0),
  constraint ds_trend_enum check (trend in ('none', 'up', 'down')),
  constraint ds_ranges     check (price >= 0 and d >= 0 and d <= 1 and kappa >= 0 and kappa <= 1 and sigma >= 0 and fee >= 0)
);

create table public.ai_notes (
  id         bigint generated always as identity primary key,
  hook       text not null,
  kind       text not null,
  cache_key  text not null,
  model      text,
  body       text not null,
  created_at timestamptz not null default now(),
  unique (hook, kind, cache_key)
);
create index ai_notes_lookup_idx on public.ai_notes (hook, kind, created_at desc);

-- ---- DCA orders -------------------------------------------------------------------------------

create table public.dca_orders (
  dca            text    not null,             -- PoincareDCA address, lowercase
  order_id       bigint  not null,
  owner          text    not null,             -- lowercase
  recipient      text    not null,
  side           text    not null check (side in ('buy', 'sell')),
  status         text    not null check (status in ('open', 'completed', 'refunded', 'cancelled')),
  paused         boolean not null default false,
  amount_in      numeric not null,             -- deposited, input token (USDC to buy, WETH to sell)
  spent          numeric not null,             -- swapped so far
  remaining      numeric not null,
  refunded       numeric not null default 0,
  amount_out     numeric not null,             -- delivered to the recipient
  fills          integer not null,
  slices         integer not null,             -- planned fills (lifetime, after edits)
  interval_sec   integer not null,
  start_time     timestamptz not null,
  deadline       timestamptz not null,
  max_spread_bps integer not null,
  pause_on_trend boolean not null,
  catch_up       boolean not null,
  created_block  bigint,
  updated_block  bigint  not null,
  updated_at     timestamptz not null default now(),
  primary key (dca, order_id)
);
create index dca_orders_owner_idx on public.dca_orders (owner, order_id desc);

create table public.dca_fills (
  id           bigint generated always as identity primary key,
  dca          text    not null,
  order_id     bigint  not null,
  owner        text    not null,
  side         text    not null check (side in ('buy', 'sell')),
  slot         integer not null,
  amount_in    numeric not null,
  amount_out   numeric not null,
  price        numeric not null,               -- USDC per WETH at execution
  spread_bps   integer not null,               -- trend spread this fill paid
  block_number bigint  not null,
  ts           timestamptz not null,
  tx_hash      text    not null,
  log_index    integer not null,
  unique (tx_hash, log_index)
);
create index dca_fills_owner_idx on public.dca_fills (owner, ts desc);
create index dca_fills_order_idx on public.dca_fills (dca, order_id);

-- ---- launch pools -------------------------------------------------------------------------------
-- Trades in the pools of launched tokens. Amounts are base units, positive paid in and negative paid
-- out: the site reads each token's decimals from the token itself.
create table public.launch_swaps (
  id           bigint generated always as identity primary key,
  tx_hash      text not null,
  log_index    integer not null,
  block_number bigint not null,
  ts           timestamptz not null,
  factory      text not null,
  hook         text not null,
  amount0      numeric not null,
  amount1      numeric not null,
  reserve0     numeric not null,                   -- what the pool held after the trade's block: its price
  reserve1     numeric not null,
  constraint launch_swaps_event_key   unique (tx_hash, log_index),
  constraint launch_swaps_tx_hash_fmt check (tx_hash ~ '^0x[0-9a-f]{64}$'),
  constraint launch_swaps_hook_fmt    check (hook ~ '^0x[0-9a-f]{40}$' and factory ~ '^0x[0-9a-f]{40}$'),
  constraint launch_swaps_amounts     check (amount0 * amount1 < 0 and reserve0 >= 0 and reserve1 >= 0),
  constraint launch_swaps_block_pos   check (block_number > 0)
);
create index launch_swaps_hook_ts_idx       on public.launch_swaps (hook, ts desc, log_index desc);
create index launch_swaps_factory_block_idx on public.launch_swaps (factory, block_number);

-- The last 24 hours of each launch pool that traded in them, and the trade they are measured from:
-- the last one before, or the pool's first.
create view public.v_launch_day with (security_invoker = true) as
select d.hook, d.volume0, d.volume1, d.swaps, o.reserve0 as open0, o.reserve1 as open1
from (select s.hook, sum(abs(s.amount0)) as volume0, sum(abs(s.amount1)) as volume1, count(*) as swaps
      from public.launch_swaps s where s.ts > now() - interval '24 hours' group by s.hook) d
cross join lateral (
  (select 1 as pick, b.reserve0, b.reserve1 from public.launch_swaps b
    where b.hook = d.hook and b.ts <= now() - interval '24 hours' order by b.ts desc, b.log_index desc limit 1)
  union all
  (select 2, f.reserve0, f.reserve1 from public.launch_swaps f where f.hook = d.hook order by f.ts, f.log_index limit 1)
  order by pick limit 1) o;

-- ---- server-side helpers (service role only) --------------------------------------------------

-- Which network this project serves. One row; the scheduled jobs and the report refuse to write
-- unless it matches their POINCARE_NETWORK, so a function pointed at the wrong project stops.
create table public.network (
  only_row boolean primary key default true constraint network_one_row check (only_row),
  name     text not null constraint network_name_enum check (name in ('base', 'unichain-sepolia'))
);
insert into public.network (name) values ('base');

-- Where the indexer resumes, per contract.
create table public.index_cursor (
  contract   text primary key,
  last_block bigint not null,
  updated_at timestamptz not null default now()
);

-- Usage counters and run locks. Small: one row per slot or lease name.
create table public.usage_slots (
  slot         text primary key,
  window_start timestamptz not null default now(),
  used         integer not null default 0
);
create table public.leases (
  lease      text primary key,
  held_until timestamptz not null,
  holder     uuid
);

-- True while `slot` has been taken at most `max_uses` times in the current window. One atomic
-- statement, so parallel callers cannot all slip through.
create function public.take_slot(slot text, max_uses integer, window_sec integer)
returns boolean language sql security definer set search_path = '' as $$
  insert into public.usage_slots as u (slot, window_start, used) values (take_slot.slot, now(), 1)
  on conflict (slot) do update set
    window_start = case when u.window_start < now() - make_interval(secs => window_sec) then now() else u.window_start end,
    used         = case when u.window_start < now() - make_interval(secs => window_sec) then 1 else least(u.used, max_uses) + 1 end
  returning used <= max_uses;
$$;

-- True if nobody holds `lease`; then it is ours for `seconds`, so two runs never overlap.
create function public.try_lease(lease text, seconds integer, holder uuid default null)
returns boolean language sql security definer set search_path = '' as $$
  with taken as (
    insert into public.leases as l (lease, held_until, holder)
    values (try_lease.lease, now() + make_interval(secs => least(greatest(seconds, 1), 600)), try_lease.holder)
    on conflict (lease) do update set held_until = excluded.held_until, holder = excluded.holder where l.held_until < now()
    returning 1)
  select exists (select 1 from taken);
$$;

-- Frees a run's lease when it ends, so a retry right after a failure is not skipped. Only the run
-- that holds it can: one that outlived its lease must not free the next run's.
create function public.release_lease(lease text, holder uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.leases l where l.lease = release_lease.lease and l.holder = release_lease.holder;
$$;

-- The indexer's cursor only moves forward, whatever order overlapping runs finish in.
create function public.advance_cursor(contract text, block bigint)
returns void language sql security definer set search_path = '' as $$
  insert into public.index_cursor as c (contract, last_block) values (advance_cursor.contract, block)
  on conflict (contract) do update set last_block = greatest(c.last_block, excluded.last_block), updated_at = now();
$$;

-- ---- daily totals -----------------------------------------------------------------------------
-- The site polls totals every few seconds per visitor, so they are added up once by the indexer
-- instead of over every swap on every read.
create table public.pool_daily (
  hook        text    not null,
  day         date    not null,             -- UTC
  volume      numeric not null,
  kept        numeric not null,             -- what the trend spread kept for LPs, USDC
  swaps       bigint  not null,
  paid_volume numeric not null,             -- volume that paid the spread
  primary key (hook, day)
);

create function public.refresh_pool_daily(for_hook text, from_day date)
returns void language sql security definer set search_path = '' as $$
  -- recompute from scratch: a day that lost swaps to a reorg is corrected or removed
  delete from public.pool_daily where hook = for_hook and day >= from_day;
  insert into public.pool_daily (hook, day, volume, kept, swaps, paid_volume)
  select hook, (ts at time zone 'utc')::date, sum(notional_usdc), sum(lvr_captured_usdc), count(*), coalesce(sum(notional_usdc) filter (where with_trend), 0)
  from public.swaps where hook = for_hook and ts >= from_day::timestamp at time zone 'utc'
  group by 1, 2
  on conflict (hook, day) do update set volume = excluded.volume, kept = excluded.kept, swaps = excluded.swaps, paid_volume = excluded.paid_volume;
$$;

create view public.v_pool_totals_by_hook with (security_invoker = true) as
select d.hook, sum(d.kept)::numeric as lvr_avoided, sum(d.volume)::numeric as volume_usdc, sum(d.swaps)::bigint as swap_count,
  coalesce((select sum(s.notional_usdc) from public.swaps s where s.hook = d.hook and s.ts > now() - interval '24 hours'), 0)::numeric as volume_24h,
  sum(d.paid_volume)::numeric as paid_volume
from public.pool_daily d group by d.hook;

-- ---- visitors ---------------------------------------------------------------------------------
-- `wallets` holds every address that ever connected, trades or not, so nobody can list it: the
-- site gets counts, and one wallet's own row by its address.
create function public.touch_wallet(addr text)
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

create function public.wallet_totals()
returns table (total_wallets integer, new_7d integer, returning_wallets integer, active_24h integer)
language sql stable security definer set search_path = '' as $$
  select count(*)::int, count(*) filter (where first_seen > now() - interval '7 days')::int,
    count(*) filter (where visit_count > 1)::int, count(*) filter (where last_seen > now() - interval '24 hours')::int
  from public.wallets;
$$;

create function public.wallet_profile(addr text)
returns table (address text, first_seen timestamptz, last_seen timestamptz, visit_count integer)
language sql stable security definer set search_path = '' as $$
  -- whole days only: anyone can look up a public trader's address, so no visit times to the minute
  select w.address, date_trunc('day', w.first_seen), date_trunc('day', w.last_seen), w.visit_count
  from public.wallets w where w.address = lower(addr);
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
  foreach t in array array['swaps', 'lp_events', 'detector_samples', 'ai_notes', 'pool_daily', 'dca_orders', 'dca_fills', 'launch_swaps'] loop
    execute format('create policy "public read" on public.%I for select using (true)', t);
  end loop;
end $$;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant select on public.swaps, public.lp_events, public.detector_samples, public.ai_notes, public.pool_daily,
  public.dca_orders, public.dca_fills, public.launch_swaps, public.v_pool_totals_by_hook, public.v_launch_day to anon, authenticated;
grant execute on function public.touch_wallet(text), public.wallet_totals(), public.wallet_profile(text) to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
-- the site's own reads take a few milliseconds: a query shape no index serves is cut off early
alter role anon set statement_timeout = '2s';
alter role authenticated set statement_timeout = '2s';

-- new swaps appear on the site's tape as they are stored
alter publication supabase_realtime add table public.swaps;

commit;
