// Soak test (R.2): plays a stress timeline for 30 minutes and checks that memory stays flat.
//
//   node scripts/soak-e2e.mjs [--minutes 30] [--short] [--browser msedge|chrome] [--media <dir>]
//                             [--out bench-results/soak.json]
//
// --short plays 4 minutes (for trying it; the recorded run is 30). Needs the test media
// (node scripts/make-test-media.mjs; --media or RENDERLY_TEST_MEDIA reads them from elsewhere)
// and a GPU. Uses the spike's engine page on PORT (default 5199): the timeline is a seeded list of
// 400 cuts over two H.264 and one HEVC 4K60 file on the bottom layer, with a 1080p layer above it
// carrying a stack of five effects over the whole run, played from the start again whenever it
// ends.
//
// Sampled every 10 s: the page's main-thread JS heap (CDP Runtime.getHeapUsage, after a garbage
// collection), the renderer's accounted GPU memory and decoded frames on loan, and the private
// memory of the browser's renderer and GPU processes (Windows: Get-Process; Linux: /proc). The
// first fifth of the run is warm-up (caches fill, decoders open); the check compares the mean of
// the samples just after it with the mean of the last fifth. It fails on growth beyond 8 MB of
// main heap, any growth of accounted GPU memory, 64 MB of renderer plus GPU process memory, on a
// stall (the playhead not moving for 10 s), on errors, or on frames left on loan at the end.

import { execFileSync, execSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";

const root = join(import.meta.dirname, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const short = process.argv.includes("--short");
const minutes = Number(arg("minutes", short ? "4" : "30"));
const channel = arg("browser", "msedge");
const out = arg("out", join(root, "bench-results", `soak-${minutes}min.json`));
const mediaDir = arg("media", process.env.RENDERLY_TEST_MEDIA ?? null);
if (mediaDir) process.env.RENDERLY_TEST_MEDIA = mediaDir;
const PORT = Number(process.env.PORT ?? 5199);
const BASE = `http://localhost:${PORT}`;
const SAMPLE_MS = 10_000;

/**
 * Allowed growth from just after warm-up to the end of the run. Accounted GPU memory follows the
 * cut playing (the layers and frames in flight it needs: 554-649 MB within four minutes here), so
 * it is allowed less than two 4K half-float targets (66 MB each); a leak keeps building up.
 */
export const LIMITS = { heapMB: 8, gpuMB: 96, processMB: 64 };

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function startServer() {
  if (
    await fetch(`${BASE}/`).then(
      () => true,
      () => false,
    )
  )
    throw new Error(`Port ${PORT} is already in use. Stop what runs there and try again.`);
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
    if (
      await fetch(`${BASE}/index.html`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return server;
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
  while (
    Date.now() < deadline &&
    (await fetch(`${BASE}/`).then(
      () => true,
      () => false,
    ))
  )
    await new Promise((resolve) => setTimeout(resolve, 200));
}

/** Private memory in MB of each process id, where the system tells it; missing ids left out. */
function processMemoryMB(ids) {
  if (ids.length === 0) return {};
  try {
    if (process.platform === "win32") {
      const json = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `Get-Process -Id ${ids.join(",")} -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64 | ConvertTo-Json`,
        ],
        { encoding: "utf8" },
      );
      const list = [JSON.parse(json || "[]")].flat();
      return Object.fromEntries(list.map((p) => [p.Id, p.PrivateMemorySize64 / 2 ** 20]));
    }
    const result = {};
    for (const id of ids) {
      try {
        const status = readFileSync(`/proc/${id}/status`, "utf8");
        const kb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1]);
        if (kb) result[id] = kb / 1024;
      } catch {
        // gone
      }
    }
    return result;
  } catch {
    return {};
  }
}

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
const round = (v) => Math.round(v * 10) / 10;

/**
 * Whether a run's samples stay flat: the mean just after warm-up against the mean of the last
 * fifth, for each measure. Pure, so it is unit-tested (soak-e2e.test.mjs).
 */
export function flatness(samples, limits = LIMITS) {
  const n = samples.length;
  const warm = Math.floor(n / 5);
  const early = samples.slice(warm, warm + Math.max(1, Math.floor(n / 5)));
  const late = samples.slice(n - Math.max(1, Math.floor(n / 5)));
  const rows = [
    ["heapMB", "main heap"],
    ["gpuMB", "accounted GPU memory"],
    ["processMB", "renderer and GPU process memory"],
  ].map(([key, name]) => {
    const a = early.map((s) => s[key]).filter((v) => typeof v === "number");
    const b = late.map((s) => s[key]).filter((v) => typeof v === "number");
    if (a.length === 0 || b.length === 0) return { key, name, measured: false, pass: true };
    const growth = mean(b) - mean(a);
    return {
      key,
      name,
      measured: true,
      early: round(mean(a)),
      late: round(mean(b)),
      peak: round(Math.max(...samples.map((s) => s[key]).filter((v) => typeof v === "number"))),
      growth: round(growth),
      limit: limits[key],
      pass: growth <= limits[key],
    };
  });
  return { ok: n >= 5 && rows.every((r) => r.pass), rows };
}

async function main() {
  mkdirSync(dirname(out), { recursive: true });
  log(`soak: ${minutes} minutes`);
  const server = await startServer();
  const browser = await chromium.launch({
    channel,
    headless: true,
    args: ["--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"],
  });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${BASE}/preview.html`);
    await page.waitForFunction(() => window.pageReadyAt !== undefined, null, { timeout: 60_000 });
    const cdp = await context.newCDPSession(page);
    const browserCdp = await browser.newBrowserCDPSession();
    const gpu = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2");
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
    });
    log("gpu:", gpu);
    const duration = await page.evaluate(async () => {
      const R = window.previewResults;
      const F = R.FLICKS_PER_SECOND;
      const stack = await window.benchEffects([
        "teal-orange",
        "film-grain",
        "vignette",
        "light-leaks",
        "rgb-glitch",
      ]);
      const cuts = R.stressList([25200, 10800, 10800], 400, 7).map((cut) => ({ ...cut, layer: 0 }));
      const end = cuts.at(-1).start + (cuts.at(-1).out - cuts.at(-1).in);
      const frame = F / 60;
      const upper = {
        source: 3,
        in: 300 * frame,
        out: 300 * frame + end,
        start: 0,
        layer: 1,
        muted: true,
        transform: { x: 0.25, y: 0.25, scale: 0.4, opacity: 0.9, effects: stack.map((s) => s.use) },
      };
      const loaded = await window.preview.load(
        [
          "a_4k60_h264_120mbps_7min.mp4",
          "f_4k60_hevc_60mbps_3min.mp4",
          "g_4k60_h264_50mbps_3min.mp4",
          "e_1080p60_h264_12min.mp4",
        ].map((f) => ({ url: "/__test-media/file/" + f })),
        [...cuts, upper],
      );
      return loaded.duration / F;
    });
    log(`timeline: ${duration.toFixed(1)} s, 400 cuts and an effects layer; playing`);
    const until = Date.now() + minutes * 60_000;
    const samples = [];
    let lastPlayhead = -1;
    let stillSince = Date.now();
    let loops = 0;
    await page.evaluate(() => window.preview.play(0));
    while (Date.now() < until) {
      const sampleAt = Date.now() + SAMPLE_MS;
      // Poll the playhead until the next sample is due: restart at the end, notice a stall.
      while (Date.now() < sampleAt) {
        const state = await page.evaluate(() => window.preview.readPlayhead());
        if (!state.playing) {
          loops++;
          await page.evaluate(async () => {
            await window.preview.pause();
            window.preview.play(0);
          });
          stillSince = Date.now();
        } else if (state.time !== lastPlayhead) {
          lastPlayhead = state.time;
          stillSince = Date.now();
        } else if (Date.now() - stillSince > 10_000) {
          throw new Error(`playback stalled at ${state.time / 705_600_000} s for 10 s`);
        }
        await page.waitForTimeout(250);
      }
      await cdp.send("HeapProfiler.collectGarbage");
      const heap = await cdp.send("Runtime.getHeapUsage");
      const stats = await page.evaluate(() => window.previewResults.history.at(-1));
      const { processInfo } = await browserCdp.send("SystemInfo.getProcessInfo");
      const watched = processInfo.filter((p) => p.type === "renderer" || p.type === "GPU");
      const memory = processMemoryMB(watched.map((p) => p.id));
      const measured = watched.filter((p) => memory[p.id] !== undefined);
      const sample = {
        at: Math.round((Date.now() - (until - minutes * 60_000)) / 1000),
        heapMB: round(heap.usedSize / 2 ** 20),
        gpuMB: stats?.memory?.usedMB ?? null,
        framesOnLoan: stats?.framesOutstanding ?? null,
        dropped: stats?.dropped ?? null,
        presented: stats?.presented ?? null,
        processMB: measured.length
          ? round(measured.reduce((sum, p) => sum + memory[p.id], 0))
          : null,
        processes: measured.map((p) => `${p.type} ${round(memory[p.id])}`).join(", "),
        loops,
      };
      samples.push(sample);
      log(
        `${sample.at} s: heap ${sample.heapMB} MB, GPU ${sample.gpuMB} MB, process ${sample.processMB} MB (${sample.processes}), loops ${loops}`,
      );
    }
    await page.evaluate(() => window.preview.pause());
    const onLoan = await page.evaluate(async () => {
      // Frames on loan drain once paused: wait for the next stats report.
      const R = window.previewResults;
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        const last = R.history.at(-1);
        if (last && !last.playing && last.framesOutstanding === 0) return 0;
        await new Promise((r) => setTimeout(r, 100));
      }
      return R.history.at(-1)?.framesOutstanding ?? null;
    });
    const engineErrors = await page.evaluate(() => window.previewResults.errors.slice());
    const flat = flatness(samples);
    const ok = flat.ok && errors.length === 0 && engineErrors.length === 0 && onLoan === 0;
    const report = {
      date: new Date().toISOString(),
      commit: (() => {
        try {
          return execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim();
        } catch {
          return null;
        }
      })(),
      browser: channel,
      gpu,
      minutes,
      timelineSeconds: duration,
      ok,
      flat,
      framesOnLoanAtEnd: onLoan,
      pageErrors: errors,
      engineErrors,
      samples,
    };
    writeFileSync(out, JSON.stringify(report, null, 2));
    log("wrote", out);
    for (const r of flat.rows)
      log(
        r.pass ? "  PASS" : "  FAIL",
        r.measured
          ? `${r.name}: ${r.early} → ${r.late} MB (growth ${r.growth}, allowed ${r.limit}; peak ${r.peak})`
          : `${r.name}: not measured here`,
      );
    log(onLoan === 0 ? "  PASS" : "  FAIL", `frames on loan after pausing: ${onLoan}`);
    log(
      errors.length + engineErrors.length === 0 ? "  PASS" : "  FAIL",
      `errors: ${[...errors, ...engineErrors.map((e) => JSON.stringify(e))].join("; ") || "none"}`,
    );
    if (!ok) process.exitCode = 1;
  } finally {
    await browser.close();
    await stop(server);
  }
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
