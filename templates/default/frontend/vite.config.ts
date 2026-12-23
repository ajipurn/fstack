/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type Rolldown } from "vite";
import { APP_NAME, monogram } from "./src/app/brand.ts";

const API = process.env.API_URL ?? "http://127.0.0.1:8710";

/** Model calls can take minutes; Node's default proxy timeouts would cut them off. */
function longRequests(): Plugin {
  return {
    name: "long-requests",
    configureServer(server) {
      const relax = () => {
        const http = server.httpServer as { timeout: number; requestTimeout: number } | null;
        if (!http) return;
        http.timeout = 0;
        http.requestTimeout = 0;
      };
      relax();
      server.httpServer?.once("listening", relax);
    },
  };
}

/**
 * The favicon: the app's initials on its accent, like the logo (src/app/BrandMark.tsx).
 * Drawn from APP_NAME and the accent in tokens.css, so it follows both; inlined into
 * index.html, in dev and in the build.
 */
function favicon(): Plugin {
  return {
    name: "favicon",
    transformIndexHtml() {
      const tokens = readFileSync(new URL("./src/styles/tokens.css", import.meta.url), "utf8");
      const accent = /--accent-base: (#[0-9a-f]{6})/i.exec(tokens)?.[1] ?? "#2f3037";
      const ink = /--accent-ink: (#[0-9a-f]{6}); \/\* fstack:accent-ink/i.exec(tokens)?.[1] ?? "#ffffff";
      const letters = monogram(APP_NAME);
      const size = letters.length > 1 ? 15 : 19;
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
        `<rect width="32" height="32" rx="8" fill="${accent}"/>` +
        `<text x="16" y="16.5" fill="${ink}" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" ` +
        `font-size="${size}" font-weight="600" letter-spacing="${letters.length > 1 ? -0.4 : 0}" ` +
        `text-anchor="middle" dominant-baseline="central">${letters}</text></svg>`;
      const href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      return [{ tag: "link", attrs: { rel: "icon", type: "image/svg+xml", href }, injectTo: "head" }];
    },
  };
}

/**
 * One stylesheet for what pui brings to `src/ui`, whichever page shows it first. The page's
 * JavaScript loads with the page; its CSS can't, because it would come after the app's own
 * (src/styles) and win over what that restyles.
 */
function kitCss(id: string, chunks: Rolldown.ChunkingContext) {
  if (!/\/(node_modules|components\/pui)\/.*\.css$/.test(id)) return null;
  const seen = new Set([id]);
  for (const module of seen) {
    if (module.includes("/src/ui/")) return "kit";
    for (const importer of chunks.getModuleInfo(module)?.importers ?? []) seen.add(importer);
  }
  return null;
}

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } }, // and in tsconfig
  plugins: [react(), tailwindcss(), longRequests(), favicon()],
  server: {
    host: "127.0.0.1",
    port: 5710,
    strictPort: true,
    // Unproxied paths fall through to index.html with a 200 — keep every API prefix here.
    // An API on HTTPS is one elsewhere, found by its own name in Host (nginx.conf does the same).
    proxy: { "/api": { target: API, changeOrigin: API.startsWith("https:"), timeout: 0, proxyTimeout: 0 } },
    // Tests read the API's permission registry from its source (src/test/session.ts).
    fs: process.env.VITEST ? { allow: [".", "../backend/app"] } : undefined,
  },
  preview: { host: "127.0.0.1", port: 5710 },
  build: {
    // Never a font inside the CSS, however small: everyone would download each alphabet, as
    // text gzip can't shrink. As a file, a browser fetches it once a page shows its letters.
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: kitCss, debugName: "kit" }] } } },
  },
  test: { setupFiles: ["src/test/setup.ts"] },
});
