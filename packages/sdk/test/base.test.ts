import { decodeFunctionData, getAddress, type PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { dcaAbi } from "../src/abi/dca.js";
import { erc20Abi } from "../src/abi/erc20.js";
import { liquidityAbi } from "../src/abi/liquidity.js";
import { routerAbi } from "../src/abi/router.js";
import { chainOf, createPoincareClient } from "../src/client.js";
import { DcaParamError, buildOrderParams, limitToMinPriceWad, minPriceWadToLimit, planSlice, toDcaOrder } from "../src/dca.js";
import { planCreateOrder } from "../src/dcaClient.js";
import { UNICHAIN_SEPOLIA } from "../src/deployments.js";
import { planAddLiquidity, planRemoveLiquidity, readPosition } from "../src/lp.js";
import { fromPair, marketPrice, marketTrend, sideToZeroForOne, toPair, usdcIsToken0, wethInUsdc, withTrendSide, zeroForOneToSide } from "../src/pool.js";
import { recurringOrder, twapOrder } from "../src/plans.js";
import { quoteExactInput } from "../src/quote.js";
import { readRegime } from "../src/regime.js";
import { planSwap } from "../src/swap.js";
import { WAD } from "../src/units.js";
import { BASE_SHAPED as dep } from "./fixtures.js";

const FROM = getAddress("0x00000000000000000000000000000000000000aa");
const USDC = 10n ** 6n, WETH = 10n ** 18n;
const NOW = 1_800_000_000;
// Pool: 100 WETH and 350,000 USDC (3,500 USDC per WETH), 1,000 shares. The hook reads (WETH, USDC).
const R0 = 100n * WETH, R1 = 350_000n * USDC, SUPPLY = 1_000n * WAD;
const MID = (R1 * WAD) / R0; // token1 per token0 in raw units, as PoincareLens.midPriceWad returns it

type Spreads = { zeroForOne?: bigint; oneForZero?: bigint };
type Snap = { trend?: number; sPos?: bigint; sNeg?: bigint; kappa?: bigint };

/** The contracts' answers for that pool: a constant-product quote in raw units, spread by direction. */
function chain(o: { spreads?: Spreads; snap?: Snap; shares?: bigint } = {}): PublicClient {
  return {
    getBlockNumber: async () => 100n,
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      const zeroForOne = args?.[0] === true;
      switch (functionName) {
        case "midPriceWad": return MID;
        case "previewDetector": return { sPos: 0n, sNeg: 0n, d: WAD, sigma: WAD / 100n, kappa: 0n, trend: 0, ...o.snap };
        case "previewSpread": return [(zeroForOne ? o.spreads?.zeroForOne : o.spreads?.oneForZero) ?? 0n, 0n];
        case "thresholdH": return 5n * 10n ** 15n;
        case "dFloor": return WAD / 2n;
        case "kappaMax": return WAD / 20n;
        case "quoteExactInput": {
          const x = args![1] as bigint;
          return zeroForOne ? (x * R1) / (R0 + x) : (x * R0) / (R1 + x);
        }
        case "poolKey": return { currency0: dep.weth, currency1: dep.usdc, fee: 8388608, tickSpacing: 60, hooks: dep.hook };
        case "allowance": return 0n;
        case "reserves": return [R0, R1];
        case "totalSupply": return SUPPLY;
        case "balanceOf": return o.shares ?? 0n;
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
  } as unknown as PublicClient;
}

describe("token order", () => {
  it("comes from the addresses, and flips sides, pairs and the trend label", () => {
    expect(usdcIsToken0(UNICHAIN_SEPOLIA)).toBe(true);
    expect(usdcIsToken0(dep)).toBe(false);

    expect(sideToZeroForOne(dep, "buy")).toBe(false); // USDC in = token1 in
    expect(sideToZeroForOne(dep, "sell")).toBe(true);
    for (const pool of [UNICHAIN_SEPOLIA, dep]) {
      for (const side of ["buy", "sell"] as const) expect(zeroForOneToSide(pool, sideToZeroForOne(pool, side))).toBe(side);
      expect(fromPair(pool, toPair(pool, { usdc: 1n, weth: 2n }))).toEqual({ usdc: 1n, weth: 2n });
    }
    expect(toPair(dep, { usdc: 1n, weth: 2n })).toEqual([2n, 1n]);

    // the hook's price is already USDC per WETH here, so its Up is a rising chart, pushed by buyers
    expect([0, 1, 2].map((t) => marketTrend(dep, t))).toEqual(["none", "up", "down"]);
    expect([0, 1, 2].map((t) => withTrendSide(dep, t))).toEqual([null, "buy", "sell"]);
  });

  it("prices in whole tokens whatever the decimals", () => {
    expect(marketPrice(dep, MID)).toBe(3500);
    expect(marketPrice(dep, 0n)).toBe(0);
    expect(wethInUsdc(dep, 2n * WETH, MID)).toBe(7_000n * USDC);
    expect(marketPrice(UNICHAIN_SEPOLIA, WAD / 2000n)).toBe(2000);
    expect(wethInUsdc(UNICHAIN_SEPOLIA, 2n * WETH, WAD / 2000n)).toBe(4_000n * WAD);
  });
});

describe("regime", () => {
  it("a hook Up trend is a rising market charged to buyers", async () => {
    const r = await readRegime(
      chain({ snap: { trend: 1, sPos: 6n * 10n ** 15n, kappa: WAD / 25n }, spreads: { oneForZero: WAD / 25n } }),
      dep,
    );
    expect(r.price).toBe(3500);
    expect(r).toMatchObject({ trend: "up", withTrendSide: "buy", chargedSide: "buy", spread: { buy: 0.04, sell: 0 }, evidence: { up: 0.006, down: 0 } });
  });

  it("a hook Down trend is a falling market charged to sellers", async () => {
    const r = await readRegime(chain({ snap: { trend: 2, sNeg: 6n * 10n ** 15n, kappa: WAD / 25n }, spreads: { zeroForOne: WAD / 25n } }), dep);
    expect(r).toMatchObject({ trend: "down", chargedSide: "sell", spread: { buy: 0, sell: 0.04 }, evidence: { up: 0, down: 0.006 } });
  });
});

describe("quotes and swaps", () => {
  it("buy pays 6-decimal USDC as oneForZero", async () => {
    const p = await planSwap(chain(), dep, FROM, "buy", 350n * USDC, { now: NOW });
    expect(p.tokenIn).toBe(dep.usdc);
    expect(p.quote.price).toBeCloseTo(3503.5, 1); // 0.1% impact on 3,500
    expect(decodeFunctionData({ abi: erc20Abi, data: p.transactions[0].data }).args).toEqual([dep.router, 350n * USDC]);
    const swap = decodeFunctionData({ abi: routerAbi, data: p.transactions[1].data });
    expect(swap.args.slice(0, 3)).toEqual([350n * USDC, p.minOut, false]);
    expect(p.quote.amountOut > WETH / 11n && p.quote.amountOut < WETH / 10n).toBe(true);
  });

  it("sell pays WETH as zeroForOne", async () => {
    const q = await quoteExactInput(chain(), dep, "sell", WETH / 10n);
    expect(q.price).toBeCloseTo(3496.5, 1);
    const p = await planSwap(chain(), dep, FROM, "sell", WETH / 10n, { now: NOW });
    expect(p.tokenIn).toBe(dep.weth);
    expect(decodeFunctionData({ abi: routerAbi, data: p.transactions[1].data }).args[2]).toBe(true);
  });

  it("the client parses amounts with each token's decimals and picks the chain", async () => {
    const c = createPoincareClient({ deployment: dep, publicClient: chain() });
    expect((await c.quote("buy", "350.5")).amountIn).toBe(350_500_000n);
    expect((await c.quote("sell", "0.5")).amountIn).toBe(WETH / 2n);
    expect((await c.lp.planAdd(FROM, { usdc: "350" })).usdc).toBe(350n * USDC);
    expect(chainOf(dep).id).toBe(8453);
    expect(chainOf(UNICHAIN_SEPOLIA).id).toBe(1301);
    expect(() => chainOf({ ...dep, chainId: 5 })).toThrow(/chain id 5/);
  });
});

describe("liquidity", () => {
  it("values a position in whole tokens", async () => {
    const p = await readPosition(chain({ shares: 100n * WAD }), dep, FROM);
    expect(p).toMatchObject({ usdc: 35_000n * USDC, weth: 10n * WETH, price: 3500, sharePct: 0.1, valueUsdc: 70_000, reserves: { usdc: R1, weth: R0 } });
  });

  it.each([
    ["USDC", { usdc: 700n * USDC }],
    ["WETH", { weth: WETH / 5n }],
  ])("a deposit sized from the %s side puts WETH in amount0 and USDC in amount1", async (_n, amount) => {
    const p = await planAddLiquidity(chain(), dep, FROM, amount, { now: NOW, slippageBps: 100 });
    expect(p).toMatchObject({ usdc: 700n * USDC, weth: WETH / 5n, usdcMin: 693n * USDC, wethMin: (WETH * 198n) / 1000n, expectedShares: 2n * WAD });
    const add = decodeFunctionData({ abi: liquidityAbi, data: p.transactions.at(-1)!.data });
    expect(add.args[0]).toMatchObject({ amount0Desired: p.weth, amount1Desired: p.usdc, amount0Min: p.wethMin, amount1Min: p.usdcMin });
    expect(p.transactions.slice(0, 2).map((t) => [t.to, decodeFunctionData({ abi: erc20Abi, data: t.data }).args![1]])).toEqual([[dep.usdc, p.usdc], [dep.weth, p.weth]]);
  });

  it("an odd deposit still offers exactly what the hook takes", async () => {
    const p = await planAddLiquidity(chain(), dep, FROM, { usdc: 123_456_789n }, { slippageBps: 0 });
    expect(p.usdc).toBe((p.weth * R1) / R0);
    expect(p.usdc <= 123_456_789n).toBe(true);
  });

  it("a withdrawal's minimums follow the pool's order", async () => {
    const p = await planRemoveLiquidity(chain({ shares: 100n * WAD }), dep, FROM, { percent: 50 }, { slippageBps: 100 });
    expect(p).toMatchObject({ usdc: 17_500n * USDC, weth: 5n * WETH });
    const rm = decodeFunctionData({ abi: liquidityAbi, data: p.transactions[0].data });
    expect(rm.args[0]).toMatchObject({ amount0Min: (5n * WETH * 99n) / 100n, amount1Min: (17_500n * USDC * 99n) / 100n });
  });
});

describe("DCA", () => {
  it("limit prices survive the round trip and bound fills in base units, as the contract checks them", () => {
    for (const side of ["buy", "sell"] as const) {
      for (const limit of ["3500", "0.5", "123456.789"]) expect(minPriceWadToLimit(dep, side, limitToMinPriceWad(dep, side, limit))).toBeCloseTo(Number(limit), 4);
    }
    // PoincareDCA: limitOut = amountIn * minPriceWad / WAD
    const buyMin = (3_500n * USDC * limitToMinPriceWad(dep, "buy", "3500")) / WAD;
    expect(WETH - buyMin < 1_000n && buyMin <= WETH).toBe(true); // 3,500 USDC must bring 1 WETH, less rounding dust
    expect((WETH * limitToMinPriceWad(dep, "sell", "3500")) / WAD).toBe(3_500n * USDC);
  });

  it("refuses a limit that would round to 0, which the contract reads as no limit", () => {
    expect(() => limitToMinPriceWad(dep, "sell", "0.0000000000000000001")).toThrow(DcaParamError);
    expect(() => limitToMinPriceWad(dep, "sell", "0.000000000000000001")).toThrow(DcaParamError);
  });

  it("orders carry the right direction, budget and auto limit", async () => {
    const buy = buildOrderParams(dep, recurringOrder({ side: "buy", amountPerBuy: "100.25", frequency: "1h", count: 10, referencePrice: 3500, minSlice: dep.dcaMinSlice!.usdc }), NOW);
    expect(buy).toMatchObject({ zeroForOne: false, amountIn: 1_002_500_000n });
    expect(minPriceWadToLimit(dep, "buy", buy.minPriceWad)).toBeCloseTo(3850, 6);
    const sell = buildOrderParams(dep, twapOrder({ side: "sell", total: "2", durationSec: 3600, referencePrice: 3500 }), NOW);
    expect(sell).toMatchObject({ zeroForOne: true, amountIn: 2n * WETH });
    expect(minPriceWadToLimit(dep, "sell", sell.minPriceWad)).toBeCloseTo(3150, 6);
    expect(() => buildOrderParams(dep, { side: "buy", amount: "9", slices: 10, interval: 3600, minSlice: dep.dcaMinSlice!.usdc }, NOW)).toThrow(/slice size/);

    const [approve, create] = await planCreateOrder(chain(), dep, FROM, buy);
    expect(approve.to).toBe(dep.usdc);
    expect(decodeFunctionData({ abi: dcaAbi, data: create.data }).args![0]).toMatchObject({ zeroForOne: false, amountIn: 1_002_500_000n });
  });

  it("a slice at the market passes a limit above it and is held by one below it", async () => {
    const raw = {
      owner: FROM, recipient: FROM, zeroForOne: false, pauseOnTrend: false, catchUp: false, cancelled: false, paused: false,
      maxSpreadBps: 10_000, maxSlippageBps: 50, slices: 1, interval: 3600, filled: 0, scheduleFilled: 0, startTime: BigInt(NOW),
      deadline: BigInt(NOW + 3600), lastSlotPlusOne: 0n, amountIn: 350n * USDC, scheduleBudget: 350n * USDC, remaining: 350n * USDC,
      amountOut: 0n, refunded: 0n,
    };
    const quoteOut = (await quoteExactInput(chain(), dep, "buy", 350n * USDC)).amountOut; // fills at ~3,503.5
    const at = (limit: string) => {
      const o = toDcaOrder(dep, 1n, { ...raw, minPriceWad: limitToMinPriceWad(dep, "buy", limit) });
      expect(o.side).toBe("buy");
      return planSlice(o, { now: BigInt(NOW), spreadBps: 0, trendWithSide: false, quoteOut }).status;
    };
    expect(at("3510")).toBe("ready");
    expect(at("3500")).toBe("below-limit");
  });
});
