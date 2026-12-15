import { CHAIN_NAME, CONTRACTS } from "@/config/contracts";

/** Turn a raw viem/wallet error into a short, human sentence for a toast. */
export function humanizeError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? "Transaction failed");
  const m = raw.toLowerCase();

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

  // viem stuffs the useful bit in the first line
  const first = raw.split("\n")[0].replace(/^Error:\s*/i, "").trim();
  return first.length > 140 ? first.slice(0, 140) + "…" : first || "Transaction failed.";
}
