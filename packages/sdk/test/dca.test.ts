import { describe, expect, it } from "vitest";
import { DCA_FILL_FEE_BPS, UNICHAIN_SEPOLIA } from "../src/deployments.js";
import {
  DCA_STATUS,
  DEFAULT_MAX_SPREAD_BPS,
  DcaParamError,
  autoLimitPrice,
  isUnprotectedAcrossBlocks,
  type DcaOrder,
  buildEditParams,
  buildOrderParams,
  limitToMinPriceWad,
  minPriceWadToLimit,
  planSlice,
  afterFillFee,
  planSliceQuoted,
  progressOf,
  sliceAmount,
  slotInfo,
  spentOf,
  statusOf,
  validateOrderParams,
} from "../src/dca.js";
import { WAD } from "../src/units.js";

const NOW = 1_700_000_000n;
const H = 3600;
const E = 10n ** 18n;

function order(over: Partial<DcaOrder> = {}): DcaOrder {
  return {
    id: 1n,
    owner: "0x00000000000000000000000000000000000000a1",
    recipient: "0x00000000000000000000000000000000000000a1",
    side: "buy",
    zeroForOne: true,
    pauseOnTrend: false,
    catchUp: false,
    cancelled: false,
    maxSpreadBps: 10_000,
    maxSlippageBps: 100,
    slices: 4,
    interval: H,
    filled: 0,
    startTime: NOW,
    deadline: NOW + 4n * BigInt(H), // the default: the 4th slice gets a full interval
    lastSlotPlusOne: 0n,
    amountIn: 4n * E,
    remaining: 4n * E,
    amountOut: 0n,
    minPriceWad: 0n,
    paused: false,
    refunded: 0n,
    ...over,
    // a fresh order's schedule is the whole order unless a test says otherwise
    scheduleBudget: over.scheduleBudget ?? over.amountIn ?? 4n * E,
    scheduleFilled: over.scheduleFilled ?? over.filled ?? 0,
  };
}

describe("status codes", () => {
  it("follow PoincareDCA.Status order", () => {
    expect(DCA_STATUS).toEqual([
      "ready", "unknown", "cancelled", "filled", "expired", "not-started",
      "waiting-for-slot", "spread-too-high", "trend-against", "below-limit", "paused",
      "price-moved",
    ]);
    expect(statusOf(7)).toBe("spread-too-high");
    expect(statusOf(10)).toBe("paused");
    expect(statusOf(11)).toBe("price-moved"); // appended in the v2 contract
    expect(statusOf(99)).toBe("unknown");
  });
});

describe("v2 contract rules", () => {
  const MAX128 = (1n << 128n) - 1n;

  it("caps the limit price at 2^128 - 1, like PoincareDCA._validateSize", () => {
    const p = buildOrderParams(UNICHAIN_SEPOLIA, { side: "sell", amount: "4", slices: 4, interval: H }, NOW);
    expect(() => validateOrderParams({ ...p, minPriceWad: MAX128 + 1n }, NOW)).toThrow(DcaParamError);
    try {
      validateOrderParams({ ...p, minPriceWad: MAX128 + 1n }, NOW);
    } catch (e) {
      expect((e as DcaParamError).reason).toBe("minPrice");
    }
    expect(() => validateOrderParams({ ...p, minPriceWad: MAX128 }, NOW)).not.toThrow();
  });

  it("enforces the minimum slice when one is given", () => {
    const min = 10n ** 18n;
    expect(() => buildOrderParams(UNICHAIN_SEPOLIA, { side: "buy", amount: 10n * min - 1n, slices: 10, interval: H, minSlice: min }, NOW)).toThrow(
      /slice size/,
    );
    expect(() => buildOrderParams(UNICHAIN_SEPOLIA, { side: "buy", amount: 10n * min, slices: 10, interval: H, minSlice: min }, NOW)).not.toThrow();
    // no minimum (the v1 contract): unchanged behaviour
    expect(() => buildOrderParams(UNICHAIN_SEPOLIA, { side: "buy", amount: 10n, slices: 10, interval: H }, NOW)).not.toThrow();
    // edits check the remaining budget against it too
    expect(() => buildEditParams(UNICHAIN_SEPOLIA, order(), { slices: 5, minSlice: 1n * E }, NOW)).toThrow(/slice size/);
  });

  it("planSlice: a same-block move against the order holds it, unless slippage is unbounded", () => {
    const o = order();
    const ctx = { now: NOW, spreadBps: 0, trendWithSide: false, priceMoved: true };
    expect(planSlice(o, ctx).status).toBe("price-moved");
    expect(planSlice(order({ maxSlippageBps: 10_000 }), ctx).status).toBe("ready");
    expect(planSlice(o, { ...ctx, priceMoved: false }).status).toBe("ready");
  });

  it("planSlice: after an edit, the first fill waits MIN_INTERVAL after the last one", () => {
    const edited = order({ filled: 1, scheduleFilled: 0 });
    const p = planSlice(edited, { now: NOW + 30n, spreadBps: 0, trendWithSide: false, lastFillAt: NOW });
    expect(p.status).toBe("waiting-for-slot");
    expect(p.nextSlotAt).toBe(NOW + 60n);
    expect(planSlice(edited, { now: NOW + 60n, spreadBps: 0, trendWithSide: false, lastFillAt: NOW }).status).toBe("ready");
  });
});

describe("buildOrderParams", () => {
  it("fills defaults and converts units", () => {
    const p = buildOrderParams(UNICHAIN_SEPOLIA, { side: "buy", amount: "1000", slices: 10, interval: H }, NOW);
    expect(p.zeroForOne).toBe(true);
    expect(p.amountIn).toBe(1000n * E);
    expect(p.startTime).toBe(0n);
    expect(p.deadline).toBe(NOW + 10n * BigInt(H)); // one spare slot after the 10th slice opens
    // F-3: a spread cap by default; no reference price given, so no auto limit
    expect(p.maxSpreadBps).toBe(DEFAULT_MAX_SPREAD_BPS);
    expect(p.maxSpreadBps).toBe(100);
    expect(p.catchUp).toBe(true);
    expect(p.maxSlippageBps).toBe(50);
    expect(p.minPriceWad).toBe(0n);
    expect(p.recipient).toBe("0x0000000000000000000000000000000000000000");
    expect(isUnprotectedAcrossBlocks(p)).toBe(false);
  });

  it("F-3: derives a limit from the reference price, 10% worse for the order's side", () => {
    const buy = buildOrderParams(UNICHAIN_SEPOLIA, { side: "buy", amount: "1000", slices: 10, interval: H, referencePrice: "2000" }, NOW);
    expect(buy.minPriceWad).toBe(limitToMinPriceWad(UNICHAIN_SEPOLIA, "buy", "2200")); // pays at most 2,200
    const sell = buildOrderParams(UNICHAIN_SEPOLIA, { side: "sell", amount: "1", slices: 4, interval: H, referencePrice: "2000" }, NOW);
    expect(sell.minPriceWad).toBe(2_000n * 9n / 10n * E); // accepts at least 1,800
    const tight = buildOrderParams(UNICHAIN_SEPOLIA, { side: "sell", amount: "1", slices: 4, interval: H, referencePrice: 2000, limitToleranceBps: 100 }, NOW);
    expect(tight.minPriceWad).toBe(1_980n * E);
    expect(autoLimitPrice("buy", "2000.5")).toBe("2200.55");
    expect(autoLimitPrice("sell", "2000", 0)).toBe("2000");
    expect(() => autoLimitPrice("sell", "2000", 10_000)).toThrow(DcaParamError);
    expect(() => autoLimitPrice("sell", "0")).toThrow(DcaParamError);
  });

  it("F-3: an explicit limit wins over the reference price, and null / 10000 opt out", () => {
    const own = buildOrderParams(UNICHAIN_SEPOLIA, { side: "sell", amount: "1", slices: 4, interval: H, referencePrice: "2000", limitPrice: "1500" }, NOW);
    expect(own.minPriceWad).toBe(1_500n * E);
    const off = buildOrderParams(
      UNICHAIN_SEPOLIA,
      { side: "sell", amount: "1", slices: 4, interval: H, referencePrice: "2000", limitPrice: null, maxSpreadBps: 10_000 },
      NOW,
    );
    expect(off.minPriceWad).toBe(0n);
    expect(off.maxSpreadBps).toBe(10_000);
    expect(isUnprotectedAcrossBlocks(off)).toBe(true);
    expect(isUnprotectedAcrossBlocks({ ...off, maxSpreadBps: 9_999 })).toBe(false);
    expect(isUnprotectedAcrossBlocks({ ...off, minPriceWad: 1n })).toBe(false);
  });

  it("rejects exactly what the contract rejects, with its reason strings", () => {
    const bad = (over: object, reason: string) => {
      const run = () => buildOrderParams(UNICHAIN_SEPOLIA, { side: "sell", amount: "1", slices: 4, interval: H, ...over }, NOW);
      expect(run).toThrow(DcaParamError);
      try { run(); } catch (e) { expect((e as DcaParamError).reason).toBe(reason); }
    };
    bad({ slices: 0 }, "slices");
    bad({ slices: 10_001 }, "slices");
    bad({ interval: 59 }, "interval");
    bad({ amount: 3n }, "amountIn below slices");
    bad({ amount: 0n }, "amountIn");
    bad({ deadline: NOW + 2n * BigInt(H) }, "deadline");
    bad({ deadline: NOW + 3n * BigInt(H) }, "deadline"); // the 4th slice would open AT the deadline
    bad({ startTime: NOW - 1n }, "startTime");
    bad({ maxSpreadBps: 10_001 }, "bps");
    bad({ maxSlippageBps: -1 }, "bps");
  });

  it("refuses the DCA contract itself as recipient", () => {
    const dca = "0x00000000000000000000000000000000000000dc";
    const p = buildOrderParams(UNICHAIN_SEPOLIA, { side: "buy", amount: "10", slices: 2, interval: H, recipient: dca }, NOW);
    expect(() => validateOrderParams(p, NOW, dca)).toThrow("recipient");
  });
});

describe("limit price", () => {
  it("a buy's max price becomes a floor of WETH per USDC", () => {
    const w = limitToMinPriceWad(UNICHAIN_SEPOLIA, "buy", "2000");
    expect(w).toBe(WAD * WAD / (2000n * WAD));
    expect(minPriceWadToLimit(UNICHAIN_SEPOLIA, "buy", w)).toBeCloseTo(2000, 6);
  });
  it("a sell's min price is USDC per WETH directly", () => {
    expect(limitToMinPriceWad(UNICHAIN_SEPOLIA, "sell", 2500.5)).toBe(25005n * 10n ** 17n);
    expect(minPriceWadToLimit(UNICHAIN_SEPOLIA, "sell", 0n)).toBeNull();
  });
  it("rejects a zero limit", () => {
    expect(() => limitToMinPriceWad(UNICHAIN_SEPOLIA, "buy", 0)).toThrow(DcaParamError);
  });
});

describe("slice schedule (mirrors PoincareDCA._sliceAmount)", () => {
  it("even shares without catch-up", () => {
    const o = order({ filled: 1, remaining: 3n * E, lastSlotPlusOne: 1n });
    expect(sliceAmount(o, 3n, 3n)).toBe(1n * E);
  });

  it("catch-up spreads what is left over the slots left", () => {
    const o = order({ catchUp: true, filled: 1, remaining: 3n * E, lastSlotPlusOne: 1n });
    expect(sliceAmount(o, 2n, 3n)).toBe(15n * 10n ** 17n); // 3 over 2 slots
    expect(sliceAmount(o, 3n, 3n)).toBe(3n * E); // final slot takes it all
  });

  it("the last planned slice takes the rounding remainder", () => {
    const o = order({ amountIn: 10n, remaining: 4n, slices: 3, filled: 2 });
    expect(sliceAmount(o, 2n, 3n)).toBe(4n);
  });

  it("slot geometry", () => {
    const o = order();
    expect(slotInfo(o, NOW)).toEqual({ slot: 0n, lastSlot: 3n, nextSlotAt: NOW + BigInt(H) });
    expect(slotInfo(o, NOW + 3n * BigInt(H)).nextSlotAt).toBe(0n); // no slot after the last
    expect(slotInfo({ ...o, startTime: NOW + 10n }, NOW).nextSlotAt).toBe(NOW + 10n);
  });

  it("never counts a slot that opens at the deadline (mirrors the live fix)", () => {
    const o = order({ catchUp: true });
    const late = slotInfo(o, NOW + 3n * BigInt(H));
    expect(late).toEqual({ slot: 3n, lastSlot: 3n, nextSlotAt: 0n });
    // nothing filled for slots 0..2: the last real slot takes everything
    expect(sliceAmount(o, late.slot, late.lastSlot)).toBe(4n * E);
    // at the deadline instant the clock is clamped to the last slot
    expect(slotInfo(o, o.deadline).slot).toBe(3n);
  });
});

describe("planSlice (mirrors PoincareDCA._preview)", () => {
  const ctx = { now: NOW, spreadBps: 0, trendWithSide: false };

  it("checks in the contract's order", () => {
    expect(planSlice(order({ cancelled: true }), ctx).status).toBe("cancelled");
    expect(planSlice(order({ remaining: 0n }), ctx).status).toBe("filled");
    expect(planSlice(order(), { ...ctx, now: NOW + 4n * BigInt(H) + 1n }).status).toBe("expired");
    expect(planSlice(order({ startTime: NOW + 5n }), ctx).status).toBe("not-started");
    expect(planSlice(order({ lastSlotPlusOne: 1n }), ctx).status).toBe("waiting-for-slot");
    expect(planSlice(order({ maxSpreadBps: 100 }), { ...ctx, spreadBps: 101 }).status).toBe("spread-too-high");
    expect(planSlice(order({ maxSpreadBps: 100 }), { ...ctx, spreadBps: 100 }).status).toBe("ready");
    expect(planSlice(order({ pauseOnTrend: true }), { ...ctx, trendWithSide: true }).status).toBe("trend-against");
    expect(planSlice(order({ pauseOnTrend: false }), { ...ctx, trendWithSide: true }).status).toBe("ready");
  });

  it("spread is checked before the trend pause", () => {
    const o = order({ pauseOnTrend: true, maxSpreadBps: 0 });
    expect(planSlice(o, { ...ctx, spreadBps: 50, trendWithSide: true }).status).toBe("spread-too-high");
  });

  it("limit and slippage floors", () => {
    const quote = 4n * 10n ** 14n; // 0.0004 WETH for 1 USDC
    const tight = order({ minPriceWad: 5n * 10n ** 14n }); // wants 0.0005 per USDC
    expect(planSlice(tight, { ...ctx, quoteOut: quote }).status).toBe("below-limit");
    const loose = order({ minPriceWad: 1n * 10n ** 14n, maxSlippageBps: 100 });
    const p = planSlice(loose, { ...ctx, quoteOut: quote * E / 10n ** 18n });
    expect(p.status).toBe("ready");
    expect(p.amountIn).toBe(1n * E);
    expect(p.minOut).toBe(quote * 99n / 100n); // slippage floor above the loose limit
  });

  it("progress counts only what was swapped", () => {
    expect(progressOf(order({ remaining: 1n * E }))).toBe(0.75);
    // 3 swapped, 1 refunded at the deadline: 75% done, not 100%
    const ended = order({ remaining: 0n, refunded: 1n * E });
    expect(spentOf(ended)).toBe(3n * E);
    expect(progressOf(ended)).toBe(0.75);
  });

  it("a paused order holds, after the closed/expired checks (as on chain)", () => {
    expect(planSlice(order({ paused: true }), ctx).status).toBe("paused");
    expect(planSlice(order({ paused: true }), { ...ctx, now: NOW + 4n * BigInt(H) + 1n }).status).toBe("expired");
    expect(planSlice(order({ paused: true, cancelled: true }), ctx).status).toBe("cancelled");
  });

  it("after an edit, slices are shares of the re-planned remainder", () => {
    // 4 deposited, 1 filled, then edited to 6 buys of what was left
    const o = order({ filled: 1, remaining: 3n * E, scheduleBudget: 3n * E, scheduleFilled: 0, slices: 6, deadline: NOW + 6n * BigInt(H) });
    expect(planSlice(o, ctx).amountIn).toBe(E / 2n);
  });
});

describe("buildEditParams (mirrors PoincareDCA.editOrder)", () => {
  const live = order({ filled: 1, remaining: 3n * E, lastSlotPlusOne: 1n });

  it("keeps what is not edited and re-anchors at now", () => {
    const p = buildEditParams(UNICHAIN_SEPOLIA, live, { slices: 6 }, NOW);
    expect(p).toMatchObject({ slices: 6, interval: H, startTime: 0n, maxSpreadBps: 10_000, catchUp: false });
    expect(p.deadline).toBe(NOW + 6n * BigInt(H));
  });

  it("limit price: set, keep, remove", () => {
    expect(buildEditParams(UNICHAIN_SEPOLIA, live, { limitPrice: "2000" }, NOW).minPriceWad).toBe((WAD * WAD) / (2000n * WAD));
    const limited = order({ ...live, minPriceWad: 7n });
    expect(buildEditParams(UNICHAIN_SEPOLIA, limited, {}, NOW).minPriceWad).toBe(7n);
    expect(buildEditParams(UNICHAIN_SEPOLIA, limited, { limitPrice: null }, NOW).minPriceWad).toBe(0n);
  });

  it("validates against the remaining budget, with the contract's reasons", () => {
    const reason = (f: () => unknown) => { try { f(); return "ok"; } catch (e) { return (e as DcaParamError).reason; } };
    expect(reason(() => buildEditParams(UNICHAIN_SEPOLIA, order({ remaining: 3n }), { slices: 4 }, NOW))).toBe("amountIn below slices");
    expect(reason(() => buildEditParams(UNICHAIN_SEPOLIA, live, { interval: 30 }, NOW))).toBe("interval");
    expect(reason(() => buildEditParams(UNICHAIN_SEPOLIA, live, { slices: 4, deadline: NOW + 60n }, NOW))).toBe("deadline");
    expect(reason(() => buildEditParams(UNICHAIN_SEPOLIA, order({ cancelled: true }), {}, NOW))).toBe("closed");
  });
});

describe("fill fee", () => {
  it("rounds down like the contract and defaults to none", () => {
    expect(afterFillFee(1_000_000n, DCA_FILL_FEE_BPS)).toBe(999_000n);
    expect(afterFillFee(999n, DCA_FILL_FEE_BPS)).toBe(999n);
    expect(afterFillFee(1_000_000n)).toBe(1_000_000n);
  });

  it("the quote is for what is swapped; the limit is on the whole slice", async () => {
    const o = order({ side: "sell", zeroForOne: false, minPriceWad: 2_300n * E });
    const quoted: bigint[] = [];
    const quote = async (amountIn: bigint) => { quoted.push(amountIn); return amountIn * 2_300n; };
    const ctx = { now: NOW, spreadBps: 0, trendWithSide: false };
    const free = await planSliceQuoted(o, ctx, quote);
    const paid = await planSliceQuoted(o, { ...ctx, fillFeeBps: DCA_FILL_FEE_BPS }, quote);
    expect(free.status).toBe("ready");
    expect(paid.status).toBe("below-limit");
    expect(quoted[1]).toBe(afterFillFee(quoted[0], DCA_FILL_FEE_BPS));
  });
});

describe("planSliceQuoted", () => {
  const ctx = { now: NOW + 10n, spreadBps: 0, trendWithSide: false };
  it("checks the limit price, as the contract does", async () => {
    // sell WETH, limit 2,200 USDC per WETH; the market quotes 2,150
    const o = order({ side: "sell", zeroForOne: false, minPriceWad: 2_200n * E, maxSlippageBps: 50 });
    const below = await planSliceQuoted(o, ctx, async (amountIn) => (amountIn * 2_150n * E) / E);
    expect(below.status).toBe("below-limit");
    const above = await planSliceQuoted(o, ctx, async (amountIn) => (amountIn * 2_300n * E) / E);
    expect(above.status).toBe("ready");
    expect(above.minOut > 0n).toBe(true);
  });

  it("falls back to the unquoted plan when the quote fails", async () => {
    const r = await planSliceQuoted(order(), ctx, async () => { throw new Error("Lens reverted\nmore detail"); });
    expect(r.status).toBe("ready");
    expect(r.quoteError).toBe("Lens reverted");
  });

  it("does not quote a slice that is not ready", async () => {
    let quoted = 0;
    const r = await planSliceQuoted(order({ paused: true }), ctx, async () => { quoted++; return 1n; });
    expect(r.status).toBe("paused");
    expect(quoted).toBe(0);
  });
});
