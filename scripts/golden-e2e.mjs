// Golden frames: each case in apps/spike/src/golden-page.ts is rendered by the compositor on this
// machine's GPU (software rendering on CI) and compared with the CPU reference. A case passes
// when no more than OUTLIER_SHARE of its pixels differ by more than TOLERANCE 8-bit steps in any
// channel. On failure the GPU picture, the reference and a difference map are written to
// test-results/golden/.
//
//   pnpm test:golden                    installed Edge
//   pnpm test:golden --browser chrome   installed Chrome (CI)
//   pnpm test:golden --only camera      the cases whose name contains the text, nothing else

import { execSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
// --software: render with SwiftShader, the software GPU CI has, instead of this machine's GPU.
const software = process.argv.includes("--software");
const root = join(import.meta.dirname, "..");
const PORT = Number(process.env.PORT ?? 5184);
const BASE = `http://localhost:${PORT}`;
/** Allowed difference per channel, in 8-bit steps (half-float storage and GPU rounding). */
const TOLERANCE = 3;
/** Pixels allowed past it: those whose sample lands exactly on a layer's edge can go either way. */
const OUTLIER_SHARE = 0.002;

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function startServer() {
  // A server left on the port from an earlier, interrupted run would answer instead of ours (and
  // ours would fail to start without a word): refuse rather than test the wrong server.
  const busy = async () =>
    fetch(`${BASE}/`).then(
      () => true,
      () => false,
    );
  for (let i = 0; i < 25 && (await busy()); i++) await new Promise((r) => setTimeout(r, 200));
  if (await busy())
    throw new Error(
      `Port ${PORT} is already in use, probably by a dev server from an earlier run. Stop it and try again.`,
    );
  const server = spawn(`pnpm --filter @renderly/spike exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  // Stop the server if this run is interrupted (Ctrl+C or a kill), so it does not outlive us.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => void stop(server).then(() => process.exit(130)));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await busy()) return server;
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

const saveImage = (path, dataUrl) =>
  writeFileSync(path, Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));

/** The cut-out and the mask effects read (S11.1, S11.2), against a drawn person (decision 0059). */
async function checkPerson(page) {
  const r = await page.evaluate(() => window.golden.person());
  const checks = {
    "the matte follows the edge better than the mask": r.matteError < r.maskError / 2,
    "whole person and no background away from the edge": r.flatError <= 8,
    "the person is the clip's own picture": Object.values(r.keeps).every((d) => d <= 2),
    "the colour fills the background": r.colorError <= 2,
    "the blurred background has less detail": r.detail.blurred < r.detail.sharp / 4,
    "the outline is there": r.outline > 0.9,
    "the edge moves both ways": r.grown > 0.02 && r.shrunk > 0.02,
    "an effect's mask sits where the clip does": r.effectError < 3 && r.effectOutside <= 1,
    "without a mask nothing changes": r.unchanged,
    "cold equals played": r.deterministic,
  };
  const wrong = Object.keys(checks).filter((name) => !checks[name]);
  log(
    `${wrong.length ? `FAIL person: not ${wrong.join("; not ")}` : "PASS person"} — ${JSON.stringify(r)}`,
  );
  return wrong.length === 0;
}

async function main() {
  log(`starting dev server; browser: ${channel}${software ? " (software GPU)" : ""}`);
  const server = await startServer();
  const browser = await chromium.launch({
    channel,
    headless: true,
    ...(software ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } : {}),
  });
  let failed = 0;
  try {
    const pageErrors = [];
    // Effects the pages reported they cannot run, from every page.
    const errors = {};
    // The work is spread over fresh pages: one page grows with every case, and a 32-bit browser's
    // page ran out of memory ("Array buffer allocation failed", then a crash) after about 300.
    const openPage = async () => {
      // A context of its own, so a renderer process of its own (pages of one context may share).
      const opened = await (await browser.newContext()).newPage();
      opened.on("pageerror", (error) => pageErrors.push(error.message));
      await opened.goto(`${BASE}/golden.html`);
      await opened.waitForFunction(() => window.pageReadyAt !== undefined, null, {
        timeout: 60_000,
      });
      const loadError = await opened.evaluate(() => window.goldenError);
      if (loadError) throw new Error(`the golden page did not load: ${loadError}`);
      return opened;
    };
    const closePage = async (done) => {
      Object.assign(errors, await done.evaluate(() => window.golden.effectErrors()));
      await done.context().close();
    };
    let page = await openPage();
    log(
      "gpu:",
      await page.evaluate(() => {
        const gl = document.createElement("canvas").getContext("webgl2");
        const info = gl?.getExtension("WEBGL_debug_renderer_info");
        return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown";
      }),
    );
    if (arg("only") === "person") {
      process.exitCode = (await checkPerson(page)) ? 0 : 1;
      failed = process.exitCode;
      return;
    }
    // --only <text>: just the cases whose name contains it, without the other checks; --only
    // determinism: just the determinism checks.
    const only = arg("only");
    const cases = (await page.evaluate(() => window.golden.cases())).filter(
      (name) => !only || name.includes(only),
    );
    for (const [index, name] of cases.entries()) {
      if (index > 0 && index % 100 === 0) {
        await closePage(page);
        page = await openPage();
      }
      const result = await page.evaluate(([n, t]) => window.golden.run(n, t), [name, TOLERANCE]);
      const pass = result.outliers <= OUTLIER_SHARE;
      const detail = `max ${result.max}, mean ${result.mean.toFixed(2)}, outliers ${(result.outliers * 100).toFixed(3)}%`;
      log(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
      // --save <text>: also write the pictures of passing cases whose name contains it.
      if (!pass || (arg("save") && name.includes(arg("save")))) {
        if (!pass) failed++;
        const images = await page.evaluate(
          ([n, t]) => window.golden.run(n, t, true),
          [name, TOLERANCE],
        );
        const dir = join(root, "test-results", "golden");
        mkdirSync(dir, { recursive: true });
        const file = name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
        for (const kind of ["gpu", "reference", "difference"])
          saveImage(join(dir, `${file}.${kind}.png`), images[kind]);
        log(`  wrote the pictures to test-results/golden/${file}.*.png`);
      }
    }
    if (only && only !== "determinism") {
      log(failed === 0 ? `${cases.length} matching cases pass` : `${failed} case(s) failed`);
      process.exitCode = failed === 0 && cases.length > 0 ? 0 : 1;
      return;
    }
    // The pack runtime (S3.2): determinism of every built-in item and both test packs, and a
    // shader that does not compile reported once against the author's file and line.
    await closePage(page);
    page = await openPage();
    for (const result of await page.evaluate(() => window.golden.determinism())) {
      // A text animation must also animate (an item the renderer was not given draws still).
      const pass =
        result.identical &&
        result.changesPicture &&
        (result.animates || !result.name.startsWith("builtin.text"));
      log(
        `${pass ? "PASS" : "FAIL"} determinism: ${result.name} — frame 12 cold ${result.identical ? "equals" : "differs from"} frame 12 after 0-11; ${result.animates ? "animates" : "still"}; ${result.changesPicture ? "changes the picture" : "changes nothing"}${result.worst && !result.identical ? ` (largest difference ${result.worst.max} on ${result.worst.count} bytes)` : ""}`,
      );
      if (!pass) failed++;
    }
    if (only) {
      log(failed === 0 ? "determinism checks pass" : `${failed} check(s) failed`);
      process.exitCode = failed === 0 ? 0 : 1;
      return;
    }
    // Transitions (S3.3): every built-in transition renders exactly the outgoing clip at progress
    // 0 and the incoming clip at 1 (within one step of the plain clips), something else at 0.5,
    // and frame N the same cold as after playing from 0.
    // Each transition builds about 30 renderers; a 32-bit page holds only a few transitions' worth.
    const transitionResults = [];
    const transitionCount = await page.evaluate(() => window.golden.transitionCount());
    for (let from = 0; from < transitionCount; from += 4) {
      await closePage(page);
      page = await openPage();
      transitionResults.push(
        ...(await page.evaluate(([f, t]) => window.golden.transitions(f, t), [from, from + 4])),
      );
    }
    for (const result of transitionResults) {
      const pass = result.start <= 1 && result.end <= 1 && result.middleDiffers && result.identical;
      log(
        `${pass ? "PASS" : "FAIL"} transition: ${result.name} — progress 0 within ${result.start} of the outgoing clip, 1 within ${result.end} of the incoming; 0.5 ${result.middleDiffers ? "differs from both" : "equals an end"}; frame 13 cold ${result.identical ? "equals" : "differs from"} frame 13 after 0-12; ${result.animates ? "animates" : "still"}`,
      );
      if (!pass) failed++;
    }
    // Scopes (S6.4): the GPU's counts of known pictures equal the CPU reference's. A sample may
    // land in the next bin when its value sits on a bin edge (GPU and CPU round 32-bit floats a
    // little differently); at most 0.1% of samples may move. The pictures sent to the panel must
    // match the same pictures worked out on the CPU from the GPU's counts within one step.
    await closePage(page);
    page = await openPage();
    for (const result of await page.evaluate(() => window.golden.scopes())) {
      const worst = Math.max(
        result.moved.histogram / 4,
        result.moved.waveform / 4,
        result.moved.vectorscope,
      );
      const pass =
        result.totals &&
        result.pictures &&
        result.pictureError <= 1 &&
        worst <= result.samples * 0.001 &&
        result.exact;
      log(
        `${pass ? "PASS" : "FAIL"} scopes: ${result.name} — ${result.samples} samples; moved: histogram ${result.moved.histogram}, waveform ${result.moved.waveform}, vectorscope ${result.moved.vectorscope}; totals ${result.totals ? "equal" : "differ"}; ${result.exact ? "exact counts" : "no 32-bit float blending"}; pictures ${result.pictures ? "read back" : "missing"}, off by ${result.pictureError} at most`,
      );
      if (!pass) failed++;
    }
    // Retiming (S9.5): the frames made halfway between two frames of scenes whose movement is
    // known, against the scene drawn at that time, and the footage blur against the scene
    // averaged over the open shutter. `least` is the lowest PSNR in dB flow may reach.
    await closePage(page);
    page = await openPage();
    const least = { pan: 50, crossing: 34, turn: 45, zoom: 45, fast: 45, still: 60 };
    for (const r of await page.evaluate(() => window.golden.retime())) {
      // Across a cut nothing is made up: every way gives the frame before the cut.
      const made =
        r.scene === "cut"
          ? r.flow.every((db, i) => db === r.nearest[i])
          : r.flow.every((db) => db >= least[r.scene]) &&
            (r.scene === "still" || r.flow.every((db, i) => db > r.blend[i] + 3));
      const blended = r.scene === "cut" || r.blendError <= 1;
      const smeared =
        r.scene === "cut" || r.scene === "still" ? r.blurred >= r.sharp - 0.1 : r.blurred > r.sharp;
      const pass = made && blended && smeared;
      log(
        `${pass ? "PASS" : "FAIL"} retime: ${r.scene} — dB at 1/4, 1/2, 3/4: nearest ${r.nearest}, blend ${r.blend} (within ${r.blendError.toFixed(2)} steps of the mix), flow ${r.flow}; blur at 180° ${r.blurred} dB (sharp ${r.sharp})`,
      );
      if (!pass) failed++;
    }
    if (!(await checkPerson(page))) failed++;
    // Compounds' intermediates (S7.2): reserved while drawn, released after, refused past the
    // ceiling with the layers still drawn.
    const budget = await page.evaluate(() => window.golden.compoundBudget());
    const budgetPass =
      budget.reserved >= budget.target && budget.released && budget.refused === 1 && budget.lit > 0;
    log(
      `${budgetPass ? "PASS" : "FAIL"} compound: intermediate reserved (${budget.reserved} bytes, one target is ${budget.target}), ${budget.released ? "released" : "kept"} after, past the ceiling ${budget.refused} refused and drawn inlined (${budget.lit} lit pixels)`,
    );
    if (!budgetPass) failed++;
    const { broken } = await page.evaluate(() => window.golden.keys());
    const message = errors[broken] ?? "";
    const reported =
      /effects\/broken\/broken\.frag line 3: .*notDeclaredAnywhere/.test(message) &&
      Object.keys(errors).length === 1;
    const others = Object.entries(errors).filter(([key]) => key !== broken);
    log(
      `${reported ? "PASS" : "FAIL"} a pack shader error is reported against its file and line — ${message || "no message"}${others.length ? `; other items cannot run: ${others.map(([k, m]) => `${k}: ${m}`).join("; ")}` : ""}`,
    );
    if (!reported) failed++;
    await page.context().close();
    if (pageErrors.length) {
      failed++;
      log(`FAIL uncaught page errors: ${pageErrors.join("; ")}`);
    }
  } finally {
    await browser.close();
    await stop(server);
  }
  log(failed === 0 ? "all golden frames match" : `${failed} golden frame check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
