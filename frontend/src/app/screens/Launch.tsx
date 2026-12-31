import { useState, type ReactNode } from "react";
import { useUrlParams } from "@/hooks/useParam";
import { useAccount } from "wagmi";
import { formatUnits, parseUnits, type Address as Addr } from "viem";
import { CHAIN_NAME, EXPLORER, hasLaunchFactory } from "@/config/contracts";
import { X_PROFILE } from "@/config/links";
import { useLaunchPools, useTokenBalance, type LaunchPool, type LaunchToken } from "@/hooks/useLaunchPools";
import { useLaunchLiquidity } from "@/hooks/useLaunchLiquidity";
import { AmountBox } from "@/components/ui/AmountBox";
import { PanelHead, Seg } from "@/components/ui/Panel";
import { TokenIcon } from "@/components/ui/TokenIcon";
import { TxSteps } from "@/components/ui/TxSteps";
import { Icon } from "@/components/ui/Icon";
import { Skel } from "@/components/ui/Skeleton";
import { ConnectCta } from "@/components/ui/ConnectCta";
import { PausedNotice } from "@/components/ui/PausedNotice";
import { ReviewSheet, type ReviewRow } from "@/components/ui/ReviewSheet";
import { NATIVE } from "@/lib/launch";
import { fmtNum, fmtPct, shorten } from "@/lib/format";

/**
 * Launch pools: a team launching a token runs a Poincaré pool for it beside its other venues.
 * The token is listed first; then anyone picks it, opens its pool if nobody has, and deposits.
 * The pool list is on the left, the ticket on the right (first on phones, where it is the reason
 * for the visit). The picked pair lives in the URL, so a link can open on a given token.
 */

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const human = (v: bigint, decimals: number) => {
  const n = Number(formatUnits(v, decimals));
  return n >= 1e6 ? compact.format(n) : fmtNum(n, n >= 1 ? 2 : 6);
};
/** Typed amount to base units; anything unparseable reads as zero. */
const toUnits = (v: string, decimals: number) => {
  try {
    const [i, f = ""] = v.split(".");
    return parseUnits(`${i || "0"}.${f.slice(0, decimals) || "0"}`, decimals);
  } catch {
    return 0n;
  }
};
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export function Launch() {
  const data = useLaunchPools();
  const [params, write] = useUrlParams();
  const [mode, setMode] = useState<"add" | "remove">("add");

  // A link naming a token that is not listed must say so, never open on another token in its place.
  const asked = params.get("token") ?? undefined;
  const listed = data.tokens.find((t) => same(t.address, asked));
  const token = asked ? listed : data.tokens[0];
  const quote = data.quotes.find((q) => same(q.address, params.get("quote") ?? undefined)) ?? data.quotes[0];
  const pick = (t?: Addr, q?: Addr) => write({ ...(t && { token: t }), ...(q && { quote: q }) });

  const lp = useLaunchLiquidity(data.refetch);

  return (
    <div className="screen" data-size="wide-single"><div className="screen-main">
      <header className="screen-head">
        <h2>Launch pools</h2>
        <p>Launching a token? Open a pool for it here. You can withdraw any time.</p>
      </header>

      {!hasLaunchFactory ? <NotLive /> : (
        <div className="grid gap-3 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_380px] items-start">
          <PoolList data={data} selected={token && quote ? data.poolFor(token.address, quote.address) : undefined}
            onPick={(p) => { pick(p.token.address, p.quote.address); setMode("add"); }} />
          <section className="card order-first lg:order-none" aria-labelledby="launch-ticket">
            <PanelHead id="launch-ticket" title={mode === "add" ? "Deposit" : "Withdraw"}>
              <Seg value={mode} onChange={setMode} label="Ticket" options={[{ id: "add", label: "Deposit" }, { id: "remove", label: "Withdraw" }]} />
            </PanelHead>
            {mode === "add"
              ? <DepositTicket key={`${token?.address}-${quote?.address}`} unlisted={!!asked && !listed && !data.loading} data={data} token={token} quote={quote} pick={pick} lp={lp} />
              : <WithdrawTicket pools={data.pools.filter((p) => p.shares > 0n)} lp={lp} />}
          </section>
        </div>
      )}
      <TxSteps stepper={lp.stepper} title={mode === "add" ? "Depositing" : "Withdrawing"} />
    </div></div>
  );
}

function NotLive() {
  return (
    <section className="card" aria-labelledby="launch-soon" style={{ padding: "18px 20px" }}>
      <h3 id="launch-soon" className="font-display" style={{ fontSize: 15, fontWeight: 650, color: "var(--text)" }}>Not live on {CHAIN_NAME} yet</h3>
      <p style={{ marginTop: 6, maxWidth: "68ch", fontSize: 14, lineHeight: 1.55, color: "var(--text-2)" }}>
        Launch pools are built and tested, and open here once they are deployed. How it will work:
      </p>
      <ol className="flex flex-col" style={{ marginTop: 10, gap: 8, paddingLeft: 20, listStyle: "decimal", maxWidth: "68ch", fontSize: 14, lineHeight: 1.5, color: "var(--text-2)" }}>
        <li>Your token is checked and listed: a standard token, no transfer fees or rebasing.</li>
        <li>You pick it here with ETH or a stablecoin, open its pool, and deposit. Your first deposit sets the starting price.</li>
        <li>Traders reach the pool through Uniswap like any other. You withdraw whenever you want; withdrawals are never paused.</li>
      </ol>
    </section>
  );
}

function PoolList({ data, selected, onPick }: { data: ReturnType<typeof useLaunchPools>; selected?: LaunchPool; onPick: (p: LaunchPool) => void }) {
  return (
    <section className="card" aria-labelledby="launch-pools">
      <PanelHead id="launch-pools" title={<>Pools {data.pools.length > 0 && <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-3)" }}>{data.pools.length}</span>}</>} />
      {data.loading ? (
        <div className="flex flex-col gap-3 px-5 py-4">{[0, 1, 2].map((i) => <Skel key={i} />)}</div>
      ) : data.error ? (
        <p className="px-5 py-4" style={{ fontSize: 13, color: "var(--text-2)" }}>Could not read the pools. They reload on their own.</p>
      ) : data.pools.length === 0 ? (
        <p className="px-5 py-4" style={{ fontSize: 13, lineHeight: 1.5, color: "var(--text-2)" }}>
          No pools yet. {data.tokens.length > 0 ? "Pick a listed token in the ticket to open the first one." : "Pools open here once a token is listed."}
        </p>
      ) : (
        <ul>
          {data.pools.map((p) => {
            const active = p.hook === selected?.hook;
            const share = p.supply > 0n ? Number((p.shares * 1_000_000n) / p.supply) / 1e6 : 0;
            return (
              <li key={p.hook} style={{ borderBottom: "1px solid var(--divider)" }}>
                <button type="button" onClick={() => onPick(p)} aria-pressed={active}
                  className="w-full flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-left launch-row"
                  style={{ background: active ? "var(--lav-soft)" : undefined }}>
                  <span className="flex items-center gap-2.5 min-w-0" style={{ flex: "1 1 180px" }}>
                    <span className="flex shrink-0" aria-hidden="true">
                      <TokenIcon sym={p.token.symbol} address={p.token.address} size={24} />
                      <span style={{ marginLeft: -8 }}><TokenIcon sym={p.quote.symbol} address={p.quote.address} size={24} /></span>
                    </span>
                    <span className="truncate" style={{ fontSize: 14, fontWeight: 650, color: "var(--text)" }}>{p.token.symbol} / {p.quote.symbol}</span>
                    {p.paused && <span className="rounded-full px-2 py-0.5 shrink-0" style={{ fontSize: 12, fontWeight: 650, color: "var(--warn-label)", background: "var(--warn-bg)" }}>Paused</span>}
                  </span>
                  <span className="tabular-nums" style={{ fontSize: 13, color: "var(--text-2)" }}>
                    {p.rToken > 0n ? <>{human(p.rToken, p.token.decimals)} {p.token.symbol} + {human(p.rQuote, p.quote.decimals)} {p.quote.symbol}</> : "No liquidity yet"}
                  </span>
                  {p.shares > 0n && <span className="tabular-nums" style={{ fontSize: 13, fontWeight: 650, color: "var(--text)" }}>You: {fmtPct(share, share < 0.01 ? 3 : 2)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function DepositTicket({ data, token, quote, pick, lp, unlisted }: {
  unlisted: boolean;
  data: ReturnType<typeof useLaunchPools>;
  token?: LaunchToken;
  quote?: LaunchToken;
  pick: (t?: Addr, q?: Addr) => void;
  lp: ReturnType<typeof useLaunchLiquidity>;
}) {
  const { isConnected } = useAccount();
  const [amtToken, setAmtToken] = useState("");
  const [amtQuote, setAmtQuote] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  // what the review shows and sends: taken once, when it opens (see useFrozen)
  const [review, setReview] = useState<{ order: Parameters<typeof lp.deposit>[0]; legs: { label: string; amount: ReactNode }[]; rows: ReviewRow[] }>();
  const balToken = useTokenBalance(token);
  const balQuote = useTokenBalance(quote);

  if (data.loading) return <div className="flex flex-col gap-3 px-5 py-4">{[0, 1, 2].map((i) => <Skel key={i} />)}</div>;
  if (unlisted) {
    return (
      <div className="ticket">
        <p className="empty-line">This token is not listed here. Check the link with whoever sent it.</p>
        {data.tokens[0] && <button type="button" className="btn btn-secondary btn-sm" onClick={() => pick(data.tokens[0].address)}>See listed tokens</button>}
      </div>
    );
  }
  if (!token || !quote) {
    return (
      <div className="flex flex-col items-start gap-3 px-5 py-4">
        <p style={{ fontSize: 13, lineHeight: 1.5, color: "var(--text-2)" }}>No token is listed yet. Teams launching a token can ask to be listed.</p>
        <a href={X_PROFILE} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm" aria-label="Ask to be listed: message Poincaré on X (opens in a new tab)">
          <Icon name="xSocial" size={13} aria-hidden="true" /> Ask to be listed
        </a>
      </div>
    );
  }

  const pool = data.poolFor(token.address, quote.address);
  const { rToken, rQuote } = pool ?? { rToken: 0n, rQuote: 0n };
  const priced = rToken > 0n && rQuote > 0n;
  const a = toUnits(amtToken, token.decimals);
  const b = toUnits(amtQuote, quote.decimals);
  // a priced pool fills the other leg at its ratio; an empty one takes both as typed
  const onToken = (v: string) => {
    setAmtToken(v);
    if (priced) setAmtQuote(formatUnits((toUnits(v, token.decimals) * rQuote) / rToken, quote.decimals));
  };
  const onQuote = (v: string) => {
    setAmtQuote(v);
    if (priced) setAmtToken(formatUnits((toUnits(v, quote.decimals) * rToken) / rQuote, token.decimals));
  };

  const shortToken = isConnected && balToken.value !== undefined && a > balToken.value;
  const shortQuote = isConnected && balQuote.value !== undefined && b > balQuote.value;
  const paused = pool?.paused ?? false;
  const disabled = lp.busy || paused || a === 0n || b === 0n || shortToken || shortQuote;
  // price as quote per token, from the pool or from what is typed
  const price = priced
    ? Number(formatUnits(rQuote, quote.decimals)) / Number(formatUnits(rToken, token.decimals))
    : a > 0n && b > 0n ? Number(formatUnits(b, quote.decimals)) / Number(formatUnits(a, token.decimals)) : 0;

  return (
    <form noValidate className="flex flex-col" onSubmit={(e) => {
      e.preventDefault();
      if (disabled) return;
      setReview({
        order: { token, quote, amountToken: a, amountQuote: b, hook: pool?.hook, firstDeposit: !priced, reviewed: priced ? { token: rToken, quote: rQuote } : undefined },
        legs: [{ label: "You deposit", amount: <>{amtToken} {token.symbol} + {amtQuote} {quote.symbol}</> }],
        rows: [
          { label: priced ? "Pool price" : "Starting price", value: price > 0 ? `1 ${token.symbol} = ${fmtNum(price, price >= 1 ? 4 : 8)} ${quote.symbol}` : "—", tone: priced ? undefined : "warn" },
          { label: token.symbol, value: <Address value={token.address} /> },
          ...(pool ? [{ label: "Pool", value: <Address value={pool.hook} /> }] : []),
          ...(quote.address === NATIVE ? [] : [{ label: quote.symbol, value: <Address value={quote.address} /> }]),
        ],
      });
      setReviewOpen(true);
    }}>
      <ReviewSheet
        open={reviewOpen} title={pool ? "Review deposit" : "Review new pool"}
        legs={review?.legs ?? []} rows={review?.rows ?? []}
        note="Anyone can copy a token's name. Check that the full address above is the token you mean."
        confirmLabel={pool ? "Confirm deposit" : "Open pool and deposit"} confirmDisabled={disabled} onClose={() => setReviewOpen(false)}
        onConfirm={() => {
          if (disabled || !review) return;
          setReviewOpen(false);
          void lp.deposit(review.order).then(() => { balToken.refetch(); balQuote.refetch(); });
        }}
      />
      <div style={{ padding: "14px 16px 10px" }} className="flex flex-col gap-3">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 items-end">
          <label className="flex flex-col gap-1.5" style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>
            Token
            <select className="field launch-select" value={token.address} onChange={(e) => { pick(e.target.value as Addr); }}
              style={{ padding: "9px 12px", fontSize: 16, fontWeight: 650, color: "var(--text)" }}>
              {data.tokens.map((t) => <option key={t.address} value={t.address}>{t.symbol} · {shorten(t.address)}</option>)}
            </select>
          </label>
          <Seg value={quote.address} onChange={(q) => { pick(undefined, q); }} label="Paired with"
            options={data.quotes.map((q) => ({ id: q.address, label: q.symbol }))} />
        </div>

        <PoolStatus pool={pool} token={token} quote={quote} rToken={rToken} rQuote={rQuote} />

        <AmountField token={token} value={amtToken} onInput={onToken} balance={balToken.value} short={shortToken} />
        <AmountField token={quote} value={amtQuote} onInput={onQuote} balance={balQuote.value} short={shortQuote} />

        <dl className="flex flex-col gap-2 pt-3" style={{ borderTop: "1px solid var(--divider)", fontSize: 13 }}>
          <Row label={priced ? "Pool price" : "Starting price"}>{price > 0 ? `1 ${token.symbol} = ${fmtNum(price, price >= 1 ? 4 : 8)} ${quote.symbol}` : "—"}</Row>
        </dl>
      </div>

      <div style={{ padding: "10px 16px 14px", borderTop: "1px solid var(--divider)" }}>
        {!priced && (
          <p role="note" className="rounded-lg" style={{ margin: "0 0 8px", padding: "8px 10px", fontSize: 12, lineHeight: 1.45, color: "var(--text-2)", background: "var(--warn-bg)", border: "1px solid var(--warn-border)" }}>
            <b style={{ color: "var(--warn-label)" }}>Your deposit sets the starting price.</b> Match the price on your other venues: arbitrage corrects a wrong price at your cost.
            {!pool && " Opening the pool deploys its contract once, for about 4.6M gas."}
          </p>
        )}
        {paused && <PausedNotice what="Deposits" />}
        {!isConnected ? <ConnectCta label="Connect wallet" /> : (
          <button type="submit" disabled={disabled} aria-busy={lp.busy} className="btn btn-primary btn-lg btn-block">
            {lp.busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
            {paused ? "Deposits paused" : lp.busy ? "Confirming…" : shortToken || shortQuote ? "Insufficient balance" : pool ? "Deposit" : "Open pool and deposit"}
          </button>
        )}
      </div>
    </form>
  );
}

const Address = ({ value }: { value: string }) => <span translate="no" style={{ fontFamily: "var(--font-mono)", fontSize: 12, overflowWrap: "anywhere" }}>{value}</span>;

function PoolStatus({ pool, token, quote, rToken, rQuote }: { pool?: LaunchPool; token: LaunchToken; quote: LaunchToken; rToken: bigint; rQuote: bigint }) {
  const text = !pool ? `No ${token.symbol} / ${quote.symbol} pool yet. Your deposit opens it.`
    : rToken === 0n ? "Opened, no liquidity yet."
    : `Holds ${human(rToken, token.decimals)} ${token.symbol} and ${human(rQuote, quote.decimals)} ${quote.symbol}.`;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1" style={{ fontSize: 13, color: "var(--text-2)" }}>
      {text}
      {pool && (
        <a href={`${EXPLORER}/address/${pool.hook}`} target="_blank" rel="noreferrer" className="link-quiet inline-flex items-center gap-1" translate="no"
          aria-label={`Pool contract ${pool.hook} on the block explorer (opens in a new tab)`} style={{ fontSize: 12, fontWeight: 600, fontFamily: "var(--font-mono)" }}>
          {shorten(pool.hook)} <Icon name="external" size={11} aria-hidden="true" />
        </a>
      )}
    </p>
  );
}

function AmountField({ token, value, onInput, balance, short }: { token: LaunchToken; value: string; onInput: (v: string) => void; balance?: bigint; short: boolean }) {
  return (
    <AmountBox id={`launch-amt-${token.address}`} label="You deposit" sym={token.symbol} icon={<TokenIcon sym={token.symbol} address={token.address} size={20} />}
      value={value} onChange={onInput} balance={balance === undefined ? undefined : human(balance, token.decimals)} error={short ? "More than your balance" : null} />
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt style={{ color: "var(--text-3)" }}>{label}</dt>
      <dd className="min-w-0 text-right tabular-nums" style={{ color: "var(--text-2)", fontWeight: 700 }}>{children}</dd>
    </div>
  );
}

const PCTS = [25, 50, 75, 100] as const;

function WithdrawTicket({ pools, lp }: { pools: LaunchPool[]; lp: ReturnType<typeof useLaunchLiquidity> }) {
  const { isConnected } = useAccount();
  const [hook, setHook] = useState<Addr>();
  const [pct, setPct] = useState<(typeof PCTS)[number]>(100);
  const pool = pools.find((p) => p.hook === hook) ?? pools[0];

  if (!isConnected) return <div style={{ padding: "14px 16px" }}><ConnectCta label="Connect wallet to withdraw" /></div>;
  if (!pool) return <p className="px-5 py-4" style={{ fontSize: 13, color: "var(--text-2)" }}>You have no liquidity in a launch pool.</p>;

  const shares = pct === 100 ? pool.shares : (pool.shares * BigInt(pct)) / 100n;
  const outToken = pool.supply > 0n ? (shares * pool.rToken) / pool.supply : 0n;
  const outQuote = pool.supply > 0n ? (shares * pool.rQuote) / pool.supply : 0n;

  return (
    <div className="flex flex-col">
      <div style={{ padding: "14px 16px 10px" }} className="flex flex-col gap-3">
        {pools.length > 1 && (
          <label className="flex flex-col gap-1.5" style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>
            Pool
            <select className="field launch-select" value={pool.hook} onChange={(e) => setHook(e.target.value as Addr)}
              style={{ padding: "9px 12px", fontSize: 16, fontWeight: 650, color: "var(--text)" }}>
              {pools.map((p) => <option key={p.hook} value={p.hook}>{p.token.symbol} / {p.quote.symbol}</option>)}
            </select>
          </label>
        )}
        <Seg value={String(pct)} onChange={(v) => setPct(Number(v) as (typeof PCTS)[number])} label="Share to withdraw"
          options={PCTS.map((p) => ({ id: String(p), label: `${p}%` }))} />
        <dl className="flex flex-col gap-2" style={{ fontSize: 13 }}>
          <Row label="You receive about">{human(outToken, pool.token.decimals)} {pool.token.symbol} + {human(outQuote, pool.quote.decimals)} {pool.quote.symbol}</Row>
          <Row label="Withdrawals">Never paused</Row>
        </dl>
      </div>
      <div style={{ padding: "10px 16px 14px", borderTop: "1px solid var(--divider)" }}>
        <button type="button" onClick={() => void lp.withdraw({ hook: pool.hook, token: pool.token.address, quote: pool.quote.address, shares, outToken, outQuote })} disabled={lp.busy || shares === 0n} aria-busy={lp.busy} className="btn btn-primary btn-lg btn-block">
          {lp.busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
          {lp.busy ? "Confirming…" : `Withdraw ${pct}%`}
        </button>
      </div>
    </div>
  );
}
