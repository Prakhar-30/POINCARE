import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm"],
    dts: true,
    // both builds run at once, so neither cleans (one could delete the other's output);
    // the build script empties dist first
    clean: false,
    target: "es2022",
    sourcemap: false,
    // one self-contained file: the website copies dist/index.js on its own (scripts/sync-frontend.mjs)
    splitting: false,
    // viem is a peer: one copy per app, shared with wagmi and the user's own code
    external: ["viem", /^viem\//],
  },
  {
    // the poincare-alerts command (Node only); kept out of the browser-safe index bundle
    entry: { "cli/alerts": "src/cli/alerts.ts" },
    format: ["esm"],
    dts: false,
    clean: false,
    target: "node18",
    platform: "node",
    sourcemap: false,
    splitting: false,
    banner: { js: "#!/usr/bin/env node" },
    external: ["viem", /^viem\//],
  },
]);
