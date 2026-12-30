-- ============================================================================
-- Migration 011 (testnet project only): record which network this database serves.
--
-- The scheduled jobs (indexer, dca-keeper) and the report check this row before writing and stop
-- when it does not match their POINCARE_NETWORK. Run it on the Unichain Sepolia project BEFORE
-- deploying functions built from this commit, or they stop with "no network set".
-- The Base project gets the same table, with 'base', from baseline.sql.
-- ============================================================================
begin;

do $$ begin
  if exists (select 1 from public.network) then raise exception 'network is already set'; end if;
exception when undefined_table then null;
end $$;

create table public.network (
  only_row boolean primary key default true constraint network_one_row check (only_row),
  name     text not null constraint network_name_enum check (name in ('base', 'unichain-sepolia'))
);
insert into public.network (name) values ('unichain-sepolia');

alter table public.network enable row level security;
revoke all on public.network from anon, authenticated;
grant select, insert, update, delete on public.network to service_role;

commit;
