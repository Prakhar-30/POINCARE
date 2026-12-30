import { PROTECTIONS as SDK_PROTECTIONS, type Protection } from "@/lib/poincare-sdk";

/**
 * The app's DCA protection defaults (battle test F-3). A slice's `maxSlippageBps` only bounds a
 * move made earlier in its own block and the fill against the pool's current mid; a pool pushed
 * in the block before a slot (slot times are public) passes both. Across blocks only the limit
 * price and the spread cap bound a fill, so every plan from this app carries both.
 *
 * These mirror the SDK's DEFAULT_MAX_SPREAD_BPS / DEFAULT_LIMIT_TOLERANCE_BPS and its "always"
 * preset; they are set here as well so the app is safe even before the bundled SDK
 * (`pnpm --dir packages/sdk sync:frontend`) is regenerated.
 */
export const SPREAD_CAP_BPS = 100;
/** Auto limit when the user sets none: a buy pays at most 10% above today's price, a sell accepts at least 10% below. */
export const AUTO_LIMIT_TOLERANCE = 0.1;

type Preset = { readonly maxSpreadBps: number; readonly pauseOnTrend: boolean; readonly catchUp: boolean };

/** "Always fill" pays an ordinary trend's spread but holds above 1%, which a pushed pool trips. */
export const PROTECTIONS: Record<Protection, Preset> = {
  ...SDK_PROTECTIONS,
  always: { ...SDK_PROTECTIONS.always, maxSpreadBps: SPREAD_CAP_BPS },
};

export const PROTECTION_TEXT: Record<Protection, { title: string; detail: string }> = {
  "spread-guard": { title: "Wait until it ends", detail: "Swaps only when there is no trend fee on your side. Later swaps catch up." },
  "trend-pause": { title: "Wait out the whole trend", detail: "Also waits while the price is still moving your way, even without a fee." },
  always: { title: "Pay it", detail: "Swaps on time, and waits only if the fee goes above 1%." },
};
