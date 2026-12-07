import type { ReactNode } from "react";
import { A, B, Callout, CardGrid, DocLink, H2, P, SiteLink, Table, Ul } from "./ui";
import { REPO } from "./links";
import { ArbBarsIllustration, CompareIllustration, GuaranteesIllustration, IdeaIllustration, SidesIllustration } from "./understandFigures";

/**
 * "Understand Poincaré": what the platform does and why it can be trusted, for a reader who has
 * never seen it. These pages stay at the level of the idea: they say what happens, not how the
 * trend logic or the pricing is computed.
 */

type Page = { slug: string; group: string; title: string; lede: string; keywords?: string; body: () => ReactNode };
const GROUP = "Understand Poincaré";

/** Pages that used to exist, and where their old links now go. */
export const UNDERSTAND_MOVED: Record<string, string> = {
  detector: "how-it-works",
  pricing: "how-it-works",
  "swap-lifecycle": "how-it-works",
  "design-choices": "trust",
};

export const UNDERSTAND_PAGES: Page[] = [
  // ------------------------------------------------------------------------------------------
  {
    slug: "how-it-works",
    group: GROUP,
    title: "How Poincaré works",
    lede: "Poincaré is a Uniswap v4 pool that can tell when the market is trending. While a trend lasts, trades that push with it pay a small extra charge, and the people who supplied the pool's liquidity keep it. Everyone else trades at the normal price.",
    keywords: "explain overview lvr problem idea beginner what is poincare introduction trend spread",
    body: () => (
      <>
        <H2>The problem: liquidity providers lose money in trends</H2>
        <P>
          A liquidity pool holds two tokens, say USDC and WETH, and lets anyone swap one for the other. The people who
          deposit those tokens are <B>liquidity providers</B> (LPs), and they earn a fee on every swap.
        </P>
        <P>
          A pool sets its price from its own balances. When the price moves on other exchanges, the pool is briefly
          behind, and <B>arbitrageurs</B> trade against it until it catches up. Each of those trades takes a little value
          from the LPs.
        </P>
        <Callout kind="note" title="An example">
          WETH goes from $3,000 to $3,300 over an hour, in small steps. At every step the pool is a little behind, and
          at every step someone buys the cheap WETH from it. The LPs end the hour worse off than if they had simply held
          their tokens, and the difference went to the arbitrageurs.
        </Callout>
        <P>
          A choppy market that goes nowhere costs LPs very little. A market that <B>keeps moving one way</B> is what
          drains them. A normal pool cannot tell the two apart, so it treats every trade the same.
        </P>

        <H2>The idea</H2>
        <P>
          Poincaré watches its own market. When our logic confirms that a real trend is under way, the trades that push
          with it pay a spread, and that spread stays with the LPs. When the trend is over, the spread goes away.
        </P>
        <IdeaIllustration />

        <H2>Who pays, and when</H2>
        <SidesIllustration />
        <Ul>
          <li><B>In a calm market</B>, everyone pays the plain price.</li>
          <li><B>In a confirmed trend</B>, only the side pushing with it pays the spread. The other side pays the plain price, never more.</li>
          <li><B>The spread is capped at 5%</B> and is always shown before you swap.</li>
        </Ul>

        <H2>The same trend, in two pools</H2>
        <CompareIllustration />
        <P>
          Poincaré does not remove market risk. LPs still hold both tokens and still feel real price moves. What it
          reduces is the part that is avoidable: the value that trend-following trades take.
        </P>

        <H2>What it means for you</H2>
        <Table head={["You are", "What changes"]} rows={[
          ["A trader", "The app shows whether your side pays a spread before you confirm. If you are in no hurry, a spread-aware DCA order can wait it out for you."],
          ["A liquidity provider", "In trends, the spread is added to the pool you are in. There is nothing to claim and no price range to manage."],
          ["A builder or an agent", "The SDK, MCP server and HTTP API tell you the pool's state in plain terms: calm, building or trending, and who pays."],
        ]} />

        <H2>See it live</H2>
        <Ul>
          <li><SiteLink to="/app?tab=trade">Trade</SiteLink> shows which side pays a spread right now. No wallet is needed to look.</li>
          <li><SiteLink to="/app?tab=analytics">Analytics</SiteLink> shows the pool's state and how much it has kept for LPs.</li>
          <li><SiteLink to="/app?tab=pool">Pool</SiteLink> shows the liquidity and what LPs have earned.</li>
        </Ul>
        <P>It is live on Unichain Sepolia, a test network, so the tokens have no value. Addresses are on the <DocLink to="contracts">Contracts</DocLink> page.</P>

        <H2>Read next</H2>
        <CardGrid items={[
          { to: "trust", title: "Why you can trust it", body: "No owner, no oracle, a hard cap, and two independent reviews.", icon: "shield" },
          { to: "regime", title: "The pool's state", body: "Calm, building or trending, and how to read it in code.", icon: "wave" },
          { to: "dca-orders", title: "Spread-aware DCA", body: "Orders that wait out the spread and still finish on time.", icon: "layers" },
          { to: "alerts", title: "Regime alerts", body: "Get a message when a trend starts or ends.", icon: "gauge" },
        ]} />
      </>
    ),
  },

  // ------------------------------------------------------------------------------------------
  {
    slug: "trust",
    group: GROUP,
    title: "Why you can trust it",
    lede: "Poincaré has no owner and no outside price feed, its settings are fixed for good, and its spread is capped. Two independent security reviews have looked at it, and four years of back-tests support it. Here is what holds, and the limits that still apply.",
    keywords: "trust safety guarantees no owner immutable oracle cap reviews audit evidence backtest limits",
    body: () => (
      <>
        <H2>What always holds</H2>
        <GuaranteesIllustration />
        <Ul>
          <li><B>Nobody can change the rules.</B> There is no admin, no upgrade and no fee switch. What was deployed is what runs.</li>
          <li><B>No outside feed to trust.</B> The pool works only from its own market, so there is no oracle to fail or to be bribed.</li>
          <li><B>Faking a trend does not pay.</B> Moving the real price costs money, and the side that is not charged only ever gets the plain price, so there is no prize to collect.</li>
          <li><B>Quotes match swaps.</B> The quote you see is worked out by the same code the swap uses.</li>
        </Ul>

        <H2>The evidence</H2>
        <P>These are back-tests on historical prices, not live trading results.</P>
        <ArbBarsIllustration />
        <Table head={["Study", "Result"]} rows={[
          ["Four years of real ETH/USDC, a $2M position", "LPs finish $185,167 ahead of a normal 30 bps pool, and ahead in each of the four years. Arbitrageurs take 32% less."],
          ["Twelve months, against a volatility fee that costs traders the same", "Poincaré keeps 45% more value for LPs."],
        ]} />

        <H2>Reviews</H2>
        <Ul>
          <li><B>Olympix</B>, sponsored by the Uniswap Foundation Security Fund: nine findings, none high, all fixed.</li>
          <li><B>SFS-Labs</B>, an independent scoped review: no critical, high or medium issues; the low findings fixed.</li>
        </Ul>
        <P>Neither is a full audit. The contracts are open source on <A href={REPO}>GitHub</A>.</P>

        <H2>Limits you should know</H2>
        <Ul>
          <li><B>Testnet only.</B> Nothing here holds real funds yet, and activity on the live pool is a demonstration.</li>
          <li><B>The DCA contract has not been reviewed yet.</B> The pool itself and its quoting contract were.</li>
          <li><B>Liquidity is full-range.</B> It is simpler to hold, but less capital-efficient than a concentrated position.</li>
          <li><B>Back-tests are not promises.</B> Real markets can behave differently from history.</li>
        </Ul>

        <H2>Go deeper</H2>
        <CardGrid items={[
          { to: "how-it-works", title: "How Poincaré works", body: "The problem, the idea, and who pays.", icon: "spark" },
          { to: "safety", title: "Safety", body: "What the tools can and cannot do with your funds.", icon: "shield" },
          { to: "contracts", title: "Contracts", body: "Addresses on Unichain Sepolia.", icon: "lock" },
          { to: "regime", title: "The pool's state", body: "Read it from the SDK, the API or an agent.", icon: "wave" },
        ]} />
      </>
    ),
  },
];
