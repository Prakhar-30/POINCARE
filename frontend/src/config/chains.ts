import { base, unichainSepolia } from "wagmi/chains";
import { createConfig, http, type Config } from "wagmi";
import type { Chain } from "viem";
import { IS_MAINNET } from "./contracts";

const chain: Chain = IS_MAINNET ? base : unichainSepolia;
export const LIVE_CHAINS: [Chain, ...Chain[]] = [chain];

export const TRANSPORTS = {
  [chain.id]: http(IS_MAINNET ? "https://mainnet.base.org" : "https://sepolia.unichain.org"),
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
