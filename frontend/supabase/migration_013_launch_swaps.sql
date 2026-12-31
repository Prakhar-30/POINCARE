-- ============================================================================
-- 013: trades of launched tokens (testnet project only; baseline.sql already has this)
-- Run once, after 012. Nothing existing changes.
-- ============================================================================
begin;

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

alter table public.launch_swaps enable row level security;
create policy "public read" on public.launch_swaps for select using (true);
revoke all on public.launch_swaps, public.v_launch_day from anon, authenticated;
grant select on public.launch_swaps, public.v_launch_day to anon, authenticated;
grant select, insert, update, delete on public.launch_swaps, public.v_launch_day to service_role;
grant usage on all sequences in schema public to service_role;
revoke all on all sequences in schema public from anon, authenticated;

commit;
