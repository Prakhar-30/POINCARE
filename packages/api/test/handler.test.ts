import {
  UNICHAIN_SEPOLIA,
  buildApproveTx,
  buildCancelTx,
  buildCloseExpiredTx,
  buildPauseTx,
  buildResumeTx,
  buildCreateOrderTx,
  buildExecuteSliceTx,
  buildOrderParams,
  dcaAbi,
  erc20Abi,
  planAddLiquidity,
  planRemoveLiquidity,
  planSwap,
  readPosition,
  liquidityAbi,
  routerAbi,
  toRegime,
  withDca,
  type DcaOrder,
  type PoincareClient,
  type SlicePreview,
} from "@poincaretrade/sdk";
import { decodeFunctionData, getAddress, type Address, type Hex, type PublicClient } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import { createApiHandler } from "../src/handler.js";

const W = 10n ** 18n;
const NOW = 1_700_000_000;
const DCA = "0x00000000000000000000000000000000000000Dc";
const OWNER = "0x00000000000000000000000000000000000000a1";
const dep = withDca(UNICHAIN_SEPOLIA, DCA);

const regime = toRegime(
  dep,
  100n,
  { sPos: 6n * 10n ** 15n, sNeg: 0n, d: (8n * W) / 10n, sigma: W / 100n, kappa: 43101328577184966n, trend: 1 },
  [0n, (3n * W) / 1000n],
  [43101328577184966n, (3n * W) / 1000n],
  5n * 10n ** 15n,
  W / 2n,
  W / 20n,
  (W * W) / (2307n * W),
);

const order: DcaOrder = {
  id: 7n, owner: OWNER, recipient: OWNER, side: "buy", zeroForOne: true, pauseOnTrend: true, catchUp: true,
  cancelled: false, maxSpreadBps: 0, maxSlippageBps: 50, slices: 4, interval: 3600, filled: 2,
  startTime: BigInt(NOW), deadline: BigInt(NOW + 4 * 3600), lastSlotPlusOne: 2n, amountIn: 1000n * W,
  remaining: 500n * W, amountOut: W / 5n, minPriceWad: 0n, paused: false, refunded: 0n, scheduleBudget: 1000n * W, scheduleFilled: 2,
};

let preview: SlicePreview;

const swapReads = {
  readContract: async ({ functionName }: { functionName: string }) => {
    switch (functionName) {
      case "quoteExactInput": return 4_000n * W;
      case "midPriceWad": return 5n * 10n ** 14n; // 2,000 USDC per WETH
      case "previewSpread": return [0n, 3n * 10n ** 15n];
      case "poolKey": return { currency0: dep.usdc, currency1: dep.weth, fee: 8388608, tickSpacing: 60, hooks: dep.hook };
      case "allowance": return 0n;
      case "reserves": return [225_000n * W, 100n * W];
      case "totalSupply": return 1_000n * W;
      case "balanceOf": return 100n * W;
      default: throw new Error(`unexpected read ${functionName}`);
    }
  },
} as unknown as PublicClient;

const poincare = {
  deployment: dep,
  publicClient: { getBlockNumber: async () => 5_000n, getChainId: async () => 1301 },
  regime: async () => regime,
  history: async () => [
    { blockNumber: 4_100n, price: 2400, trend: "none", evidenceUp: 0, evidenceDown: 0, kappa: 0, directionalEfficiency: 0.4, sigma: 0.01, fee: 0.003 },
    { blockNumber: 4_500n, price: 2310, trend: "down", evidenceUp: 0, evidenceDown: 0.006, kappa: 0.043, directionalEfficiency: 0.8, sigma: 0.01, fee: 0.003 },
  ],
  quote: async (side: "buy" | "sell", amount: string) => ({ side, amountIn: BigInt(Math.round(Number(amount))) * W, amountOut: 43n * 10n ** 15n, price: 2314.5, spread: 0, fee: 0.003 }),
  swap: {
    plan: (from: Address, side: "buy" | "sell", amount: string, opts?: Parameters<typeof planSwap>[5]) =>
      planSwap(swapReads, dep, from, side, BigInt(Math.round(Number(amount))) * W, opts),
  },
  lp: {
    position: (owner: Address) => readPosition(swapReads, dep, owner),
    planAdd: (from: Address, a: { usdc?: string; weth?: string }, opts?: Parameters<typeof planAddLiquidity>[4]) =>
      planAddLiquidity(swapReads, dep, from, { usdc: a.usdc === undefined ? undefined : BigInt(Number(a.usdc)) * W, weth: a.weth === undefined ? undefined : BigInt(Number(a.weth)) * W }, opts),
    planRemove: (from: Address, a: { percent?: number; shares?: bigint }, opts?: Parameters<typeof planRemoveLiquidity>[4]) => planRemoveLiquidity(swapReads, dep, from, a, opts),
  },
  dca: {
    order: async (id: bigint) => (id === 7n ? order : null),
    ordersOf: async () => [order],
    orderCountOf: async () => 1,
    preview: async () => preview,
    build: {
      create: async (_from: string, input: Parameters<typeof buildOrderParams>[1]) => {
        const p = buildOrderParams(dep, input, NOW);
        return [buildApproveTx(dep, input.side, p.amountIn), buildCreateOrderTx(dep, p)];
      },
      execute: (id: bigint) => buildExecuteSliceTx(dep, id),
      cancel: (id: bigint) => buildCancelTx(dep, id),
      closeExpired: (id: bigint) => buildCloseExpiredTx(dep, id),
      pause: (id: bigint) => buildPauseTx(dep, id),
      resume: (id: bigint) => buildResumeTx(dep, id),
    },
  },
} as unknown as PoincareClient;

const handle = createApiHandler({ poincare, now: () => NOW });
const BASE = "https://gogjpdgluflntcgsarhn.supabase.co/functions/v1/poincare-api";
const get = (path: string) => handle(new Request(`${BASE}${path}`));
const post = (path: string, body: unknown) =>
  handle(new Request(`${BASE}${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  preview = { status: "spread-too-high", amountIn: 250n * W, quoteOut: 0n, minOut: 0n, spreadBps: 0, slot: 2n, nextSlotAt: BigInt(NOW + 3 * 3600) };
});

describe("routing", () => {
  it("routes after the function name, with CORS on every answer", async () => {
    const r = await get("/health");
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(await r.json()).toEqual({ ok: true, network: "Unichain Sepolia", chainId: 1301, block: "5000", dca: dep.dca });
  });

  it("answers preflight", async () => {
    const r = await handle(new Request(`${BASE}/regime`, { method: "OPTIONS" }));
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-methods")).toContain("POST");
  });

  it("404 for unknown routes, 405 for the wrong method", async () => {
    expect((await get("/nope")).status).toBe(404);
    expect((await post("/regime", {})).status).toBe(405);
  });
});

describe("abuse", () => {
  const from = (h: typeof handle, ip: string, path = "/quote?side=buy&amount=1") => h(new Request(`${BASE}${path}`, { headers: { "cf-connecting-ip": ip } }));

  it("counts a whole IPv6 /64 as one caller, and a flood never locks others out of the basics", async () => {
    const h = createApiHandler({ poincare, now: () => NOW, requestsPerMinute: 2 }); // ceiling: 50
    expect((await from(h, "2001:db8:0:1::a")).status).toBe(200);
    expect((await from(h, "2001:DB8::1:0:0:0:b")).status).toBe(200);
    expect((await from(h, "2001:db8:0:1:ffff::c")).status).toBe(429);
    expect((await from(h, "2001:db8:0:2::a")).status).toBe(200);
    for (let i = 0; i < 100; i++) await from(h, `10.0.0.${i}`, "/nope"); // costs the ceiling nothing
    expect((await from(h, "10.0.1.1")).status).toBe(200);
    for (let i = 0; i < 100; i++) await from(h, `10.0.2.${i}`);
    expect((await from(h, "10.0.1.2")).status).toBe(429);
    expect((await from(h, "10.0.1.2", "/health")).status).toBe(200);
  });

  it("refuses a very long path at once", async () => {
    const t = performance.now();
    expect((await get("/".repeat(16_000) + "x")).status).toBe(414);
    expect(performance.now() - t).toBeLessThan(20);
  });

  const LEAK = "https://base-mainnet.g.alchemy.com/v2/SECRET-KEY";
  const broken = new Proxy({}, { get: () => () => Promise.reject(new Error(`HTTP request failed. URL: ${LEAK}`)) });
  const failing = createApiHandler({
    now: () => NOW,
    poincare: { deployment: dep, publicClient: broken, regime: () => (broken as any).x(), history: () => (broken as any).x(), quote: () => (broken as any).x(), swap: broken, lp: broken, dca: { ...(broken as object), order: () => (broken as any).x(), ordersOf: () => (broken as any).x(), orderCountOf: () => (broken as any).x(), build: broken } } as unknown as PoincareClient,
  });

  it("never shows the RPC URL, whichever route fails", async () => {
    const paths = ["/health", "/regime", "/regime/history", "/quote?side=buy&amount=1", `/swap/build?owner=${OWNER}&side=buy&amount=1`, `/lp/position?owner=${OWNER}`, `/dca/orders?owner=${OWNER}`, "/dca/orders/7"];
    for (const p of paths) {
      const r = await failing(new Request(`${BASE}${p}`));
      expect([p, r.status, await r.json()]).toEqual([p, 502, { error: "upstream unavailable, try again" }]);
    }
  });

  it("is not healthy when the RPC serves another chain", async () => {
    const wrong = createApiHandler({ poincare: { ...poincare, publicClient: { getBlockNumber: async () => 1n, getChainId: async () => 8453 } } as unknown as PoincareClient });
    expect((await wrong(new Request(`${BASE}/health`))).status).toBe(502);
  });

  it("limits each caller, body size and number length", async () => {
    const small = createApiHandler({ poincare, now: () => NOW, requestsPerMinute: 2 });
    const from = (ip: string) => small(new Request(`${BASE}/health`, { headers: { "cf-connecting-ip": ip } })).then((r) => r.status);
    expect([await from("1.1.1.1"), await from("1.1.1.1"), await from("1.1.1.1"), await from("2.2.2.2")]).toEqual([200, 200, 429, 200]);
    expect((await post("/dca/tx/cancel", { id: "9".repeat(10_000) })).status).toBe(413);
    expect((await post("/dca/tx/cancel", { id: "9".repeat(30) })).status).toBe(400);
    expect((await get(`/quote?side=buy&amount=1${"0".repeat(90)}`)).status).toBe(400);
  });

  it("shares one read between callers instead of asking the RPC each time", async () => {
    let reads = 0;
    const h = createApiHandler({ poincare: { ...poincare, history: async () => (reads++, []) } as unknown as PoincareClient });
    await Promise.all(Array.from({ length: 20 }, () => h(new Request(`${BASE}/regime/history?blocks=20000`))));
    expect(reads).toBe(1);
  });

  it("warns when an order pays someone else or has no limit, and refuses to give up over 10% a fill", async () => {
    const stranger = "0x00000000000000000000000000000000000000fF";
    const body = { owner: OWNER, side: "buy", amount: "1000", slices: 4, intervalSec: 3600 };
    const r = await (await post("/dca/tx/create", { ...body, recipient: stranger, limitPrice: null })).json();
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toContain(getAddress(stranger));
    expect(r.transactions.every((t: { chainId: number }) => t.chainId === 1301)).toBe(true);
    expect((await post("/dca/tx/create", { ...body, maxSlippageBps: 10_000 })).status).toBe(400);
    expect((await post("/dca/tx/create", { ...body, maxSpreadBps: 10_000 })).status).toBe(400);
  });
});

describe("regime", () => {
  it("returns the regime with bigints as strings and a summary", async () => {
    const body = await (await get("/regime")).json();
    expect(body.summary).toBe("confirmed down-trend; sells pay 4.31%; evidence 100%; mid 2307.00 USDC/WETH.");
    expect(body.regime.chargedSide).toBe("sell");
    expect(body.regime.raw.kappa).toBe("43101328577184966");
  });

  it("history finds the onset", async () => {
    const body = await (await get("/regime/history?blocks=1000")).json();
    expect(body.fromBlock).toBe("4000");
    expect(body.onsets).toEqual([{ blockNumber: "4500", type: "start", trend: "down", price: 2310 }]);
  });

  it("validates history range", async () => {
    expect((await get("/regime/history?blocks=5")).status).toBe(400);
  });
});

describe("quote", () => {
  it("validates side and amount", async () => {
    expect((await get("/quote?side=hold&amount=1")).status).toBe(400);
    expect((await get("/quote?side=buy&amount=-3")).status).toBe(400);
    const ok = await (await get("/quote?side=buy&amount=100")).json();
    expect(ok.amountOut).toBe("43000000000000000");
  });
});

describe("swap build", () => {
  it("returns an exact approve and the router swap, unsigned", async () => {
    const r = await get(`/swap/build?owner=${OWNER}&side=sell&amount=2`);
    expect(r.status).toBe(200);
    const body = await r.json();
    const [approve, swap] = body.transactions;
    expect(decodeFunctionData({ abi: erc20Abi, data: approve.data as Hex }).args).toEqual([dep.router, 2n * W]);
    const d = decodeFunctionData({ abi: routerAbi, data: swap.data as Hex });
    expect(d.args[1]).toBe((4_000n * W * 9_950n) / 10_000n);
    expect(d.args[5]).toBe(getAddress(OWNER));
    expect(body.deadline).toBe(String(NOW + 600));
  });

  it("validates owner, side, amount, slippage and recipient", async () => {
    expect((await get(`/swap/build?side=sell&amount=2`)).status).toBe(400);
    expect((await get(`/swap/build?owner=${OWNER}&side=hold&amount=2`)).status).toBe(400);
    expect((await get(`/swap/build?owner=${OWNER}&side=sell&amount=0`)).status).toBe(400);
    expect((await get(`/swap/build?owner=${OWNER}&side=sell&amount=2&slippageBps=5000`)).status).toBe(400);
    expect((await get(`/swap/build?owner=${OWNER}&side=sell&amount=2&recipient=nope`)).status).toBe(400);
    expect((await get(`/swap/build?owner=${OWNER}&side=sell&amount=2&recipient=0x0000000000000000000000000000000000000000`)).status).toBe(400);
  });

  it("flags a different recipient in the warnings", async () => {
    const body = await (await get(`/swap/build?owner=${OWNER}&side=sell&amount=2&recipient=0x00000000000000000000000000000000000000b2`)).json();
    expect(body.warnings.join(" ")).toMatch(/not to the sender/);
  });
});

describe("liquidity", () => {
  it("reads a position", async () => {
    const body = await (await get(`/lp/position?owner=${OWNER}`)).json();
    expect(body.shares).toBe(String(100n * W));
    expect(body.usdc).toBe(String(22_500n * W));
  });

  it("builds deposits and withdrawals, validating inputs", async () => {
    const add = await (await get(`/lp/add/build?owner=${OWNER}&usdc=2250`)).json();
    expect(add.transactions).toHaveLength(3);
    expect(add.weth).toBe(String(W));
    const rm = await (await get(`/lp/remove/build?owner=${OWNER}&percent=25`)).json();
    expect(decodeFunctionData({ abi: liquidityAbi, data: rm.transactions[0].data as Hex }).args[0]).toMatchObject({ liquidity: 25n * W });
    expect((await get(`/lp/add/build?owner=${OWNER}`)).status).toBe(400);
    expect((await get(`/lp/add/build?owner=${OWNER}&usdc=1&weth=1`)).status).toBe(400);
    expect((await get(`/lp/remove/build?owner=${OWNER}&percent=150`)).status).toBe(400);
    expect((await get(`/lp/remove/build?owner=${OWNER}&shares=1.5`)).status).toBe(400);
  });
});

describe("DCA reads", () => {
  it("one order with the contract's verdict explained", async () => {
    const body = await (await get("/dca/orders/7")).json();
    expect(body.order.progress).toBe(0.5);
    expect(body.order.tokenIn).toBe("USDC");
    expect(body.nextFill.status).toBe("spread-too-high");
    expect(body.nextFill.meaning).toContain("above its cap");
    expect((await get("/dca/orders/8")).status).toBe(404);
  });

  it("orders of an owner", async () => {
    expect((await get("/dca/orders?owner=nope")).status).toBe(400);
    const body = await (await get(`/dca/orders?owner=${OWNER}`)).json();
    expect(body.count).toBe(1);
    expect(body.orders[0].nextFill).toBe("spread-too-high");
  });
});

describe("DCA plan and unsigned transactions", () => {
  const input = { side: "sell", amount: "1", slices: 4, intervalSec: 3600, maxSpreadBps: 0 };

  it("plan predicts the first fill under the live regime", async () => {
    const body = await (await post("/dca/plan", input)).json();
    expect(body.firstFillNow.status).toBe("spread-too-high"); // sellers are charged
    // limitPrice null: the fake quote (0.043 WETH per 1,000 USDC) is far from the regime's price
    const buy = await (await post("/dca/plan", { ...input, side: "buy", amount: "1000", limitPrice: null })).json();
    expect(buy.firstFillNow.status).toBe("ready");
  });

  it("F-3: plan sets the auto limit 10% from the current price unless one is given or null", async () => {
    const auto = await (await post("/dca/plan", input)).json();
    expect(Number(BigInt(auto.params.minPriceWad) / 10n ** 12n) / 1e6).toBeCloseTo(2307 * 0.9, 3); // sell: at least ~2,076
    expect(auto.params.maxSpreadBps).toBe(0); // the caller's own cap is kept
    const own = await (await post("/dca/plan", { ...input, limitPrice: "2000" })).json();
    expect(own.params.minPriceWad).toBe((2000n * W).toString());
    const none = await (await post("/dca/plan", { ...input, limitPrice: null })).json();
    expect(none.params.minPriceWad).toBe("0");
    expect((await post("/dca/plan", { ...input, limitPrice: 2000 })).status).toBe(400);
  });

  it("plan reports the contract's reason for bad params", async () => {
    const r = await post("/dca/plan", { ...input, deadline: NOW + 60 });
    expect(r.status).toBe(400);
    expect((await r.json()).reason).toBe("deadline");
    expect((await post("/dca/plan", { ...input, slices: "4" })).status).toBe(400);
    expect((await post("/dca/plan", "{not json")).status).toBe(400);
  });

  it("create returns approve + createOrder for the owner", async () => {
    const r = await post("/dca/tx/create", { ...input, owner: OWNER });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.transactions).toHaveLength(2);
    expect(decodeFunctionData({ abi: dcaAbi, data: body.transactions[1].data as Hex }).functionName).toBe("createOrder");
    expect(body.transactions[1].gas).toBe("450000");
    expect((await post("/dca/tx/create", input)).status).toBe(400); // owner required
  });

  it("execute is refused (409) while the contract would hold the fill", async () => {
    const held = await post("/dca/tx/execute", { id: 7 });
    expect(held.status).toBe(409);
    preview = { ...preview, status: "ready" };
    const ok = await (await post("/dca/tx/execute", { id: "7" })).json();
    expect(decodeFunctionData({ abi: dcaAbi, data: ok.transactions[0].data as Hex })).toMatchObject({ functionName: "executeSlice", args: [7n] });
  });

  it("cancel and close-expired", async () => {
    const c = await (await post("/dca/tx/cancel", { id: 7 })).json();
    expect(decodeFunctionData({ abi: dcaAbi, data: c.transactions[0].data as Hex }).functionName).toBe("cancel");
    expect((await post("/dca/tx/cancel", { id: 0 })).status).toBe(400);
    expect((await post("/dca/tx/cancel", { id: 99 })).status).toBe(404);
    // the order's deadline is NOW + 4h: refunding it now would revert on chain, so say so up front
    const early = await post("/dca/tx/close-expired", { id: 7 });
    expect(early.status).toBe(409);
    expect((await early.json()).error).toContain("has not expired");
    const later = createApiHandler({ poincare, now: () => NOW + 4 * 3600 + 1 });
    const e = await (await later(new Request(`${BASE}/dca/tx/close-expired`, { method: "POST", body: JSON.stringify({ id: 7 }) }))).json();
    expect(decodeFunctionData({ abi: dcaAbi, data: e.transactions[0].data as Hex }).functionName).toBe("closeExpired");
  });

  it("pause / resume, with 409 when already in that state", async () => {
    const p = await (await post("/dca/tx/pause", { id: 7 })).json();
    expect(decodeFunctionData({ abi: dcaAbi, data: p.transactions[0].data as Hex })).toMatchObject({ functionName: "pause", args: [7n] });
    const r = await post("/dca/tx/resume", { id: 7 });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toContain("not paused");
    expect((await post("/dca/tx/pause", { id: 99 })).status).toBe(404);
  });

  it("edit returns editOrder for the remaining budget, 400 with the contract's reason when invalid", async () => {
    const e = await (await post("/dca/tx/edit", { id: 7, slices: 5, intervalSec: 1800, maxSpreadBps: 25 })).json();
    const d = decodeFunctionData({ abi: dcaAbi, data: e.transactions[0].data as Hex });
    expect(d.functionName).toBe("editOrder");
    expect(d.args[1]).toMatchObject({ slices: 5, interval: 1800, maxSpreadBps: 25, pauseOnTrend: true, deadline: BigInt(NOW + 5 * 1800) });
    const bad = await post("/dca/tx/edit", { id: 7, intervalSec: 30 });
    expect(bad.status).toBe(400);
    expect((await bad.json()).reason).toBe("interval");
    expect((await post("/dca/tx/edit", { id: 7, limitPrice: 2000 })).status).toBe(400);
  });

  it("503 with a clear message when the DCA address is not configured", async () => {
    const bare = createApiHandler({ poincare: { ...poincare, dca: { ...poincare.dca, build: { ...poincare.dca.build, cancel: (id: bigint) => buildCancelTx({ ...UNICHAIN_SEPOLIA, dca: undefined }, id) } } } as PoincareClient });
    const r = await bare(new Request(`${BASE}/dca/tx/cancel`, { method: "POST", body: JSON.stringify({ id: 7 }) }));
    expect(r.status).toBe(503);
    expect((await r.json()).error).toContain("POINCARE_DCA_ADDRESS");
  });
});
