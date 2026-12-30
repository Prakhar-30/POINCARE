// Creates the Base mainnet dashboard in PostHog from dashboards.mjs. Safe to run twice: it reuses
// the dashboard with the same name and skips tiles that are already on it.
//
//   node analytics/posthog/create-dashboard.mjs            # dry run: prints what it would send
//   POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 \
//     node analytics/posthog/create-dashboard.mjs --apply  # creates it
//
// The personal API key needs the dashboard:write and insight:write scopes. It is a secret: keep it
// in your shell, never in a VITE_ variable or the repo. POSTHOG_API_HOST defaults to the US cloud.
import { DASHBOARD, TILES } from "./dashboards.mjs";

const apply = process.argv.includes("--apply");
const host = (process.env.POSTHOG_API_HOST || "https://us.posthog.com").replace(/\/+$/, "");
const key = process.env.POSTHOG_PERSONAL_API_KEY;
const project = process.env.POSTHOG_PROJECT_ID;

if (!apply) {
  console.log(JSON.stringify({ dashboard: DASHBOARD, tiles: TILES }, null, 2));
  console.log(`\ndry run: ${TILES.length} tiles. Add --apply with POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID to create them.`);
  process.exit(0);
}
if (!key || !/^\d+$/.test(project ?? "")) {
  console.error("set POSTHOG_PERSONAL_API_KEY and a numeric POSTHOG_PROJECT_ID");
  process.exit(1);
}

async function api(method, path, body) {
  const res = await fetch(`${host}/api/projects/${project}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const list = await api("GET", `/dashboards/?search=${encodeURIComponent(DASHBOARD.name)}&limit=50`);
let dash = (list.results ?? []).find((d) => d.name === DASHBOARD.name && !d.deleted);
if (dash) console.log(`using dashboard ${dash.id}`);
else {
  dash = await api("POST", "/dashboards/", DASHBOARD);
  console.log(`created dashboard ${dash.id}`);
}
const full = await api("GET", `/dashboards/${dash.id}/`);
const have = new Set((full.tiles ?? []).map((t) => t.insight?.name).filter(Boolean));
for (const t of TILES) {
  if (have.has(t.name)) { console.log(`  skip  ${t.name}`); continue; }
  await api("POST", "/insights/", { name: t.name, description: t.description, query: t.query, dashboards: [dash.id], saved: true });
  console.log(`  added ${t.name}`);
}
console.log(`done: ${host}/project/${project}/dashboard/${dash.id}`);
