import type { ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";
import { CONTRACTS, EXPLORER, CHAIN_NAME } from "@/config/contracts";
import { LATER_CHANGES, LATER_CHANGES_STATUS, REVIEWS, type Review } from "@/config/security";
import { A, B, Callout, H2, P, Table, Ul } from "./ui";
import { REPO, repoFile } from "./links";

/**
 * /docs/security (also reachable as /security): who reviewed what, and what was added since, stated once,
 * from src/config/security.ts. Nothing here is inferred: a value the repository does not record
 * renders as "not published yet".
 */

const NOT_YET = <span style={{ color: "var(--text-3)", fontStyle: "italic" }}>Not published yet</span>;

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-0.5 sm:grid-cols-[132px_minmax(0,1fr)]" style={{ padding: "10px 0", borderTop: "1px solid var(--lx-line)" }}>
      <dt style={{ fontSize: 13, fontWeight: 600, color: "var(--text-3)" }}>{k}</dt>
      <dd style={{ margin: 0, fontSize: 15, lineHeight: 1.55, color: "var(--lx-ink)" }}>{children}</dd>
    </div>
  );
}

function ReviewCard({ r }: { r: Review }) {
  return (
    <article style={{ marginTop: 16, padding: "18px 20px 8px", borderRadius: 14, background: "var(--lx-card)", border: "1px solid var(--lx-card-line)" }}
      aria-labelledby={`review-${r.reviewer}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1" style={{ paddingBottom: 10 }}>
        <h3 id={`review-${r.reviewer}`} style={{ margin: 0, fontSize: 18, fontWeight: 650, color: "var(--lx-ink)", letterSpacing: "-0.01em" }}>
          {r.reviewerUrl ? <A href={r.reviewerUrl}>{r.reviewer}</A> : r.reviewer}
        </h3>
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--lx-accent-ink)", background: "var(--lav-soft)", borderRadius: 999, padding: "2px 10px" }}>{r.kind}</span>
      </div>
      <dl style={{ margin: 0 }}>
        <Row k="What it is">{r.kindNote}</Row>
        <Row k="Scope">{r.scope}</Row>
        <Row k="Commit">{r.commit ? <code translate="no" style={{ fontFamily: "var(--font-mono)", fontSize: 14 }}>{r.commit}</code> : NOT_YET}</Row>
        <Row k="Date">{r.date}</Row>
        <Row k="Findings">{r.findings}</Row>
        <Row k="Fixes">{r.fixes}</Row>
        {r.sponsor && <Row k="Sponsored by">{r.sponsor}</Row>}
        <Row k="Full report">{r.reportUrl ? <A href={r.reportUrl}>Read the report</A> : NOT_YET}</Row>
      </dl>
    </article>
  );
}

const DEPLOYED: [string, string, string?][] = [
  ["Poincaré hook", CONTRACTS.hook],
  ["Lens (view quoter)", CONTRACTS.lens],
  ["PoincareDCA", CONTRACTS.dca],
  ["Uniswap v4 PoolManager", CONTRACTS.poolManager, "Uniswap's canonical deployment"],
];

export const SECURITY_PAGE = {
  slug: "security",
  title: "Security",
  lede: "Poincaré's core contracts have had a pre-audit scan by Olympix and an independent scoped review by SFS-Labs, and every finding from both was fixed. Everything added since is extensively tested. Here is what was checked, and how.",
  keywords: "security audit review olympix sfs labs scan scoped findings disclosure vulnerability report contracts addresses",
  body: () => (
    <>
      <H2>Overview</H2>
      <Ul>
        <li><B>Pre-audit scan by Olympix.</B> An automated scan in which every finding arrives as a runnable proof of concept.</li>
        <li><B>Independent scoped review by SFS-Labs.</B> A manual review of the seven core contracts at a fixed commit.</li>
        <li><B>Additions since,</B> including DCA and launch pools, are covered by unit, fuzz, invariant and attack-simulation tests.</li>
      </Ul>

      <H2>Reviews</H2>
      {REVIEWS.map((r) => <ReviewCard key={r.reviewer} r={r} />)}
      <P>Each finding, its fix and the test that guards it are listed in <A href={repoFile("SECURITY.md")}>SECURITY.md</A>.</P>

      <H2>Changes after the reviews</H2>
      <Callout kind="note" title="Tested">{LATER_CHANGES_STATUS}</Callout>
      <P>Attack testing after both reviews added these protections:</P>
      <Ul>
        {LATER_CHANGES.map((c) => <li key={c.title}><B>{c.title}.</B> {c.body}</li>)}
      </Ul>
      <P>What each change means for every finding of both reviews is set out in <A href={repoFile("SECURITY.md")}>SECURITY.md</A>, under “Changes after the reviews”.</P>

      <H2>Deployed contracts</H2>
      <Table head={["Contract", "Address", "Note"]} rows={DEPLOYED.map(([name, addr, note]) => [
        name,
        <a key={name} href={`${EXPLORER}/address/${addr}`} target="_blank" rel="noreferrer" className="link-quiet inline-flex items-center gap-1"
          style={{ fontFamily: "var(--font-mono)", fontSize: 13, overflowWrap: "anywhere" }} translate="no">
          {addr} <Icon name="external" size={11} aria-hidden="true" /><span className="sr-only"> (opens the block explorer in a new tab)</span>
        </a>,
        note ?? CHAIN_NAME,
      ])} />

      <H2>Report a vulnerability</H2>
      <P>Please report privately, not in a public issue. Message <A href="https://t.me/prakhar_3010">@prakhar_3010 on Telegram</A>, or use the contact in <A href={repoFile("SECURITY.md")}>SECURITY.md</A>. Include the contract, the steps to reproduce, and the impact you expect.</P>

      <H2>Source</H2>
      <P>Every contract and test is open source on <A href={REPO}>GitHub</A>.</P>
    </>
  ),
};
