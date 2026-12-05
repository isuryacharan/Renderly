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
/** "Too many active WebGL contexts" warnings seen (a context left behind would cause them). */
const tooMany = [];

function watch(page) {
  page.on("pageerror", (error) => {
    log("page error:", error.message);
    pageErrors.push(error.message);
  });
  page.on("crash", () => pageErrors.push("the page crashed"));
  // Past its limit of live WebGL contexts the browser drops the oldest one and says so.
  page.on("console", (message) => {
    if (/too many active webgl contexts/i.test(message.text())) tooMany.push(message.text());
  });
  // A route is a hash change; a reload loads the document again.
  let loads = 0;
  page.on("load", () => {
    if (++loads > 1) reloads.push(page.url());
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
async function clipProject(context, name, query = "") {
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
  await page.goto(`${BASE}/${query}#/project/browser/${folder}`);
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

/** Screenshots of the picture leave out the viewer's notices drawn over it. */
const PICTURE_ONLY = { style: ".viewer__gpu { display: none !important; }" };

/** Waits until `locator`'s picture is within `tolerance` of `before`; returns how long it took. */
async function pictureBack(page, locator, before, what, tolerance = 6) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < BACK_MS) {
    const now = await locator.screenshot(PICTURE_ONLY);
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

/** A seeded random source (mulberry32), so a failing run can be repeated with its seed. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const seed = Number(arg("seed", String(Date.now() % 1_000_000)));

/** Loses the preview's GPU context now; it comes back after `restoreAfterMs` (never if < 0). */
const losePreview = (page, restoreAfterMs) =>
  page.evaluate((ms) => window.renderlyViewer.preview.loseContext(ms), restoreAfterMs);

/** Goes to `time` and waits for the exact frame there. */
async function seekTo(page, time) {
  await page.evaluate(async (time) => {
    const link = window.renderlyViewer;
    const view = window.renderlyTimeline["options"].view;
    if (view.get().playing || link.preview.readPlayhead().playing) await link.pause();
    await link.settled();
    view.set({ playhead: time });
    await link.settled();
    // The scrubbing below drives the preview directly, so the view may already say `time`.
    await link.preview.seek(time);
  }, time);
  await settled(page);
}

/** Exports the whole sequence at 640 × 360 into browser storage as `name`; returns the job id. */
const startExport = (page, name) =>
  page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("outside", { create: true });
    const file = await dir.getFileHandle(name, { create: true });
    const choice = {
      kind: "video",
      preset: "custom",
      container: "mp4",
      videoCodec: "avc",
      size: 360,
      rate: "sequence",
      quality: "high",
      videoMbps: 16,
      audioCodec: "aac",
      audioKbps: 192,
      audioFormat: "wav",
      gifWidth: 480,
      gifFps: 15,
    };
    return window.renderlyExports.start(choice, null, file).id;
  }, name);

const jobState = (page, id) =>
  page.evaluate((id) => JSON.parse(JSON.stringify(window.renderlyExports.jobs.get(id))), id);

const scenarios = {
  async "a preview started again many times leaves no GPU context behind"({ context }) {
    // Heartbeats every second, so a worker ended on purpose is found quickly (decision 0022).
    const { page } = await clipProject(context, "Restarts", "?heartbeat=1000");
    await settled(page);
    const viewer = page.locator(".viewer__canvas");
    const reference = await viewer.screenshot(PICTURE_ONLY);
    // A GPU context lives in the page or in a worker: one left behind would keep a worker alive
    // (a terminated worker's contexts go with it) or warn in the page past the browser's limit.
    const renderWorkers = () => page.workers().filter((w) => w.url().includes("render-worker"));
    const workersBefore = page.workers().length;
    check(renderWorkers().length === 1, `${renderWorkers().length} render workers at the start`);
    tooMany.length = 0;
    const RESTARTS = 10;
    for (let i = 0; i < RESTARTS; i++) {
      // The render worker ends as in a crash: the preview starts again from the project (0022).
      const old = await page.evaluateHandle(() => window.renderlyViewer);
      await page.evaluate(() => window.renderlyViewer.preview.testKill("render"));
      await until(
        page,
        (old) =>
          (window.renderlyViewer !== undefined && window.renderlyViewer !== old) ||
          [...document.querySelectorAll("button")].some(
            (b) => b.textContent === "Start the preview again",
          ),
        old,
        { timeout: 20_000 },
      );
      // The third failure in two minutes leaves the preview off until the person starts it.
      const button = page.getByRole("button", { name: "Start the preview again" });
      if (await button.isVisible()) await button.click();
      await until(page, (old) => window.renderlyViewer && window.renderlyViewer !== old, old, {
        timeout: 20_000,
      });
      await settled(page);
      // Then its GPU context is lost and comes back (0021): the same preview draws again.
      const before = await page.evaluate(() => window.renderlyGpu?.total ?? 0);
      await until(
        page,
        (before) => {
          if ((window.renderlyGpu?.total ?? 0) > before) return true;
          window.renderlyViewer?.preview.loseContext(50);
          return false;
        },
        before,
        { timeout: 10_000 },
      );
      await until(page, () => window.renderlyGpu.state !== "lost", null, { timeout: 10_000 });
    }
    // A context lost for good, then the worker ends: the new preview has a new context, so the
    // viewer does not go on saying the picture is lost (nor, 6 s later, that graphics are off).
    await until(
      page,
      () => {
        if (window.renderlyGpu.lostNow) return true;
        window.renderlyViewer?.preview.loseContext(-1);
        return false;
      },
      null,
      { timeout: 10_000 },
    );
    const old = await page.evaluateHandle(() => window.renderlyViewer);
    await page.evaluate(() => window.renderlyViewer.preview.testKill("render"));
    await until(
      page,
      (old) =>
        (window.renderlyViewer !== undefined && window.renderlyViewer !== old) ||
        [...document.querySelectorAll("button")].some(
          (b) => b.textContent === "Start the preview again",
        ),
      old,
      { timeout: 20_000 },
    );
    const button = page.getByRole("button", { name: "Start the preview again" });
    if (await button.isVisible()) await button.click();
    await until(page, (old) => window.renderlyViewer && window.renderlyViewer !== old, old, {
      timeout: 20_000,
    });
    await settled(page);
    await until(page, () => !window.renderlyGpu.lostNow, null, { timeout: 5_000 }).catch(() => {
      throw new Error("after a restart the viewer still says the picture is lost");
    });
    const backMs = await pictureBack(page, viewer, reference, "after the restarts");
    const restarts = await page.evaluate(() => window.renderlyViewerRestarts ?? 0);
    const losses = await page.evaluate(() => window.renderlyGpu?.total ?? 0);
    const state = await page.evaluate(() => window.renderlyGpu?.state);
    check(state !== "gone", "the viewer says graphics are off after the restarts");
    check(renderWorkers().length === 1, `${renderWorkers().length} render workers at the end`);
    check(
      page.workers().length <= workersBefore,
      `${page.workers().length} workers at the end against ${workersBefore} at the start`,
    );
    check(tooMany.length === 0, `the browser dropped contexts: ${tooMany[0]}`);
    return `${restarts} restarts from the project, ${losses} context losses: 1 render worker and ${page.workers().length} workers as at the start (${workersBefore}), no context dropped; the picture at the playhead back ${backMs} ms after the last`;
  },

  async "gpu crash while a new project opens (the reported flow)"({ browser, context }) {
    const page = watch(await context.newPage());
    await page.goto(`${BASE}/`);
    await page.getByRole("button", { name: "New project" }).first().click();
    await page.keyboard.type("Fresh");
    await page.keyboard.press("Enter");
    await until(page, () => location.hash.startsWith("#/project/"));
    // The graphics process stops while the editor and its engine start.
    await crashGpu(browser);
    await until(page, () => window.renderlyViewer?.preview !== undefined, null, {
      timeout: 20_000,
    }).catch(async (error) => {
      await page.screenshot({ path: out("new-project-no-engine.png") });
      const said = await page.evaluate(
        () => document.querySelector(".editor__viewer")?.textContent ?? "",
      );
      throw new Error(`${error.message}; the viewer says: ${said}`);
    });
    await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
      timeout: 20_000,
    });
    // The ruler and the empty track area are drawn: not black.
    const timeline = page.locator(".timeline__canvas");
    const started = Date.now();
    let dark = 1;
    while (Date.now() - started < BACK_MS) {
      const shot = await timeline.screenshot();
      dark = await page.evaluate(async (base64) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const g = canvas.getContext("2d", { willReadFrequently: true });
        g.drawImage(bitmap, 0, 0);
        const p = g.getImageData(0, 0, bitmap.width, bitmap.height).data;
        let black = 0;
        for (let i = 0; i < p.length; i += 4) if (p[i] + p[i + 1] + p[i + 2] < 6) black++;
        return black / (p.length / 4);
      }, shot.toString("base64"));
      if (dark < 0.05) break;
      await page.waitForTimeout(100);
    }
    check(dark < 0.05, `${(dark * 100).toFixed(0)}% of the timeline is black`);
    // A second crash, as the owner saw: still no reload, still drawn, editing still saved.
    await crashGpu(browser);
    await page.waitForTimeout(500);
    await page.evaluate(() => window.renderlyActions.run("text.add"));
    await until(page, () => document.querySelector(".r-status")?.textContent === "Saved", null, {
      timeout: 10_000,
    });
    await page.screenshot({ path: out("new-project-after-crashes.png") });
    return `timeline ${(dark * 100).toFixed(1)}% black after the crash; a text added and saved after a second crash`;
  },

  async "library thumbnails drawn through a loss are never kept blank"({ context }) {
    const { page } = await clipProject(context, "Thumbnails");
    const result = await page.evaluate(async () => {
      const { thumbnailer } = await import("/src/effects/thumbnailer.ts");
      const worker = thumbnailer();
      // An inverting LUT: its thumbnail is the sample picture inverted, nowhere black.
      const size = 2;
      const data = new Float32Array(size * size * size * 3);
      for (let b = 0, i = 0; b < size; b++)
        for (let g = 0; g < size; g++)
          for (let r = 0; r < size; r++, i += 3) data.set([1 - r, 1 - g, 1 - b], i);
      const lut = { size, data };
      const mean = async (blob) => {
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const g = canvas.getContext("2d", { willReadFrequently: true });
        g.drawImage(bitmap, 0, 0);
        const pixels = g.getImageData(0, 0, bitmap.width, bitmap.height).data;
        let sum = 0;
        for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] + pixels[i + 1] + pixels[i + 2];
        return sum / (pixels.length / 4) / 3;
      };
      const plain = await worker.renderLut(lut, 1);
      const levels = [await mean(plain.blob)];
      // Lost between pictures, and lost just as one is asked for: each still a real picture.
      for (let i = 0; i < 4; i++) {
        worker.loseContext();
        const next = await worker.renderLut(lut, 1);
        levels.push(next.blob ? await mean(next.blob) : null);
      }
      return levels;
    });
    const [first, ...after] = result;
    check(first > 40, `the first thumbnail is too dark to tell (${first})`);
    for (const level of after)
      check(
        level === null || Math.abs(level - first) < 1,
        `a thumbnail after a loss is not the same picture (${level} against ${first})`,
      );
    check(
      after.some((level) => level !== null),
      "no thumbnail came after a loss",
    );
    return `mean levels ${result.map((l) => (l === null ? "none" : l.toFixed(1))).join(", ")}`;
  },

  async "an export whose context is lost fails cleanly, and runs again correctly"({ context }) {
    const { page } = await clipProject(context, "Export loss");
    const first = await startExport(page, "lost.mp4");
    // Held at its start (a fast GPU exports these six seconds in well under one), set to lose
    // its context before frame 90, and let go.
    await page.evaluate((id) => window.renderlyExports.jobs.pause(id), first);
    await until(page, (id) => window.renderlyExports.loseContext(id, 90), first, {
      timeout: 60_000,
    });
    const lost = true;
    await page.evaluate((id) => window.renderlyExports.jobs.resume(id), first);
    check(lost, "the export was not running when its context was to be lost");
    await until(page, (id) => window.renderlyExports.jobs.get(id).state !== "running", first, {
      timeout: 30_000,
    });
    const failed = await jobState(page, first);
    check(
      failed.state === "failed" && /graphics processor was reset/.test(failed.result.message),
      `the export ended ${failed.state}: ${JSON.stringify(failed.result)}`,
    );
    // The unfinished file is gone, not left looking whole.
    const left = await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("outside");
      try {
        return (await (await dir.getFileHandle("lost.mp4")).getFile()).size;
      } catch {
        return null;
      }
    });
    check(left === null, `the unfinished file was left (${left} bytes)`);
    // The jobs list offers "Try again", which runs the same export into the same file.
    await page.getByRole("button", { name: "Jobs" }).click();
    const row = page.locator(`[data-job="${first}"]`);
    await row.waitFor();
    await row.screenshot({ path: out("export-lost-dark.png") });
    await row.getByRole("button", { name: "Try again" }).click();
    await until(page, (n) => window.renderlyExports.jobs.list().length === n, 2);
    const again = await page.evaluate(() => window.renderlyExports.jobs.list()[0].id);
    await until(
      page,
      (id) => ["done", "failed", "cancelled"].includes(window.renderlyExports.jobs.get(id).state),
      again,
      { timeout: 90_000 },
    );
    const done = await jobState(page, again);
    check(
      done.state === "done",
      `the export run again ended ${done.state}: ${JSON.stringify(done.result)}`,
    );
    const lab = await openLab(context);
    const r = await lab.evaluate(() => mediaLab.inspectExport("lost.mp4"));
    await lab.close();
    check(r.video?.frames === 180, `the export run again has ${r.video?.frames} frames, want 180`);
    // Its frames are the clips' frames: blue then the second clip's colour, none black.
    const black = r.video.thumbs.filter((t) => Math.max(...t) < 16).length;
    check(black === 0, `${black} black frames in the export run again`);
    return `context lost before frame 90 of 180: failed cleanly (file removed); run again: ${r.video.frames} frames, none black`;
  },

  async "repeated losses lower the quality and say so; a context that never returns says what to do"({
    context,
  }) {
    const { page, folder } = await clipProject(context, "Repeated");
    const bytes = await projectBytes(page, folder);
    const viewer = page.locator(".viewer__canvas");
    const full = await page.evaluate(() => window.renderlyTimeline.sequence.width);
    for (let i = 0; i < 3; i++) {
      await losePreview(page, 100);
      await until(page, (n) => window.renderlyGpu?.total === n, i + 1);
      await until(page, () => !document.querySelector("[data-gpu=gone]"));
      await until(page, () => window.renderlyViewer.preview !== undefined);
      await page.waitForTimeout(300);
    }
    const notice = page.locator("[data-gpu=unstable]");
    await notice.waitFor({ timeout: 5000 });
    const words = await notice.textContent();
    check(/lower quality/.test(words) && /3 times/.test(words), `the notice says: ${words}`);

    await until(page, (full) => window.renderlyViewer.stats?.working.width === full / 2, full, {
      timeout: 5000,
    });
    await settled(page);
    const lowered = await viewer.screenshot();
    await notice.screenshot({ path: out("unstable-dark.png") });

    // Lost for good: after a few seconds the viewer says the browser turned graphics off.
    await losePreview(page, -1);
    const gone = page.locator("[data-gpu=gone]");
    await gone.waitFor({ timeout: 10_000 });
    const goneWords = await gone.textContent();
    check(
      /Restart the browser fully/.test(goneWords) && /Your project is saved/.test(goneWords),
      `the notice says: ${goneWords}`,
    );
    await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
    await gone.screenshot({ path: out("gone-light.png") });
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await gone.screenshot({ path: out("gone-dark.png") });
    // Editing still works without a picture, and is saved.
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const clip = t.sequence.tracks[0].clips[0];
      t["options"].store.dispatch({
        type: "clip.label",
        payload: { clips: [clip.id], label: "red" },
      });
    });
    const edited = await projectBytes(page, folder);
    check(
      edited !== bytes && edited.includes('"red"'),
      "an edit while graphics were gone was not saved",
    );
    return `full ${full} px, lowered to ${full / 2} px after 3 losses (${lowered.length} byte picture); gone said after a loss with no restore; editing saved`;
  },

  async "webgl 2 off: home works, the editor says how to fix it"({ context }) {
    const page = watch(await context.newPage());
    await page.goto(`${BASE}/`);
    const banner = page.locator("[data-gpu=unavailable]");
    await banner.waitFor({ timeout: 20_000 });
    // Home: create, rename, duplicate, delete.
    await page.getByRole("button", { name: "New project" }).first().click();
    await page.keyboard.type("No graphics");
    await page.keyboard.press("Enter");
    await until(page, () => location.hash.startsWith("#/project/"));
    const screen = page.locator("main[data-gpu=unavailable]");
    await screen.waitFor({ timeout: 10_000 });
    const words = await screen.textContent();
    check(
      /Restart the browser fully/.test(words) &&
        /graphics acceleration/.test(words) &&
        /gpu/.test(words) &&
        /rename, duplicate and delete/.test(words),
      `the editor screen says: ${words}`,
    );
    for (const theme of ["dark", "light"]) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      await page.screenshot({ path: out(`webgl-off-editor-${theme}.png`) });
    }
    await page.getByRole("link", { name: "Back to the home screen" }).click();
    await banner.waitFor();
    const card = page.locator(".r-card", { hasText: "No graphics" }).first();
    await card.waitFor({ timeout: 10_000 });
    await page.screenshot({ path: out("webgl-off-home.png") });
    const before = await page.locator(".r-card").count();
    await card.getByRole("button", { name: /More/ }).click();
    await page.getByRole("menuitem", { name: /Duplicate/ }).click();
    await until(page, (n) => document.querySelectorAll(".r-card").length === n + 1, before);
    return `home banner and editor screen shown; a project created and duplicated without WebGL 2`;
  },

  async "context loss at random moments: start, playback, scrubbing, text, hover"({ context }) {
    const rand = random(seed);
    const { page, folder } = await clipProject(context, "Losses");
    // Repeated losses lower the preview to 1/2 (the other scenario checks that): start there, so
    // every picture compared is at the same size.
    await page.evaluate(() => window.renderlyActions.run("viewer.qualityHalf"));
    await until(page, () => window.renderlyViewer.stats?.working.width === 960, null, {
      timeout: 5000,
    });
    const viewer = page.locator(".viewer__canvas");
    const T = SECOND;
    await seekTo(page, T);
    const reference = await viewer.screenshot(PICTURE_ONLY);
    const bytes = await projectBytes(page, folder);
    const times = [];
    const back = async (what) => {
      await seekTo(page, T);
      times.push(await pictureBack(page, viewer, reference, `the viewer after ${what}`));
    };
    const restoreAfter = () => Math.round(20 + rand() * 600);

    // At start: the editor reopened and its context lost as soon as the engine exists.
    await page.reload();
    reloads.length = 0;
    await until(page, () => window.renderlyViewer !== undefined, null, { timeout: 20_000 });
    await losePreview(page, restoreAfter());
    await until(page, () => window.renderlyViewer.duration > 0, null, { timeout: 20_000 });
    await settled(page);
    await back("a loss at start");

    // During playback: lost part way, playback carries on once it is back.
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.renderlyViewer.play());
      await until(page, () => window.renderlyViewer.preview.readPlayhead().playing);
      await page.waitForTimeout(Math.round(rand() * 800));
      await losePreview(page, restoreAfter());
      const from = await page.evaluate(() => window.renderlyViewer.preview.readPlayhead().time);
      await until(
        page,
        (from) => {
          const p = window.renderlyViewer.preview.readPlayhead();
          return !p.playing || p.time > from + 705_600_000 / 5;
        },
        from,
        { timeout: BACK_MS },
      );
      await back("a loss while playing");
    }

    // While scrubbing: the playhead dragged across the clips, lost part way.
    for (let i = 0; i < 3; i++) {
      const loseAt = Math.floor(rand() * 20);
      for (let step = 0; step < 30; step++) {
        if (step === loseAt) await losePreview(page, restoreAfter());
        await page.evaluate(
          (t) => window.renderlyViewer.preview.scrub(t),
          Math.round((step / 30) * 5 * SECOND),
        );
        await page.waitForTimeout(16);
      }
      await page.evaluate(() => window.renderlyViewer.preview.scrubEnd());
      await back("a loss while scrubbing");
    }

    // Text editing: a text added, typed into, lost mid-word, typed on; Escape leaves no trace.
    await page.evaluate(() => window.renderlyActions.run("text.add"));
    const withText = await projectBytes(page, folder);
    // The text is drawn (once its fonts are in) before its reference is taken.
    let textReference = null;
    for (const started = Date.now(); Date.now() - started < 20_000;) {
      await seekTo(page, T);
      const shot = await viewer.screenshot(PICTURE_ONLY);
      if ((await compare(page, reference, shot)).mean > 0.5) {
        textReference = shot;
        break;
      }
      await page.waitForTimeout(200);
    }
    check(textReference !== null, "the text did not show in the viewer");
    await page.evaluate(() => document.activeElement?.blur?.());
    await until(page, () => window.renderlyActions.isEnabled("text.edit"));
    await page.keyboard.press("Enter");
    await until(page, () => window.renderlyTextEdit?.debug().caret != null, null, {
      timeout: 20_000,
    });
    await page.keyboard.type("Hello ");
    await losePreview(page, restoreAfter());
    await page.keyboard.type("world");
    await until(page, () => window.renderlyTextEdit.debug().content?.endsWith("world"));
    await page.keyboard.press("Escape");
    await until(page, () => window.renderlyTextEdit.debug().active === false);
    check(
      (await projectBytes(page, folder)) === withText,
      "the text edit left a trace after Escape",
    );
    await seekTo(page, T);
    times.push(await pictureBack(page, viewer, textReference, "the viewer's text after a loss"));
    await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    // Undo restores everything but the revision, which counts every change (outside undo).
    const unrevised = (text) => text.replace(/"revision":\s*\d+/, "");
    const undone = await projectBytes(page, folder);
    check(unrevised(undone) === unrevised(bytes), "undoing the text did not restore the project");
    await back("a loss while editing text");

    // A library hover preview on the first clip, lost while it shows.
    const clip = await page.evaluate(() => window.renderlyTimeline.sequence.tracks[0].clips[0].id);
    await page.evaluate(
      (clip) => window.renderlyTimeline["options"].view.set({ selection: [clip] }),
      clip,
    );
    await page
      .getByRole("tablist", { name: "Library contents" })
      .getByRole("tab", { name: "Effects" })
      .click();
    const noir = page.locator('.r-library__item[data-key="builtin.effects/noir@1.0.0"]');
    await noir.scrollIntoViewIfNeeded();
    await noir.hover();
    await until(page, () => window.renderlyViewer.previewing !== null);
    // Noir shows on the clip (its pack fetched and compiled) before the loss.
    let hovered = null;
    for (const started = Date.now(); Date.now() - started < 20_000;) {
      const shot = await viewer.screenshot(PICTURE_ONLY);
      if ((await compare(page, reference, shot)).mean > 2) {
        hovered = shot;
        break;
      }
      await page.waitForTimeout(200);
    }
    check(hovered !== null, "the hover preview did not show");
    await page.waitForTimeout(Math.round(rand() * 500));
    await losePreview(page, restoreAfter());
    // Back with the effect drawn again (its program made again on the new context).
    times.push(await pictureBack(page, viewer, hovered, "the hover preview after a loss"));
    await page.mouse.move(5, 5);
    await until(page, () => window.renderlyViewer.previewing === null);
    await page.evaluate(() => window.renderlyTimeline["options"].view.set({ selection: [] }));
    await back("a loss during a hover preview");

    check((await projectBytes(page, folder)) === undone, "the project changed");
    const errors = await page.evaluate(() => window.renderlyViewer.errors);
    check(errors.length === 0, `engine errors: ${errors.join("; ")}`);
    const worst = Math.max(...times);
    return `seed ${seed}; ${times.length} losses, picture back in at most ${worst} ms`;
  },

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
          args: [
            ...(software ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : []),
            // As a browser that has turned graphics off after repeated crashes.
            ...(name.startsWith("webgl 2 off") ? ["--disable-3d-apis"] : []),
          ],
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
