import { useReadContract } from "wagmi";
import { CONTRACTS, LENS_ABI, hasLens } from "@/config/contracts";
import { quote, type Quote } from "@/lib/curve";
import { fromWei, legsOf, toWei } from "@/lib/units";
import { sideToZeroForOne, type Side } from "@/lib/poincare-sdk";
import type { PoolState } from "@/hooks/usePoolState";

/** A quote older than this is not traded on, milliseconds. */
const QUOTE_MAX_AGE = 15_000;

export type TradeQuote = Quote & {
  /** Wei-exact output from the PoincareLens (null when the Lens isn't deployed /
   *  the amount is empty). This is the number to build minOut from. */
  outWei: bigint | null;
  /** Where the executable numbers came from. */
  source: "lens" | "local";
  /** False while the contract's quote is missing, failing or old: the app then refuses to trade on it. */
  fresh: boolean;
};

/**
 * The trade quote. Executable amounts come from the PoincareLens, which runs the
 * same libraries and projection as the hook's swap path, so the quote matches
 * execution to the wei. The local float model stays as the instant value while
 * the Lens read is in flight and as the source of the comparison fields (vs
 * 0-fee constant-product, vs a 0.3%-fee pool), counterfactuals the chain
 * cannot answer.
 */
export function useTradeQuote(s: PoolState, amountIn: string, side: Side): TradeQuote {
  const { inSym, outSym } = legsOf(side);
  const amt = Number(amountIn) || 0;
  const inWei = amt > 0 ? toWei(amountIn, inSym) : 0n;

  const spread = side === "buy" ? s.spreadBuy : s.spreadSell;
  const local = quote(fromWei(s.usdc, "USDC"), fromWei(s.weth, "WETH"), amt, side, spread, s.fee);

  const lens = useReadContract({
    address: CONTRACTS.lens as `0x${string}`,
    abi: LENS_ABI,
    functionName: "quoteExactInput",
    args: [sideToZeroForOne(CONTRACTS, side), inWei],
    query: { enabled: hasLens && inWei > 0n, refetchInterval: 4000 },
  });

  const outWei = hasLens && typeof lens.data === "bigint" ? lens.data : null;
  if (outWei === null) return { ...local, outWei: null, source: "local", fresh: !hasLens };

  const out = fromWei(outWei, outSym);
  const execPrice = out > 0 ? (side === "buy" ? amt / out : out / amt) : local.execPrice;
  const mid = s.price;
  const impact = mid > 0 && execPrice > 0 ? Math.abs(execPrice - mid) / mid : local.impact;
  return { ...local, out, execPrice, impact, outWei, source: "lens", fresh: !lens.isError && Date.now() - lens.dataUpdatedAt < QUOTE_MAX_AGE };
}
