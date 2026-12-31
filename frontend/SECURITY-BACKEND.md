# Backend and web security: what to apply

Each step is written out for you to run; status is noted per section. Contract security is
covered in `../SECURITY.md`.

## 1. Supabase: `supabase/migration_006_harden.sql` (applied)

Applied in the SQL editor; every check of the verification query passed. Safe while the site is live. It removes the write paths the app never uses (direct
INSERT/UPDATE on `wallets`, INSERT on `pool_snapshots`) and revokes UPDATE/DELETE/TRUNCATE from
the public roles. It adds shape constraints for new rows, validates the address in
`touch_wallet()`, and adds the composite indexes the app's queries use. It also creates
`v_pool_totals_by_hook`, which `fetchPoolTotals` already reads when it exists (until then it
falls back to paging).

## 2. Supabase: verified writes, `record` + `migration_007_verified_writes.sql` (applied)

Applied on 2026-11-06. Before it, anyone holding the public anon key, which ships in the bundle,
could INSERT a well-formed fake row into `swaps`, `lp_events` or `detector_samples` and move the
"Kept for LPs" figure and every other aggregate the site shows. Now the write path is
server-side and every new row is checked against the chain first.

Checks run when it was applied:

- `record` smoke test: an already-recorded swap's hash returned `{"stored":false,"duplicate":true}`;
  a malformed hash and an unknown kind returned 400; a sample sync for a foreign hook returned 422;
  CORS answered only `https://www.poincaretrade.in`.
- A live test swap before 007 and another after it were both stored by the function, with
  amounts, sender, block and block time matching the receipt.
- After 007, an anon INSERT into `swaps`, `lp_events` and `detector_samples` is refused with
  401 / `42501` (permission denied); reads and the `touch_wallet` RPC still work.

The `record` function has since been replaced by the `indexer` job. Setup, secrets and order:
[`supabase/README.md`](./supabase/README.md).

Scripts: `trend.mjs` records through the function like the app. `replay.mjs` and
`probe-replay-cex.mjs` stamp each row with the historical candle's date, which the function
cannot do (it uses block time), so they write directly with the admin key from
`frontend/.env.local` (`SUPABASE_SERVICE_ROLE_KEY=...`, gitignored). The key is in the Supabase
dashboard under Project Settings → API Keys: a secret key (`sb_secret_...`) or, on the legacy tab,
the `service_role` key; the scripts accept either. Never put it in a `VITE_` variable.

To undo migration 007:

```sql
grant insert on public.swaps, public.lp_events, public.detector_samples to anon, authenticated;
create policy "anon_write_swaps" on public.swaps for insert with check (true);
create policy "anon_write_lp_events" on public.lp_events for insert with check (true);
create policy "anon insert detector_samples" on public.detector_samples for insert with check (true);
```

## 3. Vercel: `vercel.json` (in this folder)

`vercel.json` adds HSTS (two years, deliberately without `includeSubDomains` or `preload`:
preloading is hard to undo and binds every future subdomain to HTTPS), nosniff, `X-Frame-Options: DENY`, a referrer policy and a
permissions policy. It also sets long-lived caching for hashed `/assets/*`.

- **Project root:** Vercel only reads `vercel.json` from the project's root directory.
  Confirm the project's Root Directory is `frontend`. If it is the repo root, move the file
  there.
- **The CSP is enforced.** `connect-src` lists exact hosts, and `pnpm build` runs `scripts/check-csp.mjs`,
  which stops if the build's Supabase, RPC or PostHog host is missing.
- **Before each production release:** on a preview deploy, connect with MetaMask, WalletConnect (QR) and
  Base wallet, then do one swap and one deposit with the browser console open.

## 4. Dependencies

`pnpm-workspace.yaml` refuses releases younger than a week, packages from git or tarball URLs, and
install scripts that are not listed, and pins patched versions of what the wallet kits pull in.

`pnpm audit --prod` (2026-12-30) leaves four findings with no compatible fix, neither reachable from the site:

- `zod` 3 (high), inside two wallet SDKs. A visitor could only slow down their own browser tab.
- `css-what` 6 (three moderate), used by RainbowKit's styling tool on its own fixed selectors.

## 5. Small follow-ups

- **Supabase dashboard:**
  - Turn on the API rate limits (Auth → Rate Limits).
  - Keep "Enforce SSL" on.
  - Make sure no service-role key exists outside the edge-function secrets.
  - Rotate the publishable key only if you ever suspect a leak. It is public by design.
- **Wallet privacy:** `wallets` is closed to the public; `wallet_profile` returns one address, in whole days.

## 6. Infrastructure simulations, 2026-12-30

Twelve local simulations (API, scheduled jobs, keeper wallet, AI report, database roles, indexers,
frontend injection, transaction safety, supply chain, secrets, SDK/MCP, hosting and deploy). Fixed in
code: keeper fee cap signed into every transaction, pending-transaction guard, revert halt, `KEEPER_MAX_TX`
capped at 50; job leases of 120 s released at the end, network guard before any write, a monotonic
cursor, per-job heartbeats; indexer re-reads replace their range (reorgs), drop duplicate or foreign logs,
skip out-of-bounds rows instead of stalling, and never count a block the node can't show; API rate-limit
keys validated with a per-instance ceiling, bounded caches; AI report single writer, per-call budget,
only plain-prose notes stored; `touch_wallet` flood fix, sequences closed, 2 s timeout for the public
roles, whole-day wallet profiles; swap check against Chainlink through a second RPC, deposits refused
if the pool moved since review, deadlines from the chain clock, hookmate's router refused.

### Second run, 2026-12-31

The same twelve simulations were run again on the merged code, against forks of the live testnet pool,
a Base-configured pool and a fresh Base deployment. What got through, and the fix:

- **Swaps and deposits (one lying RPC, fake success, pool pushed during review).** The review screen
  freezes what was shown; a swap over 5% worse than the market has no override; a launch pool's address
  is confirmed by a second RPC before anything is approved; withdrawals carry minimums; a wallet error
  after sending says the transaction may have gone out.
- **DCA fills pushed one block early.** `executeSliceMin`: the keeper passes the minimum it read, so a
  push after the read reverts the fill.
- **Keeper and indexer.** Failed runs answer 502 and send no heartbeat; leases record their holder, so an
  overrun job cannot release another's; missed ranges are found again; replays cannot rewrite history.
- **API and AI report.** Limits per IPv6 /64, history capped at 1,000 rows, one report attempt per 10
  minutes and 200 a day, and a strict text filter.
- **AI agents (MCP).** A confirmation sends exactly the previewed transactions, once; unknown arguments
  are refused; the gas price is capped.
- **Outages.** With the RPC or database down the app says so and shows no zeros as facts; fonts are
  served by the site.
- **Deployment.** The pool is opened and seeded in one transaction by a contract only the deployer can
  call, at a price within 3% of Chainlink; the final check fails until every role is handed over.
- **Build.** Refuses keys pasted into public variables, and lockfiles that point outside the registry.

Not covered by simulation: real wallet apps, a hardware wallet, Basescan verification and the hosted
Supabase projects themselves.

Run `migration_011_network.sql` then `migration_012_hardening.sql` on the testnet project before
deploying the functions; the Base project gets both from `baseline.sql`.

Still for the owner, outside the code:
- **Which IP header the platform writes.** `clientIp` trusts `cf-connecting-ip`, then the first
  `x-forwarded-for` hop. Send one request to the deployed `poincare-api` with a made-up
  `x-forwarded-for` and `cf-connecting-ip` and check (in the function log) that the platform replaces
  them. If it doesn't, switch `clientIp` to the last hop.
- **GitHub environments** `npm` and `supabase-mainnet`: deployment branches "main" only, a required
  reviewer, and `main` protected. The workflow's `if:` checks are not a boundary on their own.
- **Supabase settings:** max rows 1000 or less; exposed schemas `public` only; sign-ups and anonymous
  sign-ins off (the site uses no Auth); pg_graphql off if unused; extensions only in `extensions`;
  check `select relname, relacl from pg_class where relnamespace='public'::regnamespace and relacl::text ~ 'anon='`
  returns nothing after any dashboard change. Prune `net._http_response`. Testnet: delete the unused
  Vault secret `dca_keeper_secret` left by migration 008.
- **Heartbeats:** set `HEARTBEAT_URL_INDEXER` and `HEARTBEAT_URL_DCA_KEEPER` (the old shared
  `HEARTBEAT_URL` is no longer read).
- **A mainnet site build** now needs its own `VITE_SUPABASE_URL` and publishable key, or
  `ALLOW_NO_BACKEND=1` set on purpose.
- **Known, left for after launch:** react-router 6.30.6 has a ReDoS advisory with no 6.x fix (only the
  tab of whoever opens a crafted link hangs; the v7 upgrade fixes it). The MCP server's confirmCode is a
  speed bump, not a human check: keep `send=true` off unless needed.
