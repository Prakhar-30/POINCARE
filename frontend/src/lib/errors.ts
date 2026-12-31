import { BaseError } from "viem";
import { CHAIN_NAME, CONTRACTS } from "@/config/contracts";

/** What went wrong, without the call viem prints below it: the signature there holds words such as
 *  "amountOutMin" and "deadline", which would match almost any failure. `skipWrapper` also leaves out
 *  viem's outer layer, which says "reverted" about any wallet error, a lost connection included. */
function reasonOf(e: unknown, skipWrapper = false): string {
  if (!(e instanceof BaseError)) return e instanceof Error ? e.message : String(e ?? "");
  const parts: string[] = [];
  e.walk((x) => {
    const { name, shortMessage, details } = x as BaseError;
    if (!skipWrapper || !name.startsWith("ContractFunction")) parts.push(name, shortMessage ?? "", details ?? "");
    return false;
  });
  return parts.join("\n");
}

/** The wallet or the network turned the transaction down. After any other error it may have gone out. */
export function wasRefused(e: unknown): boolean {
  const m = reasonOf(e, true);
  if (/already (known|imported)/i.test(m)) return false; // the node has it already
  return (e as { code?: number })?.code === 4001 || /reject|denied|cancel|insufficient funds|nonce|mismatch|revert|gas required|intrinsic gas/i.test(m);
}

/** Turn a raw viem/wallet error into a short, human sentence for a toast. */
export function humanizeError(e: unknown): string {
  const m = reasonOf(e).toLowerCase();

  if (e instanceof Error && e.name === "UnconfirmedTx") return e.message;
  if (m.includes("user rejected") || m.includes("user denied") || m.includes("rejected the request"))
    return "You rejected the request in your wallet.";
  if (m.includes("insufficient funds"))
    return `Not enough ${CONTRACTS.nativeSymbol} to cover gas for this transaction.`;
  if (m.includes("transfer amount exceeds balance") || m.includes("exceeds balance"))
    return "Your token balance is too low for this amount.";
  if (m.includes("exceeds allowance") || m.includes("insufficient allowance"))
    return "Token approval is too low. Approve again and retry.";
  if (m.includes("slippage") || m.includes("too little received") || m.includes("amountoutmin"))
    return "Price moved past your slippage limit. Try again.";
  // v2 hook: pool shares stay put for a few blocks after the account's last deposit
  if (m.includes("lp locked"))
    return "Your pool shares are locked for a few seconds after a deposit. Try again shortly.";
  // v2 DCA: each planned fill must meet the contract's minimum size
  if (m.includes("slice size"))
    return "Each fill is below the minimum size. Raise the amount or use fewer fills.";
  // launch factory
  if (m.includes("pool exists"))
    return "This pool was opened a moment ago. Reload to add liquidity to it.";
  if (m.includes("not listed"))
    return "This token or quote is not listed for launch pools.";
  if (m.includes("deadline"))
    return "The transaction deadline passed before it confirmed. Try again.";
  if (m.includes("nonce"))
    return "Wallet nonce is out of sync. Reset the account in your wallet and retry.";
  if (m.includes("intrinsic gas") || m.includes("gas required exceeds") || m.includes("out of gas"))
    return "Gas estimation failed. A manual limit was set, please retry.";
  if (m.includes("reverted on chain"))
    return "The transaction reverted on chain. Nothing was executed; you were only charged gas.";
  if (m.includes("chain") && m.includes("mismatch"))
    return `Wrong network. Switch your wallet to ${CHAIN_NAME}.`;

  if (m.includes("fetch failed") || m.includes("failed to fetch") || m.includes("http request failed") || m.includes("took too long"))
    return `Can't reach ${CHAIN_NAME} right now. Nothing was sent. Try again in a moment.`;

  if (m.includes("reverted with the following signature"))
    return "The pool would refuse this right now, so nothing was sent. Refresh the page and try again.";

  const raw = e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message : String(e ?? "");
  const first = raw.split("\n")[0].replace(/^Error:\s*/i, "").trim();
  return first.length > 140 ? first.slice(0, 140) + "…" : first || "Transaction failed.";
}

/** The same error as one coarse word, for analytics: never the message, which can hold addresses. */
export function errorKind(e: unknown): string {
  if (e instanceof Error && e.name === "UnconfirmedTx") return "unconfirmed";
  const m = reasonOf(e).toLowerCase();
  if (m.includes("reject") || m.includes("denied")) return "rejected";
  if (m.includes("insufficient funds")) return "no_gas";
  if (m.includes("slippage") || m.includes("too little") || m.includes("price moved")) return "price_moved";
  if (m.includes("fetch") || m.includes("http") || m.includes("timeout")) return "network";
  return m.includes("revert") ? "reverted" : "other";
}
