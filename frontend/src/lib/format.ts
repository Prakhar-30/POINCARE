export const fmtUsd = (n: number, opts: { compact?: boolean; dp?: number } = {}) => {
  const { compact = false, dp } = opts;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: compact ? "compact" : "standard",
    maximumFractionDigits: dp ?? (compact ? 2 : 0),
  }).format(n);
};

export const fmtNum = (n: number, dp = 2) =>
  new Intl.NumberFormat("en-US", { maximumFractionDigits: dp, minimumFractionDigits: 0 }).format(n);

const SUBSCRIPT = "₀₁₂₃₄₅₆₇₈₉";
/** A price of any size in few characters: 1,812.4 · 0.0512 · 0.0₄2033 (four zeros after the point). */
export const fmtPrice = (p: number) => {
  if (!(p > 0)) return "—";
  if (p >= 1) return fmtNum(p, p >= 1000 ? 2 : 4);
  const [digit, power] = p.toExponential(3).split("e");
  const zeros = -Number(power) - 1;
  if (zeros < 4) return fmtNum(p, zeros + 4);
  const digits = digit.replace(".", "").replace(/0+$/, "");
  return `0.0${[...String(zeros)].map((d) => SUBSCRIPT[Number(d)]).join("")}${digits}`;
};

const pctFmts = new Map<number, Intl.NumberFormat>();
export const fmtPct = (frac: number, dp = 2) => {
  let f = pctFmts.get(dp);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: dp, maximumFractionDigits: dp });
    pctFmts.set(dp, f);
  }
  return f.format(frac);
};

export const shorten = (addr?: string) => (addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "");

const compactNum = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
/** Plain digits normally; compact (1.2M, 3.5B) once a figure would overflow its column. */
export const fmtBig = (n: number, dp: number) => (Math.abs(n) >= 1e6 ? compactNum.format(n) : fmtNum(n, dp));

const stamp = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const fmtWhen = (ts?: string | number) => {
  if (!ts) return "Just now";
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? "—" : stamp.format(d); // formatting an invalid date throws
};
