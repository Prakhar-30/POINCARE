-- ============================================================================
-- The two scheduled jobs, every minute: `indexer` and `dca-keeper`
--
-- Run in the SQL editor of the project it is for, after its functions are deployed. First store
-- this project's own address and secret in Vault (once, by hand; never commit the values):
--
--   select vault.create_secret('https://<PROJECT-REF>.supabase.co', 'project_url');
--   select vault.create_secret('<the CRON_SECRET you gave the functions>', 'cron_secret');
--
-- To change one later: select vault.update_secret((select id from vault.secrets where name = 'cron_secret'), '<new>');
-- Safe to re-run.
-- ============================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$ begin
  if (select count(*) from vault.secrets where name in ('project_url', 'cron_secret')) < 2 then
    raise exception 'store project_url and cron_secret in Vault first (see the top of this file)';
  end if;
  if exists (select 1 from public.network where name = 'base')
     and exists (select 1 from vault.decrypted_secrets where name = 'project_url' and decrypted_secret like '%gogjpdgluflntcgsarhn%') then
    raise exception 'project_url is the testnet project, but this is the Base database';
  end if;
end $$;

create schema if not exists private;

-- Reads the address and secret at each call, so this project can only ever call its own functions.
create or replace function private.call_function(name text) returns bigint language sql security definer set search_path = '' as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets s where s.name = 'project_url') || '/functions/v1/' || call_function.name,
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets s where s.name = 'cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 55000);
$$;
revoke all on function private.call_function(text) from public;

select cron.schedule('indexer',    '* * * * *', $$select private.call_function('indexer')$$);
select cron.schedule('dca-keeper', '* * * * *', $$select private.call_function('dca-keeper')$$);
select cron.schedule('prune-cron-log', '17 3 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);

-- Check (200 = every step worked):
--   select id, status_code, left(content::text, 300) from net._http_response order by id desc limit 10;
-- Stop the keeper:
--   select cron.unschedule('dca-keeper');
