// The installable app (S2.11): a web app manifest, an icon and a service worker, written into
// production builds only. The dev server has none of them, and the app registers the worker only
// in production (src/pwa.ts).
//
// The manifest's colours and the icon come from the design tokens, so they follow the theme's
// values instead of repeating them.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { colors } from "@renderly/ui/tokens";
import type { Plugin } from "vite";
import { contentSecurityPolicy, headersFile, type HostingConfig } from "./headers";

const dark = colors.dark;

/** The app icon: the accent square with a play mark, on the token colours. */
export function iconSvg(): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">',
    `<rect width="512" height="512" rx="96" fill="${dark.accent}"/>`,
    `<path d="M196 150 L370 256 L196 362 Z" fill="${dark.onAccent}" stroke="${dark.onAccent}" stroke-width="28" stroke-linejoin="round"/>`,
    "</svg>",
  ].join("");
}

export function manifest(): string {
  return JSON.stringify(
    {
      name: "Renderly",
      short_name: "Renderly",
      description: "A video editor that runs in the browser. Your media stays on your device.",
      id: "./",
      start_url: "./",
      scope: "./",
      display: "standalone",
      background_color: dark.bg,
      theme_color: dark.bg,
      icons: [
        { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
        { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
      ],
    },
    null,
    2,
  );
}

/**
 * Whether a bundle item belongs to the speech recognition runtime (S4.7), loaded on demand. Worker
 * chunks come from their own build and reach this bundle as assets, so they are told by name.
 */
function speechRuntime(item: { fileName: string } | undefined): boolean {
  return (
    !!item && /(^|\/)(ort-wasm[^/]*\.(wasm|mjs)|transformers\.web-[^/]*\.js)$/.test(item.fileName)
  );
}

/** The speech-model hosts the app downloads from (packages/ai/models.json). */
function modelSources(): string[] {
  const models = JSON.parse(
    readFileSync(new URL("../../../packages/ai/models.json", import.meta.url), "utf8"),
  ) as { source?: string };
  return models.source ? [models.source] : [];
}

/**
 * Refuses a build whose pack store would be read without checking the index's signature: a store
 * address and no registry key (security review, finding M2). `RENDERLY_ALLOW_UNSIGNED_STORE=1`
 * allows it, for a test store.
 */
export function checkStoreKeys(env: Record<string, string | undefined>): string | null {
  if (!env["VITE_RENDERLY_STORE_URL"]) return null;
  if ((env["VITE_RENDERLY_STORE_KEYS"] ?? "").trim()) return null;
  if (env["RENDERLY_ALLOW_UNSIGNED_STORE"] === "1") return null;
  return (
    "VITE_RENDERLY_STORE_URL is set but VITE_RENDERLY_STORE_KEYS is not: the store's index would " +
    "not be checked. Give the registry's public key, or set RENDERLY_ALLOW_UNSIGNED_STORE=1 for a test store."
  );
}

export function pwa(): Plugin {
  let hosting: HostingConfig | null = null;
  return {
    name: "renderly-pwa",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      const env = { ...process.env, ...config.env } as Record<string, string | undefined>;
      const problem = checkStoreKeys(env);
      if (problem) throw new Error(problem);
      hosting = {
        base: config.base,
        storeUrl: env["VITE_RENDERLY_STORE_URL"],
        fontMirror: env["VITE_RENDERLY_FONT_MIRROR"],
        diagnosticsUrl: env["VITE_RENDERLY_DIAGNOSTICS_URL"],
        modelSources: modelSources(),
        extraConnect: (env["RENDERLY_CSP_CONNECT"] ?? "").split(/\s+/).filter(Boolean),
      };
    },
    transformIndexHtml() {
      return [
        { tag: "link", attrs: { rel: "manifest", href: "manifest.webmanifest" }, injectTo: "head" },
        {
          tag: "link",
          attrs: { rel: "icon", href: "icon.svg", type: "image/svg+xml" },
          injectTo: "head",
        },
        { tag: "meta", attrs: { name: "theme-color", content: dark.bg }, injectTo: "head" },
      ];
    },
    generateBundle(_options, bundle) {
      if (!hosting) throw new Error("the hosting settings were not read");
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: manifest() });
      // The headers a host must send (pwa/headers.ts); the policy also goes into the service
      // worker, which adds it to responses that come without one.
      this.emitFile({ type: "asset", fileName: "_headers", source: headersFile(hosting) });
      this.emitFile({ type: "asset", fileName: "icon.svg", source: iconSvg() });
      const files = [
        ...new Set([
          "index.html",
          "manifest.webmanifest",
          "icon.svg",
          // Pack archives and previews are fetched when used, not at install (packs/plugin.ts):
          // only the catalogue's index is part of the app.
          // The speech recognition runtime (~27 MB of WebAssembly and its JavaScript) is fetched the
          // first time something is transcribed, and kept by the worker from then on.
          ...Object.keys(bundle).filter(
            (name) =>
              !name.endsWith(".map") &&
              // The host reads `_headers`; it is not served (Netlify answers 404 for it).
              name !== "_headers" &&
              (!name.startsWith("packs/") || name === "packs/index.json") &&
              !speechRuntime(bundle[name]),
          ),
        ]),
      ].sort();
      const hash = createHash("sha256");
      for (const name of files) {
        hash.update(name);
        const item = bundle[name];
        if (item?.type === "asset") hash.update(item.source);
        else if (item?.type === "chunk") hash.update(item.code);
      }
      const template = readFileSync(new URL("./sw.js", import.meta.url), "utf8");
      const source = template
        .replace('"__RENDERLY_VERSION__"', JSON.stringify(hash.digest("hex").slice(0, 16)))
        .replace('"__RENDERLY_FILES__"', JSON.stringify(files))
        .replace('"__RENDERLY_CSP__"', JSON.stringify(contentSecurityPolicy(hosting)));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}
