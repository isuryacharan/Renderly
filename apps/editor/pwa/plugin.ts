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

/** Whether a bundle item belongs to the speech recognition runtime (S4.7), loaded on demand. */
function speechRuntime(
  item: { type: string; fileName: string; moduleIds?: readonly string[] } | undefined,
): boolean {
  if (!item) return false;
  if (/(^|\/)ort-wasm[^/]*\.(wasm|mjs)$/.test(item.fileName)) return true;
  return (
    item.type === "chunk" &&
    (item.moduleIds ?? []).some((id) =>
      /[\\/](@huggingface[\\/]transformers|onnxruntime-web)[\\/]/.test(id),
    )
  );
}

export function pwa(): Plugin {
  return {
    name: "renderly-pwa",
    apply: "build",
    enforce: "post",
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
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: manifest() });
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
        .replace('"__RENDERLY_FILES__"', JSON.stringify(files));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}
