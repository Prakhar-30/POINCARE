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
