// The scripted-pack sandbox prototypes (S3.9), in a real browser on this machine's GPU
// (apps/spike/scripted.html):
// - each port in packs/scripted against the proof of concept's own code at the same frames;
// - determinism (frame N cold equals frame N after 0..N, and after seeking back), in both sandboxes;
// - preview (render worker) equals export (export worker) on decoded video, byte for byte;
// - items over their budgets, or broken, suspended once and drawn as a cut;
// - every hostile sample pack in both sandboxes, with no request reaching the server and nothing
//   written to storage;
// - with --bench, frame cost at 1920 × 1080 in both sandboxes, against the declarative crossfade.
//
//   PORT=5431 pnpm test:scripted                 installed Edge
//   PORT=5431 pnpm test:scripted --bench         and frame costs
//   PORT=5431 pnpm test:scripted --software      SwiftShader instead of the GPU

import { execSync, spawn } from "node:child_process";
import { join } from "node:path";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const software = process.argv.includes("--software");
const benchmark = process.argv.includes("--bench");
const root = join(import.meta.dirname, "..");
const PORT = Number(process.env.PORT ?? 5189);
const BASE = `http://localhost:${PORT}`;
/** A port matches the proof of concept when no more than this share of pixels is > 3 steps off. */
const MATCH_OUTLIERS = 0.002;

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

async function openPage(browser) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const console = [];
  page.on("console", (m) => m.type() === "error" && console.push(m.text()));
  await page.goto(`${BASE}/scripted.html`);
  await page
    .waitForFunction(() => window.scriptedReady === true, null, { timeout: 60_000 })
    .catch((error) => {
      throw new Error(`the page did not load: ${[...errors, ...console].join("; ") || error}`);
    });
  return { page, errors };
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
  const check = (pass, text) => {
    log(`${pass ? "PASS" : "FAIL"} ${text}`);
    if (!pass) failed++;
  };
  try {
    const { page, errors } = await openPage(browser);
    page.setDefaultTimeout(300_000);
    log("gpu:", await page.evaluate(() => window.scripted.gpu()));
    const ids = await page.evaluate(() => window.scripted.items());

    // 1. The ports against the proof of concept.
    for (const id of ids) {
      const rows = await page.evaluate(
        ([i]) => window.scripted.match(i, 960, 540, [4, 9, 14, 20, 27, 34, 40]),
        [id],
      );
      // Pixel sort is not the POC pixel for pixel by design: it sorts a picture half as wide in
      // half-float targets, so pixels of nearly equal brightness can land in other order (and the
      // POC's compare copies one of two tied pixels over the other). Its POC distance is reported;
      // determinism, the ends and a real change below are what it must pass.
      const informational = id === "pixel-sort";
      for (const r of rows)
        check(
          (informational || r.outliers <= MATCH_OUTLIERS) && r.fromA > 0 && r.errors.length === 0,
          `match${informational ? " (reported only)" : ""}: ${id} at progress ${r.progress.toFixed(3)} — against the POC max ${r.max}, mean ${r.mean.toFixed(3)}, ${(r.outliers * 100).toFixed(3)}% of pixels > 3 steps; ${r.fromA.toFixed(1)} from the outgoing clip${r.errors.length ? `; errors: ${r.errors.join("; ")}` : ""}`,
        );
    }

    // 2. Determinism, both sandboxes.
    for (const backend of ["quickjs", "worker"])
      for (const id of ids) {
        const r = await page.evaluate(([i, b]) => window.scripted.determinism(i, b), [id, backend]);
        check(
          r.coldEqualsPlayed &&
            r.seekBackEqualsCold &&
            r.start === 0 &&
            r.end === 0 &&
            r.middleDiffers &&
            r.errors.length === 0,
          `determinism (${backend}): ${id} — frame 25 cold ${r.coldEqualsPlayed ? "equals" : "DIFFERS from"} frame 25 after 0-24; after 0-40 and back ${r.seekBackEqualsCold ? "equals" : "DIFFERS"}; progress 0 within ${r.start} of the outgoing clip, 1 within ${r.end} of the incoming; ${r.framesThatChanged} of 40 frames moved${r.errors.length ? `; errors: ${r.errors.join("; ")}` : ""}`,
        );
      }

    // 3. Preview equals export on decoded video.
    for (const r of await page.evaluate(() => window.scripted.parity()))
      check(
        r.frames.every((f) => f.max === 0) && r.differsFromCut,
        `preview equals export: ${r.id} — ${r.frames.map((f) => `frame ${f.frame} max ${f.max}`).join(", ")}; ${r.differsFromCut ? "differs from a plain cut" : "SAME as a plain cut"}`,
      );

    // 3b. The API beyond the ports: instancing, an index, an orthographic camera.
    for (const backend of ["quickjs", "worker"]) {
      const r = await page.evaluate((b) => window.scripted.api(b), backend);
      const want = [
        [255, 0, 0, 255],
        [0, 255, 0, 255],
        [0, 0, 255, 255],
        [0, 0, 0, 255],
      ];
      const ok =
        r.errors.length === 0 &&
        r.squares.every((p, i) => p.every((v, c) => Math.abs(v - want[i][c]) <= 1)) &&
        r.between.slice(0, 3).every((v) => v === 0);
      check(
        ok,
        `render-graph API (${backend}): three of four instanced squares drawn — ${JSON.stringify(r.squares)}, between ${JSON.stringify(r.between)}${r.errors.length ? `; errors: ${r.errors.join("; ")}` : ""}`,
      );
    }

    // 4. Suspension.
    for (const backend of ["quickjs", "worker"]) {
      const r = await page.evaluate((b) => window.scripted.suspension(b), backend);
      for (const c of r.cases)
        check(
          c.reports === 1 && /suspended/.test(c.message) && c.drawnAsCut && c.secondMs < 100,
          `suspension (${backend}): ${c.id} — "${c.message}"; drawn as a cut: ${c.drawnAsCut}; first frame ${c.firstMs} ms, next ${c.secondMs} ms`,
        );
      check(r.othersStillDraw, `suspension (${backend}): the other items still draw`);
    }

    // 5. Hostile packs.
    for (const backend of ["quickjs", "worker"]) {
      const r = await page.evaluate((b) => window.scripted.hostile(b), backend);
      for (const h of r.results)
        check(
          h.outcome === h.expected && h.strays === 0 && h.left === "",
          `hostile (${backend}): ${h.name} — ${h.outcome}${h.detail ? ` (${h.detail})` : ""} in ${h.ms} ms${h.strays ? `; ${h.strays} stray messages` : ""}${h.left ? `; globals left: ${h.left}` : ""}`,
        );
      check(
        r.requests.length === 0,
        `hostile (${backend}): no request reached the server${r.requests.length ? `: ${r.requests.join(", ")}` : ""}`,
      );
      check(
        r.storage.length === 0,
        `hostile (${backend}): nothing in storage${r.storage.length ? `: ${r.storage.join(", ")}` : ""}`,
      );
      check(
        r.broadcast.length === 0,
        `hostile (${backend}): no BroadcastChannel message${r.broadcast.length ? `: ${r.broadcast.join(", ")}` : ""}`,
      );
    }
    for (const kind of ["buffers", "heap"]) {
      const qjs = await page.evaluate((k) => window.scripted.memoryAtLoad("quickjs", k), kind);
      check(
        qjs.outcome === "refused",
        `memory blow-up at load, ${kind} (quickjs): ${qjs.outcome} ${qjs.reason ?? ""} in ${qjs.ms} ms`,
      );
    }

    if (errors.length) check(false, `uncaught page errors: ${errors.join("; ")}`);

    // The worker sandbox has no memory limit: a blow-up at load, each in a page of its own (a crash
    // there is a finding for the decision record, not a failure of this run).
    for (const kind of ["buffers", "heap"]) {
      const { page: other } = await openPage(browser);
      let crashed = false;
      other.on("crash", () => (crashed = true));
      const outcome = await other
        .evaluate((k) => window.scripted.memoryAtLoad("worker", k), kind)
        .catch((error) => ({ outcome: "page failed", reason: String(error).slice(0, 120) }));
      const alive = await other
        .evaluate(() => 1 + 1)
        .then(
          () => true,
          () => false,
        );
      log(
        `INFO memory blow-up at load, ${kind} (worker): ${outcome.outcome} ${outcome.reason ?? ""}${outcome.ms ? ` in ${outcome.ms} ms` : ""}; page ${crashed ? "CRASHED" : alive ? "alive" : "unresponsive"}`,
      );
      await other.close().catch(() => undefined);
    }

    if (benchmark) {
      // Once to wake the GPU up (an idle GPU runs its first frames slowly), then measured.
      await page.evaluate(() => window.scripted.bench("crossfade", "quickjs"));
      const base = await page.evaluate(() => window.scripted.bench("crossfade", "quickjs"));
      log(
        `BENCH crossfade (declarative, for comparison), 1920×1080: per frame mean ${base.wall.mean} ms, p95 ${base.wall.p95} ms`,
      );
      for (const backend of ["quickjs", "worker"])
        for (const id of ids) {
          const r = await page.evaluate(([i, b]) => window.scripted.bench(i, b), [id, backend]);
          log(
            `BENCH ${id} (${backend}), 1920×1080: first frame ${r.firstMs} ms; per frame mean ${r.wall.mean} p95 ${r.wall.p95} ms (composite and GPU), script ${r.script.mean} (p95 ${r.script.p95}) ms, runtime CPU ${r.cpu.mean} (p95 ${r.cpu.p95}) ms; seek back ${r.seekBackMs} ms; from start to the end ${r.seekFromStartMs} ms${r.errors.length ? `; errors: ${r.errors.join("; ")}` : ""}`,
          );
        }
    }
  } finally {
    await browser.close();
    await stop(server);
  }
  log(failed === 0 ? "all scripted-pack checks pass" : `${failed} scripted-pack check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
