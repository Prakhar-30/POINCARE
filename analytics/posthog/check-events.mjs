// Fails when a dashboard tile uses an event the app no longer sends (a renamed flow, a removed button).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TILES } from "./dashboards.mjs";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../frontend/src");
const files = [];
const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(path.join(d, f.name)) : /\.tsx?$/.test(f.name) && files.push(path.join(d, f.name)); };
walk(src);
const code = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
const sent = new Set(["$pageview"]);
for (const m of code.matchAll(/\btrack(?:Once)?\(\s*"([a-z_]+)"/g)) sent.add(m[1]);
const flows = code.match(/type Flow = ([^;]+);/)?.[1].match(/"([a-z_]+)"/g)?.map((s) => s.slice(1, -1)) ?? [];
for (const f of flows) for (const s of ["submitted", "confirmed", "failed"]) sent.add(`${f}_${s}`);
for (const s of ["confirmed", "failed"]) if (code.includes("track(`transaction_${state}`")) sent.add(`transaction_${s}`); // every flow's outcome, from trackFlow
const used = TILES.flatMap((t) => t.query.source.series.map((s) => s.event));
const missing = [...new Set(used.filter((e) => !sent.has(e)))];
if (missing.length) { console.error(`dashboard uses events the app never sends: ${missing.join(", ")}`); process.exit(1); }
console.log(`events ok: ${new Set(used).size} used by the dashboard, ${sent.size} sent by the app`);
