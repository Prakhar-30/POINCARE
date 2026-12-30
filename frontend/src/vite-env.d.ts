/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Which deployment this build serves: "base" (default) or "unichain-sepolia". */
  readonly VITE_NETWORK?: string;
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY: string;
  readonly VITE_WALLETCONNECT_PROJECT_ID?: string;
  /** PostHog project API key (phc_…). Public by design; analytics stays off without it. */
  readonly VITE_POSTHOG_KEY?: string;
  /** PostHog ingestion host, e.g. https://eu.i.posthog.com for an EU project. */
  readonly VITE_POSTHOG_HOST?: string;
  /** RPC endpoint for the browser. Public in the bundle: use a key locked to our domains. */
  readonly VITE_RPC_URL?: string;
  /** Contract overrides for local testing; the deployed addresses live in config/contracts.ts. */
  readonly VITE_POINCARE_DCA_ADDRESS?: string;
  readonly VITE_POINCARE_LAUNCH_FACTORY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
