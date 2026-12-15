import type { ReactNode } from "react";
import { CONTRACTS, EXPLORER } from "@/config/contracts";
import { Icon } from "@/components/ui/Icon";
import { A, B, Callout, CardGrid, Code, CodeBlock, CodeTabs, DocLink, H2, H3, P, Steps, Table, Ul } from "./ui";
import { DcaFlowIllustration, DcaTimelineIllustration, LpStrategyIllustration } from "./illustrations";
import { UNDERSTAND_PAGES } from "./understand";
import { AlertsBuilder, ALERTS_NPX } from "./alertsBuilder";

/** One command that installs the Poincaré skill for Claude (and other agents the skills CLI supports). */
export const SKILL_INSTALL = "npx skills add https://github.com/Prakhar-30/POINCARE --skill poincare";
const MCP_INSTALL = "claude mcp add poincare -- npx -y @poincaretrade/mcp";

/** Paste-ready prompts for Claude Code: set up (install the MCP server and the skill), then try it. */
export const DEMO_SETUP_PROMPT = `Set up Poincaré for me (a Uniswap v4 hook on Unichain Sepolia, testnet).

1. Add its MCP server:
   ${MCP_INSTALL}
2. Install its Claude skill:
   ${SKILL_INSTALL}
3. Confirm both are installed (claude mcp list, and the poincare skill folder),
   then tell me to restart Claude Code so the new MCP tools load.

Do not create any order or send any transaction.`;

export const DEMO_TRY_PROMPT = `Using the Poincaré MCP tools and the poincare skill:

1. Is the Poincaré WETH/USDC pool trending right now? Which side pays the
   trend spread, and how much?
2. Quote a buy of 500 USDC of WETH.
3. Plan, but do not create, a DCA that buys 500 USDC of WETH hourly for
   24 hours and never pays the trend spread. Show what its first fill would
   do right now.

Everything stays unsigned: do not send anything.`;

/**
 * The developer docs, one entry per page. Every name, default and route here mirrors packages/
 * (sdk, mcp, api), PoincareDCA.sol and the edge functions: keep them in step when those change.
 */

import { REPO } from "./links";
export { REPO };
export { API_BASE } from "@/config/api";
import { API_BASE } from "@/config/api";

export type DocPage = { slug: string; group: string; title: string; lede: string; keywords?: string; body: () => ReactNode };

const mono = (s: string) => <Code>{s}</Code>;

export const PAGES: DocPage[] = [
  // ------------------------------------------------------------------ Get started
  {
    slug: "overview",
    group: "Get started",
    title: "Introduction",
    lede: "Read the pool's trend regime, quote exactly what the router will execute, and run spread-aware DCA orders: from TypeScript, from an AI agent, or over plain HTTP. No API keys and no oracle; everything comes from the live pool on Unichain Sepolia.",
    keywords: "intro sdk mcp api tools",
    body: () => (
      <>
        <CardGrid items={[
          { to: "how-it-works", title: "How Poincaré works", body: "New here? The problem and the idea, in plain words with figures.", icon: "eye" },
          { to: "trust", title: "Why you can trust it", body: "No owner, no oracle, a hard 5% cap, and two independent reviews.", icon: "shield" },
          { to: "quickstart", title: "Quickstart", body: "Read the regime, quote a swap and plan a DCA order in five minutes.", icon: "spark" },
          { to: "sdk", title: "TypeScript SDK", body: "@poincaretrade/sdk: one client for regime, quotes, swaps, liquidity and DCA orders, with unsigned transactions for any signer.", icon: "layers" },
          { to: "mcp", title: "MCP server", body: "19 tools and 4 strategy prompts for Claude and any MCP client. Unsigned by default; swaps and liquidity are never sent.", icon: "curve" },
          { to: "http-api", title: "HTTP API", body: "Stateless JSON over HTTPS. Reads from the chain, returns unsigned transactions, never holds keys.", icon: "chart" },
        ]} />
        <H2>What you can build</H2>
        <Ul>
          <li><B>Trend-aware trading bots</B> that wait out the spread instead of paying it, or act at the onset of a confirmed trend.</li>
          <li><B>DCA and TWAP products</B> on top of PoincareDCA: recurring buys that never pay the trend spread and still finish on time.</li>
          <li><B>Agents</B> that explain the market regime and manage a user's orders through MCP tools.</li>
          <li><B>Dashboards</B> on the pool's state: calm, building or trending, who pays and how much.</li>
        </Ul>
        <H2>Conventions</H2>
        <Table head={["Thing", "Convention"]} rows={[
          ["Prices", <>USDC per WETH, so "up" means the chart goes up</>],
          ["Sides", <>{mono("buy")} pays USDC for WETH; {mono("sell")} pays WETH for USDC</>],
          ["Amounts in", <>Decimal strings in the input token: {mono("\"100\"")} USDC, {mono("\"0.05\"")} WETH</>],
          ["Amounts out", "bigints with 18 decimals in the SDK; decimal strings over HTTP and MCP"],
          ["Spreads", <>Fractions in the SDK ({mono("0.0431")} = 4.31%), basis points on chain and in orders</>],
        ]} />
        <Callout kind="note" title="Testnet">Poincaré runs on Unichain Sepolia (chain 1301). Test tokens have no value; the app's faucet gives 50,000 USDC and 20 WETH per claim.</Callout>
      </>
    ),
  },
  {
    slug: "quickstart",
    group: "Get started",
    title: "Quickstart",
    lede: "Three steps, in whichever interface you prefer: read the regime, quote a swap, plan a DCA order. Nothing here sends a transaction.",
    keywords: "install setup first steps example curl",
    body: () => (
      <>
        <H2>Set up</H2>
        <P>The SDK and the MCP server are on npm under {mono("@poincaretrade")}; the HTTP API needs nothing at all.</P>
        <CodeTabs tabs={[
          { label: "SDK", lang: "sh", code: "npm i @poincaretrade/sdk viem" },
          { label: "MCP", lang: "sh", code: "claude mcp add poincare -- npx -y @poincaretrade/mcp" },
          { label: "Claude skill", lang: "sh", code: `${SKILL_INSTALL}
# teaches Claude to use the MCP tools well; add the MCP server too` },
          { label: "From source", lang: "sh", code: `git clone ${REPO}.git && cd POINCARE/packages
pnpm install && pnpm check    # builds, type-checks and tests sdk, mcp and api` },
        ]} />
        <H2>Try it</H2>
        <Steps>{[
          <div key="1">
            <B>Read the regime</B>: is there a confirmed trend, and which side pays?
            <CodeTabs tabs={[
              { label: "SDK", lang: "ts", code: `import { createPoincareClient } from "@poincaretrade/sdk";

const poincare = createPoincareClient();
const r = await poincare.regime();
console.log(r.trend, r.level, r.chargedSide, r.spread);
// "down" "engaged" "sell" { buy: 0, sell: 0.0431 }` },
              { label: "HTTP", lang: "sh", code: `curl ${API_BASE}/regime` },
              { label: "MCP", lang: "text", code: `Ask your agent: "Is the Poincaré pool trending right now, and which side pays?"
→ calls get_regime` },
            ]} />
          </div>,
          <div key="2">
            <B>Quote a swap</B>, to the wei of what the router will execute in this block.
            <CodeTabs tabs={[
              { label: "SDK", lang: "ts", code: `const q = await poincare.quote("buy", "100");   // 100 USDC -> WETH
// { amountIn, amountOut, price, spread, fee }` },
              { label: "HTTP", lang: "sh", code: `curl "${API_BASE}/quote?side=buy&amount=100"` },
              { label: "MCP", lang: "text", code: `"What would 100 USDC buy right now?"  → calls quote` },
            ]} />
          </div>,
          <div key="3">
            <B>Plan a DCA order</B>: validated exactly like the contract, with a preview of the first fill.
            <CodeTabs tabs={[
              { label: "SDK", lang: "ts", code: `import { buildOrderParams, recurringOrder } from "@poincaretrade/sdk";

const input = recurringOrder({ side: "buy", amountPerBuy: "100", frequency: "1h", count: 10 });
const params = buildOrderParams(input);            // throws DcaParamError with the contract's reason
const txs = await poincare.dca.build.create(owner, input);   // [approve, createOrder], unsigned` },
              { label: "HTTP", lang: "sh", code: `curl -X POST ${API_BASE}/dca/plan -H 'content-type: application/json' \\
  -d '{"side":"buy","amount":"1000","slices":10,"intervalSec":3600,"maxSpreadBps":0}'` },
              { label: "MCP", lang: "text", code: `"Plan a DCA that buys 1,000 USDC of WETH hourly over 10 hours, never paying the trend spread."
→ calls dca_plan_order` },
            ]} />
          </div>,
        ]}</Steps>
        <P>Next: <DocLink to="regime">how the regime works</DocLink>, then <DocLink to="dca-orders">DCA orders</DocLink>.</P>
      </>
    ),
  },

  // ------------------------------------------------------------------ Understand Poincaré
  ...UNDERSTAND_PAGES,

  // ------------------------------------------------------------------ Guides
  {
    slug: "dca-guide",
    group: "Guides",
    title: "Run a DCA plan, step by step",
    lede: "From test tokens to a running plan that never pays the trend spread, in the app, from TypeScript, over HTTP or by asking Claude. Every step shows all four.",
    keywords: "guide tutorial walkthrough dca twap recurring step by step example create pause edit cancel",
    body: () => (
      <>
        <DcaFlowIllustration />
        <H2>Before you start</H2>
        <P>
          Poincaré runs on Unichain Sepolia, a testnet: the tokens are free and carry no value. You need a wallet on chain
          1301 with some test USDC (to buy WETH) or test WETH (to sell it), plus a little Sepolia ETH for gas.
        </P>
        <H2>The steps</H2>
        <Steps>{[
          <div key="1">
            <B>Get test tokens.</B> One claim gives 50,000 USDC and 20 WETH.
            <CodeTabs tabs={[
              { label: "App", lang: "text", code: `Launch app → connect your wallet
→ "Get test tokens" (in the footer, or on the Trade ticket when your balance is empty)` },
              { label: "SDK", lang: "text", code: "Use the app's faucet once; the SDK reads balances but does not mint." },
              { label: "HTTP", lang: "text", code: "Use the app's faucet once; the API never holds keys, so it cannot mint for you." },
              { label: "Claude", lang: "text", code: "Use the app's faucet once; then ask Claude anything below." },
            ]} />
          </div>,
          <div key="2">
            <B>Decide the plan.</B> A <B>recurring</B> plan buys a fixed amount on a schedule; a <B>TWAP</B> spreads one total
            over a window. Both become the same on-chain order: a budget, a number of slices and an interval.
            <Table head={["You want", "Plan", "Order"]} rows={[
              ["100 USDC of WETH every hour, 8 times", "Recurring", <>{mono("amount 800")}, {mono("slices 8")}, {mono("interval 3600")}</>],
              ["Sell 2 WETH evenly over 4 hours", "TWAP", <>{mono("amount 2")}, {mono("slices 4")}, {mono("interval 3600")}</>],
            ]} />
          </div>,
          <div key="3">
            <B>Choose the protection.</B> The <B>spread guard</B> (the default) never pays the trend spread: a slice that would
            pay it waits, and catch-up grows the later ones so the plan still finishes on time. This is what it looks like:
            <DcaTimelineIllustration />
            <P>The other presets, and every field, are on <DocLink to="dca-orders">Spread-aware DCA</DocLink>.</P>
          </div>,
          <div key="4">
            <B>Create it.</B> Two signatures: an approval of exactly the budget (never unlimited), then <Code>createOrder</Code>,
            which escrows it.
            <CodeTabs tabs={[
              { label: "App", lang: "text", code: `Trade → DCA tab → Buy
→ Plan type: Recurring → Each buy 100 USDC → Hourly → 8 buys
→ Protection: Spread guard → Review plan
→ Confirm & start plan (approve, then create)` },
              { label: "SDK", lang: "ts", code: `import { createPoincareClient, recurringOrder } from "@poincaretrade/sdk";

const poincare = createPoincareClient({ walletClient });
const id = await poincare.dca.create(
  recurringOrder({ side: "buy", amountPerBuy: "100", frequency: "1h", count: 8, protection: "spread-guard" }),
);` },
              { label: "HTTP", lang: "sh", code: `curl -X POST ${API_BASE}/dca/tx/create -H 'content-type: application/json' -d '{
  "owner": "0xYourAddress", "side": "buy", "amount": "800", "slices": 8, "intervalSec": 3600, "maxSpreadBps": 0
}'
# → { "transactions": [ approve, createOrder ] }  sign and send them in order` },
              { label: "Claude", lang: "text", code: `"Buy 800 USDC of WETH over 8 hours, hourly, and never pay the trend spread."
→ dca_plan_order (checks it like the contract) → you confirm → dca_create_order (unsigned unless you ask it to send)` },
            ]} />
          </div>,
          <div key="5">
            <B>Watch it fill.</B> A keeper submits each slice when it is due. A held slice is not lost: it waits for the
            spread to clear and is made up later.
            <CodeTabs tabs={[
              { label: "App", lang: "text", code: "Dashboard → Your activity → DCA, or the DCA panel beside the Trade ticket.\nEach fill also appears in your Trades history, tagged \"DCA #id · free\"." },
              { label: "SDK", lang: "ts", code: `const o = await poincare.dca.order(id);       // filled, remaining, refunded, amountOut
const next = await poincare.dca.preview(id);  // { status: "ready" | "spread-too-high" | ..., nextSlotAt }` },
              { label: "HTTP", lang: "sh", code: `curl "${API_BASE}/dca/orders?owner=0xYourAddress"` },
              { label: "Claude", lang: "text", code: `"How are my DCA orders doing? Why is order 4 not filling?"  → dca_list_orders, dca_preview_slice` },
            ]} />
          </div>,
          <div key="6">
            <B>Adjust or stop it.</B> Pause and resume at will; edit re-plans what is left from now; cancel refunds the rest at
            once.
            <CodeTabs tabs={[
              { label: "App", lang: "text", code: `In the DCA list:
Pause / Resume
Edit (number of buys, frequency, protection)
Cancel (asks you to confirm first)` },
              { label: "SDK", lang: "ts", code: `await poincare.dca.pause(id);
await poincare.dca.edit(id, { slices: 12, interval: 1800 });   // re-plan the remaining budget
await poincare.dca.resume(id);
await poincare.dca.cancel(id);                                  // refund what is left` },
              { label: "HTTP", lang: "sh", code: `curl -X POST ${API_BASE}/dca/tx/pause  -H 'content-type: application/json' -d '{"id": 4}'
curl -X POST ${API_BASE}/dca/tx/edit   -H 'content-type: application/json' -d '{"id": 4, "slices": 12, "intervalSec": 1800}'` },
              { label: "Claude", lang: "text", code: `"Pause order 4 and stretch what is left over the next 12 hours."  → dca_pause_order, dca_edit_order` },
            ]} />
          </div>,
        ]}</Steps>
        <Callout kind="tip" title="Ask Claude">With the <DocLink to="claude">Poincaré skill</DocLink> installed, Claude plans the order, checks it like the contract and explains every held slice in plain words.</Callout>
      </>
    ),
  },
  {
    slug: "claude",
    group: "Guides",
    title: "Use Poincaré from Claude",
    lede: "The MCP server gives Claude the tools; the Poincaré skill teaches it how to use them well: which tool to call first, how to read the regime, and when to stop and ask before anything is sent.",
    keywords: "claude skill mcp agent claude code desktop install prompt",
    body: () => (
      <>
        <H2>Quick start: paste this into Claude Code</H2>
        <P>
          Two prompts. The first has Claude install the MCP server and the skill for you. Claude Code loads a newly added MCP
          server on its next start, so restart it (or reconnect from <Code>/mcp</Code>), then paste the second.
        </P>
        <CodeBlock lang="text" title="Prompt 1 · set up" code={DEMO_SETUP_PROMPT} />
        <CodeBlock lang="text" title="Prompt 2 · try it (after the restart)" code={DEMO_TRY_PROMPT} />
        <Callout kind="note" title="Claude Desktop">Desktop cannot run the install commands for you: add the server to its config by hand (step 1 below), install the skill from a terminal (step 2), restart Desktop, then use Prompt 2.</Callout>
        <P>Prefer to set it up yourself? The two steps below are all the prompt does.</P>
        <H2>1. Add the MCP server</H2>
        <CodeTabs tabs={[
          { label: "Claude Code", lang: "sh", code: "claude mcp add poincare -- npx -y @poincaretrade/mcp" },
          { label: "Claude Desktop", lang: "json", code: `{
  "mcpServers": {
    "poincare": { "command": "npx", "args": ["-y", "@poincaretrade/mcp"] }
  }
}` },
        ]} />
        <P>That alone gives Claude 19 tools and 4 strategy prompts. Details and configuration: <DocLink to="mcp">MCP server</DocLink>.</P>
        <H2>2. Add the Poincaré skill</H2>
        <P>
          A skill is a short playbook Claude loads when a request matches it. The Poincaré skill covers orientation (USDC per
          WETH, buy vs sell), mapping a request like “hourly for a day” to an order, the swap and liquidity flows, the four
          strategy playbooks, the status glossary, error reasons, and the safety rules: unsigned by default, exact approvals
          only, the output always goes to you, confirm before cancelling, never ask for a key in chat.
        </P>
        <CodeTabs tabs={[
          { label: "skills CLI", lang: "sh", code: SKILL_INSTALL },
          { label: "From the npm package", lang: "sh", code: `# the skill ships inside @poincaretrade/mcp
npm pack @poincaretrade/mcp && tar -xzf poincaretrade-mcp-*.tgz
mkdir -p ~/.claude/skills && cp -r package/skills/poincare ~/.claude/skills/` },
        ]} />
        <P>Source: <A href={`${REPO}/blob/main/packages/mcp/skills/poincare/SKILL.md`}>packages/mcp/skills/poincare/SKILL.md</A>.</P>
        <H2>3. Ask</H2>
        <Table head={["Ask", "Claude calls"]} rows={[
          ["“Is the Poincaré pool trending right now, and who pays?”", mono("get_regime")],
          ["“What would 1,000 USDC buy?”", mono("quote")],
          ["“Buy 500 USDC of WETH over a day without paying the trend spread.”", <>{mono("dca_plan_order")}, then {mono("dca_create_order")} after you confirm</>],
          ["“Why isn't my order filling?”", <>{mono("dca_list_orders")}, {mono("dca_preview_slice")}</>],
          ["“Tell me when a trend starts.”", mono("wait_for_regime_change")],
          ["“Sell 0.2 WETH for me.”", <>{mono("quote")}, then {mono("swap_build")} (unsigned)</>],
          ["“How's my LP position? Add 1,000 USDC.”", <>{mono("get_position")}, then {mono("lp_add_build")} (unsigned)</>],
          ["A one-tap strategy", <>The four strategy prompts: see <DocLink to="playbooks">Strategy playbooks</DocLink></>],
        ]} />
        <Callout kind="warning" title="Sending">Every write comes back unsigned for you to sign. Swaps and liquidity are never sent by the server, whatever key it has. For DCA orders only, you can let Claude broadcast by giving the server your own testnet key as <Code>POINCARE_PRIVATE_KEY</Code>; it then sends only when you ask for that action, and only for orders that key owns.</Callout>
      </>
    ),
  },
  {
    slug: "playbooks",
    group: "Guides",
    title: "Strategy playbooks",
    lede: "Four ready-made strategies for Claude: spread-aware DCA, LP guard, limit-price buying and patient swap. Each is one prompt that runs the right tools in the right order, and every transaction comes back unsigned for you.",
    keywords: "strategy playbook prompt claude mcp lp guard limit buy patient swap dca example",
    body: () => (
      <>
        <P>
          The MCP server ships each strategy as a prompt. In Claude Code it appears as a slash command
          ({mono("/mcp__poincare__limit_buy")} and so on); in other clients, pick it from the prompt menu. You can also just
          ask in plain words: with the <DocLink to="claude">Poincaré skill</DocLink> installed, Claude follows the same steps.
        </P>
        <Table head={["Prompt", "For", "Arguments"]} rows={[
          [mono("spread_aware_dca"), "Buying over time without ever paying the trend spread", "usdc, days, owner"],
          [mono("lp_guard"), "Liquidity providers who want to be told when (and only when) to trim", "owner"],
          [mono("limit_buy"), "Buying only at or below your price, for days, without a bot", "usdc, maxPrice, days (up to 2500), owner"],
          [mono("patient_swap"), "A one-off swap that avoids the trend tax", "side, amount, owner"],
        ]} />
        <Callout kind="note" title="The rules every playbook follows">Read the pool first. Every transaction is unsigned. Approvals are for exact amounts. Nothing is built that moves your funds until you say yes, and the output always goes to your own address.</Callout>

        <H2>Spread-aware DCA</H2>
        <P>Buy ETH a little at a time, and skip any fill that would pay the trend spread. Later fills grow to catch up.</P>
        <CodeBlock lang="text" title="Start it" code={`/mcp__poincare__spread_aware_dca usdc 1000 · days 10 · owner 0xYourWallet

or just ask: "Buy 1,000 USDC of ETH over 10 days on Poincaré, and never pay the trend spread."`} />
        <Ul>
          <li>{mono("get_regime")}: what the pool is doing right now.</li>
          <li>{mono("dca_plan_order")} with {mono("maxSpreadBps: 0")} and {mono("pauseOnTrend: true")}: the schedule, and what the first fill would do now.</li>
          <li>After your yes, {mono("dca_create_order")}: an exact approve and the order, unsigned.</li>
        </Ul>
        <CodeBlock lang="text" title="Example · live testnet pool, 27 Nov 2026" code={`● get_regime
  ⎿ up-trend · buyers pay 4.83% · sells free · price 2,296.80

● dca_plan_order  buy · 1000 USDC · 10 slices · daily · maxSpreadBps 0 · pauseOnTrend
  ⎿ 10 fills of 100 USDC · first fill now: held (buyers pay the spread)

Claude: Planned. Buyers are paying a 4.83% spread right now, so the
first fill waits it out instead of buying into the push. Create it?`} />

        <H2>LP guard</H2>
        <P>
          On Poincaré a trend is when LPs earn: with-trend swaps pay a spread the pool keeps. This playbook keeps you in through
          trends and only raises trimming if the spread sits at its cap for a while.
        </P>
        <CodeBlock lang="text" title="Start it" code={`/mcp__poincare__lp_guard owner 0xYourWallet

or: "I provide liquidity on Poincaré. Watch the pool and tell me if I should pull out."`} />
        <Ul>
          <li>{mono("get_position")} and {mono("get_regime")}: where you stand.</li>
          <li>{mono("wait_for_regime_change")} on {mono("spread-engaged")} and {mono("spread-released")}, in a loop.</li>
          <li>While the spread is below its cap: stay in. Only if it sits at the cap for about 20 blocks, and you agree, {mono("lp_remove_build")} (unsigned).</li>
          <li>When the spread is released, {mono("lp_add_build")} to put back what you trimmed.</li>
        </Ul>
        <CodeBlock lang="text" title="Example · live testnet pool, 27 Nov 2026" code={`● get_regime
  ⎿ up-trend · buyers pay 4.83% to LPs · cap 5.00%

Claude: Stay in. Buyers pushing this trend pay a 4.83% spread, and it
goes to the pool you are in. It is below the 5% cap, so there is
nothing to trim. I'll keep watching.`} />

        <H2>Limit-price buying</H2>
        <P>A limit order that waits all week: every 6 hours the contract checks the pool and buys only at or under your price, with no spread. Whatever is not spent can be refunded after the deadline.</P>
        <CodeBlock lang="text" title="Start it" code={`/mcp__poincare__limit_buy usdc 1000 · maxPrice 2200 · days 7 · owner 0xYourWallet

or: "Accumulate 1,000 USDC of ETH this week, only under 2,200, never paying the trend spread."`} />
        <Ul>
          <li>{mono("get_regime")}: the price compared with your limit.</li>
          <li>{mono("dca_plan_order")} with {mono("limitPrice")}, {mono("maxSpreadBps: 0")}, every 6 hours ({mono("days × 4")} checks).</li>
          <li>After your yes, {mono("dca_create_order")}, unsigned.</li>
        </Ul>
        <CodeBlock lang="text" title="Example · live testnet pool, 27 Nov 2026" code={`● get_regime
  ⎿ price 2,296.80 · up-trend · buyers pay 4.83%

● dca_plan_order  buy · 1000 USDC · 28 slices · every 6 h · limitPrice 2200 · maxSpreadBps 0
  ⎿ 28 checks of 35.71 USDC · until 4 Dec · first fill now: held

Claude: ETH is 2,296.80, above your 2,200, and buyers pay a spread
right now, so nothing fills yet. The contract checks again every
6 hours. Shall I build it?`} />

        <H2>Patient swap</H2>
        <P>Check what your side pays before you swap. If a trend is charging you, wait for it to end, quote again, then build the swap.</P>
        <CodeBlock lang="text" title="Start it" code={`/mcp__poincare__patient_swap side buy · amount 500 · owner 0xYourWallet

or: "Buy 500 USDC of ETH, but tell me if it's a bad time."`} />
        <Ul>
          <li>{mono("quote")}: what you get, and the spread on your side.</li>
          <li>If you pay a spread and want to wait: {mono("wait_for_regime_change")} on {mono("spread-released")}, then {mono("quote")} again.</li>
          <li>{mono("swap_build")}: an exact approve if needed, and the swap with a minimum-received floor, unsigned.</li>
        </Ul>
        <CodeBlock lang="text" title="Example · live testnet pool, 27 Nov 2026" code={`● swap_build  side: buy · amount: 500
  ⎿ about 0.2065 WETH · at least 0.2055
  ⎿ warning: this side pays a 4.83% trend spread

Claude: Heads up: buyers pay a 4.83% spread right now, about 24 USDC
on this buy. Selling is free. Want me to wait for the trend to end?`} />
        <Callout kind="warning" title="Waiting is not free">Prices can keep moving while a trend runs. On 12 November, waiting about 3 hours for a down-trend to end got the same 2 WETH 184.43 USDC more, with the price barely moved; it will not always go that way.</Callout>
      </>
    ),
  },
  {
    slug: "alerts",
    group: "Guides",
    title: "Regime alerts",
    lede: "Get a message on Discord, Slack, Telegram or your own webhook when a trend starts, ends or flips, when the trend spread engages or is released, or when a price or spread level is crossed. One command, run wherever you like; nothing to sign up for.",
    keywords: "alerts notifications discord slack telegram webhook cron github actions poincare-alerts notify trend",
    body: () => (
      <>
        <P>
          {mono("poincare-alerts")} ships in the <DocLink to="sdk">SDK</DocLink>. It reads the live pool, compares each reading
          with the last one, and sends a short message when something changes. It runs on your machine or in your own GitHub
          Actions: Poincaré keeps no list of users, no addresses and no webhook URLs.
        </P>
        <CodeBlock lang="text" title="What an alert says" code={`Poincaré: confirmed up-trend; buyers push with it. Mid 2,296.80 USDC per WETH.
Poincaré: buyers now pay a 4.83% trend spread, kept by LPs. Mid 2,296.80 USDC per WETH.`} />
        <Callout kind="note" title="The detector moves with trades">The regime only updates when someone swaps, so an alert arrives with the first trade after a change, not on a clock.</Callout>

        <H2>Build your command</H2>
        <P>Pick what to hear about and where. The builder only writes text for you to copy; nothing here is sent anywhere.</P>
        <AlertsBuilder />

        <H2>What you can alert on</H2>
        <Table head={["Option", "Fires when"]} rows={[
          [mono("trend-started"), "A trend is confirmed"],
          [mono("trend-ended"), "The trend is over"],
          [mono("trend-flipped"), "One trend is replaced by the opposite one"],
          [mono("spread-engaged"), "A side starts paying the trend spread"],
          [mono("spread-released"), "That side trades at the normal fee again"],
          [mono("evidence-building"), "A trend may be forming. Early and noisier, so it is off by default"],
          [mono("--spread-above 3"), "The trend spread reaches 3 percent or more"],
          [mono("--price-below 2200"), "The price drops below 2,200 USDC per WETH"],
          [mono("--price-above 2500"), "The price rises above 2,500 USDC per WETH"],
        ]} />
        <P>Thresholds fire once when they are crossed, and again only after the price or spread has gone back and crossed again. The first five events are on by default.</P>

        <H2>Where alerts go</H2>
        <Table head={["Destination", "Set", "Notes"]} rows={[
          ["Discord", mono("DISCORD_WEBHOOK_URL"), "Channel settings → Integrations → Webhooks. Mentions are disabled"],
          ["Slack", mono("SLACK_WEBHOOK_URL"), "An incoming webhook for one channel"],
          ["Telegram", <>{mono("TELEGRAM_BOT_TOKEN")}, {mono("TELEGRAM_CHAT_ID")} and {mono("--telegram")}</>, "A bot from @BotFather, added to your chat"],
          ["Your webhook", <>{mono("POINCARE_WEBHOOK_URL")} or {mono("--webhook")}</>, "A JSON POST, signed if POINCARE_ALERT_SECRET is set. Repeatable"],
        ]} />
        <Callout kind="warning" title="Webhook URLs are passwords">Anyone with a Discord or Slack webhook URL can post to your channel. Keep them in environment variables or repository secrets, never in a committed file. The command never prints them; URLs must be https.</Callout>

        <H2>Ways to run it</H2>
        <H3>Watch from a terminal</H3>
        <P>Without {mono("--once")} it keeps watching, reading the pool every 6 seconds ({mono("--interval")} changes that), until you press Ctrl+C. Add {mono("--notify-current")} to hear the state as it is right away, and {mono("--dry-run")} to print instead of sending. If a destination is briefly down, its alerts are tried again about once a minute.</P>
        <H3>GitHub Actions, no server</H3>
        <P>
          The GitHub Actions tab in the builder gives a workflow that runs every 5 minutes with {mono("--once")}. Each run
          compares with the last reading, kept in the Actions cache, and exits. Put it in a private repository and add the
          secrets there. GitHub can start scheduled runs a few minutes late, and pauses schedules in repositories with no
          activity for 60 days.
        </P>
        <H3>Cron on your own server</H3>
        <CodeBlock lang="sh" title="crontab -e" code={`*/2 * * * * DISCORD_WEBHOOK_URL=… ${ALERTS_NPX} --once --state $HOME/.poincare-alerts.json`} />
        <Table head={["Exit code", "Meaning"]} rows={[
          ["0", "Done: alerts sent, or nothing worth an alert"],
          ["1", "The pool could not be read, or a delivery failed. If the destination may come back (a timeout, 429 or 5xx), the saved reading is not moved on and the next run sends again; if it refused outright (another 4xx, such as a deleted webhook), the run moves on so other destinations are not sent the same alert forever"],
          ["2", "An option is wrong; the message says which"],
        ]} />

        <H2>The webhook payload</H2>
        <P>Your webhook gets one JSON POST per alert. Spreads are fractions (0.0483 is 4.83 percent); the price is USDC per WETH.</P>
        <CodeBlock lang="json" title="POST body (example)" code={`{
  "source": "poincare-alerts",
  "version": 1,
  "event": "spread-engaged",
  "summary": "Poincaré: buyers now pay a 4.83% trend spread, kept by LPs. Mid 2,296.80 USDC per WETH.",
  "chainId": 1301,
  "blockNumber": "69520114",
  "price": 2296.8,
  "trend": "up",
  "spread": { "buy": 0.0483, "sell": 0 },
  "side": "buy",
  "at": "2026-11-27T09:14:05.000Z"
}`} />
        <P>{mono("event")} is one of the options above ({mono("spread-above")}, {mono("price-below")} and {mono("price-above")} for thresholds, which also carry {mono("threshold")}). {mono("side")} is set when one side is the one charged or pushing.</P>

        <H2>Checking the signature</H2>
        <P>
          With {mono("POINCARE_ALERT_SECRET")} set, each request carries {mono("X-Poincare-Timestamp")} (Unix seconds) and{" "}
          {mono("X-Poincare-Signature: sha256=…")}, an HMAC-SHA256 of {mono("timestamp.body")}. Check it on the raw body,
          before parsing, and refuse old timestamps.
        </P>
        <CodeBlock lang="ts" title="verify.ts" code={`import { createHmac, timingSafeEqual } from "node:crypto";

export function isFromPoincare(rawBody: string, headers: Record<string, string | undefined>, secret: string) {
  const ts = headers["x-poincare-timestamp"] ?? "";
  const sig = headers["x-poincare-signature"] ?? "";
  if (!/^\\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = "sha256=" + createHmac("sha256", secret).update(\`\${ts}.\${rawBody}\`).digest("hex");
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}`} />
        <Callout kind="tip" title="Rather write code?">The same logic is exported from the SDK: {mono("alertsBetween")}, {mono("currentAlerts")} and {mono("alertPayload")} work on snapshots from {mono("watchRegime")}. In Claude, ask it to watch the pool and it uses {mono("wait_for_regime_change")}.</Callout>
      </>
    ),
  },
  {
    slug: "lp-strategy",
    group: "Guides",
    title: "Example: a regime-aware LP strategy",
    lede: "No new contract: a small bot that decides how much of your liquidity sits in the pool, by regime. Built on the SDK, the HTTP API or Claude, around the hook's own addLiquidity and removeLiquidity.",
    keywords: "range vault lp strategy liquidity provider bot regime aware example automation",
    body: () => (
      <>
        <Callout kind="warning" title="An illustration, not a product">This is a pattern to build from, not an audited vault. It runs on a testnet, its thresholds are examples, and it should be backtested before anyone relies on it.</Callout>
        <H2>The idea</H2>
        <P>
          The Poincaré pool is full-range by design, so there is no price range to set. What you can choose is <B>how much</B>{" "}
          liquidity sits in it, and <B>when</B>. During a trend the hook already charges with-trend swaps a spread that LPs
          keep, so staying in is usually right. The case worth acting on is a trend strong enough to pin the spread at its 5%
          cap for a while: the cap, not the detector, is then doing the work, and part of the position is better out until the
          trend ends.
        </P>
        <LpStrategyIllustration />
        <Table head={["Signal", "Action"]} rows={[
          ["Calm, or a trend with the spread below its cap", "Stay fully in"],
          [<>{mono("kappa")} at {mono("kappaMax")} for {mono("PIN_BLOCKS")} blocks in a row</>, <>Withdraw {mono("TRIM")} of your LP shares (once per trend)</>],
          [<>{mono("trend-ended")} event</>, "Add the withdrawn tokens back, at the pool's current ratio"],
        ]} />
        <H2>With the SDK</H2>
        <P>
          The SDK watches the regime block by block. Liquidity goes through the hook itself, so the example declares the two
          functions it needs. Every transaction carries an explicit gas limit, because testnet gas estimation mis-simulates
          calls through the hook.
        </P>
        <CodeBlock lang="ts" title="lp-strategy.ts" code={`import { createPoincareClient, UNICHAIN_SEPOLIA, erc20Abi } from "@poincaretrade/sdk";
import { createWalletClient, http, parseAbi, zeroHash } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unichainSepolia } from "viem/chains";

const PIN_BLOCKS = 20n; // the spread sits at its cap this long before we act
const TRIM = 50n;       // percent of our LP shares to take out

const account = privateKeyToAccount(process.env.KEY as \`0x\${string}\`); // a testnet key
const wallet = createWalletClient({ account, chain: unichainSepolia, transport: http() });
const poincare = createPoincareClient({ walletClient: wallet });
const pub = poincare.publicClient;
const { hook, usdc, weth } = UNICHAIN_SEPOLIA;

const lpAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function addLiquidity((uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, uint256 deadline, int24 tickLower, int24 tickUpper, bytes32 userInputSalt) params) payable",
  "function removeLiquidity((uint256 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline, int24 tickLower, int24 tickUpper, bytes32 userInputSalt) params)",
]);
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 1200);

let pinnedSince: bigint | null = null;
let out = { usdc: 0n, weth: 0n }; // what we withdrew this trend, to add back

async function trim() {
  const shares = await pub.readContract({ address: hook, abi: lpAbi, functionName: "balanceOf", args: [account.address] });
  const before = await balances();
  const hash = await wallet.writeContract({ address: hook, abi: lpAbi, functionName: "removeLiquidity", gas: 2_500_000n,
    args: [{ liquidity: (shares * TRIM) / 100n, amount0Min: 0n, amount1Min: 0n, deadline: deadline(), tickLower: 0, tickUpper: 0, userInputSalt: zeroHash }] });
  await pub.waitForTransactionReceipt({ hash });
  const after = await balances();
  out = { usdc: after.usdc - before.usdc, weth: after.weth - before.weth };
}

async function addBack(price: number) {
  // deposits go in at the pool's ratio: size the WETH leg from the USDC leg at today's price
  const usdcIn = out.usdc;
  const wethIn = BigInt(Math.floor((Number(usdcIn) / price)));
  for (const [token, amount] of [[usdc, usdcIn], [weth, wethIn]] as const) {
    const h = await wallet.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [hook, amount], gas: 150_000n });
    await pub.waitForTransactionReceipt({ hash: h });
  }
  const hash = await wallet.writeContract({ address: hook, abi: lpAbi, functionName: "addLiquidity", gas: 3_000_000n,
    args: [{ amount0Desired: usdcIn, amount1Desired: wethIn, amount0Min: 0n, amount1Min: 0n, deadline: deadline(), tickLower: 0, tickUpper: 0, userInputSalt: zeroHash }] });
  await pub.waitForTransactionReceipt({ hash });
  out = { usdc: 0n, weth: 0n };
}

async function balances() {
  const read = (token: \`0x\${string}\`) => pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
  return { usdc: await read(usdc), weth: await read(weth) };
}

poincare.watchRegime({
  onRegime: async (r) => {
    const pinned = r.kappaMax > 0 && r.kappa >= r.kappaMax * 0.999;
    if (!pinned) { pinnedSince = null; return; }
    pinnedSince ??= r.blockNumber;
    if (out.usdc === 0n && r.blockNumber - pinnedSince >= PIN_BLOCKS) await trim();
  },
  onEvent: async (e, r) => {
    if (e.type === "trend-ended" && out.usdc > 0n) await addBack(r.price);
  },
  onError: (err) => console.error(err),
});`} />
        <P>The minimum amounts are left at zero to keep the example short; a real bot should set them from a quote.</P>
        <H2>With the HTTP API</H2>
        <P>
          The API never holds keys: a scheduled job reads <Code>/regime</Code>, keeps the same counters, and when it is time
          to act, asks <Code>/lp/remove/build</Code> (or <Code>/lp/add/build</Code>) for the unsigned transaction, with
          minimums from the live reserves, and signs it with its own key.
        </P>
        <CodeBlock lang="sh" title="every minute" code={`curl -s ${API_BASE}/regime | jq '{trend: .regime.trend, kappa: .regime.kappa, kappaMax: .regime.kappaMax, block: .regime.blockNumber}'

# when the rule fires: the unsigned withdrawal, with real minimums
curl -s "${API_BASE}/lp/remove/build?owner=0xYourWallet&percent=50"`} />
        <H2>With Claude</H2>
        <P>
          Run the <Code>lp_guard</Code> strategy prompt (see <DocLink to="playbooks">Strategy playbooks</DocLink>). Claude
          watches and tells you; when you agree to trim, it builds the withdrawal with <Code>lp_remove_build</Code> and hands
          it to you unsigned. The server never sends liquidity transactions, so a person stays in the loop for the one
          decision that moves your capital.
        </P>
        <CodeBlock lang="text" code={`/mcp__poincare__lp_guard owner 0xYourWallet

→ get_position and get_regime: where you stand
→ wait_for_regime_change (spread-engaged, spread-released), in a loop
→ get_regime, to check kappa against kappaMax
→ lp_remove_build, only if the spread sits at its cap and you agree
→ lp_add_build when the spread is released, if you trimmed`} />
        <Callout kind="note" title="Test the rule first">The backtest harness in the repository replays real prices through the pool; run the rule there before trusting <Code>PIN_BLOCKS</Code> and <Code>TRIM</Code>.</Callout>
      </>
    ),
  },

  // ------------------------------------------------------------------ Concepts
  {
    slug: "regime",
    group: "Concepts",
    title: "The pool's state",
    lede: "At any moment the pool is calm, building toward a trend, or in a confirmed trend. In a confirmed trend, swaps that push with it pay a spread of up to 5%, which stays with liquidity providers. The other side pays the plain pool price.",
    keywords: "regime state trend spread calm building engaged who pays",
    body: () => (
      <>
        <H2>The three states</H2>
        <Table head={["State", "What it means for a swap"]} rows={[
          ["Calm", "No trend. Everyone pays the plain price."],
          ["Building", "The market may be starting to trend, but it is not confirmed. Nothing extra is charged yet."],
          ["Engaged", "A trend is confirmed. The side pushing with it pays a spread, up to 5%. The other side pays the plain price."],
        ]} />
        <P>The moment a trend is confirmed depends on the market itself, not on a clock, so it cannot be timed in advance.</P>
        <H2>Fields</H2>
        <Table head={["Field", "Meaning"]} rows={[
          [mono("trend"), "none · up · down, in market terms (up = price rising)"],
          [mono("level"), "calm · building · engaged, as in the table above"],
          [mono("withTrendSide"), "The side pushing with the trend: buy in an up-trend, sell in a down-trend"],
          [mono("chargedSide"), "The side that pays a spread in this block, if any"],
          [mono("spread"), "{ buy, sell } as fractions, projected for this block"],
          [mono("evidence"), <>How close each direction is to a confirmed trend. Use {mono("progress")}: 0 is calm, 1 is confirmed</>],
          [mono("gated"), "The market is moving but not in one clear direction, so nothing is charged"],
          [mono("fee"), "The small base fee every swap pays"],
        ]} />
        <H2>Events to react to</H2>
        <P>{mono("watchRegime")} in the SDK and {mono("wait_for_regime_change")} in MCP diff consecutive snapshots into:</P>
        <Table head={["Event", "When"]} rows={[
          [mono("trend-started"), "A trend is confirmed"],
          [mono("trend-ended"), "The trend is over"],
          [mono("trend-flipped"), "One trend replaced by the opposite one"],
          [mono("evidence-building"), "A trend may be forming"],
          [mono("spread-engaged"), "A side starts paying the spread"],
          [mono("spread-released"), "That side stops paying"],
        ]} />
        <Callout kind="note" title="Market terms">The SDK, API and MCP report everything in market terms: up means the USDC price of WETH is rising.</Callout>
      </>
    ),
  },
  {
    slug: "dca-orders",
    group: "Concepts",
    title: "Spread-aware DCA",
    lede: "A DCA order escrows its budget in PoincareDCA and swaps it in slices, one per interval. The Poincaré part is the protection: whether a slice may pay the trend spread.",
    keywords: "dca twap recurring protection spread guard catch-up limit slippage keeper",
    body: () => (
      <>
        <H2>How a slice fills</H2>
        <P>
          A keeper submits each slice; the contract re-checks the order's rules in the same transaction, quotes with the Lens
          and swaps through the canonical v4 router, and the output goes straight to the order's recipient. A keeper can
          only fill a slice the rules allow, and the owner can always fill their own.
        </P>
        <H2>Protections</H2>
        <Table head={["Preset", "maxSpreadBps", "pauseOnTrend", "Behaviour"]} rows={[
          ["Spread guard (default)", "0", "false", "Never pays the spread: a slice that would pay it waits, and later slices catch up"],
          ["Trend pause", "0", "true", "Also waits while a trend runs with the order's side, before any spread is charged"],
          ["Always fill", "10000", "false", "Fills every slot whatever the spread, like a plain exchange DCA"],
        ]} />
        <H2>Schedule and catch-up</H2>
        <P>
          Slot <i>n</i> opens at {mono("startTime + n × interval")}. Only slots that open <B>strictly before</B> the deadline
          count, and the default deadline ({mono("start + slices × interval")}) gives the last slice a full interval. With
          {" "}{mono("catchUp")} (on by default), later slices grow to spread what is left over the slots left, so an order that
          waited out a trend still finishes on time.
        </P>
        <H2>Price protection</H2>
        <Ul>
          <li>{mono("limitPrice")}: the most a buy pays, the least a sell accepts (USDC per WETH). A slice below it is held.</li>
          <li>{mono("maxSlippageBps")}: the router's floor against the quote taken in the same transaction (default 50).</li>
        </Ul>
        <Callout kind="tip" title="Why same-transaction quotes matter">A market swap quoted one block early can land after a spread engages and revert on slippage. DCA slices quote and swap atomically, so they never see that gap.</Callout>
      </>
    ),
  },
  {
    slug: "order-lifecycle",
    group: "Concepts",
    title: "Order lifecycle",
    lede: "Every order can be paused, resumed, re-planned and cancelled by its owner. The contract's verdict on the next slice tells you exactly why it is or is not filling.",
    keywords: "status paused cancel edit refund expired ready held",
    body: () => (
      <>
        <H2>Status</H2>
        <P>{mono("canExecute(id)")} returns one status, checked in this order:</P>
        <Table head={["Status", "Code", "Meaning"]} rows={([
          ["cancelled", "2", "Cancelled by its owner; the rest was refunded"],
          ["filled", "3", "Nothing left: completed, or the rest was refunded (check refunded)"],
          ["expired", "4", "Past the deadline; anyone may refund the rest to the owner"],
          ["paused", "10", "Paused by its owner, or (next version) the DCA or the pool is locked in an emergency; nothing fills until it is released"],
          ["not-started", "5", "Before the start time"],
          ["waiting-for-slot", "6", "This slot already filled; the next opens at nextSlotAt"],
          ["spread-too-high", "7", "This side's spread is above the order's cap: held"],
          ["trend-against", "8", "Trend pause is on and a trend runs with this side: held"],
          ["price-moved", "11", "Next DCA version only: a trade earlier in this block moved the price against the order by more than its max slippage; held until a later block"],
          ["below-limit", "9", "The quote is worse than the order's limit price: held"],
          ["ready", "0", "The next slice can fill now"],
        ] as const).map(([a, b, c]) => [mono(a), b, c])} />
        <P>
          The next DCA contract, not deployed yet, also checks that a slice right after an edit comes at least a minute after the
          last fill (it reports waiting-for-slot until then) and refuses plans whose fills are below a minimum size. Code 11 is
          appended, so every earlier code keeps its number.
        </P>
        <H2>Managing an order</H2>
        <Table head={["Call", "Who", "Effect"]} rows={[
          [mono("pause / resume"), "Owner", "Hold and release fills. A paused order can still be cancelled or refunded"],
          [mono("editOrder"), "Owner", "Re-plan the REMAINING budget from now: slices, interval, deadline and every rule. Side, recipient and budget are fixed; a paused order stays paused"],
          [mono("cancel"), "Owner", "Refund what is left at once"],
          [mono("closeExpired"), "Anyone", "After the deadline, refund what is left to the owner, never to the caller"],
          [mono("executeSlice"), "Keeper or owner", "Fill the current slot's slice if the verdict is ready"],
        ]} />
        <H2>The refund record</H2>
        <P>
          Every order keeps {mono("amountIn")} (deposited), {mono("remaining")}, {mono("refunded")} and {mono("amountOut")}, so
          what was actually swapped is {mono("amountIn − remaining − refunded")} from the order alone. The SDK's
          {" "}{mono("spentOf")} and {mono("progressOf")} do this for you.
        </P>
        <Callout kind="warning" title="The deadline is exact">A slice that lands even one second after the deadline reverts as expired; the rest is then refunded.</Callout>
      </>
    ),
  },

  // ------------------------------------------------------------------ Build
  {
    slug: "sdk",
    group: "Build",
    title: "TypeScript SDK",
    lede: "@poincaretrade/sdk is a typed, viem-based ESM package. One client covers the regime, quotes, swaps, liquidity and DCA orders; reads need no wallet.",
    keywords: "typescript viem client createPoincareClient recurringOrder twapOrder watchRegime",
    body: () => (
      <>
        <H2>Install</H2>
        <CodeBlock lang="sh" code="npm i @poincaretrade/sdk viem" />
        <P>viem 2 is a peer dependency. The package is ESM-only and ships its own types.</P>
        <H2>Create a client</H2>
        <CodeBlock lang="ts" code={`import { createPoincareClient } from "@poincaretrade/sdk";

const poincare = createPoincareClient();      // the live Unichain Sepolia deployment, public RPC
// createPoincareClient({ rpcUrl, publicClient, walletClient, deployment })`} />
        <H2>Regime and quotes</H2>
        <CodeBlock lang="ts" code={`const r = await poincare.regime();
const q = await poincare.quote("sell", "0.5");

const stop = poincare.watchRegime({
  onEvent: (e) => {
    if (e.type === "spread-engaged") console.log(\`\${e.side}s now pay \${(e.spread * 100).toFixed(2)}%\`);
  },
});
const samples = await poincare.history(fromBlock);   // the hook's DetectorSample trace`} />
        <H2>Build a swap</H2>
        <P>
          {mono("swap.plan")} quotes through the Lens, sets a minimum-received floor (slippage capped at 10%) and returns the
          unsigned transactions: an exact-amount approve only if the allowance is short, then the router swap. It sends
          nothing and needs no key. {mono("warnings")} flags an unlimited approval, a recipient other than the sender, and a
          trend spread on your side.
        </P>
        <CodeBlock lang="ts" code={`const plan = await poincare.swap.plan("0xYourWallet", "sell", "0.2", { slippageBps: 50 });
// plan.quote.amountOut, plan.minOut, plan.deadline, plan.warnings
for (const tx of plan.transactions) await wallet.sendTransaction(tx);   // in order, before the deadline`} />
        <H2>Liquidity</H2>
        <P>
          Read a position, and build deposits and withdrawals with real minimums from the live reserves. Give a deposit one
          side; the other is sized from the pool's ratio exactly as the hook sizes it. Approvals are exact and only where short.
        </P>
        <CodeBlock lang="ts" code={`const pos = await poincare.lp.position("0xYourWallet");
// { shares, sharePct, usdc, weth, valueUsdc, price, ... }

const add = await poincare.lp.planAdd("0xYourWallet", { usdc: "1000" });    // or { weth: "0.5" }
const rm  = await poincare.lp.planRemove("0xYourWallet", { percent: 50 });  // or { shares }
// add.transactions: [approve USDC?, approve WETH?, addLiquidity]; rm.transactions: [removeLiquidity]`} />
        <H2>Open a DCA order</H2>
        <P>{mono("create")} approves exactly the budget (never an unlimited allowance) and resolves to the order id.</P>
        <CodeBlock lang="ts" code={`import { createPoincareClient, recurringOrder, twapOrder } from "@poincaretrade/sdk";

const poincare = createPoincareClient({ walletClient });

// 100 USDC of WETH every hour, 10 times, never paying the trend spread
const id = await poincare.dca.create(
  recurringOrder({ side: "buy", amountPerBuy: "100", frequency: "1h", count: 10, protection: "spread-guard" }),
);

// 2 WETH sold evenly over 4 hours, with a floor
await poincare.dca.create(twapOrder({ side: "sell", total: "2", durationSec: 14_400, limitPrice: "2200" }));

// every field by hand
await poincare.dca.create({ side: "buy", amount: "1000", slices: 6, interval: 3600, maxSpreadBps: 25, pauseOnTrend: true });`} />
        <H2>Follow and manage it</H2>
        <CodeBlock lang="ts" code={`const o = await poincare.dca.order(id);      // filled, remaining, refunded, amountOut, paused, ...
const next = await poincare.dca.preview(id); // { status, amountIn, quoteOut, minOut, spreadBps, nextSlotAt }

await poincare.dca.pause(id);
await poincare.dca.edit(id, { slices: 12, interval: 1800, limitPrice: null });  // re-plan what is left
await poincare.dca.resume(id);
await poincare.dca.cancel(id);`} />
        <H2>Sign elsewhere</H2>
        <P>Every write also exists unsigned under {mono("dca.build")}, as {mono("{ to, data, value, gas, description }")}, ready for a browser wallet, a multisig or an agent.</P>
        <CodeBlock lang="ts" code={`const txs  = await poincare.dca.build.create(owner, input);  // [approve (if needed), createOrder]
const tx   = poincare.dca.build.pause(id);                   // also execute, cancel, closeExpired, resume
const edit = await poincare.dca.build.edit(id, { slices: 8 });`} />
        <Callout kind="warning" title="Gas and RPC lag">Every built transaction carries an explicit gas limit: testnet estimation mis-simulates calls through the hook. After a transaction, the client pins its next allowance read to that block, so a lagging public RPC replica cannot make it skip an approval.</Callout>
        <H2>Reference</H2>
        <Table head={["Export", "What it is"]} rows={[
          [mono("createPoincareClient"), "regime, watchRegime, history, quote, poolKey, swap.plan, lp.{position, planAdd, planRemove}, and dca.{order, ordersOf, openOrderIds, preview, create, execute, pause, resume, edit, cancel, closeExpired, build.*}"],
          [mono("planSwap · readPoolKey · minOutFor"), "Unsigned swaps; the pool key read from the hook; the slippage floor"],
          [mono("readPosition · planAddLiquidity · planRemoveLiquidity"), "LP position and unsigned deposits and withdrawals"],
          [mono("depositTaken · withdrawalOut"), "Offline mirror of what the hook takes on a deposit and returns on a withdrawal"],
          [mono("recurringOrder · twapOrder"), "Plan builders; FREQUENCIES 5m 15m 1h 4h 1d 1w; PROTECTIONS spread-guard · trend-pause · always"],
          [mono("buildOrderParams · buildEditParams"), "Validate like createOrder / editOrder; throw DcaParamError with the contract's reason"],
          [mono("planSlice · planSliceQuoted · sliceAmount · slotInfo"), "Offline mirror of the contract's slice rules; planSliceQuoted also checks the limit price"],
          [mono("spentOf · progressOf · statusOf"), "Order helpers; DCA_STATUS_TEXT explains every status"],
          [mono("readRegime · diffRegime · trendOnsets"), "Lower-level regime reads and event diffing"],
          [mono("build*Tx · sendTx · DCA_GAS"), "Unsigned transactions with explicit gas, and a sender that fails loudly on a revert"],
          [mono("hookAbi · lensAbi · dcaAbi · erc20Abi · routerAbi · liquidityAbi"), "Typed ABIs for the contracts the SDK calls"],
          [mono("UNICHAIN_SEPOLIA · withDca"), "The live deployment, and a helper to point at another PoincareDCA"],
        ]} />
      </>
    ),
  },
  {
    slug: "mcp",
    group: "Build",
    title: "MCP server",
    lede: "Give Claude, or any MCP client, the regime, quotes and DCA orders as tools. It reads and returns unsigned transactions; nothing is sent unless you add a key and the agent calls a tool with send: true.",
    keywords: "claude agent tools model context protocol desktop code",
    body: () => (
      <>
        <H2>Install</H2>
        <CodeTabs tabs={[
          { label: "Claude Code", lang: "sh", code: "claude mcp add poincare -- npx -y @poincaretrade/mcp" },
          { label: "Claude Desktop", lang: "json", code: `{
  "mcpServers": {
    "poincare": {
      "command": "npx",
      "args": ["-y", "@poincaretrade/mcp"],
      "env": { "POINCARE_RPC_URL": "https://sepolia.unichain.org" }
    }
  }
}` },
        ]} />
        <H2>Add the Claude skill</H2>
        <P>
          The server gives Claude the tools; the Poincaré skill teaches it how to use them: which tool to call first, how to
          read the regime, how to map “hourly for a day” to an order, and to stop and ask before anything is sent.
        </P>
        <CodeBlock lang="sh" code={SKILL_INSTALL} />
        <P>
          A ready-to-paste demo prompt that installs both and takes Claude through the regime, a quote and a DCA plan is on{" "}
          <DocLink to="claude">Use Poincaré from Claude</DocLink>, along with installing the skill from the npm package.
        </P>
        <H2>Configuration</H2>
        <Table head={["Variable", "Meaning"]} rows={[
          [mono("POINCARE_RPC_URL"), "RPC endpoint (default: the public Unichain Sepolia RPC)"],
          [mono("POINCARE_DCA_ADDRESS"), "Overrides the live PoincareDCA"],
          [mono("POINCARE_PRIVATE_KEY"), "Optional. With it, write tools called with send: true broadcast from this key, and owner-only tools refuse orders it does not own"],
        ]} />
        <Callout kind="warning" title="Delegating a key">Only give the server a testnet key you are comfortable letting an agent use. Without one, every write comes back unsigned for you to review.</Callout>
        <H2>Tools</H2>
        <Table head={["Tool", "Does", "Writes"]} rows={([
          ["get_regime", "Trend, evidence and who pays, as one plain-English line plus the data", "–"],
          ["get_regime_history", "Detector samples and trend onsets over recent blocks", "–"],
          ["wait_for_regime_change", "Waits until a trend starts, ends or flips, or the spread engages", "–"],
          ["quote", "Exact-input quote with this side's spread and fee", "–"],
          ["swap_build", "Unsigned swap: exact approve if short, router swap with a minimum-received floor", "unsigned only"],
          ["get_position", "An LP's shares, pool share and what they redeem for now", "–"],
          ["lp_add_build · lp_remove_build", "Unsigned deposit at the pool's ratio, or withdrawal by percent or shares, with real minimums", "unsigned only"],
          ["dca_plan_order", "Validates an order like the contract, limit price included; says what its first fill would do now", "–"],
          ["dca_create_order", "Approve + createOrder", "yes"],
          ["dca_get_order · dca_list_orders · dca_preview_slice", "Order state and the contract's verdict on the next fill", "–"],
          ["dca_pause_order · dca_resume_order · dca_edit_order", "Owner controls; edit re-plans what is left", "yes"],
          ["dca_execute_slice · dca_cancel_order · dca_close_expired", "Fill now (refused unless ready), cancel, refund after the deadline", "yes"],
        ] as const).map(([a, b, c]) => [mono(a), b, c])} />
        <H2>Strategy prompts</H2>
        <P>Each sets up one strategy as the right sequence of tools, with the safety rules built in. In Claude they appear in the prompt menu.</P>
        <Table head={["Prompt", "Does"]} rows={([
          ["spread_aware_dca", "Buy over time without ever paying the trend spread"],
          ["lp_guard", "Watch the pool for an LP and say when trimming is worth it"],
          ["limit_buy", "Buy only at or below your price, checked every 6 hours"],
          ["patient_swap", "Check the spread, wait out a trend if needed, then build the swap"],
        ] as const).map(([a, b]) => [mono(a), b])} />
        <H2>Try asking</H2>
        <Ul>
          <li>“Is the Poincaré pool trending right now, and which side pays?”</li>
          <li>“Sell 0.5 WETH, but not while sellers pay the trend spread. Build the transaction when it's clear.”</li>
          <li>“How much is my LP position worth?”</li>
          <li>“Plan a DCA that buys 500 USDC of WETH over a day without ever paying the trend spread.”</li>
          <li>“Wait for the next trend onset, then tell me the spread.”</li>
          <li>“Pause my DCA order 4 and stretch what is left over the next 12 hours.”</li>
        </Ul>
      </>
    ),
  },
  {
    slug: "http-api",
    group: "Build",
    title: "HTTP API",
    lede: "Stateless JSON over HTTPS. Every answer is read from the chain at request time; every write comes back as unsigned transactions for your own wallet. The API never holds keys or funds.",
    keywords: "rest endpoints curl json routes status codes",
    body: () => (
      <>
        <H2>Base URL</H2>
        <CodeBlock lang="text" code={API_BASE} />
        <P>No authentication. Bigints are decimal strings. CORS is open for GET and POST.</P>
        <H2>Endpoints</H2>
        <Table head={["Method", "Path", "Returns"]} rows={([
          ["GET", "/health", "Chain, latest block, the PoincareDCA address"],
          ["GET", "/regime", "The regime and a one-line summary"],
          ["GET", "/regime/history?blocks=3000", "Detector samples and trend onsets (100 to 20,000 blocks)"],
          ["GET", "/quote?side=buy&amount=100", "Exact-input quote with spread and fee"],
          ["GET", "/swap/build?owner=0x…&side=sell&amount=2", "Unsigned exact approve (if short) + router swap with a minimum-received floor"],
          ["GET", "/lp/position?owner=0x…", "LP shares, pool share and what they redeem for"],
          ["GET", "/lp/add/build?owner=0x…&usdc=100", "Unsigned deposit at the pool's ratio (give usdc or weth), real minimums"],
          ["GET", "/lp/remove/build?owner=0x…&percent=50", "Unsigned withdrawal by percent or shares, real minimums"],
          ["GET", "/dca/orders?owner=0x…", "An address's orders, each with spent, progress and next-fill status"],
          ["GET", "/dca/orders/:id", "One order and the contract's verdict on its next fill"],
          ["POST", "/dca/plan", "Validates an order and previews its first fill"],
          ["POST", "/dca/tx/create", "Unsigned approve + createOrder"],
          ["POST", "/dca/tx/pause · /resume", "Unsigned tx; 409 if already in that state"],
          ["POST", "/dca/tx/edit", "Unsigned editOrder for the remaining budget"],
          ["POST", "/dca/tx/execute", "Unsigned executeSlice; 409 while the fill would be held"],
          ["POST", "/dca/tx/cancel · /close-expired", "Unsigned tx; 409 if closed or not yet expired"],
        ] as const).map(([m, p, r]) => [mono(m), mono(p), r])} />
        <H2>Request bodies</H2>
        <Table head={["Route", "Fields"]} rows={[
          [mono("/dca/plan · /dca/tx/create"), <>{mono("side")}, {mono("amount")} (decimal string), {mono("slices")}, {mono("intervalSec")}; optional {mono("startTime")}, {mono("deadline")}, {mono("maxSpreadBps")}, {mono("pauseOnTrend")}, {mono("catchUp")}, {mono("maxSlippageBps")}, {mono("limitPrice")}, {mono("recipient")}; create also takes {mono("owner")}</>],
          [mono("/dca/tx/edit"), <>{mono("id")}; optional {mono("slices")}, {mono("intervalSec")}, {mono("durationSec")}, {mono("deadline")}, {mono("maxSpreadBps")}, {mono("pauseOnTrend")}, {mono("catchUp")}, {mono("maxSlippageBps")}, {mono("limitPrice")} ({mono("null")} removes it)</>],
          [mono("other /dca/tx/*"), mono("{ id }")],
        ]} />
        <H2>Example</H2>
        <CodeBlock lang="sh" code={`curl -X POST ${API_BASE}/dca/tx/create -H 'content-type: application/json' -d '{
  "owner": "0xYourAddress", "side": "sell", "amount": "1", "slices": 4, "intervalSec": 3600, "maxSpreadBps": 0
}'
# { "owner": "0x…", "transactions": [ { "to", "data", "value", "gas", "description" }, … ] }`} />
        <H2>Errors</H2>
        <Table head={["Status", "When"]} rows={([
          ["400", "Bad input. Invalid orders add reason, the contract's own (e.g. \"deadline\", \"interval\")"],
          ["404", "No such order or route"],
          ["409", "The action would revert now: held fill, closed order, not yet expired, already paused"],
          ["502", "The upstream RPC failed; retry"],
          ["503", "The DCA contract is not configured on this deployment"],
        ] as const).map(([a, b]) => [mono(a), b])} />
      </>
    ),
  },
  {
    slug: "keeper",
    group: "Build",
    title: "Keeper & indexed data",
    lede: "A keeper fills the slices the contract says are due. The hosted one also indexes every DCA event into a database, which the app reads first.",
    keywords: "keeper cron supabase index database dca_orders dca_fills",
    body: () => (
      <>
        <H2>What a keeper can do</H2>
        <P>
          Any allowlisted address may call {mono("executeSlice")} when the verdict is ready, and {mono("closeExpired")} after a
          deadline. Nothing else: no withdrawals, no edits, and the contract re-checks every rule in the fill. Orders never
          depend on one keeper, because owners can fill their own slices.
        </P>
        <CodeBlock lang="ts" code={`import { makeKeeper } from "@poincaretrade/api";

const pass = makeKeeper({ dcaAddress, privateKey: process.env.KEEPER_PRIVATE_KEY!, maxTx: 20 });
const run = await pass();
// { checked, executed: [{ id, amountIn, spreadBps }], refunded, held: { "spread-too-high": 2 }, deferred }`} />
        <P>The contract owner adds or removes keepers with {mono("setKeeper(address, bool)")}.</P>
        <H2>Indexed data</H2>
        <P>
          Public RPCs serve at most 1,000 blocks per log query, so history comes from an index: after each keeper pass the
          hosted {mono("dca-keeper")} function reads every PoincareDCA event since its cursor and writes two public, read-only
          tables.
        </P>
        <Table head={["Table", "One row per", "Main columns"]} rows={[
          [mono("dca_orders"), "Order (latest state)", "order_id, owner, side, status (open · completed · refunded · cancelled), paused, amount_in, spent, refunded, amount_out, fills, slices"],
          [mono("dca_fills"), "Executed slice", "order_id, owner, side, amount_in, amount_out, price, spread_bps, ts, tx_hash"],
        ]} />
        <Callout kind="tip" title="Read order">Read the tables first; ask the chain only for open orders' live verdict and for the newest blocks the index has not reached. That is what the app does.</Callout>
        <P>Running it yourself: see <A href={`${REPO}/blob/main/DCA.md`}>DCA.md</A> for the edge functions, secrets and the pg_cron schedule.</P>
      </>
    ),
  },

  // ------------------------------------------------------------------ Reference
  {
    slug: "contracts",
    group: "Reference",
    title: "Contracts & events",
    lede: "Every address on Unichain Sepolia, and the events PoincareDCA emits.",
    keywords: "addresses explorer abi events hook lens router usdc weth",
    body: () => (
      <>
        <H2>Addresses</H2>
        <Table head={["Contract", "Address (chain 1301)"]} rows={([
          ["Hook", CONTRACTS.hook],
          ["Lens (quotes)", CONTRACTS.lens],
          ["PoincareDCA", CONTRACTS.dca],
          ["v4 router", CONTRACTS.router],
          ["USDC (currency0)", CONTRACTS.usdc],
          ["WETH (currency1)", CONTRACTS.weth],
        ] as const).map(([k, v]) => [k, (
          <a key={k} href={`${EXPLORER}/address/${v}`} target="_blank" rel="noreferrer" className="link-quiet inline-flex items-center gap-1" style={{ fontFamily: "var(--font-mono)", fontSize: 13, overflowWrap: "anywhere" }} translate="no">
            {v} <Icon name="external" size={11} aria-hidden="true" />
          </a>
        )])} />
        <H2>PoincareDCA events</H2>
        <Table head={["Event", "Fields"]} rows={([
          ["OrderCreated", "id, owner, zeroForOne, amountIn, slices, interval, startTime, deadline"],
          ["SliceExecuted", "id, slot, amountIn, amountOut, spreadBps, filled, remaining"],
          ["OrderPaused · OrderResumed", "id"],
          ["OrderEdited", "id, slices, interval, startTime, deadline"],
          ["OrderCancelled · OrderExpired", "id, refunded"],
          ["OrderFilled", "id, amountOut"],
          ["KeeperSet", "keeper, allowed"],
        ] as const).map(([a, b]) => [mono(a), b])} />
        <P>Typed ABIs ship in the SDK ({mono("dcaAbi")}, {mono("hookAbi")}, {mono("lensAbi")}). Sources and tests: <A href={REPO}>GitHub</A>.</P>
      </>
    ),
  },
  {
    slug: "safety",
    group: "Reference",
    title: "Safety & limits",
    lede: "What is guaranteed, what is not, and what we learned running it live.",
    keywords: "security audit risks limits testnet",
    body: () => (
      <>
        <Ul>
          <li><B>Testnet, research preview.</B> PoincareDCA is unaudited periphery code. The hook and the Lens it reads were reviewed (SFS-Labs, Olympix). The next versions of the DCA and the hook add protections that neither review covers; see <DocLink to="security">Security</DocLink>.</li>
          <li><B>Funds stay yours.</B> No admin withdrawal exists. Only an order's owner can pause, edit or cancel it; refunds always go to the owner; fills go to the recipient.</li>
          <li><B>Exact approvals.</B> The SDK approves exactly the order budget, never an unlimited allowance.</li>
          <li><B>Explicit gas.</B> Every transaction the SDK builds carries a gas limit; do not rely on estimation for calls through the hook.</li>
          <li><B>Public RPCs lag.</B> Reads can come from a replica a block or two behind. After a transaction, pin decision-making reads to its block, or use your own RPC.</li>
          <li><B>Quotes are for this block.</B> A spread can engage between a quote and a swap that lands later; the router's slippage bound then reverts it.</li>
          <li><B>The deadline is exact.</B> A slice that lands one second late reverts as expired, and the rest is refunded instead.</li>
        </Ul>
        <Callout kind="note" title="Tested live">Every order of the live Unichain Sepolia run was audited against the chain's events: filled plus refunded equals deposited on all of them. Details in <A href={`${REPO}/blob/main/DCA.md`}>DCA.md</A>.</Callout>
      </>
    ),
  },
];

export const GROUPS = [...new Set(PAGES.map((p) => p.group))];
export const pageBySlug = (slug?: string) => PAGES.find((p) => p.slug === slug) ?? PAGES[0];
