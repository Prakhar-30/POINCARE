import { Icon } from "@/components/ui/Icon";
import { fmtPct } from "@/lib/format";
import type { Side } from "@/lib/poincare-sdk";

/** The one fact that makes this pool different, for the trade in hand: is there an extra fee now? */
export function TrendFeeNote({ side, spread, known, loading, onOverTime }: { side: Side; spread: number; known: boolean; loading: boolean; onOverTime: () => void }) {
  if (!known) return <p className="fee-note" role="status">{loading ? "Loading the live price…" : "Can't reach the network. Trying again every few seconds."}</p>;
  if (!(spread > 0)) {
    return (
      <p className="fee-note" data-tone="good" role="status">
        <Icon name="check" size={16} aria-hidden="true" /> <span>No trend fee right now.</span>
      </p>
    );
  }
  const [doing, moving] = side === "buy" ? ["buying", "rising"] : ["selling", "falling"];
  return (
    <div className="fee-note" data-tone="warn" role="status">
      <Icon name="wave" size={16} aria-hidden="true" />
      <span>
        <b>{fmtPct(spread)} trend fee.</b> The price is {moving}, so {doing} costs a little more right now.{" "}
        <button type="button" onClick={onOverTime}>Swap over time to avoid it</button>
      </span>
    </div>
  );
}
