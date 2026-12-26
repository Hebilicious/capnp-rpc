import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import cssforge from "@hebilicious/cssforge-unplugin/vite";
import { cloudflare } from "@vaporpress/cloudflare";
import { defineConfig } from "vite";
import { siteFiles, vaporpress } from "vaporpress/vite";
import { highlight } from "./src/highlight.ts";
import { socialCard } from "./src/social-card.ts";

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url));

const readVersion = () => {
  const raw: unknown = JSON.parse(readFileSync(path("../package.json"), "utf8"));
  if (typeof raw === "object" && raw !== null && "version" in raw && typeof raw.version === "string") {
    return raw.version === "0.0.0" ? "0.1.0" : raw.version;
  }
  return "0.1.0";
};

const inserts: Record<string, string> = {
  "%CAPNP_TYPESCRIPT_VERSION%": readVersion(),
};

export default defineConfig({
  plugins: [
    cssforge({ config: path("cssforge.config.ts") }),
    vaporpress({
      root: path("."),
      app: "src/app.ts",
      pages: "content",
      disablePlugins: ["acidcat"],
      site: "https://capnp-typescript.hebilicious.workers.dev",
      markdown: {
        highlight,
        transformSource: (source) => Object.entries(inserts).reduce((text, [name, value]) => text.replaceAll(name, value), source),
      },
      headHtml: '<meta name="color-scheme" content="light"><meta name="theme-color" content="#f8fbff"><link rel="icon" href="/favicon.svg" type="image/svg+xml">',
      plugins: [
        siteFiles({
          strict: true,
          cards: true,
          fonts: [
            "node_modules/@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff2",
            "node_modules/@fontsource/space-grotesk/files/space-grotesk-latin-400-normal.woff2",
            "node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-600-normal.woff2",
          ],
          card: socialCard,
          llmsSections: { "/docs/": "Documentation" },
        }),
        cloudflare({ worker: { name: "capnp-typescript", compatibilityDate: "2026-12-01", workersDev: true } }),
      ],
    }),
  ],
});
