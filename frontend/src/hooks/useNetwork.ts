import { useCallback } from "react";
import { useAccount, useConfig } from "wagmi";
import { switchChain } from "wagmi/actions";
import { ACTIVE_CHAIN_ID } from "@/config/contracts";

const SWITCH_TIMEOUT_MS = 30_000;

/** The connected wallet's network against the one this site runs on, and the way to change it. */
export function useNetwork() {
  const config = useConfig();
  // chainId, not `chain`: `chain` is undefined on a network wagmi does not know, which is when this matters
  const { isConnected, chainId } = useAccount();

  /** Rejects if the wallet refuses, and also if it never answers: wagmi waits for a "changed" event
   *  that some wallets do not send, and without a limit the caller would hang until a reload. */
  const switchNetwork = useCallback(async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silent = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), SWITCH_TIMEOUT_MS); });
    try { await Promise.race([switchChain(config, { chainId: ACTIVE_CHAIN_ID }), silent]); }
    finally { clearTimeout(timer); }
  }, [config]);

  return { elsewhere: isConnected && !!chainId && chainId !== ACTIVE_CHAIN_ID, switchNetwork };
}
