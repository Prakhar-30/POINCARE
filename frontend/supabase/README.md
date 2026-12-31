# Supabase: one project per network

Testnet and Base mainnet are separate projects with their own database, keys, functions and schedules.
`public.network` records which one a database is, and every job stops if it does not match `POINCARE_NETWORK`.

## Set up a project

| | New project (Base) | Existing testnet project |
|---|---|---|
| 1. Database | `baseline.sql` | `migration_010_indexer.sql`, `migration_011_network.sql`, `migration_012_hardening.sql`, `migration_013_launch_swaps.sql` |
| 2. Secrets | the table below | the table below |
| 3. Functions | *Deploy API* workflow for that network | same |
| 4. Schedules | `cron.sql` (replaces `migration_008_dca_keeper_cron.sql`) | same |

`../scripts/test-schema.sh` builds both kinds locally and checks that they end up the same.

## Function secrets

Set them in the dashboard under Edge Functions, Secrets. None of them ever goes in a `VITE_` variable.

| Name | | Meaning |
|---|---|---|
| `POINCARE_NETWORK` | required | `base` or `unichain-sepolia` |
| `POINCARE_RPC_URL` | required on Base | Server-side RPC key for that network, separate from the site's |
| `CRON_SECRET` | required | At least 32 characters (`openssl rand -hex 32`). The same value goes in Vault for `cron.sql` |
| `KEEPER_PRIVATE_KEY` | for plans | The keeper wallet, one per network. It holds gas only and cannot touch plan funds |
| `KEEPER_MAX_GWEI`, `KEEPER_MAX_TX` | optional | Fee cap per transaction, and sends per run (at most 50) |
| `POINCARE_DCA_ADDRESS` | optional | Overrides the address built into the SDK |
| `INDEX_MAX_CHUNKS`, `INDEX_LOG_CHUNK` | optional | Indexer pace: pages per run, and blocks per `eth_getLogs` call |
| `HEARTBEAT_URL_INDEXER`, `HEARTBEAT_URL_DCA_KEEPER` | optional | Pinged after each good run, so an uptime service can alert when a job stops |
| `GEMINI_API_KEY`, `GEMINI_MODELS` | optional | The written summary on the Stats page. Set a spend cap on the key |
