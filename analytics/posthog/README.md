# Product analytics (PostHog)

The site sends a small set of product events to PostHog, set up in
[`frontend/src/lib/telemetry.ts`](../../frontend/src/lib/telemetry.ts).

## Privacy

- Off unless `VITE_POSTHOG_KEY` is set at build time. The PostHog client then loads in its own chunk.
- Cookieless (`persistence: "memory"`): no consent banner is needed, and a returning visitor starts a new anonymous session.
- Do Not Track is respected. No session recording, no autocapture, no surveys, no remote scripts.
- Never sent: wallet addresses, transaction hashes, balances or amounts. `scrub` removes any `0x…` address or hash from every property, and the `amt` URL parameter is dropped.
- Every event carries `network` (`base` or `unichain-sepolia`), so mainnet and testnet can never mix, even if both builds share a PostHog project. Using one PostHog project per network is still cleaner.

## Events

| Event | Properties | Sent when |
|---|---|---|
| `$pageview` | `path`, `query` | Each route change |
| `wallet_connected` | `chain_id`, `right_network` | Once per page load, on first connect |
| `network_switch_clicked` | | The wrong-network banner's switch button |
| `swap_quoted` | `side` | Once per page load, when a connected wallet sees a quote |
| `swap_submitted` / `_confirmed` / `_failed` | `side`, `reason` on failure | Swap ticket |
| `deposit_*`, `withdrawal_*` | `reason` on failure | Earn screen |
| `dca_plan_*` | `side`, `slices`, `reason` on failure | DCA plan created |
| `dca_cancel_*`, `dca_refund_*` | `reason` on failure | DCA plan cancelled, or refunded after it expired |
| `launch_deposit_*`, `launch_withdrawal_*` | `reason` on failure | Launch pools |
| `transaction_confirmed`, `transaction_failed` | `flow`, `reason` on failure | The result of any flow above, for figures across all of them |
| `market_view_opened` | | Trade screen's market panel |
| `docs_copied_for_llms` | `page` | Docs "copy for LLMs" button |

`_confirmed` is sent only after the transaction is mined. `reason` is one of `rejected`, `no_gas`,
`price_moved`, `network`, `reverted`, `unconfirmed`, `other`.

## The Base mainnet dashboard

[`dashboards.mjs`](./dashboards.mjs) defines it: 15 tiles, each filtered to `network = base`.
It opens with the funnel from first visit to first confirmed transaction, then the failure rate. The rest
cover visitors and where they come from, wallets connected, the swap and deposit funnels, confirmed actions per day,
swaps by side, why transactions failed, DCA plans, launch pools, wrong-network clicks and docs copies.

Created on 2026-12-30 in the project the site already reports to. It stays empty until the Base site is
live. To create it again, or in another project (the first command is a dry run that prints every query):

```bash
node analytics/posthog/create-dashboard.mjs
POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 node analytics/posthog/create-dashboard.mjs --apply
```

The personal key needs `dashboard:write` and `insight:write`. It's a secret, unlike the `phc_`
project key in the site build, so keep it in your shell. Running the script again reuses the
dashboard and skips tiles already on it. `node analytics/posthog/check-events.mjs` checks that
every event a tile uses is still sent by the app.

## Setup for Base

1. Create a PostHog project for Base (or reuse one: the `network` filter keeps them apart).
2. Set `VITE_POSTHOG_KEY` (the `phc_` key) in the Base build (`VITE_POSTHOG_HOST` only if the project is not on the EU cloud).
   `pnpm build` stops if that host isn't in `connect-src` in `frontend/vercel.json`.
3. Run the dashboard script above.
