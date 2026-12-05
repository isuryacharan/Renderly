// The text engine prototype (S4.1), in a real browser (apps/spike/text.html):
// - reference strings in Latin, Arabic, Hebrew, Devanagari, Tamil, Thai, CJK, emoji and mixed
//   directions, drawn by @renderly/text's GPU glyph renderer, against the browser's canvas text
//   with the same font files (advance width and a pixel comparison);
// - negative controls the comparison must reject: right-to-left glyphs in logical order, text
//   drawn without shaping, one glyph moved by 2 px;
// - atlas quality (bitmap and distance field) at 12, 48 and 400 px against exact coverage;
// - atlas eviction on the GPU;
// - layout time for 2,000 glyphs, and frame times while every glyph animates.
//
//   PORT=5400 pnpm test:text                  installed Edge on this machine's GPU
//   PORT=5400 pnpm test:text --browser chrome
//   PORT=5400 pnpm test:text --software       SwiftShader instead of the GPU (speed not gated)
//
// The Noto fonts are fetched first into .cache/fonts (scripts/fetch-fonts.mjs, pinned hashes).

import { execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { fetchFonts } from "./fetch-fonts.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const software = process.argv.includes("--software");
const root = join(import.meta.dirname, "..");
const PORT = Number(process.env.PORT ?? 5400);
const BASE = `http://localhost:${PORT}`;

/** Tolerances (see docs/decisions/0012-text-engine.md for how they were chosen). */
const TOLERANCE = {
  /** Our line advance against the browser's measureText, pixels at 48 px. */
  width: 0.5,
  /** Ink boxes' edges, pixels. */
  box: 1,
  /** Share of inked pixels whose blurred pictures differ by more than 32 of 255. */
  outliers: 0.02,
  /** Mean absolute difference over inked pixels, 0-255. */
  mean: 24,
};
const passes = (r) =>
  Math.abs(r.width - r.browserWidth) <= TOLERANCE.width &&
  r.boxDelta <= TOLERANCE.box &&
  r.outliers <= TOLERANCE.outliers &&
  r.mean <= TOLERANCE.mean &&
  r.missing === 0 &&
  r.dropped === 0;

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function startServer() {
  const busy = async () =>
    fetch(`${BASE}/`).then(
      () => true,
      () => false,
    );
  if (await busy())
    throw new Error(
      `Port ${PORT} is already in use, probably by a dev server from an earlier run.`,
    );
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
    if (await busy()) return server;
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

const f = (v, d = 2) => (typeof v === "number" ? v.toFixed(d) : String(v));

/**
 * The browser's environment. On Linux, Chrome rasterises canvas text through FreeType with the
 * hinting fontconfig asks for (Ubuntu's default is slight hinting, which snaps baselines and
 * horizontal stems to whole pixels); our glyphs, like Chrome's on Windows, are not hinted, so the
 * reference differed by edges everywhere (mean ~22, 2-13% outliers, about what one glyph moved
 * 2 px gives) while widths and ink boxes agreed. A fontconfig file that turns hinting off (and
 * keeps greyscale antialiasing) makes the reference comparable again: every case then passes
 * with the same tolerances, and every planted error is still caught. Other systems: unchanged.
 */
function browserEnv() {
  if (process.platform !== "linux") return process.env;
  const dir = mkdtempSync(join(tmpdir(), "renderly-fontconfig-"));
  const file = join(dir, "fonts.conf");
  writeFileSync(
    file,
    `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <match target="font">
    <edit name="hinting" mode="assign"><bool>false</bool></edit>
    <edit name="hintstyle" mode="assign"><const>hintnone</const></edit>
    <edit name="antialias" mode="assign"><bool>true</bool></edit>
    <edit name="rgba" mode="assign"><const>none</const></edit>
  </match>
</fontconfig>
`,
  );
  return { ...process.env, FONTCONFIG_FILE: file };
}

async function main() {
  await fetchFonts({ quiet: true });
  log(`starting dev server; browser: ${channel}${software ? " (software GPU)" : ""}`);
  const server = await startServer();
  const browser = await chromium.launch({
    channel,
    headless: true,
    env: browserEnv(),
    ...(software ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } : {}),
  });
  let failed = 0;
  const check = (pass, text) => {
    log(`${pass ? "PASS" : "FAIL"} ${text}`);
    if (!pass) failed++;
  };
  // Speed is measured but not gated on the software GPU: SwiftShader draws a 1080p frame in
  // ~20 ms on its own, and the runners it stands in for (CI) are slower than this machine.
  const timed = (pass, text) =>
    software ? log(`INFO ${text} (software GPU: not gated)`) : check(pass, text);
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
      if (m.type() === "warning") log(`page: ${m.text()}`);
    });
    page.setDefaultTimeout(300_000);
    await page.goto(`${BASE}/text.html`);
    await page
      .waitForFunction(() => window.textReady === true || !!window.textError, null, {
        timeout: 120_000,
      })
      .catch((e) => {
        throw new Error(`the page did not load: ${errors.join("; ") || e}`);
      });
    const loadError = await page.evaluate(() => window.textError);
    if (loadError) throw new Error(loadError);
    log("gpu:", await page.evaluate(() => window.textLab.gpu()));

    // 1. Reference strings against the browser.
    const ids = await page.evaluate(() => window.textLab.cases());
    for (const mode of ["bitmap", "sdf"])
      for (const id of ids) {
        const r = await page.evaluate(([i, m]) => window.textLab.compare(i, m), [id, mode]);
        check(
          passes(r),
          `${mode} ${id} (${r.about}): width ${f(r.width)} vs browser ${f(r.browserWidth)}; ink box within ${r.boxDelta} px; mean ${f(r.mean)}; ${f(r.outliers * 100, 3)}% of ${r.inked} inked pixels off by > 32 after blur (max ${f(r.maxBlurred, 0)}); ${r.glyphs} glyphs in ${r.runs} runs from ${[...new Set(r.fonts)].join(", ")}${r.missing ? `; ${r.missing} MISSING` : ""}${r.dropped ? `; ${r.dropped} DROPPED` : ""}`,
        );
      }

    // 2. Negative controls: the comparison must reject each.
    for (const [id, control] of [
      ["arabic", "reversed"],
      ["hebrew", "reversed"],
      ["bidi", "reversed"],
      ["arabic", "unshaped"],
      ["devanagari", "unshaped"],
      ["tamil", "unshaped"],
      ["thai", "unshaped"],
      ["latin", "moved"],
      ["devanagari", "moved"],
    ]) {
      const r = await page.evaluate(
        ([i, c]) => window.textLab.compare(i, "bitmap", c),
        [id, control],
      );
      check(
        !passes(r),
        `control ${control} ${id} is rejected: width ${f(r.width)} vs ${f(r.browserWidth)}; box ${r.boxDelta} px; mean ${f(r.mean)}; ${f(r.outliers * 100, 3)}% off (max ${f(r.maxBlurred, 0)})`,
      );
    }

    // 3. Atlas quality and memory.
    for (const size of [12, 48, 400]) {
      const rows = await page.evaluate((s) => window.textLab.atlasQuality(s), size);
      for (const r of rows)
        log(
          `INFO atlas ${r.mode} at ${size} px ("${r.text}"): against the same outlines rasterised exactly at the atlas's own positions mean ${f(r.fidelity)}, max ${r.fidelityMax}; against exact coverage at exact positions mean ${f(r.mean)}, max ${r.max}, ${f(r.over16 * 100, 2)}% of inked pixels > 16 steps; ${r.glyphs} glyphs, ${r.bytesPerGlyph} texels per glyph, page bytes ${r.atlasBytes}; rasterising ${f(r.rasterMs)} ms, first draw ${f(r.firstDrawMs)} ms`,
        );
      const bitmap = rows.find((r) => r.mode === "bitmap");
      check(
        bitmap.fidelity <= 1 && bitmap.fidelityMax <= 8,
        `bitmap atlas at ${size} px draws its glyphs as rasterised (mean ${f(bitmap.fidelity)}, max ${bitmap.fidelityMax})`,
      );
    }

    // 4. Eviction.
    {
      const r = await page.evaluate(() => window.textLab.eviction());
      check(
        r.evictions > 0 &&
          r.mismatched === 0 &&
          r.dropped === 0 &&
          r.accounted <= r.ceiling &&
          r.releasedAfterDispose === 0,
        `eviction: a 256² atlas held to 3 pages evicted ${r.evictions} pages and was reset ${r.resets} times over 24 layouts and drew the same pixels as a large atlas (${r.mismatched} differed, worst ${r.worst}; ${r.dropped} glyphs dropped); accounted ${r.peak} bytes at peak against a ${r.ceiling}-byte ceiling, ${r.releasedAfterDispose} after dispose`,
      );
    }

    // 5. Layout speed.
    for (const r of await page.evaluate(() => window.textLab.benchLayout()))
      timed(
        r.cold.median < 2 && r.warm.median < 2,
        `layout of ${r.glyphs} glyphs (${r.name}, ${r.lines} lines): cold median ${f(r.cold.median, 3)} ms (p95 ${f(r.cold.p95, 3)}), warm median ${f(r.warm.median, 3)} ms (p95 ${f(r.warm.p95, 3)})`,
      );

    // 6. Every glyph animating.
    for (const mode of ["bitmap", "sdf"]) {
      const r = await page.evaluate(([m]) => window.textLab.benchAnimate(600, m), [mode]);
      timed(
        r.fps >= 58 && r.animateP95 + r.drawP95 < 8 && (!r.timerQuery || r.gpuP95 < 8),
        `animation (${mode}): ${r.glyphs} glyphs, ${r.frames} frames at ${f(r.fps, 1)} fps (interval median ${f(r.intervalMedian)} ms, p99 ${f(r.intervalP99)} ms, ${r.over20ms} over 20 ms); CPU per frame: animate median ${f(r.animateMedian, 3)} / p95 ${f(r.animateP95, 3)} ms, draw median ${f(r.drawMedian, 3)} / p95 ${f(r.drawP95, 3)} ms; GPU ${r.timerQuery ? `median ${f(r.gpuMedian, 3)} / p95 ${f(r.gpuP95, 3)} ms (${r.gpuSamples} samples)` : "timer query unavailable"}`,
      );
    }

    check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join("; ")}` : ""}`);
    if (failed) {
      mkdirSync(join(root, "test-results"), { recursive: true });
      const file = join(root, "test-results", `text-${channel}${software ? "-software" : ""}.png`);
      await page.screenshot({ path: file, fullPage: true });
      log(`page saved to ${file}`);
    }
  } finally {
    await browser.close();
    await stop(server);
  }
  log(failed ? `${failed} check(s) failed` : "all checks passed");
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
