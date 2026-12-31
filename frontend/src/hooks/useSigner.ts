import { useAccount, useConfig, useWalletClient } from "wagmi";
import { getWalletClient } from "wagmi/actions";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useNetwork } from "@/hooks/useNetwork";
import { useToast } from "@/components/ui/Toast";
import { ACTIVE_CHAIN_ID, CHAIN_NAME } from "@/config/contracts";

const WALLET_TIMEOUT_MS = 10_000;

/** A wallet client that is ready to sign, fetched on demand.
 *
 *  wagmi can report an address while its wallet client is still undefined: a mobile wallet
 *  that went to sleep, a WalletConnect session restored from storage, or a connector that has
 *  not finished reconnecting. Checking `useWalletClient().data` alone made every action either
 *  do nothing or claim the wallet was disconnected while the header showed it connected.
 *  `getSigner` uses the cached client when there is one, otherwise asks the connector for a
 *  fresh one, and tells the user what actually went wrong when that fails. */
export function useSigner() {
  const config = useConfig();
  const { address, chainId } = useAccount();
  const { data: cached } = useWalletClient();
  const { openConnectModal } = useConnectModal();
  const { switchNetwork } = useNetwork();
  const toast = useToast();

  async function getSigner() {
    if (!address) {
      if (openConnectModal) openConnectModal();
      else toast.info("Connect a wallet", "Use the Connect button at the top of the page.");
      return undefined;
    }
    if (chainId !== ACTIVE_CHAIN_ID) {
      try {
        await switchNetwork();
      } catch {
        toast.error(`Switch to ${CHAIN_NAME}`, `Your wallet is on another network. Change it to ${CHAIN_NAME} in your wallet and try again.`);
        return undefined;
      }
    } else if (cached && cached.account?.address?.toLowerCase() === address.toLowerCase()) return cached;
    try {
      const fresh = await Promise.race([
        getWalletClient(config, { account: address, chainId: ACTIVE_CHAIN_ID }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), WALLET_TIMEOUT_MS)),
      ]);
      return fresh;
    } catch {
      toast.error(
        "Wallet not responding",
        "Your wallet shows as connected but did not answer. Open your wallet app and try again, or disconnect from the wallet menu at the top and reconnect.",
      );
      return undefined;
    }
  }

  return { getSigner };
}

export type Signer = NonNullable<Awaited<ReturnType<ReturnType<typeof useSigner>["getSigner"]>>>;
