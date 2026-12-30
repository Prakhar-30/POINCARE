// Creates the product dashboard for one network in PostHog. Safe to run again: insights that already
// exist by name are updated, not duplicated. Every insight is filtered to the network, so mainnet and
// testnet never mix.
//
//   POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 node analytics/posthog/create-dashboard.mjs [base|unichain-sepolia]
//
// The personal key needs the scopes insight:write and dashboard:write. It is not the phc_ key the site
// uses, and it must never go into the site or the repository.

const NETWORKS = { base: "Base mainnet", "unichain-sepolia": "Unichain Sepolia (testnet)" };
const network = process.argv[2] ?? "base";
const label = NETWORKS[network];
const { POSTHOG_PERSONAL_API_KEY: key, POSTHOG_PROJECT_ID: project, POSTHOG_API_HOST: host = "https://us.posthog.com" } = process.env;
if (!label) throw new Error(`unknown network "${network}": use ${Object.keys(NETWORKS).join(" or ")}`);
if (!key || !project) throw new Error("set POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID");

// --- building blocks ---------------------------------------------------------------------------
const onNetwork = [{ type: "event", key: "network", operator: "exact", value: [network] }];
const is = (k, value) => ({ type: "event", key: k, operator: "exact", value: [value] });
const ev = (event, custom_name, { math = "total", properties } = {}) => ({ kind: "EventsNode", event, name: event, custom_name, math, ...(properties && { properties }) });
const visits = { math: "unique_session" };

const trend = (series, { days = 30, interval = "day", breakdown, limit = 10, ...trendsFilter } = {}) => ({
  kind: "TrendsQuery", series, interval, dateRange: { date_from: `-${days}d` }, properties: onNetwork, trendsFilter,
  ...(breakdown && { breakdownFilter: { breakdown, breakdown_type: "event", breakdown_limit: limit } }),
});
const number = (series, opts) => trend(series, { days: 7, display: "BoldNumber", ...opts });
// One visit is one anonymous session, so a funnel cannot span visits: an hour is plenty.
const funnel = (...steps) => ({
  kind: "FunnelsQuery", series: steps, dateRange: { date_from: "-30d" }, properties: onNetwork,
  funnelsFilter: { funnelVizType: "steps", funnelWindowInterval: 1, funnelWindowIntervalUnit: "hour" },
});

const visit = ev("$pageview", "Visited the site");
const openedApp = ev("$pageview", "Opened the app", { properties: [is("path", "/app")] });
const connected = ev("wallet_connected", "Connected a wallet");
const FLOWS = [["swap", "Swap"], ["deposit", "Deposit"], ["withdrawal", "Withdrawal"], ["dca_plan", "Swap over time"], ["launch_deposit", "Launch pool deposit"]];

// --- the dashboard, in reading order -------------------------------------------------------------
const INSIGHTS = [
  // 1. Is it working this week?
  ["Visits, last 7 days", "Anonymous visits to the site.", number([ev("$pageview", "Visits", visits)])],
  ["Wallets connected, last 7 days", "Visits in which a wallet was connected.", number([ev("wallet_connected", "Visits with a wallet", visits)])],
  ["Transactions confirmed, last 7 days", "Swaps, deposits, withdrawals and plans that confirmed on chain.", number([ev("transaction_confirmed", "Confirmed")])],
  ["Failed transactions, last 7 days", "Share of finished transactions that failed or were rejected in the wallet.", number([ev("transaction_failed", "Failed"), ev("transaction_confirmed", "Confirmed")], { formulaNodes: [{ formula: "A / (A + B)", custom_name: "Failed" }], aggregationAxisFormat: "percentage_scaled" })],

  // 2. Where do people drop out?
  ["First transaction funnel", "The one to watch: from arriving to a first confirmed transaction, within one visit.", funnel(visit, openedApp, connected, ev("transaction_confirmed", "Confirmed a transaction"))],
  ["Swap funnel", "Saw a price, pressed confirm, transaction confirmed.", funnel(ev("swap_quoted", "Saw a price"), ev("swap_submitted", "Pressed confirm"), ev("swap_confirmed", "Swap confirmed"))],
  ["Deposit funnel", "Pressed confirm, transaction confirmed.", funnel(connected, ev("deposit_submitted", "Pressed confirm"), ev("deposit_confirmed", "Deposit confirmed"))],
  ["Swap over time funnel", "Pressed confirm, plan started.", funnel(connected, ev("dca_plan_submitted", "Pressed confirm"), ev("dca_plan_confirmed", "Plan started"))],

  // 3. What do people do?
  ["Transactions per day, by type", "Confirmed transactions.", trend(FLOWS.map(([f, n]) => ev(`${f}_confirmed`, n)), { display: "ActionsBar" })],
  ["Buys and sells", "Confirmed swaps by side.", trend([ev("swap_confirmed", "Swaps")], { breakdown: "side", display: "ActionsBar" })],
  ["Visits per day", "Visits, and visits that connected a wallet.", trend([ev("$pageview", "Visits", visits), ev("wallet_connected", "With a wallet", visits)])],

  // 4. What goes wrong?
  ["Why transactions fail", "rejected: declined in the wallet. price_moved: outside the limit. no_gas: no ETH for the fee. unconfirmed: sent, but not seen on chain in time.", trend([ev("transaction_failed", "Failed")], { breakdown: "reason", display: "ActionsBarValue" })],
  ["Failures per day, by type", "A sudden rise is worth an alert.", trend([ev("transaction_failed", "Failed")], { breakdown: "flow", display: "ActionsBar" })],
  ["Wallets on the wrong network", "Connections by whether the wallet was already on this network.", trend([ev("wallet_connected", "Connections")], { breakdown: "right_network", display: "ActionsBar" })],

  // 5. Where do people come from?
  ["Where visits come from", "By referring site.", trend([ev("$pageview", "Visits", visits)], { breakdown: "$referring_domain", display: "ActionsBarValue" })],
  ["Phone or desktop", "By device type.", trend([ev("$pageview", "Visits", visits)], { breakdown: "$device_type", display: "ActionsPie" })],
  ["Most viewed pages", "By page path.", trend([ev("$pageview", "Views")], { breakdown: "path", limit: 15, display: "ActionsBarValue" })],
];

// --- PostHog -------------------------------------------------------------------------------------
async function api(method, path, body) {
  const r = await fetch(`${host}/api/projects/${project}${path}`, {
    method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
}
const findByName = async (path, name) =>
  (await api("GET", `${path}?limit=100&search=${encodeURIComponent(name)}`)).results.find((x) => x.name === name && !x.deleted);

const title = `Poincaré · ${label}`;
const dashboard = (await findByName("/dashboards/", title)) ?? (await api("POST", "/dashboards/", {
  name: title, pinned: network === "base",
  description: "Read top to bottom: this week's numbers, where people drop out, what they do, what fails, where they come from. No wallet addresses or amounts are collected; volume and returning wallets come from the chain (the Stats page).",
}));

for (const [name, description, source] of INSIGHTS) {
  const body = { name: `${label}: ${name}`, description, query: { kind: "InsightVizNode", source }, dashboards: [dashboard.id], saved: true };
  const existing = await findByName("/insights/", body.name);
  const saved = existing ? await api("PATCH", `/insights/${existing.id}/`, body) : await api("POST", "/insights/", body);
  if (!saved.dashboards?.includes(dashboard.id)) throw new Error(`"${body.name}" was saved but not added to the dashboard: add it by hand, or tell us PostHog's API changed`);
  console.log(existing ? "updated" : "created", name);
}
console.log(`Done: ${host}/project/${project}/dashboard/${dashboard.id}`);
