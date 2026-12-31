#!/usr/bin/env bash
# Builds both databases on a throwaway local Postgres: the testnet's migrations in order and the
# mainnet baseline.sql. Checks that they agree and that the public key can do only what the site needs.
# Usage: frontend/scripts/test-schema.sh   (needs Postgres 15+; PGBIN points at its binaries)
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
PGBIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | tail -1)}
SQL=$(cd "$(dirname "$0")/../supabase" && pwd)
WORK=$(mktemp -d)
AS=() # Postgres refuses to run as root
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
trap '"${AS[@]}" "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true' EXIT
"${AS[@]}" "$PGBIN/initdb" -D "$WORK/data" -U postgres -A trust >/dev/null
"${AS[@]}" "$PGBIN/pg_ctl" -D "$WORK/data" -o "-k $WORK -h '' -c wal_level=logical" -l "$WORK/log" -w start >/dev/null
sql() { "$PGBIN/psql" -h "$WORK" -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

sql -c "create role anon; create role authenticated; create role service_role bypassrls;"
for db in testnet mainnet; do
  sql -c "create database $db"
  sql -d $db -c "create publication supabase_realtime; grant usage on schema public to anon, authenticated, service_role;"
done

H=0x$(printf 'a%.0s' {1..40}); W=0x$(printf 'b%.0s' {1..40}); T=0x$(printf 'c%.0s' {1..64})
for f in schema migration_00{2,3,4,5,6,7,9}_*; do sql -d testnet -f "$SQL"/${f%.sql}.sql 2>/dev/null; done
sql -d testnet -c "insert into swaps (tx_hash, block_number, trader, zero_for_one, side, amount_in, amount_out, price, notional_usdc, with_trend, kappa, lvr_captured_usdc, hook)
  values ('$T', 500, '$W', true, 'buy_weth', 100, 0.05, 2000, 100, true, 0.01, 1, '$H'); insert into dca_index_cursor values ('$H', 900)"
sql -d testnet -f "$SQL/migration_010_indexer.sql" >/dev/null
sql -d testnet -f "$SQL/migration_011_network.sql" >/dev/null
sql -d testnet -f "$SQL/migration_012_hardening.sql" >/dev/null
sql -d testnet -f "$SQL/migration_013_launch_swaps.sql" >/dev/null
sql -d mainnet -f "$SQL/baseline.sql" >/dev/null

shape="select table_name, column_name, data_type, is_nullable, coalesce(column_default, '') from information_schema.columns where table_schema = 'public'
    and (table_name, column_name) not in (('wallets', 'label')) and table_name not in ('pool_snapshots', 'dca_index_cursor')
  union all select 'grant', table_name, grantee, privilege_type, '' from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated') and table_name not in ('pool_snapshots', 'dca_index_cursor')
  union all select 'function', p.proname, md5(prosrc), prosecdef::text, coalesce(proacl::text, '') from pg_proc p where pronamespace = 'public'::regnamespace
  union all select 'policy', tablename, policyname, cmd, coalesce(qual, '') from pg_policies where schemaname = 'public'
  union all select 'key', conrelid::regclass::text, conname, pg_get_constraintdef(oid, true), '' from pg_constraint where connamespace = 'public'::regnamespace and contype in ('p', 'u') and conrelid::regclass::text not in ('pool_snapshots', 'dca_index_cursor')
  order by 1, 2, 3, 4"
diff <(sql -d testnet -c "$shape") <(sql -d mainnet -c "$shape") && echo "ok: both schemas agree" || { echo "FAILED: the schemas differ"; exit 1; }

fail=0
expect() { # name, database, role, sql, expected output ("denied" for a refusal)
  local got; got=$(sql -d "$2" -c "set role $3" -c "$4" 2>&1) || got=denied
  if [ "$got" = "$5" ]; then echo "ok: $1"; else echo "FAILED: $1: expected '$5', got '$got'"; fail=1; fi
}
expect "history survives"              testnet anon "select swap_count, lvr_avoided from v_pool_totals_by_hook" "1|1"
expect "cursors carried over"          testnet service_role "select max(last_block), count(*) from index_cursor" "900|1"
for t in swaps lp_events detector_samples ai_notes pool_daily dca_orders dca_fills launch_swaps v_pool_totals_by_hook v_launch_day; do
  expect "public reads $t"             mainnet anon "select count(*) from $t" 0
done
expect "each database knows its network" mainnet service_role "select name from network" base
expect "testnet knows its network"     testnet service_role "select name from network" unichain-sepolia
expect "one network row only"          mainnet service_role "insert into network (only_row, name) values (true, 'unichain-sepolia')" denied
for t in wallets index_cursor usage_slots leases network; do
  expect "public cannot read $t"       mainnet anon "select count(*) from $t" denied
done
expect "public cannot insert a swap"   mainnet anon "insert into swaps (tx_hash) values ('$T')" denied
expect "public cannot edit a swap"     testnet anon "update swaps set price = 1" denied
expect "public cannot delete a swap"   testnet anon "delete from swaps" denied
expect "public cannot truncate"        testnet anon "truncate swaps" denied
expect "public cannot take a slot"     mainnet anon "select take_slot('x', 1, 60)" denied
expect "public cannot take a lease"    mainnet anon "select try_lease('x', 1)" denied
expect "public cannot refresh totals"  mainnet anon "select refresh_pool_daily('$H', '2020-01-01')" denied
expect "a wallet visit counts once"    mainnet anon "select touch_wallet('$W'); select touch_wallet('$W'); select total_wallets, returning_wallets from wallet_totals()" "$(printf '\n\n1|0')"
expect "own profile by address"        mainnet anon "select visit_count from wallet_profile('$W')" 1
expect "junk addresses refused"        mainnet anon "select touch_wallet('hello')" denied
sql -d mainnet -c "select touch_wallet('0x' || lpad(to_hex(i), 40, '0')) from generate_series(1, 500) i" >/dev/null
expect "made-up wallets are capped"    mainnet service_role "select count(*) <= 61 from wallets" t
expect "slots run out"                 mainnet service_role "select string_agg(take_slot('s', 2, 60)::text, ',') from generate_series(1, 4)" "true,true,false,false"
expect "a lease is exclusive"          mainnet service_role "select try_lease('k', 50); select try_lease('k', 50)" "$(printf 't\nf')"
expect "service stores a swap twice"   mainnet service_role "insert into swaps (tx_hash, log_index, trader, zero_for_one, side, amount_in, amount_out, price, notional_usdc, hook) select '$T', i, '$W', false, 'sell_weth', 1, 2000, 2000, 2000, '$H' from generate_series(1, 2) i; select refresh_pool_daily('$H', '2020-01-01'); select refresh_pool_daily('$H', '2020-01-01'); select swap_count, volume_usdc from v_pool_totals_by_hook" "$(printf '\n\n2|4000')"
trade() { echo "insert into launch_swaps (tx_hash, log_index, block_number, ts, factory, hook, amount0, amount1, reserve0, reserve1) values ('$T', $1, $1, now() - interval '$2', '$H', '$W', $3, $4, 10$1, 20$1)"; }
expect "a launch day opens at its first trade" mainnet service_role "$(trade 1 '3 hours' 1000 -500); $(trade 2 '2 hours' -200 100); select volume0, volume1, swaps, open0, open1 from v_launch_day" "1200|600|2|101|201"
expect "or at the last one before it"   mainnet service_role "$(trade 3 '3 days' 7 -1); $(trade 4 '25 hours' 9 -3); select volume0, swaps, open0, open1 from v_launch_day" "1200|2|104|204"
expect "public reads a launch day"      mainnet anon "select swaps from v_launch_day where hook = '$W'" 2
expect "public cannot add a launch trade" mainnet anon "$(trade 5 '1 hour' 1 -1)" denied
expect "a launch trade has two sides"   mainnet service_role "$(trade 6 '1 hour' 1 1)" denied
expect "public cannot touch sequences" mainnet anon "select setval('swaps_id_seq', 9223372036854775807)" denied
expect "public cannot release a lease"  mainnet anon "select release_lease('k', gen_random_uuid())" denied
expect "cursor never moves back"        mainnet service_role "select advance_cursor('x', 100); select advance_cursor('x', 50); select last_block from index_cursor where contract = 'x'" "$(printf '\n\n100')"
expect "a lease is clamped to 10 min"   mainnet service_role "select try_lease('long', 2147483647); select held_until < now() + interval '11 minutes' from leases where lease = 'long'" "$(printf 't\nt')"
A=$(printf '1%.0s' {1..32}); B=$(printf '2%.0s' {1..32})
expect "only its holder frees a lease"  mainnet service_role "select try_lease('j', 50, '$A'); select release_lease('j', '$B'); select try_lease('j', 50, '$B'); select release_lease('j', '$A'); select try_lease('j', 50, '$B')" "$(printf 't\n\nf\n\nt')"
expect "profiles show whole days"       mainnet anon "select last_seen = date_trunc('day', last_seen) from wallet_profile('$W')" t
expect "every table has row security"  mainnet service_role "select count(*) from pg_tables where schemaname = 'public' and not rowsecurity" 0

for f in schema migration_003_wallet_stats; do
  if sql -d mainnet -f "$SQL/$f.sql" >/dev/null 2>&1; then echo "FAILED: $f ran on mainnet"; fail=1; else echo "ok: $f refuses a finished database"; fi
done
if sql -d testnet -f "$SQL/migration_011_network.sql" >/dev/null 2>&1; then echo "FAILED: 011 ran twice"; fail=1; else echo "ok: 011 refuses to run twice"; fi
if sql -d testnet -f "$SQL/baseline.sql" >/dev/null 2>&1; then echo "FAILED: baseline ran on a used project"; fail=1; else echo "ok: baseline refuses a used project"; fi

# 40 callers at once must still share one budget
for i in $(seq 40); do sql -d mainnet -c "select take_slot('race', 5, 60)" & done | sort | uniq -c | tr -s ' \n' ' ' | grep -q ' 35 f 5 t' && echo "ok: parallel callers share one budget" || { echo "FAILED: parallel callers"; fail=1; }
exit $fail
