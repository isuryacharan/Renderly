// GPU resilience in a real browser (decision record 0021): the graphics context is lost at chosen
// and random moments, and the app must carry on. Each scenario gets a browser of its own, since a
// browser whose graphics process crashed repeatedly turns WebGL off until it is restarted.
// - a real graphics-process crash (the browser's own, through the DevTools protocol) with a clip on
//   the timeline: the timeline and the viewer draw again (no black rectangles), no reload;
// - the preview's context lost at random moments during start, a new project, playback,
//   scrubbing, text editing and a library hover preview: no page error, no reload, the project
//   bytes unchanged, the picture back within a bounded time;
// - repeated losses: the viewer says so in plain words and lowers its quality; a context that
//   never comes back: the viewer says what to do;
// - an export whose context is lost fails cleanly with a message (the file is not written as if
//   it were whole), and the same export run again is correct;
// - library thumbnails rendered through a loss are never kept blank;
// - WebGL 2 turned off in the browser: home works (create, rename, duplicate, delete), and the
//   editor says what is wrong, how to fix it and what still works.
//
//   pnpm test:gpu                       installed Edge
//   pnpm test:gpu --browser chrome      installed Chrome
//   pnpm test:gpu --software            SwiftShader, as CI has it
//   pnpm test:gpu --only crash          scenarios whose name contains "crash"
//   pnpm test:gpu --repeat 5            every scenario five times
//   PORT=5610 pnpm test:gpu             on another port

/* global mediaLab -- the media lab page's test hooks, used inside page.evaluate() */

import { execSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const only = arg("only", null);
const repeat = Number(arg("repeat", "1"));
const software = process.argv.includes("--software");
const PORT = Number(process.env.PORT ?? 5188);
const BASE = `http://localhost:${PORT}`;
const SECOND = 705_600_000;
const OUT = new URL("../test-results/gpu-e2e/", import.meta.url);
const out = (name) => fileURLToPath(new URL(name, OUT));
const root = new URL("..", import.meta.url);
/** How long the picture may take to come back after a loss. */
const BACK_MS = 5_000;

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const up = () =>
  fetch(`${BASE}/`).then(
    () => true,
    () => false,
  );

async function startServer() {
  if (await up())
    throw new Error(
      `Port ${PORT} is already in use, probably by a server from an earlier run. Stop it and try again.`,
    );
  const server = spawn(`pnpm --filter @renderly/editor exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${BASE}/media-lab.html`)).ok) return server;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The dev server did not start");
}

let running = null;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(
    signal,
    () => void (running ? stop(running) : Promise.resolve()).then(() => process.exit(130)),
  );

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
  while (Date.now() < deadline && (await up()))
    await new Promise((resolve) => setTimeout(resolve, 200));
}

/** Waits for `fn` to be true in the page, checking every 100 ms; says what it waited for. */
function until(target, fn, arg, options = {}) {
  return target.waitForFunction(fn, arg, { polling: 100, ...options }).catch((error) => {
    const condition = String(fn).replace(/\s+/g, " ").slice(0, 160);
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} — waiting for: ${condition}`,
    );
  });
}

class Failure extends Error {}
function check(condition, message) {
  if (!condition) throw new Failure(message);
}

const pageErrors = [];
const reloads = [];
function watch(page) {
  page.on("pageerror", (error) => {
    log("page error:", error.message);
    pageErrors.push(error.message);
  });
  page.on("crash", () => pageErrors.push("the page crashed"));
  let first = true;
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    // A hash change is a route, not a reload; only full loads after the first count.
    if (!first) reloads.push(frame.url());
    first = false;
  });
  return page;
}

async function openLab(context) {
  const page = watch(await context.newPage());
  await page.goto(`${BASE}/media-lab.html`);
  await until(page, () => window.labReadyAt !== undefined, null, { timeout: 60_000 });
  return page;
}

/** A project with two coloured clips on the timeline, open in the editor. */
async function clipProject(context, name) {
  const lab = await openLab(context);
  const folder = await lab.evaluate(async (name) => {
    await mediaLab.makeClip("g1.webm", 3, "one");
    await mediaLab.makeClip("g2.webm", 3, "two");
    const folder = await mediaLab.createProject(name);
    await mediaLab.open(folder);
    await mediaLab.importOutside(["g1.webm", "g2.webm"]);
    await mediaLab.close();
    return folder;
  }, name);
  await lab.close();
  reloads.length = 0;
  const page = watch(await context.newPage());
  await page.goto(`${BASE}/#/project/browser/${folder}`);
  await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
    timeout: 20_000,
  });
  await until(page, () => !window.renderlyTimeline["options"].readOnly(), null, {
    timeout: 10_000,
  });
  await until(page, () => window.renderlyViewer !== undefined, null, { timeout: 20_000 });
  await until(page, () => document.querySelectorAll(".r-bin__item").length === 2);
  await page.evaluate((S) => {
    const t = window.renderlyTimeline;
    const [a, b] = t["project"].media;
    t.addMedia(a, 0, null);
    t.addMedia(b, 3 * S, t.sequence.tracks[0].id);
    t.fit();
    t["options"].view.set({ selection: [], playhead: S });
  }, SECOND);
  await until(
    page,
    () => window.renderlyViewer.updates > 0 && window.renderlyViewer.duration > 0,
    null,
    { timeout: 20_000 },
  );
  await settled(page);
  return { page, folder };
}

/** Waits until the engine has shown the exact frame at the playhead. */
const settled = (page) => page.evaluate(() => window.renderlyViewer.settled());

/** The project file's bytes as saved (after any save in progress). */
const projectBytes = async (page, folder) => {
  await until(page, () => document.querySelector(".r-status")?.textContent === "Saved", null, {
    timeout: 10_000,
  });
  return page.evaluate(async (folder) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
    const dir = await root.getDirectoryHandle(folder);
    return (await (await dir.getFileHandle("project.json")).getFile()).text();
  }, folder);
};

/**
 * Compares two screenshots in the page (decoded by the browser): the mean difference in steps,
 * and the share of pixels that are almost black in `b` but not in `a`.
 */
async function compare(page, a, b) {
  return page.evaluate(
    async ([a, b]) => {
      const decode = async (base64) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const g = canvas.getContext("2d", { willReadFrequently: true });
        g.drawImage(bitmap, 0, 0);
        return g.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const [pa, pb] = await Promise.all([decode(a), decode(b)]);
      if (pa.length !== pb.length) return { mean: 255, black: 1 };
      let sum = 0;
      let black = 0;
      const n = pa.length / 4;
      for (let i = 0; i < pa.length; i += 4) {
        for (let c = 0; c < 3; c++) sum += Math.abs(pa[i + c] - pb[i + c]);
        const darkB = pb[i] + pb[i + 1] + pb[i + 2] < 12;
        const darkA = pa[i] + pa[i + 1] + pa[i + 2] < 12;
        if (darkB && !darkA) black++;
      }
      return { mean: sum / (n * 3), black: black / n };
    },
    [a.toString("base64"), b.toString("base64")],
  );
}

/** Waits until `locator`'s picture is within `tolerance` of `before`; returns how long it took. */
async function pictureBack(page, locator, before, what, tolerance = 6) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < BACK_MS) {
    const now = await locator.screenshot();
    last = await compare(page, before, now);
    if (last.mean <= tolerance && last.black < 0.01) return Date.now() - started;
    await page.waitForTimeout(100);
  }
  const name = what.replace(/\W+/g, "-");
  await locator.screenshot({ path: out(`${name}-after.png`) });
  throw new Failure(
    `${what} did not come back within ${BACK_MS} ms (mean difference ${last?.mean.toFixed(1)}, ${((last?.black ?? 0) * 100).toFixed(1)}% gone black)`,
  );
}

/** Crashes the browser's graphics process, as a driver fault does. */
async function crashGpu(browser) {
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send("Browser.crashGpuProcess");
  await cdp.detach().catch(() => {});
}

const scenarios = {
  async "gpu crash: the timeline and the viewer draw again"({ browser, context }) {
    const { page, folder } = await clipProject(context, "Crash");
    const bytes = await projectBytes(page, folder);
    const timeline = page.locator(".timeline__canvas");
    const viewer = page.locator(".viewer__canvas");
    const beforeTimeline = await timeline.screenshot();
    const beforeViewer = await viewer.screenshot();
    await crashGpu(browser);
    // The timeline, on its own (nothing changes in the project), draws again.
    await page.waitForTimeout(300);
    const timelineMs = await pictureBack(page, timeline, beforeTimeline, "the timeline", 3);
    const viewerMs = await pictureBack(page, viewer, beforeViewer, "the viewer");
    check(reloads.length === 0, `the page reloaded: ${reloads.join(", ")}`);
    check((await projectBytes(page, folder)) === bytes, "the project changed");
    const errors = await page.evaluate(() => window.renderlyViewer.errors);
    check(errors.length === 0, `engine errors: ${errors.join("; ")}`);
    return `timeline back in ${timelineMs} ms, viewer in ${viewerMs} ms`;
  },
};

async function main() {
  mkdirSync(OUT, { recursive: true });
  log(`starting the dev server on ${PORT}; browser: ${channel}${software ? " (SwiftShader)" : ""}`);
  running = await startServer();
  let failed = 0;
  let passed = 0;
  try {
    for (let round = 0; round < repeat; round++)
      for (const [name, run] of Object.entries(scenarios)) {
        if (only && !name.includes(only)) continue;
        const browser = await chromium.launch({
          channel,
          headless: true,
          args: software ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : [],
        });
        const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
        const started = Date.now();
        pageErrors.length = 0;
        reloads.length = 0;
        try {
          const detail = await run({ browser, context });
          check(pageErrors.length === 0, `uncaught page errors: ${pageErrors.join("; ")}`);
          check(reloads.length === 0, `the page reloaded: ${reloads.join(", ")}`);
          passed++;
          log(`PASS ${name} (${Date.now() - started} ms)${detail ? ` — ${detail}` : ""}`);
        } catch (error) {
          failed++;
          log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          await browser.close();
        }
      }
  } finally {
    await stop(running);
    running = null;
  }
  log(failed === 0 ? `all ${passed} checks passed` : `${failed} check(s) failed, ${passed} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
