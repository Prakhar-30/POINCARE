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

// a VITE_ value ships to every visitor: refuse anything that looks like a secret
for (const [k, raw] of Object.entries(env)) {
  const v = (raw ?? "").trim();
  const role = /^eyJ/.test(v) ? (() => { try { return JSON.parse(Buffer.from(v.split(".")[1], "base64url")).role; } catch { return ""; } })() : "";
  if (/SERVICE|SECRET|PRIVATE/i.test(k) || /^sb_secret_|^sbp_|^phx_|^sk-|^AIza|^gh[a-z]_|^(\w+\s+){11,}\w+$|^(0x)?[0-9a-fA-F]{64}$/.test(v) || role === "service_role") {
    console.error(`check-csp: ${k} looks like a secret; VITE_ values ship to every visitor`);
    process.exit(1);
  }
}

const TESTNET_BACKEND = "https://gogjpdgluflntcgsarhn.supabase.co";
const network = env.VITE_NETWORK || "base";
if (!["base", "unichain-sepolia"].includes(network)) {
  console.error(`check-csp: VITE_NETWORK must be base or unichain-sepolia, not "${network}"`);
  process.exit(1);
}
// until the Base hook address is filled in, the site only says it is not live: no backend or chain reads to check
if (network === "base" && / hook: "",/.test(fs.readFileSync(path.join(root, "src/config/contracts.ts"), "utf8"))) {
  console.log("check-csp: ok, base is not live yet (no hook address)");
  process.exit(0);
}
const supabase = env.VITE_SUPABASE_URL?.trim() || (network === "unichain-sepolia" ? TESTNET_BACKEND : "");
if (network !== "unichain-sepolia" && supabase.startsWith(TESTNET_BACKEND)) {
  console.error(`check-csp: VITE_SUPABASE_URL is the testnet project, but this is a ${network} build`);
  process.exit(1);
}
// a mainnet site without its own backend shows empty history and zero users as if real
if (network !== "unichain-sepolia" && (!supabase || !env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()) && process.env.ALLOW_NO_BACKEND !== "1") {
  console.error(`check-csp: a ${network} build needs VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY of its own project (ALLOW_NO_BACKEND=1 builds without one)`);
  process.exit(1);
}
// the app checks prices and pool addresses against the public Base RPC, which proves nothing if it is also the first one
if (network === "base" && (!env.VITE_RPC_URL?.trim() || /\/\/mainnet\.base\.org/.test(env.VITE_RPC_URL))) {
  console.error("check-csp: a base build needs VITE_RPC_URL, your own endpoint and not mainnet.base.org (that one is the independent check)");
  process.exit(1);
}
const need = [];
const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
if (supabase) {
  const o = origin(supabase);
  if (!o) { console.error(`check-csp: VITE_SUPABASE_URL is not a URL: ${supabase}`); process.exit(1); }
  need.push(o, o.replace(/^https:/, "wss:"));
}
for (const v of ["VITE_RPC_URL", "VITE_POSTHOG_HOST"]) {
  if (!env[v]?.trim()) continue;
  const o = origin(env[v].trim());
  if (!o) { console.error(`check-csp: ${v} is not a URL`); process.exit(1); }
  need.push(o);
}
if (env.VITE_POSTHOG_KEY && !env.VITE_POSTHOG_HOST) need.push("https://eu.i.posthog.com");

const missing = need.filter((o) => o && !connect.includes(o));
if (missing.length) {
  console.error(`check-csp: add to connect-src in vercel.json before deploying this ${network} build:\n  ${missing.join("\n  ")}`);
  process.exit(1);
}
console.log(`check-csp: ok for ${network} (${need.filter(Boolean).length} hosts allowed)`);
