import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";
import globals from "globals";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/coverage/**", "docs/design-system/preview/**", ".claude/**"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ["**/*.{js,mjs}"],
    languageOptions: { globals: globals.node },
  },
  {
    // The benchmark and storage runners send functions into the page; they run with browser globals.
    files: [
      "scripts/bench.mjs",
      "scripts/storage-e2e.mjs",
      "scripts/editor-e2e.mjs",
      "scripts/media-e2e.mjs",
      "scripts/timeline-e2e.mjs",
      "scripts/golden-e2e.mjs",
      "scripts/export-e2e.mjs",
      "scripts/app-e2e.mjs",
      "scripts/make-pack-previews.mjs",
    ],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // The app's service worker (S2.11) runs in a service worker scope.
    files: ["apps/editor/pwa/sw.js"],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    // Tests index into arrays they just filled; a failed assertion is the right error there.
    files: ["**/*.test.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
  prettier,
);
