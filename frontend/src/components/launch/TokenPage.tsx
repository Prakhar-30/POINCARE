import { useState } from "react";
import { Link } from "react-router-dom";
import { Change } from "@/components/launch/Change";
import { CopyAddress } from "@/components/launch/CopyAddress";
import { DepositTicket, WithdrawTicket } from "@/components/launch/LiquidityTickets";
import { Fact, Facts } from "@/components/ui/Facts";
import { Icon } from "@/components/ui/Icon";
import { LaunchTicket } from "@/components/ui/LaunchSwapTicket";
import { PriceChart } from "@/components/ui/PoolChart";
import { TokenIcon } from "@/components/ui/TokenIcon";
import { TxSteps } from "@/components/ui/TxSteps";
import { useLaunchLiquidity } from "@/hooks/useLaunchLiquidity";
import type { LaunchPool, useLaunchPools } from "@/hooks/useLaunchPools";
import { quoteValue, tokenPrice, useLaunchChart, useLaunchStats } from "@/hooks/useLaunchStats";
import { useParam } from "@/hooks/useParam";
import { fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import { human, sameAddress } from "@/lib/launch";

/** One launched token: how it is doing, and everything a visitor can do with it. */
export function TokenPage({ pool, data }: { pool: LaunchPool; data: ReturnType<typeof useLaunchPools> }) {
  const { token, quote } = pool;
  const s = useLaunchStats([pool])(pool);
  const chart = useLaunchChart(pool);
  const lp = useLaunchLiquidity(data.refetch);
  const [side, setSide] = useParam("side", ["buy", "sell"] as const, "buy");
  const [amt, setAmt] = useState("");
  const [asked, setAction] = useParam("do", ["trade", "add", "withdraw"] as const, pool.rToken > 0n ? "trade" : "add");
  const deposited = pool.shares > 0n;
  const listed = data.tokens.some((t) => sameAddress(t.address, token.address));
  const action = (asked === "withdraw" && !deposited) || (asked === "add" && !listed) ? "trade" : asked;
  const share = pool.supply > 0n ? Number((pool.shares * 1_000_000n) / pool.supply) / 1e6 : 0;

  return (
    <div className="token-page">
      <TxSteps stepper={lp.stepper} title={action === "withdraw" ? "Withdrawing" : "Adding liquidity"} />
      <header className="token-head">
        <Link to="/app?tab=launch" className="back-link"><Icon name="arrowRight" size={14} aria-hidden="true" /> All tokens</Link>
        <div className="token-title">
          <TokenIcon sym={token.symbol} address={token.address} size={44} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate">{token.symbol} <small>/ {quote.symbol}</small></h2>
            <CopyAddress value={token.address} name={`${token.symbol} address`} />
          </div>
          <div className="token-price">
            <b>{tokenPrice(s, quote.symbol)}</b>
            <span>{s.usd !== null && s.usd !== 1 && s.price > 0 && <>{fmtPrice(s.price)} {quote.symbol} · </>}<Change value={s.day?.change} /> 24h</span>
          </div>
        </div>
      </header>

      <section className="card token-chart" aria-label={`${token.symbol} price chart`}><PriceChart of={chart} height={230} initial="7D" headless /></section>

      <section className="card token-actions" aria-label={`Trade ${token.symbol} or add liquidity`}>
        <div className="tabs" role="group" aria-label="What to do">
          <button type="button" aria-pressed={action === "trade"} onClick={() => setAction("trade")}>Trade</button>
          {listed && <button type="button" aria-pressed={action === "add"} onClick={() => setAction("add")}>Add liquidity</button>}
          {deposited && <button type="button" aria-pressed={action === "withdraw"} onClick={() => setAction("withdraw")}>Withdraw</button>}
        </div>
        {action === "trade" ? (
          <LaunchTicket pool={pool} listed={listed} onDone={data.refetch} side={side} setSide={setSide} amt={amt} setAmt={setAmt} />
        ) : action === "add" ? <DepositTicket token={token} quote={quote} pool={pool} lp={lp} /> : <WithdrawTicket pool={pool} lp={lp} />}
      </section>

      <section className="card token-facts" aria-label="Pool figures">
        <Facts>
          <Fact label="Liquidity">{quoteValue(s.liquidity, s, quote.symbol)}</Fact>
          <Fact label="Pool holds">{human(pool.rToken, token.decimals)} {token.symbol} + {human(pool.rQuote, quote.decimals)} {quote.symbol}</Fact>
          <Fact label="24h volume">{s.day ? quoteValue(s.day.volume, s, quote.symbol) : "—"}</Fact>
          <Fact label="24h trades">{s.day ? fmtNum(s.day.trades, 0) : "—"}</Fact>
          {deposited && <Fact label="Your deposit">{quoteValue(s.liquidity * share, s, quote.symbol)}, {fmtPct(share, share < 0.01 ? 3 : 2)} of the pool</Fact>}
          <Fact label="Pool contract"><CopyAddress value={pool.hook} name="pool address" /></Fact>
        </Facts>
      </section>
    </div>
  );
}
