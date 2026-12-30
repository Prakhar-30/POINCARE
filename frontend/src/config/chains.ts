import { base, unichainSepolia } from "wagmi/chains";
import { createConfig, fallback, http, type Config } from "wagmi";
import type { Chain } from "viem";
import { CONTRACTS, IS_MAINNET } from "./contracts";

const chain: Chain = IS_MAINNET ? base : unichainSepolia;
export const LIVE_CHAINS: [Chain, ...Chain[]] = [chain];

// VITE_RPC_URL first (it ships in the bundle, so its key must be locked to our domains and capped),
// then the public RPC, so a used-up or revoked key slows the app down instead of stopping it.
const ownRpc = import.meta.env.VITE_RPC_URL?.trim();
export const TRANSPORTS = {
  [chain.id]: fallback([...(ownRpc ? [http(ownRpc)] : []), http(CONTRACTS.rpcUrl)]),
};

/**
 * Read-only config for the public pages: the same chain and RPC as the wallet config, but no
 * connectors, so the landing page never downloads wallet SDKs. `storage: null` keeps it from
 * touching wagmi's persisted connection state, which belongs to the wallet config and is what
 * lets a returning user land in /app already connected.
 */
export const readConfig: Config = createConfig({
  chains: LIVE_CHAINS,
  transports: TRANSPORTS,
  connectors: [],
  storage: null,
  ssr: false,
});
