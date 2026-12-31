# @poincaretrade/sdk

TypeScript SDK for **Poincaré**, a Uniswap v4 hook whose pool charges a spread only to swaps that push
**with** a confirmed trend. Read the trend regime, quote exactly what the router will execute, and run
**spread-aware DCA** orders that wait the spread out and still finish on time.

Live on Unichain Sepolia. Full docs: **https://www.poincaretrade.in/docs**

```sh
npm i @poincaretrade/sdk viem
```

```ts
import { createPoincareClient, recurringOrder } from "@poincaretrade/sdk";

const poincare = createPoincareClient();              // live deployment, public RPC, no keys

const r = await poincare.regime();
// { trend: "down", level: "engaged", chargedSide: "sell", spread: { buy: 0, sell: 0.0431 }, ... }

const q = await poincare.quote("buy", "100");          // 100 USDC -> WETH, to the wei

// Unsigned swap: exact approve (only if short) + router swap with a minimum-received floor
const swap = await poincare.swap.plan("0xYourWallet", "sell", "0.5", { slippageBps: 50 });

// LP: position, and unsigned deposit / withdrawal with real minimums
const pos = await poincare.lp.position("0xYourWallet");
const add = await poincare.lp.planAdd("0xYourWallet", { usdc: "1000" }); // WETH side sized for you
const rm = await poincare.lp.planRemove("0xYourWallet", { percent: 50 });

// With a viem walletClient: 100 USDC of WETH every hour, 10 times, never paying the trend spread
const dca = createPoincareClient({ walletClient });
const id = await dca.dca.create(recurringOrder({ side: "buy", amountPerBuy: "100", frequency: "1h", count: 10 }));
await dca.dca.pause(id);
await dca.dca.edit(id, { slices: 12, interval: 1800 }); // re-plan what is left
await dca.dca.resume(id);
```

Every write also exists unsigned under `dca.build.*` (`{ to, data, value, gas }`) for browser wallets,
multisigs and agents. Prices are USDC per WETH; `buy` pays USDC for WETH, `sell` pays WETH for USDC.

## Token order and decimals

v4 sorts a pool's two tokens by address, so USDC can be either one, and USDC has 6 decimals on Base.
Pass amounts as decimal strings and read results through the SDK, which converts from the deployment:
`formatLeg(deployment, "usdc", amount)`, `fromPair` / `toPair` for on-chain pairs, `sideToZeroForOne`,
and `marketPrice` for a raw `priceWad`.

**Upgrading from 0.1.x:** `buildOrderParams`, `buildEditParams`, `toRegime`, `toDcaOrder`,
`limitToMinPriceWad` and `minPriceWadToLimit` take the deployment first; `toAmount` and `formatAmount`
need the token's decimals; `depositTaken` and `withdrawalOut` return `{ amount0, amount1 }`; a
deployment you define yourself needs `decimals`. The `createPoincareClient` methods are unchanged.

## Regime alerts

`poincare-alerts` sends a message to Discord, Slack, Telegram or your own signed webhook when a trend
starts, ends or flips, when the trend spread engages or is released, or when a price or spread level is
crossed. Secrets come from environment variables only.

```sh
export DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/..."
npx -y -p @poincaretrade/sdk@0.3.0 -p viem@2 poincare-alerts --network unichain-sepolia --spread-above 3 --price-below 2200
```

`--once --state <file>` reads once and exits, for cron or GitHub Actions. Command builder, payload and
signature check: [Regime alerts](https://www.poincaretrade.in/docs/alerts). The logic is also exported
(`alertsBetween`, `currentAlerts`, `alertPayload`).

- [Quickstart](https://www.poincaretrade.in/docs/quickstart) ·
  [SDK guide](https://www.poincaretrade.in/docs/sdk) ·
  [Order lifecycle](https://www.poincaretrade.in/docs/order-lifecycle) ·
  [Regime alerts](https://www.poincaretrade.in/docs/alerts)
- Source: https://github.com/Prakhar-30/POINCARE/tree/main/packages/sdk

**Security:** the hook and the Lens it reads had a pre-audit scan by Olympix and an independent
scoped review by SFS-Labs; PoincareDCA and later additions are covered by unit, fuzz, invariant and
attack-simulation tests. The SDK understands the v2 contracts: the DCA status `"price-moved"` and the
per-token minimum slice (`dcaMinSlice` on a deployment, `minSlice` on an order), and the 0.10% each fill pays on Base (`dcaFillFeeBps`, `afterFillFee`). MIT licensed (see
LICENSE).
