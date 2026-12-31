import type { ReactNode } from "react";
import { A, B, Callout, CardGrid, DocLink, H2, P, SiteLink, Table, Ul } from "./ui";
import { REPO, repoFile } from "./links";
import { SECURITY_PAGE } from "./securityPage";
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
        <P>Contract addresses are on the <DocLink to="contracts">Contracts</DocLink> page.</P>

        <H2>Read next</H2>
        <CardGrid items={[
          { to: "trust", title: "Why you can trust it", body: "Fixed pricing rules, no oracle, a hard cap, and two independent reviews.", icon: "shield" },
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
    lede: "Poincaré uses no outside price feed, its pricing rules are fixed for good, its spread is capped, and nobody else can move your deposit. Two independent security reviews have looked at it, and four years of back-tests support it. Here is what holds, and the limits that still apply.",
    keywords: "trust safety guarantees owner admin pause protocol fee immutable oracle cap reviews audit evidence backtest limits",
    body: () => (
      <>
        <H2>What always holds</H2>
        <GuaranteesIllustration />
        <Ul>
          <li><B>The pricing rules are fixed.</B> The code cannot be upgraded, and nobody can change the pool's fee settings or how the spread is worked out.</li>
          <li><B>Your deposit stays yours.</B> Nobody can move it, and withdrawals cannot be paused.</li>
          <li><B>No outside feed to trust.</B> The pool works only from its own market, so there is no oracle to fail or to be bribed.</li>
          <li><B>Faking a trend does not pay.</B> Moving the real price costs money, and the side that is not charged only ever gets the plain price, so there is no prize to collect.</li>
          <li><B>Quotes match swaps.</B> The quote you see is worked out by the same code the swap uses.</li>
        </Ul>

        <H2>The evidence</H2>
        <P>These are back-tests on historical prices, not live trading results. <DocLink to="results">How results are measured</DocLink> explains the data, the pools compared and the limits of each study.</P>
        <ArbBarsIllustration />
        <Table head={["Study", "Result"]} rows={[
          ["Four years of real ETH/USDC, a $2M position", "LPs finish $185,167 ahead of a normal 30 bps pool, and ahead in each of the four years. Arbitrageurs take 32% less."],
          ["Twelve months, against a volatility fee that costs traders the same", "Poincaré keeps 45% more value for LPs."],
        ]} />

        <H2>Reviews</H2>
        <Ul>
          <li><B>Olympix</B> pre-audit scan, sponsored by the Uniswap Foundation Security Fund: nine findings, none high, all fixed.</li>
          <li><B>SFS-Labs</B>, an independent scoped review: no critical, high or medium issues; the low findings fixed.</li>
        </Ul>
        <P>Everything added since, including DCA and launch pools, is covered by unit, fuzz, invariant and attack-simulation tests. What each review covered, what was added after, and the full findings: <DocLink to="security">Security</DocLink>. The contracts are open source on <A href={REPO}>GitHub</A>.</P>

        <H2>Limits you should know</H2>
        <Ul>
          <li><B>We keep a few controls.</B> A multisig sets our share of what traders already pay: on Base, one sixth of the trading fee and 0.3% of the spread, never more than 25% of either. It never adds to a trader's cost. Changes wait through a public delay. The multisig can also pause swaps and new deposits at once in an emergency; turning them back on waits through the delay. Orders over time also pay us 0.10% of each fill, a ceiling fixed in the contract.</li>
          <li><B>Liquidity is full-range.</B> It is simpler to hold, but less capital-efficient than a concentrated position.</li>
          <li><B>Back-tests are not promises.</B> Real markets can behave differently from history.</li>
        </Ul>

        <H2>Go deeper</H2>
        <CardGrid items={[
          { to: "results", title: "How results are measured", body: "The data, the comparisons and the limits behind every figure.", icon: "gauge" },
          { to: "how-it-works", title: "How Poincaré works", body: "The problem, the idea, and who pays.", icon: "spark" },
          { to: "safety", title: "Safety", body: "What the tools can and cannot do with your funds.", icon: "shield" },
          { to: "contracts", title: "Contracts", body: "Every deployed address.", icon: "lock" },
        ]} />
      </>
    ),
  },

  // ------------------------------------------------------------------------------------------
  {
    slug: "results",
    group: GROUP,
    title: "How results are measured",
    lede: "Every figure we publish comes from one of three studies: an on-chain replay through the deployed pool, a four-year backtest, and a twelve-month backtest against a fee that costs traders the same. Here is how each one works and where it stops.",
    keywords: "results backtest back-test method methodology replay evidence data comparison lp value limits",
    body: () => (
      <>
        <Callout kind="note" title="Not live trading">None of these is a record of trading with real funds.</Callout>

        <H2>1. The on-chain replay</H2>
        <P>After the contract was deployed on 26 October 2026, we replayed real Binance ETH/USDC prices from October 2022 to November 2026, one step per day, as real swaps through the deployed contract and the canonical Uniswap v4 pool manager. This is what the <SiteLink to="/app?tab=analytics">Analytics</SiteLink> page shows, and why its chart starts in 2022: each replayed trade carries the date of the price it reproduces.</P>
        <P>"Extra earned by LPs" adds up the spread the pool charged trades that pushed with a trend. A plain Uniswap pool charges no such spread, so it is income on top of the normal fees.</P>
        <Table head={["As of 10 December 2026", ""]} rows={[
          ["Swaps", "1,490"],
          ["Volume", "$48.5M"],
          ["Extra earned by LPs", "$502,364"],
          ["Volume that paid extra", "22.9%"],
        ]} />
        <Ul>
          <li><B>Replay amounts.</B> The dollar amounts of the on-chain replay are not real money.</li>
          <li><B>The replay places the trades.</B> It makes up 99.6% of the volume; real traders would choose when and where to trade.</li>
          <li><B>No side-by-side pool.</B> This counts what the pool charged. The two backtests below make the comparison.</li>
        </Ul>

        <H2>2. Four years of ETH/USDC</H2>
        <P><B>The question:</B> over four years of real prices, is an LP position worth more in Poincaré than in an ordinary Uniswap pool?</P>
        <Ul>
          <li><B>Data:</B> Binance ETH/USDC four-hour closes, September 2022 to September 2026, 7,776 bars.</li>
          <li><B>Pools:</B> the same $2,000,000 position in an ordinary 0.05% pool, an ordinary 0.30% pool, and Poincaré with its deployed settings.</li>
          <li><B>Each bar:</B> one ordinary trader places the same trade in every pool, and trades less where it costs more. Then an arbitrageur brings each pool back to the market price whenever that pays after the pool's charges.</li>
          <li><B>Score:</B> each position is valued at the market price at the end. That one number nets fees, spread kept, arbitrage losses and the effect of holding the assets.</li>
          <li><B>Fairness:</B> identical prices and orders in every pool, each year also run on its own from a fresh start, and settings compared only at the same average cost to traders.</li>
        </Ul>
        <Table head={["Pool", "LP value at the end", "Taken by arbitrageurs", "vs 0.30% pool"]} rows={[
          ["Ordinary pool, 0.05%", "$2,783,380", "$473,696", "−3.09%"],
          ["Ordinary pool, 0.30%", "$2,872,414", "$387,110", "—"],
          ["Poincaré", "$3,057,581", "$264,835", "+6.44%"],
        ]} />
        <P>Poincaré is also ahead in each of the four years when they are run separately.</P>

        <H2>3. Twelve months, at the same cost to traders</H2>
        <P><B>The question:</B> any extra charge cuts what arbitrageurs take. If Poincaré and a conventional fee cost traders the same, which leaves LPs better off?</P>
        <Ul>
          <li><B>Data:</B> Binance ETH/USDC four-hour closes, September 2025 to September 2026.</li>
          <li><B>Where it runs:</B> on the real Uniswap v4 contracts, with the actual hook, so every trade is a real swap.</li>
          <li><B>The rival:</B> a fee that rises with volatility and is charged on every trade, sized so traders pay the same as in Poincaré ($4,535 against $4,529).</li>
          <li><B>Out-of-sample:</B> the trend sensitivity was set on the first six months only, and the second six months are reported separately. Two later settings came from the four-year study, which overlaps this year.</li>
        </Ul>
        <Table head={["", "Poincaré", "Volatility fee"]} rows={[
          ["LP value gained vs a plain pool", "+$34,032", "+$23,401"],
          ["Arbitrage reduced vs a plain pool", "4.67%", "5.66%"],
        ]} />
        <P>At the same cost to traders, Poincaré keeps 45% more value for LPs. The volatility fee cuts raw arbitrage slightly more, because it charges every trade. Poincaré charges only the trades taking value from LPs.</P>

        <H2>Limits</H2>
        <Ul>
          <li><B>Four-hour bars, not blocks.</B> The contract updates every block; the backtests are coarser.</li>
          <li><B>How much traders react to the fee is assumed</B> from research, not yet fitted to live users.</li>
          <li><B>One pair.</B> Every study uses ETH/USDC.</li>
          <li><B>History is not a forecast.</B> Not investment advice.</li>
        </Ul>
        <P>The full write-up, with year-by-year figures and the commands to reproduce each study, is <A href={repoFile("BACKTESTING.md")}>BACKTESTING.md</A> on GitHub.</P>
      </>
    ),
  },

  // ------------------------------------------------------------------------------------------
  { ...SECURITY_PAGE, group: GROUP },
];
