import { Link } from "react-router-dom";
import { Change } from "@/components/launch/Change";
import { CopyAddress } from "@/components/launch/CopyAddress";
import { Fact, Facts } from "@/components/ui/Facts";
import { Icon } from "@/components/ui/Icon";
import { PriceChart } from "@/components/ui/PoolChart";
import { TokenIcon } from "@/components/ui/TokenIcon";
import type { LaunchPool } from "@/hooks/useLaunchPools";
import { quoteValue, shareOf, tokenPrice, useLaunchChart, useLaunchStats } from "@/hooks/useLaunchStats";
import { fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import { human, launchPath, pairPath } from "@/lib/launch";

/** How one launched token is doing. Trading it happens on Swap and deposits on Earn: this page leads there. */
export function TokenPage({ pool, listed }: { pool: LaunchPool; listed: boolean }) {
  const { token, quote } = pool;
  const pair = { token: token.address, quote: quote.address };
  const s = useLaunchStats([pool])(pool);
  const chart = useLaunchChart(pool);
  const share = shareOf(pool);

  return (
    <div className="token-page">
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

      <nav className="token-actions" aria-label={`${token.symbol} actions`}>
        {pool.rToken === 0n
          ? listed && <Link to={`${launchPath(token.address)}&quote=${quote.address}`} className="btn btn-primary btn-lg">Open the pool</Link>
          : <Link to={pairPath("trade", pair) + (listed ? "" : "&side=sell")} className="btn btn-primary btn-lg"><Icon name="swap" size={17} aria-hidden="true" /> {listed ? "Trade" : "Sell"} {token.symbol}</Link>}
        {pool.rToken > 0n && (listed || share > 0) && (
          <Link to={pairPath("pool", pair)} className="btn btn-secondary btn-lg"><Icon name="pool" size={17} aria-hidden="true" /> {share > 0 ? "Manage deposit" : "Add liquidity"}</Link>
        )}
      </nav>

      <section className="card token-facts" aria-label="Pool figures">
        <Facts>
          <Fact label="Liquidity">{quoteValue(s.liquidity, s, quote.symbol)}</Fact>
          <Fact label="Pool holds">{human(pool.rToken, token.decimals)} {token.symbol} + {human(pool.rQuote, quote.decimals)} {quote.symbol}</Fact>
          <Fact label="24h volume">{s.day ? quoteValue(s.day.volume, s, quote.symbol) : "—"}</Fact>
          <Fact label="24h trades">{s.day ? fmtNum(s.day.trades, 0) : "—"}</Fact>
          {share > 0 && <Fact label="Your deposit">{quoteValue(s.liquidity * share, s, quote.symbol)}, {fmtPct(share, share < 0.01 ? 3 : 2)} of the pool</Fact>}
          <Fact label="Pool contract"><CopyAddress value={pool.hook} name="pool address" /></Fact>
        </Facts>
      </section>
    </div>
  );
}
