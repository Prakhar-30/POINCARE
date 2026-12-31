import { useState, type ReactNode } from "react";
import { useAccount } from "wagmi";
import { formatUnits } from "viem";
import { AmountBox } from "@/components/ui/AmountBox";
import { ConnectCta } from "@/components/ui/ConnectCta";
import { Fact, Facts } from "@/components/ui/Facts";
import { Icon } from "@/components/ui/Icon";
import { Seg } from "@/components/ui/Panel";
import { PausedNotice } from "@/components/ui/PausedNotice";
import { ReviewSheet, type ReviewRow } from "@/components/ui/ReviewSheet";
import { TokenIcon } from "@/components/ui/TokenIcon";
import type { useLaunchLiquidity } from "@/hooks/useLaunchLiquidity";
import { useTokenBalance, type LaunchPool, type LaunchToken } from "@/hooks/useLaunchPools";
import { human, NATIVE, priceText, toUnits, typedAmount } from "@/lib/launch";

type Liquidity = ReturnType<typeof useLaunchLiquidity>;

/** Add to a token's pool, or open it when there is none: then these amounts set its first price. */
export function DepositTicket({ token, quote, pool, lp, onPick }: { token: LaunchToken; quote: LaunchToken; pool?: LaunchPool; lp: Liquidity; /** Opens the token list. */ onPick?: () => void }) {
  const { isConnected } = useAccount();
  const [amtToken, setAmtToken] = useState("");
  const [amtQuote, setAmtQuote] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  // what the review shows and sends: taken once, when it opens (see useFrozen)
  const [review, setReview] = useState<{ order: Parameters<Liquidity["deposit"]>[0]; legs: { label: string; amount: ReactNode }[]; rows: ReviewRow[] }>();
  const balToken = useTokenBalance(token);
  const balQuote = useTokenBalance(quote);

  const { rToken, rQuote } = pool ?? { rToken: 0n, rQuote: 0n };
  const priced = rToken > 0n && rQuote > 0n;
  const a = toUnits(amtToken, token.decimals);
  const b = toUnits(amtQuote, quote.decimals);
  // a priced pool fills the other leg at its ratio; an empty one takes both as typed
  const onToken = (v: string) => {
    setAmtToken(v);
    if (priced) setAmtQuote(typedAmount((toUnits(v, token.decimals) * rQuote) / rToken, quote.decimals));
  };
  const onQuote = (v: string) => {
    setAmtQuote(v);
    if (priced) setAmtToken(typedAmount((toUnits(v, quote.decimals) * rToken) / rQuote, token.decimals));
  };

  const shortToken = isConnected && balToken.value !== undefined && a > balToken.value;
  const shortQuote = isConnected && balQuote.value !== undefined && b > balQuote.value;
  const paused = pool?.paused ?? false;
  const disabled = lp.busy || paused || a === 0n || b === 0n || shortToken || shortQuote;
  // price as quote per token, from the pool or from what is typed
  const [forQuote, forToken] = priced ? [rQuote, rToken] : [b, a];
  const price = forToken > 0n ? Number(formatUnits(forQuote, quote.decimals)) / Number(formatUnits(forToken, token.decimals)) : 0;

  const openReview = () => {
    setReview({
      order: { token, quote, amountToken: a, amountQuote: b, hook: pool?.hook, firstDeposit: !priced, reviewed: priced ? { token: rToken, quote: rQuote } : undefined },
      legs: [{ label: "You deposit", amount: <>{amtToken} {token.symbol} + {amtQuote} {quote.symbol}</> }],
      rows: [
        { label: priced ? "Pool price" : "Starting price", value: priceText(price, token.symbol, quote.symbol), tone: priced ? undefined : "warn" },
        { label: token.symbol, value: <Address value={token.address} /> },
        ...(pool ? [{ label: "Pool", value: <Address value={pool.hook} /> }] : []),
        ...(quote.address === NATIVE ? [] : [{ label: quote.symbol, value: <Address value={quote.address} /> }]),
      ],
    });
    setReviewOpen(true);
  };
  const amount = (t: LaunchToken, value: string, onChange: (v: string) => void, balance: bigint | undefined, short: boolean, pick?: () => void) => (
    <AmountBox id={`launch-amt-${t.address}`} label="You deposit" sym={t.symbol} icon={<TokenIcon sym={t.symbol} address={t.address} size={22} />}
      value={value} onChange={onChange} balance={balance === undefined ? undefined : human(balance, t.decimals)} error={short ? "More than your balance" : null} onToken={pick} />
  );

  return (
    <form noValidate className="ticket" onSubmit={(e) => { e.preventDefault(); if (!disabled) openReview(); }}>
      <ReviewSheet
        open={reviewOpen} title={pool ? "Review deposit" : "Review new pool"} legs={review?.legs ?? []} rows={review?.rows ?? []}
        note="Anyone can copy a token's name, so check the full address above. When the price moves you get back a different mix of the two tokens, which can be worth less than holding them."
        confirmLabel={pool ? "Confirm deposit" : "Open pool and deposit"} confirmDisabled={disabled} onClose={() => setReviewOpen(false)}
        onConfirm={() => {
          if (disabled || !review) return;
          setReviewOpen(false);
          void lp.deposit(review.order).then(() => { balToken.refetch(); balQuote.refetch(); });
        }}
      />
      {amount(token, amtToken, onToken, balToken.value, shortToken, onPick)}
      {amount(quote, amtQuote, onQuote, balQuote.value, shortQuote)}
      <Facts>
        <Fact label={priced ? "Pool price" : "Starting price"}>{priceText(price, token.symbol, quote.symbol)}</Fact>
      </Facts>
      {!priced && (
        <p role="note" className="launch-note">
          <b>Your deposit sets the starting price.</b> If {token.symbol} already trades somewhere, match that price: traders correct a wrong one at your cost.
        </p>
      )}
      {paused && <PausedNotice what="Deposits" />}
      {!isConnected ? <ConnectCta /> : (
        <button type="submit" disabled={disabled} aria-busy={lp.busy} className="btn btn-primary btn-lg btn-block">
          {lp.busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
          {paused ? "Deposits paused"
            : lp.busy ? "Confirming…"
            : shortToken || shortQuote ? `Not enough ${shortToken ? token.symbol : quote.symbol}`
            : a === 0n || b === 0n ? (priced ? "Enter an amount" : "Enter both amounts")
            : pool ? "Deposit" : "Open pool and deposit"}
        </button>
      )}
    </form>
  );
}

const Address = ({ value }: { value: string }) => <span translate="no" style={{ fontFamily: "var(--font-mono)", fontSize: 12, overflowWrap: "anywhere" }}>{value}</span>;

const PCTS = ["25", "50", "75", "100"] as const;

/** Take a deposit out of one pool. */
export function WithdrawTicket({ pool, lp }: { pool: LaunchPool; lp: Liquidity }) {
  const [pct, setPct] = useState<(typeof PCTS)[number]>("100");
  const shares = pct === "100" ? pool.shares : (pool.shares * BigInt(pct)) / 100n;
  const [outToken, outQuote] = [pool.rToken, pool.rQuote].map((r) => (pool.supply > 0n ? (shares * r) / pool.supply : 0n));

  return (
    <div className="ticket">
      <Seg value={pct} onChange={setPct} label="Share of your deposit to withdraw" options={PCTS.map((p) => ({ id: p, label: `${p}%` }))} />
      <Facts>
        <Fact label="You receive about">{human(outToken, pool.token.decimals)} {pool.token.symbol} + {human(outQuote, pool.quote.decimals)} {pool.quote.symbol}</Fact>
      </Facts>
      <button type="button" disabled={lp.busy || shares === 0n} aria-busy={lp.busy} className="btn btn-primary btn-lg btn-block"
        onClick={() => void lp.withdraw({ hook: pool.hook, token: pool.token.address, quote: pool.quote.address, shares, outToken, outQuote })}>
        {lp.busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
        {lp.busy ? "Confirming…" : `Withdraw ${pct}%`}
      </button>
    </div>
  );
}
