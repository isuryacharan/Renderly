import { defineConfig } from "vite";
import { packCatalogue } from "./packs/plugin";
import { pwa } from "./pwa/plugin";

// Cross-origin isolation: SharedArrayBuffer (the audio clock) and precise timers need it.
const crossOriginIsolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  server: { port: 5180, headers: crossOriginIsolation },
  preview: { port: 5180, headers: crossOriginIsolation },
  worker: { format: "es" },
  // The pack catalogue (index, archives, previews) at packs/, and the manifest and the service
  // worker in production builds only (S2.11).
  plugins: [packCatalogue(), pwa()],
  // Scan the dev-only media lab too, so its dependencies are bundled at start-up instead of on its
  // first visit (which reloads the page in the middle of a test).
  // three.js is imported only by the engine's render worker, which the scan does not follow, and it
  // is the engine's dependency, not the app's: name it through the engine (Vite's "linked > dep").
  optimizeDeps: {
    entries: ["index.html", "media-lab.html", "ai-lab.html"],
    include: [
      "@renderly/engine > three",
      "@renderly/ai > @huggingface/transformers",
      "@renderly/text > harfbuzzjs",
      "@renderly/text > bidi-js",
      "@renderly/text > linebreak",
    ],
  },
});
