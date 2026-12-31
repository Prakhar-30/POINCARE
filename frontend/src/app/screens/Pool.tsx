import { useState, type FormEvent } from "react";
import { useAccount } from "wagmi";
import { usePoolState } from "@/hooks/usePoolState";
import { usePosition } from "@/hooks/usePosition";
import { useBalances } from "@/hooks/useBalances";
import { useFrozen } from "@/hooks/useFrozen";
import { useChainOffline } from "@/hooks/useChainHealth";
import { useLiquidity } from "@/hooks/useLiquidity";
import { useMarketPrice } from "@/hooks/useMarketPrice";
import { MAX_OFF_MARKET } from "@/lib/marketCheck";
import { usePoolTotals, useWalletActivity } from "@/hooks/useBackend";
import { usePair } from "@/hooks/usePair";
import { useParam } from "@/hooks/useParam";
import { CHAIN_NAME, CONTRACTS, EXPLORER, hasLaunchFactory } from "@/config/contracts";
import { LaunchEarn } from "@/components/launch/LaunchEarn";
import { AmountBox } from "@/components/ui/AmountBox";
import { ConnectCta } from "@/components/ui/ConnectCta";
import { Disclosure } from "@/components/ui/Disclosure";
import { Fact, Facts } from "@/components/ui/Facts";
import { GetTokens } from "@/components/ui/GetTokens";
import { Icon } from "@/components/ui/Icon";
import { DepthLegend, LiquidityDepth } from "@/components/ui/LiquidityDepth";
import { LpEarnings } from "@/components/ui/LpEarnings";
import { MigrateNotice } from "@/components/ui/MigrateNotice";
import { Unread } from "@/components/ui/OfflineBanner";
import { PausedNotice } from "@/components/ui/PausedNotice";
import { ReviewSheet } from "@/components/ui/ReviewSheet";
import { TokenPicker } from "@/components/ui/TokenPicker";
import { TxLink } from "@/components/ui/TxLink";
import { TxSteps } from "@/components/ui/TxSteps";
import { fmtBig, fmtNum, fmtPct, fmtUsd, fmtWhen, shorten } from "@/lib/format";

/**
 * Earn: deposit into the pool or take your money out, in one card. What it has earned, how the
 * pool is doing and past deposits are below it, closed until opened. A launched token is deposited
 * in the same card (`&token=0x…&quote=0x…`), into its own pool.
 */

const usd = (n: number) => fmtUsd(n, { dp: 2, compact: n >= 1e6 });

export function Pool() {
  const [pair, setPair] = usePair();
  const [picking, setPicking] = useState(false);
  const pick = () => setPicking(true);
  return (
    <>
      {pair ? <div className="screen"><div className="screen-main"><LaunchEarn key={pair.token + pair.quote} pair={pair} onToken={pick} /></div></div> : <MainPool onToken={hasLaunchFactory ? pick : undefined} />}
      <TokenPicker open={picking} onClose={() => setPicking(false)} onPick={(p) => setPair(p, { panel: "" })} />
    </>
  );
}

function MainPool({ onToken }: { onToken?: () => void }) {
  const s = usePoolState();
  const pos = usePosition();
  const bal = useBalances();
  const totals = usePoolTotals().data;
  const me = useWalletActivity();
  const lp = useLiquidity(() => { pos.refetch(); bal.refetch(); });
  const [mode, setMode] = useState<"add" | "remove">("add"); // not in the URL: a link never opens on Withdraw
  const [panel] = useParam("panel", ["none", "earnings"] as const, "none");

  const price = pos.price || s.price;
  const size = pos.poolValueUsdc;
  const has = pos.sharesWei > 0n;

  return (
    <div className="screen">
      <TxSteps stepper={lp.stepper} title={mode === "add" ? "Depositing" : "Withdrawing"} />
      <div className="screen-main">
        <MigrateNotice onWithdrawn={() => { bal.refetch(); setMode("add"); }} />
        <header className="screen-head">
          <h2>{has ? "Your deposit" : "Earn from every swap"}</h2>
          {has
            ? <p><b className="screen-figure">{usd(pos.valueUsdc)}</b>{fmtPct(pos.sharePct, pos.sharePct < 0.01 ? 3 : 2)} of the pool</p>
            : <p>Deposit WETH and USDC. Every swap pays a fee to depositors, and you can withdraw any time.</p>}
        </header>

        <section className="card" aria-label="Deposit or withdraw">
          <div className="tabs" role="group" aria-label="Action">
            <button type="button" aria-pressed={mode === "add"} onClick={() => { setMode("add"); lp.reset(); }}>Deposit</button>
            <button type="button" aria-pressed={mode === "remove"} onClick={() => { setMode("remove"); lp.reset(); }}>Withdraw</button>
          </div>
          {mode === "add" ? <Deposit price={price} size={size} bal={bal} lp={lp} paused={s.paused} onToken={onToken} /> : <Withdraw pos={pos} lp={lp} />}
        </section>

        <section className="card overflow-hidden" aria-label="About this pool">
          <Disclosure label="What depositors earned" value={totals ? usd(totals.lvr_avoided) : undefined} open={panel === "earnings"}>
            <LpEarnings price={price} tvl={size} sharePct={pos.sharePct} shares={pos.shares} positionValue={pos.valueUsdc} totals={totals} lpEvents={me.lpEvents} />
          </Disclosure>
          <Disclosure label="Pool size" value={size > 0 ? fmtUsd(size, { compact: true }) : undefined}>
            <Facts>
              <Fact label="Holds">{fmtBig(pos.weth, 2)} WETH + {fmtBig(pos.usdc, 0)} USDC</Fact>
              <Fact label="Base fee">{s.known ? fmtPct(s.fee) : "—"}</Fact>
              <Fact label="Trend fee now">{!s.known ? "—" : Math.max(s.spreadBuy, s.spreadSell) > 0 ? `${fmtPct(Math.max(s.spreadBuy, s.spreadSell))} on ${s.spreadBuy > 0 ? "buys" : "sells"}` : "None"}</Fact>
              <Fact label="Traded, all time">{totals ? fmtUsd(totals.volume_usdc, { compact: true }) : "—"}</Fact>
              {s.protocolShare && <Fact label="Kept by Poincaré">{shareText(s.protocolShare)}</Fact>}
              <Fact label="Contract"><a href={`${EXPLORER}/address/${CONTRACTS.hook}`} target="_blank" rel="noreferrer" className="link-quiet" translate="no" aria-label="Pool contract on the block explorer (opens in a new tab)">{shorten(CONTRACTS.hook)}</a></Fact>
            </Facts>
          </Disclosure>
          <Disclosure label="How much can trade at each price">
            <LiquidityDepth x={pos.usdc} y={pos.weth} fee={s.fee} spreadBuy={s.spreadBuy} spreadSell={s.spreadSell} range={0.1} height={220} />
            <DepthLegend lean={s.spreadBuy > 0 || s.spreadSell > 0} />
          </Disclosure>
          {me.lpEvents.length > 0 && (
            <Disclosure label="Your deposits and withdrawals" value={me.lpEvents.length}>
              <ul className="rows">
                {me.lpEvents.map((e) => (
                  <li key={e.tx_hash}>
                    <span><b>{e.kind === "add" ? "Deposit" : "Withdrawal"}</b><small>{fmtWhen(e.ts)}</small></span>
                    <span><b>{usd(e.value_usdc || 0)}</b><small>{fmtBig(e.amount1, 4)} WETH + {fmtBig(e.amount0, 2)} USDC</small></span>
                    <TxLink hash={e.tx_hash} />
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </section>
      </div>
    </div>
  );
}

type Lp = ReturnType<typeof useLiquidity>;

function Deposit({ price, size, bal, lp, paused, onToken }: { price: number; size: number; bal: ReturnType<typeof useBalances>; lp: Lp; paused: boolean; onToken?: () => void }) {
  const { isConnected } = useAccount();
  const offline = useChainOffline();
  const { market, unknown } = useMarketPrice();
  const [usdc, setUsdc] = useState("");
  const [weth, setWeth] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);

  // the pool takes both tokens at its own ratio, so typing one fills the other
  const onUsdc = (v: string) => { setUsdc(v); setWeth(price > 0 && Number(v) > 0 ? (Number(v) / price).toFixed(6) : ""); };
  const onWeth = (v: string) => { setWeth(v); setUsdc(price > 0 && Number(v) > 0 ? (Number(v) * price).toFixed(2) : ""); };
  const max = () => (bal.usdc < bal.weth * price ? onUsdc(floor(bal.usdc, 2)) : onWeth(floor(bal.weth, 6)));

  const u = Number(usdc) || 0;
  const w = Number(weth) || 0;
  const value = u + w * price;
  const shareAfter = value > 0 ? value / (size + value) : 0;
  const shortUsdc = isConnected && bal.known && u > bal.usdc + 1e-6;
  const shortWeth = isConnected && bal.known && w > bal.weth + 1e-9;
  const short = shortUsdc || shortWeth;
  const off = market && price > 0 ? Math.abs(price / market - 1) : 0;
  const offMarket = off > MAX_OFF_MARKET || (unknown && value > 0);
  const busy = lp.status === "busy";
  const disabled = paused || offline || busy || !bal.known || u <= 0 || w <= 0 || short || (offMarket && !accepted);
  const cta = paused ? "Deposits paused"
    : offline ? `Can't reach ${CHAIN_NAME}, retrying…`
    : busy ? "Confirming…"
    : lp.status === "success" ? "Done"
    : u <= 0 || w <= 0 ? "Enter an amount"
    : short ? `Not enough ${shortUsdc ? "USDC" : "WETH"}`
    : offMarket && !accepted ? "Accept the price first" : "Deposit";

  const review = useFrozen(reviewOpen, {
    order: { usdc, weth, valueUsdc: value, reviewedPrice: price, offMarketOk: accepted },
    legs: [{ label: "You deposit", amount: <>{fmtNum(w, 6)} WETH + {fmtNum(u, 2)} USDC</>, sub: `≈ ${usd(value)}` }],
    rows: [
      { label: "Your share of the pool", value: fmtPct(shareAfter, shareAfter < 0.0001 ? 4 : 2) },
      { label: "Price used", value: `1 WETH = ${fmtNum(price, 2)} USDC` },
    ],
  });
  const onConfirm = async () => {
    if (disabled) return;
    setReviewOpen(false);
    await lp.add(review.order);
    setTimeout(lp.reset, 2500);
  };

  return (
    <form noValidate className="ticket" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!disabled) setReviewOpen(true); }}>
      <ReviewSheet
        open={reviewOpen} title="Review deposit"
        legs={review.legs} rows={review.rows}
        note="When the price of WETH moves, you get back a different mix of the two tokens. That mix can be worth less than if you had just held them; the fees you earn work against that."
        confirmLabel="Confirm deposit" confirmDisabled={disabled} onConfirm={() => void onConfirm()} onClose={() => setReviewOpen(false)}
      />
      <AmountBox id="liq-weth" label="You deposit" sym="WETH" value={weth} onChange={onWeth} balance={isConnected && bal.known ? fmtBig(bal.weth, 4) : undefined}
        max={bal.weth > 0 && bal.usdc > 0 ? max : undefined} error={shortWeth ? `You have ${fmtBig(bal.weth, 4)} WETH` : null} onToken={onToken} />
      <AmountBox id="liq-usdc" label="And" sym="USDC" value={usdc} onChange={onUsdc} balance={isConnected && bal.known ? fmtBig(bal.usdc, 2) : undefined}
        error={shortUsdc ? `You have ${fmtBig(bal.usdc, 2)} USDC` : null} />
      {value > 0 && <Facts><Fact label="Worth">{usd(value)}</Fact><Fact label="Your share of the pool">{fmtPct(shareAfter, shareAfter < 0.0001 ? 4 : 2)}</Fact></Facts>}
      {offMarket && (
        <label className="consent">
          <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
          <span>{unknown ? "The market price can't be checked right now, so compare the pool's price yourself." : `The pool price is ${fmtPct(off)} away from the market price, so depositing now can lose money.`} <b>Deposit anyway</b></span>
        </label>
      )}
      {paused && <PausedNotice what="Deposits" />}
      {!isConnected ? <ConnectCta /> : (
        <button type="submit" disabled={disabled} aria-busy={busy} className="btn btn-primary btn-lg btn-block">
          {busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}{cta}
        </button>
      )}
      {isConnected && short && <div className="text-center"><GetTokens /></div>}
    </form>
  );
}

const floor = (n: number, dp: number) => String(Math.floor(n * 10 ** dp) / 10 ** dp);

function Withdraw({ pos, lp }: { pos: ReturnType<typeof usePosition>; lp: Lp }) {
  const { isConnected } = useAccount();
  const [pct, setPct] = useState(100);
  const [reviewOpen, setReviewOpen] = useState(false);
  const usdc = pos.redeemsUsdc * (pct / 100);
  const weth = pos.redeemsWeth * (pct / 100);
  const value = usdc + weth * pos.price;
  const busy = lp.status === "busy";
  const review = useFrozen(reviewOpen, {
    // from the exact on-chain balance: a value rebuilt from decimals can land above it and fail
    order: { shares: (pos.sharesWei * BigInt(pct)) / 100n, usdc, weth, valueUsdc: value },
    legs: [{ label: "You receive", amount: <>{fmtNum(weth, 6)} WETH + {fmtNum(usdc, 2)} USDC</>, sub: `≈ ${usd(value)}` }],
  });

  if (!isConnected) return <div className="ticket"><p className="empty-line">Connect your wallet to see what you deposited.</p><ConnectCta /></div>;
  if (!pos.known) return <div className="ticket"><Unread /></div>;
  if (pos.sharesWei === 0n) return <div className="ticket"><p className="empty-line">You have nothing in this pool yet.</p></div>;

  const onConfirm = async () => {
    setReviewOpen(false);
    await lp.remove(review.order);
    setTimeout(lp.reset, 2500);
  };

  return (
    <div className="ticket">
      <ReviewSheet
        open={reviewOpen} title="Review withdrawal"
        legs={review.legs}
        rows={[{ label: "Withdrawing", value: `${pct}% of your deposit` }]}
        note="Your earned fees are already included. If the amounts change by more than 0.5% first, the withdrawal cancels itself."
        confirmLabel="Confirm withdrawal" confirmDisabled={busy} onConfirm={() => void onConfirm()} onClose={() => setReviewOpen(false)}
      />
      <div className="seg" role="group" aria-label="How much to withdraw">
        {[25, 50, 75, 100].map((p) => <button key={p} type="button" className="seg-item" aria-pressed={pct === p} onClick={() => setPct(p)}>{p === 100 ? "All" : `${p}%`}</button>)}
      </div>
      <Facts>
        <Fact label="You receive">{fmtBig(weth, 4)} WETH + {fmtBig(usdc, 2)} USDC</Fact>
        <Fact label="Worth">{usd(value)}</Fact>
      </Facts>
      <button type="button" disabled={busy} aria-busy={busy} onClick={() => setReviewOpen(true)} className="btn btn-primary btn-lg btn-block">
        {busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
        {busy ? "Confirming…" : lp.status === "success" ? "Done" : pct === 100 ? "Withdraw all" : `Withdraw ${pct}%`}
      </button>
    </div>
  );
}

/** "0.3% of the trend fee", "10% of all fees", or each share on its own. */
function shareText({ fee, spread }: { fee: number; spread: number }) {
  const pct = (f: number) => `${+(f * 100).toFixed(2)}%`;
  if (fee === spread) return fee === 0 ? "Nothing" : `${pct(fee)} of all fees`;
  return [fee && `${pct(fee)} of the base fee`, spread && `${pct(spread)} of the trend fee`].filter(Boolean).join(", ");
}
