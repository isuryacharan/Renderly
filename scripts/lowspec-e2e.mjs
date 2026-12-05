// Low-spec and recovery checks in a real browser (decision 0022, the owner's rule: the app never
// crashes, even on a low-spec computer; when the machine cannot do something it degrades and says
// so plainly).
//
// - low spec: the main flows on a constrained machine: the CPU throttled (CDP, 6× by default),
//   `navigator.deviceMemory` 1 GB and two cores reported, `--force-gpu-mem-available-mb` (256 by
//   default), optionally SwiftShader (--software) and the 32-bit Chrome (--browser chrome32).
//   Start, the device's budgets, a project with two clips dropped on the timeline, play (the
//   playhead moves; dropped frames are reported, not a stall), scrub, a text, a caption edited,
//   a short export decoded back (frames, size, length). No page crash, no page error, no reload,
//   no stray rejection.
// - worker kill: each worker ended mid-task the way a crash ends it (silently; the heartbeat,
//   shortened by `?heartbeat=`, finds it): the render worker, a decode worker and the audio
//   decoder while playing (the preview starts again from the project, plays, the project is
//   unchanged; the third failure in two minutes leaves the preview off with a button that starts
//   it again), the export worker mid-export (the job fails with the reason and Try again writes a
//   correct file), a probe worker mid-import (every file still imported), and a panel's render
//   failing (that panel only shows a message; "Show it again" brings it back).
//
//   pnpm test:lowspec                              installed Edge, 6× CPU, 1 GB, 2 cores
//   pnpm test:lowspec --software                   SwiftShader and no hardware video too
//   pnpm test:lowspec --browser chrome32           the 32-bit Chrome in Program Files (x86)
//   pnpm test:lowspec --cpu 4 --gpu-mem 512        other limits
//   pnpm test:lowspec --only "worker kill"         scenarios whose name contains the text
//   PORT=5620 pnpm test:lowspec                    on another port

/* global mediaLab -- the media lab page's test hooks, used inside page.evaluate() */

import { execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const browserName = arg("browser", "msedge");
const only = arg("only", null);
const CPU = Number(arg("cpu", 6));
const GPU_MEM = Number(arg("gpu-mem", 256));
const software = process.argv.includes("--software");
const PORT = Number(process.env.PORT ?? 5620);
const BASE = `http://localhost:${PORT}`;
const SECOND = 705_600_000;
const HEARTBEAT_MS = 3000;
const OUT = new URL("../test-results/lowspec-e2e/", import.meta.url);
const out = (name) => fileURLToPath(new URL(name, OUT));
const root = new URL("..", import.meta.url);
const CHROME32 = "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe";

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

/** What went wrong in a page: uncaught errors, crashes and reloads. */
const trouble = { errors: [], crashes: 0, reloads: 0 };
function watch(page) {
  page.on("pageerror", (error) => {
    log("page error:", error.message);
    trouble.errors.push(error.message);
  });
  page.on("crash", () => {
    log("page crashed");
    trouble.crashes++;
  });
  let navigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    navigations++;
    // Each goto navigates once (a hash change does not count); a second one is a reload.
    if (navigations > page.expectedNavigations) {
      log("page reloaded:", frame.url());
      trouble.reloads++;
    }
  });
  page.expectedNavigations = 0;
  return page;
}

async function goto(page, url) {
  page.expectedNavigations++;
  await page.goto(url);
}

/** A page on the constrained machine: CPU throttled, cores reported low (memory: init script). */
async function constrainedPage(context, rate = CPU) {
  const page = watch(await context.newPage());
  const cdp = await context.newCDPSession(page);
  if (rate > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await cdp.send("Emulation.setHardwareConcurrencyOverride", { hardwareConcurrency: 2 });
  return page;
}

async function openLab(context, query = "") {
  const page = watch(await context.newPage());
  await goto(page, `${BASE}/media-lab.html${query}`);
  await until(page, () => window.labReadyAt !== undefined, null, { timeout: 60_000 });
  return page;
}

/** A project with the given test clips imported ([path, seconds, label, beeps]). */
async function projectWith(context, name, clips) {
  const lab = await openLab(context);
  const folder = await lab.evaluate(
    async ({ name, clips }) => {
      for (const [path, seconds, label, beeps] of clips)
        await mediaLab.makeClip(path, seconds, label, beeps);
      const folder = await mediaLab.createProject(name);
      await mediaLab.open(folder);
      await mediaLab.importOutside(clips.map(([path]) => path));
      await mediaLab.close();
      return folder;
    },
    { name, clips },
  );
  await lab.close();
  return folder;
}

async function openEditor(page, folder, query = "", timeout = 120_000) {
  await goto(page, `${BASE}/${query}#/project/browser/${folder}`);
  await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, { timeout });
  await until(page, () => !window.renderlyTimeline["options"].readOnly(), null, { timeout });
  await until(page, () => window.renderlyViewer !== undefined, null, { timeout });
  // The stores, kept for checks that run while the timeline panel is down.
  await page.evaluate(() => {
    window.testView = window.renderlyTimeline["options"].view;
    window.testStore = window.renderlyTimeline["options"].store;
  });
  return page;
}

/** Drops the project's media on the timeline: `a` at 0 on the main track, `b` after it. */
async function dropClips(page) {
  return page.evaluate(() => {
    const t = window.renderlyTimeline;
    const media = t["project"].media;
    const a = media.find((m) => m.name.startsWith("a"));
    const b = media.find((m) => m.name.startsWith("b"));
    t.addMedia(a, 0, null);
    const main = t.sequence.tracks[0].id;
    t.addMedia(b, a.duration, main);
    return t.sequence.tracks[0].clips.length;
  });
}

/** Plays from the start until the playhead reaches `seconds` (or `timeout` passes); pauses. */
async function playTo(page, seconds, timeout) {
  await page.evaluate(() => window.testView.set({ playhead: 0 }));
  await page.evaluate(() => window.renderlyActions.run("playback.play"));
  const started = Date.now();
  await until(page, (target) => window.testView.get().playhead >= target, seconds * SECOND, {
    timeout,
  });
  const wall = (Date.now() - started) / 1000;
  const stats = await page.evaluate(() => {
    const s = window.renderlyViewer.stats;
    return s && { fps: s.fps, dropped: s.dropped, late: s.late, tier: s.tier, memory: s.memory };
  });
  await page.evaluate(() => window.renderlyActions.run("playback.pause"));
  await until(page, () => !window.testView.get().playing);
  return { wall, stats };
}

/** Exports the sequence from the dialog at 640×360 into outside/<name>; returns the job. */
async function exportSmall(page, name, timeout) {
  await page.evaluate((name) => (window.saveAs = name), name);
  await page.evaluate(() => window.renderlyActions.run("export.open"));
  const dialog = page.getByRole("dialog", { name: "Export" });
  await dialog.waitFor({ timeout: 30_000 });
  await choose(page, dialog.getByLabel("Preset", { exact: true }), "Full HD 1080p (H.264)");
  await choose(page, dialog.getByLabel("Resolution", { exact: true }), "640 × 360");
  await until(
    page,
    () =>
      [...document.querySelectorAll("dialog[open] button")].find(
        (x) => x.textContent?.includes("Export…") && !x.disabled,
      ) !== undefined,
    null,
    { timeout: 30_000 },
  );
  const before = await page.evaluate(() => window.renderlyExports.jobs.list().length);
  await dialog.getByRole("button", { name: "Export…" }).click();
  await until(page, (n) => window.renderlyExports.jobs.list().length > n, before, { timeout });
  return page.evaluate(() => window.renderlyExports.jobs.list()[0].id);
}

async function choose(page, field, label) {
  await field.click();
  await page
    .locator(`[id="${await field.getAttribute("aria-controls")}"]`)
    .getByRole("option", { name: label, exact: true })
    .click();
}

const jobOf = (page, id) =>
  page.evaluate(
    (id) => JSON.parse(JSON.stringify(window.renderlyExports.jobs.list().find((j) => j.id === id))),
    id,
  );

async function waitJob(page, id, timeout) {
  await until(
    page,
    (id) =>
      ["done", "failed", "cancelled"].includes(
        window.renderlyExports.jobs.list().find((j) => j.id === id)?.state,
      ),
    id,
    { timeout },
  );
  return jobOf(page, id);
}

/** Decodes outside/<path> in a media lab page. */
async function inspect(context, path) {
  const lab = await openLab(context);
  try {
    return await lab.evaluate((path) => mediaLab.inspectExport(path), path);
  } finally {
    await lab.close();
  }
}

/** The project as saved bytes, to compare before and after a failure. */
const projectText = (page) =>
  page.evaluate(() => JSON.stringify(window.renderlyTimeline["options"].store.project));

/** Waits for the preview to have restarted `count` times in all, and to be up again. */
async function restarted(page, count, before) {
  await until(page, (n) => (window.renderlyViewerRestarts ?? 0) >= n, count, { timeout: 30_000 });
  await until(
    page,
    (old) => window.renderlyViewer !== undefined && window.renderlyViewer !== old,
    before,
    { timeout: 30_000 },
  );
  await until(page, () => (window.renderlyViewer?.stats ?? null) !== null, null, {
    timeout: 30_000,
  });
}

const scenarios = {
  async "low spec: start, budgets, timeline, play, scrub, text, captions, export"({ context }) {
    const folder = await projectWith(context, "Low spec", [
      ["a.webm", 3, "a", true],
      ["b.webm", 2, "b", false],
    ]);
    const page = await constrainedPage(context);
    const t0 = Date.now();
    await goto(page, `${BASE}/`);
    await until(page, () => window.appReadyAt !== undefined, null, { timeout: 120_000 });
    const startMs = Date.now() - t0;
    const profile = await page.evaluate(() => JSON.parse(JSON.stringify(window.renderlyDevice)));
    check(profile.budgets.tier === "low", `the device is ${profile.budgets.tier}, not low`);
    check(profile.budgets.decoderPool === 3, `decoders ${profile.budgets.decoderPool}`);

    await openEditor(page, folder);
    // The low-memory notice, once, in words.
    await until(
      page,
      () => document.body.textContent.includes("This computer is low on memory"),
      null,
      { timeout: 30_000 },
    );
    const clips = await dropClips(page);
    check(clips === 2, `${clips} clips on the main track`);
    await until(page, () => window.renderlyViewer.updates > 0, null, { timeout: 60_000 });
    await page.evaluate(() => window.renderlyViewer.settled());

    // Play: the playhead must move (dropped frames are reported, not a stall).
    const played = await playTo(page, 2, 120_000);
    check(played.stats !== null, "no stats from the engine while playing");
    check(played.stats.tier === "low", `the renderer used ${played.stats.tier} budgets`);
    check(
      played.stats.memory.ceilingMB <= 384,
      `the GPU ceiling is ${played.stats.memory.ceilingMB} MB`,
    );

    // Scrub: a drag across the clips, then rest.
    await page.evaluate(async (S) => {
      const view = window.renderlyTimeline["options"].view;
      view.set({ scrubbing: true });
      for (let i = 0; i <= 20; i++) {
        view.set({ playhead: Math.round((i / 20) * 4.5 * S) });
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      view.set({ scrubbing: false });
    }, SECOND);
    await page.evaluate(() => window.renderlyViewer.settled());

    // A text at the playhead, then a caption page edited.
    const texts = await page.evaluate(() => {
      window.renderlyTimeline["options"].view.set({ playhead: 0, selection: [] });
      window.renderlyActions.run("text.add");
      return window.renderlyTimeline.sequence.tracks
        .flatMap((t) => t.clips)
        .filter((c) => c.components.some((x) => x.type === "text")).length;
    });
    check(texts === 1, `${texts} text clips after adding one`);
    const caption = await page.evaluate((S) => {
      const t = window.renderlyTimeline;
      const store = t["options"].store;
      const ok = (r) => {
        if (!r.ok) throw new Error(JSON.stringify(r.error));
      };
      ok(
        store.dispatch({
          type: "captions.addTrack",
          payload: { sequence: t.sequence.id, id: "captrack00000000" },
        }),
      );
      const words = "a caption on a slow machine".split(" ");
      ok(
        store.dispatch({
          type: "captions.add",
          payload: {
            track: "captrack00000000",
            id: "capc1p0000000000",
            start: 0,
            duration: 3 * S,
            words: words.map((w, i) => ({ start: (i * S) / 2, end: ((i + 1) * S) / 2, text: w })),
            paginate: true,
          },
        }),
      );
      ok(
        store.dispatch({
          type: "captions.edit",
          payload: { clip: "capc1p0000000000", from: 0, to: 2, text: "an edited" },
        }),
      );
      const clip = t.sequence.tracks.find((x) => x.captions).clips[0];
      return clip.components
        .find((x) => x.type === "captions")
        .words.map((w) => w.text)
        .join(" ");
    }, SECOND);
    check(caption.startsWith("an edited"), `the caption reads "${caption}"`);
    await page.evaluate(() => window.renderlyViewer.settled());
    await page.screenshot({ path: out("lowspec-editor.png") });

    // A short export, decoded back.
    const seconds = await page.evaluate(
      (S) =>
        Math.max(
          ...window.renderlyTimeline.sequence.tracks.flatMap((t) =>
            t.clips.filter((c) => c.media).map((c) => c.start + c.duration),
          ),
        ) / S,
      SECOND,
    );
    const exportStarted = Date.now();
    const id = await exportSmall(page, "lowspec.mp4", 60_000);
    const job = await waitJob(page, id, 600_000);
    const exportMs = Date.now() - exportStarted;
    check(job.state === "done", `export ended ${job.state}: ${JSON.stringify(job.result)}`);
    const r = await inspect(context, "lowspec.mp4");
    const frames = Math.round(seconds * 30);
    check(r.video && r.audio, "the MP4 has video and sound");
    check(r.video.frames === frames, `${r.video.frames} frames decoded, want ${frames}`);
    check(Math.abs(r.video.duration - seconds) < 0.001, `video ${r.video.duration} s`);
    check(
      r.video.width === 640 && r.video.height === 360,
      `size ${r.video.width}×${r.video.height}`,
    );

    const stray = await page.evaluate(() => window.renderlyStrayErrors ?? []);
    check(stray.length === 0, `stray errors: ${JSON.stringify(stray)}`);
    const restarts = await page.evaluate(() => window.renderlyViewerRestarts ?? 0);
    check(restarts === 0, `the preview restarted ${restarts} times`);
    return [
      `start ${startMs} ms`,
      `budgets ${profile.budgets.tier} (${profile.budgets.reasons.join(", ")}): ${profile.budgets.decoderPool} decoders, ${profile.budgets.framesInFlight} frames each, GPU ${played.stats.memory.ceilingMB} MB`,
      `played 2 s in ${played.wall.toFixed(1)} s wall: ${played.stats.fps} fps, ${played.stats.dropped} dropped, ${played.stats.late} late`,
      `export ${r.video.frames} frames ${r.video.duration.toFixed(3)} s in ${(exportMs / 1000).toFixed(1)} s`,
    ].join("; ");
  },

  async "worker kill: render, decode and audio workers while playing; the third stops the preview"({
    context,
  }) {
    const folder = await projectWith(context, "Kill preview", [
      ["a.webm", 3, "a", true],
      ["b.webm", 2, "b", false],
    ]);
    const page = watch(await context.newPage());
    await openEditor(page, folder, `?heartbeat=${HEARTBEAT_MS}`);
    await dropClips(page);
    await until(page, () => window.renderlyViewer.updates > 0, null, { timeout: 30_000 });
    await page.evaluate(() => window.renderlyViewer.settled());
    const project = await projectText(page);
    const results = [];
    for (const [i, which] of ["render", "decode", "audio"].entries()) {
      await page.evaluate(() => window.renderlyTimeline["options"].view.set({ playhead: 0 }));
      await page.evaluate(() => window.renderlyActions.run("playback.play"));
      await until(
        page,
        () => window.renderlyTimeline["options"].view.get().playhead > 0.3 * 705_600_000,
        null,
        { timeout: 20_000 },
      );
      const old = await page.evaluateHandle(() => window.renderlyViewer);
      const killedAt = Date.now();
      await page.evaluate((which) => window.renderlyViewer.preview.testKill(which), which);
      if (i < 2) {
        await restarted(page, i + 1, old);
        const ms = Date.now() - killedAt;
        const count = await page.evaluate(() => window.renderlyViewerRestarts);
        check(count === i + 1, `the preview restarted ${count} times after ${i + 1} failures`);
        check(
          await page.evaluate(() => document.body.textContent.includes("The preview stopped")),
          "no message said the preview stopped",
        );
        // It plays again.
        const again = await playTo(page, 1, 30_000);
        results.push(`${which}: back in ${ms} ms, plays again (${again.stats?.fps ?? "?"} fps)`);
      } else {
        // The third failure within two minutes leaves the preview off, with a way to start it.
        const button = page.getByRole("button", { name: "Start the preview again" });
        await button.waitFor({ timeout: 30_000 });
        const ms = Date.now() - killedAt;
        await page.screenshot({ path: out("worker-kill-stopped.png") });
        await button.click();
        await until(page, (old) => window.renderlyViewer !== old, old, { timeout: 30_000 });
        await until(page, () => (window.renderlyViewer?.stats ?? null) !== null, null, {
          timeout: 30_000,
        });
        const again = await playTo(page, 1, 30_000);
        results.push(
          `${which}: stopped after the third failure in ${ms} ms, started again by its button and plays (${again.stats?.fps ?? "?"} fps)`,
        );
      }
      await old.dispose();
    }
    check((await projectText(page)) === project, "the project changed across the failures");
    const errors = await page.evaluate(() => window.renderlyViewer.errors);
    return `${results.join("; ")}; project unchanged; engine errors since: ${errors.length}`;
  },

  async "worker kill: export worker mid-export, then Try again"({ context }) {
    const folder = await projectWith(context, "Kill export", [
      ["a.webm", 3, "a", true],
      ["b.webm", 2, "b", false],
    ]);
    const page = watch(await context.newPage());
    await openEditor(page, folder, `?heartbeat=${HEARTBEAT_MS}`);
    await dropClips(page);
    await until(page, () => window.renderlyViewer.updates > 0, null, { timeout: 30_000 });
    await page.evaluate(() => window.renderlyViewer.settled());
    // A fast GPU writes the 150 frames in about a third of a second, with progress after the
    // first frame and then every 500 ms, and a worker that busy may not see a pause message
    // before it is done. So the worker is ended from the page at the first progress report:
    // terminating a worker takes effect at once, whatever its loop is doing.
    await page.evaluate(() => {
      const exports = window.renderlyExports;
      const off = exports.jobs.subscribe(() => {
        const job = exports.jobs.list()[0];
        if (job?.state === "running" && (job.progress?.done ?? 0) >= 1) {
          off();
          window.killedAt = job.progress.done;
          window.killed = exports.testKill(job.id);
        }
      });
    });
    const id = await exportSmall(page, "killed.mp4", 30_000);
    await until(page, () => window.killed !== undefined, null, { timeout: 60_000 }).catch(
      async (e) => {
        throw new Error(`${e.message} (the job: ${JSON.stringify(await jobOf(page, id))})`);
      },
    );
    const atKill = await page.evaluate(() => window.killedAt);
    const killed = await page.evaluate(() => window.killed);
    check(killed, "no exporter was running for the job");
    const failed = await waitJob(page, id, 60_000);
    check(failed.state === "failed", `the killed export ended ${failed.state}`);
    check(
      /export stopped/.test(failed.result.message),
      `the reason does not say the export stopped: ${failed.result.message}`,
    );
    // Try again, from the jobs list's action.
    await page.evaluate((id) => window.renderlyActions.run("jobs.retry", { job: id }), id);
    await until(page, (id) => window.renderlyExports.jobs.list()[0].id !== id, id);
    const second = await page.evaluate(() => window.renderlyExports.jobs.list()[0].id);
    const done = await waitJob(page, second, 120_000);
    check(
      done.state === "done",
      `the second try ended ${done.state}: ${JSON.stringify(done.result)}`,
    );
    const r = await inspect(context, "killed.mp4");
    check(r.video.frames === 150, `${r.video.frames} frames after the retry, want 150`);
    return `killed after ${atKill} of 150 frames: "${failed.result.message}"; the retry wrote ${r.video.frames} frames`;
  },

  async "worker kill: a probe worker mid-import"({ context }) {
    const lab = await openLab(context, `?heartbeat=${HEARTBEAT_MS}`);
    const result = await lab.evaluate(async () => {
      const paths = ["p1.webm", "p2.webm", "p3.webm", "p4.webm"];
      for (const path of paths) await mediaLab.makeClip(path, 1, path, false);
      const folder = await mediaLab.createProject("Kill probe");
      await mediaLab.open(folder);
      const imported = await mediaLab.importWhileKillingProber(paths);
      await mediaLab.close();
      return {
        imported: imported.imported.length,
        failed: imported.failed,
        killed: imported.killed,
        restarts: imported.restarts,
      };
    });
    await lab.close();
    check(result.killed, "no probe worker was busy to end");
    check(result.restarts >= 1, "the dead probe worker was not replaced");
    check(
      result.imported === 4 && result.failed.length === 0,
      `imported ${result.imported}, failed ${JSON.stringify(result.failed)}`,
    );
    return `4 of 4 files imported after a probe worker was ended mid-import (${result.restarts} restart)`;
  },

  async "panel failure: one panel shows a message, the rest goes on"({ context }) {
    const folder = await projectWith(context, "Panels", [["a.webm", 2, "a", true]]);
    const page = watch(await context.newPage());
    await openEditor(page, folder);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
    });
    await until(page, () => window.renderlyViewer.updates > 0, null, { timeout: 30_000 });
    const seen = [];
    for (const panel of ["inspector", "timeline", "media"]) {
      await page.evaluate((name) => window.renderlyBreakPanel(name), panel);
      const message = page.locator(`[data-panel-failed="${panel}"]`);
      await message.waitFor({ timeout: 10_000 });
      // The rest goes on: the viewer plays, edits still go through the store.
      const played = await playTo(page, 1, 30_000);
      const revision = await page.evaluate(() => {
        const store = window.testStore;
        const clip = store.project.sequences[0].tracks[0].clips[0];
        const result = store.dispatch({
          type: "clip.label",
          payload: { clips: [clip.id], label: "green" },
        });
        return result.ok ? store.project.revision : -1;
      });
      check(revision > 0, `an edit failed while the ${panel} panel was down`);
      await message.getByRole("button", { name: "Show it again" }).click();
      await until(page, (p) => !document.querySelector(`[data-panel-failed="${p}"]`), panel);
      seen.push(`${panel} (viewer at ${played.stats?.fps ?? "?"} fps meanwhile)`);
    }
    await page.screenshot({ path: out("panels-after.png") });
    return `each panel failed alone and came back: ${seen.join(", ")}`;
  },
};

async function main() {
  mkdirSync(OUT, { recursive: true });
  const chrome32 = browserName === "chrome32";
  if (chrome32 && !existsSync(CHROME32)) throw new Error(`No 32-bit Chrome at ${CHROME32}`);
  const args = [
    `--force-gpu-mem-available-mb=${GPU_MEM}`,
    ...(software
      ? [
          "--use-angle=swiftshader",
          "--enable-unsafe-swiftshader",
          "--disable-accelerated-video-encode",
          "--disable-accelerated-video-decode",
        ]
      : []),
  ];
  const browser = await chromium.launch({
    ...(chrome32 ? { executablePath: CHROME32 } : { channel: browserName }),
    headless: true,
    args,
  });
  log(
    `browser ${browserName} ${browser.version()}; CPU ${CPU}×, GPU memory ${GPU_MEM} MB${software ? ", SwiftShader" : ""}; reported 1 GB and 2 cores`,
  );
  let failed = 0;
  try {
    log(`starting the dev server on ${PORT}`);
    running = await startServer();
    try {
      for (const [name, run] of Object.entries(scenarios)) {
        if (only && !name.includes(only)) continue;
        const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
        // The low-spec scenario reports 1 GB of memory; the others the machine's own.
        if (name.startsWith("low spec"))
          await context.addInitScript(() =>
            Object.defineProperty(Navigator.prototype, "deviceMemory", {
              get: () => 1,
              configurable: true,
            }),
          );
        // The save picker writes into browser storage: outside/<window.saveAs>.
        await context.addInitScript(() => {
          window.showSaveFilePicker = async (options) => {
            const root = await navigator.storage.getDirectory();
            const dir = await root.getDirectoryHandle("outside", { create: true });
            return dir.getFileHandle(window.saveAs ?? options.suggestedName, { create: true });
          };
        });
        const reset = await openLab(context);
        await reset.evaluate(() => mediaLab.reset());
        await reset.close();
        const started = Date.now();
        trouble.errors.length = 0;
        trouble.crashes = 0;
        trouble.reloads = 0;
        try {
          const detail = await run({ context });
          check(trouble.crashes === 0, `${trouble.crashes} page crash(es)`);
          check(trouble.reloads === 0, `${trouble.reloads} reload(s)`);
          check(trouble.errors.length === 0, `uncaught page errors: ${trouble.errors.join("; ")}`);
          log(`PASS ${name} (${Date.now() - started} ms)${detail ? ` — ${detail}` : ""}`);
        } catch (error) {
          failed++;
          log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          await context.close();
        }
      }
    } finally {
      await stop(running);
      running = null;
    }
  } finally {
    await browser.close();
  }
  log(failed === 0 ? "all checks passed" : `${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
