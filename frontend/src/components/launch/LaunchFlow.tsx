import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { isAddress, type Address } from "viem";
import { DepositTicket } from "@/components/launch/LiquidityTickets";
import { CopyAddress } from "@/components/launch/CopyAddress";
import { Icon } from "@/components/ui/Icon";
import { Seg } from "@/components/ui/Panel";
import { Skel } from "@/components/ui/Skeleton";
import { TokenIcon } from "@/components/ui/TokenIcon";
import { TxSteps } from "@/components/ui/TxSteps";
import { CHAIN_NAME, ERC20_ABI, hasLaunchFactory } from "@/config/contracts";
import { X_PROFILE } from "@/config/links";
import { useLaunchLiquidity } from "@/hooks/useLaunchLiquidity";
import { cleanSymbol, type LaunchToken, type useLaunchPools } from "@/hooks/useLaunchPools";
import { useParam, useUrlParams } from "@/hooks/useParam";
import { pairPath, sameAddress } from "@/lib/launch";

/**
 * Launch a token, for its team. Poincaré lists a token before a pool can open, and the page says so:
 * paste the address, ask for the listing, then open the pool yourself. The address is in the URL, so
 * a team can be sent straight back to its own launch.
 */
export function LaunchFlow({ data }: { data: ReturnType<typeof useLaunchPools> }) {
  const [params, write] = useUrlParams();
  const typed = params.get("token") ?? "";
  const address = isAddress(typed, { strict: false }) ? typed : undefined;
  const found = useToken(address);
  const token = data.loading ? undefined : data.tokens.find((t) => sameAddress(t.address, address));
  const step = token ? 3 : found.token || found.failed ? 2 : 1;

  return (
    <div className="screen"><div className="screen-main">
      <header className="screen-head">
        {hasLaunchFactory && <Link to="/app?tab=launch" className="back-link"><Icon name="arrowRight" size={14} aria-hidden="true" /> All tokens</Link>}
        <h2>Launch a token</h2>
        <p>You bring the token, we check it, and you open its pool. From then on anyone can trade it here.</p>
      </header>
      {!hasLaunchFactory && (
        <p role="note" className="launch-note"><b>Pools are not open on {CHAIN_NAME} yet.</b> You can already ask for a listing, so your token is ready on opening day.</p>
      )}
      <ol className="launch-steps">
        <Step n={1} now={step} title="Your token">
          <label htmlFor="launch-address">Token address on {CHAIN_NAME}</label>
          <input id="launch-address" className="field w-full" placeholder="0x…" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => write({ token: e.target.value.trim(), quote: "" })}
            aria-invalid={(typed !== "" && !address) || found.missing} aria-describedby="launch-address-help" />
          <div id="launch-address-help" role="status">
            {!typed ? <p>It must already be deployed. We don't create tokens.</p>
              : !address ? <p>This is not a full address. It starts with 0x and has 42 characters.</p>
              : found.loading ? <Skel />
              : found.failed ? <p>Could not look this token up. You can still ask for a listing.</p>
              : found.missing ? <p>No token at this address on {CHAIN_NAME}. Check the address and its network.</p>
              : found.token && <TokenLine token={found.token} />}
          </div>
        </Step>
        <Step n={2} now={step} title="We check it" done={token && "Listed"}>
          {data.loading ? <Skel /> : (
            <>
              <p>So traders can trust what they find here, we look at every token first:</p>
              <ul>
                <li>It is your real token, not a copy.</li>
                <li>Transfers take no fee and balances don't change on their own.</li>
                <li>Nobody can freeze it or block a holder.</li>
              </ul>
              {address && step === 2 && <AskToList address={address} symbol={found.token?.symbol} />}
            </>
          )}
        </Step>
        <Step n={3} now={step} title="Open the pool">
          {token ? <OpenPool data={data} token={token} /> : <p>Choose ETH, WETH or USDC as its pair and make the first deposit, which sets the starting price. You can withdraw any time.</p>}
        </Step>
      </ol>
    </div></div>
  );
}

function Step({ n, now, title, done, children }: { n: number; now: number; title: string; done?: string; children: ReactNode }) {
  const state = n < now ? "done" : n === now ? "now" : "next";
  return (
    <li data-state={state} aria-current={state === "now" ? "step" : undefined}>
      <span className="step-mark" aria-hidden="true">{state === "done" ? <Icon name="check" size={14} /> : n}</span>
      <h3>{title}</h3>
      {/* a finished step keeps only its result */}
      <div className="step-body">{done ? <p>{done}</p> : children}</div>
    </li>
  );
}

/** What a token says about itself. Anyone can copy a name, so the address stays beside it. */
function useToken(address?: Address) {
  const client = usePublicClient();
  const q = useQuery({
    queryKey: ["launch-token", address],
    enabled: !!client && !!address,
    staleTime: Infinity,
    retry: 1,
    queryFn: async (): Promise<LaunchToken | null> => {
      if (!(await client!.getCode({ address: address! }))) return null;
      const read = { address: address!, abi: ERC20_ABI } as const;
      return Promise.all([client!.readContract({ ...read, functionName: "symbol" }), client!.readContract({ ...read, functionName: "decimals" })]).then(
        ([symbol, decimals]) => ({ address: address!, symbol: cleanSymbol(symbol, address!), decimals }),
        () => null, // a contract, but not a token
      );
    },
  });
  return { token: q.data ?? undefined, loading: q.isLoading, missing: q.data === null, failed: q.isError };
}

const TokenLine = ({ token }: { token: LaunchToken }) => (
  <div className="flex items-center gap-3">
    <TokenIcon sym={token.symbol} address={token.address} size={32} />
    <b className="truncate">{token.symbol}</b>
    <CopyAddress value={token.address} name={`${token.symbol} address`} />
  </div>
);

const DETAILS = [
  { key: "icon", label: "Link to your token icon", hint: "Square, SVG or PNG. No link? Attach the file to your message.", type: "url", placeholder: "https://…" },
  { key: "website", label: "Website", type: "url", placeholder: "https://…" },
  { key: "date", label: "Planned launch date", type: "text", placeholder: "" },
] as const;

/** Listing is a conversation with us: this writes the team's message, with all we need to list the
 *  token, and copies it as X opens. Nothing typed here is stored or sent by the site. */
function AskToList({ address, symbol = "our token" }: { address: Address; symbol?: string }) {
  const [details, setDetails] = useState({ icon: "", website: "", date: "" });
  const [copied, setCopied] = useState(false);
  const message = [
    `Hi, we would like to launch ${symbol} on Poincaré.`,
    `Token on ${CHAIN_NAME}: ${address}`,
    `Icon: ${details.icon || "attached"}`,
    `Website: ${details.website}`,
    `Launch date: ${details.date}`,
  ].join("\n");
  return (
    <>
      {DETAILS.map((d) => (
        <div key={d.key} className="flex flex-col gap-1">
          <label htmlFor={`launch-${d.key}`}>{d.label}</label>
          <input id={`launch-${d.key}`} className="field w-full" type={d.type} placeholder={d.placeholder} autoComplete="off" value={details[d.key]} maxLength={300}
            aria-describedby={"hint" in d ? `launch-${d.key}-hint` : undefined} onChange={(e) => { setDetails({ ...details, [d.key]: e.target.value.trimStart() }); setCopied(false); }} />
          {"hint" in d && <p id={`launch-${d.key}-hint`} style={{ fontSize: 13 }}>{d.hint}</p>}
        </div>
      ))}
      <pre className="launch-message" aria-label="Your message">{message}</pre>
      <a href={X_PROFILE} target="_blank" rel="noreferrer" className="btn btn-primary btn-block" onClick={() => void navigator.clipboard.writeText(message).then(() => setCopied(true), () => {})}>
        <Icon name="xSocial" size={14} aria-hidden="true" /> Copy and message us on X<span className="sr-only"> (opens in a new tab)</span>
      </a>
      <p role="status">{copied ? `Copied. Paste it into a message to us${details.icon ? "" : ", and attach your icon"}.` : "We answer there. Once your token is listed, you open its pool on this page."}</p>
    </>
  );
}

function OpenPool({ data, token }: { data: ReturnType<typeof useLaunchPools>; token: LaunchToken }) {
  const lp = useLaunchLiquidity(data.refetch);
  const [quoteAddress, setQuote] = useParam("quote", data.quotes.map((q) => q.address), data.quotes[0]?.address);
  const quote = data.quotes.find((q) => q.address === quoteAddress);
  if (!quote) return <Skel />;
  const pool = data.poolFor(token.address, quote.address);
  const open = pool && pool.rToken > 0n;

  return (
    <>
      <TxSteps stepper={lp.stepper} title="Opening the pool" />
      <div className="flex items-center justify-between gap-3">
        <span>Trades against</span>
        <Seg value={quote.address} onChange={setQuote} label="Trades against" options={data.quotes.map((q) => ({ id: q.address, label: q.symbol }))} />
      </div>
      {open ? (
        <>
          <p>{token.symbol} / {quote.symbol} is open. Share its page with your community.</p>
          <Link to={pairPath("launch", { token: token.address, quote: quote.address })} className="btn btn-primary btn-block">Go to {token.symbol}'s page</Link>
        </>
      ) : <DepositTicket key={quote.address} token={token} quote={quote} pool={pool} lp={lp} />}
    </>
  );
}
