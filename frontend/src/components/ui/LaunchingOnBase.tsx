import { Link } from "react-router-dom";
import { CHAIN_NAME } from "@/config/contracts";
import { GetTokens } from "./GetTokens";

/** Stands in for the live screens until the hook is deployed: no chain reads, no actions. */
export function LaunchingOnBase() {
  return (
    <section className="card mx-auto text-center" aria-labelledby="launching-title" style={{ maxWidth: 520, margin: "64px auto", padding: "40px 28px" }}>
      <span className="inline-flex items-center gap-2 rounded-full px-3 py-1" style={{ fontSize: 12, fontWeight: 600, color: "var(--text-2)", background: "var(--surface-2)", border: "1px solid var(--border)" }}>
        <span aria-hidden="true" className="anim-pulse-dot" style={{ width: 7, height: 7, borderRadius: 99, background: "var(--lav)" }} />
        Not live yet
      </span>
      <h2 id="launching-title" className="font-display mt-4" style={{ fontSize: 24, fontWeight: 650, color: "var(--text)" }}>Launching on {CHAIN_NAME}</h2>
      <p className="mt-2" style={{ fontSize: 14, color: "var(--text-3)" }}>
        Trading and liquidity open as soon as the pool is live. Until then you can read how it works.
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <Link to="/docs" className="btn btn-primary btn-sm">Read the docs</Link>
        <GetTokens className="btn btn-secondary btn-sm" />
      </div>
    </section>
  );
}
