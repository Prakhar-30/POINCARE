import { Link } from "react-router-dom";
import { isAddress } from "viem";
import { LaunchFlow } from "@/components/launch/LaunchFlow";
import { TokenList } from "@/components/launch/TokenList";
import { TokenPage } from "@/components/launch/TokenPage";
import { Skel } from "@/components/ui/Skeleton";
import { hasLaunchFactory } from "@/config/contracts";
import { useLaunchPools } from "@/hooks/useLaunchPools";
import { useUrlParams } from "@/hooks/useParam";
import { launchPath, sameAddress } from "@/lib/launch";

/**
 * Launch: every token launched here (`?tab=launch`), how one is doing (`&token=…&quote=…`), and the
 * page where a team launches its own (`&view=new`). Before the factory is deployed only the last exists.
 */
export function Launch() {
  const data = useLaunchPools();
  const [params] = useUrlParams();
  const token = params.get("token");
  const quote = params.get("quote");

  if (!hasLaunchFactory || params.get("view") === "new") return <LaunchFlow data={data} />;
  if (!token) return <TokenList data={data} />;

  const pools = data.pools.filter((p) => sameAddress(p.token.address, token));
  const pool = quote ? pools.find((p) => sameAddress(p.quote.address, quote)) : pools.find((p) => p.rToken > 0n) ?? pools[0];
  if (pool) return <TokenPage key={pool.hook} pool={pool} listed={data.tokens.some((t) => sameAddress(t.address, token))} />;
  return (
    <div className="screen"><div className="screen-main">
      {data.loading ? <div className="card ticket"><Skel /><Skel /><Skel /></div> : (
        <>
          <header className="screen-head">
            <h2>This token does not trade here</h2>
            <p>Check the link with whoever sent it. If it is your token, you can launch it.</p>
          </header>
          <div className="flex flex-wrap gap-2 px-1">
            <Link to="/app?tab=launch" className="btn btn-primary btn-sm">See launched tokens</Link>
            <Link to={launchPath(isAddress(token, { strict: false }) ? token : undefined)} className="btn btn-secondary btn-sm">Launch a token</Link>
          </div>
        </>
      )}
    </div></div>
  );
}
