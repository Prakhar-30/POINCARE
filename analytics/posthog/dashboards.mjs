// The Base mainnet dashboard, as data: each tile is a PostHog insight query, filtered to
// network = "base" so testnet traffic never shows. create-dashboard.mjs sends these to PostHog.
export const NETWORK = "base";
export const DASHBOARD = {
  name: "Poincaré · Base mainnet",
  description: "Product events from the Base site only (network = base). Cookieless and anonymous: no wallet addresses, hashes or amounts. Source: analytics/posthog in the repo.",
};

const onNetwork = [{ key: "network", value: [NETWORK], operator: "exact", type: "event" }];
const ev = (event, extra = {}) => ({ kind: "EventsNode", event, name: event, math: "total", ...extra });
const trends = (series, opts = {}) => ({
  kind: "InsightVizNode",
  source: { kind: "TrendsQuery", series, properties: onNetwork, dateRange: { date_from: opts.from ?? "-30d" }, interval: opts.interval ?? "day", ...(opts.breakdown ? { breakdownFilter: { breakdown: opts.breakdown, breakdown_type: "event" } } : {}), ...(opts.display || opts.filter ? { trendsFilter: { ...(opts.display && { display: opts.display }), ...opts.filter } } : {}) },
});
const funnel = (steps, from = "-30d") => ({
  kind: "InsightVizNode",
  source: { kind: "FunnelsQuery", series: steps.map((e) => (typeof e === "string" ? ev(e) : e)), properties: onNetwork, dateRange: { date_from: from }, funnelsFilter: { funnelWindowInterval: 1, funnelWindowIntervalUnit: "day" } },
});

const openedApp = ev("$pageview", { custom_name: "Opened the app", properties: [{ key: "path", value: ["/app"], operator: "exact", type: "event" }] });

// In reading order: is it working, where do people drop out, what do they do, what fails, where do they come from.
export const TILES = [
  { name: "First transaction funnel", description: "The number to improve: arrived, opened the app, connected, and had any transaction confirm, within one visit.", query: funnel([ev("$pageview", { custom_name: "Visited" }), openedApp, "wallet_connected", "transaction_confirmed"]) },
  { name: "Share of transactions that failed", description: "Failed or rejected, out of all that finished, last 7 days.", query: trends([ev("transaction_failed"), ev("transaction_confirmed")], { from: "-7d", display: "BoldNumber", filter: { formulaNodes: [{ formula: "A / (A + B)", custom_name: "Failed" }], aggregationAxisFormat: "percentage_scaled" } }) },
  { name: "Visitors per day", description: "Anonymous sessions that opened any page.", query: trends([ev("$pageview", { math: "dau" })]) },
  { name: "Wallets connected", description: "Split by whether the wallet was already on Base.", query: trends([ev("wallet_connected")], { breakdown: "right_network" }) },
  { name: "Swap funnel", description: "Quote seen, sent, confirmed on chain.", query: funnel(["swap_quoted", "swap_submitted", "swap_confirmed"]) },
  { name: "Deposit funnel", description: "Deposits sent and confirmed.", query: funnel(["deposit_submitted", "deposit_confirmed"]) },
  { name: "Confirmed actions per day", description: "Swaps, deposits, withdrawals and DCA plans that confirmed on chain.", query: trends(["swap_confirmed", "deposit_confirmed", "withdrawal_confirmed", "dca_plan_confirmed"].map((e) => ev(e))) },
  { name: "Swaps by side", description: "Confirmed swaps, buying or selling WETH.", query: trends([ev("swap_confirmed")], { breakdown: "side" }) },
  { name: "Why transactions failed", description: "Every *_failed event by reason: rejected in the wallet, no gas, price moved, network, reverted.", query: trends(["swap_failed", "deposit_failed", "withdrawal_failed", "dca_plan_failed"].map((e) => ev(e)), { breakdown: "reason", display: "ActionsBarValue" }) },
  { name: "DCA plans", description: "Plans created, cancelled and refunded.", query: trends(["dca_plan_confirmed", "dca_cancel_confirmed", "dca_refund_confirmed"].map((e) => ev(e))) },
  { name: "Launch pools", description: "Deposits and withdrawals in launch pools.", query: trends(["launch_deposit_confirmed", "launch_withdrawal_confirmed"].map((e) => ev(e))) },
  { name: "Wrong network", description: "Visitors who pressed Switch to Base.", query: trends([ev("network_switch_clicked")]) },
  { name: "Where visitors come from", description: "Sessions by referring site.", query: trends([ev("$pageview", { math: "dau" })], { breakdown: "$referring_domain", display: "ActionsBarValue" }) },
  { name: "Phone or desktop", description: "Sessions by device type.", query: trends([ev("$pageview", { math: "dau" })], { breakdown: "$device_type", display: "ActionsPie" }) },
  { name: "Docs copied for AI tools", description: "Docs pages copied with the LLM button, by page.", query: trends([ev("docs_copied_for_llms")], { breakdown: "page", display: "ActionsBarValue" }) },
];
