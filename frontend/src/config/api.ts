import { IS_LIVE, NETWORK } from "@/config/contracts";

// Only the testnet build may fall back to a known project: a mainnet build without its URL gets no backend,
// and neither does one from before the launch.
const PROJECT_URL = (IS_LIVE && import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, ""))
  || (NETWORK === "unichain-sepolia" ? "https://gogjpdgluflntcgsarhn.supabase.co" : "https://api-address-at-launch.invalid");

/** This build's backend functions. Each network has its own project, so mainnet and testnet never share one. */
export const FUNCTIONS_BASE = `${PROJECT_URL}/functions/v1`;

/** Poincaré's public HTTP API. Reads the chain server-side. */
export const API_BASE = `${FUNCTIONS_BASE}/poincare-api`;
