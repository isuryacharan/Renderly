import { resolve } from "node:path";
import { defineConfig } from "vite";
import { hostileProbe } from "./hostile-probe-plugin";
import { testMedia } from "./test-media-plugin";
import { textFonts } from "./text-fonts-plugin";

// Cross-origin isolation is required for SharedArrayBuffer (the audio ring buffer in S0.4)
// and for precise performance timers. Both the dev server and the preview server send it.
const crossOriginIsolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [
    // RENDERLY_TEST_MEDIA points at test media elsewhere (a worktree reads the main checkout's).
    testMedia(process.env.RENDERLY_TEST_MEDIA ?? resolve(import.meta.dirname, "../../test-media")),
    hostileProbe(),
    textFonts(resolve(import.meta.dirname, "../../.cache/fonts")),
  ],
  server: { headers: crossOriginIsolation },
  preview: { headers: crossOriginIsolation },
  worker: { format: "es" },
  build: {
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"),
        decode: resolve(import.meta.dirname, "decode.html"),
        preview: resolve(import.meta.dirname, "preview.html"),
        storage: resolve(import.meta.dirname, "storage.html"),
        golden: resolve(import.meta.dirname, "golden.html"),
        previews: resolve(import.meta.dirname, "previews.html"),
        scripted: resolve(import.meta.dirname, "scripted.html"),
        export: resolve(import.meta.dirname, "export.html"),
        text: resolve(import.meta.dirname, "text.html"),
        retime: resolve(import.meta.dirname, "retime.html"),
      },
    },
  },
});
