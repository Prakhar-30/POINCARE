import { createClient } from "@supabase/supabase-js";
import { IS_LIVE } from "@/config/contracts";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

/** True once the pool is live and Supabase env is configured; the app degrades gracefully without it. */
export const supabaseReady = IS_LIVE && Boolean(url && key);

// A single shared client. Anon/publishable key only, never the service key.
export const supabase = createClient(url ?? "http://localhost", key ?? "anon", {
  auth: { persistSession: false },
  realtime: { params: { eventsPerSecond: 5 } },
});
