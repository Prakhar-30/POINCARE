# Base mainnet: deploy and hand over

How Poincaré goes to Base (chain 8453), who signs what, and in what order. Nothing has
been sent to Base yet. The whole sequence was rehearsed on 2026-12-31 on a local copy of Base with a
2-of-3 Safe: deploy, seed, Safe acceptance, `check()`, the app's swaps, deposits, withdrawals and
plans, then a pause and a resume (*Rehearsal*, below).

## Launch order

Do these in order. Each one depends on the one before it.

1. **Safe on Base**, 2 of 3, each owner key on its own hardware wallet. The testnet Safe address has no
   code on Base, so create a new one at app.safe.global. Send a small test payment in and out.
2. **Outside review** of the final commit. The SFS-Labs review covered `78d75e24`, and the hook has changed since.
3. **Two fresh wallets**: the deployer (used once) and the DCA keeper (holds a little ETH for gas only).
4. **Backend project** for Base (*Backend for Base*, below): the project, its database and its secrets. The
   functions wait until the contract addresses are in the code (step 7).
5. **Dry run**, then **deploy** (*Steps, in order*, 1 to 4). Deploy and seed happen in one run.
6. **Safe accepts the DCA**, **LP shares move to the Safe**, **`check()` passes** (steps 5 to 8).
7. **Verify the source on Basescan** (step 9). Uniswap rejects hooks whose source is not verified. Then put the
   addresses in the code (step 10), commit, and deploy the backend functions from that commit.
8. **Publish the SDK and MCP packages**, then the **site**, from a preview first: one swap, one deposit and
   one withdrawal with a real wallet before it goes to production.
9. **Apply to Uniswap's hook allowlist** (step 11). It can take any amount of time or be refused, and
   nothing in our own app waits for it.
10. **Turn on the keeper and indexer schedules**, and watch the first hours.

## Addresses Poincaré uses on Base

`deployments/base-uniswap.json` (mirrored in `script/BaseAddresses.sol`), retrieved 2026-12-24 from
Uniswap's v4 deployments page, Circle's USDC page and Base's contract addresses page:

| | |
|---|---|
| PoolManager | `0x498581fF718922c3f8e6A244956aF099B2652b2b` |
| PositionManager | `0x7C5f5A4bBd8fD63184577525326123B519429bDc` |
| StateView | `0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71` |
| Quoter | `0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47` |
| Universal Router | `0x6fF5693b99212Da76ad316178A184AB56D299b43` (2.1.2: `0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40`) |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| USDC (native, 6 decimals) | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| WETH9 | `0x4200000000000000000000000000000000000006` |

**Do not use** hookmate's Base router (`AddressConstants.getV4SwapRouterAddress(8453)`,
`0x15c40591096E938FE2A62515A7f4B8f4349D1DEE`): it is the router of finding F-2. The app, the SDK
and PoincareDCA trade through the PoincareRouter the deploy script creates.

## What the deploy creates

`script/DeployPoincareBase.s.sol`, one run from the deployer:

1. **PoincareHook**, salt-mined through the canonical CREATE2 deployer so its address carries the
   five permission flags. Same configuration as the testnet except for Base's timing: a price
   sample every 2 s, the slack that goes with it, a 25-block LP lock, and a base fee that never drops below 0.09% (testnet 0.05%). None of these can be
   changed later (`test/BaseDeploy.t.sol`). Pool: **USDC/WETH**, both ERC-20, dynamic fee, tick spacing 60.
   On Base WETH sorts first, so currency0 is WETH and currency1 USDC. Protocol cut: 0.3% of the
   spread and one sixth of the trading fee (the platform fee, see below).
2. **PoincareLens** on the hook.
3. **PoolOpener**, the only address allowed to open the pool. It opens it and deposits `SEED_USDC` /
   `SEED_WETH` in one transaction, so nobody can deposit first and set the price. It holds the seed's
   LP shares and can only send them to the Safe: anyone calls `release(hook)` 25 blocks (5 s) later.
4. **PoincareRouter** on the PoolManager.
5. **PoincareDCA** on that Lens and router, minimum slice 1 USDC (6 decimals) and 0.0005 WETH;
   `KEEPER` allowlisted if given. Each fill pays 0.10% of its input to the hook's revenue recipient;
   the run fails if the contract reads any other rate. The Safe can lower it, never raise it above
   0.10%. Anyone can pay out what has built up: `collectFees(USDC)` and `collectFees(WETH)`.
6. **Governance**: the hook is handed to a `TimelockController` (2-day delay by default) whose only
   proposer, canceller and executor is the Safe; the timelock accepts in the same run. The Safe
   becomes guardian (pause at once) and revenue recipient. The DCA is **offered** to the Safe
   (`transferOwnership`, Ownable2Step): it stays with the deployer until the Safe calls
   `acceptOwnership()`.
7. **PoincareLaunchFactory**, with native ETH, WETH and USDC as quotes, handed to its own
   timelock the same way, the Safe as guardian. Skip with `DEPLOY_LAUNCH_FACTORY=false`.

After the run the deployer holds no role and no LP shares (until the Safe accepts, it is still the
DCA's current owner). The script reads everything back and fails if any of this
is not so.

### Why these choices

- **USDC/WETH, not USDC/native ETH.** The app (`frontend/src/config/contracts.ts`: `usdc` and
  `weth` `0x4200…0006`, decimals 6/18), the SDK (`PoincareDeployment.usdc/weth`) and PoincareDCA
  (two ERC-20 `token0`/`token1`, approvals per fill) all model the pool as two ERC-20s; a native
  pool would put `address(0)` in currency0, which none of them handles. The hook and router
  support native ETH, so a native pool can be added later as a second pool.
- **Launch factory in.** The README lists it in the deployment set, the app already has a Base
  `launchFactory` slot, and it holds no funds: it can only open pools for tokens the Safe lists,
  and it is governed from the first block. Nothing is exposed until the Safe lists a token.
  It has had internal review rounds only (SECURITY.md, *Launch pools*), not the external ones the
  hook had; if that matters for launch day, deploy without it and add it later with
  `script/DeployPoincareLaunchFactory.s.sol`.
- **Governance in the same run.** No window in which the deployer key alone controls a live,
  seeded pool. The DCA goes to the Safe directly (no timelock) because its owner powers (pause,
  keeper list) must act at once; Ownable2Step means a wrong Safe address can never take it.

## Environment

| Variable | | Meaning |
|---|---|---|
| `CONFIRM_MAINNET=1` | required | The script refuses to run on 8453 without it |
| `DEPLOYER` | required | The broadcasting address (its key is given to forge, never to the script) |
| `SAFE` | required | The Safe on Base: 2 or more signatures, the deployer not among its owners. The run prints its owners: compare them with your list. The seed can only ever go to this address |
| `SEED_PRICE_USDC` | required when seeding | Today's market price in whole USDC per WETH (e.g. `3412`); the seed ratio must be within 2% of it, and within 3% of Chainlink's ETH / USD on Base |
| `SEED_USDC`, `SEED_WETH` | required | Seed amounts in base units (USDC 6 decimals: `300000000000` = 300,000 USDC). Their ratio must be 500–100,000 USDC per WETH, which catches a decimals slip |
| `ALLOW_UNSEEDED=1` | optional | Deploy with no seed (the first depositor then sets the price) |
| `PROTOCOL_RECIPIENT` | optional | Revenue recipient; default `SAFE`. Not the deployer or a token |
| `KEEPER` | optional | DCA keeper to allowlist; default none (the Safe can add one later) |
| `TIMELOCK_DELAY` | optional | Seconds, default 172800 (2 days), 1 to 30 days |
| `MIN_SLICE_USDC`, `MIN_SLICE_WETH` | optional | DCA minimums in base units; default 1 USDC, 0.0005 WETH; 0.1 to 1000 USDC and 0.00001 to 1 WETH |
| `DEPLOY_LAUNCH_FACTORY` | optional | `true` (default) or `false` |
| `QUOTES` | optional | Factory quotes besides native ETH, comma-separated; default WETH,USDC |

The deployer needs ETH for gas (the hook mining runs locally, but the factory's constructor alone
is several million gas) plus `SEED_USDC` USDC and `SEED_WETH` WETH (wrap ETH first).

## Steps, in order

| # | Who | What |
|---|---|---|
| 1 | Safe owners | Have the Safe on Base, with the intended owners and threshold |
| 2 | Deployer | Fund the deployer: ETH for gas, the seed USDC and WETH |
| 3 | Anyone | Dry run (simulation only, no key needed, nothing is sent): |

```bash
CONFIRM_MAINNET=1 DEPLOYER=0x... SAFE=0x... SEED_USDC=... SEED_WETH=... SEED_PRICE_USDC=... [KEEPER=0x...] \
FOUNDRY_PROFILE=deploy forge script script/DeployPoincareBase.s.sol:DeployPoincareBase \
  --rpc-url $BASE_RPC
```

| # | Who | What |
|---|---|---|
| 4 | Deployer signs | Same command plus `--broadcast --slow` and the deployer's signer (`--ledger`, or `--account <name>` from a keystore made with `cast wallet import <name> --interactive`; never `--private-key`, which lands in shell history and `ps`). It is 32 transactions, so a Ledger asks 32 times: a keystore on a clean machine is easier for a wallet used once. Run this command one time only: after any interruption use `--resume` (*If the run stops halfway*). Writes `deployments/base.json`, `base-router.json`, `base-dca.json`, `base-governance.json` |
| 5 | Anyone | Write the Safe batch: `NETWORK=base SAFE=0x... forge script script/SafeAcceptOwnershipBatch.s.sol --rpc-url $BASE_RPC` (it checks on Base that the DCA is offered to that Safe) → `deployments/safe/base-dca-accept-ownership.json` |
| 6 | Safe owners sign | Safe{Wallet} → Apps → Transaction Builder → drag in the file → check the target is the `poincareDCA` of `base-dca.json` and the call is `acceptOwnership()` → create batch → owners sign up to the threshold → execute |
| 7 | Anyone | Send the seed's LP shares to the Safe: `cast send <poolOpener> "release(address)" <hook> --rpc-url $BASE_RPC` from any wallet with a little ETH, 25 blocks (5 s) after the deposit. `poolOpener` is in `base-governance.json`. Until then nobody can withdraw the seed |
| 8 | Anyone | `forge script script/DeployPoincareBase.s.sol:DeployPoincareBase --sig "check()" --rpc-url $BASE_RPC`. It reads every contract, owner and role back from Base and fails on any difference. It also fails while the pool holds under 100 USDC, is priced more than 5% from Chainlink, or the deployer or the opener still holds LP shares |
| 9 | Anyone | Verify the source: the step 4 command with `--resume --verify --etherscan-api-key $BASESCAN_KEY` in place of `--broadcast` (not rehearsed: it needs the real explorer) |
| 10 | Maintainer | `node script/set-base-addresses.mjs <supabase project ref>` fills the app, the SDK and the CSP from the JSON files. Then `pnpm --dir packages/sdk sync:frontend && pnpm --dir packages/api bundle:edge`, run the checks and commit. From this commit on the site's security policy allows the Base project, so a testnet build stops at `check-csp`: build the testnet site from an earlier commit or add its origin back |
| 11 | Maintainer | Submit the hook at developers.uniswap.org/hook-allowlist. Uniswap's interface and API route through a hook with custom swap amounts only once it is listed |

The JSON files are written during forge's simulation, before anything is sent, and an anvil fork of
Base also reports chain 8453. `set-base-addresses.mjs` refuses them unless forge's broadcast record shows
every transaction mined; still check each address on Basescan (or `cast code <addr> --rpc-url $BASE_RPC`)
before step 10. Never `--broadcast` a rehearsal to a fork from this checkout.

### Changing the platform fee

The pool keeps one sixth of its trading fee for `PROTOCOL_RECIPIENT` from the first swap: 0.015% of a
trade at the 0.09% floor, $150 per $1M traded, out of the fee and never on top of it. One sixth is what
Uniswap's v3 WETH/USDC pools on Base charge at 0.30% and 1%; at 0.01% and 0.05% they charge a quarter
(read from the pools, block 77506043). To change it later, from 0 to 2,500 bps of the fee (25%):

```bash
FEE_BPS=1667 forge script script/SafeSetPlatformFee.s.sol --rpc-url $BASE_RPC
```

It checks the change on Base and writes two Safe Transaction Builder files, sent like step 6:
`base-platform-fee-1-schedule.json` now, `base-platform-fee-2-execute.json` two days later. `SPREAD_BPS`
changes our share of the trend spread in the same call. Collecting needs no signature: anyone can call
`collectProtocolRevenue()` on the hook, and it pays only `PROTOCOL_RECIPIENT`. Launch pools keep their own
setting (`setDefaultRevenue` for new pools, `setRevenue` for live ones, on the factory): 0 of the fee today.

### In an emergency

Two Safe signatures stop trading at once, with no delay:

| Call | On | Stops |
|---|---|---|
| `setPaused(true)` | PoincareHook | Swaps and new deposits. Withdrawals stay open |
| `setPaused(true)` | PoincareDCA | New plans and fills. Cancelling stays open |
| `setPaused(hook, true)` | PoincareLaunchFactory | One launch pool |

Keep these three as saved batches in the Safe's Transaction Builder, and practise on the testnet first.
The Safe resumes the DCA itself. Resuming the hook or a launch pool goes through the timelock and takes two days.

### Rehearsal (2026-12-31)

Local fork of Base with ETH at $1,643, a 2-of-3 Safe and a seed of 16,430 USDC and 10 WETH.

| Checked | Result |
|---|---|
| Deploy with factory | 32 transactions, about 0.0003 ETH at 0.008 gwei. Have at least 0.01 ETH on the deployer |
| Stopped after 0, 4, 7, 8, 20 and 31 transactions | `--resume` finishes each one, and `check()` passes |
| Someone else opening the pool, or taking the seed's shares | Refused; the shares can only go to the Safe |
| `check()` on a drained pool, a price pushed off the market, an extra keeper, leftover shares | Fails on each |
| Safe acceptance and `check()` | Every contract, owner and role matches |
| App, production Base build (2026-12-30) | Swap both ways, deposit, withdraw, create and cancel a plan |
| Platform fee and DCA fee (2026-12-31, ETH at $1,641) | A 0.1 WETH sale pays its Lens quote to the unit and leaves us 0.000015003 WETH, collected by a stranger and received by the Safe. The two Safe files change the rate: refused before two days, applied after; refused above 25% or straight from the Safe |
| Pause (2026-12-30) | Swaps revert and withdrawals succeed |
| Resume (2026-12-30) | Refused from the Safe directly, refused before the delay, works after two days |

### If the run stops halfway

Forge stops at the first failed or unsent transaction; what already landed stays. A second plain run
creates a second set of contracts and overwrites the JSON files, so use `--resume`.

1. Network or signer failure: re-run the same command with `--resume`. Until it finishes, the deployer
   key may still own the hook or hold roles on its timelock.
2. Can't resume: from the deployer, finish the handover by hand (`renounceRole` x3 on the timelock if it
   already owns the hook), then run `check()`, which fails on any role the deployer kept.
3. A transaction reverted (for example the seed left the deployer before the pool opened): a mined
   transaction cannot be retried and `set-base-addresses.mjs` refuses a run that holds a reverted one. The
   opening and the seed revert together, so no money is in the pool: fix the cause and start over with a new
   deployer wallet. The leftover contracts are empty and unused. If the pool did open, stop and use 2.

The hook and the factory need **no** Safe signature at handover: their timelocks accept ownership
inside step 4. From then on any owner action on them (revenue split, recipient, quotes, guardian,
unpause) is a timelock proposal by the Safe, executable after the delay; a pause is a direct Safe
call (guardian).

## Backend for Base (its own Supabase project)

Mainnet and testnet share no database, key or function: Base gets a new Supabase project.

1. Create the project and run `frontend/supabase/baseline.sql` in its SQL editor. Run `cron.sql` last,
   once the functions are deployed and the contracts are live.
   `baseline.sql` refuses to run on a project that already has tables, and records `base` in
   `public.network`.
2. Testnet project, once: run `migration_010_indexer.sql`, `migration_011_network.sql`,
   `migration_012_hardening.sql` and `migration_013_launch_swaps.sql` from `frontend/supabase/`, in that order, before deploying functions
   from this commit, then `cron.sql`. The indexer, keeper and report now check `public.network` against
   `POINCARE_NETWORK` and write nothing on a mismatch (or when the row is missing).
3. Function secrets on the Base project: `POINCARE_NETWORK=base`, its own `POINCARE_RPC_URL`,
   `CRON_SECRET`, `KEEPER_PRIVATE_KEY` (a new keeper wallet, never the testnet one), `GEMINI_API_KEY`.
   Full list: [`frontend/supabase/README.md`](./frontend/supabase/README.md).
4. Site build for Base: `VITE_NETWORK=base`, `VITE_RPC_URL` (your own RPC key, limited to the site's domain;
   required, and not `mainnet.base.org`, which the site uses as its second, independent source),
   `VITE_SUPABASE_URL` and the publishable key of the Base project. Add that project's `https://` and `wss://` origins to `connect-src` in
   `frontend/vercel.json`: `pnpm build` runs `scripts/check-csp.mjs` and stops until you do.
   Until the Base addresses are in `contracts.ts`, the site says Poincaré is not live yet, uses no backend, and builds without these
   values. With the addresses in, a build missing any of them fails and the previous site stays up.
   Vercel previews build the testnet site until you set `VITE_NETWORK=base` (and the values above) for the Preview environment too.
5. `frontend/scripts/test-schema.sh` builds both databases locally and checks they agree.

## Unichain Sepolia

`deployments/safe/unichain-sepolia-dca-accept-ownership.json` is the same batch for the testnet DCA
`0xd04B1e9aeF69ab0475309C1fd17E650dFdb02aF1` (chain 1301), recorded for the Safe
`0x2f27C36B07577c7d3cA1AD15829F82eC8a805F9F`. The repo's records (README, SECURITY.md) say the DCA
was offered to that Safe and is pending `acceptOwnership`; this file was generated without reading
the chain. Before signing, check `pendingOwner()` on the explorer: if it is already zero and
`owner()` is the Safe, the step is done and the batch would only revert.

Regenerate: `NETWORK=unichain-sepolia SAFE=0x... forge script script/SafeAcceptOwnershipBatch.s.sol`
(`DCA` and `CHAIN_ID` override the values read from `deployments/<NETWORK>-dca.json`).
