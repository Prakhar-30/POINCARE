import type { PublicClient } from "viem";
import { hookAbi } from "./abi/hook.js";
import { lensAbi } from "./abi/lens.js";
import type { PoincareDeployment } from "./deployments.js";
import { type Side, sideToZeroForOne, usdcPerWeth } from "./pool.js";
import { fromWad } from "./units.js";

export type Quote = {
  side: Side;
  amountIn: bigint;
  amountOut: bigint;
  /** Executed price, USDC per WETH. */
  price: number;
  /** Spread this side pays in this block, fraction. */
  spread: number;
  /** Base fee this block, fraction. */
  fee: number;
};

/**
 * Exact-input quote through the Lens, which projects this block's detector sample, so it matches
 * what the router executes in the same block to the wei.
 */
export async function quoteExactInput(client: PublicClient, dep: PoincareDeployment, side: Side, amountIn: bigint): Promise<Quote> {
  const zeroForOne = sideToZeroForOne(dep, side);
  const [amountOut, [spreadWad, feeWad]] = await Promise.all([
    client.readContract({ address: dep.lens, abi: lensAbi, functionName: "quoteExactInput", args: [zeroForOne, amountIn] }),
    client.readContract({ address: dep.hook, abi: hookAbi, functionName: "previewSpread", args: [zeroForOne] }),
  ]);
  return {
    side,
    amountIn,
    amountOut,
    price: usdcPerWeth(dep, side === "buy" ? { usdc: amountIn, weth: amountOut } : { usdc: amountOut, weth: amountIn }),
    spread: fromWad(spreadWad),
    fee: fromWad(feeWad),
  };
}
