import { defineConfig } from "vite";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // the page's security policy refuses fonts from data: URLs, so small ones stay files too
  build: { assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined) },
  server: { port: 5173 },
});
