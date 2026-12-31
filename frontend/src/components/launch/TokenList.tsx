import { Link } from "react-router-dom";
import { Change } from "@/components/launch/Change";
import { Skel } from "@/components/ui/Skeleton";
import { TokenIcon } from "@/components/ui/TokenIcon";
import type { LaunchPool, useLaunchPools } from "@/hooks/useLaunchPools";
import { quoteValue, tokenPrice, useLaunchStats } from "@/hooks/useLaunchStats";
import { shorten } from "@/lib/format";
import { launchPath, pairPath, sameAddress } from "@/lib/launch";

/** Every launched token that can be traded, the largest pool first. A row opens the token's page. */
export function TokenList({ data }: { data: ReturnType<typeof useLaunchPools> }) {
  // a delisted token leaves the list, except for whoever still has a deposit to take out
  const pools = data.pools.filter((p) => p.rToken > 0n && (p.shares > 0n || data.tokens.some((t) => sameAddress(t.address, p.token.address))));
  const statsOf = useLaunchStats(pools);
  const rows = pools.map((p) => ({ p, s: statsOf(p) })).sort((a, b) => b.s.liquidity * (b.s.usd ?? 1) - a.s.liquidity * (a.s.usd ?? 1));

  return (
    <div className="screen" data-size="wide-single"><div className="screen-main">
      <header className="screen-head launch-head">
        <div>
          <h2>Launched tokens</h2>
          <p>See how tokens launched here are doing. Open one to trade it or add liquidity.</p>
        </div>
        <Link to={launchPath()} className="btn btn-primary">Launch a token</Link>
      </header>
      <section className="card overflow-hidden" aria-label="Launched tokens">
        {data.loading ? <div className="flex flex-col gap-3 px-5 py-4"><Skel /><Skel /><Skel /></div>
          : data.error ? <p className="empty-line px-5 py-4">Could not read the tokens. They reload on their own.</p>
          : rows.length === 0 ? <p className="empty-line px-5 py-4">No token trades here yet. Yours can be the first.</p>
          : (
            <table className="launch-table">
              <thead><tr><th scope="col">Token</th><th scope="col">Price</th><th scope="col">24h</th><th scope="col">24h volume</th><th scope="col">Liquidity</th></tr></thead>
              <tbody>{rows.map(({ p, s }) => <Row key={p.hook} p={p} s={s} />)}</tbody>
            </table>
          )}
      </section>
    </div></div>
  );
}

function Row({ p, s }: { p: LaunchPool; s: ReturnType<ReturnType<typeof useLaunchStats>> }) {
  return (
    <tr>
      <th scope="row">
        <Link to={pairPath("launch", { token: p.token.address, quote: p.quote.address })} className="launch-token">
          <TokenIcon sym={p.token.symbol} address={p.token.address} size={36} />
          <span className="min-w-0">
            <span className="block truncate">{p.token.symbol}<small> / {p.quote.symbol}</small></span>
            <small className="block truncate" translate="no">{p.paused ? "Paused" : shorten(p.token.address)}</small>
          </span>
        </Link>
      </th>
      <td>{tokenPrice(s, p.quote.symbol)}</td>
      <td><Change value={s.day?.change} /></td>
      <td>{s.day ? quoteValue(s.day.volume, s, p.quote.symbol) : "—"}</td>
      <td>{quoteValue(s.liquidity, s, p.quote.symbol)}</td>
    </tr>
  );
}
