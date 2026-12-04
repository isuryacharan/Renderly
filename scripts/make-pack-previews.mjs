// Library previews: renders each item of the app's own packs and of the example packs over the
// preview footage (packs/previews/footage) with the real compositor (apps/spike/previews.html),
// and writes a looping WebM and a still WebP per item into packs/previews/items/<pack>@<version>/.
// The editor's pack catalogue (apps/editor/packs/plugin.ts) lists them. Run it when an item is
// created or changes version; items that already have both files are skipped unless --all.
// The server and page driving is shared with `renderly-pack preview` (packages/cli/src/previews.ts).
//
//   node scripts/make-pack-previews.mjs            missing previews only, installed Edge
//   node scripts/make-pack-previews.mjs --all      every item again
//   node scripts/make-pack-previews.mjs --browser chrome

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { join } from "node:path";

register("../packages/cli/bin/ts-hooks.mjs", import.meta.url);
const { openPreviews, previewPaths } = await import("../packages/cli/src/previews.ts");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const all = process.argv.includes("--all");
const OUT = join(import.meta.dirname, "..", "packs/previews/items");
const port = Number(process.env.PORT ?? 5186);

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function main() {
  const session = await openPreviews({ channel, port });
  let failed = 0;
  let total = 0;
  try {
    for (const key of await session.keys()) {
      const { dir, webm, webp } = previewPaths(OUT, key);
      if (!all && existsSync(webm) && existsSync(webp)) continue;
      const result = await session.render(key);
      if (result.errors.length > 0) {
        failed++;
        log(`FAIL ${key}: ${result.errors.join("; ")}`);
        continue;
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(webm, result.webm);
      writeFileSync(webp, result.webp);
      total += result.webm.length + result.webp.length;
      log(
        `${key}: ${(result.webm.length / 1024).toFixed(1)} KB WebM, ${(result.webp.length / 1024).toFixed(1)} KB WebP`,
      );
    }
    const pageErrors = session.pageErrors();
    if (pageErrors.length > 0) {
      failed++;
      log(`FAIL page errors: ${pageErrors.join("; ")}`);
    }
  } finally {
    await session.close();
  }
  log(`wrote ${(total / 1024).toFixed(1)} KB${failed ? `; ${failed} failed` : ""}`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
