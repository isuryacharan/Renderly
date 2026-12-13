// Export checks in a real browser (S2.8), driven through the export dialog and the jobs list:
// - an MP4 made from the dialog has every frame (decoded back and counted), each showing the
//   source frame of its time, with the beeps of its sound on the whole seconds; ffprobe counts
//   the frames again when it is on PATH;
// - more video layers on screen than there are decoders still give every frame, the right one;
// - cancelling (running, and paused) leaves no file;
// - editing during an export does not change what it writes (the same pictures and sound as an
//   export without the edit, while an export after the edit differs);
// - sound only (WAV), a GIF of a range, and the frame at the playhead as a PNG;
// - an export split over several workers (S9.4) gives the encoder the same frames, byte for byte,
//   as a single pass, over effects, a transition, keys, speed, a freeze frame, a second layer and a
//   text, for the whole timeline, a range and an NTSC rate; its file has every frame at its time
//   and its sound in sync; it survives lost workers, pauses, cancels, and fails on a lost GPU
//   context; GIF and sound only stay a single pass;
// - screenshots of the dialog and the jobs list in dark and light (test-results/export-e2e/).
// The save picker is stubbed to write into browser storage (outside/), where the media lab reads
// the result back.
//
//   pnpm test:export                    installed Edge
//   pnpm test:export --browser chrome   installed Chrome
//   pnpm test:export --only cancel      one scenario
//   PORT=5320 pnpm test:export          on another port

/* global mediaLab -- the media lab page's test hooks, used inside page.evaluate() */

import { execFileSync, execSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const only = arg("only", null);
const PORT = Number(process.env.PORT ?? 5184);
const BASE = `http://localhost:${PORT}`;
const SECOND = 705_600_000;
const OUT = new URL("../test-results/export-e2e/", import.meta.url);
/** A file in the results folder. */
const out = (name) => fileURLToPath(new URL(name, OUT));

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function startServer() {
  if (
    await fetch(`${BASE}/`).then(
      () => true,
      () => false,
    )
  )
    throw new Error(
      `Port ${PORT} is already in use, probably by a dev server from an earlier run. Stop it and try again.`,
    );
  const server = spawn(`pnpm --filter @renderly/editor exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: new URL("..", import.meta.url),
    shell: true,
    stdio: "ignore",
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => void stop(server).then(() => process.exit(130)));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${BASE}/media-lab.html`)).ok) return server;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Dev server did not start");
}

/** Stops the dev server and everything it started, and waits until its port is free. */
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

/** The longest a scenario may take (the slowest takes about 90 s; minutes on a software GPU). */
const LIMIT = process.argv.includes("--software") ? 20 * 60_000 : 5 * 60_000;

/**
 * `work`, or a failure after `ms`. A tab that crashes while it exports answers nothing more and
 * Playwright reports no crash, so whatever waits on it would wait for good.
 */
function within(ms, work) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer after ${ms / 1000} s (a crashed tab?)`)),
      ms,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
const pageErrors = [];
function check(condition, message) {
  if (!condition) throw new Failure(message);
}

/** The save picker writes into browser storage: outside/<window.saveAs or the suggested name>. */
function stubSavePicker() {
  window.showSaveFilePicker = async (options) => {
    window.pickerOptions = options;
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("outside", { create: true });
    return dir.getFileHandle(window.saveAs ?? options.suggestedName, { create: true });
  };
}

async function openLab(context) {
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    log("page error:", error.message);
    pageErrors.push(error.message);
  });
  await page.goto(`${BASE}/media-lab.html`);
  await until(page, () => window.labReadyAt !== undefined, null, { timeout: 60_000 });
  return page;
}

async function openEditor(context, folder, query = "") {
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    log("page error:", error.message);
    pageErrors.push(error.message);
  });
  await page.goto(`${BASE}/${query}#/project/browser/${folder}`);
  await until(page, () => window.renderlyTimeline !== undefined, null, { timeout: 20_000 });
  await until(page, () => window.renderlyTimeline.sequence !== undefined);
  await until(page, () => !window.renderlyTimeline["options"].readOnly(), null, {
    timeout: 10_000,
  });
  return page;
}

/**
 * A project with `copies` 3 s beeping clips end to end on V1 (frames numbered and coloured; a
 * beep on every whole second). Returns the editor page once the viewer's engine has them.
 */
async function exportProject(context, name, copies = 1, query = "") {
  const lab = await openLab(context);
  const folder = await lab.evaluate(async (name) => {
    await mediaLab.makeClip("beeps.webm", 3, "b", true);
    const folder = await mediaLab.createProject(name);
    await mediaLab.open(folder);
    await mediaLab.importOutside(["beeps.webm"]);
    await mediaLab.close();
    return folder;
  }, name);
  await lab.close();
  const page = await openEditor(context, folder, query);
  await until(page, () => window.renderlyViewer !== undefined, null, { timeout: 20_000 });
  await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
  await page.evaluate(
    ({ S, copies }) => {
      const t = window.renderlyTimeline;
      const [a] = t["project"].media;
      t.addMedia(a, 0, null);
      for (let i = 1; i < copies; i++) t.addMedia(a, i * 3 * S, t.sequence.tracks[0].id);
      t.fit();
      t["options"].view.set({ selection: [] });
    },
    { S: SECOND, copies },
  );
  await until(page, () => window.renderlyViewer.updates > 0 && window.renderlyViewer.duration > 0);
  // The file is online for export once the engine has it.
  await page.evaluate(() => window.renderlyViewer.settled());
  return page;
}

/**
 * The source clip's decoded corner colours, frame by frame: what each exported frame is matched
 * against (the clip is lossy VP9, so its own decoded colours are the reference).
 */
let sourceCorners = null;
async function loadSource(context) {
  const source = await inspect(context, "beeps.webm");
  sourceCorners = source.video.corners;
  log("  source beeps:", source.audio.beeps.map((t) => t.toFixed(5)).join(", "));
}

/**
 * The source frame the engine shows at output time `seconds`: the last one starting at or before
 * it. The test clips are WebM, whose timestamps are whole milliseconds, so frame 2 starts at 67 ms
 * and is not yet showing at 66.7 ms (frame 1 is). Preview and export pick frames the same way.
 */
function shownSourceFrame(seconds) {
  let j = 0;
  while (Math.round(((j + 1) * 1000) / 30) <= seconds * 1000 + 1e-6) j++;
  return j;
}

/** Which source frame (of k-2..k+2) a decoded colour is nearest to. */
function nearestSourceFrame(colour, k) {
  let best = k;
  let error = Infinity;
  for (let j = Math.max(0, k - 2); j <= k + 2; j++) {
    const c = sourceCorners[j % sourceCorners.length];
    const e = c.reduce((sum, v, i) => sum + (v - colour[i]) ** 2, 0);
    if (e < error) {
      best = j;
      error = e;
    }
  }
  return best;
}

/** Runs the dialog: opens it with the shortcut, sets fields by label, and presses Export…. */
async function exportFromDialog(page, saveAs, { tab = "Video", fields = {}, shot } = {}) {
  await page.evaluate((name) => (window.saveAs = name), saveAs);
  const before = await page.evaluate(() => window.renderlyExports.jobs.list().length);
  await page.keyboard.press("Control+E");
  const dialog = page.getByRole("dialog", { name: "Export" });
  await dialog.waitFor({ timeout: 5000 });
  await dialog.getByRole("tab", { name: tab, exact: true }).click();
  for (const [label, value] of Object.entries(fields)) {
    const field = dialog.getByLabel(label, { exact: true });
    if ((await field.getAttribute("role")) === "combobox") {
      // A design-system select: open its list and click the option.
      await field.click();
      await page
        .locator(`[id="${await field.getAttribute("aria-controls")}"]`)
        .getByRole("option", { name: value, exact: true })
        .click();
    } else {
      await field.fill(String(value));
      await field.press("Enter");
    }
  }
  const button = dialog.getByRole("button", { name: "Export…" });
  await until(page, () => {
    const b = [...document.querySelectorAll("dialog[open] button")].find((x) =>
      x.textContent?.includes("Export…"),
    );
    return b && !b.disabled;
  }).catch(async (error) => {
    // Say why the button stayed off: a problem shown, the codec probe, or the dialog's state.
    const state = await page.evaluate(() => ({
      dialogs: [...document.querySelectorAll("dialog[open]")].map(
        (d) => d.getAttribute("aria-label") ?? d.id,
      ),
      text: document.querySelector('dialog[open] [aria-label="Summary"]')?.textContent,
      problems: [
        ...document.querySelectorAll("dialog[open] .r-banner, dialog[open] [role=alert]"),
      ].map((e) => e.textContent),
      buttons: [...document.querySelectorAll("dialog[open] button")].map(
        (b) => `${b.textContent}${b.disabled ? " (off)" : ""}`,
      ),
      jobs: window.renderlyExports.jobs.list().map((j) => `${j.id} ${j.state}`),
    }));
    throw new Error(`${error.message}; the dialog: ${JSON.stringify(state)}`);
  });
  if (shot) await shot(dialog);
  await button.click();
  await until(page, (n) => window.renderlyExports.jobs.list().length > n, before);
  return page.evaluate(() => window.renderlyExports.jobs.list()[0].id);
}

const jobOf = (page, id) =>
  page.evaluate((id) => {
    const job = window.renderlyExports.jobs.get(id);
    return job ? JSON.parse(JSON.stringify(job)) : null;
  }, id);

async function finished(page, id, timeout = 60_000) {
  await until(
    page,
    (id) => ["done", "failed", "cancelled"].includes(window.renderlyExports.jobs.get(id)?.state),
    id,
    { timeout },
  ).catch(async (error) => {
    throw new Error(`${error.message}; the job: ${JSON.stringify(await jobOf(page, id))}`);
  });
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

/** Mean absolute difference of two exports' thumbnails, per frame. */
function difference(a, b) {
  const n = Math.min(a.length, b.length);
  let worst = 0;
  for (let k = 0; k < n; k++) {
    const x = a[k];
    const y = b[k];
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += Math.abs(x[i] - y[i]);
    worst = Math.max(worst, sum / x.length);
  }
  return worst;
}

const hasFfprobe = (() => {
  try {
    execSync(process.platform === "win32" ? "where ffprobe" : "command -v ffprobe", {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
})();

const setTheme = (page, theme) =>
  page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);

// --software (see main): a software GPU draws about four 1080p frames a second.
const software = process.argv.includes("--software");
/** Copies of the three-second clip in the scenarios that need an export to last a while. */
const LONG = software ? 4 : 16;

/** Runs a WebM export on `workers` (1: a single pass), hashing every frame the encoder is given. */
async function exportOn(page, file, workers, options = {}) {
  await page.evaluate((o) => (window.renderlyExports.testOptions = o), {
    workers,
    hashFrames: options.hash ?? true,
  });
  return exportFromDialog(page, file, {
    fields: { Preset: "Small web 720p (VP9, WebM)", ...options.fields },
  });
}

async function resultOf(page, id) {
  const job = await finished(page, id, software ? 300_000 : 90_000);
  const result = await page.evaluate((id) => window.renderlyExports.results.get(id) ?? null, id);
  return { job, result };
}

const scenarios = {
  async "parallel: the same frames as a single pass, every frame in the file, sound in sync"({
    context,
  }) {
    // 24 s: eight clips, with everything that could carry state from one frame to the next.
    const page = await exportProject(context, "Parallel frames", 8);
    await loadSource(context);
    const done = await page.evaluate(async (S) => {
      const t = window.renderlyTimeline;
      const { store, view } = t["options"];
      const id = (n) => String(n).padStart(16, "0");
      const clips = () => t.sequence.tracks[0].clips;
      const ids = clips().map((c) => c.id);
      const run = (command) => {
        const r = store.dispatch(command);
        if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
      };
      const effect = (clip, n, item, params = {}) =>
        run({
          type: "effect.add",
          payload: {
            clips: [clip],
            id: id(n),
            pack: "builtin.effects",
            item,
            version: "1.0.0",
            params,
          },
        });
      // A second layer, small, over all of it, cut elsewhere than the main track.
      t.addMedia(t["project"].media[0], 42 * (S / 30), null);
      const upper = t.sequence.tracks.find((k) => k.clips.length && !ids.includes(k.clips[0].id))
        .clips[0].id;
      const set = (clip, field, value, time) =>
        run({
          type: "component.setMany",
          payload: {
            clips: [clip],
            component: "transform",
            field,
            value,
            ...(time === undefined ? {} : { time }),
          },
        });
      set(upper, "scale", [0.4, 0.4]);
      effect(ids[1], 1, "fps-lag");
      effect(ids[1], 2, "film-grain");
      effect(ids[4], 3, "vhs-tape");
      run({
        type: "keyframe.add",
        payload: {
          clips: [ids[2]],
          component: "transform",
          fields: ["position"],
          time: 186 * (S / 30),
        },
      });
      set(ids[2], "position", [0.3, 0.1], 255 * (S / 30));
      run({
        type: "transition.add",
        payload: {
          clips: [ids[2], ids[5]],
          pack: "builtin.transitions",
          item: "crossfade",
          version: "1.0.0",
          duration: 1 * S,
          overlap: true,
        },
      });
      run({ type: "clip.speed", payload: { clips: [ids[6]], speed: 0.5 } });
      // More source frames pass in one output frame than a decoder may have out at once.
      run({ type: "clip.speed", payload: { clips: [ids[3]], speed: 10 } });
      // Played backwards, across a transition; slow with optical flow and footage blur (S9.5).
      run({ type: "clip.reverse", payload: { clips: [ids[5]], reversed: true } });
      for (const [field, value] of [
        ["interpolation", "flow"],
        ["shutter", 180],
      ])
        run({
          type: "component.setMany",
          payload: { clips: [ids[6]], component: "retime", field, value },
        });
      // Placed by an expression (S7.6), and all of it filmed by a camera that moves (S7.4).
      set(ids[4], "position", [0, 0]);
      run({
        type: "expr.set",
        payload: {
          clip: ids[4],
          component: "transform",
          path: "position.x",
          source: "wiggle(2, 0.1)",
        },
      });
      run({
        type: "camera.add",
        payload: {
          sequence: t.sequence.id,
          id: id(4),
          track: id(5),
          start: 5 * S,
          duration: 14 * S,
        },
      });
      run({
        type: "keyframe.add",
        payload: { clips: [id(4)], component: "camera", fields: ["scale"], time: 5 * S },
      });
      run({
        type: "component.setMany",
        payload: {
          clips: [id(4)],
          component: "camera",
          field: "scale",
          value: [0.7, 0.7],
          time: 18 * S,
        },
      });
      view.set({ playhead: 12 * S, selection: [] });
      window.renderlyActions.run("text.add");
      return { duration: window.renderlyViewer.duration, clips: clips().length };
    }, SECOND);
    await page.evaluate(() => window.renderlyViewer.settled());
    await page.waitForFunction(
      () => Object.keys(window.renderlyExports.snapshot().effects).length >= 4,
      null,
      { polling: 100, timeout: 20_000 },
    );
    const out = [];
    const cases = [
      ["whole", {}],
      ["ntsc", { "Frame rate": "29.97 fps" }],
      // Begins inside an FPS lag clip and inside the layer above.
      ["range", { Range: "Custom", "Range start in seconds": 4.3, "Range end in seconds": 20.1 }],
    ];
    // Each case takes minutes on a software GPU: there, the range alone (it crosses the most).
    for (const [name, fields] of software ? cases.slice(-1) : cases) {
      const one = await resultOf(page, await exportOn(page, `${name}-1.webm`, 1, { fields }));
      const many = await resultOf(page, await exportOn(page, `${name}-3.webm`, 3, { fields }));
      check(one.result?.ok && many.result?.ok, `${name}: ${JSON.stringify([one.job, many.job])}`);
      check(one.result.workers === 1 && many.result.workers === 3, `${name}: workers`);
      check(!many.result.retired, `${name}: workers let go: ${many.result.retired}`);
      const [a, b] = [one.result.frameHashes, many.result.frameHashes];
      check(a.length === one.result.frames && b.length === a.length, `${name}: ${b.length} frames`);
      const wrong = a.flatMap((hash, k) => (hash === b[k] ? [] : [k]));
      check(
        wrong.length === 0,
        `${name}: ${wrong.length} frames differ from a single pass: ${wrong.slice(0, 10)} (joins ${many.result.joins})`,
      );
      check(new Set(a).size > a.length / 3, `${name}: the frames hardly change`);
      check(many.result.joins.length >= 3, `${name}: joins ${many.result.joins}`);
      const [x, y] = [
        await inspect(context, `${name}-1.webm`),
        await inspect(context, `${name}-3.webm`),
      ];
      check(
        y.video.frames === a.length && y.video.packets === a.length,
        `${name}: ${y.video.frames} frames in the file`,
      );
      check(
        Math.abs(x.video.duration - y.video.duration) < 1e-3 &&
          Math.abs(x.audio.duration - y.audio.duration) < 1e-3 &&
          y.video.first === x.video.first,
        `${name}: durations ${x.video.duration}, ${y.video.duration}; ${x.audio.duration}, ${y.audio.duration}`,
      );
      check(
        JSON.stringify(x.audio.beeps) === JSON.stringify(y.audio.beeps),
        `${name}: the sound differs`,
      );
      const worst = difference(x.video.thumbs, y.video.thumbs);
      check(
        worst < 6,
        `${name}: a decoded frame is ${worst.toFixed(2)} steps from the single pass`,
      );
      out.push(
        `${name}: ${a.length} frames, 0 differ, ${many.result.joins.length} joins, decoded within ${worst.toFixed(2)} steps`,
      );
    }
    return `${done.clips} clips; ${out.join("; ")}`;
  },

  async "parallel: plain clips show the right source frames, with beeps on the seconds"({
    context,
  }) {
    const page = await exportProject(context, "Parallel sync", 8);
    await loadSource(context);
    const { job, result } = await resultOf(page, await exportOn(page, "psync.webm", 3));
    check(result?.ok && result.workers === 3, `export ${JSON.stringify(job)}`);
    const r = await inspect(context, "psync.webm");
    check(r.video.frames === 720 && r.video.packets === 720, `frames ${r.video.frames} (want 720)`);
    const wrong = r.video.corners
      .map((colour, k) => [
        Math.floor(k / 90) * 90 + shownSourceFrame((k % 90) / 30),
        nearestSourceFrame(colour, k),
      ])
      .filter(([k, j]) => k % 90 !== j % 90);
    check(wrong.length === 0, `wrong source frames: ${JSON.stringify(wrong.slice(0, 5))}`);
    check(r.audio.beeps.length === 24, `${r.audio.beeps.length} beeps`);
    const off = Math.max(...r.audio.beeps.map((t, i) => Math.abs(t - i)));
    check(off < 0.003, `beeps off by ${(off * 1000).toFixed(2)} ms`);
    return `720 frames, every one the right source frame; 24 beeps within ${(off * 1000).toFixed(2)} ms; joins at ${result.joins.join(", ")}`;
  },

  async "more video layers than decoders: every frame is there and the right one"({ context }) {
    // Fourteen clips on screen at once, more than any machine's decoders (decision 0022), each a
    // few frames later than the one below, on tracks that cut to a second clip.
    const layers = 14;
    const page = await exportProject(context, "Many layers", 2);
    await page.evaluate(
      ({ S, layers }) => {
        const t = window.renderlyTimeline;
        const { store, view } = t["options"];
        const [media] = t["project"].media;
        for (let i = 1; i < layers; i++) {
          const before = new Set(t.sequence.tracks.map((track) => track.id));
          const start = 2 * i * (S / 30);
          t.addMedia(media, start, null);
          const track = t.sequence.tracks.find(({ id }) => !before.has(id));
          t.addMedia(media, start + 3 * S, track.id);
          const position = [((i % 4) - 1.5) / 4, (Math.floor(i / 4) - 1.5) / 4];
          const clips = t.sequence.tracks.find(({ id }) => id === track.id).clips.map((c) => c.id);
          for (const [field, value] of [
            ["scale", [0.25, 0.25]],
            ["position", position],
          ]) {
            const r = store.dispatch({
              type: "component.setMany",
              payload: { clips, component: "transform", field, value },
            });
            if (!r.ok) throw new Error(r.error.message);
          }
        }
        view.set({ playhead: 0, selection: [] });
      },
      { S: SECOND, layers },
    );
    const range = (from, to) => ({
      Range: "Custom",
      "Range start in seconds": from,
      "Range end in seconds": to,
    });
    // On a software GPU only the stretch where the tracks cut, one after another.
    const [from, to] = software ? [2.8, 4] : [0, 6];
    const whole = await resultOf(
      page,
      await exportOn(page, "layers.webm", 1, { fields: range(from, to) }),
    );
    check(whole.result?.ok, JSON.stringify(whole.job));
    const hashes = whole.result.frameHashes;
    check(hashes.length === Math.round((to - from) * 30), `${hashes.length} frames`);
    // (The clips' whole milliseconds show some source frames twice: see shownSourceFrame.)
    check(new Set(hashes).size > hashes.length / 2, "the frames hardly change");
    // Frames drawn cold, at the start of an export of their own, are the same ones.
    const starts = software ? [3] : [0.5, 2.9, 3.4, 5];
    for (const at of starts) {
      const cold = await resultOf(
        page,
        await exportOn(page, "cold.webm", 1, { fields: range(at, at + 0.2) }),
      );
      check(cold.result?.ok, JSON.stringify(cold.job));
      const first = Math.round((at - from) * 30);
      const wrong = cold.result.frameHashes.filter((hash, k) => hash !== hashes[first + k]);
      check(wrong.length === 0, `${wrong.length} frames from ${at} s differ from the export's`);
    }
    return `${layers} layers, ${hashes.length} frames in ${whole.result.seconds} s; ${starts.length} stretches drawn cold are the same`;
  },

  async "parallel: pause, resume and cancel reach every worker"({ context }) {
    const page = await exportProject(context, "Parallel pause", LONG);
    const running = (id, n) =>
      until(page, ([id, n]) => window.renderlyExports.jobs.get(id)?.progress?.done > n, [id, n], {
        timeout: 60_000,
      });
    const hold = async (id) => {
      await page.evaluate((id) => window.renderlyExports.jobs.pause(id), id);
      await until(page, (id) => window.renderlyExports.jobs.get(id)?.progress?.held === true, id, {
        timeout: 60_000,
      });
      return (await jobOf(page, id)).progress.done;
    };
    const fields = { Resolution: "1920 × 1080" };
    const one = await exportOn(page, "pp.webm", 3, { fields });
    await running(one, 20);
    const held = await hold(one);
    await page.waitForTimeout(1200);
    const after = (await jobOf(page, one)).progress.done;
    check(after === held, `a paused export went on from ${held} to ${after} frames`);
    check(held < LONG * 90, "the export finished before it was paused");
    await page.evaluate((id) => window.renderlyExports.jobs.resume(id), one);
    const { job, result } = await resultOf(page, one);
    check(result?.ok && result.frames === LONG * 90, `resumed: ${JSON.stringify(job)}`);
    const r = await inspect(context, "pp.webm");
    check(r.video.frames === LONG * 90, `${r.video.frames} frames after a pause`);

    const two = await exportOn(page, "pc.webm", 3, { fields });
    await running(two, 20);
    await page.evaluate((id) => window.renderlyExports.jobs.cancel(id), two);
    const cancelled = await finished(page, two);
    check(cancelled.state === "cancelled", `cancel ended ${cancelled.state}`);
    const three = await exportOn(page, "ph.webm", 3, { fields });
    await running(three, 20);
    await hold(three);
    await page.evaluate((id) => window.renderlyExports.jobs.cancel(id), three);
    check((await finished(page, three)).state === "cancelled", "cancel while held");
    const lab = await openLab(context);
    for (const file of ["pc.webm", "ph.webm"])
      check(!(await lab.evaluate((f) => mediaLab.exists(f), file)), `${file} was left behind`);
    await lab.close();
    return `held at ${held} of ${LONG * 90} frames, then finished whole; cancelled running and held, no file left`;
  },

  async "parallel: lost workers are done without, a lost GPU context fails and can be retried"({
    context,
  }) {
    // A dead worker is noticed in three seconds instead of sixty.
    const page = await exportProject(context, "Parallel losses", LONG, "?heartbeat=3000");
    const fields = { Resolution: "1920 × 1080" };
    const reference = await resultOf(page, await exportOn(page, "l0.webm", 1, { fields }));
    const same = (result) =>
      result.frameHashes.length === LONG * 90 &&
      result.frameHashes.every((hash, k) => hash === reference.result.frameHashes[k]);
    const losing = async (file, workers, kills) => {
      await page.evaluate((kills) => {
        const exports = window.renderlyExports;
        let left = kills;
        const off = exports.jobs.subscribe(() => {
          const job = exports.jobs.list()[0];
          if (job?.state !== "running" || (job.progress?.done ?? 0) < 1) return;
          off();
          while (left-- > 0) exports.testKill(job.id, "helper");
        });
      }, kills);
      return resultOf(page, await exportOn(page, file, workers, { fields }));
    };
    const one = await losing("l1.webm", 3, 1);
    check(one.result?.ok, `one lost: ${JSON.stringify(one.job)}`);
    check(one.result.retired?.length === 1, `one lost: retired ${one.result.retired}`);
    check(same(one.result), "one lost: the frames differ from a single pass");
    const all = await losing("l2.webm", 2, 2);
    check(all.result?.ok, `all lost: ${JSON.stringify(all.job)}`);
    check(all.result.retired?.length === 2, `all lost: retired ${all.result.retired}`);
    check(same(all.result), "all lost: the frames differ from a single pass");
    const r = await inspect(context, "l2.webm");
    check(
      r.video.frames === LONG * 90 && r.audio.beeps.length === LONG * 3,
      `${r.video.frames} frames`,
    );

    const id = await exportOn(page, "l3.webm", 3, { fields });
    await until(page, ([id, at]) => window.renderlyExports.loseContext(id, at), [id, LONG * 45]);
    const lost = await finished(page, id, 120_000);
    check(lost.state === "failed", `a lost GPU context ended ${lost.state}`);
    const raw = await page.evaluate((id) => window.renderlyExports.results.get(id), id);
    check(raw.gpuLost === true, `the failure: ${JSON.stringify(raw)}`);
    const lab = await openLab(context);
    check(!(await lab.evaluate(() => mediaLab.exists("l3.webm"))), "l3.webm was left behind");
    await lab.close();
    await page.evaluate((id) => window.renderlyActions.run("jobs.retry", { job: id }), id);
    await until(page, (id) => window.renderlyExports.jobs.list()[0].id !== id, id);
    const again = await page.evaluate(() => window.renderlyExports.jobs.list()[0].id);
    const retried = await resultOf(page, again);
    check(retried.result?.ok && same(retried.result), `retry: ${JSON.stringify(retried.job)}`);
    return `1 of 3 lost and 2 of 2 lost: same ${LONG * 90} frames as a single pass; a context lost at frame ${LONG * 45} failed cleanly and the retry wrote the same frames`;
  },

  async "frame count and sync of an MP4 made from the dialog"({ context }) {
    const page = await exportProject(context, "Export sync");
    await loadSource(context);
    const id = await exportFromDialog(page, "sync.mp4", {
      fields: { Preset: "Full HD 1080p (H.264)", Resolution: "640 × 360" },
      shot: async (dialog) => {
        await dialog.screenshot({ path: out("dialog-dark.png") });
        await setTheme(page, "light");
        await dialog.screenshot({ path: out("dialog-light.png") });
        await setTheme(page, "dark");
      },
    });
    // The jobs list opens with the export in it.
    await page.getByRole("dialog", { name: "Jobs" }).waitFor({ timeout: 5000 });
    const job = await finished(page, id);
    check(job.state === "done", `export ended ${job.state}: ${JSON.stringify(job.result)}`);
    const jobs = page.getByRole("dialog", { name: "Jobs" });
    await jobs.screenshot({ path: out("jobs-dark.png") });
    await page.locator("header.r-toolbar").screenshot({ path: out("toolbar-dark.png") });
    await setTheme(page, "light");
    await jobs.screenshot({ path: out("jobs-light.png") });
    await setTheme(page, "dark");
    const settings = await page.evaluate((id) => window.renderlyExports.started.get(id), id);
    check(
      settings.width === 640 && settings.height === 360,
      `size ${settings.width}×${settings.height}`,
    );

    const r = await inspect(context, "sync.mp4");
    check(r.video && r.audio, "the MP4 has a video and an audio track");
    // AAC where the browser has an encoder for it; the dialog falls back to Opus where it has not.
    check(
      r.video.codec === "avc" && ["aac", "opus"].includes(r.audio.codec),
      `codecs ${r.video.codec}, ${r.audio.codec}`,
    );
    check(
      r.video.width === 640 && r.video.height === 360,
      `decoded size ${r.video.width}×${r.video.height}`,
    );
    check(
      r.video.frames === 90 && r.video.packets === 90,
      `frames ${r.video.frames}, packets ${r.video.packets} (want 90)`,
    );
    check(Math.abs(r.video.first) < 1e-6, `first frame at ${r.video.first}`);
    check(Math.abs(r.video.duration - 3) < 0.001, `video duration ${r.video.duration}`);
    check(Math.abs(r.audio.duration - 3) < 0.03, `audio duration ${r.audio.duration}`);
    // Every frame shows the source frame of its time.
    const wrong = r.video.corners
      .map((colour, k) => [shownSourceFrame(k / 30), nearestSourceFrame(colour, k)])
      .filter(([k, j]) => k !== j);
    check(
      wrong.length === 0,
      `frames showing another source frame: ${JSON.stringify(wrong.slice(0, 5))}`,
    );
    // The beeps sit on the whole seconds: the frames 0, 30 and 60 they belong to.
    check(r.audio.beeps.length === 3, `beeps ${JSON.stringify(r.audio.beeps)}`);
    // AAC's first ~10 ms come out of the decoder faded in (the encoder's start-up), so the beep at
    // the very start of the file is found late; WAV (below) gets it exactly.
    const offsets = r.audio.beeps.map((t, i) => Math.abs(t - i));
    check(
      (offsets[0] ?? 1) < 0.015 && Math.max(...offsets.slice(1)) < 0.003,
      `beeps off their seconds by ${offsets.map((o) => (o * 1000).toFixed(2))} ms`,
    );

    let ffprobe = "ffprobe not on PATH, skipped";
    if (hasFfprobe) {
      const bytes = Buffer.from(
        await (await openLab(context)).evaluate(() => mediaLab.base64("sync.mp4")),
        "base64",
      );
      const file = out("sync.mp4");
      writeFileSync(file, bytes);
      const probe = JSON.parse(
        execFileSync(
          "ffprobe",
          [
            "-v",
            "error",
            "-count_frames",
            "-show_entries",
            "stream=codec_type,nb_read_frames,duration",
            "-of",
            "json",
            file,
          ],
          { encoding: "utf8" },
        ),
      );
      const v = probe.streams.find((s) => s.codec_type === "video");
      const a = probe.streams.find((s) => s.codec_type === "audio");
      check(Number(v.nb_read_frames) === 90, `ffprobe counts ${v.nb_read_frames} frames`);
      check(Math.abs(Number(v.duration) - 3) < 0.001, `ffprobe video duration ${v.duration}`);
      check(Math.abs(Number(a.duration) - 3) < 0.03, `ffprobe audio duration ${a.duration}`);
      ffprobe = `ffprobe: ${v.nb_read_frames} frames, video ${v.duration} s, audio ${a.duration} s`;
    }
    return `90 frames, every one the right source frame; beeps off by ${offsets.map((o) => (o * 1000).toFixed(2)).join(", ")} ms; audio ${r.audio.duration.toFixed(3)} s; ${ffprobe}; export ${(job.ms / 1000).toFixed(1)} s`;
  },

  async "cancel leaves no partial file (running and paused)"({ context }) {
    // 24 s at 4K: long enough to still be running when the checks press its buttons.
    const page = await exportProject(context, "Export cancel", 8);
    const fields = { Preset: "4K UHD (H.264)" };
    const id = await exportFromDialog(page, "cancel.mp4", { fields });
    await until(page, (id) => (window.renderlyExports.jobs.get(id)?.progress?.done ?? 0) > 5, id, {
      timeout: 30_000,
    }).catch(async (error) => {
      throw new Error(`${error.message}; the job: ${JSON.stringify(await jobOf(page, id))}`);
    });
    await page.locator(`[data-job="${id}"]`).getByRole("button", { name: "Cancel" }).click();
    const job = await finished(page, id);
    check(job.state === "cancelled", `cancel ended ${job.state}`);
    check(job.progress.done < job.progress.total, "the export finished before it was cancelled");
    const lab = await openLab(context);
    check(
      !(await lab.evaluate(() => mediaLab.exists("cancel.mp4"))),
      "the cancelled export left cancel.mp4 behind",
    );

    // Held as it starts, then Resume, Pause and Cancel from the jobs list.
    const second = await exportFromDialog(page, "paused.mp4", { fields });
    await page.evaluate((id) => window.renderlyExports.jobs.pause(id), second);
    const row = page.locator(`[data-job="${second}"]`);
    await row.getByRole("button", { name: "Resume" }).click();
    await until(page, (id) => window.renderlyExports.jobs.get(id)?.state === "running", second);
    await row.getByRole("button", { name: "Pause" }).click();
    await until(page, (id) => window.renderlyExports.jobs.get(id)?.state === "paused", second);
    // The worker sees the pause between frames (a 4K frame in software, waiting on the encoder,
    // can take seconds) and then reports its count at once, saying it holds there. Waiting for
    // a count to stay put for a second was not enough on a software GPU; then paused means
    // paused: nothing more.
    await until(
      page,
      (id) => window.renderlyExports.jobs.get(id)?.progress?.held === true,
      second,
      {
        timeout: 60_000,
      },
    );
    const held = (await jobOf(page, second)).progress?.done ?? 0;
    await page.waitForTimeout(1500);
    const after = (await jobOf(page, second)).progress?.done ?? 0;
    check(after === held, `a paused export went on from ${held} to ${after} frames`);
    await page
      .getByRole("dialog", { name: "Jobs" })
      .screenshot({ path: out("jobs-paused-dark.png") });
    await row.getByRole("button", { name: "Cancel" }).click();
    const paused = await finished(page, second);
    check(paused.state === "cancelled", `paused cancel ended ${paused.state}`);
    check(
      !(await lab.evaluate(() => mediaLab.exists("paused.mp4"))),
      "the paused, cancelled export left a file",
    );
    await lab.close();
    return `cancelled at ${job.progress.done} of ${job.progress.total} frames, and while paused at ${after}; no file left either time`;
  },

  async "editing during an export does not change the result"({ context }) {
    const page = await exportProject(context, "Export snapshot");
    const fields = { Preset: "Full HD 1080p (H.264)", Resolution: "640 × 360" };
    // A: no edit.
    const a = await exportFromDialog(page, "a.mp4", { fields });
    check((await finished(page, a)).state === "done", "export A failed");
    // B: paused as soon as it starts, the track hidden and the clip faded, then resumed.
    const b = await exportFromDialog(page, "b.mp4", { fields });
    await page.evaluate((id) => window.renderlyExports.jobs.pause(id), b);
    const edits = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const { store } = t["options"];
      const track = t.sequence.tracks[0];
      const clip = track.clips[0];
      const results = [
        store.dispatch({ type: "track.set", payload: { tracks: [track.id], hidden: true } }),
        store.dispatch({
          type: "component.setMany",
          payload: { clips: [clip.id], component: "transform", field: "opacity", value: 0.3 },
        }),
      ];
      return results.map((r) => r.ok || r.error.message);
    });
    check(edits[0] === true, `hiding the track failed: ${edits[0]}`);
    await page.evaluate((id) => window.renderlyExports.jobs.resume(id), b);
    // And more edits while it runs.
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const { store } = t["options"];
      store.undo();
      store.redo();
    });
    const jobB = await finished(page, b);
    check(jobB.state === "done", `export B ended ${jobB.state}`);
    // C: after the edit.
    const c = await exportFromDialog(page, "c.mp4", { fields });
    check((await finished(page, c)).state === "done", "export C failed");

    const [ra, rb, rc] = [
      await inspect(context, "a.mp4"),
      await inspect(context, "b.mp4"),
      await inspect(context, "c.mp4"),
    ];
    check(
      ra.video.frames === 90 && rb.video.frames === 90,
      `frames A ${ra.video.frames}, B ${rb.video.frames}`,
    );
    const ab = difference(ra.video.thumbs, rb.video.thumbs);
    const ac = difference(ra.video.thumbs, rc.video.thumbs);
    check(ab < 1, `B differs from A by ${ab.toFixed(2)} steps: the edit reached a running export`);
    check(ac > 20, `C differs from A by only ${ac.toFixed(2)} steps: the edit did not show`);
    check(
      JSON.stringify(ra.audio.beeps) === JSON.stringify(rb.audio.beeps),
      "the sound of B differs from A",
    );
    return `B (edited while paused and running) vs A: ${ab.toFixed(3)} steps; C (after the edit) vs A: ${ac.toFixed(1)} steps`;
  },

  async "platform presets: TikTok on a vertical sequence writes 1080 × 1920 H.264 and AAC at its rate; a wide one gets the shape note"({
    context,
  }) {
    const page = await exportProject(context, "Platform presets");
    const dialog = page.getByRole("dialog", { name: "Export" });
    const preset = async (label) => {
      const field = dialog.getByLabel("Preset", { exact: true });
      await field.click();
      await page
        .locator(`[id="${await field.getAttribute("aria-controls")}"]`)
        .getByRole("option", { name: label, exact: true })
        .click();
    };
    const note = () => dialog.getByRole("note").filter({ hasText: "keeps its shape" });
    await page.keyboard.press("Control+E");
    await dialog.waitFor({ timeout: 5000 });
    // Every platform is offered, after the shape presets.
    for (const label of [
      "YouTube 1080p",
      "YouTube 4K",
      "YouTube Shorts",
      "TikTok",
      "Instagram Reels",
      "Instagram feed",
    ]) {
      await preset(label);
      const shape = await note().count();
      const vertical = !label.startsWith("YouTube ") || label === "YouTube Shorts";
      check(
        shape === (vertical ? 1 : 0),
        `${label} on a 16:9 sequence: ${shape ? "a" : "no"} shape note`,
      );
    }
    await preset("YouTube 4K");
    check(
      (await dialog.getByLabel("Resolution", { exact: true }).textContent())?.includes(
        "3840 × 2160",
      ),
      "YouTube 4K is not 3840 × 2160",
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // A vertical canvas: TikTok exports 1080 × 1920 at the sequence's 30 fps.
    const set = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const result = t["options"].store.dispatch({
        type: "sequence.set",
        payload: { sequence: t.sequence.id, width: 1080, height: 1920 },
      });
      return result.ok || result.error.message;
    });
    check(set === true, `the canvas did not become 9:16: ${set}`);
    const id = await exportFromDialog(page, "tiktok.mp4", { fields: { Preset: "TikTok" } });
    const job = await finished(page, id);
    check(job.state === "done", `export ended ${job.state}: ${JSON.stringify(job.result)}`);
    const settings = await page.evaluate((id) => window.renderlyExports.started.get(id), id);
    check(
      settings.width === 1080 &&
        settings.height === 1920 &&
        settings.frameRate[0] / settings.frameRate[1] === 30 &&
        settings.videoCodec === "avc" &&
        settings.quality === "high",
      `TikTok settings ${JSON.stringify(settings)}`,
    );
    const r = await inspect(context, "tiktok.mp4");
    check(
      r.video.width === 1080 && r.video.height === 1920 && r.video.codec === "avc",
      `decoded ${r.video.codec} ${r.video.width}×${r.video.height}`,
    );
    check(r.video.frames === 90, `frames ${r.video.frames} (want 90)`);
    // AAC where the browser has an encoder for it; the dialog falls back to Opus where it has not.
    check(["aac", "opus"].includes(r.audio?.codec), `sound ${r.audio?.codec}`);
    return `six platform presets offered with the shape note where the shape differs; TikTok on 1080 × 1920 wrote ${r.video.frames} ${r.video.codec} frames at ${r.video.width} × ${r.video.height} with ${r.audio.codec} sound`;
  },

  async "a sound file with no picture under a video: the film exports with both"({ context }) {
    const page = await exportProject(context, "Export with a song");
    // A 3 s, 48 kHz mono WAV: a quiet steady tone, no video track in the file.
    await page.evaluate(() => {
      const n = 3 * 48_000;
      const view = new DataView(new ArrayBuffer(44 + n * 2));
      const text = (at, word) =>
        [...word].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF");
      view.setUint32(4, 36 + n * 2, true);
      text(8, "WAVEfmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, 48_000, true);
      view.setUint32(28, 96_000, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      text(36, "data");
      view.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, 2000 * Math.sin(i * 0.02), true);
      const data = new DataTransfer();
      data.items.add(new File([view.buffer], "song.wav", { type: "audio/wav" }));
      document
        .querySelector(".r-bin")
        .dispatchEvent(
          new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
        );
    });
    await until(page, () =>
      window.renderlyTimeline["project"].media.some((m) => m.name === "song.wav" && m.audio),
    );
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(
        t["project"].media.find((m) => m.name === "song.wav"),
        0,
        null,
      );
      t["options"].view.set({ selection: [] });
    });
    await page.evaluate(() => window.renderlyViewer.settled());
    const id = await exportFromDialog(page, "song.mp4");
    const job = await finished(page, id);
    check(job.state === "done", `export ended ${job.state}: ${JSON.stringify(job.result)}`);
    const r = await inspect(context, "song.mp4");
    check(r.video.frames === 90, `frames ${r.video.frames} (want 90)`);
    check(r.audio.duration > 2.9, `sound ${r.audio.duration} s`);
    return `${r.video.frames} frames with ${r.audio.duration.toFixed(3)} s of sound`;
  },

  async "sound only, a GIF of a range, and the current frame"({ context }) {
    const page = await exportProject(context, "Export kinds");
    await loadSource(context);
    // Sound only: WAV.
    const wav = await exportFromDialog(page, "sound.wav", {
      tab: "Audio",
      fields: { Format: "WAV (uncompressed)" },
    });
    check((await finished(page, wav)).state === "done", "WAV export failed");
    const rw = await inspect(context, "sound.wav");
    check(!rw.video && rw.audio, "the WAV has sound only");
    check(Math.abs(rw.audio.duration - 3) < 0.001, `WAV duration ${rw.audio.duration}`);
    const wavOff = rw.audio.beeps.map((t, i) => Math.abs(t - i));
    check(
      rw.audio.beeps.length === 3 && Math.max(...wavOff) < 0.001,
      `WAV beeps ${JSON.stringify(rw.audio.beeps)}`,
    );

    // GIF: 1 s to 2 s, 320 wide, 10 fps.
    const gif = await exportFromDialog(page, "range.gif", {
      tab: "GIF",
      fields: {
        Width: "320 px",
        "Frame rate": "10 fps",
        Range: "Custom",
        "Range start in seconds": 1,
        "Range end in seconds": 2,
      },
      shot: (dialog) => dialog.screenshot({ path: out("dialog-gif-dark.png") }),
    });
    const gifJob = await finished(page, gif);
    check(
      gifJob.state === "done",
      `GIF export ended ${gifJob.state}: ${JSON.stringify(gifJob.result)}`,
    );
    const decoded = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const file = await (
        await (await root.getDirectoryHandle("outside")).getFileHandle("range.gif")
      ).getFile();
      const decoder = new ImageDecoder({ data: file.stream(), type: "image/gif" });
      await decoder.tracks.ready;
      await decoder.completed;
      const frames = decoder.tracks.selectedTrack.frameCount;
      const corners = [];
      const canvas = new OffscreenCanvas(1, 1);
      const ctx = canvas.getContext("2d");
      let size = null;
      for (let i = 0; i < frames; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        size = [image.displayWidth, image.displayHeight];
        ctx.drawImage(image, 4, 4, 4, 4, 0, 0, 1, 1);
        corners.push([...ctx.getImageData(0, 0, 1, 1).data.subarray(0, 3)]);
        image.close();
      }
      return { frames, size, corners, bytes: file.size };
    });
    check(decoded.frames === 10, `GIF frames ${decoded.frames}`);
    check(decoded.size[0] === 320 && decoded.size[1] === 180, `GIF size ${decoded.size}`);
    // Frame i of the GIF is timeline time 1 s + i/10 s: source frame 30 + 3i.
    const gifWrong = decoded.corners
      .map((colour, i) => [shownSourceFrame(1 + i / 10), nearestSourceFrame(colour, 30 + 3 * i)])
      .filter(([k, j]) => k !== j);
    check(
      gifWrong.length === 0,
      `GIF frames showing another source frame: ${JSON.stringify(gifWrong)}; first frame ${decoded.corners[0]}, source 29-31: ${JSON.stringify(sourceCorners.slice(29, 32))}`,
    );

    // The frame at the playhead (1.5 s: frame 45) as a PNG, from the shortcut.
    await page.evaluate(
      (t) => window.renderlyTimeline["options"].view.set({ playhead: t }),
      1.5 * SECOND,
    );
    await page.evaluate(() => (window.saveAs = "frame.png"));
    const before = await page.evaluate(() => window.renderlyExports.jobs.list().length);
    await page.keyboard.press("Control+Shift+E");
    await until(page, (n) => window.renderlyExports.jobs.list().length > n, before);
    const png = await page.evaluate(() => window.renderlyExports.jobs.list()[0].id);
    check((await finished(page, png)).state === "done", "PNG export failed");
    const image = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const file = await (
        await (await root.getDirectoryHandle("outside")).getFileHandle("frame.png")
      ).getFile();
      const bitmap = await createImageBitmap(file);
      const canvas = new OffscreenCanvas(1, 1);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 24, 24, 24, 24, 0, 0, 1, 1);
      return {
        type: file.type,
        width: bitmap.width,
        height: bitmap.height,
        corner: [...ctx.getImageData(0, 0, 1, 1).data.subarray(0, 3)],
      };
    });
    check(image.width === 1920 && image.height === 1080, `PNG size ${image.width}×${image.height}`);
    const want = shownSourceFrame(1.5);
    check(
      nearestSourceFrame(image.corner, 45) === want,
      `the PNG shows source frame ${nearestSourceFrame(image.corner, 45)}, not ${want}`,
    );
    return `WAV 3.000 s with beeps within ${(Math.max(...wavOff) * 1000).toFixed(2)} ms; GIF ${decoded.frames} frames ${decoded.size.join("×")} (${decoded.bytes} bytes), each the right frame; PNG 1920×1080 of frame 45`;
  },
};

async function main() {
  mkdirSync(OUT, { recursive: true });
  log(`starting dev server on ${PORT}; browser: ${channel}`);
  const server = await startServer();
  // --software: as CI's runner has it: SwiftShader for the GPU and no hardware video encoder or
  // decoder.
  const browser = await chromium.launch({
    channel,
    headless: true,
    ...(software
      ? {
          args: [
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
            "--disable-accelerated-video-encode",
            "--disable-accelerated-video-decode",
          ],
        }
      : {}),
  });
  let failed = 0;
  try {
    for (const [name, run] of Object.entries(scenarios)) {
      if (only && !name.includes(only)) continue;
      const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
      // Chrome on Linux (CI) has no AAC encoder: --software hides this machine's too.
      if (software)
        await context.addInitScript(() => {
          const original = AudioEncoder.isConfigSupported.bind(AudioEncoder);
          AudioEncoder.isConfigSupported = (config) =>
            config.codec.startsWith("mp4a")
              ? Promise.resolve({ supported: false, config })
              : original(config);
        });
      await context.addInitScript(stubSavePicker);
      const reset = await openLab(context);
      await reset.evaluate(() => mediaLab.reset());
      const narrow = await reset.evaluate(async () => {
        const hints = await navigator.userAgentData?.getHighEntropyValues(["bitness", "wow64"]);
        return hints?.wow64 || hints?.bitness === "32";
      });
      await reset.close();
      // These force three workers, for which a 32-bit browser has too little address space; the
      // app gives such a browser one (budgetsFor). `pnpm verify` runs them in Edge as well.
      if (name.startsWith("parallel:") && narrow) {
        log(`SKIP ${name}: a 32-bit browser always exports in one pass`);
        await context.close();
        continue;
      }
      const started = Date.now();
      pageErrors.length = 0;
      try {
        const detail = await within(LIMIT, run({ context }));
        check(pageErrors.length === 0, `uncaught page errors: ${pageErrors.join("; ")}`);
        log(`PASS ${name} (${Date.now() - started} ms)${detail ? ` — ${detail}` : ""}`);
      } catch (error) {
        failed++;
        log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await within(10_000, context.close()).catch((error) => log(`closing: ${error.message}`));
      }
    }
  } finally {
    await within(10_000, browser.close()).catch((error) => log(`closing: ${error.message}`));
    await stop(server);
  }
  log(failed === 0 ? "all checks passed" : `${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
