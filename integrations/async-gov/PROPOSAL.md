# Draft proposal: pilot a Poincaré GOV/WETH pool

*Draft for Async Swap governance. Amounts and addresses marked `<…>` are filled in before posting.*

## Summary

Seed a small GOV/WETH pool on Poincaré, a Uniswap v4 hook built for launch liquidity, with `<X> WETH` and the matching GOV from the treasury, as a pilot alongside the existing launch pool. The launch pool and its management do not change. The treasury can withdraw the pilot liquidity at any time.

## Motivation

In GOV's launch pool, LPs earn the 0.3% fee. During GOV's launch run-up, arbitrageurs took more value from them than those fees paid. In a Poincaré pool, swaps that push with a confirmed trend pay a spread on top of the fee, and that spread stays with LPs. Replaying GOV/WETH's own history since launch:

- **LP value against holding:** about +20% in a Poincaré pool, against about 0% in a plain 0.3% pool (at an ordinary trade size of 1% of the pool).
- **Arbitrage loss:** about 10% lower.
- **Trade-off:** traders who buy into a run-up or sell into a sell-off pay more, about 2× what a plain 1% pool charges. Everyone else pays the normal fee.

Method and data: [README.md](README.md).

## Specification

Executed by `<treasury / timelock address>` on Base, in one batch:

| # | To | Call | Purpose |
|---|---|---|---|
| 1 | Poincaré factory `<address>` | `createPool(GOV, WETH, <salt>)` | Opens the GOV/WETH Poincaré pool. Returns the pool's address `<pool>`. Anyone may call it once Poincaré has listed GOV. |
| 2 | WETH `0x4200000000000000000000000000000000000006` | `approve(<pool>, <X WETH>)` | |
| 3 | GOV `0xb200000000000000000000fc69049724cbaa631f` | `approve(<pool>, <GOV amount>)` | GOV amount = X × the launch pool's price at execution. |
| 4 | `<pool>` | `addLiquidity((<X WETH>, <GOV>, <min WETH>, <min GOV>, <deadline>, -887220, 887220, 0))` | Seeds the pool. The first deposit sets its price, so it matches the launch pool. |

If Poincaré has already opened the pool, step 1 is skipped and step 4 uses the existing pool, with minimum amounts that protect the deposit.

**Exit**, at any time by a later proposal or the executor: `removeLiquidity((<shares>, <min WETH>, <min GOV>, <deadline>, -887220, 887220, 0))` on `<pool>`. Withdrawals cannot be paused by anyone.

## Risks

- **Smart contract risk.** Poincaré has had internal reviews and randomized attack testing, but **no external audit yet**. The pilot size should reflect that.
- **Split liquidity.** Liquidity in the pilot is not in the launch pool. At a small size, the effect on GOV's price depth is small.
- **Routing.** The pool earns from the trades routers send it. Volume isn't guaranteed.
- **Admin powers.** Poincaré's admin is a Safe behind a timelock. It can pause new swaps and deposits in an emergency, and it sets Poincaré's share: 0.3% of the spread, capped at 25%. It cannot touch pool funds, change pricing, or block withdrawals.

## Success criteria, after `<30>` days

LP value of the pilot against holding, against the launch pool's over the same period; volume routed to the pilot; and the treasury's decision to extend, grow or exit.
