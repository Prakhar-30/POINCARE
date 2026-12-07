/**
 * The facts handed to the narrator for the Analytics standing report.
 *
 * Plain outcomes only: the state the pool is in, what was charged and what LPs kept. The
 * narrator is told never to explain how the trend logic works, and these fields give it nothing
 * internal to explain.
 *
 * There is deliberately no deterministic fallback prose: the report exists to be the model's
 * reading, so the Analytics panel shows a skeleton and keeps retrying until the model answers.
 */
export type ReportFacts = {
  // live
  trend: string;
  riskLevel: string;
  progressToTrendPct: number;
  choppy: boolean;
  spreadNowPct: number;
  spreadCapPct: number;
  // history
  samples: number;
  engagedPct: number;
  calmPct: number;
  upPct: number;
  downPct: number;
  longestTrendRun: number;
  avgSpreadWhenChargedPct: number;
  // flow
  swaps: number;
  volumeUsdc: number;
  withTrendVolumeUsdc: number;
  freeVolumeUsdc: number;
  paidSpreadPct: number;
  keptByLpUsdc: number;
};
