const PROJECT_URL = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, "") || "https://gogjpdgluflntcgsarhn.supabase.co";

/** This build's backend functions. Each network has its own project, so mainnet and testnet never share one. */
export const FUNCTIONS_BASE = `${PROJECT_URL}/functions/v1`;

/** Poincaré's public HTTP API. Reads the chain server-side. */
export const API_BASE = `${FUNCTIONS_BASE}/poincare-api`;
