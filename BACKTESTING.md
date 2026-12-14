# How Poincaré's results are measured

Every performance figure we publish comes from one of three sources. This page explains each one:
the data it uses, what it compares, how it scores the result, and its limits. Any page that shows
a result links here.

| Source | What it is | Real money? | Where it is shown |
|---|---|---|---|
| [On-chain replay](#1-the-on-chain-replay-live-testnet-pool) | Historical ETH/USDC price moves executed as real swaps against the deployed contract on testnet | No, test tokens | The app's Analytics page |
| [Four-year backtest](#2-the-four-year-backtest) | A simulation of an LP position over four years of real ETH/USDC prices | No | README, docs |
| [Twelve-month matched-cost backtest](#3-the-twelve-month-matched-cost-backtest) | A simulation on the real Uniswap v4 contracts, against a fee that costs traders the same | No | README, docs |

None of these is a record of live trading with real funds. Poincaré runs on Unichain Sepolia, a
test network.

---

## 1. The on-chain replay (live testnet pool)

**What it is.** After the contract was deployed to Unichain Sepolia on 26 October 2026, we
replayed real Binance ETH/USDC prices from October 2022 to November 2026, one step per day,
against it. Each step is a real swap through a router, the deployed contract and the canonical
Uniswap v4 `PoolManager`, exactly as a user's swap would run. The replay ran between 26 October
and 7 November 2026 from two wallets. The script is
[`frontend/replay.mjs`](./frontend/replay.mjs).

The Analytics page labels each replayed trade with the date of the historical price it
reproduces. That is why its chart starts in 2022.

**What it measures.** The pool charges an extra spread only to trades that push with a confirmed
trend, and the LPs keep it. "Extra earned by LPs" is the sum of that spread across every swap. A
plain Uniswap pool charges no such spread, so this is income on top of the normal fees.

**Snapshot, 10 December 2026:**

| | |
|---|---:|
| Swaps | 1,490 |
| Volume | $48.5M |
| Extra earned by LPs | $502,364 |
| Share of volume that paid the extra spread | 22.9% |

The replay accounts for 1,471 of the 1,490 swaps and about 99.6% of the volume. The rest are
trades by users of the app. Live figures: [Analytics](https://www.poincaretrade.in/app?tab=analytics).

**Limits.**
- These are test tokens on a test network, so the dollar amounts are not real money.
- The replay places the trades. Real traders choose when, where and how much to trade, so real
  flow would look different.
- This counts what the pool charged. It does not run a second, plain pool alongside for
  comparison. That comparison is what the two backtests below are for.

---

## 2. The four-year backtest

**Question.** Over four years of real prices, is an LP position in a Poincaré pool worth more
than the same position in an ordinary Uniswap pool?

**Data.** Binance ETH/USDC four-hour closing prices, 19 September 2022 to 18 September 2026:
7,776 bars covering a rally, a long sideways stretch and a 38% drawdown.

**Pools compared.** Each pool starts with the same $2,000,000 position at the same price.

| Pool | What it is |
|---|---|
| Normal pool, 5 bps | An ordinary constant-product pool with a 0.05% fee |
| Normal pool, 30 bps | An ordinary constant-product pool with a 0.30% fee, the baseline |
| Poincaré | The deployed pricing logic with its deployed settings |

**How each four-hour bar is simulated.** The same two things happen in every pool:
1. **An ordinary trader** places one trade of a fixed size. Its direction comes from a fixed
   pseudo-random sequence, so every pool sees exactly the same orders. The trader responds to
   price: the more a pool charges, the less they trade there. Volume falls exponentially with the
   fee, the standard assumption in research on optimal AMM fees. Without this, any fee increase
   would look like free profit.
2. **An arbitrageur** trades the pool back to the market price whenever that is profitable after
   the pool's fees and spread. This is the cost LPs pay when prices move.

**How the result is scored.** At the end, each LP position is valued at the market price. That
single number nets everything an LP experiences: fees earned, spread kept, value lost to
arbitrage, and the effect of holding the assets.

**Keeping it fair.**
- Every pool sees the identical price path and the identical orders.
- **Year by year:** each year is also run as a separate pool, started fresh at that year's opening
  price, so one lucky stretch cannot carry the four-year total.
- **Matched trader cost:** when settings were compared, a gain counted only if the pool's average
  charge to traders stayed the same. A pool that earns more simply by charging more has not
  improved.

**Results.**

| Pool | LP value at the end | Taken by arbitrageurs | vs 30 bps pool |
|---|---:|---:|---:|
| Normal pool, 5 bps | $2,783,380 | $473,696 | −3.09% |
| Normal pool, 30 bps | $2,872,414 | $387,110 | — |
| **Poincaré** | **$3,057,581** | **$264,835** | **+6.44%** |

- LPs finish **$185,167 ahead** of the 30 bps pool.
- Arbitrageurs take **32% less**.

**Year by year** (each year a fresh $2,000,000 position):

| Year | ETH | Normal 5 bps | Normal 30 bps | Poincaré |
|---|---|---:|---:|---:|
| Sep 2022 to Sep 2023 | $1,308 to $2,477 | $2,758,501 | $2,774,002 | **$2,789,939** |
| Sep 2023 to Sep 2024 | $2,469 to $3,920 | $2,527,244 | $2,548,570 | **$2,598,972** |
| Sep 2024 to Sep 2025 | $3,850 to $4,026 | $2,052,180 | $2,073,949 | **$2,122,610** |
| Sep 2025 to Sep 2026 | $4,012 to $2,481 | $1,577,711 | $1,590,641 | **$1,611,189** |

Poincaré is ahead in every year, with less taken by arbitrageurs in all four.

**Limits.**
- **Four-hour bars, not blocks.** The live contract updates every block. A simulation that is
  picked off six times a day is harsher than the chain, but it is not the same market.
- **Trader response is assumed.** How strongly traders react to the fee follows the literature.
  It is not fitted to Poincaré's own users, because there is not yet enough live flow to fit it.
- **The source data has one gap,** from 29 September 2022 to 12 March 2023, which the replay
  treats as a single price step. Re-running from after the gap gives +6.31% instead of +6.44%.
- **The pool keeps about 31% of the ordinary trader flow,** close to the 30 bps pool. The 5 bps
  pool keeps 82% and still ends with the least LP value.
- **It pays for sustained runs, not for how far the price ends up.** It did least in the first
  year, even though ETH nearly doubled, and most in the third, when ETH ended almost where it
  started. This is not a bull-market product.

**The next version (in the source, not deployed).** The protections added after the security
reviews (see [`SECURITY.md`](./SECURITY.md#changes-after-the-reviews-v2-hardening)) were run
through the same harness so a security fix that quietly costs LPs would show up as a number. LP
value ends at **$3,079,221**, 0.71% above the deployed Poincaré (+7.20% vs the 30 bps pool), and
it is ahead in every year (+0.36%, +0.09%, +0.50%, +0.50%). The cost is flow: the pool keeps
about 29% of the ordinary trader flow instead of 31%. The same four-hour-bar caveat applies.
`test_v2_controls` and `test_v2_byYear` in the same file.

Reproduce:

```bash
POINCARE_SWEEP=1 FOUNDRY_PROFILE=sweep forge test --match-path test/optimal/GammaFourYear.t.sol -vv
```

---

## 3. The twelve-month matched-cost backtest

**Question.** Any extra charge reduces what arbitrageurs take, so beating a zero-fee pool proves
little. The real question is narrower: if Poincaré and a conventional fee cost traders the same
amount, which one leaves LPs better off?

**Data.** Binance ETH/USDC four-hour closing prices, 13 September 2025 to 12 September 2026:
2,190 bars, ETH from $4,759 to $2,523 with a low of $1,544.

**Where it runs.** On the real Uniswap v4 `PoolManager` (a local fork of Sepolia), with the actual
hook contract. Every trade is a real v4 swap rather than a formula.

**Pools compared.**

| Pool | What it is |
|---|---|
| Plain pool | Constant product, no fee: the floor |
| Volatility fee | A fee that rises with volatility and is charged to every trade, both directions |
| Poincaré | The deployed pricing logic |

**Keeping it fair.**
- **Matched cost.** The volatility fee is sized so ordinary traders pay the same total as they
  pay in Poincaré: $4,535 against $4,529, within 0.13%. The test fails if the two drift more than
  25% apart, so the comparison cannot quietly become unfair.
- **Out-of-sample.** The trend-detection sensitivity was chosen using only the first six months,
  and the second six months are reported separately. One caveat: two later settings came from
  the four-year study above, which overlaps this year.

**Results.**

| | Poincaré | Volatility fee |
|---|---:|---:|
| Cost to ordinary traders | $4,535 | $4,529 |
| LP value gained vs the plain pool | **+$34,032** | +$23,401 |
| LP value per dollar of trader cost | **7.51** | 5.17 |
| Arbitrage reduced vs the plain pool | 4.67% | **5.66%** |

At the same cost to traders, **Poincaré keeps 45% more value for LPs.**

The table also shows the opposite result, because it is real: the volatility fee reduces raw
arbitrage more (5.66% against 4.67%), in both halves of the year. A fee on every trade blocks
more arbitrage, but it also charges ordinary traders all the time. Poincaré charges only the trades
that are taking value from LPs, which is why it turns the same cost into more LP value.

**Limits.**
- One year of one pair.
- Every pool receives the same ordinary orders, including ones that would really have routed
  elsewhere to avoid Poincaré's spread. This overstates what Poincaré costs ordinary traders, so
  the per-dollar figure above is more likely a floor than a ceiling.

Reproduce:

```bash
python analysis/simulation/fetch_realdata.py
FOUNDRY_PROFILE=sim forge test --match-path test/sim/ForkRealData.t.sol -vv
```

---

## What none of this shows

- **Future returns.** Past prices do not predict future ones.
- **Mainnet behaviour.** Nothing here has run with real funds.
- **Every pair.** All three studies use ETH/USDC. Thin or pegged pairs are expected to benefit less.

Testnet figures and simulations. Not investment advice.
