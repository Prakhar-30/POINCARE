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

How it works: `recordSwap`, `recordLpEvent` and `recordDetectorSamples` in
`src/lib/db.ts` call the function with the transaction hash only (samples: a block range, split
into 1000-block chunks). The function re-reads amounts, sender, block time and spread from the
receipt. A write that fails on our side (RPC outage, network, function down) is queued in
`localStorage` and retried the next time the app opens; one the function rejects (bad or
foreign transaction, HTTP 400/422) is dropped.

To redeploy the function (or set it up on a new project), from `frontend/`:

1. Deploy the function and set its secrets:

   ```sh
   npx supabase login
   npx supabase link --project-ref gogjpdgluflntcgsarhn
   npx supabase functions deploy record --no-verify-jwt
   npx supabase secrets set RECORD_ALLOWED_HOOKS=0x50060b3dccdd222767aadeaab324343f7c746a88 \
     RECORD_USDC=0x1b4034d6c443eff3d2e9051a08147ef9ed8ebc70 RECORD_WETH=0x26b5d554c8118f247d5fa8a469ff3a3d3084a449 \
     RECORD_ALLOWED_ORIGINS=https://www.poincaretrade.in,https://poincaretrade.in,https://poincare-beta.vercel.app
   # optional, recommended: a dedicated RPC first, the public one as fallback
   npx supabase secrets set RECORD_RPC_URL=https://<provider-url>,https://sepolia.unichain.org
   ```

   `--no-verify-jwt` is required: the site's publishable key is not a JWT.
2. Smoke-test: post an already-recorded swap's hash. Expect `{"stored":false,"duplicate":true}`
   (verified on chain, nothing written).
3. Ship this frontend, make one test swap, and confirm it reaches the tape.
4. Run `supabase/migration_007_verified_writes.sql`. The tables are then read-only to the
   public. Confirm with an anon insert of a deliberately invalid row: it must fail with
   `42501` (permission denied), not `23514` (a constraint).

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
- **CSP is report-only for now:** the Content Security Policy ships as
  `Content-Security-Policy-Report-Only`, so it cannot break a wallet flow.
- **Before enforcing it:**
  1. On a preview deploy, open the console.
  2. Connect with MetaMask, WalletConnect (QR) and Coinbase.
  3. Do a swap and a deposit.
  4. Add any host the console reports as blocked.
  5. Rename the header to `Content-Security-Policy`.

## 4. Dependencies

`pnpm audit --prod` reports 16 high, 29 moderate and 2 low findings, all transitive through the
wallet connectors (wagmi → @wagmi/connectors → MetaMask SDK / Porto / WalletConnect): axios,
follow-redirects, ws, socket.io-parser, decode-uri-component, zod, hono.

Most of these sit on Node-only code paths (HTTP adapters, websocket servers) and are not
reachable in the browser bundle. The clean fix is upgrading `wagmi` and `@rainbow-me/rainbowkit`
to their latest 2.x releases, then running `pnpm install && pnpm build` and smoke-testing a
connect, a swap and a deposit.

If the upgrade does not clear them, pin the patched versions with these overrides in
`package.json`:

```json
"pnpm": { "overrides": { "axios": "^1.20.0", "follow-redirects": "^1.16.2", "socket.io-parser": "^4.2.7", "ws@8": "^8.21.0" } }
```

Leave `zod` alone unless the tree is already on zod 4: its patched line is a major version.

## 5. Small follow-ups

- **Supabase dashboard:**
  - Turn on the API rate limits (Auth → Rate Limits).
  - Keep "Enforce SSL" on.
  - Make sure no service-role key exists outside the edge-function secrets.
  - Rotate the publishable key only if you ever suspect a leak. It is public by design.
- **Wallet privacy:** `wallets` is readable by anyone: addresses, first/last seen and visit
  counts. If that matters, drop `anon_read_wallets` and serve `fetchWalletProfile` through an
  RPC that returns one row for one address.
- **CI:** `.github/workflows/test.yml` runs only Foundry. Add a frontend job:
  `pnpm install --frozen-lockfile && pnpm typecheck && pnpm build && pnpm audit --prod --audit-level=high`.

## 6. Infrastructure simulations, 2026-12-30 (code fixes on `claude/mainnet-prep-continue-2026-12-30`)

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
