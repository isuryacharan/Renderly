// M0 engine benchmark. Runs the spike's measurement pages in a real Chromium browser on the
// machine's GPU and writes one JSON file of results next to the spec §6.4 targets.
//
//   node scripts/bench.mjs [--browser msedge|chrome] [--out bench-results/<file>.json] [--quick]
//                          [--fail-on-miss] [--project] [--only <scenario>] [--media <dir>]
//
// --media (or RENDERLY_TEST_MEDIA) reads the test media from another folder, such as the main
// checkout's from a worktree; they are never copied.
// Needs the test media (node scripts/make-test-media.mjs) and a GPU. Starts its own dev server.
// --quick shortens the long runs (for trying the runner, not for recorded results).
// --fail-on-miss exits with 1 when a scenario fails or a target is missed (for CI).
// --project builds every edit list as a real project first (the editor's path; S1.8).

import { execSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";
import { speechBenchmark } from "./bench-speech.mjs";

const root = join(import.meta.dirname, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const quick = process.argv.includes("--quick");
// --only NAME: run the scenarios whose name contains NAME (targets are then not compared).
const onlyScenario = arg("only", null);
// --project: every edit list is built as a real project and played through the evaluator and the
// engine's in-place update, as the editor does (S1.8). The results file records it.
const viaProject = process.argv.includes("--project");
const PREVIEW = viaProject ? "/preview.html?project" : "/preview.html";
/** Each project-built edit list and whether it lowered back to exactly the benchmark's own. */
const projectChecks = [];
const failOnMiss = process.argv.includes("--fail-on-miss");
const channel = arg("browser", "msedge");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const out = arg("out", join(root, "bench-results", `${stamp}.json`));
const PORT = Number(process.env.PORT ?? 5199);
const BASE = `http://localhost:${PORT}`;
const F = 705_600_000;
const mediaDir = arg("media", process.env.RENDERLY_TEST_MEDIA ?? null);
if (mediaDir) process.env.RENDERLY_TEST_MEDIA = mediaDir;

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function startServer() {
  // A server left on the port from an earlier, interrupted run would answer instead of ours (and
  // ours would fail to start without a word): refuse rather than test the wrong server.
  if (
    await fetch(`${BASE}/`).then(
      () => true,
      () => false,
    )
  )
    throw new Error(
      `Port ${PORT} is already in use, probably by a dev server from an earlier run. Stop it and try again.`,
    );
  const server = spawn(`pnpm --filter @renderly/spike exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  // Ready when it answers; its console output is coloured and not worth parsing.
  // Stop the server if this run is interrupted (Ctrl+C or a kill), so it does not outlive us.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => void stop(server).then(() => process.exit(130)));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${BASE}/index.html`)).ok) return server;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Dev server did not start");
}

/**
 * Stops the dev server and everything it started, and waits until its port is free, so the next
 * run can start its own server on it.
 */
async function stop(server) {
  if (process.platform === "win32") {
    // Killing only the shell would leave Vite running; taskkill /T takes the whole tree.
    try {
      execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: "ignore" });
    } catch {
      // already gone
    }
  } else {
    // The server runs in its own process group (see startServer): stop all of it.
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

/** Opens `path` in a fresh page and waits until its test hooks are ready. */
async function openPage(context, path) {
  const page = await context.newPage();
  page.on("pageerror", (error) => log("page error:", error.message));
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("project-check: ")) projectChecks.push(JSON.parse(text.slice(15)));
  });
  await page.goto(`${BASE}${path}`);
  await page.waitForFunction(() => window.pageReadyAt !== undefined, null, { timeout: 60_000 });
  return page;
}

/** 300 layers over 1080p60: the scenarios `manyLayers` and, with every opacity linked, `linkedLayers`. */
async function manyLayers(context, linked) {
  const page = await openPage(context, PREVIEW);
  const seconds = quick ? 8 : 20;
  const result = await page.evaluate(
    async ({ seconds, F, linked }) => {
      const R = window.previewResults;
      const SECOND = 705_600_000;
      const fonts = new Uint8Array(await (await fetch("/__text-fonts/NotoSans.ttf")).arrayBuffer());
      window.preview.setTextFonts([
        {
          key: { family: "Noto Sans", weight: 400, italic: false },
          files: [{ subset: "", bytes: fonts }],
        },
      ]);
      // A 256 × 256 picture with transparency, made here: a ring in three colours.
      const canvas = new OffscreenCanvas(256, 256);
      const g = canvas.getContext("2d");
      ["#ffb000", "#20c0ff", "#ff4080"].forEach((colour, i) => {
        g.fillStyle = colour;
        g.beginPath();
        g.arc(128, 128, 120 - i * 36, 0, Math.PI * 2);
        g.arc(128, 128, 96 - i * 36, 0, Math.PI * 2, true);
        g.fill();
      });
      const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
      const key = "builtin.stickers/bench-ring@1.0.0";
      window.preview.setSticker(key, {
        key,
        kind: "image",
        bytes,
        mime: "image/png",
        loop: true,
      });
      const duration = (seconds + 4) * F;
      const style = {
        font: { family: "Noto Sans", weight: 400, italic: false },
        size: 34,
        letterSpacing: 0,
        lineSpacing: 1.2,
        align: "center",
        case: "none",
        fill: {
          kind: "solid",
          color: "#ffffff",
          stops: [
            { at: 0, color: "#ffffff" },
            { at: 1, color: "#9a9a9a" },
          ],
          angle: 90,
        },
        strokes: [],
        shadow: { enabled: false, color: "#000000b3", offset: [6, 6], blur: 16 },
        glow: { enabled: false, color: "#ffd060", radius: 24, strength: 0.6 },
        box: {
          enabled: false,
          color: "#000000b3",
          padding: [24, 12],
          radius: 8,
          extent: "block",
        },
      };
      // A 15 × 10 grid of cells over the frame; each holds a sticker and a text.
      const cell = (i) => [((i % 15) + 0.5) / 15 - 0.5, (Math.floor(i / 15) + 0.5) / 10 - 0.5];
      const cuts = [
        { source: 0, in: 600 * (F / 60), out: 600 * (F / 60) + duration, start: 0, layer: 0 },
      ];
      for (let i = 0; i < 150; i++) {
        const [x, y] = cell(i);
        // Each sticker circles its cell once every two seconds, on keys a quarter turn apart.
        const position = Array.from({ length: 2 * (seconds + 4) + 1 }, (_, k) => {
          const a = (k + i) * (Math.PI / 2);
          return {
            t: (k * SECOND) / 2,
            v: [x + Math.cos(a) * 0.012, y + Math.sin(a) * 0.02],
            ease: "linear",
          };
        });
        cuts.push({
          source: 0,
          in: 0,
          out: duration,
          start: 0,
          layer: 1 + 2 * i,
          sticker: key,
          transform: { x, y, scaleX: 0.07, scaleY: 0.07, rotation: (i * 37) % 360 },
          keys: { position },
        });
        cuts.push({
          source: -1,
          in: 0,
          out: duration,
          start: 0,
          layer: 2 + 2 * i,
          muted: true,
          transform: { x, y: y + 0.035 },
          text: {
            content: `Layer ${i + 1}`,
            style,
            runs: [],
            boxMode: "auto",
            width: 1600,
            duration,
          },
        });
      }
      if (linked) {
        // One clip's opacity, keyed every half second, read by each layer with its own delay: the
        // copies core's evaluator makes for links (drive.ts), an expression that is the link.
        const source = Array.from({ length: 2 * (seconds + 4) + 1 }, (_, k) => ({
          t: (k * SECOND) / 2,
          v: k % 2 ? 0.4 : 1,
          ease: "auto",
        }));
        for (const [i, cut] of cuts.entries()) {
          if (i === 0) continue;
          const link = {
            keys: source,
            value: 1,
            shift: -(i % 60) * (F / 2),
            from: 0,
            to: duration,
          };
          const drive = {
            tree: { k: "var", name: "link" },
            links: { link },
            frame: F,
            offset: 0,
            seed: 0,
            min: 0,
            max: 1,
          };
          cut.keys = { ...cut.keys, opacity: [{ t: 0, v: 1, ease: "linear", drive: [drive] }] };
        }
      }
      await window.preview.load([{ url: "/__test-media/file/b_1080p60_h264_1min.mp4" }], cuts);
      window.preview.setPreviewScale(1);
      // Fonts and the sticker load on first use: wait for the text to report frames.
      const started = performance.now();
      while (performance.now() - started < 30_000 && !(R.history.at(-1)?.text?.layers > 0)) {
        window.preview.seek(F);
        await new Promise((r) => setTimeout(r, 300));
      }
      await new Promise((r) => setTimeout(r, 1000));
      R.history.length = 0;
      window.preview.play(0);
      await new Promise((r) => setTimeout(r, seconds * 1000));
      const h = R.history;
      const l = h.at(-1);
      await R.pause();
      const playing = h.slice(2).filter((x) => x.playing);
      const ticks = playing.map((x) => x.tickMeanMs).sort((a, b) => a - b);
      return {
        layers: cuts.length,
        presented: l.presented,
        dropped: l.dropped,
        late: l.late,
        fpsMin: Math.min(...playing.map((x) => x.fps)),
        outOfSync: l.sync.outOfSync,
        tickMedianMs: ticks[Math.floor(ticks.length / 2)] ?? null,
        tickMaxMs: Math.max(...playing.map((x) => x.tickMaxMs ?? 0)),
        textLayers: Math.max(...playing.map((x) => x.text?.layers ?? 0)),
        textMeanMs:
          Math.round(
            (playing.reduce((n, x) => n + (x.text?.meanMs ?? 0), 0) / Math.max(1, playing.length)) *
              1000,
          ) / 1000,
        gpuPeakMB: l.memory.peakMB,
        refused: l.memory.refused ?? null,
      };
    },
    { seconds, F, linked },
  );
  await page.close();
  return {
    seconds,
    ...result,
    droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
  };
}

/**
 * 300 shape layers over 1080p60 (S10.3), every one redrawn each frame: a star, a rounded rectangle,
 * an ellipse or a dashed ring, filled and stroked, moving on position keys, with its own outline
 * keyed too, so nothing of it can be kept from the frame before.
 */
async function shapeLayers(context) {
  const page = await openPage(context, PREVIEW);
  const seconds = quick ? 8 : 20;
  const result = await page.evaluate(
    async ({ seconds, F }) => {
      const R = window.previewResults;
      const SECOND = 705_600_000;
      const duration = (seconds + 4) * F;
      const common = { name: "", enabled: true };
      const paint = {
        ...common,
        paint: "solid",
        color: "#ffffff",
        stops: [
          { at: 0, color: "#ffffff" },
          { at: 1, color: "#808080" },
        ],
        start: [-40, 0],
        end: [40, 0],
        highlight: 0,
        highlightAngle: 0,
        opacity: 1,
      };
      const colours = ["#ffb000", "#20c0ff", "#ff4080", "#60e080"];
      const halves = 2 * (seconds + 4);
      /** Keys every half second, going between two values. */
      const swing = (a, b, i, ease = "auto") =>
        Array.from({ length: halves + 1 }, (_, k) => ({
          t: (k * SECOND) / 2,
          v: (k + i) % 2 ? a : b,
          ease,
        }));
      const position = [0, 0];
      const shapes = [
        [
          {
            kind: "polystar",
            ...common,
            shape: "star",
            position,
            points: 5,
            rotation: 0,
            outerRadius: 36,
            innerRadius: 16,
            outerRoundness: 0,
            innerRoundness: 0,
          },
          "outerRadius",
          [24, 38],
        ],
        [{ kind: "rectangle", ...common, position, size: [56, 56], radius: 8 }, "radius", [0, 28]],
        [
          { kind: "ellipse", ...common, position, size: [60, 60] },
          "size",
          [
            [60, 30],
            [30, 60],
          ],
        ],
        [
          {
            kind: "polystar",
            ...common,
            shape: "polygon",
            position,
            points: 6,
            rotation: 0,
            outerRadius: 34,
            innerRadius: 16,
            outerRoundness: 0.4,
            innerRoundness: 0,
          },
          "rotation",
          [0, 60],
        ],
      ];
      const cuts = [
        { source: 0, in: 600 * (F / 60), out: 600 * (F / 60) + duration, start: 0, layer: 0 },
      ];
      for (let i = 0; i < 300; i++) {
        const [x, y] = [((i % 20) + 0.5) / 20 - 0.5, (Math.floor(i / 20) + 0.5) / 15 - 0.5];
        const [outline, field, [from, to]] = shapes[i % 4];
        const id = (n) => `${String(i).padStart(4, "0")}00000000000${n}`;
        cuts.push({
          source: -1,
          in: 0,
          out: duration,
          start: 0,
          layer: 1 + i,
          transform: { x, y, rotation: (i * 37) % 360 },
          keys: {
            position: Array.from({ length: halves + 1 }, (_, k) => {
              const a = (k + i) * (Math.PI / 2);
              return {
                t: (k * SECOND) / 2,
                v: [x + Math.cos(a) * 0.008, y + Math.sin(a) * 0.014],
                ease: "linear",
              };
            }),
          },
          shape: {
            root: [id(1), id(2), id(3)],
            nodes: {
              [id(1)]: outline,
              [id(2)]: {
                kind: "stroke",
                ...paint,
                width: 5,
                cap: "round",
                join: "round",
                miterLimit: 4,
                // Every fourth one is dashed.
                dashes: i % 4 === 2 ? [10, 9] : [],
                dashOffset: 0,
              },
              [id(3)]: { kind: "fill", ...paint, color: colours[i % 4], rule: "nonzero" },
            },
            keys: { [`nodes.${id(1)}.${field}`]: swing(from, to, i) },
          },
        });
      }
      await window.preview.load([{ url: "/__test-media/file/b_1080p60_h264_1min.mp4" }], cuts);
      window.preview.setPreviewScale(1);
      window.preview.seek(F);
      await new Promise((r) => setTimeout(r, 1500));
      R.history.length = 0;
      window.preview.play(0);
      await new Promise((r) => setTimeout(r, seconds * 1000));
      const h = R.history;
      const l = h.at(-1);
      await R.pause();
      const playing = h.slice(2).filter((x) => x.playing);
      const ticks = playing.map((x) => x.tickMeanMs).sort((a, b) => a - b);
      return {
        layers: cuts.length,
        presented: l.presented,
        dropped: l.dropped,
        late: l.late,
        fpsMin: Math.min(...playing.map((x) => x.fps)),
        outOfSync: l.sync.outOfSync,
        tickMedianMs: ticks[Math.floor(ticks.length / 2)] ?? null,
        tickMaxMs: Math.max(...playing.map((x) => x.tickMaxMs ?? 0)),
        gpuPeakMB: l.memory.peakMB,
        refused: l.memory.refused ?? null,
      };
    },
    { seconds, F },
  );
  await page.close();
  return {
    seconds,
    ...result,
    droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
  };
}

const scenarios = {
  /**
   * S4.7: speech recognition of a 10-minute talk (WebGPU and WebAssembly), Hindi and Arabic, per
   * model size; the editor's own dev server on SPEECH_PORT (default PORT + 1). See bench-speech.mjs.
   */
  async speech(context) {
    return speechBenchmark(context, {
      root,
      port: Number(process.env.SPEECH_PORT ?? PORT + 1),
      quick,
      log,
    });
  },
  /** Cold start: navigation to a usable preview (workers, audio worklet, GL context). */
  async coldStart(context) {
    const page = await openPage(context, PREVIEW);
    const ms = await page.evaluate(() => Math.round(window.pageReadyAt));
    await page.close();
    return { readyMs: ms };
  },

  /** Opening the 6.31 GB 4K file, main heap after, and exact seek latency. */
  async decode(context) {
    const page = await openPage(context, "/decode.html");
    const result = await page.evaluate(async () => {
      document.getElementById("media").value = "a_4k60_h264_120mbps_7min.mp4";
      await window.bench.openSelected();
      await window.bench.seekBench("exact", 50);
      return window.benchResults;
    });
    await page.close();
    return {
      openMs: result.open.ms,
      fileGB: Math.round(result.open.bytes / 1e7) / 100,
      mainHeapMB: result.open.heapMB,
      seekMedianMs: result.seek.medianMs,
      seekP90Ms: result.seek.p90Ms,
      seekWrongFrames: result.seek.wrong,
      seekPixelMismatches: result.seek.mismatched,
    };
  },

  /** Single-layer 4K60 playback on the audio clock. */
  async play4k(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 15 : 60;
    const result = await page.evaluate(
      async ({ seconds, F }) => {
        const R = window.previewResults;
        await window.preview.open({ url: "/__test-media/file/a_4k60_h264_120mbps_7min.mp4" });
        R.history.length = 0;
        R.resetMain();
        window.preview.play(100 * F);
        await new Promise((r) => setTimeout(r, seconds * 1000));
        const h = R.history;
        const l = h.at(-1);
        await R.pause();
        const fps = h
          .slice(2)
          .filter((s) => s.playing)
          .map((s) => s.fps);
        return {
          presented: l.presented,
          dropped: l.dropped,
          late: l.late,
          fpsMin: Math.min(...fps),
          outOfSync: l.sync.outOfSync,
          syncChecks: l.sync.checks,
          longTasks: R.main().longTasks,
          gpuPeakMB: l.memory.peakMB,
        };
      },
      { seconds, F },
    );
    await page.close();
    return {
      seconds,
      ...result,
      droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
    };
  },

  /** Three 1080p60 layers, and two 4K layers at full and half preview resolution. */
  async layers(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 10 : 30;
    const result = await page.evaluate(
      async ({ seconds }) => {
        const R = window.previewResults;
        const run = async (files, specs, scale) => {
          await window.preview.load(
            files.map((f) => ({ url: "/__test-media/file/" + f })),
            R.layerList(specs),
          );
          window.preview.setPreviewScale(scale);
          await new Promise((r) => setTimeout(r, 1000));
          R.history.length = 0;
          window.preview.play(0);
          await new Promise((r) => setTimeout(r, seconds * 1000));
          const h = R.history;
          const l = h.at(-1);
          await R.pause();
          const fps = h
            .slice(2)
            .filter((s) => s.playing)
            .map((s) => s.fps);
          return {
            fpsMin: Math.min(...fps),
            dropped: l.dropped,
            late: l.late,
            gpuPeakMB: l.memory.peakMB,
          };
        };
        const small = { x: 0.25, y: 0.25, scale: 0.45, opacity: 0.85 };
        return {
          threeLayers1080p: await run(
            ["e_1080p60_h264_12min.mp4", "b_1080p60_h264_1min.mp4"],
            [
              { source: 0, inFrame: 6000, frames: 2700 },
              {
                source: 1,
                inFrame: 300,
                frames: 2700,
                transform: { ...small, x: -0.25, y: -0.25, opacity: 1 },
              },
              { source: 0, inFrame: 20000, frames: 2700, transform: small },
            ],
            1,
          ),
          twoLayers4kFull: await run(
            ["a_4k60_h264_120mbps_7min.mp4", "g_4k60_h264_50mbps_3min.mp4"],
            [
              { source: 0, inFrame: 3000, frames: 3000 },
              {
                source: 1,
                inFrame: 1200,
                frames: 3000,
                transform: { x: 0.2, y: 0.2, scale: 0.5, opacity: 0.9 },
              },
            ],
            1,
          ),
          twoLayers4kHalf: await run(
            ["a_4k60_h264_120mbps_7min.mp4", "g_4k60_h264_50mbps_3min.mp4"],
            [
              { source: 0, inFrame: 3000, frames: 3000 },
              {
                source: 1,
                inFrame: 1200,
                frames: 3000,
                transform: { x: 0.2, y: 0.2, scale: 0.5, opacity: 0.9 },
              },
            ],
            0.5,
          ),
        };
      },
      { seconds },
    );
    await page.close();
    return { seconds, ...result };
  },

  /**
   * Rendered ranges (S9.3, decision 0055): timelines this machine cannot draw at full rate, live
   * and then from ranges rendered ahead. Eight 1080p60 layers are more than the decoders there
   * are; four 4K60 layers with five effects each are more than the GPU draws in a frame.
   */
  async prerender(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 6 : 20;
    const out = {};
    for (const heavy of ["layers", "effects"]) {
      out[heavy] = await page.evaluate(
        async ({ seconds, heavy }) => {
          const R = window.previewResults;
          const F = R.FLICKS_PER_SECOND;
          const big = heavy === "effects";
          const stack = await window.benchEffects([
            "teal-orange",
            "film-grain",
            "vignette",
            "light-leaks",
            "rgb-glitch",
          ]);
          const effects = stack.map((s) => s.use);
          const sources = (
            big
              ? ["a_4k60_h264_120mbps_7min.mp4", "f_4k60_hevc_60mbps_3min.mp4"]
              : ["e_1080p60_h264_12min.mp4", "b_1080p60_h264_1min.mp4"]
          ).map((f) => ({ url: "/__test-media/file/" + f }));
          const frames = (seconds + 2) * 60;
          const list = R.layerList(
            Array.from({ length: big ? 4 : 8 }, (_, i) => ({
              source: i % 2,
              inFrame: 300 + (i % 2 ? 60 : 1800) * i,
              frames,
              transform: {
                ...(i === 0
                  ? {}
                  : {
                      x: 0.3 * Math.cos(i),
                      y: 0.3 * Math.sin(i),
                      scale: big ? 0.8 : 0.4,
                      opacity: 0.85,
                    }),
                ...(big ? { effects } : {}),
              },
            })),
          );
          const size = big
            ? { width: 3840, height: 2160, fps: 60 }
            : { width: 1920, height: 1080, fps: 60 };
          await window.preview.load(sources, list);
          window.preview.setPreviewScale(1);
          const play = async (ranges) => {
            // The grid even with no ranges: the renderer then counts what live drawing misses.
            window.preview.setRanges(ranges, F / 60, 2 * F);
            await window.preview.seek(0);
            R.history.length = 0;
            window.preview.play(0);
            const end = performance.now() + seconds * 1000 + 5000;
            while (window.preview.readPlayhead().time < (seconds - 0.5) * F) {
              if (performance.now() > end) break;
              await new Promise((r) => setTimeout(r, 50));
            }
            const h = R.history.slice();
            await R.pause();
            const playing = h.slice(2).filter((x) => x.playing);
            const last = playing.at(-1);
            const live = new Map();
            for (const x of h) for (const p of x.ranges.live) live.set(p.start, p);
            const due = [...live.values()].reduce((n, p) => n + p.due, 0);
            const missed = [...live.values()].reduce((n, p) => n + p.missed, 0);
            const { presented, dropped, late, entered } = last.ranges;
            return {
              fpsMin: Math.min(...playing.map((x) => x.fps)),
              live: { due, missed, percent: due ? Math.round((missed / due) * 1000) / 10 : 0 },
              ranges: { presented, dropped, late, entered },
              droppedPercent: presented ? Math.round((dropped / presented) * 1e4) / 100 : 0,
              outOfSync: last.sync.outOfSync,
              gpuPeakMB: last.memory.peakMB,
            };
          };
          const live = await play([]);
          const made = await window.benchPrerender(sources, list, size, seconds, big ? stack : []);
          const { ranges, ...rendering } = made;
          const cached = await play(ranges);
          window.preview.setRanges([], F / 60, 2 * F);
          const root = await navigator.storage.getDirectory();
          for (let i = 0; i < ranges.length; i++)
            await root.removeEntry(`bench-range-${i}.mp4`).catch(() => {});
          return { live, rendering, cached };
        },
        { seconds, heavy },
      );
      log(`prerender ${heavy}: ${JSON.stringify(out[heavy])}`);
    }
    await page.close();
    return out;
  },

  /**
   * Effects (spec §6.4, R.2): three 1080p60 layers, each with a stack of the app's own effects
   * (a look, film grain, a vignette, light leaks, an RGB glitch), the target "1080p, 3 video
   * layers with effects, 60 fps"; and the stack's own time per frame from the renderer's GPU
   * timer queries (CPU time without them), the target "non-AI effect stack < 4 ms at 720p",
   * measured here at 1080p, 2.25 times the pixels of 720p.
   */
  async effects(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 10 : 30;
    const result = await page.evaluate(
      async ({ seconds }) => {
        const R = window.previewResults;
        const stack = await window.benchEffects([
          "teal-orange",
          "film-grain",
          "vignette",
          "light-leaks",
          "rgb-glitch",
        ]);
        const effects = stack.map((s) => s.use);
        const small = { x: 0.25, y: 0.25, scale: 0.45, opacity: 0.85 };
        await window.preview.load(
          ["e_1080p60_h264_12min.mp4", "b_1080p60_h264_1min.mp4"].map((f) => ({
            url: "/__test-media/file/" + f,
          })),
          R.layerList([
            { source: 0, inFrame: 6000, frames: 2700, transform: { effects } },
            {
              source: 1,
              inFrame: 300,
              frames: 2700,
              transform: { ...small, x: -0.25, y: -0.25, opacity: 1, effects },
            },
            { source: 0, inFrame: 20000, frames: 2700, transform: { ...small, effects } },
          ]),
        );
        window.preview.setPreviewScale(1);
        await new Promise((r) => setTimeout(r, 1000));
        R.history.length = 0;
        window.preview.play(0);
        await new Promise((r) => setTimeout(r, seconds * 1000));
        const h = R.history;
        const l = h.at(-1);
        await R.pause();
        const playing = h.slice(2).filter((x) => x.playing);
        // Each report gives every effect's running mean (ms per use); a layer runs the whole stack.
        const stackMs = playing
          .map((x) => (x.effects ?? []).reduce((sum, e) => sum + (e.ms ?? 0), 0))
          .filter((ms) => ms > 0)
          .sort((a, b) => a - b);
        const at = (q) =>
          stackMs.length
            ? Math.round(
                stackMs[Math.min(stackMs.length - 1, Math.floor(stackMs.length * q))] * 100,
              ) / 100
            : null;
        const errors = [
          ...new Set(h.flatMap((x) => (x.effects ?? []).filter((e) => e.error).map((e) => e.key))),
        ];
        return {
          fpsMin: Math.min(...playing.map((x) => x.fps)),
          presented: l.presented,
          dropped: l.dropped,
          late: l.late,
          outOfSync: l.sync.outOfSync,
          gpuPeakMB: l.memory.peakMB,
          stack: stack.map((s) => s.id),
          stackMedianMs: at(0.5),
          stackP95Ms: at(0.95),
          errors,
        };
      },
      { seconds },
    );
    await page.close();
    return {
      seconds,
      ...result,
      droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
    };
  },

  /**
   * Motion blur (S5.6, decision 0039): one full-frame 1080p60 layer sliding left and right every
   * second, played without blur, with the default 8 samples at 180° and with 16 at 360°. The blur
   * draws the decoded frame once per sample, so its cost is the GPU's; the row reports fps,
   * dropped frames and the render worker's time per refresh for each.
   */
  async motionBlur(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 8 : 20;
    const passes = [
      ["off", null],
      ["8 samples", { shutter: 180, samples: 8 }],
      ["16 samples", { shutter: 360, samples: 16 }],
    ];
    const out = {};
    for (const [name, blur] of passes) {
      out[name] = await page.evaluate(
        async ({ seconds, blur, F }) => {
          const R = window.previewResults;
          const SECOND = 705_600_000;
          const frames = 60 * (seconds + 4);
          // Keys every second from -0.15 to 0.15 of the frame and back, in the cut's own time.
          const position = Array.from({ length: seconds + 5 }, (_, k) => ({
            t: k * SECOND,
            v: [k % 2 ? 0.15 : -0.15, 0],
            ease: "linear",
          }));
          const cuts = R.layerList([{ source: 0, inFrame: 600, frames }]).map((cut) => ({
            ...cut,
            keys: { position },
            ...(blur ? { motionBlur: { frame: F / 60, ...blur } } : {}),
          }));
          await window.preview.load([{ url: "/__test-media/file/b_1080p60_h264_1min.mp4" }], cuts);
          window.preview.setPreviewScale(1);
          await new Promise((r) => setTimeout(r, 1000));
          R.history.length = 0;
          window.preview.play(0);
          await new Promise((r) => setTimeout(r, seconds * 1000));
          const h = R.history;
          const l = h.at(-1);
          await R.pause();
          const playing = h.slice(2).filter((x) => x.playing);
          const ticks = playing.map((x) => x.tickMeanMs).sort((a, b) => a - b);
          return {
            fpsMin: Math.min(...playing.map((x) => x.fps)),
            presented: l.presented,
            dropped: l.dropped,
            late: l.late,
            outOfSync: l.sync.outOfSync,
            tickMedianMs: ticks[Math.floor(ticks.length / 2)] ?? null,
          };
        },
        { seconds, blur, F },
      );
      log(`motion blur ${name}: ${JSON.stringify(out[name])}`);
    }
    await page.close();
    return { seconds, ...out };
  },

  /**
   * Retiming (S9.5, decision 0052). The retimer's cost per frame at 1080p and 4K (a blended
   * picture, one made from the flow, the same blurred, and the first picture of a new pair, whose
   * flow is measured); footage at a quarter of its speed played with flow and the blur; and 4K60
   * read backwards: from the file itself and from a reverse copy, and how fast a copy is made.
   */
  async retime(context) {
    const lab = await openPage(context, "/retime.html");
    const cost = [];
    for (const [w, h] of [
      [1920, 1080],
      [3840, 2160],
    ])
      cost.push(await lab.evaluate(([w, h]) => window.retimeLab.flowCost(w, h), [w, h]));
    const backwards = await lab.evaluate(async () => {
      const url = `${location.origin}/__test-media/file/a_4k60_h264_120mbps_7min.mp4`;
      const span = { from: 5, to: 15 };
      const original = await window.retimeLab.reverseSpeed({ url, ...span, holdMB: 384 });
      const { file, ms, frames } = await window.retimeLab.reverseCopy({ url, ...span });
      const copy = await window.retimeLab.reverseSpeed({ url: file, from: 0, to: 10 });
      const check = await window.retimeLab.checkReverse({ url: file, from: 1, to: 8 });
      return { original, copy, check, copyMB: file.size / 1e6, copyFps: (frames * 1000) / ms };
    });
    await lab.close();
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 8 : 20;
    const plays = {};
    for (const [name, file, retime] of [
      ["1080p60 nearest", "b_1080p60_h264_1min.mp4", null],
      ["1080p60 flow", "b_1080p60_h264_1min.mp4", { interpolation: "flow", shutter: 0 }],
      ["1080p60 flow and blur", "b_1080p60_h264_1min.mp4", { interpolation: "flow", shutter: 180 }],
      [
        "4K60 flow and blur",
        "a_4k60_h264_120mbps_7min.mp4",
        { interpolation: "flow", shutter: 180 },
      ],
    ]) {
      plays[name] = await page.evaluate(
        async ({ seconds, file, retime, F }) => {
          const R = window.previewResults;
          const duration = (seconds + 4) * F;
          const span = duration / 4;
          const cut = {
            ...R.layerList([{ source: 0, inFrame: 600, frames: 60 }])[0],
            timing: { duration, span },
            ...(retime ? { retime: { ...retime, frame: F / 60 } } : {}),
          };
          await window.preview.load(
            [{ url: `/__test-media/file/${file}` }],
            [{ ...cut, out: cut.in + span }],
          );
          window.preview.setPreviewScale(1);
          await new Promise((r) => setTimeout(r, 1000));
          R.history.length = 0;
          window.preview.play(0);
          await new Promise((r) => setTimeout(r, seconds * 1000));
          const h = R.history;
          const l = h.at(-1);
          await R.pause();
          const playing = h.slice(2).filter((x) => x.playing);
          const ticks = playing.map((x) => x.tickMeanMs).sort((a, b) => a - b);
          return {
            fpsMin: Math.min(...playing.map((x) => x.fps)),
            presented: l.presented,
            dropped: l.dropped,
            late: l.late,
            tickMedianMs: ticks[Math.floor(ticks.length / 2)] ?? null,
          };
        },
        { seconds, file, retime, F },
      );
      log(`retime ${name}: ${JSON.stringify(plays[name])}`);
    }
    await page.close();
    return { cost, backwards, plays };
  },

  /**
   * Scopes (S6.4): 4K60 playback with all four scopes on. Every presented frame should get its
   * scopes (frames counted by the renderer against its fps, and received by the page), each
   * costing under 1 ms: GPU time from timer queries, and the worker's CPU time.
   */
  async scopes(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 10 : 30;
    const result = await page.evaluate(
      async ({ seconds, F }) => {
        const R = window.previewResults;
        await window.preview.open({ url: "/__test-media/file/a_4k60_h264_120mbps_7min.mp4" });
        let received = 0;
        window.preview.onScopes(() => received++);
        window.preview.setScopes({ kinds: ["histogram", "waveform", "parade", "vectorscope"] });
        R.history.length = 0;
        window.preview.play(100 * F);
        await new Promise((r) => setTimeout(r, seconds * 1000));
        const h = R.history;
        const l = h.at(-1);
        await R.pause();
        window.preview.setScopes(null);
        // Reports a whole second inside playback.
        const playing = h.slice(2, -1).filter((x) => x.playing);
        const s = playing.map((x) => x.scopes);
        const mean = (k) =>
          Math.round((s.reduce((a, x) => a + (x[k] ?? 0), 0) / Math.max(1, s.length)) * 1000) /
          1000;
        const max = (k) => Math.max(...s.map((x) => x[k] ?? 0));
        return {
          fpsMin: Math.min(...playing.map((x) => x.fps)),
          presented: l.presented,
          dropped: l.dropped,
          // The lowest share of a second's presented frames that got scopes.
          coveredMin: Math.min(...playing.map((x) => x.scopes.frames / Math.max(1, x.fps))),
          scopeFrames: s.reduce((a, x) => a + x.frames, 0),
          received,
          skipped: s.reduce((a, x) => a + x.skipped, 0),
          timerQueries: s.every((x) => x.gpuMeanMs !== null),
          gpuMeanMs: mean("gpuMeanMs"),
          gpuMaxMs: max("gpuMaxMs"),
          cpuMeanMs: mean("cpuMeanMs"),
          cpuMaxMs: max("cpuMaxMs"),
          exact: s.every((x) => x.exact),
        };
      },
      { seconds, F },
    );
    await page.close();
    return {
      seconds,
      ...result,
      droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
    };
  },

  /** The seeded cut stress list over H.264 and HEVC 4K60 files. */
  async cuts(context) {
    const page = await openPage(context, PREVIEW);
    const count = quick ? 30 : 100;
    const result = await page.evaluate(
      async ({ count, F }) => {
        const R = window.previewResults;
        const files = [
          "a_4k60_h264_120mbps_7min.mp4",
          "f_4k60_hevc_60mbps_3min.mp4",
          "g_4k60_h264_50mbps_3min.mp4",
        ];
        const cuts = R.stressList([25200, 10800, 10800], count, 1);
        const loaded = await window.preview.load(
          files.map((f) => ({ url: "/__test-media/file/" + f })),
          cuts,
        );
        R.history.length = 0;
        window.preview.play(0);
        await new Promise((r) => setTimeout(r, (loaded.duration / F) * 1000 + 3000));
        const l = [...R.history].reverse().find((s) => s.presented > 0);
        return {
          cuts: count,
          decoderSwitches: l.cuts.passed,
          ...l.cuts,
          dropped: l.dropped,
          late: l.late,
          outOfSync: l.sync.outOfSync,
        };
      },
      { count, F },
    );
    await page.close();
    return result;
  },

  /**
   * Clips at other speeds (S2.5): 1080p60 and 4K60 played at 0.25×, 2× and 4× through their time
   * map after 2 s at 1×, sound kept in pitch. Faster speeds decode that many more frames a second.
   */
  async speed(context) {
    const page = await openPage(context, PREVIEW);
    const timelineSeconds = quick ? 5 : 10;
    const runs = [];
    for (const file of ["b_1080p60_h264_1min.mp4", "a_4k60_h264_120mbps_7min.mp4"])
      for (const speed of [0.25, 2, 4]) {
        const result = await page.evaluate(
          async ({ file, speed, timelineSeconds, F }) => {
            const R = window.previewResults;
            const duration = timelineSeconds * F;
            const span = Math.round(duration * speed);
            // Two seconds at 1× first, so the fast clip's decoder is prepared while the picture
            // plays, as in the editor.
            const lead = { source: 0, in: 0, out: 2 * F, start: 0 };
            const cut = {
              source: 0,
              in: 4 * F,
              out: 4 * F + span,
              start: 2 * F,
              timing: { duration, span },
            };
            await window.preview.load([{ url: "/__test-media/file/" + file }], [lead, cut]);
            R.history.length = 0;
            window.preview.audio.resetDiagnostics();
            window.preview.play(0);
            await new Promise((r) => setTimeout(r, (timelineSeconds + 2) * 1000 + 1500));
            const h = R.history.filter((x) => x.presented > 0);
            const l = h.at(-1);
            await R.pause();
            const fps = h
              .slice(2)
              .filter((x) => x.playing)
              .map((x) => x.fps);
            return {
              presented: l.presented,
              dropped: l.dropped,
              late: l.late,
              fpsMin: Math.min(...fps),
              outOfSync: l.sync.outOfSync,
              syncChecks: l.sync.checks,
              underruns: window.preview.audio.diagnostics().underruns,
              // Where the picture fell out of sync (timeline seconds), to tell a cut from a run.
              offAt: h
                .filter((x, i) => i > 0 && x.sync.outOfSync > h[i - 1].sync.outOfSync)
                .map((x) => Math.round((x.playhead / F) * 100) / 100),
            };
          },
          { file, speed, timelineSeconds, F },
        );
        log(`  ${file} at ${speed}×: ${JSON.stringify(result)}`);
        runs.push({ file, speed, ...result });
      }
    await page.close();
    return { timelineSeconds, runs };
  },

  /**
   * Colour (S2.6, S6.1-S6.3): 4K60 played with every stage of the grade on (all fourteen adjust
   * values, a 33-point LUT, curves, HSL bands and colour wheels) and an adjustment layer over it
   * grading again: the heaviest per-pixel colour work a clip can ask for, at four times 1080p.
   */
  async graded(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 8 : 20;
    const result = await page.evaluate(
      async ({ seconds, F }) => {
        const R = window.previewResults;
        const size = 33;
        const data = new Float32Array(size ** 3 * 3);
        for (let b = 0; b < size; b++)
          for (let g = 0; g < size; g++)
            for (let r = 0; r < size; r++) {
              const o = ((b * size + g) * size + r) * 3;
              data.set([r / (size - 1), (g / (size - 1)) ** 0.9, (b / (size - 1)) ** 1.1], o);
            }
        window.preview.setLut("benchc0be0000000", { size, data });
        const grade = {
          temperature: 0.3,
          tint: -0.2,
          exposure: 0.1,
          contrast: 0.4,
          highlights: -0.3,
          shadows: 0.3,
          whites: 0.1,
          blacks: -0.1,
          saturation: 0.2,
          vibrance: 0.3,
          sharpen: 0.4,
          vignette: 0.5,
          fade: 0.2,
          grain: 0.3,
          // Colour depth (S6.1-S6.3): curves on every channel, every HSL band and every wheel.
          curves: {
            luma: [
              [0, 0],
              [0.25, 0.2],
              [0.75, 0.82],
              [1, 1],
            ],
            red: [
              [0, 0.02],
              [0.5, 0.52],
              [1, 1],
            ],
            green: [
              [0, 0],
              [0.5, 0.48],
              [1, 0.98],
            ],
            blue: [
              [0, 0.05],
              [0.5, 0.5],
              [1, 0.95],
            ],
          },
          hsl: Object.fromEntries(
            ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"].map(
              (band, i) => [band, [0.1 * ((i % 3) - 1), 0.2, -0.05]],
            ),
          ),
          wheels: {
            lift: [-0.2, -0.2, 0.05],
            gamma: [0.1, 0, 0],
            gain: [0.2, 0.15, -0.05],
            offset: [0, 0.05, 0],
          },
        };
        const duration = (seconds + 2) * F;
        const cuts = [
          {
            source: 0,
            in: 100 * F,
            out: 100 * F + duration,
            start: 0,
            layer: 0,
            transform: { grade, lut: "benchc0be0000000", lutIntensity: 0.7 },
          },
          {
            source: -1,
            in: 0,
            out: duration,
            start: 0,
            layer: 1,
            adjustment: true,
            muted: true,
            transform: { grade: { ...grade, sharpen: 0, grain: 0 }, opacity: 0.8 },
          },
        ];
        await window.preview.load(
          [{ url: "/__test-media/file/a_4k60_h264_120mbps_7min.mp4" }],
          cuts,
        );
        R.history.length = 0;
        window.preview.play(0);
        await new Promise((r) => setTimeout(r, seconds * 1000));
        const h = R.history;
        const l = h.at(-1);
        await R.pause();
        const fps = h
          .slice(2)
          .filter((x) => x.playing)
          .map((x) => x.fps);
        return {
          presented: l.presented,
          dropped: l.dropped,
          fpsMin: Math.min(...fps),
          outOfSync: l.sync.outOfSync,
          tickMaxMs: l.tickMaxMs,
        };
      },
      { seconds, F },
    );
    await page.close();
    return {
      seconds,
      ...result,
      droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
    };
  },

  /**
   * Text (S4.3, S4.5): 4K60 played under three text clips, each animated per character for the
   * whole run (a loop), with an outline, a shadow and a glow: the text drawn on every refresh.
   * Reports drops and the renderer's CPU time per text layer (building and submitting its passes;
   * the GPU's own time shows as drops). Fonts: Noto Sans from .cache/fonts, given as data.
   */
  async text(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 8 : 20;
    const result = await page.evaluate(
      async ({ seconds, F }) => {
        const R = window.previewResults;
        const bytes = new Uint8Array(
          await (await fetch("/__text-fonts/NotoSans.ttf")).arrayBuffer(),
        );
        window.preview.setTextFonts([
          {
            key: { family: "Noto Sans", weight: 400, italic: false },
            files: [{ subset: "", bytes }],
          },
        ]);
        const style = (size, color) => ({
          font: { family: "Noto Sans", weight: 400, italic: false },
          size,
          letterSpacing: 0,
          lineSpacing: 1.2,
          align: "center",
          case: "none",
          // A solid fill ignores its stops; a stored style always has two (the default ones).
          fill: {
            kind: "solid",
            color,
            stops: [
              { at: 0, color: "#ffffff" },
              { at: 1, color: "#9a9a9a" },
            ],
            angle: 90,
          },
          strokes: [{ color: "#000000", width: 8, join: "round", position: "outside" }],
          shadow: { enabled: true, color: "#000000b3", offset: [6, 6], blur: 16 },
          glow: { enabled: true, color: "#ffd060", radius: 24, strength: 0.6 },
          box: {
            enabled: false,
            color: "#000000b3",
            padding: [24, 12],
            radius: 8,
            extent: "block",
          },
        });
        const duration = (seconds + 2) * F;
        const loop = {
          duration: 2 * F,
          animators: [
            {
              unit: "character",
              order: "forward",
              seed: 0,
              start: 0,
              end: 1,
              spread: 0.7,
              properties: {
                position: [
                  { t: 0, v: [0, 0], ease: "easeInOut" },
                  { t: 0.5, v: [0, -0.3], ease: "easeInOut" },
                  { t: 1, v: [0, 0], ease: "linear" },
                ],
                rotation: [
                  { t: 0, v: 0, ease: "linear" },
                  { t: 0.5, v: 12, ease: "linear" },
                  { t: 1, v: 0, ease: "linear" },
                ],
              },
            },
          ],
        };
        const text = (content, size, color, y) => ({
          source: -1,
          in: 0,
          out: duration,
          start: 0,
          muted: true,
          transform: { y },
          text: {
            content,
            style: style(size, color),
            runs: [],
            boxMode: "auto",
            width: 1600,
            duration,
            animation: { loop },
          },
        });
        const cuts = [
          {
            source: 0,
            in: 100 * F,
            out: 100 * F + duration,
            start: 0,
            layer: 0,
          },
          { ...text("Renderly title, animated", 150, "#ffffff", -0.3), layer: 1 },
          { ...text("A second line of moving text", 110, "#7fe0ff", 0), layer: 2 },
          { ...text("And a third, smaller caption below", 80, "#ffe07f", 0.3), layer: 3 },
        ];
        await window.preview.load(
          [{ url: "/__test-media/file/a_4k60_h264_120mbps_7min.mp4" }],
          cuts,
        );
        // The text engine and the fonts load on first use: wait for the text to report frames.
        const started = performance.now();
        while (performance.now() - started < 20_000 && !(R.history.at(-1)?.text?.layers > 0)) {
          window.preview.seek(F);
          await new Promise((r) => setTimeout(r, 300));
        }
        R.history.length = 0;
        window.preview.play(0);
        await new Promise((r) => setTimeout(r, seconds * 1000));
        const h = R.history;
        const l = h.at(-1);
        await R.pause();
        const playing = h.slice(2).filter((x) => x.playing);
        const layers = playing.reduce((n, x) => n + x.text.layers, 0);
        return {
          presented: l.presented,
          dropped: l.dropped,
          fpsMin: Math.min(...playing.map((x) => x.fps)),
          outOfSync: l.sync.outOfSync,
          tickMaxMs: l.tickMaxMs,
          textLayers: layers,
          textMeanMs:
            Math.round(
              (playing.reduce((s, x) => s + x.text.meanMs * x.text.layers, 0) /
                Math.max(1, layers)) *
                1000,
            ) / 1000,
          textMaxMs: Math.max(...playing.map((x) => x.text.maxMs)),
        };
      },
      { seconds, F },
    );
    await page.close();
    return {
      seconds,
      ...result,
      droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
    };
  },

  /**
   * Compound clips (S7.2): a compound of three 1080p60 layers (one multiplied) over a 1080p60
   * layer, turned, cropped and at 85% opacity, so it is drawn isolated through an intermediate
   * every frame. Built as a real project and lowered by core, then played: 60 fps, nothing refused.
   */
  async compound(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 10 : 30;
    const result = await page.evaluate(
      async ({ seconds }) => {
        const R = window.previewResults;
        const cuts = await window.benchCompound(seconds);
        await window.preview.load([{ url: "/__test-media/file/b_1080p60_h264_1min.mp4" }], cuts);
        window.preview.setPreviewScale(1);
        await new Promise((r) => setTimeout(r, 1000));
        R.history.length = 0;
        window.preview.play(0);
        await new Promise((r) => setTimeout(r, seconds * 1000));
        const h = R.history;
        const l = h.at(-1);
        await R.pause();
        const playing = h.slice(2).filter((x) => x.playing);
        const ticks = playing.map((x) => x.tickMeanMs).sort((a, b) => a - b);
        return {
          layers: cuts.length,
          presented: l.presented,
          dropped: l.dropped,
          late: l.late,
          fpsMin: Math.min(...playing.map((x) => x.fps)),
          outOfSync: l.sync.outOfSync,
          tickMedianMs: ticks[Math.floor(ticks.length / 2)] ?? null,
          gpuPeakMB: l.memory.peakMB,
          refused: l.memory.refused ?? null,
        };
      },
      { seconds },
    );
    await page.close();
    return {
      seconds,
      ...result,
      droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
    };
  },

  /**
   * A camera (S7.4): a 4K60 clip, five stickers and four texts under a camera keyed all the way
   * (zoom, travel and turn), without and with its motion blur. 60 fps is the target without.
   */
  async camera(context) {
    const seconds = quick ? 10 : 30;
    const play = async (motionBlur) => {
      const page = await openPage(context, PREVIEW);
      const result = await page.evaluate(
        async ({ seconds, motionBlur }) => {
          const R = window.previewResults;
          const fonts = new Uint8Array(
            await (await fetch("/__text-fonts/NotoSans.ttf")).arrayBuffer(),
          );
          window.preview.setTextFonts([
            {
              key: { family: "Noto Sans", weight: 400, italic: false },
              files: [{ subset: "", bytes: fonts }],
            },
          ]);
          const canvas = new OffscreenCanvas(256, 256);
          const g = canvas.getContext("2d");
          g.lineWidth = 24;
          ["#ffb000", "#20c0ff", "#ff4080"].forEach((colour, i) => {
            g.strokeStyle = colour;
            g.beginPath();
            g.arc(128, 128, 108 - i * 36, 0, Math.PI * 2);
            g.stroke();
          });
          const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
          const key = "builtin.stickers/bench-ring@1.0.0";
          window.preview.setSticker(key, {
            key,
            kind: "image",
            bytes,
            mime: "image/png",
            loop: true,
          });
          const cuts = await window.benchCamera(seconds, motionBlur);
          await window.preview.load(
            [{ url: "/__test-media/file/a_4k60_h264_120mbps_7min.mp4" }],
            cuts,
          );
          window.preview.setPreviewScale(1);
          await new Promise((r) => setTimeout(r, 1500));
          R.history.length = 0;
          window.preview.play(0);
          await new Promise((r) => setTimeout(r, seconds * 1000));
          const h = R.history;
          const l = h.at(-1);
          await R.pause();
          const playing = h.slice(2).filter((x) => x.playing);
          const ticks = playing.map((x) => x.tickMeanMs).sort((a, b) => a - b);
          return {
            layers: cuts.length,
            presented: l.presented,
            dropped: l.dropped,
            fpsMin: Math.min(...playing.map((x) => x.fps)),
            outOfSync: l.sync.outOfSync,
            tickMedianMs: ticks[Math.floor(ticks.length / 2)] ?? null,
            gpuPeakMB: l.memory.peakMB,
            refused: l.memory.refused ?? null,
            texts: l.text?.layers ?? null,
          };
        },
        { seconds, motionBlur },
      );
      await page.close();
      return {
        ...result,
        droppedPercent: Math.round((result.dropped / Math.max(1, result.presented)) * 10000) / 100,
      };
    };
    return { seconds, plain: await play(false), blurred: await play(true) };
  },

  /**
   * Many layers (S7.1): 150 stickers and 150 texts over a 1080p60 clip, each small, the stickers
   * moving on keys. The frame rate should be as with one layer; GPU memory stays under the
   * ceiling because only the pixels each layer covers are drawn and stickers' pictures are kept
   * at the size they are shown.
   */
  manyLayers: (context) => manyLayers(context, false),

  /** The same 300 layers, the opacity of each linked to another clip's keys (S7.6, decision 0044). */
  linkedLayers: (context) => manyLayers(context, true),
  /** S10.3: 300 shape layers, all moving and changing, over 1080p60. */
  shapeLayers,

  /** A 4-second drag with a seek request on every display frame, after a warm-up drag. */
  async scrub(context) {
    const page = await openPage(context, PREVIEW);
    const result = await page.evaluate(
      async ({ F }) => {
        const R = window.previewResults;
        await window.preview.open({ url: "/__test-media/file/a_4k60_h264_120mbps_7min.mp4" });
        await new Promise((r) => setTimeout(r, 1000));
        await R.scrubTest(100 * F, 10 * F, 1);
        const drag = await R.scrubTest(150 * F, 30 * F, 4);
        await new Promise((r) => setTimeout(r, 1200));
        const s = R.history.at(-1).scrub;
        return {
          updatesPerSecond: Math.round((s.updates / 4) * 10) / 10,
          maxUiFrameMs: drag.maxUiFrameMs,
          restingExact: drag.exact,
        };
      },
      { F },
    );
    await page.close();
    return result;
  },

  /**
   * Proxies (S9.1, decision 0048): a proxy of the first 200 s of the 4K long-GOP file, then the
   * scrub scenario's drag over the original and over the proxy (how many pictures a second, and
   * how many were the frame asked for), and the 4K speed runs with pictures from the proxy and
   * sound from the original, as the editor plays them.
   */
  async proxies(context) {
    const page = await openPage(context, PREVIEW);
    const timelineSeconds = quick ? 5 : 10;
    const result = await page.evaluate(
      async ({ F, timelineSeconds }) => {
        const R = window.previewResults;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const original = { url: "/__test-media/file/a_4k60_h264_120mbps_7min.mp4" };
        const proxy = await R.makeProxy(original, "bench-proxy.mp4", 200);
        const drag = async (input) => {
          await window.preview.open(input);
          await sleep(1000);
          await R.scrubTest(100 * F, 10 * F, 1);
          const test = await R.scrubTest(150 * F, 30 * F, 4);
          await sleep(1200);
          const s = R.history.at(-1).scrub;
          return {
            requestsPerSecond: Math.round((test.requests / 4) * 10) / 10,
            updatesPerSecond: Math.round((s.updates / 4) * 10) / 10,
            keyframes: s.keyframes,
            keyframesOnFrame: s.keyframesOnFrame,
            maxUiFrameMs: test.maxUiFrameMs,
            restingExact: test.exact,
          };
        };
        const scrubOriginal = await drag(original);
        const scrubProxy = await drag(proxy.file);
        const runs = [];
        for (const speed of [0.25, 2, 4]) {
          const duration = timelineSeconds * F;
          const span = Math.round(duration * speed);
          const timing = { duration, span };
          // Pictures from the proxy (source 1), sound from the original (source 0).
          const cuts = [
            { source: 1, in: 0, out: 2 * F, start: 0 },
            { source: 1, in: 4 * F, out: 4 * F + span, start: 2 * F, timing },
          ];
          const voice = { track: 0, media: "o", stream: 0, gain: 0, pan: 0, channels: "stereo" };
          const fades = { fadeIn: 0, fadeOut: 0, fadeInCurve: "linear", fadeOutCurve: "linear" };
          const graph = {
            sequence: "s",
            tracks: [{ id: "t0", name: "", kind: "video" }],
            voices: [
              { clip: "lead", ...voice, ...fades, in: 0, start: 0, end: 2 * F },
              {
                clip: "fast",
                ...voice,
                ...fades,
                in: 4 * F,
                start: 2 * F,
                end: 2 * F + duration,
                timing,
                keepPitch: true,
              },
            ],
            duration: 2 * F + duration,
          };
          const size = { width: 3840, height: 2160 };
          await window.preview.load([original, proxy.file], cuts, size);
          await window.preview.update(
            [],
            cuts,
            size,
            undefined,
            R.planMix(graph, () => 0, 48_000),
          );
          R.history.length = 0;
          window.preview.audio.resetDiagnostics();
          window.preview.play(0);
          await sleep((timelineSeconds + 2) * 1000 + 1500);
          const h = R.history.filter((x) => x.presented > 0);
          const l = h.at(-1);
          await R.pause();
          const fps = h
            .slice(2)
            .filter((x) => x.playing)
            .map((x) => x.fps);
          runs.push({
            speed,
            presented: l.presented,
            dropped: l.dropped,
            late: l.late,
            fpsMin: Math.min(...fps),
            outOfSync: l.sync.outOfSync,
            syncChecks: l.sync.checks,
            underruns: window.preview.audio.diagnostics().underruns,
          });
        }
        const root = await navigator.storage.getDirectory();
        await root.removeEntry("bench-proxy.mp4").catch(() => {});
        return {
          proxy: { frames: proxy.frames, bytes: proxy.bytes, ms: proxy.ms },
          scrubOriginal,
          scrubProxy,
          runs,
        };
      },
      { F, timelineSeconds },
    );
    for (const run of result.runs) log(`  proxied 4K at ${run.speed}×: ${JSON.stringify(run)}`);
    await page.close();
    return { timelineSeconds, ...result };
  },

  /** Export speed and parity. */
  async export(context) {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 20 : 120;
    const result = await page.evaluate(
      async ({ seconds, F }) => {
        const R = window.previewResults;
        const sources = [
          { url: "/__test-media/file/e_1080p60_h264_12min.mp4" },
          { url: "/__test-media/file/b_1080p60_h264_1min.mp4" },
        ];
        const settings = {
          width: 1920,
          height: 1080,
          fps: 30,
          videoBitrate: 8e6,
          audioBitrate: 192e3,
        };
        const cuts = [
          { source: 0, in: 100 * F, out: (100 + seconds / 2) * F, start: 0 },
          { source: 1, in: 0, out: (seconds / 2) * F, start: (seconds / 2) * F },
        ];
        const ex = await R.exportTest(sources, cuts, settings, "bench-export.mp4");
        const root = await navigator.storage.getDirectory();
        await root.removeEntry("bench-export.mp4").catch(() => {});
        const layered = R.layerList([
          { source: 0, inFrame: 6000, frames: 1800 },
          {
            source: 1,
            inFrame: 300,
            frames: 1800,
            transform: { x: -0.25, y: -0.25, scale: 0.45, opacity: 1 },
          },
        ]);
        const times = Array.from({ length: 20 }, (_, i) => Math.floor((i * 37) % 899) * (F / 30));
        const parity = await R.parityTest(sources, layered, settings, times);
        return {
          ok: ex.result.ok,
          frames: ex.result.frames,
          exportSeconds: ex.result.seconds,
          parityIdentical: parity.filter((p) => p.sameSize && p.maxDiff === 0).length,
          parityFrames: parity.length,
        };
      },
      { seconds, F },
    );
    await page.close();
    return {
      timelineSeconds: seconds,
      ...result,
      timesRealTime: Math.round((seconds / result.exportSeconds) * 10) / 10,
    };
  },

  /**
   * S2.4: waveform peaks of a two-hour file, through the probe worker as the editor computes
   * them: how soon the first part is there (it appears progressively), how long all of it takes,
   * and how fast the saved peaks read back from the project cache (reopening).
   */
  async waveform(context) {
    const page = await openPage(context, PREVIEW);
    const result = await page.evaluate(async () => {
      const R = window.previewResults;
      const file = await (await fetch("/__test-media/file/h_audio_2h.m4a")).blob();
      const prober = R.createProber(1);
      const started = performance.now();
      let firstMs = null;
      let chunks = 0;
      const parts = [];
      try {
        const length = await prober.peaks(file, (chunk) => {
          firstMs ??= performance.now() - started;
          chunks++;
          parts.push(chunk);
        }).done;
        const totalMs = performance.now() - started;
        const peaks = new Uint8Array(length);
        for (const part of parts) peaks.set(part.peaks, part.start);
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("bench-peaks", { create: true });
        // Kept in the analysis cache, then read back through a new one, as on reopening.
        const fingerprint = { size: file.size ?? 0, modified: 0, head: "sha256-bench" };
        await R.savePeaks(new R.AnalysisCache(dir), fingerprint, 0, 200, peaks);
        const reading = performance.now();
        const read = await R.readPeaks(new R.AnalysisCache(dir), fingerprint, 0, 200);
        const reopenMs = performance.now() - reading;
        await root.removeEntry("bench-peaks", { recursive: true });
        return {
          seconds: length / 200,
          chunks,
          firstMs: Math.round(firstMs),
          totalMs: Math.round(totalMs),
          reopenMs: Math.round(reopenMs * 10) / 10,
          sameAfterReopen:
            read !== null && read.length === peaks.length && read.every((v, i) => v === peaks[i]),
          loudest: peaks.reduce((m, v) => Math.max(m, v), 0),
        };
      } finally {
        prober.close();
      }
    });
    await page.close();
    return result;
  },

  /**
   * S2.4: an hour-long mix of twelve tracks (clips with fades, keyed volume and pans), exported
   * as sound only, with the JS memory of the page and its workers sampled as it goes. After the
   * caches fill, the only growth allowed is the MP4 index, which a standard (not fragmented) MP4
   * keeps until the end: about 25-30 MB per hour of audio, measured (2026-11-29).
   */
  async mix(context) {
    return mixScenario(context, false);
  },

  /**
   * S8.2: the same hour of twelve tracks with audio effect chains everywhere: an equaliser and a
   * compressor on every clip, a compressor and a limiter on every track, an equaliser and a
   * limiter on the master (decision 0047). Must stay far above real time.
   */
  async mixChains(context) {
    return mixScenario(context, true);
  },

  /**
   * Whether exports write the right source frames where decoders are pushed hardest: 4K60 HEVC,
   * whose hardware decoder once wrote over pictures still being read (about 5% of frames), and
   * fourteen layers on fewer decoders. Every run must give the same frames, and frames exported
   * on their own must be the same ones.
   */
  async exportFrames(context) {
    const page = await openPage(context, "/export.html");
    const result = {};
    for (const [name, seconds, runs] of [
      ["decode4k", 8, quick ? 3 : 8],
      ["decode4kAvc", 8, 2],
      ["layers8", 4, 2],
      ["layers14", 4, 2],
    ])
      result[name] = await page.evaluate(
        async ([name, seconds, runs]) => {
          const run = async (range) => {
            const { ms, result } = await window.exportBench.exportTo("f", name, seconds, {
              workers: 1,
              hash: true,
              ...(range ? { range } : {}),
            });
            if (!result.ok) throw new Error(`${name}: ${result.message ?? result.reason}`);
            return { ms: Math.round(ms), hashes: result.frameHashes };
          };
          const all = [];
          for (let i = 0; i < runs; i++) all.push(await run());
          const first = all[0].hashes;
          const varying = first.filter((h, k) => all.some((r) => r.hashes[k] !== h)).length;
          const at = Array.from({ length: 10 }, (_, i) =>
            Math.floor(((i + 0.3) * first.length) / 10),
          );
          let wrong = 0;
          for (const k of at) {
            const alone = await run([k / 30, (k + 1) / 30]);
            if (alone.hashes[0] !== first[k]) wrong++;
          }
          return {
            runs,
            frames: first.length,
            varying,
            checked: at.length,
            wrong,
            ms: all.map((r) => r.ms),
          };
        },
        [name, seconds, runs],
      );
    await page.close();
    return result;
  },

  /**
   * Parallel export (S9.4, decision 0051): the same timelines as a single pass and split over
   * workers, taking turns three times, with how busy the machine was with other work before each.
   * Then, once, every frame given to the encoder compared, the file read back, and how close the
   * decoded frames around the joins are to the picture drawn, against the single pass's.
   */
  async parallelExport(context) {
    const page = await openPage(context, "/export.html");
    const seconds = quick ? 24 : 60;
    const rounds = quick ? 1 : 3;
    const cases = {
      vp9: { label: "1080p30 VP9 (software encoder)", workers: 4 },
      vp9uhd: { label: "2160p30 VP9 (software encoder)", workers: 4 },
      texts: { label: "sixty moving texts, hardware H.264", workers: 2 },
      plain: { label: "1080p30 hardware H.264 (the app keeps one pass)", workers: 2 },
    };
    const result = { seconds, cores: cpus().length };
    const run = (file, name, options) =>
      page.evaluate(
        async ([file, name, seconds, options]) => {
          const { ms, result } = await window.exportBench.exportTo(file, name, seconds, options);
          if (!result.ok) throw new Error(`${name}: ${result.message ?? result.reason}`);
          return { ms: Math.round(ms), ...result };
        },
        [file, name, seconds, options],
      );
    for (const [name, { label, workers }] of Object.entries(cases)) {
      const single = [];
      const parallel = [];
      const otherLoad = [];
      for (let i = 0; i < rounds; i++) {
        otherLoad.push(await cpuLoad());
        single.push((await run("one", name, { workers: 1 })).ms);
        otherLoad.push(await cpuLoad());
        parallel.push((await run("many", name, { workers })).ms);
      }
      const ratios = single.map((ms, i) => Math.round((ms / parallel[i]) * 100) / 100);
      result[name] = { label, workers, single, parallel, otherLoad, speedup: median(ratios) };
    }
    const one = await run("one", "vp9", { workers: 1, hash: true });
    const many = await run("many", "vp9", { workers: 4, hash: true });
    const around = many.joins.slice(0, 8).flatMap((k) => [k - 1, k, k + 1, k + 2, k + 8]);
    const elsewhere = many.joins.slice(0, 8).map((k) => k + 25);
    const check = await page.evaluate(
      async ([seconds, around, elsewhere]) => {
        const X = window.exportBench;
        const read = async (file) => {
          const { times, packets, keyframes, size, duration, audio } = await X.inspect(file);
          const late = times.map((t, k) => Math.abs(t - k / 30));
          return {
            frames: times.length,
            packets,
            keyframes: keyframes.length,
            size,
            duration,
            audio,
            worstTimeMs: Math.round(Math.max(...late) * 1e5) / 100,
          };
        };
        const mean = (v) => Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100;
        const psnr = async (file, at) => {
          const v = await X.quality(file, "vp9", seconds, at);
          return { mean: mean(v), lowest: Math.round(Math.min(...v) * 100) / 100 };
        };
        return {
          single: await read("one"),
          parallel: await read("many"),
          atJoins: { single: await psnr("one", around), parallel: await psnr("many", around) },
          elsewhere: {
            single: await psnr("one", elsewhere),
            parallel: await psnr("many", elsewhere),
          },
        };
      },
      [seconds, around, elsewhere],
    );
    result.check = {
      ...check,
      joins: many.joins.length,
      retired: many.retired ?? [],
      differentFrames: one.frameHashes.filter((hash, k) => hash !== many.frameHashes[k]).length,
    };
    await page.close();
    return result;
  },
};

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** The share of the machine's processors in use over one second, in percent. */
async function cpuLoad() {
  const read = () =>
    cpus().reduce(
      (sum, { times }) => ({
        idle: sum.idle + times.idle,
        all: sum.all + Object.values(times).reduce((a, b) => a + b, 0),
      }),
      { idle: 0, all: 0 },
    );
  const before = read();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const after = read();
  return Math.round(100 * (1 - (after.idle - before.idle) / Math.max(1, after.all - before.all)));
}

async function mixScenario(context, chains) {
  {
    const page = await openPage(context, PREVIEW);
    const seconds = quick ? 300 : 3600;
    const result = await page.evaluate(
      async ({ seconds, F, chains }) => {
        const n = (i) => `0000000000000${i}`.slice(-16).replace(/[^0-9]/g, "0");
        const eq = (i) => ({
          type: "audioEq",
          id: n(i),
          enabled: true,
          values: {
            lowCut: true,
            lowCutFrequency: 90,
            peak1Gain: 4,
            peak2Gain: -3,
            highShelfGain: 2,
          },
        });
        const comp = (i) => ({
          type: "audioCompressor",
          id: n(i),
          enabled: true,
          values: { threshold: -28, ratio: 4, knee: 6, attack: 5, release: 120, makeup: 4 },
        });
        const limiter = (i) => ({
          type: "audioLimiter",
          id: n(i),
          enabled: true,
          values: { ceiling: -1, release: 50 },
        });
        const R = window.previewResults;
        const sources = [
          { url: "/__test-media/file/e_1080p60_h264_12min.mp4" },
          { url: "/__test-media/file/b_1080p60_h264_1min.mp4" },
        ];
        const voices = [];
        for (let track = 0; track < 12; track++) {
          const length = track % 3 === 0 ? 50 : 600; // the 1-minute file gives 50 s clips
          for (let start = 0; start < seconds; start += length) {
            const end = Math.min(seconds, start + length);
            voices.push({
              clip: `c${track}-${start}`,
              track,
              media: track % 3 === 0 ? "b" : "e",
              stream: 0,
              in: ((track * 7) % 10) * F,
              start: start * F,
              end: end * F,
              gain: -18,
              ...(track % 4 === 1
                ? {
                    gainKeys: [
                      { t: 0, v: -30, ease: "linear" },
                      { t: 20 * F, v: -12, ease: "auto" },
                    ],
                  }
                : {}),
              pan: ((track % 5) - 2) / 2,
              channels: track % 2 ? "mono" : "stereo",
              fadeIn: F,
              fadeOut: 2 * F,
              fadeInCurve: "equalPower",
              fadeOutCurve: "sCurve",
              ...(chains ? { effects: [eq(1), comp(2)] } : {}),
            });
          }
        }
        voices.sort((a, b) => a.start - b.start || a.track - b.track);
        const graph = {
          sequence: "s",
          tracks: Array.from({ length: 12 }, (_, i) => ({
            id: `t${i}`,
            name: "",
            kind: "audio",
            ...(chains ? { effects: [comp(3), limiter(4)] } : {}),
          })),
          voices,
          duration: seconds * F,
          ...(chains ? { masterEffects: [eq(5), limiter(6)] } : {}),
        };
        const mix = R.planMix(graph, (media) => (media === "e" ? 0 : 1), 48_000);
        const settings = {
          width: 320,
          height: 180,
          fps: 30,
          videoBitrate: 1e6,
          audioBitrate: 192e3,
          audioOnly: true,
        };
        // JS memory of the page and its workers together (the export worker's heap is not
        // reported on its own), sampled through the export. Each measurement is taken after a
        // garbage collection, so it is what is really held.
        const samples = [];
        let sampling = true;
        const sample = async () => {
          while (sampling) {
            const m = await performance.measureUserAgentSpecificMemory();
            samples.push(Math.round(m.bytes / 1e5) / 10);
            await new Promise((r) => setTimeout(r, 1000));
          }
        };
        const sampler = sample();
        const ex = await R.exportTest(sources, [], settings, "bench-mix.m4a", undefined, mix);
        sampling = false;
        await sampler;
        const root = await navigator.storage.getDirectory();
        await root.removeEntry("bench-mix.m4a").catch(() => {});
        // Compared from a quarter of the way in: the decoders' and sources' caches fill first.
        const settle = Math.max(1, Math.floor(samples.length / 4));
        return {
          ok: ex.result.ok,
          error: ex.result.ok ? null : (ex.result.message ?? ex.result.reason),
          lanes: mix.lanes.length,
          exportSeconds: ex.result.seconds,
          samples: samples.length,
          memoryEarlyMB: samples[settle] ?? null,
          memoryEndMB: samples.at(-1) ?? null,
          memoryPeakMB: samples.length ? Math.max(...samples) : null,
          memoryMB: samples,
        };
      },
      { seconds, F, chains },
    );
    await page.close();
    return {
      mixSeconds: seconds,
      ...result,
      timesRealTime: Math.round((seconds / result.exportSeconds) * 10) / 10,
    };
  }
}

/** Spec §6.4 targets, with what each result is compared against. */
function compare(r) {
  const row = (measure, target, value, pass) => ({ measure, target, value, pass });
  const na = (measure, target, why) => ({ measure, target, value: null, pass: null, note: why });
  return [
    row(
      "Import of a 6 GB file to usable",
      "< 1 s",
      `${r.decode.openMs} ms (${r.decode.fileGB} GB)`,
      r.decode.openMs < 1000,
    ),
    row(
      "Main-thread heap after import",
      "< 50 MB",
      `${r.decode.mainHeapMB} MB`,
      r.decode.mainHeapMB !== null && r.decode.mainHeapMB < 50,
    ),
    row(
      "4K60 single-layer playback",
      "60 fps, < 0.1% dropped",
      `${r.play4k.fpsMin} fps min, ${r.play4k.droppedPercent}% dropped`,
      r.play4k.fpsMin >= 59 && r.play4k.droppedPercent < 0.1,
    ),
    row(
      "1080p, 3 video layers",
      "60 fps",
      `${r.layers.threeLayers1080p.fpsMin} fps min`,
      r.layers.threeLayers1080p.fpsMin >= 59,
    ),
    row(
      "Exact seek, 4K long-GOP",
      "median < 120 ms",
      `${r.decode.seekMedianMs} ms`,
      r.decode.seekMedianMs < 120,
    ),
    row(
      "Scrub picture update while dragging",
      "≥ 30 per second",
      `${r.scrub.updatesPerSecond}/s, worst UI frame ${r.scrub.maxUiFrameMs} ms`,
      r.scrub.updatesPerSecond >= 30,
    ),
    row(
      "1080p, 3 video layers with effects",
      "60 fps",
      `${r.effects.fpsMin} fps min, ${r.effects.droppedPercent}% dropped; each layer: ${r.effects.stack.join(", ")}`,
      r.effects.fpsMin >= 59 && r.effects.errors.length === 0,
    ),
    row(
      "Non-AI effect stack per frame",
      "< 4 ms at 720p (measured at 1080p)",
      `${r.effects.stackMedianMs} ms median, ${r.effects.stackP95Ms} ms 95th percentile (${r.effects.stack.length} effects)`,
      r.effects.stackP95Ms !== null && r.effects.stackP95Ms < 4,
    ),
    ...(r.motionBlur
      ? [
          row(
            "1080p60 layer with motion blur (S5.6)",
            "60 fps, as without blur",
            ["off", "8 samples", "16 samples"]
              .map(
                (n) =>
                  `${n}: ${r.motionBlur[n].fpsMin} fps min, ${r.motionBlur[n].dropped} of ${r.motionBlur[n].presented} dropped, render ${r.motionBlur[n].tickMedianMs} ms`,
              )
              .join("; "),
            r.motionBlur["16 samples"].fpsMin >= 59,
          ),
        ]
      : []),
    ...(r.retime
      ? [
          row(
            "Pictures made between frames, per frame (S9.5)",
            "flow with the footage blur < 4 ms at 4K, a new pair included",
            r.retime.cost
              .map(
                (c) =>
                  `${c.size}: blend ${c.blendMs} ms, flow ${c.flowMs}, with blur ${c.flowBlurMs}, new pair ${c.flowNewPairMs}, ${c.memoryMB} MB`,
              )
              .join("; "),
            r.retime.cost.every((c) => c.flowNewPairMs + c.flowBlurMs < 4),
          ),
          row(
            "Footage at 0.25× with flow and blur (S9.5)",
            "60 fps at 1080p and 4K, < 0.5% dropped",
            Object.entries(r.retime.plays)
              .map(([n, p]) => `${n}: ${p.fpsMin} fps min, ${p.dropped} of ${p.presented} dropped`)
              .join("; "),
            Object.entries(r.retime.plays).every(
              ([n, p]) =>
                n.includes("nearest") || (p.fpsMin >= 59 && p.dropped < p.presented / 200),
            ),
          ),
          row(
            "4K60 backwards (S9.5)",
            "a reverse copy reads at ≥ 60 fps, every frame right",
            `the original ${Math.round(r.retime.backwards.original.fps)} fps (first frame ${Math.round(r.retime.backwards.original.firstMs)} ms), its copy ${Math.round(r.retime.backwards.copy.fps)} fps (${Math.round(r.retime.backwards.copy.firstMs)} ms); 10 s copied at ${Math.round(r.retime.backwards.copyFps)} fps into ${Math.round(r.retime.backwards.copyMB)} MB`,
            r.retime.backwards.copy.fps >= 60 && r.retime.backwards.check.wrong === 0,
          ),
        ]
      : []),
    ...(r.compound
      ? [
          row(
            "Compound of three 1080p60 layers over 1080p60, isolated (S7.2)",
            "60 fps, < 0.5% dropped, nothing refused",
            `${r.compound.fpsMin} fps min, ${r.compound.droppedPercent}% dropped, ` +
              `render ${r.compound.tickMedianMs} ms median, GPU ${r.compound.gpuPeakMB} MB peak, ` +
              `${r.compound.refused} refused`,
            r.compound.fpsMin >= 59 && r.compound.droppedPercent < 0.5 && r.compound.refused === 0,
          ),
        ]
      : []),
    ...(r.camera
      ? [
          row(
            "Ten layers over 4K60 under a keyed camera (S7.4)",
            "60 fps, < 0.5% dropped, nothing refused",
            `${r.camera.plain.fpsMin} fps min, ${r.camera.plain.droppedPercent}% dropped, ` +
              `render ${r.camera.plain.tickMedianMs} ms median, GPU ${r.camera.plain.gpuPeakMB} MB peak, ` +
              `${r.camera.plain.refused} refused; with motion blur ${r.camera.blurred.fpsMin} fps min, ` +
              `${r.camera.blurred.droppedPercent}% dropped`,
            r.camera.plain.fpsMin >= 59 &&
              r.camera.plain.droppedPercent < 0.5 &&
              r.camera.plain.refused === 0,
          ),
        ]
      : []),
    ...(r.linkedLayers
      ? [
          row(
            "300 layers at 1080p60, each opacity linked to another clip (S7.6)",
            "60 fps, < 0.5% dropped",
            `${r.linkedLayers.fpsMin} fps min, ${r.linkedLayers.droppedPercent}% dropped, ` +
              `render ${r.linkedLayers.tickMedianMs} ms median`,
            r.linkedLayers.fpsMin >= 59 && r.linkedLayers.droppedPercent < 0.5,
          ),
        ]
      : []),
    ...(r.prerender
      ? [
          row(
            "Timelines too heavy to play live, rendered ahead (S9.3)",
            "60 fps, < 0.5% dropped, where live drawing misses frames",
            Object.entries(r.prerender)
              .map(
                ([name, { live, rendering, cached }]) =>
                  `${name}: live ${live.live.percent}% of frames missed, rendered ` +
                  `${cached.fpsMin} fps min, ${cached.droppedPercent}% dropped (made at ` +
                  `${rendering.fps} fps, ${rendering.mbPerMinute} MB a minute)`,
              )
              .join("; "),
            Object.values(r.prerender).every(
              ({ live, cached }) =>
                live.live.percent > 2 && cached.fpsMin >= 59 && cached.droppedPercent < 0.5,
            ),
          ),
        ]
      : []),
    ...(r.shapeLayers
      ? [
          row(
            "300 animated shape layers over 1080p60",
            "60 fps",
            `${r.shapeLayers.fpsMin} fps min, ${r.shapeLayers.droppedPercent}% dropped, ` +
              `render ${r.shapeLayers.tickMedianMs} ms median, ` +
              `GPU ${r.shapeLayers.gpuPeakMB} MB peak, ${r.shapeLayers.refused} refused`,
            r.shapeLayers.fpsMin >= 59 &&
              r.shapeLayers.droppedPercent < 0.5 &&
              r.shapeLayers.refused === 0,
          ),
        ]
      : []),
    ...(r.manyLayers
      ? [
          row(
            "300 layers at 1080p60: 150 stickers, 150 texts (S7.1)",
            "60 fps, < 0.5% dropped, no target refused",
            `${r.manyLayers.fpsMin} fps min, ${r.manyLayers.droppedPercent}% dropped, ` +
              `render ${r.manyLayers.tickMedianMs} ms median, text ${r.manyLayers.textMeanMs} ms a layer, ` +
              `GPU ${r.manyLayers.gpuPeakMB} MB peak, ${r.manyLayers.refused} refused`,
            r.manyLayers.fpsMin >= 59 &&
              r.manyLayers.droppedPercent < 0.5 &&
              r.manyLayers.refused === 0,
          ),
        ]
      : []),
    row(
      "Scopes while playing 4K60 (S6.4)",
      "every frame, < 1 ms per frame",
      `${Math.round(r.scopes.coveredMin * 100)}% of frames at least, ${r.scopes.fpsMin} fps min, ` +
        `${r.scopes.droppedPercent}% dropped; GPU ${r.scopes.gpuMeanMs} ms mean ` +
        `(${r.scopes.gpuMaxMs} max), worker CPU ${r.scopes.cpuMeanMs} ms mean`,
      r.scopes.coveredMin >= 0.95 &&
        r.scopes.fpsMin >= 59 &&
        (r.scopes.timerQueries ? r.scopes.gpuMeanMs : r.scopes.cpuMeanMs) < 1,
    ),
    na(
      "Timeline redraw, 500 clips",
      "< 2 ms",
      "Measured by pnpm test:timeline (the editor), not here",
    ),
    row(
      "Colour: 4K60 with every grade stage, a LUT and an adjustment layer (S2.6)",
      "60 fps, < 0.1% dropped (the per-frame 720p effect budget, 4 ms, is not timed on the GPU here)",
      `${r.graded.fpsMin} fps min, ${r.graded.droppedPercent}% dropped, ${r.graded.outOfSync} out of sync`,
      r.graded.fpsMin >= 59 && r.graded.droppedPercent < 0.1,
    ),
    row(
      "Text: 4K60 under three animated text clips with outline, shadow and glow (S4.3)",
      "60 fps, < 0.1% dropped",
      `${r.text.fpsMin} fps min, ${r.text.droppedPercent}% dropped, ${r.text.outOfSync} out of sync; CPU per text layer ${r.text.textMeanMs} ms mean, ${r.text.textMaxMs} ms max`,
      r.text.fpsMin >= 59 && r.text.droppedPercent < 0.1,
    ),
    row(
      "Export, 1080p30, no AI effects",
      "faster than real time",
      `${r.export.timesRealTime}× real time`,
      r.export.timesRealTime > 1,
    ),
    row(
      "Waveform of a two-hour file appears progressively (S2.4)",
      "first part < 1 s; reopened from the cache < 100 ms",
      `first part ${r.waveform.firstMs} ms, all ${(r.waveform.totalMs / 1000).toFixed(1)} s in ${r.waveform.chunks} parts; reopened in ${r.waveform.reopenMs} ms${r.waveform.sameAfterReopen ? "" : " (different!)"}`,
      r.waveform.firstMs < 1000 && r.waveform.reopenMs < 100 && r.waveform.sameAfterReopen,
    ),
    row(
      "One-hour mix of 12 tracks exports with flat memory (S2.4)",
      "after warm-up, growth ≤ the MP4 index (40 MB per hour)",
      r.mix.ok
        ? `${r.mix.lanes} lanes, ${r.mix.timesRealTime}× real time; JS memory ${r.mix.memoryEarlyMB} → ${r.mix.memoryEndMB} MB (peak ${r.mix.memoryPeakMB})`
        : `failed: ${r.mix.error}`,
      r.mix.ok &&
        r.mix.memoryEndMB !== null &&
        r.mix.memoryEndMB <= r.mix.memoryEarlyMB + (40 * r.mix.mixSeconds) / 3600,
    ),
    row(
      "One-hour mix of 12 tracks with audio effect chains everywhere (S8.2)",
      "far above real time (≥ 10×), memory as flat as without chains",
      r.mixChains?.ok
        ? `${r.mixChains.lanes} lanes, ${r.mixChains.timesRealTime}× real time (without chains ${r.mix?.timesRealTime ?? "?"}×); JS memory ${r.mixChains.memoryEarlyMB} → ${r.mixChains.memoryEndMB} MB`
        : `failed: ${r.mixChains?.error ?? "not run"}`,
      !!r.mixChains?.ok &&
        r.mixChains.timesRealTime >= 10 &&
        r.mixChains.memoryEndMB !== null &&
        r.mixChains.memoryEndMB <= r.mixChains.memoryEarlyMB + (40 * r.mixChains.mixSeconds) / 3600,
    ),
    ...parallelRows(r.parallelExport),
    exportFramesRow(r.exportFrames),
    row(
      "Clips at 0.25×, 2× and 4× stay in sync after a cut (S2.5)",
      "1080p60 at all three and 4K60 at 0.25×: 0 refreshes out of sync; no audio drop-outs anywhere; 4K60 (120 Mbps) at 2× and 4× reported (decode-bound; proxies, M6)",
      r.speed.runs
        .map(
          (x) =>
            `${x.file.slice(0, 1)} ${x.speed}×: ${x.outOfSync}/${x.syncChecks} off, ${x.presented} shown, ${x.dropped} not shown`,
        )
        .join("; "),
      r.speed.runs.every(
        (x) =>
          x.underruns === 0 && (x.outOfSync === 0 || (x.file.startsWith("a_4k") && x.speed > 1)),
      ),
    ),
    r.proxies
      ? row(
          "Proxied 4K long-GOP scrubs frame-exact and plays at other speeds (S9.1)",
          "scrub ≥ 60 pictures a second, every one the frame asked for; 4K60 at 0.25×, 2× and 4× from the proxy: 0 refreshes out of sync",
          `scrub ${r.proxies.scrubProxy.updatesPerSecond}/s with ${r.proxies.scrubProxy.keyframesOnFrame} of ${r.proxies.scrubProxy.keyframes} on frame (original ${r.proxies.scrubOriginal.updatesPerSecond}/s, ${r.proxies.scrubOriginal.keyframesOnFrame} of ${r.proxies.scrubOriginal.keyframes}); ` +
            r.proxies.runs.map((x) => `${x.speed}×: ${x.outOfSync}/${x.syncChecks} off`).join("; "),
          r.proxies.scrubProxy.updatesPerSecond >= 60 &&
            r.proxies.scrubProxy.keyframesOnFrame === r.proxies.scrubProxy.keyframes &&
            r.proxies.runs.every((x) => x.outOfSync === 0 && x.underruns === 0),
        )
      : na("Proxied 4K long-GOP scrub and speeds (S9.1)", "see the proxies scenario", "not run"),
    ...speechRows(r.speech),
    row(
      "Cold start to interactive",
      "< 2 s on a warm cache",
      `${r.coldStart.readyMs} ms (spike page)`,
      r.coldStart.readyMs < 2000,
    ),
  ];
}

/** The right source frames from 4K60 HEVC and from more layers than decoders. */
function exportFramesRow(frames) {
  const cases = Object.entries(frames?.error ? {} : (frames ?? {}));
  return {
    measure: "Exports write the right source frames (4K60 HEVC, 8 and 14 layers)",
    target: "every run the same; frames exported alone the same",
    value:
      cases
        .map(
          ([name, c]) =>
            `${name}: ${c.varying} of ${c.frames} vary over ${c.runs} runs, ${c.wrong} of ${c.checked} differ alone, ${(median(c.ms) / 1000).toFixed(1)} s`,
        )
        .join("; ") ||
      (frames?.error ?? "not run"),
    pass: cases.length > 0 && cases.every(([, c]) => c.varying === 0 && c.wrong === 0),
  };
}

/** S9.4: exports split over workers against a single pass. */
function parallelRows(p) {
  const ready = p && !p.error;
  const times = (c) =>
    `${c.label}: ${c.speedup}× with ${c.workers} (${(median(c.single) / 1000).toFixed(1)} → ${(median(c.parallel) / 1000).toFixed(1)} s; other work took ${median(c.otherLoad)}% of the processors)`;
  const { check } = p ?? {};
  return [
    {
      measure: "CPU-bound exports split over workers (S9.4)",
      target: "at least 2× faster than a single pass on an 8-core machine",
      value: ready ? [p.vp9, p.vp9uhd, p.texts].map(times).join("; ") : (p?.error ?? "not run"),
      pass: ready ? [p.vp9, p.vp9uhd, p.texts].every((c) => c.speedup >= 2) : false,
    },
    {
      measure: "A split export against a single pass (S9.4)",
      target: "the same frames given to the encoder; every frame in the file at its time",
      value: ready
        ? `${check.differentFrames} frames differ over ${check.joins} joins; ${check.parallel.frames} frames, times within ${check.parallel.worstTimeMs} ms, sound ${check.parallel.audio} s; decoded around the joins ${check.atJoins.parallel.mean} dB (lowest ${check.atJoins.parallel.lowest}) against ${check.atJoins.single.mean} (${check.atJoins.single.lowest}); size ${check.parallel.size} against ${check.single.size} bytes`
        : "not run",
      pass: ready
        ? check.differentFrames === 0 &&
          check.parallel.frames === check.single.frames &&
          check.parallel.packets === check.parallel.frames &&
          check.parallel.worstTimeMs < 2
        : false,
    },
  ];
}

/** S4.7: a 10-minute talk captioned faster than real time; every run reported. */
function speechRows(speech) {
  const runs = speech?.runs ?? [];
  const talk = runs.find((x) => x.recording === "en-talk" && x.device === "webgpu" && !x.error);
  const describe = (x) =>
    x.error
      ? `${x.model} ${x.recording} ${x.device}: ${x.error}`
      : `${x.model} ${x.recording} ${x.device}: ${x.timesRealTime}× real time, WER ${x.wordErrorRate}%, cache ${x.cacheHitMs} ms`;
  return [
    {
      measure: "A 10-minute talk captioned with WebGPU (S4.7)",
      target: "faster than real time; a cache hit < 100 ms",
      value: speech?.error ?? (talk ? describe(talk) : "not run"),
      pass: talk ? talk.timesRealTime > 1 && talk.cacheHit && talk.cacheHitMs < 100 : false,
    },
    {
      measure: "Captions generated end to end in the editor, Whisper base (S4.7)",
      target: "faster than real time; again from the cache < 1 s with the same words",
      value: !speech?.captions
        ? "not run"
        : speech.captions.error
          ? speech.captions.error
          : `${speech.captions.recording} (${speech.captions.mediaSeconds} s): ${(speech.captions.ms / 1000).toFixed(1)} s, ${speech.captions.timesRealTime}× real time, ${speech.captions.words} words on ${speech.captions.pages} pages; from the cache ${speech.captions.cachedMs} ms${speech.captions.cachedEqual ? ", the same words" : ", DIFFERENT words"}`,
      pass: speech?.captions?.ms
        ? speech.captions.timesRealTime > 1 &&
          speech.captions.cachedMs < 1000 &&
          speech.captions.cachedEqual
        : false,
    },
    {
      measure: "Speech recognition per model, device and language (S4.7)",
      target: "reported",
      value: runs.map(describe).join("; ") || "not run",
      pass: null,
    },
  ];
}

async function main() {
  mkdirSync(dirname(out), { recursive: true });
  log("starting dev server");
  const server = await startServer();
  const browser = await chromium.launch({
    channel,
    headless: true,
    args: [
      "--ignore-gpu-blocklist",
      "--autoplay-policy=no-user-gesture-required",
      "--enable-unsafe-webgpu",
    ],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const probe = await openPage(context, PREVIEW).catch(() => null);
    const environment = probe
      ? await probe.evaluate(() => {
          const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
          const info = gl?.getExtension("WEBGL_debug_renderer_info");
          return {
            userAgent: navigator.userAgent,
            gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
            crossOriginIsolated,
          };
        })
      : null;
    await probe?.close();
    log("gpu:", environment?.gpu);
    if (environment?.gpu && /swiftshader|software/i.test(environment.gpu)) {
      throw new Error(
        `No hardware GPU in the browser (${environment.gpu}); results would be meaningless`,
      );
    }

    const results = {};
    for (const [name, scenario] of Object.entries(scenarios)) {
      if (onlyScenario && !name.includes(onlyScenario)) continue;
      log("running", name);
      const started = Date.now();
      try {
        results[name] = await scenario(context);
      } catch (error) {
        results[name] = { error: String(error) };
      }
      log(
        name,
        "done in",
        Math.round((Date.now() - started) / 1000),
        "s:",
        JSON.stringify(results[name]),
      );
    }

    let commit = null;
    try {
      commit = execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim();
    } catch {
      // not a git checkout
    }
    let targets = null;
    try {
      targets = compare(results);
    } catch (error) {
      targets = { error: `A scenario failed, so targets could not be compared: ${String(error)}` };
    }
    const report = {
      date: new Date().toISOString(),
      commit,
      browser: channel,
      quick,
      viaProject,
      ...(viaProject ? { projectChecks } : {}),
      environment,
      results,
      targets,
    };
    writeFileSync(out, JSON.stringify(report, null, 2));
    log("wrote", out);
    if (Array.isArray(targets)) {
      for (const t of targets)
        log(
          t.pass === null ? "  n/a " : t.pass ? "  PASS" : "  FAIL",
          t.measure,
          "—",
          t.value ?? t.note,
        );
    }
    if (viaProject) {
      const inexact = projectChecks.filter((check) => !check.exact);
      log(
        inexact.length === 0 ? "  PASS" : "  FAIL",
        `${projectChecks.length} edit lists built as projects lowered back exactly`,
        inexact.length ? `— ${inexact.map((c) => c.firstDifference).join("; ")}` : "",
      );
      if ((inexact.length > 0 || projectChecks.length === 0) && failOnMiss) process.exitCode = 1;
    }
    const missed = !Array.isArray(targets) || targets.some((t) => t.pass === false);
    if (failOnMiss && missed) process.exitCode = 1;
  } finally {
    await browser.close();
    await stop(server);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
