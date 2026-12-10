// Cold start of the editor app (spec §6.4 "cold start to interactive < 2 s on a warm cache", R.2).
// Builds the app (unless --no-build), serves the build with `vite preview` on PORT, and measures in
// a real browser on a warm cache (each page is loaded once first; then each run is a fresh tab):
// - home: navigation start to the "New project" button on screen;
// - editor: navigation start to an open project saved and its timeline canvas on screen (a new
//   project made once through the app);
// - the bytes of JavaScript the browser loads before home is interactive (the entry and what it
//   imports at once), and the size of the main bundle.
//
//   node scripts/startup.mjs [--runs 7] [--browser msedge|chrome] [--no-build] [--out <file>]

import { execSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";

const root = join(import.meta.dirname, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const runs = Number(arg("runs", "7"));
const channel = arg("browser", "msedge");
const out = arg("out", join(root, "bench-results", "startup.json"));
const PORT = Number(process.env.PORT ?? 5196);
const BASE = `http://localhost:${PORT}`;
const dist = join(root, "apps", "editor", "dist");

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const up = () =>
  fetch(`${BASE}/`).then(
    () => true,
    () => false,
  );
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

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

async function main() {
  if (!process.argv.includes("--no-build")) {
    log("building the editor");
    execSync("pnpm --filter @renderly/editor build", { cwd: root, stdio: "ignore" });
  }
  const entry = /src="\/assets\/([^"]+\.js)"/.exec(
    readFileSync(join(dist, "index.html"), "utf8"),
  )?.[1];
  const mainBytes = entry ? statSync(join(dist, "assets", entry)).size : null;
  if (await up()) throw new Error(`Port ${PORT} is already in use.`);
  const server = spawn(
    `pnpm --filter @renderly/editor exec vite preview --port ${PORT} --strictPort`,
    {
      detached: process.platform !== "win32",
      cwd: root,
      shell: true,
      stdio: "ignore",
    },
  );
  try {
    const deadline = Date.now() + 60_000;
    while (!(await up()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 300));
    const browser = await chromium.launch({
      channel,
      headless: true,
      args: ["--ignore-gpu-blocklist"],
    });
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const home = async () => {
      const page = await context.newPage();
      await page.goto(`${BASE}/#/`);
      const ms = await page.evaluate(
        () =>
          new Promise((resolve) => {
            const look = () => {
              const button = [...document.querySelectorAll("button")].find((b) =>
                /New project/.test(b.textContent ?? ""),
              );
              if (button && button.getBoundingClientRect().width > 0) resolve(performance.now());
              else requestAnimationFrame(look);
            };
            look();
          }),
      );
      // Script bytes the page has loaded by then (decoded size, from the network or a cache).
      const bytes = await page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .filter((e) => e.initiatorType === "script" || e.name.endsWith(".js"))
          .reduce((sum, e) => sum + e.decodedBodySize, 0),
      );
      return { page, ms, bytes };
    };
    // A project, made through home.
    const first = await home();
    await first.page.getByRole("button", { name: "New project" }).click();
    await first.page.keyboard.type("Startup");
    await first.page.keyboard.press("Enter");
    await first.page.waitForFunction(() => location.hash.startsWith("#/project/"), null, {
      timeout: 30_000,
    });
    const projectHash = await first.page.evaluate(() => location.hash);
    await first.page.close();
    const editor = async () => {
      const page = await context.newPage();
      await page.goto(`${BASE}/${projectHash}`);
      const ms = await page.evaluate(
        () =>
          new Promise((resolve) => {
            const look = () => {
              const canvas = document.querySelector(".r-timeline canvas, canvas");
              const ready =
                document.querySelector(".r-status")?.textContent === "Saved" &&
                canvas &&
                canvas.getBoundingClientRect().width > 0;
              if (ready) resolve(performance.now());
              else requestAnimationFrame(look);
            };
            look();
          }),
      );
      return { page, ms };
    };
    // Warm the cache (and let the service worker install), then measure fresh tabs.
    (await home()).page.close();
    (await editor()).page.close();
    const homes = [];
    const editors = [];
    let homeBytes = 0;
    for (let i = 0; i < runs; i++) {
      const h = await home();
      homes.push(h.ms);
      homeBytes = h.bytes;
      await h.page.close();
      const e = await editor();
      editors.push(e.ms);
      await e.page.close();
    }
    await browser.close();
    const report = {
      date: new Date().toISOString(),
      commit: execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim(),
      browser: channel,
      mainBundleBytes: mainBytes,
      homeScriptBytes: homeBytes,
      homeMs: { median: Math.round(median(homes)), all: homes.map(Math.round) },
      editorMs: { median: Math.round(median(editors)), all: editors.map(Math.round) },
    };
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(report, null, 2));
    log(`main bundle ${mainBytes} bytes; scripts loaded for home ${homeBytes} bytes`);
    log(`home interactive: median ${report.homeMs.median} ms (${report.homeMs.all.join(", ")})`);
    log(
      `editor with a project: median ${report.editorMs.median} ms (${report.editorMs.all.join(", ")})`,
    );
    log(
      report.homeMs.median < 2000 && report.editorMs.median < 2000
        ? "  PASS cold start < 2 s"
        : "  FAIL cold start < 2 s",
    );
  } finally {
    await stop(server);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
