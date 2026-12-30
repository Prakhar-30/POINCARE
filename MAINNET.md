# Base mainnet: deploy and hand over

How Poincaré goes to Base (chain 8453), who signs what, and in what order. Nothing here has been
run against Base: the script has been exercised locally only (`test/BaseDeploy.t.sol`).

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
   five permission flags, with the same pinned configuration as the testnet
   (`test/DeployedConfig.t.sol`). Pool: **USDC/WETH**, both ERC-20, dynamic fee, tick spacing 60.
   On Base WETH sorts first, so currency0 is WETH and currency1 USDC. Protocol cut: 0.3% of the
   spread, none of the fee.
2. **PoincareLens** on the hook.
3. Pool initialized by the deployer (the only allowed initializer), then seeded with
   `SEED_USDC` / `SEED_WETH`: exact approvals, exact minimums. The deployer receives the seed LP
   shares; they are locked for 10 blocks (about 20 s on Base) and can be moved after that.
4. **PoincareRouter** on the PoolManager.
5. **PoincareDCA** on that Lens and router, minimum slice 1 USDC (6 decimals) and 0.0005 WETH;
   `KEEPER` allowlisted if given.
6. **Governance**: the hook is handed to a `TimelockController` (2-day delay by default) whose only
   proposer, canceller and executor is the Safe; the timelock accepts in the same run. The Safe
   becomes guardian (pause at once) and revenue recipient. The DCA is **offered** to the Safe
   (`transferOwnership`, Ownable2Step): it stays with the deployer until the Safe calls
   `acceptOwnership()`.
7. **PoincareLaunchFactory**, with native ETH, WETH and USDC as quotes, handed to its own
   timelock the same way, the Safe as guardian. Skip with `DEPLOY_LAUNCH_FACTORY=false`.

After the run the deployer holds no role (it only holds the seed LP shares and, until the Safe
accepts, the DCA's current ownership). The script reads everything back and fails if any of this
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
| `SAFE` | required | The Safe on Base: must have code and answer `getThreshold()`, must not be the deployer |
| `SEED_PRICE_USDC` | required when seeding | Today's market price in whole USDC per WETH (e.g. `3412`); the seed ratio must be within 2% of it |
| `SEED_USDC`, `SEED_WETH` | required | Seed amounts in base units (USDC 6 decimals: `300000000000` = 300,000 USDC). Their ratio must be 500–100,000 USDC per WETH, which catches a decimals slip |
| `ALLOW_UNSEEDED=1` | optional | Deploy with no seed (the first depositor then sets the price) |
| `PROTOCOL_RECIPIENT` | optional | Revenue recipient; default `SAFE` |
| `KEEPER` | optional | DCA keeper to allowlist; default none (the Safe can add one later) |
| `TIMELOCK_DELAY` | optional | Seconds, default 172800 (2 days), at least 1 day |
| `MIN_SLICE_USDC`, `MIN_SLICE_WETH` | optional | DCA minimums in base units; default 1 USDC, 0.0005 WETH |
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
CONFIRM_MAINNET=1 DEPLOYER=0x... SAFE=0x... SEED_USDC=... SEED_WETH=... [KEEPER=0x...] \
FOUNDRY_PROFILE=deploy forge script script/DeployPoincareBase.s.sol:DeployPoincareBase \
  --rpc-url $BASE_RPC
```

| # | Who | What |
|---|---|---|
| 4 | Deployer signs | Same command plus `--broadcast --slow` and the deployer's signer (`--ledger`, or `--account <name>` from a keystore made with `cast wallet import <name> --interactive`; never `--private-key`, which lands in shell history and `ps`). Writes `deployments/base.json`, `base-router.json`, `base-dca.json`, `base-governance.json` |
| 5 | Anyone | Write the Safe batch: `NETWORK=base SAFE=0x... forge script script/SafeAcceptOwnershipBatch.s.sol` → `deployments/safe/base-dca-accept-ownership.json` |
| 6 | Safe owners sign | Safe{Wallet} → Apps → Transaction Builder → drag in the file → check the target is the `poincareDCA` of `base-dca.json` and the call is `acceptOwnership()` → create batch → owners sign up to the threshold → execute |
| 7 | Anyone | Check on Basescan: `PoincareDCA.owner()` is the Safe and `pendingOwner()` is zero |
| 8 | Maintainer | Fill `frontend/src/config/contracts.ts` (`hook`, `lens`, `router`, `dca`, `launchFactory`, `deployBlock`) and the SDK's Base entry from the JSON files; set the API/keeper secrets (DCA.md, *Deploy*) |
| 9 | Deployer (optional) | After 10 blocks, move the seed LP shares wherever they should live |

The JSON files are written during forge's simulation, before anything is sent, and an anvil fork of
Base also reports chain 8453. `set-base-addresses.mjs` refuses them unless forge's broadcast record shows
every transaction mined; still check each address on Basescan (or `cast code <addr> --rpc-url $BASE_RPC`)
before step 8. Never `--broadcast` a rehearsal to a fork from this checkout.

### If the run stops halfway

Forge stops at the first failed or unsent transaction; what already landed stays. Never start a fresh
run (new nonces, new addresses).

1. Network or signer failure: re-run the same command with `--resume`. Until it finishes, the deployer
   key may still own the hook or hold roles on its timelock.
2. Can't resume: from the deployer, finish the handover by hand (`renounceRole` x3 on the timelock if it
   already owns the hook), then run `check()`, which fails on any role the deployer kept.
3. The seed reverted because someone deposited first: the pool is governed but priced by that deposit.
   Swap it back to the market price through PoincareRouter (cheap against dust), then add the seed at the
   pool's ratio with fresh minimums. Fix or delete `deployments/base*.json` before `set-base-addresses.mjs`.

The hook and the factory need **no** Safe signature at handover: their timelocks accept ownership
inside step 4. From then on any owner action on them (revenue split, recipient, quotes, guardian,
unpause) is a timelock proposal by the Safe, executable after the delay; a pause is a direct Safe
call (guardian).

## Backend for Base (its own Supabase project)

Mainnet and testnet share no database, key or function: Base gets a new Supabase project.

1. Create the project, then SQL editor: run `frontend/supabase/baseline.sql`, then `cron.sql`.
   `baseline.sql` refuses to run on a project that already has tables, and records `base` in
   `public.network`.
2. Testnet project, once: run `frontend/supabase/migration_011_network.sql` before deploying
   functions from this commit. The indexer, keeper and report now check `public.network` against
   `POINCARE_NETWORK` and write nothing on a mismatch (or when the row is missing).
3. Function secrets on the Base project: `POINCARE_NETWORK=base`, its own `POINCARE_RPC_URL`,
   `CRON_SECRET`, `KEEPER_PRIVATE_KEY` (a new keeper wallet, never the testnet one), `GEMINI_API_KEY`.
4. Site build for Base: `VITE_NETWORK=base`, `VITE_SUPABASE_URL` and the publishable key of the
   Base project. Add that project's `https://` and `wss://` origins to `connect-src` in
   `frontend/vercel.json`: `pnpm build` runs `scripts/check-csp.mjs` and stops until you do.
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
