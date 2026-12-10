// Stability checks in the editor (R.2), each in a browser of its own:
// - "open and close": a project with two clips is opened from home, played, scrubbed and left,
//   many times (default 25). After each visit, back on home: the page's workers, its live WebGL
//   WebGL contexts and (after a garbage collection) its main-thread heap; while open: the renderer's
//   accounted GPU memory. Each must come back to where it was after the first visit (a first
//   visit loads code and fills caches that stay): workers and contexts exactly, accounted GPU
//   memory exactly while open, the heap within 4 MB. The browser must never drop a context.
// - "kill and reopen": the tab is killed (the renderer crashed through the DevTools protocol) at a
//   random moment while markers are being added and saved (in an edit, inside the save delay,
//   during a write, at rest), and the project opened again in a new tab, many times (default
//   100). Every edit that reached the disk before the kill (project.json read from storage just
//   before it; writes are atomic) must be in the project after reopening, and the project must
//   always open. Edits made since the last save may come back too (the kept copy, S1.4); they are
//   counted, not required.
//
//   pnpm test:stability                         both, installed Edge
//   pnpm test:stability --only kill --cycles 20 kill and reopen, 20 cycles
//   pnpm test:stability --browser chrome --seed 7
//   PORT=5800 pnpm test:stability               on another port (5800 to 5819 in agent runs)

/* global mediaLab -- the media lab page's test hooks, used inside page.evaluate() */

import { execSync, spawn } from "node:child_process";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const only = arg("only", null);
const cyclesArg = arg("cycles", null);
const seed = Number(arg("seed", "1"));
const PORT = Number(process.env.PORT ?? 5195);
const BASE = `http://localhost:${PORT}`;
const SECOND = 705_600_000;
const root = new URL("..", import.meta.url);

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const up = () =>
  fetch(`${BASE}/`).then(
    () => true,
    () => false,
  );

async function startServer() {
  if (await up())
    throw new Error(`Port ${PORT} is already in use. Stop what runs there and try again.`);
  const server = spawn(`pnpm --filter @renderly/editor exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (
      await fetch(`${BASE}/media-lab.html`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return server;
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
  while (Date.now() < deadline && (await up())) await new Promise((r) => setTimeout(r, 200));
}

/** Waits for `fn` to be true in the page, checking every 100 ms; says what it waited for. */
function until(page, fn, arg, options = {}) {
  return page.waitForFunction(fn, arg, { polling: 100, ...options }).catch((error) => {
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

/** A small seeded generator (mulberry32), so a failing run can be repeated with its seed. */
function random(s) {
  let a = s >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function watch(page, problems) {
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (/too many active webgl contexts/i.test(message.text()))
      problems.push(`the browser dropped a context: ${message.text()}`);
  });
  return page;
}

/** A project made in the media lab: two clips on the timeline when `clips`, else empty. */
async function makeProject(context, name, clips) {
  const lab = await context.newPage();
  await lab.goto(`${BASE}/media-lab.html`);
  await until(lab, () => window.labReadyAt !== undefined, null, { timeout: 60_000 });
  const folder = await lab.evaluate(
    async ({ name, clips }) => {
      if (clips) {
        await mediaLab.makeClip("s1.webm", 3, "one");
        await mediaLab.makeClip("s2.webm", 3, "two");
      }
      const folder = await mediaLab.createProject(name);
      if (clips) {
        await mediaLab.open(folder);
        await mediaLab.importOutside(["s1.webm", "s2.webm"]);
        await mediaLab.close();
      }
      return folder;
    },
    { name, clips },
  );
  await lab.close();
  return folder;
}

/** Waits until the editor has the project open as its writer. */
async function editorReady(page) {
  await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
    timeout: 30_000,
  });
  await until(page, () => !window.renderlyTimeline["options"].readOnly(), null, {
    timeout: 15_000,
  });
}

const scenarios = {
  async "open and close: workers, contexts, GPU memory and heap come back"({ browser }) {
    const cycles = Number(cyclesArg ?? 25);
    const problems = [];
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const folder = await makeProject(context, "Open and close", true);
    // Every WebGL context the page's own thread makes, held weakly, to count those still alive.
    await context.addInitScript(() => {
      window.__contexts = [];
      for (const Kind of [HTMLCanvasElement, OffscreenCanvas]) {
        const get = Kind.prototype.getContext;
        Kind.prototype.getContext = function (type, ...rest) {
          const made = get.call(this, type, ...rest);
          if (made && /webgl/.test(type)) window.__contexts.push(new WeakRef(made));
          return made;
        };
      }
    });
    const page = watch(await context.newPage(), problems);
    await page.goto(`${BASE}/#/`);
    await until(page, () => window.appReadyAt !== undefined, null, { timeout: 60_000 });
    const cdp = await context.newCDPSession(page);
    const atHome = async () => {
      await until(page, () => location.hash === "#/" || location.hash === "");
      await until(
        page,
        () => window.renderlyTimeline === undefined && window.renderlyViewer === undefined,
        null,
        {
          timeout: 15_000,
        },
      );
      // Leaving draws the project's cover through the export path (its own workers), and workers
      // end a moment after the panel that owns them unmounts: wait until no export runs and the
      // count has held for a second (at most 30 s).
      const deadline = Date.now() + 30_000;
      let last = "";
      let since = Date.now();
      while (Date.now() < deadline) {
        const now = page
          .workers()
          .map((w) => w.url())
          .sort()
          .join();
        if (now !== last) [last, since] = [now, Date.now()];
        else if (!now.includes("export-worker") && Date.now() - since >= 1000) break;
        await page.waitForTimeout(100);
      }
      await cdp.send("HeapProfiler.collectGarbage");
      const heap = await cdp.send("Runtime.getHeapUsage");
      // WebGL contexts made on this page's thread still alive: kept by something and not lost.
      const contexts = await page.evaluate(
        () =>
          window.__contexts.filter((ref) => {
            const gl = ref.deref();
            return gl && !gl.isContextLost();
          }).length,
      );
      return {
        workers: page
          .workers()
          .map((w) => w.url().split("/").pop().split("?")[0])
          .sort(),
        heapMB: Math.round((heap.usedSize / 2 ** 20) * 10) / 10,
        contexts,
      };
    };
    const visits = [];
    const home0 = await atHome();
    for (let n = 1; n <= cycles; n++) {
      await page.evaluate((f) => (location.hash = `#/project/browser/${f}`), folder);
      await editorReady(page);
      if (n === 1)
        await page.evaluate((S) => {
          const t = window.renderlyTimeline;
          const [a, b] = t["project"].media;
          t.addMedia(a, 0, null);
          t.addMedia(b, 3 * S, t.sequence.tracks[0].id);
          t.fit();
        }, SECOND);
      await until(
        page,
        () => window.renderlyViewer?.updates > 0 && window.renderlyViewer.duration > 0,
        null,
        {
          timeout: 20_000,
        },
      );
      await page.evaluate(() => window.renderlyViewer.settled());
      // Play a second, then scrub to a few places.
      await page.keyboard.press("Space");
      await until(
        page,
        () => window.renderlyTimeline["options"].view.get().playhead > 705_600_000 / 2,
        null,
        {
          timeout: 15_000,
        },
      );
      await page.keyboard.press("Space");
      await until(page, () => !window.renderlyTimeline["options"].view.get().playing);
      for (const t of [0.5, 2.5, 4.5]) {
        await page.evaluate(
          (t) => window.renderlyTimeline["options"].view.set({ playhead: t }),
          t * SECOND,
        );
        await page.evaluate(() => window.renderlyViewer.settled());
      }
      const gpuMB = await page.evaluate(() => window.renderlyViewer.stats?.memory?.usedMB ?? null);
      await page.evaluate(() => (location.hash = "#/"));
      const home = await atHome();
      visits.push({ n, gpuMB, ...home });
      log(
        `  visit ${n}: GPU ${gpuMB} MB open; home: ${home.workers.length} workers, ${home.contexts} contexts, heap ${home.heapMB} MB`,
      );
    }
    await context.close();
    const first = visits[0];
    const last = visits.at(-1);
    check(problems.length === 0, problems.join("; "));
    for (const v of visits.slice(1)) {
      check(
        JSON.stringify(v.workers) === JSON.stringify(first.workers),
        `visit ${v.n} left workers ${v.workers.join(", ")} against ${first.workers.join(", ")} after the first`,
      );
      check(
        v.contexts === first.contexts,
        `visit ${v.n} left ${v.contexts} WebGL contexts against ${first.contexts}`,
      );
      check(
        v.gpuMB === first.gpuMB,
        `visit ${v.n} accounted ${v.gpuMB} MB of GPU memory against ${first.gpuMB}`,
      );
    }
    check(
      last.heapMB - first.heapMB <= 4,
      `the heap grew from ${first.heapMB} MB to ${last.heapMB} MB over ${cycles - 1} visits`,
    );
    return `${cycles} visits: home before ${home0.workers.length} workers, heap ${home0.heapMB} MB; after the first ${first.workers.length} workers (${first.workers.join(", ") || "none"}), heap ${first.heapMB} MB; after the last ${last.workers.length} workers, heap ${last.heapMB} MB (${(last.heapMB - first.heapMB).toFixed(1)} MB); GPU ${first.gpuMB} MB accounted on every visit; ${first.contexts} WebGL contexts alive on the page at home; no context dropped`;
  },

  async "kill and reopen: no committed edit is lost"({ browser }) {
    const cycles = Number(cyclesArg ?? 100);
    const next = random(seed);
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const folder = await makeProject(context, "Kill and reopen", false);
    /** Every marker id known to have reached the disk. */
    const committed = new Set();
    let made = 0;
    let recovered = 0;
    const moments = {};
    for (let n = 1; n <= cycles; n++) {
      const problems = [];
      const page = watch(await context.newPage(), problems);
      await page.goto(`${BASE}/#/project/browser/${folder}`);
      await until(page, () => window.appReadyAt !== undefined, null, { timeout: 60_000 });
      await editorReady(page).catch((error) => {
        throw new Failure(`cycle ${n}: the project did not open after the kill (${error.message})`);
      });
      const present = await page.evaluate(() =>
        window.renderlyTimeline.sequence.markers.map((m) => m.id),
      );
      const lost = [...committed].filter((id) => !present.includes(id));
      check(
        lost.length === 0,
        `cycle ${n}: ${lost.length} committed markers lost (${lost.slice(0, 5).join(", ")})`,
      );
      recovered += present.filter((id) => !committed.has(id)).length;
      for (const id of present) committed.add(id);
      // Edits, then the kill at a random moment.
      const edits = 1 + Math.floor(next() * 6);
      const moment = ["in an edit burst", "inside the save delay", "during a save", "at rest"][
        Math.floor(next() * 4)
      ];
      moments[moment] = (moments[moment] ?? 0) + 1;
      for (let k = 0; k < edits; k++) {
        const id = String(n * 100 + k).padStart(16, "0");
        made++;
        await page.evaluate(
          ({ id, t }) => {
            const tl = window.renderlyTimeline;
            const result = tl["options"].store.dispatch({
              type: "marker.add",
              payload: { sequence: tl.sequence.id, id, t },
            });
            if (!result.ok) throw new Error(JSON.stringify(result));
          },
          { id, t: (n * 100 + k) * 1000 },
        );
        if (moment === "in an edit burst" && k === edits - 1) break;
        await page.waitForTimeout(Math.floor(next() * 40));
      }
      if (moment === "inside the save delay") await page.waitForTimeout(Math.floor(next() * 300));
      if (moment === "during a save")
        await until(
          page,
          () => /Saving/.test(document.querySelector(".r-status")?.textContent ?? ""),
          null,
          {
            polling: 1,
            timeout: 10_000,
          },
        ).catch(() => undefined);
      if (moment === "at rest")
        await until(
          page,
          () => document.querySelector(".r-status")?.textContent === "Saved",
          null,
          {
            timeout: 10_000,
          },
        );
      // What the disk holds now is committed: a write is atomic, so the kill leaves it or a newer one.
      const disk = await page.evaluate(async (folder) => {
        const dir = await (
          await (await navigator.storage.getDirectory()).getDirectoryHandle("projects")
        ).getDirectoryHandle(folder);
        const project = JSON.parse(
          await (await (await dir.getFileHandle("project.json")).getFile()).text(),
        );
        return project.sequences.flatMap((s) => s.markers.map((m) => m.id));
      }, folder);
      const cdp = await context.newCDPSession(page);
      const crashed = page.waitForEvent("crash", { timeout: 10_000 }).then(
        () => true,
        () => false,
      );
      void cdp.send("Page.crash").catch(() => undefined); // never answers: the renderer is gone
      if (!(await crashed)) {
        const alive = await Promise.race([
          page.evaluate(() => "still running").catch((e) => `gone (${e.message})`),
          new Promise((r) => setTimeout(() => r("not answering"), 2_000)),
        ]);
        check(
          /Target crashed|gone|not answering/.test(alive),
          `cycle ${n}: the tab did not die (${alive})`,
        );
      }
      await page.close().catch(() => undefined);
      for (const id of disk) committed.add(id);
      check(problems.length === 0, `cycle ${n}: ${problems.join("; ")}`);
      if (n % 10 === 0) log(`  cycle ${n}: ${committed.size} committed, ${made} made`);
    }
    // The last kill: open once more and check.
    const page = await context.newPage();
    await page.goto(`${BASE}/#/project/browser/${folder}`);
    await editorReady(page);
    const present = await page.evaluate(() =>
      window.renderlyTimeline.sequence.markers.map((m) => m.id),
    );
    const lost = [...committed].filter((id) => !present.includes(id));
    check(lost.length === 0, `after the last kill: ${lost.length} committed markers lost`);
    await context.close();
    return `${cycles} kills (${Object.entries(moments)
      .map(([m, c]) => `${c} ${m}`)
      .join(
        ", ",
      )}): ${made} markers added, ${committed.size} reached the disk before a kill and every one came back; ${recovered} more came back from the kept copy; the project opened every time (seed ${seed})`;
  },
};

async function main() {
  const server = await startServer();
  running = server;
  let failed = 0;
  try {
    for (const [name, scenario] of Object.entries(scenarios)) {
      if (only && !name.includes(only)) continue;
      const browser = await chromium.launch({
        channel,
        headless: true,
        args: ["--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"],
      });
      const started = Date.now();
      try {
        const note = await scenario({ browser });
        log(`PASS ${name} (${Date.now() - started} ms) — ${note}`);
      } catch (error) {
        failed++;
        log(
          `FAIL ${name} (${Date.now() - started} ms) — ${error instanceof Error ? error.stack : error}`,
        );
      } finally {
        await browser.close();
      }
    }
  } finally {
    await stop(server);
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
