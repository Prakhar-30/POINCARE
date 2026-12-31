import { useEffect, useState } from "react";
import { useAccount } from "wagmi";

const GIVE_UP_MS = 8_000;

/** True while the last wallet is being reconnected after a page load, so screens can say that instead
 *  of "not connected". Gives up after a few seconds: a wallet that never answers must not block Connect. */
export function useWalletRestoring() {
  const { isReconnecting } = useAccount();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!isReconnecting) return;
    const t = setTimeout(() => setLate(true), GIVE_UP_MS);
    return () => clearTimeout(t);
  }, [isReconnecting]);
  return isReconnecting && !late;
}
