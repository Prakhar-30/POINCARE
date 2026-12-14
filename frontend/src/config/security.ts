/**
 * Security disclosure copy and facts, defined once. The status bar, the inline notes beside the
 * swap and add-liquidity buttons, and the /docs/security page all read from here.
 *
 * Every fact below comes from SECURITY.md. Anything the repository does not record is marked
 * TODO and rendered as "not published yet" rather than guessed.
 */

/** Canonical page for security details. `/security` redirects here. */
export const SECURITY_PATH = "/docs/security";

/** The app status bar, as its parts. The last part is the link to SECURITY_PATH. */
export const STATUS_BAR_PARTS = ["Testnet", "Pre-audit scan by Olympix", "Scoped review by SFS-Labs"] as const;
export const STATUS_BAR_LINK = "View security details";
/** Phones: the same bar in one line, so it does not push the trade and deposit forms off-screen. */
export const STATUS_BAR_SHORT = "Testnet · Not fully audited";
export const STATUS_BAR_LINK_SHORT = "Details";
export const STATUS_BAR_TEXT = `${STATUS_BAR_PARTS.join(" · ")} · ${STATUS_BAR_LINK}`;

/** One line under the swap and add-liquidity buttons. The link text follows it. */
export const INLINE_NOTICE = "Unaudited testnet contracts. Reviews are scoped, not a full audit.";
export const INLINE_NOTICE_LINK = "Details";

/** A short, stable fingerprint of the bar's text, so a dismissal lapses when the text changes. */
function fingerprint(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
export const STATUS_BAR_KEY = `poincare.securityBar.dismissed.${fingerprint(STATUS_BAR_TEXT)}`;

export type Review = {
  reviewer: string;
  reviewerUrl?: string;
  kind: string;
  /** What "kind" means and does not mean, in one sentence. */
  kindNote: string;
  scope: string;
  commit: string | null; // null = not recorded in the repository (TODO)
  date: string;
  findings: string;
  fixes: string;
  reportUrl: string | null; // null = no public report link yet (TODO)
  sponsor?: string;
  /** What changed in this review's scope after it, and whether the review covers that. */
  since?: string;
};

export const REVIEWS: Review[] = [
  {
    reviewer: "Olympix",
    kind: "Pre-audit scan",
    kindNote: "An automated scan, run with Olympix BugPoCer, in which every finding arrives as a runnable proof of concept. It is not a human audit.",
    scope: "The full contract surface of the July 2026 build",
    commit: null, // TODO: commit hash of the scanned build
    date: "July 2026", // TODO: exact date of the scan
    findings: "Nine findings: two medium, seven low, none high.",
    fixes: "All fixed, each with a regression test that fails on the old code.",
    reportUrl: null, // TODO: public link to the Olympix report
    sponsor: "Uniswap Foundation Security Fund",
    since: "The next version of the pool contract, not deployed yet, changes code this scan covered. The scan does not cover those changes.",
  },
  {
    reviewer: "SFS-Labs",
    reviewerUrl: "https://github.com/SFS-Labs",
    kind: "Independent scoped review",
    kindNote: "A manual, pre-launch review of a fixed set of files at one commit. It is not a full audit, a certification or a guarantee.",
    scope: "The seven core contracts: the hook, the Lens quoter and their five libraries",
    commit: "78d75e24",
    date: "24 October 2026",
    findings: "No critical, high or medium issue confirmed within scope. Two low findings and eight notes.",
    fixes: "Both low findings fixed with regression tests; a follow-up on 26 October 2026 confirmed the fixes.",
    reportUrl: null, // TODO: public link to report POINCARE-MSR-78d75e24
    since: "The next version, not deployed yet, changes two of the seven files reviewed: the hook and one of its libraries. One of the changes is the fix this review suggested for one of its notes. The review does not cover the changed code.",
  },
];

/**
 * Hardening added after both reviews (SECURITY.md, "Changes after the reviews"). Outcome-level on
 * purpose: what each change does for an LP or a trader, not how the engine computes it. In the
 * source with its own tests; not deployed and not reviewed. Update `LATER_CHANGES_STATUS` when
 * the new contracts go live (and again if they are reviewed).
 */
export const LATER_CHANGES_STATUS =
  "In the source code with their own tests. Not deployed yet: the live contracts are the reviewed ones. Neither review covers these changes.";
export const LATER_CHANGES: { title: string; body: string }[] = [
  {
    title: "The trend spread winds down gradually",
    body: "It now eases off over several blocks instead of switching off in one, so a single small counter-trade can no longer clear it for the next trade.",
  },
  {
    title: "A minimum fee in quiet markets",
    body: "A small fee applies even when the market is calm, so squeezing in around other people's swaps is never close to free.",
  },
  {
    title: "A short lock on new deposits",
    body: "New deposits stay in for about ten seconds (ten blocks) before they can be withdrawn or moved, so liquidity can no longer slip in front of a large swap and leave in the same block.",
  },
  {
    title: "DCA fills wait out a moved price",
    body: "A DCA fill waits for a later block if a trade earlier in the same block moved the price against it by more than its slippage, which limits what a sandwich around it can take.",
  },
  {
    title: "DCA minimums",
    body: "DCA plans have a minimum fill size, and an edited plan cannot fill twice in the same minute.",
  },
];
/** Which reviewed code the changes touch, in plain words. */
export const LATER_CHANGES_SCOPE =
  "The first three change two of the seven files in the scoped review (the hook and one of its libraries) and code the pre-audit scan covered. The DCA changes are in a contract neither review read.";

/** Neither review covered the DCA periphery; say so wherever the contracts are listed. */
export const UNREVIEWED_NOTE = "The DCA contract has not been reviewed yet. Neither review covered it.";
