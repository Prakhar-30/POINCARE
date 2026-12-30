// Copies the Base addresses from deployments/base*.json into the SDK and the app, once the deploy
// script has written them. Run from the repo root: node script/set-base-addresses.mjs
import fs from "node:fs";

const read = (name) => JSON.parse(fs.readFileSync(`deployments/${name}.json`, "utf8"));
const [pool, router, dca, gov] = ["base", "base-router", "base-dca", "base-governance"].map(read);
for (const f of [pool, router, dca, gov]) if (f.chainId !== 8453) throw new Error(`expected chain 8453, found ${f.chainId}`);
if (router.router !== dca.router) throw new Error("the router and DCA files disagree");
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
  dcaMinSlice: { usdc: ${minUsdc}n, weth: ${minWeth}n },
});\n`,
]]);

const app = "frontend/src/config/contracts.ts";
const field = (name, value) => [new RegExp(`(\\n  base: \\{[\\s\\S]*?\\n    ${name}: )[^,]*,`), `$1${value},`];
edit(app, [
  field("hook", `"${pool.poincareHook}"`), field("lens", `"${pool.poincareLens}"`), field("router", `"${router.router}"`),
  field("deployBlock", `${pool.deployBlock}n`), field("dca", `"${dca.poincareDCA}"`), field("launchFactory", `"${factory}"`),
]);
console.log("Next: pnpm --dir packages/sdk sync:frontend && pnpm --dir packages/api bundle:edge, then run the checks and commit.");
