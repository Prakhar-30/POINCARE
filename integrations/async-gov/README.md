# Poincaré × Async Swap: a $GOV pilot pool

How $GOV would integrate with Poincaré, without touching the launch liquidity basestonk manages.

## The short version

- **A pilot pool, next to the launch pool.** Uniswap v4 fixes a pool's hook when the pool is created, so no hook can be attached to GOV's existing pool. Instead, the treasury opens a second pool, GOV/WETH on Poincaré, and seeds it with a small slice. The launch pool and its manager are unaffected.
- **Four transactions from the treasury**, all in one proposal: open the pool, approve two tokens, and add liquidity. The full list is in [PROPOSAL.md](PROPOSAL.md).
- **Exit at any time.** After a short lock on a fresh deposit (10 blocks, about 20 seconds on Base), the treasury can withdraw everything. Withdrawals can never be paused, not even by Poincaré.
- **What it changes for LPs.** In a confirmed trend, swaps that push with the trend pay a spread on top of the fee. That spread stays in the pool for LPs. Every other swap pays the normal fee. The spread works in both directions: buys pay it in a run-up, sells pay it in a sell-off.

## What it would have done for GOV

We replayed GOV/WETH's own history from launch (Nov 18, 2026: 697 hours, of which 256 had trades) through three pools. Each hour, an arbitrageur moves the pool to GOV's real price, then one ordinary trade of a set size happens. All three pools hold the same starting liquidity.

| Ordinary trade size | Plain 0.3% pool | Plain 1% pool | Poincaré launch pool |
|---|---|---|---|
| 0.25% of the pool | −1.4% | +1.7% | **+18.0%** |
| 1% of the pool | −0.1% | +5.7% | **+20.2%** |
| 4% of the pool | +5.6% | +24.0% | **+40.6%** |

The table shows LP value at the end against simply holding the tokens.

- **Arbitrage loss:** about 10% to 12% lower than the plain 0.3% pool.
- **What it costs traders:** about 1.6× to 3× what the plain 1% pool charges. Most of that extra comes from GOV's launch spike, when the spread was on for 30% of hours (1% trade size).
- **Mostly a launch-spike result.** With trading as quiet as it is now, any pool earns little. Poincaré's edge shows when trading picks up and price trends.

Data: GeckoTerminal hourly closes. The replay runs the same contracts as the live pools: [`fetch_pilot.py`](../../analysis/simulation/fetch_pilot.py), [`LaunchBacktest.t.sol`](../../test/launch/LaunchBacktest.t.sol), results in [`analysis/simulation/pilots/async-gov/`](../../analysis/simulation/pilots/async-gov/).

## The proposal, tested on Base

[`test/integrations/AsyncGovPilot.t.sol`](../../test/integrations/AsyncGovPilot.t.sol) runs the proposal on a fork of Base mainnet. It uses Uniswap v4's live PoolManager and router, WETH, and the live price of GOV's launch pool:

1. Poincaré lists GOV.
2. The treasury opens the GOV/WETH pool.
3. The treasury seeds it with 0.5 WETH and GOV at the launch pool's price.
4. Traders buy and sell through Uniswap's router.
5. The treasury withdraws everything, and gets back more than it put in, valued at the launch price.

A second test checks that nobody can open a Poincaré pool for an unlisted token. That keeps out an impostor GOV pool.

```bash
BASE_RPC_URL=https://mainnet.base.org forge test --match-path test/integrations/AsyncGovPilot.t.sol -vv
```

**One caveat.** GOV is a Base-native token: its contract code is the single byte `0xef`, and Base's node runs its transfers. A local test EVM can't run that, so the test places a standard ERC-20 at GOV's address. On Base itself we need to confirm one thing (question 1 below).

## Where things stand, plainly

- **Poincaré runs on Unichain Sepolia testnet today.** The Base pilot needs our Base deployment first: the pool factory, with a Safe multisig and timelock as admin. We deploy it once a partner is ready to go.
- **Internal security work so far:** two rounds of internal review, and randomized attack testing after each. **There has been no external audit yet.** For real treasury funds we would keep the pilot small, or wait for the audit.
- **Fees:** Poincaré keeps 0.3% of the spread and none of the trading fee.
- **Routing:** the pool is a normal Uniswap v4 pool, so any router that supports v4 hook pools can send trades to it. How much flow it gets depends on routing, as for any second pool.

## Questions for Async Swap

1. **Transfer behaviour.** Does GOV move exactly the amount sent on every transfer, with no fee, rebase or block list? Poincaré only lists tokens that do.
2. **Who executes.** Which address would execute the proposal: a Safe, a Governor or a timelock? Who holds the GOV and WETH for the pilot?
3. **Pilot size.** How large a slice? The test uses 0.5 WETH plus GOV at the market price, about half the size of today's launch pool.

## Code

- Hook: [`src/PoincareHook.sol`](../../src/PoincareHook.sol)
- Pool factory, for listed tokens only: [`src/periphery/PoincareLaunchFactory.sol`](../../src/periphery/PoincareLaunchFactory.sol)
- Docs: https://www.poincaretrade.in/docs
