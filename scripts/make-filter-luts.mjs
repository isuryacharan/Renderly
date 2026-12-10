// Writes the app's own filter pack (packs/builtin/filters) from the looks in filter-luts.mjs:
// pack.json, and per look its filter.json and a 25-point .cube table. Run it after changing a
// look; `filter-luts.test.mjs` fails while the committed files differ from what it makes.
//
//   node scripts/make-filter-luts.mjs

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { packFiles } from "./filter-luts.mjs";

const ROOT = join(import.meta.dirname, "..", "packs/builtin/filters");
rmSync(ROOT, { recursive: true, force: true });
for (const [path, text] of Object.entries(packFiles())) {
  const file = join(ROOT, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
console.log(`wrote ${Object.keys(packFiles()).length} files into ${ROOT}`);
