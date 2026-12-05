// Speech recognition (S4.7) in a real browser:
// - models (a tiny test model served by the test, no network): consent first ("Not now" fetches
//   nothing), download with progress into OPFS, a file that does not match its hash refused with
//   nothing kept, a download cancelled half way with nothing kept, removal;
// - transcription (whisper-base from test-media/models, served by the dev server: run
//   `node scripts/fetch-ai-models.mjs` and `node scripts/make-speech-media.mjs` first): words and
//   their word error rate, the same media again from the analysis cache, a range from the cache,
//   and a cancelled transcription keeping nothing;
// - the transcription window in the editor on an imported recording, in dark and light.
// Every wait is for a condition. Screenshots go to test-results/ai-e2e/.
//
//   pnpm test:ai                      installed Edge
//   pnpm test:ai --browser chrome     installed Chrome
//   pnpm test:ai --only models        scenarios whose name contains "models"
//   PORT=5441 pnpm test:ai            on another port (5441 by default)

/* global aiLab, mediaLab -- the labs' test hooks, used inside page.evaluate() */

import { execSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const only = arg("only", null);
const PORT = Number(process.env.PORT ?? 5441);
const BASE = `http://localhost:${PORT}`;
const root = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(root, "test-results", "ai-e2e");
const FS = `${BASE}/@fs/${root.replace(/\\/g, "/").replace(/\/$/, "")}`;
const LOCAL_MODELS = `${FS}/test-media/models/`;
const SPEECH = join(root, "test-media", "speech");
const FAKE_SOURCE = "https://models.test/";

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const up = () =>
  fetch(`${BASE}/`).then(
    () => true,
    () => false,
  );

let running = null;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(
    signal,
    () => void (running ? stop(running) : Promise.resolve()).then(() => process.exit(130)),
  );

async function startServer() {
  if (await up())
    throw new Error(`Port ${PORT} is already in use, probably by a server from an earlier run.`);
  const server = spawn(`pnpm --filter @renderly/editor exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await up()) return server;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The dev server did not start");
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
const pageErrors = [];
function check(condition, message) {
  if (!condition) throw new Failure(message);
}

function watch(page) {
  page.on("pageerror", (error) => {
    log("page error:", error.message);
    pageErrors.push(error.message);
  });
  return page;
}

const setTheme = (page, theme) =>
  page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);

async function shots(page, target, name) {
  for (const theme of ["dark", "light"]) {
    await setTheme(page, theme);
    await target.screenshot({ path: join(OUT, `${name}-${theme}.png`) });
  }
  await setTheme(page, "dark");
}

// --- word error rate ---

/** Words for scoring: lower case, letters, marks and digits only (any script). */
export const normalise = (text) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

/** Word error rate (substitutions, deletions and insertions over reference words), 0 to 1+. */
export function wer(reference, heard) {
  const ref = normalise(reference);
  const hyp = normalise(heard);
  let previous = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const row = [i];
    for (let j = 1; j <= hyp.length; j++)
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1),
      );
    previous = row;
  }
  return { rate: previous[hyp.length] / Math.max(1, ref.length), words: ref.length };
}

// --- test models: a few small files, served by the test ---

function fakeModel(id, sizes) {
  const files = sizes.map((size, i) => {
    const bytes = Buffer.alloc(size);
    for (let k = 0; k < size; k++) bytes[k] = (k * 31 + i * 7 + id.length) & 255;
    return { path: i === 0 ? "config.json" : `weights-${i}.bin`, bytes };
  });
  return {
    entry: {
      id,
      name: `Test model ${id.split(".").pop()}`,
      repo: `test/${id}`,
      revision: "0123456789abcdef0123456789abcdef01234567",
      licence: "MIT",
      licenceUrl: "https://models.test/licence",
      dtype: {},
      files: files.map((f) => ({
        path: f.path,
        size: f.bytes.length,
        sha256: createHash("sha256").update(f.bytes).digest("hex"),
      })),
    },
    files: new Map(files.map((f) => [f.path, f.bytes])),
  };
}

const FAKES = {
  tiny: fakeModel("test.tiny", [200, 300_000, 700_000]),
  slow: fakeModel("test.slow", [200, ...Array(12).fill(400_000)]),
  bad: fakeModel("test.bad", [200, 500_000]),
};

/** Serves the test models at FAKE_SOURCE: `slow` one file every 300 ms, `bad` with a changed byte. */
async function serveFakes(context, requests) {
  await context.route(`${FAKE_SOURCE}**`, async (route) => {
    const url = new URL(route.request().url());
    requests.push(url.pathname);
    const match = url.pathname.match(/^\/test\/([^/]+)\/resolve\/[^/]+\/(.+)$/);
    const fake = Object.values(FAKES).find((f) => f.entry.id === match?.[1]);
    let body = fake?.files.get(match?.[2] ?? "");
    if (!body) return route.fulfill({ status: 404, body: "" });
    if (fake === FAKES.slow) await new Promise((resolve) => setTimeout(resolve, 300));
    if (fake === FAKES.bad && match[2] !== "config.json") {
      body = Buffer.from(body);
      body[1000] ^= 1;
    }
    await route.fulfill({
      status: 200,
      body,
      headers: {
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
        "content-type": "application/octet-stream",
      },
    });
  });
}

/** What the model store holds for a model: its files, by path under ai-models/<id>/. */
const storeFiles = (page, id) =>
  page.evaluate(async (id) => {
    const out = [];
    const root = await navigator.storage.getDirectory();
    let dir;
    try {
      dir = await (await root.getDirectoryHandle("ai-models")).getDirectoryHandle(id);
    } catch {
      return out;
    }
    const walk = async (d, prefix) => {
      for await (const entry of d.values())
        if (entry.kind === "directory") await walk(entry, `${prefix}${entry.name}/`);
        else out.push(`${prefix}${entry.name}`);
    };
    await walk(dir, "");
    return out;
  }, id);

async function openLab(context, path = "/ai-lab.html") {
  const page = watch(await context.newPage());
  await page.goto(`${BASE}${path}`);
  return page;
}

/** A project (made in the media lab) open in the editor, with `wav` imported when given. */
async function editorWith(context, wav) {
  const lab = await openLab(context, "/media-lab.html");
  await until(lab, () => window.labReadyAt !== undefined, null, { timeout: 60_000 });
  const folder = await lab.evaluate(
    async ({ url, name }) => {
      if (url) {
        const outside = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle("outside", { create: true });
        const writable = await (
          await outside.getFileHandle(name, { create: true })
        ).createWritable();
        await (await fetch(url)).body.pipeTo(writable);
      }
      const folder = await mediaLab.createProject("Speech");
      await mediaLab.open(folder);
      if (url) await mediaLab.importOutside([name]);
      await mediaLab.close();
      return folder;
    },
    { url: wav ? `${FS}/test-media/speech/${wav}` : null, name: wav },
  );
  await lab.close();
  const page = watch(await context.newPage());
  await page.goto(`${BASE}/#/project/browser/${folder}`);
  await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
    timeout: 30_000,
  });
  await until(page, () => !window.renderlyTimeline["options"].readOnly(), null, {
    timeout: 10_000,
  });
  return page;
}

const modelRow = (page, id) => page.locator(`.r-model[data-model="${id}"]`);
async function waitState(page, id, state, timeout = 30_000) {
  await until(
    page,
    ({ id, state }) =>
      document.querySelector(`.r-model[data-model="${id}"] .r-model__state`)?.dataset.state ===
      state,
    { id, state },
    { timeout },
  );
}

// --- scenarios ---

const scenarios = {
  async "models: consent, download, a bad copy refused, cancel, removal"({ context }) {
    const requests = [];
    await serveFakes(context, requests);
    await context.addInitScript(
      ({ models, source }) => {
        window.__renderlyTestModels = models;
        localStorage.setItem("renderly:ai:v1", JSON.stringify({ version: 1, source }));
      },
      { models: Object.values(FAKES).map((f) => f.entry), source: FAKE_SOURCE },
    );
    const page = await editorWith(context, null);
    await page.getByRole("button", { name: "Speech models" }).click();
    const dialog = page.getByRole("dialog", { name: "Speech models" });
    await dialog.waitFor();
    await waitState(page, "test.tiny", "absent");

    // Consent: the dialog names the size, the licence and the source; "Not now" fetches nothing.
    await modelRow(page, "test.tiny")
      .getByRole("button", { name: /Download/ })
      .click();
    const consent = page.getByRole("dialog", { name: "Download Test model tiny?" });
    const confirm = (name) =>
      page
        .getByRole("dialog", { name: `Download ${name}?` })
        .getByRole("button", { name: "Download", exact: true })
        .click();
    await consent.waitFor();
    const text = await consent.innerText();
    check(/1\.0 MB/.test(text), `consent names the size: ${text}`);
    check(/MIT licence/.test(text) && /models\.test/.test(text), `consent: ${text}`);
    await shots(page, consent, "consent");
    await consent.getByRole("button", { name: "Not now" }).click();
    await consent.waitFor({ state: "hidden" });
    check(requests.length === 0, `"Not now" fetched ${requests.length} files`);
    check((await storeFiles(page, "test.tiny")).length === 0, "nothing stored before consent");

    // Agreed: downloaded, checked and marked complete.
    await modelRow(page, "test.tiny")
      .getByRole("button", { name: /Download/ })
      .click();
    await consent.waitFor();
    await consent.getByRole("button", { name: "Download", exact: true }).click();
    await waitState(page, "test.tiny", "installed");
    const stored = await storeFiles(page, "test.tiny");
    check(
      stored.length === 4 && stored.some((f) => f.endsWith("/complete.json")),
      `stored ${stored.join(", ")}`,
    );
    check(requests.length === 3, `${requests.length} requests for 3 files`);
    await shots(page, dialog, "models");

    // A file that is not the reviewed copy: refused, nothing kept.
    await modelRow(page, "test.bad")
      .getByRole("button", { name: /Download/ })
      .click();
    await confirm("Test model bad");
    await page
      .getByText(/Test model bad could not be downloaded: .*not the reviewed copy/)
      .waitFor();
    await waitState(page, "test.bad", "absent");
    const bad = await storeFiles(page, "test.bad");
    check(bad.length === 0, `a bad copy left ${bad.join(", ")}`);

    // Cancelled half way: progress shown, then nothing kept.
    await modelRow(page, "test.slow")
      .getByRole("button", { name: /Download/ })
      .click();
    await confirm("Test model slow");
    await waitState(page, "test.slow", "downloading");
    await until(
      page,
      () =>
        Number(
          document
            .querySelector('.r-model[data-model="test.slow"] [role="progressbar"]')
            ?.getAttribute("aria-valuenow") ?? 0,
        ) >= 20,
      null,
      { timeout: 30_000 },
    );
    await modelRow(page, "test.slow").getByRole("button", { name: "Cancel download" }).click();
    await waitState(page, "test.slow", "absent");
    const slow = await storeFiles(page, "test.slow");
    check(slow.length === 0, `a cancelled download left ${slow.join(", ")}`);
    const slowRequests = requests.filter((r) => r.includes("test.slow")).length;
    check(slowRequests < 13, `cancel stopped the download (${slowRequests} of 13 files fetched)`);

    // Removal.
    await modelRow(page, "test.tiny").getByRole("button", { name: "Remove" }).click();
    await waitState(page, "test.tiny", "absent");
    check((await storeFiles(page, "test.tiny")).length === 0, "a removed model left files");

    // With no model downloaded, "Generate captions" offers the default model through consent.
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.evaluate(() => window.renderlyActions.run("ai.generateCaptions"));
    const generate = page.getByRole("dialog", { name: "Generate captions" });
    await generate.waitFor();
    check(
      await generate.getByRole("button", { name: "Generate", exact: true }).isDisabled(),
      "Generate is off without a model",
    );
    await shots(page, generate, "generate-no-model");
    await generate.getByRole("button", { name: "Download Whisper large v3 turbo" }).click();
    const offer = page.getByRole("dialog", { name: "Download Whisper large v3 turbo?" });
    await offer.waitFor();
    await offer.getByRole("button", { name: "Not now" }).click();
    await offer.waitFor({ state: "hidden" });
    await generate.getByRole("button", { name: "Close" }).click();
    return `consent fetched nothing; 3 files checked; bad copy refused; cancel after ${slowRequests} of 13 files; removed`;
  },

  async "transcribe: words, cache hit, range, cancel"({ context }) {
    const page = await openLab(context);
    await until(page, () => window.aiLabReady === true, null, { timeout: 120_000 });
    page.setDefaultTimeout(1_200_000);
    await page.evaluate((source) => aiLab.reset({ source }), LOCAL_MODELS);
    await page.evaluate(() => aiLab.refresh());
    const download = await page.evaluate(() => aiLab.download("whisper-base"));
    check(download.result.ok, `download: ${JSON.stringify(download.result)}`);
    await page.evaluate(
      (url) => aiLab.stage(url, "en-short.wav"),
      `${FS}/test-media/speech/en-short.wav`,
    );
    await page.evaluate(
      (url) => aiLab.stage(url, "en-talk.wav"),
      `${FS}/test-media/speech/en-talk.wav`,
    );
    const webgpu = await page.evaluate(() => aiLab.webgpu());

    const first = await page.evaluate(() =>
      aiLab.transcribe({ name: "en-short.wav", model: "whisper-base", language: "auto" }),
    );
    check(first.result.words, `transcription failed: ${JSON.stringify(first.result)}`);
    const heard = first.result.words.map((w) => w.text).join(" ");
    const score = wer(readFileSync(join(SPEECH, "en-short.txt"), "utf8"), heard);
    check(first.result.language === "en", `language ${first.result.language}`);
    check(score.rate < 0.15, `word error rate ${(score.rate * 100).toFixed(1)}%`);
    const ordered = first.result.words.every(
      (w, i, all) => w.end >= w.start && (i === 0 || w.start >= all[i - 1].start),
    );
    check(ordered, "word times run forward");
    check(
      first.result.words.every((w) => w.confidence >= 0 && w.confidence <= 1),
      "confidences are 0 to 1",
    );
    const progressed = first.progress.length > 2 && first.progress.at(-1) > 59;
    check(progressed, `progress ${first.progress.join(", ")}`);

    const again = await page.evaluate(() =>
      aiLab.transcribe({ name: "en-short.wav", model: "whisper-base", language: "auto" }),
    );
    check(again.result.cached === true, "the second run is from the cache");
    check(again.ms < 100, `the cache answered in ${again.ms.toFixed(1)} ms`);
    check(
      JSON.stringify(again.result.words) === JSON.stringify(first.result.words),
      "the cache gives the same words",
    );
    const SECOND = 705_600_000;
    const range = await page.evaluate(
      (r) => aiLab.transcribe({ name: "en-short.wav", model: "whisper-base", range: r }),
      { start: 10 * SECOND, end: 20 * SECOND },
    );
    check(
      range.result.cached &&
        range.result.words.length > 10 &&
        range.result.words.every((w) => w.start >= 10 * SECOND && w.start < 20 * SECOND),
      "a range is answered from the whole file's transcript",
    );

    // Cancelled half way: nothing kept, the model is free again, and it still works after.
    const before = await page.evaluate(() => aiLab.cacheFiles());
    const cancelled = await page.evaluate(() =>
      aiLab.transcribe({
        name: "en-talk.wav",
        model: "whisper-base",
        language: "en",
        cancelAfterSeconds: 40,
      }),
    );
    check(
      cancelled.result.ok === false && cancelled.result.reason === "cancelled",
      `cancel: ${JSON.stringify(cancelled.result)}`,
    );
    const after = await page.evaluate(() => aiLab.cacheFiles());
    check(
      JSON.stringify(after) === JSON.stringify(before),
      `a cancelled job kept files: ${after.filter((f) => !before.includes(f)).join(", ")}`,
    );
    const models = await page.evaluate(() => aiLab.refresh());
    check(
      models.every((m) => m.inUse === 0),
      "no model in use after the cancel",
    );
    const third = await page.evaluate(() =>
      aiLab.transcribe({
        name: "en-short.wav",
        model: "whisper-base",
        language: "en",
        cache: false,
      }),
    );
    check(third.result.words?.length > 100, "a transcription after the cancel works");
    return `${webgpu ? "WebGPU" : "WASM"}: ${first.result.words.length} words in ${(first.ms / 1000).toFixed(1)} s, WER ${(score.rate * 100).toFixed(1)}%, cache ${again.ms.toFixed(1)} ms, cancelled after 40 s of 655 with no new cache file (${after.length} before and after)`;
  },

  async "transcribe window: in the editor, in dark and light"({ context }) {
    // The model from the previous scenario is in another context: download it here.
    const lab = await openLab(context);
    await until(lab, () => window.aiLabReady === true, null, { timeout: 120_000 });
    await lab.evaluate((source) => aiLab.reset({ source }), LOCAL_MODELS);
    await lab.evaluate(() => aiLab.refresh());
    const download = await lab.evaluate(() => aiLab.download("whisper-base"));
    check(download.result.ok, `download: ${JSON.stringify(download.result)}`);
    await lab.close();
    const page = await editorWith(context, "en-short.wav");
    page.setDefaultTimeout(300_000);
    await page.getByRole("button", { name: /More actions for en-short/ }).click();
    await page.getByRole("menuitem", { name: "Transcribe speech" }).click();
    const dialog = page.getByRole("dialog", { name: "Transcribe speech" });
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Transcribe", exact: true }).click();
    const result = dialog.locator("[data-words]");
    await result.waitFor({ timeout: 300_000 });
    const words = Number(await result.getAttribute("data-words"));
    check(words > 150, `${words} words shown`);
    check(
      (await dialog.getByRole("list", { name: "Words heard" }).getByRole("listitem").count()) ===
        words,
      "every word is listed",
    );
    await shots(page, dialog, "transcribe");
    await dialog.getByRole("button", { name: "Transcribe", exact: true }).click();
    await dialog.getByText("From the analysis cache").waitFor();
    return `${words} words, again from the cache`;
  },

  async "generate captions: two clips in one step, timing, follow, undo, cancel, cache"({
    context,
  }) {
    const S = 705_600_000;
    // The model, and the whole recording heard at speed 1 in the lab: the known timing the
    // captions are compared with.
    const lab = await openLab(context);
    await until(lab, () => window.aiLabReady === true, null, { timeout: 120_000 });
    lab.setDefaultTimeout(600_000);
    await lab.evaluate((source) => aiLab.reset({ source }), LOCAL_MODELS);
    await lab.evaluate(() => aiLab.refresh());
    const download = await lab.evaluate(() => aiLab.download("whisper-base"));
    check(download.result.ok, `download: ${JSON.stringify(download.result)}`);
    await lab.evaluate(
      (url) => aiLab.stage(url, "en-short.wav"),
      `${FS}/test-media/speech/en-short.wav`,
    );
    const reference = await lab.evaluate(() =>
      aiLab.transcribe({
        name: "en-short.wav",
        model: "whisper-base",
        language: "en",
        cache: false,
      }),
    );
    check(reference.result.words?.length > 100, "the reference transcription worked");
    const device = reference.result.device;
    await lab.close();

    // Two clips on one sound track: a (media 2-25 s at 0 s, trimmed) and b (media 25-58 s at
    // 1.5×, so 22 s long, at 24 s).
    const page = await editorWith(context, "en-short.wav");
    page.setDefaultTimeout(300_000);
    const A = "ca00000000000000";
    const B = "cb00000000000000";
    await page.evaluate(
      ({ A, B, S }) => {
        const options = window.renderlyTimeline["options"];
        const store = options.store;
        const sequence = window.renderlyTimeline.sequence.id;
        const media = store.project.media[0].id;
        const run = (type, payload) => {
          const result = store.dispatch({ type, payload });
          if (!result.ok) throw new Error(`${type}: ${JSON.stringify(result.error)}`);
        };
        run("track.add", { sequence, id: "tsp0000000000000", kind: "audio" });
        run("clip.add", {
          track: "tsp0000000000000",
          clips: [
            { id: A, media, start: 0, duration: 23 * S, in: 2 * S },
            { id: B, media, start: 24 * S, duration: 33 * S, in: 25 * S },
          ],
        });
        run("clip.speed", { clips: [B], speed: 1.5 });
        options.view.set({ selection: [A, B] });
      },
      { A, B, S },
    );
    const snapshot = () =>
      page.evaluate(() => {
        const store = window.renderlyTimeline["options"].store;
        return {
          json: JSON.stringify({ ...store.project, revision: 0 }),
          undo: store.undoLabels.length,
          label: store.undoLabels[0],
        };
      });
    const captionClips = () =>
      page.evaluate(() => {
        const store = window.renderlyTimeline["options"].store;
        const tracks = store.project.sequences[0].tracks;
        const all = tracks.flatMap((t) => t.clips);
        const group = (c) => c.components.find((k) => k.type === "link")?.group;
        return tracks
          .filter((t) => t.captions)
          .flatMap((t) =>
            t.clips.map((c) => ({
              track: t.id,
              source: all.find((s) => s.id !== c.id && group(s) && group(s) === group(c))?.id,
              start: c.start,
              in: c.in,
              duration: c.duration,
              speed: c.speed,
              words: c.components.find((k) => k.type === "captions").words,
            })),
          );
      });

    await page.getByRole("tab", { name: "Captions" }).click();
    const dialog = page.getByRole("dialog", { name: "Generate captions" });
    const open = async () => {
      await page
        .locator(".captions__toolbar")
        .getByRole("button", { name: "Generate captions" })
        .click();
      await dialog.waitFor();
      await until(page, () => document.querySelector("[data-sources]")?.dataset.sources === "2");
      // English, from the language list.
      await dialog.getByRole("combobox", { name: "Language" }).click();
      await page.getByRole("option", { name: "English", exact: true }).click();
    };
    // Cancels at three points: during the first clip, as the second starts (between clips), and
    // in the second clip's last window. Each leaves the project and its history as they were.
    const before = await snapshot();
    const cancels = [
      ["during the first clip", "Clip 1/2", 0],
      ["between the clips", "Clip 2/2", 0],
      ["in the last window", "Clip 2/2", 60],
    ];
    const cancelledAt = [];
    for (const [where, clip, min] of cancels) {
      await open();
      await dialog.getByRole("button", { name: "Generate", exact: true }).click();
      await dialog.getByRole("button", { name: "Cancel" }).waitFor();
      // Polled every 10 ms in the page: the point is reached, or the job ended first.
      const seen = await (
        await page.waitForFunction(
          ({ clip, min }) => {
            const box = [...document.querySelectorAll("dialog[open]")].find((d) =>
              d.textContent.includes("Generate captions"),
            );
            const running = [...(box?.querySelectorAll("button") ?? [])].some((b) =>
              b.textContent?.trim().endsWith("Cancel"),
            );
            const text = box?.querySelector(".r-job__detail")?.textContent ?? "";
            const percent = Number(
              box?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ?? 0,
            );
            if (!running) return { ended: true, text, percent };
            return text.includes(clip) && percent >= min ? { ended: false, text, percent } : null;
          },
          { clip, min },
          { polling: 10, timeout: 300_000 },
        )
      ).jsonValue();
      check(!seen.ended, `the job ended before the point ${where}`);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await dialog.getByText("Cancelled. No captions were added.").waitFor();
      const after = await snapshot();
      check(after.json === before.json, `a cancel ${where} changed the project`);
      check(after.undo === before.undo, `a cancel ${where} added an undo step`);
      cancelledAt.push(`${where} (${seen.percent}%)`);
      await dialog.getByRole("button", { name: "Close" }).click();
      await dialog.waitFor({ state: "hidden" });
    }

    // The real run: one undo step, the Captions tab shows the pages.
    await open();
    let started = Date.now();
    await dialog.getByRole("button", { name: "Generate", exact: true }).click();
    await dialog.waitFor({ state: "hidden", timeout: 600_000 });
    const firstMs = Date.now() - started;
    const done = await snapshot();
    check(done.undo === before.undo + 1, `${done.undo - before.undo} undo steps`);
    check(done.label === "Generate captions for 2 clips", `undo label ${done.label}`);
    const first = await captionClips();
    check(first.length === 2, `${first.length} caption clips`);
    check(new Set(first.map((c) => c.track)).size === 1, "one caption track for one sound track");
    await until(page, () => document.querySelectorAll(".captions__row").length > 5);
    check(
      (await page.getByRole("tab", { name: "Captions" }).getAttribute("aria-selected")) === "true",
      "the Captions tab shows",
    );

    // Timing: every caption word against the same word in the whole-file reference, at the
    // timeline time each clip puts it (start + (media - in) / speed).
    const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
    const ref = reference.result.words.map((w) => ({ text: norm(w.text), start: w.start }));
    const errors = [];
    let unmatched = 0;
    for (const clip of first) {
      const source =
        clip.source === A
          ? { start: 0, in: 2 * S, speed: 1 }
          : { start: 24 * S, in: 25 * S, speed: 1.5 };
      check(
        clip.start === source.start && clip.in === source.in && clip.speed === source.speed,
        `caption clip of ${clip.source} shares its time base`,
      );
      for (const word of clip.words) {
        const at = clip.start + (word.start - clip.in) / clip.speed;
        const candidates = ref.filter((r) => r.text === norm(word.text));
        if (candidates.length === 0) {
          unmatched++;
          continue;
        }
        const best = candidates.reduce((a, b) =>
          Math.abs(b.start - word.start) < Math.abs(a.start - word.start) ? b : a,
        );
        const expected = source.start + (best.start - source.in) / source.speed;
        errors.push(Math.abs(at - expected) / S);
      }
    }
    errors.sort((a, b) => a - b);
    const median = errors[Math.floor(errors.length / 2)];
    const p90 = errors[Math.floor(errors.length * 0.9)];
    const words = first.reduce((n, c) => n + c.words.length, 0);
    check(words > 80, `${words} caption words`);
    check(unmatched / words < 0.15, `${unmatched} of ${words} words not in the reference`);
    // Tolerance: a range is heard in other 30-second windows than the whole file, and Whisper's
    // word times (cross-attention alignment on 20 ms frames) then move by a few frames; at 1.5×
    // a media error shows two thirds as large on the timeline. 0.1 s median, 0.3 s for 90%.
    check(median <= 0.1 && p90 <= 0.3, `timing error median ${median} s, p90 ${p90} s`);

    // Captions follow their clips.
    await page.evaluate(
      ({ A, B, S }) => {
        const store = window.renderlyTimeline["options"].store;
        for (const command of [
          { type: "clip.move", payload: { clips: [B], delta: 2 * S } },
          { type: "clip.trim", payload: { clips: [A], edge: "end", delta: -5 * S } },
        ]) {
          const result = store.dispatch(command);
          if (!result.ok) throw new Error(JSON.stringify(result.error));
        }
      },
      { A, B, S },
    );
    const moved = await captionClips();
    const capA = moved.find((c) => c.source === A);
    const capB = moved.find((c) => c.source === B);
    check(capB.start === 26 * S, `b's captions moved to ${capB.start / S} s`);
    check(
      capA.duration === 18 * S && capA.start === 0,
      `a's captions trimmed to ${capA.duration / S} s`,
    );

    // Undo: the move, the trim, then every caption in one step.
    await page.evaluate(() => {
      const store = window.renderlyTimeline["options"].store;
      store.undo();
      store.undo();
      store.undo();
    });
    const undone = await snapshot();
    check(undone.json === before.json, "undo removed every caption");

    // Again from the bin's menu: every transcript comes from the analysis cache.
    await page.getByRole("tab", { name: "Media" }).click();
    await page.getByRole("button", { name: /More actions for en-short/ }).click();
    await page.getByRole("menuitem", { name: "Generate captions" }).click();
    await dialog.waitFor();
    await until(page, () => document.querySelector("[data-sources]")?.dataset.sources === "2");
    check(
      (await dialog.getByRole("combobox", { name: "Caption" }).innerText()).includes(
        "The clips of en-short.wav",
      ),
      "the bin opens it for the item's clips",
    );
    await dialog.getByRole("combobox", { name: "Language" }).click();
    await page.getByRole("option", { name: "English", exact: true }).click();
    await shots(page, dialog, "generate-captions");
    started = Date.now();
    await dialog.getByRole("button", { name: "Generate", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const cachedMs = Date.now() - started;
    await page.getByText(/Captions added for 2 clips, from the analysis cache/).waitFor();
    const second = await captionClips();
    const wordsOf = (clips, source) =>
      JSON.stringify(clips.find((c) => c.source === source)?.words);
    check(
      wordsOf(second, A) === wordsOf(first, A) && wordsOf(second, B) === wordsOf(first, B),
      "the cached run gives the same captions",
    );
    await shots(page, page.locator(".captions"), "generated-captions");
    return `${device}: ${words} words on 2 clips; cancelled ${cancelledAt.join(", ")} with the project unchanged; first run ${(firstMs / 1000).toFixed(1)} s (clip a from the cache of a cancelled run), from the cache ${cachedMs} ms; timing error median ${(median * 1000).toFixed(0)} ms, p90 ${(p90 * 1000).toFixed(0)} ms, max ${(errors.at(-1) * 1000).toFixed(0)} ms (${unmatched} unmatched)`;
  },
};

async function main() {
  mkdirSync(OUT, { recursive: true });
  const haveModels = existsSync(join(root, "test-media", "models", "onnx-community"));
  const haveSpeech = existsSync(join(SPEECH, "en-short.wav"));
  log(`starting the dev server on ${PORT}; browser: ${channel}`);
  running = await startServer();
  const browser = await chromium.launch({ channel, headless: true });
  let failed = 0;
  try {
    for (const [name, run] of Object.entries(scenarios)) {
      if (only && !name.includes(only)) continue;
      if (
        (name.startsWith("transcribe") || name.startsWith("generate")) &&
        !(haveModels && haveSpeech)
      ) {
        log(
          `SKIP ${name}: run node scripts/fetch-ai-models.mjs and node scripts/make-speech-media.mjs first`,
        );
        continue;
      }
      const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
      const started = Date.now();
      pageErrors.length = 0;
      try {
        const detail = await run({ context });
        check(pageErrors.length === 0, `uncaught page errors: ${pageErrors.join("; ")}`);
        log(`PASS ${name} (${Date.now() - started} ms)${detail ? ` — ${detail}` : ""}`);
      } catch (error) {
        failed++;
        for (const [i, page] of context.pages().entries())
          await page.screenshot({ path: join(OUT, `failure-${i}.png`) }).catch(() => undefined);
        log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await stop(running);
    running = null;
  }
  log(failed === 0 ? "all checks passed" : `${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
