# Product analytics

The site sends the events below to PostHog. They carry no wallet address, transaction hash, balance or
amount, use no cookies, and respect Do Not Track (`frontend/src/lib/telemetry.ts`). Every event has
`network` (`base` or `unichain-sepolia`).

## Setup

1. Create a PostHog project for mainnet, separate from the testnet one if you can.
2. In Vercel, set `VITE_POSTHOG_KEY` to its project API key (`phc_...`) for Production, and redeploy.
3. In PostHog, create a personal API key with the scopes `insight:write` and `dashboard:write`, then run:

   ```bash
   POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 node analytics/posthog/create-dashboard.mjs base
   ```

   Run it again after changing the script: it updates the dashboard in place. Delete the key afterwards.
4. In PostHog, open "Failures per day, by type" and add an alert that emails you when it jumps.

## Events

| Event | When | Properties |
|---|---|---|
| `$pageview` | A page or app screen opens | `path`, `query` |
| `wallet_connected` | A wallet connects | `chain_id`, `right_network` |
| `network_switch_clicked` | "Switch" pressed on the wrong-network notice | |
| `swap_quoted` | A connected visitor first sees a price | `side` |
| `swap_submitted`, `_confirmed`, `_failed` | Confirm pressed, then the result on chain | `side`, `reason` |
| `deposit_…`, `withdrawal_…` | The same three for the main pool | `reason` |
| `dca_plan_…` | The same three for "Swap over time" | `side`, `slices`, `reason` |
| `launch_deposit_…`, `launch_withdrawal_…` | The same three for launch pools | `reason` |
| `transaction_confirmed`, `transaction_failed` | The result of any of the above | `flow`, `reason` |
| `market_view_opened` | "Show chart and trades" pressed | |
| `docs_copied_for_llms` | A docs page copied for an AI tool | `page` |

`reason` is one of `rejected`, `price_moved`, `no_gas`, `reverted`, `network`, `unconfirmed`, `other`.

## Reading it

- **First transaction funnel** is the number to improve. The biggest drop shows what to fix next.
- A visit is one anonymous session, so PostHog cannot tell a returning person from a new one. Use the
  `wallets`, `swaps` and `lp_events` tables in Supabase, or the chain, for returning wallets and volume.
- `rejected` is a person changing their mind. `price_moved`, `reverted` and `unconfirmed` are ours to fix.
