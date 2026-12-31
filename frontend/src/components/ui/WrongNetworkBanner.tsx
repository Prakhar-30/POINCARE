import { useState } from "react";
import { useNetwork } from "@/hooks/useNetwork";
import { CHAIN_NAME, IS_LIVE } from "@/config/contracts";
import { track } from "@/lib/telemetry";

const TEXT = {
  idle: `Your wallet is on another network. Poincaré runs on ${CHAIN_NAME}.`,
  asking: "Approve the switch in your wallet.",
  failed: `Your wallet did not switch. Open it and choose ${CHAIN_NAME}.`,
};

/**
 * The one place that says the wallet is on a network Poincaré does not run on. Figures stay right
 * (they are read from our network) and every action asks for the switch by itself, so this informs
 * and offers the switch early; it does not block. The wallet button only carries a small mark.
 */
export function WrongNetworkBanner() {
  const { elsewhere, switchNetwork } = useNetwork();
  const [state, setState] = useState<keyof typeof TEXT>("idle");
  if (!elsewhere || !IS_LIVE) return null; // before launch there is nothing to switch for

  const asking = state === "asking";
  const onSwitch = async () => {
    track("network_switch_clicked");
    setState("asking");
    await switchNetwork().then(() => setState("idle"), () => setState("failed"));
  };

  return (
    <section aria-label="Wallet network" className="network-bar">
      <p role="status">{TEXT[state]}</p>
      <button type="button" onClick={() => void onSwitch()} disabled={asking} aria-busy={asking} className="btn btn-primary btn-sm">
        {asking ? "Switching…" : `Switch to ${CHAIN_NAME}`}
      </button>
    </section>
  );
}
