import { useState } from "react";
import { Link } from "react-router-dom";
import { DepositTicket, WithdrawTicket } from "@/components/launch/LiquidityTickets";
import { Icon } from "@/components/ui/Icon";
import { NoPool } from "@/components/ui/LaunchSwapTicket";
import { Skel } from "@/components/ui/Skeleton";
import { TxSteps } from "@/components/ui/TxSteps";
import { useLaunchLiquidity } from "@/hooks/useLaunchLiquidity";
import { useLaunchPools } from "@/hooks/useLaunchPools";
import { quoteValue, shareOf, useLaunchStats } from "@/hooks/useLaunchStats";
import type { Pair } from "@/hooks/usePair";
import { fmtPct } from "@/lib/format";
import { pairPath, sameAddress } from "@/lib/launch";

/** Earn for a launched token: the same card as the main pool, on the token's own pool. */
export function LaunchEarn({ pair, onToken }: { pair: NonNullable<Pair>; onToken: () => void }) {
  const { pools, tokens, loading, refetch } = useLaunchPools();
  const statsOf = useLaunchStats(pools);
  const lp = useLaunchLiquidity(refetch);
  const [asked, setMode] = useState<"add" | "remove">("add");
  const pool = pools.find((p) => sameAddress(p.token.address, pair.token) && sameAddress(p.quote.address, pair.quote));
  if (!pool) return <section className="card"><div className="ticket">{loading ? <><Skel /><Skel /><Skel /></> : <NoPool onToken={onToken} />}</div></section>;

  const { token, quote } = pool;
  const s = statsOf(pool);
  const share = shareOf(pool);
  const listed = tokens.some((t) => sameAddress(t.address, token.address));
  const mode = listed ? asked : "remove"; // a delisted token takes no new deposits here

  return (
    <>
      <TxSteps stepper={lp.stepper} title={mode === "add" ? "Depositing" : "Withdrawing"} />
      <header className="screen-head">
        <h2>{share > 0 ? `Your ${token.symbol} deposit` : `Earn from every ${token.symbol} swap`}</h2>
        {share > 0
          ? <p><b className="screen-figure">{quoteValue(s.liquidity * share, s, quote.symbol)}</b>{fmtPct(share, share < 0.01 ? 3 : 2)} of the pool</p>
          : <p>Deposit {token.symbol} and {quote.symbol}. Every swap pays a fee to depositors, and you can withdraw any time.</p>}
      </header>
      <section className="card" aria-label="Deposit or withdraw">
        <div className="tabs" role="group" aria-label="Action">
          {listed && <button type="button" aria-pressed={mode === "add"} onClick={() => setMode("add")}>Deposit</button>}
          <button type="button" aria-pressed={mode === "remove"} onClick={() => setMode("remove")}>Withdraw</button>
        </div>
        {mode === "add" ? <DepositTicket token={token} quote={quote} pool={pool} lp={lp} onPick={onToken} />
          : share > 0 ? <WithdrawTicket pool={pool} lp={lp} />
          : <div className="ticket"><p className="empty-line">You have nothing in this pool yet.</p></div>}
      </section>
      <Link className="quiet-toggle" to={pairPath("launch", pair)}><Icon name="chart" size={15} aria-hidden="true" /> Chart and pool details</Link>
    </>
  );
}
