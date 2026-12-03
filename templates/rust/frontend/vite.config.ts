import { readFileSync } from "node:fs";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vitest/config";
import { APP_NAME, monogram } from "./src/lib/brand.ts";

const API = process.env.API_URL ?? "http://127.0.0.1:8710";

/**
 * `virtual:favicon`: the app's initials on its accent, like the logo (BrandMark.svelte).
 * Drawn from APP_NAME and the accent in tokens.css, so it follows both.
 */
function favicon(): Plugin {
  const id = "virtual:favicon";
  return {
    name: "favicon",
    resolveId: (source) => (source === id ? "\0" + id : undefined),
    load(source) {
      if (source !== "\0" + id) return;
      const tokens = readFileSync(new URL("./src/lib/styles/tokens.css", import.meta.url), "utf8");
      const accent = /--accent-base: (#[0-9a-f]{6})/i.exec(tokens)?.[1] ?? "#2f3037";
      const ink = /--accent-ink: (#[0-9a-f]{6}); \/\* fstack:accent-ink/i.exec(tokens)?.[1] ?? "#ffffff";
      const letters = monogram(APP_NAME);
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
        `<rect width="32" height="32" rx="8" fill="${accent}"/>` +
        `<text x="16" y="16.5" fill="${ink}" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" ` +
        `font-size="${letters.length > 1 ? 15 : 19}" font-weight="600" text-anchor="middle" ` +
        `dominant-baseline="central">${letters}</text></svg>`;
      return `export default ${JSON.stringify(`data:image/svg+xml,${encodeURIComponent(svg)}`)};`;
    },
  };
}

export default defineConfig({
  plugins: [
    tailwindcss(),
    favicon(),
    sveltekit({
      compilerOptions: {
        // Runes everywhere but in dependencies (the default from Svelte 6 on).
        runes: ({ filename }) => (filename.split(/[/\\]/).includes("node_modules") ? undefined : true),
      },
      // A static single-page app: every path falls back to index.html, the API serves /api.
      adapter: adapter({ fallback: "index.html" }),
    }),
  ],
  server: {
    host: "127.0.0.1",
    port: 5710,
    strictPort: true,
    proxy: { "/api": { target: API, changeOrigin: false } },
  },
  preview: { host: "127.0.0.1", port: 5710 },
  test: {
    expect: { requireAssertions: true },
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
