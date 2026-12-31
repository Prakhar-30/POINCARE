import type { ReactNode } from "react";
import { Chain, Figure } from "./illustrations";

/**
 * Figures for the "Understand Poincaré" pages. Same rules as ./illustrations: the docs' own
 * tokens (lx-*), so they follow light and dark; flows are HTML and reflow to a column on phones.
 *
 * These explain what Poincaré does at the level of the idea. They deliberately do not describe
 * how the trend logic or the pricing is computed.
 */

// ------------------------------------------------------------------------------------------
// How it works

/** The idea in three steps. */
export function IdeaIllustration() {
  return (
    <Figure caption="The idea in three steps. The pool keeps an eye on its own market, confirms when a real trend is under way, and only then charges the trades that push with it. When the trend is over, everyone trades at the plain price again.">
      <Chain label="How Poincaré works" nodes={[
        { icon: "eye", title: "Watch", body: "The pool follows its own price. No outside feed." },
        { icon: "gauge", title: "Confirm", body: "Our logic decides when a move is a real trend, not noise.", tone: "honey" },
        { icon: "target", title: "Charge one side", body: "Trades pushing with the trend pay a spread, capped at 5%.", tone: "honey" },
        { icon: "pool", title: "LPs keep it", body: "The spread stays in the pool. Everyone else pays the plain price.", tone: "green" },
      ]} />
    </Figure>
  );
}

/** A normal pool and Poincaré on the same trend. */
export function CompareIllustration() {
  const col = (title: string, tone: "plain" | "green", rows: string[]) => (
    <div className="flex-1 min-w-0" style={{ padding: "14px 16px", borderRadius: 14, background: "var(--lx-card)", boxShadow: "inset 0 0 0 1px var(--lx-card-line)" }}>
      <p style={{ fontSize: 14, fontWeight: 600, letterSpacing: "-0.01em", color: tone === "green" ? "var(--green-label)" : "var(--lx-ink)" }}>{title}</p>
      <ol className="flex flex-col" style={{ marginTop: 6 }}>
        {rows.map((r, i) => (
          <li key={r} className="lx-sub flex gap-2.5" style={{ fontSize: 13.5, lineHeight: 1.45, padding: "8px 0", borderTop: i ? "1px solid var(--lx-line)" : undefined }}>
            <span aria-hidden="true" style={{ fontWeight: 600, color: "var(--lx-ink)" }}>{i + 1}</span>{r}
          </li>
        ))}
      </ol>
    </div>
  );
  return (
    <Figure caption="The same price trend, in two pools. The difference is the third step: Poincaré notices the trend and makes the trades that follow it pay for the damage they do.">
      <div className="flex flex-col md:flex-row" style={{ gap: 8 }}>
        {col("A normal pool", "plain", [
          "The price starts moving one way.",
          "The pool keeps quoting the same price to everyone.",
          "Arbitrageurs trade with the move, again and again.",
          "LPs absorb the whole loss.",
        ])}
        {col("A Poincaré pool", "green", [
          "The price starts moving one way.",
          "Poincaré confirms that a real trend is under way.",
          "Trades that push with the trend pay a spread of up to 5%.",
          "LPs keep the spread. Everyone else pays the plain price.",
        ])}
      </div>
    </Figure>
  );
}

/** Who pays what, calm and in a trend. */
export function SidesIllustration() {
  const side = (label: string, charge: string | null) => (
    <div className="flex items-center justify-between gap-3" style={{ padding: "10px 0", borderTop: "1px solid var(--lx-line)" }}>
      <span className="lx-sub" style={{ fontSize: 14 }}>{label}</span>
      <span className="rounded-full shrink-0" style={{ padding: "2px 10px", fontSize: 12, fontWeight: 600, background: charge ? "var(--warn-bg)" : "var(--green-bg)", color: charge ? "var(--honey-ink)" : "var(--green-label)" }}>{charge ?? "Plain price"}</span>
    </div>
  );
  const card = (title: string, sub: string, rows: ReactNode) => (
    <div className="flex-1 min-w-0" style={{ padding: "14px 16px 6px", borderRadius: 14, background: "var(--lx-card)", boxShadow: "inset 0 0 0 1px var(--lx-card-line)" }}>
      <p style={{ fontSize: 14, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--lx-ink)" }}>{title}</p>
      <p className="lx-sub" style={{ fontSize: 12.5, lineHeight: 1.4, marginBottom: 8 }}>{sub}</p>
      {rows}
    </div>
  );
  return (
    <Figure caption="The spread is one-sided. It is charged to the side pushing the price further along the trend, and only while the trend is confirmed. A small base fee applies to every swap, as in any pool.">
      <div className="flex flex-col md:flex-row" style={{ gap: 8 }}>
        {card("Calm", "No trend confirmed", <>{side("Buy WETH", null)}{side("Sell WETH", null)}</>)}
        {card("Price rising", "Up-trend confirmed", <>{side("Buy WETH (with the trend)", "+ up to 5%")}{side("Sell WETH (against it)", null)}</>)}
        {card("Price falling", "Down-trend confirmed", <>{side("Buy WETH (against it)", null)}{side("Sell WETH (with the trend)", "+ up to 5%")}</>)}
      </div>
    </Figure>
  );
}

// ------------------------------------------------------------------------------------------
// Why you can trust it

/** The guarantees, as four cards. */
export function GuaranteesIllustration() {
  const items: { title: string; body: string; tone: "accent" | "green" }[] = [
    { title: "No oracle", body: "Nothing outside the pool decides its prices.", tone: "accent" },
    { title: "Fixed pricing rules", body: "The code and fee settings cannot be changed after launch, even by us.", tone: "accent" },
    { title: "Capped at 5%", body: "The spread can never go higher, and it only ever applies to one side.", tone: "green" },
    { title: "Never a worse deal against the trend", body: "Trading against a trend always gets the plain price.", tone: "green" },
  ];
  return (
    <Figure caption="What holds no matter what the market does. These are properties of the deployed contracts, not promises.">
      <ul className="grid gap-2 sm:grid-cols-2">
        {items.map((it) => (
          <li key={it.title} style={{ padding: "14px 16px", borderRadius: 14, background: it.tone === "green" ? "var(--green-bg)" : "var(--lav-soft)" }}>
            <p style={{ fontSize: 14, fontWeight: 600, letterSpacing: "-0.01em", color: it.tone === "green" ? "var(--green-label)" : "var(--lx-accent-ink)" }}>{it.title}</p>
            <p style={{ fontSize: 13.5, lineHeight: 1.5, marginTop: 4, color: "var(--lx-ink)" }}>{it.body}</p>
          </li>
        ))}
      </ul>
    </Figure>
  );
}

/** Four years of real ETH/USDC: what arbitrageurs took from a $2M position. */
export function ArbBarsIllustration() {
  const rows = [
    { l: "Normal pool, 5 bps fee", v: 473_696, on: false },
    { l: "Normal pool, 30 bps fee", v: 387_110, on: false },
    { l: "Poincaré", v: 264_835, on: true },
  ];
  const max = rows[0].v;
  return (
    <Figure caption="Value taken by arbitrageurs from a $2,000,000 position over four years of real ETH/USDC prices (2022 to 2026). Lower is better. This is a back-test, not live trading.">
      <ul className="flex flex-col" style={{ gap: 12 }}>
        {rows.map((r) => (
          <li key={r.l}>
            <div className="flex items-baseline justify-between gap-3">
              <span style={{ fontSize: 14, fontWeight: r.on ? 600 : 500, color: r.on ? "var(--lx-ink)" : "var(--lx-sub)" }}>{r.l}</span>
              <span style={{ fontSize: 14, fontWeight: 600, fontVariantNumeric: "tabular-nums", color: r.on ? "var(--green-label)" : "var(--lx-ink)" }}>${r.v.toLocaleString("en-US")}</span>
            </div>
            <div aria-hidden="true" style={{ height: 10, borderRadius: 99, marginTop: 6, background: "var(--lx-line)" }}>
              <div style={{ width: `${(r.v / max) * 100}%`, height: "100%", borderRadius: 99, background: r.on ? "var(--green-label)" : "var(--lx-sub)", opacity: r.on ? 0.9 : 0.45 }} />
            </div>
          </li>
        ))}
      </ul>
    </Figure>
  );
}
