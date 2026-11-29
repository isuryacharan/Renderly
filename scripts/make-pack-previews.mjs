// Library previews: renders each item of the app's own packs and of the example packs over the
// preview footage (packs/previews/footage) with the real compositor (apps/spike/previews.html),
// and writes a looping WebM and a still WebP per item into packs/previews/items/<pack>@<version>/.
// The editor's pack catalogue (apps/editor/packs/plugin.ts) lists them. Run it when an item is
// created or changes version; items that already have both files are skipped unless --all.
//
//   node scripts/make-pack-previews.mjs            missing previews only, installed Edge
//   node scripts/make-pack-previews.mjs --all      every item again
//   node scripts/make-pack-previews.mjs --browser chrome

import { execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const all = process.argv.includes("--all");
const root = join(import.meta.dirname, "..");
const OUT = join(root, "packs/previews/items");
const PORT = Number(process.env.PORT ?? 5186);
const BASE = `http://localhost:${PORT}`;

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const up = () =>
  fetch(`${BASE}/`).then(
    () => true,
    () => false,
  );

async function startServer() {
  if (await up())
    throw new Error(`Port ${PORT} is already in use. Stop that server and try again.`);
  const server = spawn(`pnpm --filter @renderly/spike exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => void stop(server).then(() => process.exit(130)));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await up()) return server;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Dev server did not start");
}

async function stop(server) {
  if (process.platform === "win32") {
    try {
      execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: "ignore" });
    } catch {
      // already gone
    }
  } else {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      server.kill();
    }
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && (await up())) await new Promise((r) => setTimeout(r, 200));
}

/** `pack/item@version` to the files' base path. */
function basePath(key) {
  const m = /^(.+)\/(.+)@(\d+\.\d+\.\d+)$/.exec(key);
  if (!m) throw new Error(`Not an item key: ${key}`);
  const [, pack, item, version] = m;
  return { dir: join(OUT, `${pack}@${version}`), file: item };
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({ channel, headless: true });
  let failed = 0;
  let total = 0;
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`${BASE}/previews.html`);
    await page.waitForFunction(() => window.renderlyPreviews || window.previewsError, null, {
      timeout: 120_000,
    });
    const loadError = await page.evaluate(() => window.previewsError);
    if (loadError) throw new Error(`the previews page did not load: ${loadError}`);
    const keys = await page.evaluate(() => window.renderlyPreviews.keys());
    for (const key of keys) {
      const { dir, file } = basePath(key);
      const webm = join(dir, `${file}.webm`);
      const webp = join(dir, `${file}.webp`);
      if (!all && existsSync(webm) && existsSync(webp)) continue;
      const result = await page.evaluate((k) => window.renderlyPreviews.render(k), key);
      if (result.errors.length > 0) {
        failed++;
        log(`FAIL ${key}: ${result.errors.join("; ")}`);
        continue;
      }
      mkdirSync(dir, { recursive: true });
      const video = Buffer.from(result.webm, "base64");
      const still = Buffer.from(result.webp, "base64");
      writeFileSync(webm, video);
      writeFileSync(webp, still);
      total += video.length + still.length;
      log(
        `${key}: ${(video.length / 1024).toFixed(1)} KB WebM, ${(still.length / 1024).toFixed(1)} KB WebP`,
      );
    }
    if (pageErrors.length > 0) {
      failed++;
      log(`FAIL page errors: ${pageErrors.join("; ")}`);
    }
  } finally {
    await browser.close();
    await stop(server);
  }
  log(`wrote ${(total / 1024).toFixed(1)} KB${failed ? `; ${failed} failed` : ""}`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
