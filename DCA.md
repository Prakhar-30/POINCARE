# Spread-aware DCA (T-1)

A DCA / TWAP order that knows about Poincaré's trend spread. The pool charges a spread only to
swaps that push **with** a confirmed trend; a DCA order can wait those moments out, fill for free
on the other side of them, and still finish on time.

It ships as one new periphery contract plus tooling. **The hook, the Lens and the pool are not
changed**: PoincareDCA only reads their public views and trades through a public swap router, like any
other user. New deployments use PoincareRouter (`src/periphery/PoincareRouter.sol`, deployed first by
`script/DeployPoincareRouter.s.sol`; `script/DeployPoincareDCA.s.sol` refuses any other router); the DCA calls only its single-pool
`swapExactTokensForTokens`, the same function as hookmate's `IUniswapV4Router04`.

| Piece | Where | What it does |
|---|---|---|
| `PoincareDCA` | `src/periphery/PoincareDCA.sol` | Escrows each order's budget and fills it slice by slice, re-checking the order's rules on chain every time |
| Keeper | `frontend/supabase/functions/dca-keeper` | Every minute, fills the slices the contract says are due |
| HTTP API | `frontend/supabase/functions/poincare-api` | Regime data, quotes, orders, and unsigned transactions |
| SDK | `packages/sdk` (`@poincaretrade/sdk`) | TypeScript: regime and trend-onset signals, quotes, DCA orders |
| MCP server | `packages/mcp` (`@poincaretrade/mcp`) | Lets AI agents read the regime and run DCA orders |
| App | Trade screen, Market / DCA switch + DCA tab | Create, watch, pause / resume / edit and cancel orders |
| Docs | `/docs` on the site (`frontend/src/pages/Docs.tsx`) | The SDK, MCP server and HTTP API on one page |

**Live on Unichain Sepolia:** PoincareDCA [`0xd04B1e9aeF69ab0475309C1fd17E650dFdb02aF1`](https://sepolia.uniscan.xyz/address/0xd04B1e9aeF69ab0475309C1fd17E650dFdb02aF1)
(block 70529689, bound to hook `0x5006…6A88`). Ownership is offered to the Safe `0x2f27…5F9F`, keeper `0x813E…Bcbb`,
minimum slice 1 USDC / 0.0005 WETH. The SDK ships this address as its default;
`deployments/unichain-sepolia-dca.json` is the record.

## The order

| Field | Meaning |
|---|---|
| `zeroForOne` | `true` buys WETH with USDC, `false` sells WETH for USDC |
| `amountIn` | Total budget in the input token, escrowed at creation |
| `slices`, `interval` | Planned fills, one per `interval` seconds (≥ 60) |
| `startTime`, `deadline` | First slot opens at `startTime` (0 = now); nothing fills after `deadline`. Every planned slot must open strictly before the deadline; the default (`start + slices × interval`) gives the last slice a full interval |
| `maxSpreadBps` | Skip the slot while the spread on the order's side is above this. `0` = never pay the trend spread; `10000` = no cap. SDK default 100 (1%), see *Cross-block pushes* |
| `pauseOnTrend` | Hold while the detected trend runs **with** the order's side (the side the hook charges once its spread ramps); resume when it ends |
| `catchUp` | After skipped slots, later slices grow to spread what is left over the slots left, so the order still completes by the deadline |
| `minPriceWad` | Limit: output per 1 input, WAD. The SDK converts a USDC-per-WETH price (max for a buy, min for a sell); given the current price and no limit, it sets one 10% from it |
| `maxSlippageBps` | Bound vs a move made earlier in the slice's **own** block (v2) and vs the pool's current mid net of fee and spread (v3). Not a bound on a move made in an earlier block (`10000` turns both off) |
| `recipient` | Receives every fill (default: the owner) |

### What a slice checks, in order

Every fill calls `canExecute` logic on chain against the hook's projection of the block it lands in
(`previewSpread`, `previewDetector`), so the decision matches what the swap will actually pay:

1. Not cancelled, budget left, not past the deadline, not paused, past the start time.
2. This slot not filled yet (`slot = (now - start) / interval`). Only slots that open strictly
   before the deadline count (`lastSlot = (deadline - start - 1) / interval`); at the deadline instant
   the clock is clamped to the last slot.
3. *(v2)* Right after an edit, at least `MIN_INTERVAL` (60 s) since the order's last fill.
4. Spread on the order's side ≤ `maxSpreadBps` (bps, rounded up).
5. If `pauseOnTrend`: the trend does not run with the order's side.
6. *(v2)* No swap earlier in this block has moved the pool's mid against the order by more than
   `maxSlippageBps` (otherwise status `PriceMoved`; the slice waits for a later block).
7. Lens quote ≥ the limit price. *(v4)* The quote is for the slice less its fill fee, and the limit
   counts the whole slice.
8. Swap *(v4: the slice less its fill fee)* through the router with `amountOutMin = max(limit, quote × (1 − slippage))`; output goes straight to the recipient.

**Slice size:** `scheduleBudget / slices` (the budget, or what was left at the latest edit); with
`catchUp`, never less than `remaining / slotsLeft`; the final planned slice takes the rounding remainder. The SDK's `planSlice` / `sliceAmount` mirror this
exactly, and every tool (app, API, MCP) previews with them.

**Which side is "with the trend":** the hook's own mapping (`PoincareHook._spreadGiven`). In market
terms (USDC per WETH, what charts show): buyers push an up-trend, sellers push a down-trend. The
hook's internal "Up" is a *falling* market; the SDK does that inversion in one place.

## Managing an order

All owner-only; keepers and the contract owner cannot touch a user's order.

| Call | Effect |
|---|---|
| `pause(id)` / `resume(id)` | Hold and release fills. A paused order can still be cancelled, and refunds after its deadline. With catch-up, the slots it missed are made up over the slots left |
| `editOrder(id, p)` | Re-plan the **remaining** budget from now (or `p.startTime`): slices, interval, deadline, spread cap, trend pause, catch-up, slippage, limit. Validated like `createOrder` (in v2 that includes the minimum slice). Side, recipient and budget are fixed; a paused order stays paused. In v2 the new schedule's first fill waits 60 s after the old one's last |
| `cancel(id)` | Refund what is left now |

The order keeps `amountIn` (deposited, never changes), `remaining`, `refunded` (what cancel / expiry
returned) and `amountOut`, so what was swapped is `amountIn - remaining - refunded` from the order alone.
`filled` counts fills over the order's life; `slices` / `scheduleFilled` describe the current schedule.

## Security model

- **No admin access to funds.** The contract owner can only add or remove keepers, pause new orders
  and fills, and set the fill fee up to its fixed 0.10% cap. There is no withdraw, sweep or
  upgrade path.
- **Keepers can only trigger fills that pass every rule above**, and the output always goes to the
  order's recipient. A keeper key that leaks can, at worst, fill slices that were due anyway.
- **Only the order's owner can cancel, pause, resume or edit.** An edit cannot change the side, the
  recipient or the budget. After the deadline anyone may call `closeExpired`, and the refund still
  goes to the owner, never the caller.
- **Exact-amount approvals** everywhere (app, SDK, MCP, API), never unlimited.
- `nonReentrant` on every state-changing entry; effects before the swap; exact-amount escrow check.
- **Tested.** PoincareDCA is covered by 32 unit/fuzz tests on the real
  PoolManager + router, 12 more for v2 (`test/dca/PoincareDCAV2.t.sol`), a fork test against the
  live Unichain Sepolia hook where every fill equals the Lens quote to the wei, and the live run
  below.

## v2 (in the source, not deployed yet)

An attack simulation in December 2026 found that a slice's slippage bound was taken from a Lens
quote inside the slice's own transaction, which comes after any front-run. A sandwich at 0.5%
max slippage took 4,878 bps of a slice in a local test and 3.68 WETH against the live contracts on
a fork. v2 changes the contract (the live one at `0x1E2a…e50a` is still v1):

| Change | What it does | Why, and what it measured |
|---|---|---|
| **Opening-price guard** | A slice will not fill after a swap earlier in the same block moved the pool's mid against it by more than `maxSlippageBps`; status `PriceMoved` (code 11). The reference is the hook's once-per-block sample, which nothing inside the block can move | v1 lost 4,878 bps of a slice to the sandwich above; v2 refused 6 of 10 front-runs, worst case 26 bps lost, attacker +0.019 WETH |
| **Minimum slice** | `minSlice0` / `minSlice1`, fixed at deploy (script: 1 USDC and 0.0005 WETH); smaller planned slices revert `slice size` on create and edit | 1-wei slices made the keeper pay gas every minute |
| **Limit cap** | `minPriceWad` above 2^128 − 1 reverts `minPrice` | a huge limit made that order's `canExecute` revert |
| **Edit spacing** | After `editOrder`, the first fill waits 60 s after the last one (`lastFillAt(id)`) | an edit restarted the slot count, so an owner could fill twice in a minute |

A multi-block push is outside the opening-price guard: the order's limit price (the app sets one
10% from the current price when none is typed) and its spread cap cover that; the keeper's own
price guard helps only when the allowlisted keeper sends the slice.

### Cross-block pushes and the defaults (battle test, 2026-12-21)

The battle test (`analysis/simulation/mc/RESULTS.md`, F-3) showed that this needs no keeper role:
the slot times are public, so an attacker sells at the end of block N, the slice is the first
swap of N+1 (so the opening-price guard has nothing to compare, and the v3 mid guard measures
against the pushed mid), and the attacker buys back after it. With the SDK's old defaults (no
limit, no spread cap) a push of 10% of the reserve took 2,165 bps of a slice and the attacker kept +626 bps of it
(`test/attack/R1R7CrossBlockDCA.t.sol`). A push that arms the detector raises the spread on the
order's side, so a spread cap holds the slice: with a 2% cap a push that armed a 1.33% spread
still got through (234 bps lost, attacker +74 bps of the slice); with a 1% cap it was held, and
the worst case was a push too small to arm the detector (41 bps, attacker +32 bps), below the
default 50 bps slippage. With a limit 1% from the open price the attacker's gain is bounded by
that 1%. In the Monte Carlo family S7 the cross-block shortfall was p95 857 bps with neither
bound, p95 138–243 bps with a cap of 0.5% or 2%, and p95 166 bps with a limit 1–10% from market.

So the SDK, the API, the MCP server and the app now set both by default:

- `maxSpreadBps` defaults to `DEFAULT_MAX_SPREAD_BPS` = 100. The spread is 0 outside a trend, so
  the cap holds nothing in a calm market. In S4's honest trends the spread on the trend side was
  above 1% in 66% of samples and above 2% in 61%, so 1% holds a slice only slightly more often
  than 2% while it stops the armed push that 2% lets through; held slices wait and catch-up fills
  make them up. The "Always fill" preset uses it too. Pass `10000` to remove it. The cap is not a
  hard bound: a push too small to arm the detector, or one after the detector was blunted (F-1),
  passes it. The limit is the hard bound.
- With a `referencePrice` (the API, the MCP server and `client.dca.create` read the pool price
  for you) and no `limitPrice`, the limit is `DEFAULT_LIMIT_TOLERANCE_BPS` = 1,000 (10%) from it:
  about two standard deviations of a three-day ETH move, so ordinary plans are not stalled by
  drift. The limit is fixed when the order is made: a long plan in a trending market can reach it
  and then waits (`below-limit`) until the price returns or the deadline refunds the rest; a short
  TWAP should set a tighter one (`limitToleranceBps` or its own `limitPrice`). `limitPrice: null`
  (SDK, API) / `"none"` (MCP) removes it.
- The app always sends a limit (10% from today's price if the user types none) and a cap: its
  default "Spread guard" preset uses `maxSpreadBps` 0, and "Always fill" now uses 100.
- `isUnprotectedAcrossBlocks(params)` flags an order with neither bound.

The contract itself does not refuse such an order. It has no oracle, so it cannot tell a sensible
limit from a meaningless one, and a cap of 9,999 would pass any check on `10000` while protecting
nothing (κ is capped at 5% on the main pool, 10% on launch pools); the check would give integrators false assurance and break every
existing integration that sets "no cap". The defaults live where the price is known.

**Recipient the token blacklists (F-4).** If the input or output token blacklists the order's
recipient (USDC-style), `canExecute` still reads `Ready`, but every `executeSlice` reverts. Other
orders are unaffected. The API keeper simulates each slice (`eth_call`) before sending it and
skips one that would revert (`would-revert`), without spending gas or a slot of its per-pass cap;
the order stays open until its owner cancels or its deadline refunds it. A keeper that batches
slices without a per-slice try/catch would revert as a whole.

**A push between the keeper's read and its fill.** An order's own slippage is measured from the price
at which the slice's block opened, so a push one block earlier moves that reference too.
`executeSliceMin(id, minOut)` also reverts below `minOut`. The API keeper passes the output it read in
`canExecute`, before its price guard ran, so a push after the read makes the fill revert and the order
waits for the next pass. `executeSlice(id)` is unchanged, for owners who fill their own slices.

**Paging (F-5).** `openOrders(offset, limit)` used to revert (Panic 0x11) for
`limit = type(uint256).max` and an offset in [1, n); the page end now saturates at the list
length (`test_openOrders_unboundedLimitSaturates`).

**For integrators:** status code 11 is new and appended, so codes 0 to 10 keep their meaning; the
SDK maps it to `"price-moved"`. The constructor gained two arguments
(`(lens, router, owner, minSlice0, minSlice1)`). Set `dcaMinSlice` on the SDK deployment so the
builders reject what the contract would.

**Reviews:** neither the Olympix scan nor the SFS-Labs scoped review covered PoincareDCA, in any
version. The v2 DCA ships with the v2 hook, which changes two of the reviewed files; see
[`SECURITY.md`](./SECURITY.md#changes-after-the-reviews-v2-hardening).

## The fill fee (v4)

Each fill pays the protocol 0.10% of its input (`fillFeeBps` = 10); the rest of the slice is swapped.
The live testnet contract predates it and charges nothing.

| Rule | How the contract keeps it |
|---|---|
| Never above 0.10% | `MAX_FILL_FEE_BPS` is a constant. The owner (the Safe) can lower the rate and put it back, for open orders too, but no one can exceed it |
| Only fills pay | `cancel` and `closeExpired` return every unfilled unit; the fee rounds down |
| A limit price is all-in | `minPriceWad` is checked against the whole slice, so a fill never lands worse than the limit after the fee |
| Budgets are never touched | Fees are counted per token in `feesOwed`, apart from the orders. `collectFees(token)` pays out only that amount |
| One destination | Anyone may call `collectFees`; it pays the hook's `protocolRecipient`, which only the hook's timelock can change (two days, public) |
| A payment problem never stops a fill | Fees are booked in the fill and paid later, so a blacklisted recipient or a missing one delays only the payout |

`SliceExecuted.amountIn` is still the whole slice, so an order's own numbers add up as before; each
charge also emits `FillFeeCharged(id, token, amount)`. In the SDK the rate is `dcaFillFeeBps` on the
deployment, and `afterFillFee` gives what a slice swaps.

`test/dca/PoincareDCAFee.t.sol` attacks each row, plus nested calls from a callback token, tokens sent
by mistake, order splitting, a fee change between a keeper's read and its fill, both pauses, and
random sequences of every action with the contract's balance checked to the unit after each. Each
check was confirmed by breaking the contract on purpose and seeing a test fail. The Monte Carlo
families that use the DCA run with the fee on.

The HTTP API and the MCP server never hold keys: writes come back as unsigned transactions. The MCP
server only broadcasts when the user puts *their own* key in `POINCARE_PRIVATE_KEY` **and** the
agent passes `send: true`.

## Live run (2026-11-06)

Three deployments, each tested end to end on Unichain Sepolia with a separate keeper wallet running
every 30 s, real trend pushes (one swap per block until the detector confirmed a trend), random
market noise, and every owner action. Every order's budget was checked against the chain's events:
filled + refunded = deposited on all of them, and the contract ended holding nothing.

- Spread-guarded orders never paid the spread: sells held through a down-trend and filled free once
  it ended; buys filled free, then held as soon as an up-trend charged buyers (2.4% → 4.65%).
  "Always fill" orders paid the live spread (4.32%, then 1.83%, 0.81%, 0) as designed.
- Sixteen random trades never formed a trend: the gate stayed shut and no swap paid a spread.
- Found and fixed: the SDK skipped an approval when a lagging RPC replica reported an allowance
  already spent (reads after a transaction are now pinned to its block); a slot opening at the
  deadline made catch-up refund part of an order instead of buying it (`lastSlot` fix); a refund was
  not recorded, so a refunded order looked complete (`Order.refunded`); cancel / refund requests the
  API would hand out for closed orders (now 404 / 409).
- Known: a keeper fill that lands one second past the deadline reverts as expired (the next pass
  refunds). No funds at risk; it costs the keeper ~38k gas.

Retired deployments (empty, every order closed): `0x412C…E78A`, `0x6aB9…23dD`.

## Going live (runbook)

Steps 1 and 2 are done for Unichain Sepolia (above). Steps 3 to 5 need the Supabase CLI login.

### 1. Deploy the contract

```sh
# a fresh key for the keeper, funded with a little ETH for gas only
cast wallet new

KEEPER=0x<keeper address> FOUNDRY_PROFILE=deploy forge script script/DeployPoincareDCA.s.sol \
  --rpc-url unichain_sepolia --ledger --broadcast
```

This writes `deployments/unichain-sepolia-dca.json` (contract address, owner, keeper, block, and
the v2 minimum slices). The broadcaster becomes the owner. The minimums default to 1 USDC and
0.0005 WETH; `MIN_SLICE_USDC` / `MIN_SLICE_WETH` (base units) override them.

**Ownership.** `script/SetupPoincareGovernance.s.sol` (and, on Base, `script/DeployPoincareBase.s.sol`)
offers the DCA to the Safe with Ownable2Step; the Safe owns it only after it calls
`acceptOwnership()`. `script/SafeAcceptOwnershipBatch.s.sol` writes that call as a Safe Transaction
Builder file under `deployments/safe/` (the Unichain Sepolia one is committed). Who signs what, and
in what order: [`MAINNET.md`](./MAINNET.md).

### 2. Point the app at it

Put the address in `frontend/src/config/contracts.ts` (`dca: "0x..."` in the Unichain entry), or
set `VITE_POINCARE_DCA_ADDRESS` in Vercel. The DCA ticket and tab switch from "not live yet" to live.

### 3. Deploy the edge functions

From `frontend/`:

```sh
npx supabase functions deploy poincare-api --no-verify-jwt
npx supabase functions deploy dca-keeper --no-verify-jwt
# put the values in a gitignored file (.env.* is ignored), push it, then delete it, so the keeper key
# never lands in shell history:
#   POINCARE_NETWORK=base  POINCARE_DCA_ADDRESS=0x<dca>  KEEPER_PRIVATE_KEY=0x<keeper key>
#   CRON_SECRET=<openssl rand -hex 32>  KEEPER_MAX_GWEI=0.1
#   optional: POINCARE_RPC_URL=https://<dedicated rpc>  KEEPER_MAX_TX=20 (at most 50)
#             HEARTBEAT_URL_DCA_KEEPER=...  HEARTBEAT_URL_INDEXER=...
npx supabase secrets set --env-file ./.env.keeper && shred -u ./.env.keeper
```

`KEEPER_PRIVATE_KEY` and `CRON_SECRET` (at least 32 characters) live only in Supabase secrets; never
in the repo or a `VITE_` variable. The keeper signs at most `KEEPER_MAX_GWEI` (default 0.1 gwei), sends
nothing behind one of its own unconfirmed transactions, and stops a pass after three reverts.

### 4. Create the index tables, then schedule the keeper

Run `frontend/supabase/migration_009_dca_index.sql` in the SQL editor first: it creates `dca_orders`,
`dca_fills` and the indexer cursor (public read, service-role writes). Each keeper tick then also indexes
every PoincareDCA event since the cursor (1,000-block pages, `DCA_INDEX_MAX_CHUNKS` per tick, default 10),
and the app reads those tables before the chain.

Schedule it with `frontend/supabase/cron.sql`: store `project_url` and `cron_secret` in Vault from the
SQL editor as its header says, so nothing is pasted into a tracked file. `migration_008` is superseded.

Check it: `select id, status_code, left(content::text, 300) from net._http_response order by id desc limit 5;`
A 200 with `"checked": N` is a keeper pass.

### 5. Smoke test

```sh
curl https://gogjpdgluflntcgsarhn.supabase.co/functions/v1/poincare-api/health   # "dca": "0x..."
```

Then open a small DCA order in the app (e.g. 100 USDC, 2 slices, every 1 min, "Never" pay the
spread) and watch the DCA tab: the first slice fills within a minute if your side is free.

### Rehearsing locally

The whole loop runs against a local fork, nothing touches the real chain:

```sh
anvil --fork-url https://sepolia.unichain.org          # chain id stays 1301
forge create src/periphery/PoincareDCA.sol:PoincareDCA --rpc-url http://127.0.0.1:8545 --private-key <anvil key> --broadcast \
  --constructor-args <lens> <router> <owner> <minSlice0> <minSlice1>
cast send <dca> "setKeeper(address,bool)" <keeper> true --rpc-url http://127.0.0.1:8545 --private-key <owner key>
# create orders with the SDK against http://127.0.0.1:8545, then run the keeper under Deno:
POINCARE_RPC_URL=http://127.0.0.1:8545 POINCARE_DCA_ADDRESS=<dca> KEEPER_PRIVATE_KEY=<anvil key> DCA_KEEPER_SECRET=test \
  npx deno@2.9.6 run --allow-net --allow-env --allow-read frontend/supabase/functions/dca-keeper/index.ts
curl -X POST localhost:8000 -H 'x-keeper-secret: test'
```

Use `forge create` here, not the deploy script, so `deployments/unichain-sepolia-dca.json` is not
overwritten with a fork address.

## Tests

```sh
forge test --match-path test/dca/PoincareDCA.t.sol                          # 32 unit + fuzz
forge test --match-path test/dca/PoincareDCAV2.t.sol                        # the v2 rules
forge test --match-path test/dca/PoincareDCAFee.t.sol                       # the fill fee
FOUNDRY_PROFILE=fork forge test --match-path test/sim/ForkDCALive.t.sol     # live hook, fork
pnpm --dir packages install && pnpm --dir packages check                    # SDK, API, MCP
pnpm --dir packages/sdk test:live                                           # read-only, live chain
```

## Keeping the copies in sync

The app and the edge functions run generated copies of the TypeScript, so they stay
self-contained (the Vercel build reads only `frontend/`; the Deno functions resolve no imports):

```sh
forge build && pnpm --dir packages/sdk gen:abi        # contract ABIs -> SDK
pnpm --dir packages/sdk sync:frontend                 # SDK -> frontend/src/lib/poincare-sdk
pnpm --dir packages/api bundle:edge                   # API + SDK + viem -> functions/_shared/poincare.js
```
