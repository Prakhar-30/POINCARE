// Stops a build whose backend, RPC or analytics host is missing from the content-security policy in
// vercel.json. The policy is static, so without this a Base build pointed at its own Supabase
// project would deploy fine and then have every backend call refused by the browser.
// Usage: node scripts/check-csp.mjs   (runs first in `pnpm build`; reads the same env files as Vite)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = loadEnv(process.env.MODE || "production", root, "VITE_");
const vercel = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
const csp = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === "Content-Security-Policy")?.value ?? "";
const connect = (csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("connect-src")) ?? "").split(/\s+/).slice(1);

const network = env.VITE_NETWORK || "base";
const supabase = env.VITE_SUPABASE_URL?.trim() || (network === "unichain-sepolia" ? "https://gogjpdgluflntcgsarhn.supabase.co" : "");
const need = [];
const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
if (supabase) {
  const o = origin(supabase);
  if (!o) { console.error(`check-csp: VITE_SUPABASE_URL is not a URL: ${supabase}`); process.exit(1); }
  need.push(o, o.replace(/^https:/, "wss:"));
}
for (const v of ["VITE_RPC_URL", "VITE_POSTHOG_HOST"]) if (env[v]?.trim()) need.push(origin(env[v].trim()));
if (env.VITE_POSTHOG_KEY && !env.VITE_POSTHOG_HOST) need.push("https://us.i.posthog.com");

const missing = need.filter((o) => o && !connect.includes(o));
if (missing.length) {
  console.error(`check-csp: add to connect-src in vercel.json before deploying this ${network} build:\n  ${missing.join("\n  ")}`);
  process.exit(1);
}
console.log(`check-csp: ok for ${network} (${need.filter(Boolean).length} hosts allowed)`);
