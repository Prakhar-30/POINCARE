# Poincaré

[![Test Suite](https://github.com/Prakhar-30/POINCARE/actions/workflows/test.yml/badge.svg)](https://github.com/Prakhar-30/POINCARE/actions/workflows/test.yml)

**A Uniswap v4 pool that protects liquidity providers from losing money to price trends.**

[App](https://www.poincaretrade.in) · [Docs](https://www.poincaretrade.in/docs) ·
[Results and method](./BACKTESTING.md) · [Security](./SECURITY.md) · [Integrating](./INTEGRATING.md)

> **Status:** live on Unichain Sepolia; preparing for mainnet.

---

## What it does

When a market trends, liquidity providers lose money: arbitrageurs keep buying from them at stale
prices as the price walks away. Ordinary pools charge everyone the same fee in every market, so
they cannot tell this costly flow apart from normal trading.

Poincaré can. It watches its own price, recognises when a genuine trend has started, and charges a
small extra spread only to trades pushing with that trend. LPs keep the spread. Everyone else, and
everyone in a calm market, trades at the plain pool price.

- **For LPs:** you earn on top of normal fees, exactly when an ordinary pool would be losing value.
- **For traders:** in a calm market, or trading against the trend, you pay nothing extra.
- **For integrators:** it is a standard v4 pool. The canonical `V4Quoter` prices it correctly, and
  a view-only quoter is provided.

It needs no oracle, keeper or off-chain operator. Its only input is the pool's own price. Its
pricing rules are fixed at deployment and the extra spread has a hard cap. The owner, a multisig behind
a timelock, can only set the protocol's share (at most 25%) and pause swaps and deposits, never withdrawals.

## Results

There are two kinds of result. Neither is live trading with real funds.
[`BACKTESTING.md`](./BACKTESTING.md) explains how each one is measured and what its limits are.

**1. On-chain replay through the deployed pool.** We replayed four years of real ETH/USDC prices
against the deployed contract as real swaps. As of 10 December 2026:

| Swaps | Volume | Extra earned by LPs | Volume that paid extra |
|---:|---:|---:|---:|
| 1,490 | $48.5M | **$502,364** | 22.9% |

Demo tokens; 99.6% of the volume is the replay. Live figures are on the
[Analytics page](https://www.poincaretrade.in/app?tab=analytics).

**2. Backtests on historical prices.**

| Study | Result |
|---|---|
| **Four years of ETH/USDC** (2022 to 2026), a $2M position | **+6.44%** LP value over an ordinary 0.30% pool ($185,167), with arbitrageurs taking **32% less**. Ahead in each of the four years. |
| **Twelve months**, against a volatility fee that costs traders the same | Poincaré keeps **45% more** value for LPs. The volatility fee cuts raw arbitrage slightly more (5.66% vs 4.67%), and both numbers are reported. |
| **First day of 60 token launches**, against a fixed fee that costs traders the same | LPs keep **about 1.5% more** of the pool, ahead on 25 to 27 of the 30 launches held out from choosing the setting. |

![LP value over four years](public/fouryear/lp_value.png)

*A $2,000,000 position over four years of real ETH/USDC prices. The lower panel shows each pool
against the 0.30% pool. The advantage builds steadily rather than arriving in one episode.*

Data, pools compared, scoring, fairness controls, limits and commands to reproduce:
**[`BACKTESTING.md`](./BACKTESTING.md)**.

## Use it

| | |
|---|---|
| **App** | Trade, provide liquidity and see live analytics at [poincaretrade.in](https://www.poincaretrade.in) |
| **TypeScript SDK** | [`@poincaretrade/sdk`](./packages/sdk): pool state, quotes, swaps and trend alerts |
| **AI agents** | [`@poincaretrade/mcp`](./packages/mcp): an MCP server for Claude and other agents |
| **HTTP API** | Pool state and quotes over plain HTTP, with no API key. See the [docs](https://www.poincaretrade.in/docs) |
| **Routers and aggregators** | [`INTEGRATING.md`](./INTEGRATING.md) |

## Deployment

Unichain Sepolia (chain 1301), on the canonical v4 `PoolManager`
`0x00B036B58a818B1BC34d502D3fE730Db729e62AC`, deployed at block 70529644 (16 December 2026),
with every change through the 2026-12 internal audit.

| Contract | Address |
|---|---|
| Hook | `0x50060b3dCcDD222767aAdeAAB324343f7C746A88` |
| Lens (view quoter) | `0x58D20C4deC23498A369109BccbeE2D2559B7D4bd` |
| PoincareDCA | `0xd04B1e9aeF69ab0475309C1fd17E650dFdb02aF1` |
| Launch factory | `0x571426c6DE5231931FddC39388748842Ade8BaD9` |
| Safe (guardian, revenue) | `0x2f27C36B07577c7d3cA1AD15829F82eC8a805F9F` |
| Timelock (owns the hook) | `0xF51Bb4FE7E56eC0384633904db2Abea7dCB1dF21` |
| Timelock (owns the factory) | `0xbA28C344ea69164a2fb8Df6bAeCE7C2340B3e44b` |

Full record: [`deployments/unichain-sepolia.json`](./deployments/unichain-sepolia.json) and
[`deployments/unichain-sepolia-dca.json`](./deployments/unichain-sepolia-dca.json).

## Security

The core contracts (the hook, the Lens quoter and their five libraries) have had two independent
checks, every finding fixed and each fix guarded by a regression test:

- **Pre-audit scan by Olympix**, sponsored by the Uniswap Foundation Security Fund: nine findings,
  none high.
- **Independent scoped review by SFS-Labs** (October 2026): no critical, high or medium issues;
  two low findings, both fixed.

**Additions since the reviews.** Each ships with its own unit, fuzz, invariant and
attack-simulation tests, and went through further rounds of security review, with every
finding reproduced in a regression test:

- **Hardening (v2).** The trend spread winds down over several blocks instead of switching off in
  one, a small minimum fee applies in quiet markets, new deposits are locked briefly against
  same-block liquidity sniping, and a DCA fill will not land right after someone moves the price
  against it in the same block. [Details](./SECURITY.md#changes-after-the-reviews-v2-hardening).
- **Protocol revenue and emergency pause (v3).** The protocol can take a share of the fee and
  spread that traders already pay, capped at 25%; the deploy takes 0.3% of the spread and
  one sixth of the fee; LPs keep the rest, and no trader pays more for it. An owner (a timelock behind a
  multisig) or a guardian can pause swaps and deposits in an emergency; resuming takes the
  timelock, so it is public in advance. Withdrawals are never paused. There is no upgrade path:
  in an incident the pool is paused, LPs withdraw, and a fixed version launches at a new address.
  [Details](./SECURITY.md#v3-protocol-revenue-and-emergency-pause).
- **DCA.** Spread-aware recurring buys and sells that hold only each order's own budget, with no
  admin withdrawal. Each fill pays the protocol 0.10%, a ceiling fixed in the contract; refunds pay
  nothing. [Details](./DCA.md#the-fill-fee-v4).
- **Launch pools.** Teams launching a token can open a Poincaré pool for it next to the ones they
  already run, once the token is listed: same hook, tuned for a token's first days. The factory
  holds no funds and cannot touch pricing or withdrawals.
  [Details](./SECURITY.md#launch-pools-poincarelaunchfactory).

Details, the supported-token policy and how to report a vulnerability: [`SECURITY.md`](./SECURITY.md).

## Limits

- **Best for liquid, volatile pairs** such as ETH/USDC. Pegged pairs benefit little, and thin
  pairs are easier to move.
- **Standard ERC-20 tokens and native ETH only.** Fee-on-transfer and rebasing tokens are not
  supported.
- **Full-range liquidity.** Simpler to hold, but less capital-efficient than a concentrated
  position.
- **Backtests are not promises.** Real markets can behave differently from history.

## Repository

| Path | Contents |
|---|---|
| `src/` | Solidity contracts: the hook, the Lens quoter and the DCA periphery |
| `test/` | Foundry tests: unit, fuzz, invariant, regression and fork |
| `packages/` | The SDK, MCP server and HTTP API |
| `frontend/` | The web app and docs site |
| `analysis/` | Backtest data and plotting scripts |

## Build and test

Requires [Foundry](https://book.getfoundry.sh/).

```bash
git clone --recursive https://github.com/Prakhar-30/POINCARE.git
```

```bash
cd POINCARE && forge build
```

```bash
forge test
```

## Roadmap

- Re-validate the settings at per-block cadence; the backtests use four-hour bars.
- Router and aggregator integration, and more pools.
- Mainnet launch.

## Background

Poincaré won the Uniswap Hook Incubator (UHI10) hookathon and took 1st place in Uniswap's
Continuity track at ETHGlobal Mumbai 2026. It was scaffolded from Uniswap's
[`v4-template`](https://github.com/Uniswap/v4-template).

## License

[MIT](./LICENSE). Contracts deployed and verified before the switch from BUSL-1.1 carry a
`BUSL-1.1` header in their explorer source; the code is otherwise identical. Third-party code
under `lib/` keeps its own licenses.
