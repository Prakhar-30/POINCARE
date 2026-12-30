import { useMemo, useState } from "react";
import { useAccount } from "wagmi";
import type { PoolState } from "@/hooks/usePoolState";
import { useTape } from "@/hooks/useBackend";
import { CurveDepth, depthOf } from "@/components/ui/CurveDepth";
import { Seg } from "@/components/ui/Panel";
import { PoolChart } from "@/components/ui/PoolChart";
import { Tape } from "@/components/ui/Tape";
import { fromWei } from "@/lib/units";
import type { Side } from "@/lib/poincare-sdk";

export type MarketPanel = "book" | "trades";
const STEP = 0.001;

/** The chart, the price ladder and recent trades, for visitors who ask for them. */
export function MarketView({ s, panel, setPanel, onPick }: { s: PoolState; panel: MarketPanel; setPanel: (p: MarketPanel) => void; onPick: (side: Side, pay: number) => void }) {
  const { address } = useAccount();
  const tape = useTape();
  const [mine, setMine] = useState(false);
  const [selected, setSelected] = useState<{ side: Side; idx: number } | null>(null);
  const book = useMemo(
    () => depthOf(fromWei(s.usdc, "USDC"), fromWei(s.weth, "WETH"), s.fee, s.spreadBuy, s.spreadSell, STEP, 6),
    [s.usdc, s.weth, s.fee, s.spreadBuy, s.spreadSell],
  );
  const rows = mine ? tape.rows.filter((t) => t.trader?.toLowerCase() === address?.toLowerCase()) : tape.rows;

  return (
    <div className="flex flex-col gap-3 min-w-0">
      <section className="card" aria-label="Price chart" style={{ padding: "14px 16px" }}><PoolChart height={260} /></section>
      <section className="card overflow-hidden" aria-label="Prices and trades">
        <div className="flex items-center justify-between gap-2 px-4 py-3" style={{ borderBottom: "1px solid var(--divider)" }}>
          <Seg label="Panel" value={panel} onChange={setPanel} options={[{ id: "book", label: "Prices by size" }, { id: "trades", label: "Recent trades" }]} />
          {panel === "trades" && address && (
            <Seg label="Whose trades" value={mine ? "mine" : "all"} onChange={(v) => setMine(v === "mine")} options={[{ id: "all", label: "All" }, { id: "mine", label: "Yours" }]} />
          )}
        </div>
        {panel === "book"
          ? <CurveDepth book={book} spreadBuy={s.spreadBuy} spreadSell={s.spreadSell} selected={selected} onPick={(side, pay, idx) => { setSelected({ side, idx }); onPick(side, pay); }} />
          : <Tape bare title="Recent trades" rows={rows} onLoadMore={tape.loadMore} hasMore={tape.hasMore} loadingMore={tape.loadingMore} maxHeight={360} empty="No trades yet." />}
      </section>
    </div>
  );
}
