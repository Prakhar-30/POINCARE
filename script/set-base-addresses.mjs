// Copies the Base addresses from deployments/base*.json into the SDK and the app, once the deploy
// script has written them, and the mainnet Supabase project into the site's content security policy.
// Run from the repo root: node script/set-base-addresses.mjs <mainnet Supabase project ref>
import fs from "node:fs";

const project = process.argv[2] ?? "";
if (!/^[a-z]{20}$/.test(project)) throw new Error("pass the mainnet Supabase project ref: the 20 letters before .supabase.co");

const read = (name) => JSON.parse(fs.readFileSync(`deployments/${name}.json`, "utf8"));
const [pool, router, dca, gov] = ["base", "base-router", "base-dca", "base-governance"].map(read);
for (const f of [pool, router, dca, gov]) if (f.chainId !== 8453) throw new Error(`expected chain 8453, found ${f.chainId}`);
if (router.router !== dca.router) throw new Error("the router and DCA files disagree");
// DeployPoincareBase writes deployments/base*.json while forge simulates, before anything is sent.
// Trust them only once forge's own broadcast record shows every transaction mined and successful.
const runFile = "broadcast/DeployPoincareBase.s.sol/8453/run-latest.json";
const run = JSON.parse(fs.readFileSync(runFile, "utf8"));
if (run.pending?.length) throw new Error(`${runFile}: ${run.pending.length} transactions pending; finish with --resume first`);
if (!run.receipts?.length || run.receipts.length !== run.transactions.length) throw new Error(`${runFile}: not every transaction has a receipt`);
if (run.receipts.some((r) => r.status !== "0x1")) throw new Error(`${runFile}: a transaction reverted`);
const created = new Set(run.transactions.flatMap((t) => [t.contractAddress, ...(t.additionalContracts ?? []).map((c) => c.address)]).filter(Boolean).map((a) => a.toLowerCase()));
for (const [name, a] of [["hook", pool.poincareHook], ["lens", pool.poincareLens], ["router", router.router], ["dca", dca.poincareDCA]]) {
  if (!a || !created.has(a.toLowerCase())) throw new Error(`${name} ${a} is not in ${runFile}: the JSON files come from another run`);
}
// these values are written into source files, so take nothing but addresses and whole numbers
const { usdc, weth } = JSON.parse(fs.readFileSync("deployments/base-uniswap.json", "utf8"));
if (pool.usdc !== usdc || pool.weth !== weth) throw new Error("base.json does not name Base's USDC and WETH");
for (const a of [pool.poincareHook, pool.poincareLens, router.router, dca.poincareDCA, gov.launchFactory]) if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`not an address: ${a}`);
for (const n of [pool.deployBlock, dca.deployBlock, gov.deployBlock, dca.minSlice0, dca.minSlice1]) if (!Number.isSafeInteger(n)) throw new Error(`not a whole number: ${n}`);
const [minUsdc, minWeth] = pool.currency0 === pool.usdc ? [dca.minSlice0, dca.minSlice1] : [dca.minSlice1, dca.minSlice0];
const factory = /^0x0+$/.test(gov.launchFactory) ? "" : gov.launchFactory;

function edit(file, replacements) {
  let text = fs.readFileSync(file, "utf8");
  for (const [pattern, value] of replacements) {
    if (!pattern.test(text)) throw new Error(`${file}: ${pattern} not found`);
    text = text.replace(pattern, value);
  }
  fs.writeFileSync(file, text);
  console.log("updated", file);
}

edit("packages/sdk/src/deployments.ts", [[
  /export const BASE: PoincareDeployment \| undefined = [\s\S]*?;\n/,
  `export const BASE: PoincareDeployment | undefined = baseDeployment({
  hook: "${pool.poincareHook}",
  lens: "${pool.poincareLens}",
  router: "${router.router}",
  deployBlock: ${pool.deployBlock}n,
  dca: "${dca.poincareDCA}",
  dcaDeployBlock: ${dca.deployBlock}n,
  dcaMinSlice: { usdc: ${minUsdc}n, weth: ${minWeth}n },${factory && `
  launchFactory: "${factory}",
  launchFactoryDeployBlock: ${gov.deployBlock}n,`}
});\n`,
]]);

const app = "frontend/src/config/contracts.ts";
const field = (name, value) => [new RegExp(`(\\n  base: \\{[\\s\\S]*?\\n    ${name}: )[^,]*,`), `$1${value},`];
edit(app, [
  field("hook", `"${pool.poincareHook}"`), field("lens", `"${pool.poincareLens}"`), field("router", `"${router.router}"`),
  field("deployBlock", `${pool.deployBlock}n`), field("dca", `"${dca.poincareDCA}"`), field("launchFactory", `"${factory}"`),
]);
edit("frontend/vercel.json", [[/https:\/\/[a-z]{20}\.supabase\.co wss:\/\/[a-z]{20}\.supabase\.co/, `https://${project}.supabase.co wss://${project}.supabase.co`]]);
console.log("Next: pnpm --dir packages/sdk sync:frontend && pnpm --dir packages/api bundle:edge, then run the checks and commit.");
