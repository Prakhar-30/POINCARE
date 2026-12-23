import { encodeAbiParameters, keccak256, parseAbiItem, zeroHash, type PublicClient } from "viem";
import { CONTRACTS, IS_LIVE, type TrendLabel } from "@/config/contracts";
import { fromPair, marketPrice, marketTrend, sideToZeroForOne, usdcIsToken0 } from "@/lib/poincare-sdk";
import { fromWei, fromWad } from "@/lib/units";
import type { SwapRow } from "@/lib/db";

/**
 * On-chain swap history for this pool, read from the hook's `HookSwap` event. The
 * native PoolManager `Swap` event is empty for a custom-curve hook (it bypasses
 * native accounting); the hook emits HookSwap(poolId, sender, amount0, amount1,
 * fee0, fee1) on every swap, with amounts in currency0 / currency1 order, positive =
 * input, negative = output.
 *
 * The public RPC caps eth_getLogs at 10k blocks per call, so deep history is read
 * by paging in <=10k-block windows (see useOnchainTape).
 */

export const HOOK_SWAP_EVENT = parseAbiItem(
  "event HookSwap(bytes32 indexed poolId, address indexed sender, int128 amount0, int128 amount1, uint128 hookLPfeeAmount0, uint128 hookLPfeeAmount1)",
);

/** PoolId = keccak256(abi.encode(PoolKey)), verified against on-chain logs. */
export const POOL_ID = !IS_LIVE ? zeroHash : keccak256(
  encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
    [
      CONTRACTS.currency0 as `0x${string}`,
      CONTRACTS.currency1 as `0x${string}`,
      CONTRACTS.fee,
      CONTRACTS.tickSpacing,
      CONTRACTS.hook as `0x${string}`,
    ],
  ),
) as `0x${string}`;

/** Block the hook was deployed at; the floor for log paging. */
export const HOOK_DEPLOY_BLOCK = CONTRACTS.deployBlock;

/** Window width per getLogs call: under the RPC's 10k-block cap, with margin. */
export const LOG_RANGE = 9000n;

type TsOf = (block: bigint) => string;

/** Fetch + decode HookSwap logs in [fromBlock, toBlock], returned newest-first. */
export async function fetchHookSwaps(
  client: PublicClient,
  fromBlock: bigint,
  toBlock: bigint,
  tsOf: TsOf,
): Promise<SwapRow[]> {
  const logs = await client.getLogs({
    address: CONTRACTS.hook as `0x${string}`,
    event: HOOK_SWAP_EVENT,
    args: { poolId: POOL_ID },
    fromBlock,
    toBlock,
  });

  const rows = logs.map((l): SwapRow => {
    const legs = fromPair(CONTRACTS, [l.args.amount0 as bigint, l.args.amount1 as bigint]);
    const buy = legs.usdc > 0n; // USDC in -> buying WETH
    const usdc = fromWei(buy ? legs.usdc : -legs.usdc, "USDC");
    const weth = fromWei(buy ? -legs.weth : legs.weth, "WETH");
    return {
      tx_hash: l.transactionHash,
      block_number: Number(l.blockNumber),
      ts: tsOf(l.blockNumber ?? 0n),
      trader: ((l.args.sender as string) ?? "").toLowerCase(),
      zero_for_one: sideToZeroForOne(CONTRACTS, buy ? "buy" : "sell"),
      side: buy ? "buy_weth" : "sell_weth",
      amount_in: buy ? usdc : weth,
      amount_out: buy ? weth : usdc,
      price: weth > 0 ? usdc / weth : 0,
      notional_usdc: usdc,
      kappa: 0,
      trend: "none",
      spread_frac: 0,
      with_trend: false,
      lvr_captured_usdc: 0,
    };
  });

  return rows.reverse(); // getLogs is ascending; we want newest-first
}

// DetectorSample: the hook's per-block detector trace (deployments >= July 2026)

export const DETECTOR_SAMPLE_EVENT = parseAbiItem(
  "event DetectorSample(uint256 blockNumber, uint256 priceWad, int256 r, int256 sPos, int256 sNeg, uint256 dWad, uint256 sigmaWad, uint256 kappaWad, uint8 trend, uint256 feeWad)",
);

/** One decoded detector sample: the full detector state at one block. */
export type DetectorPoint = {
  block_number: number;
  /** UI price, USDC per WETH. */
  price: number;
  /** Clipped log-return the detector consumed (hook orientation). */
  r: number;
  /** Raw CUSUM evidence in hook orientation, as stored; see `evidenceOf` for the chart's. */
  s_pos: number;
  s_neg: number;
  d: number;
  sigma: number;
  kappa: number;
  /** UI trend label, in chart orientation. */
  trend: TrendLabel;
  fee: number;
};

/** Evidence for a falling and a rising chart: the hook's own price rises (s_pos) when the chart
 *  falls if USDC is currency0, and with it otherwise. */
export const evidenceOf = (p: Pick<DetectorPoint, "s_pos" | "s_neg">): { down: number; up: number } =>
  usdcIsToken0(CONTRACTS) ? { down: p.s_pos, up: p.s_neg } : { down: p.s_neg, up: p.s_pos };

/** Fetch + decode DetectorSample logs in [fromBlock, toBlock], ascending by block. */
export async function fetchDetectorSamples(
  client: PublicClient,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<DetectorPoint[]> {
  const logs = await client.getLogs({
    address: CONTRACTS.hook as `0x${string}`,
    event: DETECTOR_SAMPLE_EVENT,
    fromBlock,
    toBlock,
  });

  return logs.map((l) => ({
    block_number: Number(l.args.blockNumber as bigint),
    price: marketPrice(CONTRACTS, l.args.priceWad as bigint),
    r: fromWad(l.args.r as bigint),
    s_pos: fromWad(l.args.sPos as bigint),
    s_neg: fromWad(l.args.sNeg as bigint),
    d: fromWad(l.args.dWad as bigint),
    sigma: fromWad(l.args.sigmaWad as bigint),
    kappa: fromWad(l.args.kappaWad as bigint),
    trend: marketTrend(CONTRACTS, Number(l.args.trend)),
    fee: fromWad(l.args.feeWad as bigint),
  }));
}
