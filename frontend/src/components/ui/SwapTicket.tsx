import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAccount } from "wagmi";
import type { PoolState } from "@/hooks/usePoolState";
import { useFrozen } from "@/hooks/useFrozen";
import { useBalances } from "@/hooks/useBalances";
import { useChainOffline } from "@/hooks/useChainHealth";
import { useMarketPrice } from "@/hooks/useMarketPrice";
import { MAX_OFF_MARKET } from "@/lib/marketCheck";
import { useSwap } from "@/hooks/useSwap";
import { useTradeQuote } from "@/hooks/useQuote";
import { AmountBox } from "@/components/ui/AmountBox";
import { ConnectCta } from "@/components/ui/ConnectCta";
import { Disclosure } from "@/components/ui/Disclosure";
import { Fact, Facts } from "@/components/ui/Facts";
import { GetTokens } from "@/components/ui/GetTokens";
import { Icon } from "@/components/ui/Icon";
import { PausedNotice } from "@/components/ui/PausedNotice";
import { ReviewSheet } from "@/components/ui/ReviewSheet";
import { TrendFeeNote } from "@/components/ui/TrendFeeNote";
import { TxSteps } from "@/components/ui/TxSteps";
import { CHAIN_NAME } from "@/config/contracts";
import { fmtBig, fmtNum, fmtPct, fmtUsd } from "@/lib/format";
import { trackOnce } from "@/lib/telemetry";
import { fromWei, legsOf } from "@/lib/units";
import type { Side } from "@/lib/poincare-sdk";

const SLIPPAGE = [0.1, 0.5, 1] as const; // %
/** Above this the visitor has to accept the price explicitly. */
const IMPACT_WARN = 0.01;

const dpOf = (sym: string) => (sym === "WETH" ? 5 : 2);
const floorTo = (v: number, sym: string) => {
  const f = sym === "WETH" ? 1e6 : 1e2;
  return String(Math.floor(v * f) / f);
};

/** Pay, receive, one line about fees, one button. Everything else is under Details. */
export function SwapTicket({ s, side, setSide, amt, setAmt, onOverTime, onToken }: {
  s: PoolState; side: Side; setSide: (s: Side) => void; amt: string; setAmt: (v: string) => void; onOverTime: () => void;
  /** Opens the token list, when there are launched tokens to choose from. */
  onToken?: () => void;
}) {
  const { isConnected } = useAccount();
  const bal = useBalances();
  const { market, unknown } = useMarketPrice();
  const offline = useChainOffline();
  const { swap, status, stepper, reset } = useSwap();
  const q = useTradeQuote(s, amt, side);
  const [slip, setSlip] = useState<number>(0.5);
  const [accepted, setAccepted] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  useEffect(() => setAccepted(false), [amt, side]);

  const buying = side === "buy";
  const verb = buying ? "Buy" : "Sell";
  const { inSym, outSym } = legsOf(side);
  const spread = buying ? s.spreadBuy : s.spreadSell;
  const have = buying ? bal.usdc : bal.weth;
  const amount = Number(amt) || 0;
  const fee = s.known ? fmtPct(s.fee + spread) : "—";
  const usd = amount * (buying ? 1 : s.price);
  const slippageBps = BigInt(Math.round(slip * 100));
  const minOutWei = q.outWei === null ? 0n : (q.outWei * (10_000n - slippageBps)) / 10_000n;
  const atLeast = `${fmtBig(fromWei(minOutWei, outSym), dpOf(outSym))} ${outSym}`;
  const outText = q.out > 0 ? fmtBig(q.out, dpOf(outSym)) : "";

  // how far this trade itself moves the price, without the fees
  const curvePrice = q.baseOut > 0 && amount > 0 ? (buying ? amount / q.baseOut : q.baseOut / amount) : 0;
  const impact = s.price > 0 && curvePrice > 0 ? Math.abs(curvePrice - s.price) / s.price : 0;
  // how much worse than the wider market the price is, when that is known
  const offMarket = market && q.execPrice > 0 ? (buying ? q.execPrice / market - 1 : 1 - q.execPrice / market) : 0;
  // useSwap refuses this far off the market, so it is not offered as a choice
  const tooFar = offMarket > MAX_OFF_MARKET;
  const costly = tooFar ? null
    : impact > IMPACT_WARN ? `This trade is large for the pool and moves the price by ${impact > 1 ? "more than 100%" : fmtPct(impact)}.`
    : unknown && amount > 0 ? "The market price can't be checked right now, so compare this price yourself." : null;

  const busy = status === "busy";
  const short = isConnected && bal.known && amount > have + 1e-9;
  const nothingToSpend = isConnected && bal.known && have <= 0 && amount > 0;
  const disabled = s.paused || offline || busy || (isConnected && !bal.known) || amount <= 0 || !q.fresh || q.out <= 0 || short || tooFar || (costly !== null && !accepted);
  const cta = s.paused ? "Swaps paused"
    : offline ? `Can't reach ${CHAIN_NAME}, retrying…`
    : busy ? "Confirming…"
    : status === "success" ? "Done"
    : amount <= 0 ? "Enter an amount"
    : short ? `Not enough ${inSym}`
    : !q.fresh || q.out <= 0 ? "Getting the price…"
    : tooFar ? "Too far from the market price"
    : costly && !accepted ? "Accept the price first"
    : `${verb} WETH`;

  useEffect(() => { if (isConnected && q.outWei) trackOnce("swap_quoted", { side }); }, [isConnected, q.outWei, side]);

  // Read out once typing settles, not on every refreshed quote.
  const outRef = useRef(outText);
  outRef.current = outText;
  const [spoken, setSpoken] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSpoken(outRef.current), 900);
    return () => clearTimeout(t);
  }, [amt, side]);

  /** Turning the swap around keeps its value, not its digits. */
  const flip = () => {
    if (amount > 0 && s.price > 0) setAmt(buying ? floorTo(amount / s.price, "WETH") : floorTo(amount * s.price, "USDC"));
    setSide(buying ? "sell" : "buy");
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!disabled) setReviewOpen(true);
  };
  const review = useFrozen(reviewOpen, {
    order: { amountIn: amt, side, minOutWei, slippageBps, quote: q, uncheckedOk: unknown && accepted },
    legs: [
      { label: "You pay", amount: <>{fmtNum(amount, 6)} {inSym}</>, sub: `≈ ${fmtUsd(usd, { dp: 2 })}` },
      { label: "You receive", amount: <>{outText} {outSym}</>, sub: `At least ${atLeast}` },
    ],
    rows: [
      { label: "Price", value: q.execPrice > 0 ? `1 WETH = ${fmtNum(q.execPrice, 2)} USDC` : "—" },
      { label: "Fees", value: fee, tone: spread > 0 ? "warn" as const : undefined },
    ],
    note: `If you would get less than ${atLeast}, the swap cancels itself and you only pay the network fee.`,
  });
  const onConfirm = async () => {
    if (disabled) return;
    setReviewOpen(false);
    await swap(review.order);
    bal.refetch();
    setTimeout(reset, 2500);
  };

  return (
    <>
      <TxSteps stepper={stepper} title={`${verb}ing WETH`} />
      <ReviewSheet
        open={reviewOpen} title={`Review ${verb.toLowerCase()}`}
        legs={review.legs} rows={review.rows} note={review.note}
        confirmLabel={`Confirm ${verb.toLowerCase()}`} confirmDisabled={disabled} onConfirm={() => void onConfirm()} onClose={() => setReviewOpen(false)}
      />
      <form onSubmit={onSubmit} noValidate className="ticket">
        <div className="swap-pair">
          <AmountBox id="ticket-amount" label="You pay" sym={inSym} onToken={buying ? undefined : onToken} value={amt} onChange={setAmt}
            balance={isConnected && bal.known ? fmtBig(have, dpOf(inSym)) : undefined} max={have > 0 ? () => setAmt(floorTo(have, inSym)) : undefined}
            sub={amount > 0 ? `≈ ${fmtUsd(usd, { dp: 2 })}` : " "} />
          <button type="button" className="swap-flip" onClick={flip} aria-label={`Switch to ${buying ? "selling" : "buying"} WETH`}>
            <Icon name="swap" size={17} aria-hidden="true" />
          </button>
          <AmountBox id="ticket-receive" label="You receive" sym={outSym} onToken={buying ? onToken : undefined} value={outText}
            sub={q.execPrice > 0 ? `1 WETH = ${fmtNum(q.execPrice, 2)} USDC` : " "} />
        </div>
        <span className="sr-only" aria-live="polite">{spoken && `You receive about ${spoken} ${outSym}`}</span>

        <TrendFeeNote side={side} spread={spread} known={s.known} loading={s.loading} onOverTime={onOverTime} />
        {tooFar && !short && <p className="consent"><span>This price is {fmtPct(offMarket)} worse than the market price. Try a smaller amount, or wait for the pool's price to come back.</span></p>}
        {costly && !short && (
          <label className="consent">
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
            <span>{costly} <b>Swap anyway</b></span>
          </label>
        )}
        {s.paused && <PausedNotice what="Swaps" />}

        {!isConnected ? <ConnectCta />
          : nothingToSpend ? (
            <div className="get-tokens">
              <p>You need {inSym} in your wallet on {CHAIN_NAME}.</p>
              <GetTokens className="btn btn-secondary btn-sm" />
            </div>
          ) : (
            <button type="submit" disabled={disabled} aria-busy={busy} className="btn btn-primary btn-lg btn-block">
              {busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
              {cta}
            </button>
          )}

        <Disclosure label="Details" value={`Fee ${fee}`}>
          <Facts>
            <Fact label="Base fee">{s.known ? fmtPct(s.fee) : "—"}</Fact>
            <Fact label="Trend fee" tone={spread > 0 ? "warn" : undefined}>{!s.known ? "—" : spread > 0 ? fmtPct(spread) : "None"}</Fact>
            <Fact label="Price change from this trade" tone={impact > IMPACT_WARN ? "bad" : undefined}>{impact > 1 ? ">100%" : fmtPct(impact)}</Fact>
            {market !== null && <Fact label="Market price">{fmtNum(market, 2)} USDC</Fact>}
            <Fact label="You receive at least">{atLeast}</Fact>
          </Facts>
          <div className="slippage" role="group" aria-labelledby="slippage-label">
            <span id="slippage-label">Cancel if the price moves by</span>
            <span className="seg seg-sm">
              {SLIPPAGE.map((v) => <button key={v} type="button" className="seg-item" aria-pressed={slip === v} onClick={() => setSlip(v)}>{v}%</button>)}
            </span>
          </div>
        </Disclosure>
      </form>
    </>
  );
}
