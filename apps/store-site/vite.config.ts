import { defineConfig } from "vite";
import { storeSite } from "./site/plugin";

// The web store (S3.8): every page is generated from the store's index by site/plugin.ts; the only
// script is src/site.ts (the design system's styles and the search box). See site/plugin.ts for
// the settings (which packs, where the app is).
export default defineConfig({
  server: { port: 5190 },
  build: {
    rollupOptions: { input: "src/site.ts" },
  },
  plugins: [storeSite()],
});
