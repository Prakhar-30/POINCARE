import { useAccount } from "wagmi";
import { ConnectButton, useChainModal } from "@rainbow-me/rainbowkit";
import { useNetwork } from "@/hooks/useNetwork";
import { useWalletRestoring } from "@/hooks/useWalletRestoring";
import { Icon } from "./Icon";
import { WalletAvatar } from "./WalletAvatar";

/** The top bar's wallet button. RainbowKit's own turns into a red "Wrong network" label on another
 *  network and stops showing whose wallet it is; here the avatar stays, with a mark, and opens the
 *  window that changes the network or disconnects. WrongNetworkBanner does the explaining. */
export function WalletButton({ label }: { label: string }) {
  const { address } = useAccount();
  const { openChainModal } = useChainModal();
  const { elsewhere } = useNetwork();
  if (useWalletRestoring()) return <span role="status" className="btn btn-secondary btn-sm">Connecting…</span>;
  if (!elsewhere || !address) return <ConnectButton label={label} showBalance={false} accountStatus="avatar" chainStatus="icon" />;
  return (
    <button type="button" className="wallet-btn" onClick={openChainModal} aria-haspopup="dialog" aria-label="Wallet on another network: change network or disconnect">
      <WalletAvatar address={address} size={24} />
      <Icon name="chevronDown" size={16} aria-hidden="true" />
    </button>
  );
}
