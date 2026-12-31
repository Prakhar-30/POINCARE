import { useEffect, useState, type FormEvent } from "react";
import { useAccount } from "wagmi";
import { formatUnits } from "viem";
import { AmountBox } from "@/components/ui/AmountBox";
import { ConnectCta } from "@/components/ui/ConnectCta";
import { Disclosure } from "@/components/ui/Disclosure";
import { Fact, Facts } from "@/components/ui/Facts";
import { Icon } from "@/components/ui/Icon";
import { PausedNotice } from "@/components/ui/PausedNotice";
import { ReviewSheet } from "@/components/ui/ReviewSheet";
import { Skel } from "@/components/ui/Skeleton";
import { TokenIcon } from "@/components/ui/TokenIcon";
import { TxSteps } from "@/components/ui/TxSteps";
import { CHAIN_NAME, EXPLORER } from "@/config/contracts";
import { useChainOffline } from "@/hooks/useChainHealth";
import { useFrozen } from "@/hooks/useFrozen";
import { useLaunchPools, useTokenBalance, type LaunchPool } from "@/hooks/useLaunchPools";
import type { Pair } from "@/hooks/usePair";
import { tradePrice, useLaunchQuote, useLaunchSwap } from "@/hooks/useLaunchSwap";
import { fmtPct, shorten } from "@/lib/format";
import { human, NATIVE, priceText, sameAddress, toUnits } from "@/lib/launch";
import { minOutFor, type Side } from "@/lib/poincare-sdk";

const SLIPPAGE = [0.5, 1, 3] as const; // %; launch pools are thinner than the main one
/** Above this the visitor has to accept the price explicitly. */
const IMPACT_WARN = 0.03;
/** ETH that Max leaves behind for network fees. */
const GAS_RESERVE = 500_000_000_000_000n; // 0.0005 ETH

type Props = { side: Side; setSide: (s: Side) => void; amt: string; setAmt: (v: string) => void; onToken: () => void };

/** Swap for a launched token: the same card as the main pool, against the token's own pool. */
export function LaunchSwap({ pair, ...props }: Props & { pair: NonNullable<Pair> }) {
  const { pools, tokens, loading, refetch } = useLaunchPools();
  const pool = pools.find((p) => sameAddress(p.token.address, pair.token) && sameAddress(p.quote.address, pair.quote));
  if (!pool && loading) return <div className="ticket"><Skel /><Skel /><Skel /></div>;
  if (!pool) {
    return (
      <div className="ticket">
        <NoPool onToken={props.onToken} />
      </div>
    );
  }
  return <Ticket pool={pool} listed={tokens.some((t) => sameAddress(t.address, pool.token.address))} onDone={refetch} {...props} />;
}

export const NoPool = ({ onToken }: { onToken: () => void }) => (
  <>
    <p className="empty-line">This token has no pool here. Check the link with whoever sent it.</p>
    <button type="button" className="btn btn-secondary btn-sm" onClick={onToken}>Choose a token</button>
  </>
);

/** Buy or sell in one pool. A token no longer listed can only be sold. */
function Ticket({ pool, listed, onDone, side, setSide, amt, setAmt, onToken }: Props & { pool: LaunchPool; listed: boolean; onDone: () => void }) {
  const { isConnected } = useAccount();
  const offline = useChainOffline();
  const [slip, setSlip] = useState<number>(1);
  const [accepted, setAccepted] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  useEffect(() => setAccepted(false), [amt, side]);

  const buying = side === "buy";
  const { token, quote } = pool;
  const [pay, get] = buying ? [quote, token] : [token, quote];
  const balance = useTokenBalance(pay);
  const { swap, busy, stepper } = useLaunchSwap(() => { balance.refetch(); onDone(); });
  const amount = toUnits(amt, pay.decimals);
  const q = useLaunchQuote(pool, buying, amount);
  const slippageBps = Math.round(slip * 100);
  const min = minOutFor(q.out, slippageBps);
  const atLeast = `${human(min, get.decimals)} ${get.symbol}`;
  const outText = q.out > 0n ? human(q.out, get.decimals) : "";

  // how far this trade itself moves the price: what it costs beyond the pool's price and the fees
  const price = tradePrice(pool, buying, amount, q.out);
  const mid = tradePrice(pool, true, pool.rQuote, pool.rToken);
  const fees = (q.fee ?? 0) + (q.spread ?? 0);
  const lost = price > 0 && mid > 0 ? (buying ? 1 - mid / price : 1 - price / mid) : 0;
  const impact = Math.max(0, lost - fees);
  const costly = impact > IMPACT_WARN;

  const empty = pool.rToken === 0n;
  const short = isConnected && balance.value !== undefined && amount > balance.value;
  const closed = buying && !listed; // holders of a token we stopped listing can still sell it
  const disabled = pool.paused || offline || busy || empty || closed || amount === 0n || !q.fresh || q.out === 0n || min === 0n || short || (isConnected && balance.value === undefined) || (costly && !accepted);
  const verb = buying ? "Buy" : "Sell";
  const cta = pool.paused ? "Swaps paused"
    : offline ? `Can't reach ${CHAIN_NAME}, retrying…`
    : busy ? "Confirming…"
    : closed ? "No longer listed"
    : empty ? "No liquidity yet"
    : amount === 0n ? "Enter an amount"
    : short ? `Not enough ${pay.symbol}`
    : q.failed ? "The pool can't fill this amount"
    : !q.fresh ? "Getting the price…"
    : min === 0n ? "Amount too small"
    : costly && !accepted ? "Accept the price first"
    : `${verb} ${token.symbol}`;

  const max = balance.value === undefined ? 0n : pay.address === NATIVE ? balance.value - GAS_RESERVE : balance.value;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!disabled) setReviewOpen(true);
  };
  const feeText = q.fee === undefined ? "—" : fmtPct(fees);
  const review = useFrozen(reviewOpen, {
    order: { pool, buying, amount, min, slippageBps },
    legs: [
      { label: "You pay", amount: <>{amt} {pay.symbol}</> },
      { label: "You receive", amount: <>{outText} {get.symbol}</>, sub: `At least ${atLeast}` },
    ],
    rows: [
      { label: "Price", value: priceText(price, token.symbol, quote.symbol) },
      { label: "Fees", value: feeText, tone: (q.spread ?? 0) > 0 ? "warn" as const : undefined },
      { label: `${token.symbol} address`, value: <span translate="no" style={{ fontFamily: "var(--font-mono)", fontSize: 12, overflowWrap: "anywhere" }}>{token.address}</span> },
    ],
    note: `${token.symbol} is newly launched: its price can move fast, and its liquidity can be withdrawn. Anyone can copy a token's name, so check that the address is the one the team published.`,
  });

  const icon = (t: typeof token) => <TokenIcon sym={t.symbol} address={t.address} size={22} />;
  const pick = (t: typeof token) => (t === token ? onToken : undefined);

  return (
    <>
      <TxSteps stepper={stepper} title={`${verb}ing ${token.symbol}`} />
      <ReviewSheet open={reviewOpen} title={`Review ${verb.toLowerCase()}`} legs={review.legs} rows={review.rows} note={review.note}
        confirmLabel={`Confirm ${verb.toLowerCase()}`} confirmDisabled={disabled} onClose={() => setReviewOpen(false)}
        onConfirm={() => { if (!disabled) { setReviewOpen(false); void swap(review.order).then((hash) => hash && setAmt("")); } }} />
      <form onSubmit={onSubmit} noValidate className="ticket">
        <div className="swap-pair">
          <AmountBox id="launch-pay" label="You pay" sym={pay.symbol} icon={icon(pay)} onToken={pick(pay)} value={amt} onChange={setAmt}
            balance={isConnected && balance.value !== undefined ? human(balance.value, pay.decimals) : undefined} max={max > 0n ? () => setAmt(formatUnits(max, pay.decimals)) : undefined} />
          <button type="button" className="swap-flip" aria-label={`Switch to ${buying ? "selling" : "buying"} ${token.symbol}`}
            onClick={() => { setAmt(q.fresh && q.out > 0n ? formatUnits(q.out, get.decimals) : ""); setSide(buying ? "sell" : "buy"); }}>
            <Icon name="swap" size={17} aria-hidden="true" />
          </button>
          <AmountBox id="launch-receive" label="You receive" sym={get.symbol} icon={icon(get)} onToken={pick(get)} value={outText}
            sub={priceText(price || mid, token.symbol, quote.symbol)} />
        </div>
        {costly && !short && q.fresh && (
          <label className="consent">
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
            <span>This trade is large for the pool and moves the price by {fmtPct(impact)}. <b>Swap anyway</b></span>
          </label>
        )}
        {pool.paused && <PausedNotice what="Swaps" />}
        {!isConnected ? <ConnectCta /> : (
          <button type="submit" disabled={disabled} aria-busy={busy} className="btn btn-primary btn-lg btn-block">
            {busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
            {cta}
          </button>
        )}
        <Disclosure label="Details" value={`Fee ${feeText}`}>
          <Facts>
            <Fact label="Base fee">{q.fee === undefined ? "—" : fmtPct(q.fee)}</Fact>
            <Fact label="Trend fee" tone={(q.spread ?? 0) > 0 ? "warn" : undefined}>{q.spread === undefined ? "—" : q.spread > 0 ? fmtPct(q.spread) : "None"}</Fact>
            <Fact label="Price change from this trade" tone={costly ? "bad" : undefined}>{fmtPct(impact)}</Fact>
            <Fact label="You receive at least">{q.out > 0n ? atLeast : "—"}</Fact>
            <Fact label="Pool holds">{human(pool.rToken, token.decimals)} {token.symbol} + {human(pool.rQuote, quote.decimals)} {quote.symbol}</Fact>
            <Fact label={`${token.symbol} address`}>
              <a href={`${EXPLORER}/address/${token.address}`} target="_blank" rel="noreferrer" className="link-quiet inline-flex items-center gap-1" translate="no">
                {shorten(token.address)} <Icon name="external" size={11} aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span>
              </a>
            </Fact>
          </Facts>
          <div className="slippage" role="group" aria-labelledby="launch-slippage">
            <span id="launch-slippage">Cancel if the price moves by</span>
            <span className="seg seg-sm">
              {SLIPPAGE.map((v) => <button key={v} type="button" className="seg-item" aria-pressed={slip === v} onClick={() => setSlip(v)}>{v}%</button>)}
            </span>
          </div>
        </Disclosure>
      </form>
    </>
  );
}
