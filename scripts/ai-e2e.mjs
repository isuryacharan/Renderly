// Speech recognition (S4.7) in a real browser:
// - models (a tiny test model served by the test, no network): consent first ("Not now" fetches
//   nothing), download with progress into OPFS, a file that does not match its hash refused with
//   nothing kept, a download cancelled half way with nothing kept, removal;
// - transcription (whisper-base from test-media/models, served by the dev server: run
//   `node scripts/fetch-ai-models.mjs` and `node scripts/make-speech-media.mjs` first): words and
//   their word error rate, the same media again from the analysis cache, a range from the cache,
//   and a cancelled transcription keeping nothing;
// - a model too big for the browser's WebAssembly memory: the real failure in a 32-bit browser,
//   and in any browser the windows' plain words at 1,024 MB;
// - the transcription window in the editor on an imported recording, in dark and light.
// - editing by the transcript (S11.5): a recording transcribed from the Transcript tab, a sentence
//   deleted, undone and restored, the spoken word followed, filler words and silences reviewed.
// Every wait is for a condition. Screenshots go to test-results/ai-e2e/.
//
//   pnpm test:ai                      installed Edge
//   pnpm test:ai --browser chrome     installed Chrome
//   pnpm test:ai --only models        scenarios whose name contains "models"
//   PORT=5441 pnpm test:ai            on another port (5441 by default)
//   RENDERLY_TEST_MEDIA=<folder>      speech and models kept elsewhere (or --media; served on PORT + 1)

/* global aiLab, mediaLab -- the labs' test hooks, used inside page.evaluate() */

import { execSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { chooseTab } from "./tabs.mjs";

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
const mediaDir = arg("media", process.env.RENDERLY_TEST_MEDIA ?? null);
const MEDIA = mediaDir ?? join(root, "test-media");
const MEDIA_URL = mediaDir ? `http://localhost:${PORT + 1}` : `${FS}/test-media`;
const LOCAL_MODELS = `${MEDIA_URL}/models/`;
const SPEECH = join(MEDIA, "speech");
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

/** Serves the files of a folder outside the repository, which the dev server does not read. */
function serveMedia() {
  if (!mediaDir) return null;
  const server = createServer((request, response) => {
    const file = normalize(join(MEDIA, decodeURIComponent(new URL(request.url, BASE).pathname)));
    if (!file.startsWith(normalize(MEDIA)) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404, { "access-control-allow-origin": "*" }).end();
      return;
    }
    response.writeHead(200, {
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
      "content-length": statSync(file).size,
    });
    createReadStream(file).pipe(response);
  });
  server.listen(PORT + 1);
  return server;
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
  page.on("crash", () => log("page crashed:", page.url()));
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
    // Colours fade between themes: the picture is taken once they have.
    await page.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
          .map((a) => a.finished),
      ),
    );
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
    { url: wav ? `${MEDIA_URL}/speech/${wav}` : null, name: wav },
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

// --- the M4 exit (S4.8) ---

const FONT_DIR = join(root, ".cache", "fonts");
const M4_LANGUAGES = [
  {
    code: "ar",
    name: "Arabic",
    font: "NotoSansArabic.ttf",
    family: "Noto Sans Arabic",
    style: "builtin.captions/karaoke@1.0.0",
    script: /\p{Script=Arabic}/u,
  },
  {
    code: "hi",
    name: "Hindi",
    font: "NotoSansDevanagari.ttf",
    family: "Noto Sans Devanagari",
    style: "builtin.captions/word-pop@1.0.0",
    script: /\p{Script=Devanagari}/u,
  },
];
const m4Ready = () =>
  M4_LANGUAGES.every((l) => existsSync(join(SPEECH, `${l.code}-fleurs.wav`))) &&
  existsSync(join(MEDIA, "models/onnx-community/whisper-large-v3-turbo_timestamped")) &&
  ["NotoSans.ttf", ...M4_LANGUAGES.map((l) => l.font)].every((f) => existsSync(join(FONT_DIR, f)));

/** Picks `option` in the design system's select labelled `label` inside `scope`. */
async function choose(page, scope, label, option) {
  await scope.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Mean difference and share of pixels off by more than 3 steps, of two RGBA byte strings. */
function differ(a, b, mask = null) {
  let sum = 0;
  let off = 0;
  let n = 0;
  for (let p = 0; p < a.length / 4; p++) {
    if (mask && !mask[p]) continue;
    let worst = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a[p * 4 + c] - b[p * 4 + c]);
      sum += d;
      worst = Math.max(worst, d);
    }
    if (worst > 3) off++;
    n++;
  }
  return { mean: sum / Math.max(1, n * 3), outliers: off / Math.max(1, n), pixels: n };
}

/** One language of the M4 exit; a line for the log. */
async function m4Language(context, L) {
  const S = 705_600_000;
  // The video: a picture track and the speech, made in the media lab.
  const lab = await openLab(context, "/media-lab.html");
  await until(lab, () => window.labReadyAt !== undefined, null, { timeout: 60_000 });
  lab.setDefaultTimeout(300_000);
  const folder = await lab.evaluate(
    async ({ url, name, project }) => {
      await mediaLab.makeSpeechVideo(name, url);
      const folder = await mediaLab.createProject(project);
      await mediaLab.open(folder);
      await mediaLab.importOutside([name]);
      await mediaLab.close();
      return folder;
    },
    {
      url: `${MEDIA_URL}/speech/${L.code}-fleurs.wav`,
      name: `${L.code}.webm`,
      project: `M4 ${L.code}`,
    },
  );
  const page = watch(await context.newPage());
  page.setDefaultTimeout(300_000);
  await page.goto(`${BASE}/#/project/browser/${folder}`);
  await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
    timeout: 30_000,
  });
  await until(page, () => !window.renderlyTimeline["options"].readOnly(), null, {
    timeout: 10_000,
  });
  await until(page, () => window.renderlyViewer !== undefined && window.renderlyFonts, null, {
    timeout: 30_000,
  });

  // The fonts the captions use, in the project (the caption style names Geist, which ships with
  // the app; the words' script falls back to its Noto family).
  await page.evaluate(() => window.renderlyFonts.ready());
  for (const name of ["NotoSans.ttf", L.font]) {
    const data = readFileSync(join(FONT_DIR, name)).toString("base64");
    const problem = await page.evaluate(
      async ([name, data]) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const result = await window.renderlyFonts.addLocalFile(new File([bytes], name));
        return result.ok ? null : result.reason;
      },
      [name, data],
    );
    check(problem === null, `adding ${name}: ${problem}`);
  }

  // The video on V1, whole.
  const CLIP = "cm4c000000000000";
  await page.evaluate(
    ({ CLIP, S }) => {
      const options = window.renderlyTimeline["options"];
      const store = options.store;
      const sequence = window.renderlyTimeline.sequence;
      const media = store.project.media[0];
      const frame = (S * sequence.fps[1]) / sequence.fps[0];
      const run = (type, payload) => {
        const result = store.dispatch({ type, payload });
        if (!result.ok) throw new Error(`${type}: ${JSON.stringify(result.error)}`);
      };
      run("track.add", { sequence: sequence.id, id: "tm4v000000000000", kind: "video" });
      run("clip.add", {
        track: "tm4v000000000000",
        clips: [
          {
            id: CLIP,
            media: media.id,
            start: 0,
            duration: Math.floor(media.duration / frame) * frame,
          },
        ],
      });
      options.view.set({ selection: [CLIP] });
    },
    { CLIP, S },
  );

  // Auto-captions on device, in the language asked for.
  await chooseTab(page, "Library contents", "Captions");
  await page
    .locator(".captions__toolbar")
    .getByRole("button", { name: "Generate captions" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Generate captions" });
  await dialog.waitFor();
  await until(page, () => document.querySelector("[data-sources]")?.dataset.sources === "1");
  await choose(page, dialog, "Language", L.name);
  const started = Date.now();
  await dialog.getByRole("button", { name: "Generate", exact: true }).click();
  // Say what the dialog shows while it works, so a run that never ends says where it stopped.
  let lastSaid = "";
  for (;;) {
    try {
      await dialog.waitFor({ state: "hidden", timeout: 30_000 });
      break;
    } catch (error) {
      if (Date.now() - started > 900_000) throw error;
      const now = (await dialog.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
      if (now !== lastSaid) log(`  ${L.name}: ${now}`);
      lastSaid = now;
      const failed = /could not be generated[^.]*\.?[^.]*/.exec(now);
      check(!failed, `${L.name}: ${failed?.[0]}`);
    }
  }
  const heardMs = Date.now() - started;
  const caption = await page.evaluate(() => {
    const tracks = window.renderlyTimeline.sequence.tracks;
    const clip = tracks.filter((t) => t.captions).flatMap((t) => t.clips)[0];
    return clip
      ? {
          id: clip.id,
          start: clip.start,
          in: clip.in,
          speed: clip.speed,
          words: clip.components.find((c) => c.type === "captions").words,
        }
      : null;
  });
  check(caption && caption.words.length > 20, `${caption?.words.length ?? 0} caption words`);
  const heard = caption.words.map((w) => w.text).join(" ");
  const reference = readFileSync(join(SPEECH, `${L.code}-fleurs.txt`), "utf8");
  const rate = wer(reference, heard).rate;
  const inScript = caption.words.filter((w) => L.script.test(w.text)).length / caption.words.length;
  check(rate < 0.5, `${L.name} word error rate ${(rate * 100).toFixed(1)}%`);
  check(inScript > 0.9, `${(inScript * 100).toFixed(0)}% of the words in ${L.name} script`);

  // A time inside the second word of the first page, on the sequence's frame grid.
  const t = await page.evaluate(
    ({ caption, S }) => {
      const sequence = window.renderlyTimeline.sequence;
      const frame = (S * sequence.fps[1]) / sequence.fps[0];
      const word = caption.words[1];
      const at = (s) => caption.start + (s - caption.in) / caption.speed;
      return Math.round((at(word.start) + 0.6 * (at(word.end) - at(word.start))) / frame) * frame;
    },
    { caption, S },
  );
  // Frames stay in the page (a 1080p frame is 8 MB); `kept` names them.
  const keep = (name, how, at = t) =>
    page.evaluate(
      async ({ name, how, at }) => {
        await window.renderlyViewer.settled();
        window.m4Frames ??= {};
        window.m4Frames[name] =
          how === "export"
            ? await window.renderlyExports.exportPixels(at)
            : await window.renderlyViewer.preview.readFrame(at);
        return name;
      },
      { name, how, at },
    );
  const compareKept = (a, b) =>
    page.evaluate(
      ({ a, b }) => {
        const x = window.m4Frames[a];
        const y = window.m4Frames[b];
        if (x.length !== y.length) return { max: Infinity, outliers: 1, mean: Infinity };
        let max = 0;
        let off = 0;
        let sum = 0;
        for (let p = 0; p < x.length / 4; p++) {
          let worst = 0;
          for (let c = 0; c < 4; c++)
            worst = Math.max(worst, Math.abs(x[p * 4 + c] - y[p * 4 + c]));
          max = Math.max(max, worst);
          sum += worst;
          if (worst > 3) off++;
        }
        return { max, outliers: off / (x.length / 4), mean: sum / (x.length / 4) };
      },
      { a, b },
    );
  const history = () =>
    page.evaluate(() => {
      const store = window.renderlyTimeline["options"].store;
      return {
        revision: store.project.revision,
        undo: store.undoLabels.length,
        label: store.undoLabels[0],
      };
    });

  // The frame without the captions (their track hidden for a moment), then the caption in the
  // default style once it is on screen and stable (the renderer lays it out when its fonts are
  // ready: wait for that, never for a fixed time).
  const unhidden = await history();
  await page.evaluate(() => {
    const store = window.renderlyTimeline["options"].store;
    const track = window.renderlyTimeline.sequence.tracks.find((t) => t.captions);
    store.dispatch({ type: "track.set", payload: { tracks: [track.id], hidden: true } });
  });
  await keep("bare", "preview");
  await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
  check((await history()).undo === unhidden.undo, "hiding the caption track was undone");
  /** Reads `name` until it differs from `from` and two reads in a row agree (up to 60 s). */
  const settledKeep = async (name, how, from = "bare") => {
    const started = Date.now();
    let last = null;
    while (Date.now() - started < 60_000) {
      await keep(name, how);
      const off = await compareKept(from, name);
      if (off.mean > 0.01 && last && (await compareKept(name, `${name} last`)).max === 0)
        return off;
      last = off;
      await page.evaluate(
        (name) => (window.m4Frames[`${name} last`] = window.m4Frames[name]),
        name,
      );
    }
    return last;
  };
  const shown = await settledKeep("default", "preview");
  check(shown.mean > 0.01, `no caption on screen at ${t / S} s: ${JSON.stringify(shown)}`);
  const shownExport = await settledKeep("default export", "export");
  check(
    shownExport.mean > 0.01,
    `no caption in the exported frame at ${t / S} s: ${JSON.stringify(shownExport)}`,
  );

  // The style picker's hover preview: the picture changes, the project and the export do not.
  const before = await history();
  const tile = page.locator(`.captions__style-tiles [data-style="${L.style}"]`);
  await tile.hover();
  await until(page, (key) => window.renderlyViewer.previewingCaptionStyle?.key === key, L.style);
  await page.evaluate(() => window.renderlyViewer.settled());
  let hovered = null;
  for (let i = 0; i < 50 && !(hovered?.mean > 0.01); i++) {
    await keep("hovered", "preview");
    hovered = await compareKept("default", "hovered");
  }
  check(hovered.mean > 0.01, `the hover preview changes the picture (${JSON.stringify(hovered)})`);
  await keep("hover export", "export");
  const hoverExport = await compareKept("default export", "hover export");
  check(hoverExport.max === 0, `the export ignores the hover: ${JSON.stringify(hoverExport)}`);
  const during = await history();
  check(
    during.revision === before.revision && during.undo === before.undo,
    "the hover changed the project",
  );
  await page.mouse.move(2, 2);
  await until(page, () => window.renderlyViewer.previewingCaptionStyle === null);

  // A click applies it: one undo step.
  await tile.click();
  await until(
    page,
    ({ CLIP, key }) => {
      const clip = window.renderlyTimeline.sequence.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.captions !== undefined || c.components.some((k) => k.type === "captions"));
      const ref = clip?.components.find((k) => k.type === "captionStyle");
      void CLIP;
      return ref && `${ref.pack}/${ref.item}@${ref.version}` === key;
    },
    { CLIP, key: L.style },
  );
  const applied = await history();
  check(applied.undo === before.undo + 1, `${applied.undo - before.undo} undo steps`);
  check(applied.label === "Set the caption style", `undo label ${applied.label}`);
  await shots(page, page.locator(".captions"), `m4-${L.code}-captions-tab`);

  // Preview equals export (the golden tolerance: 3 steps, all but 0.2% of pixels), and the frame
  // is the same after showing another time (a pure function of time).
  await keep("styled", "preview");
  await keep("styled export", "export");
  const parity = await compareKept("styled", "styled export");
  check(
    parity.max <= 3 || parity.outliers <= 0.002,
    `preview and export: ${JSON.stringify(parity)}`,
  );
  await keep("elsewhere", "preview", t + 2 * S);
  await keep("styled again", "preview");
  const again = await compareKept("styled", "styled again");
  check(again.max === 0, `the frame differs after showing another time: ${JSON.stringify(again)}`);
  const styleChange = await compareKept("default", "styled");
  check(styleChange.mean > 0.01, "the style changes the picture");

  // Export with both subtitle files next to the video.
  await page.keyboard.press("Control+E");
  const exportDialog = page.getByRole("dialog", { name: "Export" });
  await exportDialog.waitFor({ timeout: 5000 });
  await choose(page, exportDialog, "Subtitle file", "SRT and WebVTT next to the video");
  await until(page, () => {
    const b = [...document.querySelectorAll("dialog[open] button")].find((x) =>
      x.textContent?.includes("Export…"),
    );
    return b && !b.disabled;
  });
  await shots(page, exportDialog, `m4-${L.code}-export-dialog`);
  await exportDialog.getByRole("button", { name: "Export…" }).click();
  await until(page, () => window.renderlyExports.jobs.list().length > 0);
  await until(
    page,
    () => ["done", "failed", "cancelled"].includes(window.renderlyExports.jobs.list()[0].state),
    null,
    { timeout: 600_000 },
  );
  const job = await page.evaluate(() =>
    JSON.parse(JSON.stringify(window.renderlyExports.jobs.list()[0])),
  );
  check(job.state === "done", `export ended ${job.state}: ${JSON.stringify(job.result)}`);
  const saved = await page.evaluate(() => window.savedFiles ?? []);
  const video = saved.find((n) => /\.mp4$/i.test(n));
  const srt = saved.find((n) => n.endsWith(".srt"));
  const vtt = saved.find((n) => n.endsWith(".vtt"));
  check(video && srt && vtt, `files asked for: ${saved.join(", ")}`);
  check(
    srt.replace(/\.srt$/, "") === video.replace(/\.mp4$/i, ""),
    "the subtitle file is named after the video",
  );

  // The encoded frame at t against the preview with and without captions, at 480×270.
  const W = 480;
  const H = 270;
  const small = (name) =>
    page.evaluate(
      ({ name, W, H }) => {
        const data = window.m4Frames[name];
        const sequence = window.renderlyTimeline.sequence;
        const w = sequence.width;
        const h = sequence.height;
        const fx = w / W;
        const fy = h / H;
        const out = new Uint8Array(W * H * 4);
        for (let y = 0; y < H; y++)
          for (let x = 0; x < W; x++) {
            const sum = [0, 0, 0, 0];
            let n = 0;
            for (let yy = Math.floor(y * fy); yy < Math.floor((y + 1) * fy); yy++)
              for (let xx = Math.floor(x * fx); xx < Math.floor((x + 1) * fx); xx++) {
                const i = ((h - 1 - yy) * w + xx) * 4; // rows bottom first
                for (let c = 0; c < 4; c++) sum[c] += data[i + c];
                n++;
              }
            for (let c = 0; c < 4; c++) out[(y * W + x) * 4 + c] = Math.round(sum[c] / n);
          }
        let text = "";
        for (let i = 0; i < out.length; i += 0x8000)
          text += String.fromCharCode(...out.subarray(i, i + 0x8000));
        return btoa(text);
      },
      { name, W, H },
    );
  const bytes = (b64) => Buffer.from(b64, "base64");
  const styled = bytes(await small("styled"));
  const bare = bytes(await small("bare"));
  const fps = await page.evaluate(() => window.renderlyTimeline.sequence.fps);
  const encoded = bytes(
    await lab.evaluate(({ path, at, W, H }) => mediaLab.frameAt(path, at, W, H), {
      path: video,
      at: t / S + fps[1] / fps[0] / 2,
      W,
      H,
    }),
  );
  const mask = new Uint8Array(W * H);
  let captionPixels = 0;
  for (let p = 0; p < W * H; p++) {
    let d = 0;
    for (let c = 0; c < 3; c++) d += Math.abs(styled[p * 4 + c] - bare[p * 4 + c]);
    if (d > 90) {
      mask[p] = 1;
      captionPixels++;
    }
  }
  check(captionPixels > 300, `only ${captionPixels} pixels show the caption`);
  const toPreview = differ(encoded, styled, mask);
  const toBare = differ(encoded, bare, mask);
  const whole = differ(encoded, styled);
  check(
    toPreview.mean < toBare.mean / 3,
    `the file's caption pixels: ${toPreview.mean.toFixed(1)} from the preview, ${toBare.mean.toFixed(1)} from no captions`,
  );
  check(whole.mean < 6, `the file's frame is ${whole.mean.toFixed(1)} steps from the preview`);

  // The subtitle files read back as the caption pages.
  const files = {};
  for (const name of [srt, vtt]) {
    await until(
      lab,
      async (name) => (await mediaLab.readText(name).catch(() => "")).length > 0,
      name,
    );
    files[name] = await lab.evaluate((name) => mediaLab.readText(name), name);
  }
  await lab.close();
  const sidecar = await page.evaluate(
    async ({ CORE, files }) => {
      const core = await import(CORE);
      const pages = core.sequenceCues(window.renderlyTimeline.sequence);
      const text = (lines) => lines.map((l) => l.map((w) => w.text).join(" ")).join("\n");
      const problems = [];
      for (const [name, body] of Object.entries(files)) {
        const parsed = core.parseSubtitles(body, name);
        if (!parsed || parsed.cues.length !== pages.length) {
          problems.push(`${name}: ${parsed?.cues.length} cues for ${pages.length} pages`);
          continue;
        }
        parsed.cues.forEach((cue, i) => {
          const page = pages[i];
          if (Math.abs(cue.start - page.start) > 705_600 || Math.abs(cue.end - page.end) > 705_600)
            problems.push(`${name} cue ${i} times`);
          if (text(cue.lines) !== text(page.lines)) problems.push(`${name} cue ${i} text`);
        });
      }
      return { pages: pages.length, first: text(pages[0].lines), problems };
    },
    { CORE: `${FS}/packages/core/src/index.ts`, files },
  );
  check(sidecar.problems.length === 0, `subtitle files: ${sidecar.problems.join("; ")}`);

  // Shaping: the first page's text, laid out by our engine with the project's font file, against
  // the browser's own text drawing of the same file.
  const shaping = await page.evaluate(
    async ({ TEXT, url, family, text }) => {
      const { TextEngine } = await import(TEXT);
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      const engine = await TextEngine.create({
        load: async (key) => (key.family === family ? bytes : null),
      });
      const input = { text, style: { font: { family, weight: 400, italic: false }, size: 48 } };
      await engine.prepare(input);
      const layout = engine.layout(input);
      const face = new FontFace("RL M4 check", bytes);
      await face.load();
      document.fonts.add(face);
      const ctx = new OffscreenCanvas(8, 8).getContext("2d");
      ctx.font = '48px "RL M4 check"';
      const rtl = layout.lines[0].level === 1;
      ctx.direction = rtl ? "rtl" : "ltr";
      const browser = ctx.measureText(text).width;
      const glyphs = layout.glyphs;
      const first = glyphs.find((g) => g.start === 0);
      const last = glyphs.reduce((a, g) => (g.start > a.start ? g : a), glyphs[0]);
      return {
        rtl,
        lines: layout.lines.length,
        width: layout.lines.reduce((w, l) => Math.max(w, l.width), 0),
        browser,
        firstX: first.x,
        lastX: last.x,
        glyphs: glyphs.length,
        codePoints: [...text].length,
        missing: layout.missing,
      };
    },
    {
      TEXT: `${FS}/packages/text/src/index.ts`,
      url: `${FS}/.cache/fonts/${L.font}`,
      family: L.family,
      text: sidecar.first.replace(/\n/g, " "),
    },
  );
  check(shaping.missing === 0, `${shaping.missing} characters without a glyph`);
  check(
    Math.abs(shaping.width - shaping.browser) <= 0.5,
    `advance ${shaping.width.toFixed(2)} px, the browser's ${shaping.browser.toFixed(2)} px`,
  );
  if (L.code === "ar")
    check(
      shaping.rtl && shaping.firstX > shaping.lastX,
      `right to left: level ${shaping.rtl ? 1 : 0}, first glyph at ${shaping.firstX}, last at ${shaping.lastX}`,
    );
  else
    check(
      shaping.glyphs < shaping.codePoints,
      `${shaping.glyphs} glyphs for ${shaping.codePoints} code points: no conjuncts`,
    );
  await page.close();
  return `${L.name}: ${caption.words.length} words heard in ${(heardMs / 1000).toFixed(1)} s, WER ${(rate * 100).toFixed(1)}%; hover changes ${hovered.mean.toFixed(2)} mean, export untouched; preview vs export max ${parity.max}; file vs preview ${toPreview.mean.toFixed(1)} (no captions ${toBare.mean.toFixed(1)}) on ${captionPixels} caption pixels, whole frame ${whole.mean.toFixed(1)}; ${sidecar.pages} pages round-trip in SRT and WebVTT; ${L.code === "ar" ? "right to left" : `${shaping.glyphs} glyphs for ${shaping.codePoints} code points`}, advance ${shaping.width.toFixed(2)} vs browser ${shaping.browser.toFixed(2)} px`;
}

// --- cut-outs (S11.1) ---

/** The largest difference between two frames, in 8-bit steps. */
function furthest(a, b) {
  if (a.length !== b.length) return 255;
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  return max;
}

/** A clip of people-*.mp4 on the timeline of a new project at `fps`, selected, with a viewer. */
async function editorWithPeople(context, name, fps) {
  const lab = await openLab(context, "/media-lab.html");
  await until(lab, () => window.labReadyAt !== undefined, null, { timeout: 60_000 });
  const folder = await lab.evaluate(
    async ({ url, name }) => {
      const root = await navigator.storage.getDirectory();
      const outside = await root.getDirectoryHandle("outside", { create: true });
      const writable = await (await outside.getFileHandle(name, { create: true })).createWritable();
      await (await fetch(url)).body.pipeTo(writable);
      const folder = await mediaLab.createProject("People");
      await mediaLab.open(folder);
      await mediaLab.importOutside([name]);
      await mediaLab.close();
      return folder;
    },
    { url: `${FS}/test-media/people/${name}`, name },
  );
  await lab.close();
  const page = await reopen(context, folder);
  await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
  await page.evaluate((fps) => {
    const t = window.renderlyTimeline;
    const store = t["options"].store;
    const set = store.dispatch({
      type: "sequence.set",
      payload: { sequence: t.sequence.id, fps: [fps, 1] },
    });
    if (!set.ok) throw new Error(set.error.message);
    t.addMedia(t["project"].media[0], 0, null);
    const clip = t.sequence.tracks.flatMap((x) => x.clips)[0];
    t["options"].view.set({ selection: [clip.id] });
  }, fps);
  await until(page, () => window.renderlyViewer.updates > 0);
  return { page, folder };
}

async function reopen(context, folder) {
  const page = watch(await context.newPage());
  await page.goto(`${BASE}/#/project/browser/${folder}`);
  await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
    timeout: 30_000,
  });
  await until(page, () => !window.renderlyTimeline["options"].readOnly());
  await until(page, () => window.renderlyViewer?.updates >= 0 && window.renderlyInputs);
  return page;
}

/** Puts the person model in this browser, from the dev server, without the editor's dialogs. */
async function givePersonModel(context) {
  const lab = await openLab(context);
  await until(lab, () => window.aiLabReady === true, null, { timeout: 120_000 });
  await lab.evaluate((source) => aiLab.reset({ source }), LOCAL_MODELS);
  await lab.evaluate(() => aiLab.refresh());
  const got = await lab.evaluate(() => aiLab.download("modnet"));
  check(got.result.ok, `download: ${JSON.stringify(got.result)}`);
  await lab.close();
}

/** Plays the first `seconds`, and what the engine says of it. */
async function playFor(page, seconds) {
  return page.evaluate(
    async ({ seconds, S }) => {
      const { preview } = window.renderlyViewer;
      await window.renderlyViewer.settled();
      window.renderlyActions.run("playback.start");
      await window.renderlyViewer.settled();
      const reports = [];
      const end = preview.onStats((stats) => reports.push(structuredClone(stats)));
      const head = () => window.renderlyTimeline["options"].view.get().playhead;
      window.renderlyActions.run("playback.toggle");
      const deadline = performance.now() + 60_000;
      const wait = async (until) => {
        while (!until() && performance.now() < deadline) await new Promise(requestAnimationFrame);
      };
      await wait(() => head() > 0.1 * S);
      reports.length = 0;
      const started = performance.now();
      const at = head();
      await wait(() => head() >= seconds * S);
      const wall = (performance.now() - started) / 1000;
      const speed = (head() - at) / S / wall;
      window.renderlyActions.run("playback.toggle");
      if (typeof end === "function") end();
      const sum = (f) => reports.reduce((n, r) => n + f(r), 0);
      const last = reports.at(-1);
      const exact = sum((r) => r.persons.exact);
      const waiting = sum((r) => r.persons.waiting);
      return {
        speed,
        fps: Math.min(...reports.slice(1).map((r) => r.fps)),
        dropped: last?.dropped,
        presented: last?.presented,
        exact,
        waiting,
        share: exact / Math.max(1, exact + waiting),
      };
    },
    { seconds, S: 705_600_000 },
  );
}

/** The whole frame at `t`, from the preview at rest or the export path, as RGBA bytes. */
async function frame(page, t, from = "preview") {
  const base64 = await page.evaluate(
    async ({ t, from }) => {
      await window.renderlyViewer.settled();
      const pixels =
        from === "export"
          ? await window.renderlyExports.exportPixels(t)
          : await window.renderlyViewer.preview.readFrame(t);
      const bytes = new Uint8Array(pixels.buffer ?? pixels, pixels.byteOffset ?? 0);
      let text = "";
      for (let i = 0; i < bytes.length; i += 32768)
        text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(text);
    },
    { t, from },
  );
  return Buffer.from(base64, "base64");
}

/** The share of a frame that is the test's green background. */
function greenShare(pixels) {
  let green = 0;
  for (let i = 0; i < pixels.length; i += 4)
    if (pixels[i + 1] > 235 && pixels[i] < 20 && pixels[i + 2] < 20) green++;
  return green / (pixels.length / 4);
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
    // The default model, turbo, unless this browser cannot hold it: a 32-bit browser gives
    // WebAssembly about 1 GB, and the window then offers the largest model that fits (base).
    // (The "transcribe memory" scenario checks that choice.)
    const button = generate.getByRole("button", { name: /^Download Whisper / });
    const model = ((await button.textContent()) ?? "").replace(/^Download /, "").trim();
    check(
      model === "Whisper large v3 turbo" || model === "Whisper base",
      `Generate captions offers ${model}`,
    );
    await button.click();
    const offer = page.getByRole("dialog", { name: `Download ${model}?` });
    await offer.waitFor();
    await offer.getByRole("button", { name: "Not now" }).click();
    await offer.waitFor({ state: "hidden" });
    await generate.getByRole("button", { name: "Close" }).click();
    return `consent fetched nothing; 3 files checked; bad copy refused; cancel after ${slowRequests} of 13 files; removed`;
  },

  async "cut-out: no model, download, preview and export, kept after reopening"({ context }) {
    // The person model comes from the dev server, as the app would fetch it from its publisher.
    await context.addInitScript((source) => {
      localStorage.setItem("renderly:ai:v1", JSON.stringify({ version: 1, source }));
    }, LOCAL_MODELS);
    const { page, folder } = await editorWithPeople(context, "people-1080p30.mp4", 30);
    const S = 705_600_000;
    const plain = await frame(page, 2 * S);

    // Turned on without the model: the clip is drawn as it is, and the app says why, twice.
    const section = page.locator("section", { hasText: "Cut-out" }).last();
    const on = page.getByRole("group", { name: "Cut-out" }).getByRole("button", { name: "On" });
    await on.click();
    await page.locator('.viewer__persons[data-persons="model"]').waitFor();
    check(await section.getByText(/not downloaded yet/).isVisible(), "the section names the model");
    const without = await frame(page, 2 * S);
    check(furthest(without, plain) === 0, "without the model the clip is unchanged");
    const withoutExport = await frame(page, 2 * S, "export");
    check(furthest(withoutExport, plain) === 0, "without the model the export is unchanged");
    await shots(page, page, "cutout-no-model");
    await page.keyboard.press("Control+E");
    await page.locator("[data-person-note]").waitFor();
    await page.keyboard.press("Escape");

    // Consent, then the download; the picture at rest is drawn again with its mask by itself.
    await section.getByRole("button", { name: "Download" }).click();
    const consent = page.getByRole("dialog", { name: /^Download MODNet/ });
    const words = await consent.innerText();
    check(/26 MB|25\.9 MB|24\.7 MB/.test(words) && /Apache-2\.0/.test(words), `consent: ${words}`);
    await shots(page, consent, "cutout-consent");
    await consent.getByRole("button", { name: "Download", exact: true }).click();
    await until(page, () => window.renderlyInputs.service.stats.runs > 0, null, {
      timeout: 120_000,
    });
    await until(page, () => window.renderlyViewer.stats?.persons.unavailable.length === 0);
    await until(page, () => !document.querySelector(".viewer__persons"), null, {
      timeout: 60_000,
    });

    // Green behind the person, from the inspector: preview equals export at every time looked at,
    // in any order, and the person is still there.
    const background = page.getByRole("group", { name: "Background", exact: true });
    await background.getByRole("button", { name: "Colour" }).click();
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const clip = t.sequence.tracks.flatMap((x) => x.clips)[0];
      const result = t["options"].store.dispatch({
        type: "component.setMany",
        payload: { clips: [clip.id], component: "cutout", field: "color", value: "#00ff00" },
      });
      if (!result.ok) throw new Error(result.error.message);
    });
    const times = [2, 7.4, 2.5, 0, 2].map((x) => Math.round(x * 30) * (S / 30));
    const seen = new Map();
    let worst = 0;
    const shares = [];
    for (const t of times) {
      const shown = await frame(page, t);
      const exported = await frame(page, t, "export");
      worst = Math.max(worst, furthest(shown, exported));
      if (seen.has(t)) check(furthest(shown, seen.get(t)) === 0, "a frame differs the second time");
      seen.set(t, shown);
      shares.push(greenShare(shown));
    }
    check(worst === 0, `preview against export: ${worst} steps`);
    check(
      shares.every((s) => s > 0.2 && s < 0.98),
      `green shares ${shares.map((s) => s.toFixed(2)).join(", ")}`,
    );
    await page.evaluate((t) => window.renderlyViewer.preview.seek(t), 2 * S);
    for (const kind of ["None", "Blur", "Colour"]) {
      await background.getByRole("button", { name: kind }).click();
      await page.evaluate(() => window.renderlyViewer.settled());
      const viewer = page.locator(".editor__viewer");
      await viewer.screenshot({ path: join(OUT, `cutout-${kind.toLowerCase()}.png`) });
    }
    await shots(page, page, "cutout");

    // Every frame of an export has its own mask: 2 s the preview, which works up to 2.5 s ahead
    // of the 7.4 s seen above, has not reached.
    const before = await page.evaluate(() => ({ ...window.renderlyInputs.service.stats }));
    const result = await page.evaluate(async (S) => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle("cutout.mp4", { create: true });
      const started = performance.now();
      const { done } = window.renderlyExports.start(
        {
          kind: "video",
          preset: "hd",
          container: "mp4",
          videoCodec: "avc",
          size: 1080,
          rate: "sequence",
          quality: "high",
          videoMbps: 16,
          audioCodec: "aac",
          audioKbps: 192,
          audioFormat: "wav",
          gifWidth: 480,
          gifFps: 15,
          captions: "burn",
          sidecar: "none",
        },
        { from: 10 * S, to: 12 * S },
        handle,
      );
      const end = await done;
      return { end, ms: performance.now() - started };
    }, S);
    check(result.end.ok, `export: ${JSON.stringify(result.end)}`);
    const after = await page.evaluate(() => ({ ...window.renderlyInputs.service.stats }));
    const decoded = await page.evaluate(async (MEDIABUNNY) => {
      const { Input, BlobSource, ALL_FORMATS, VideoSampleSink } = await import(MEDIABUNNY);
      const root = await navigator.storage.getDirectory();
      const file = await (await root.getFileHandle("cutout.mp4")).getFile();
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      const sink = new VideoSampleSink(await input.getPrimaryVideoTrack());
      const canvas = new OffscreenCanvas(192, 108);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const greens = [];
      for await (const sample of sink.samples()) {
        sample.draw(ctx, 0, 0, 192, 108);
        sample.close();
        const { data } = ctx.getImageData(0, 0, 192, 108);
        let green = 0;
        for (let i = 0; i < data.length; i += 4)
          if (data[i + 1] > 200 && data[i] < 90 && data[i + 2] < 90) green++;
        greens.push(green / (192 * 108));
      }
      return greens;
    }, `${FS}/packages/media/node_modules/mediabunny/dist/modules/src/index.js`);
    check(decoded.length === 60, `${decoded.length} frames exported, not 60`);
    const jump = Math.max(...decoded.slice(1).map((g, i) => Math.abs(g - decoded[i])));
    check(
      decoded.every((g) => g > 0.2 && g < 0.98) && jump < 0.08,
      `export frames: green ${Math.min(...decoded)} to ${Math.max(...decoded)}, largest step ${jump}`,
    );
    check(after.runs - before.runs >= 60, `${after.runs - before.runs} runs for 60 new frames`);
    check(
      after.runs === after.frames || after.runs <= after.frames + 2 * after.chunks,
      `the model ran ${after.runs} times for ${after.frames} frames`,
    );

    // The rest of the clip ahead of time, as a job in the jobs list.
    await page.getByRole("button", { name: "Prepare cut-outs" }).click();
    await until(
      page,
      () =>
        window.renderlyExports.jobs.list().find((j) => j.kind === "person-masks")?.state === "done",
      null,
      { timeout: 120_000 },
    );
    const all = await page.evaluate(() => ({ ...window.renderlyInputs.service.stats }));
    check(all.frames === 360, `${all.frames} frames worked out for a clip of 360`);

    // Opened again: the same picture, from the cache, without the model running.
    const wanted = seen.get(2 * S);
    await page.close();
    const again = await reopen(context, folder);
    const found = await frame(again, 2 * S);
    const stats = await again.evaluate(() => ({ ...window.renderlyInputs.service.stats }));
    check(stats.runs === 0 && stats.fromCache > 0, `after reopening: ${JSON.stringify(stats)}`);
    check(furthest(found, wanted) === 0, "the reopened project draws another picture");
    return `green ${shares.map((s) => s.toFixed(2)).join(", ")}; preview = export (max ${worst}); 60 exported frames (${(result.ms / 1000).toFixed(1)} s with ${after.runs - before.runs} model runs on ${after.device}), green step at most ${jump.toFixed(3)}; after reopening 0 runs, ${stats.fromCache} chunks from the cache; model ${(after.frames / (after.ms / 1000)).toFixed(0)} frames/s, ${all.runs} runs for 360 frames`;
  },

  async "cut-out effects: three readers of one mask, one model run a frame"({ context }) {
    await givePersonModel(context);
    const { page } = await editorWithPeople(context, "people-1080p30.mp4", 30);
    const S = 705_600_000;
    const plain = await frame(page, S);
    const dispatch = (command) =>
      page.evaluate((command) => {
        const t = window.renderlyTimeline;
        const clip = t.sequence.tracks.flatMap((x) => x.clips)[0];
        command.payload.clips = [clip.id];
        const r = t["options"].store.dispatch(command);
        if (!r.ok) throw new Error(r.error.message);
      }, command);

    // From the library, as a person adds them: spotlight and people in colour; then a cut-out.
    await chooseTab(page, "Library contents", "Effects");
    const runs = () => page.evaluate(() => ({ ...window.renderlyInputs.service.stats }));
    for (const item of ["subject-colour", "spotlight"])
      await page
        .locator(`.r-library__item[data-key="builtin.people/${item}@1.0.0"] .r-library__apply`)
        .click();
    await until(page, () => {
      const clip = window.renderlyTimeline.sequence.tracks.flatMap((x) => x.clips)[0];
      return clip.components.filter((c) => c.type === "effect").length === 2;
    });
    await dispatch({
      type: "component.setMany",
      payload: { component: "cutout", field: "enabled", value: true },
    });
    const shown = await frame(page, S);
    check(furthest(shown, plain) > 60, "the effects change the picture");
    await until(page, () => document.querySelectorAll(".viewer__persons").length === 0);
    const exported = await frame(page, S, "export");
    check(furthest(shown, exported) === 0, `preview against export: ${furthest(shown, exported)}`);
    await shots(page, page, "people-effects");

    // Three things read the mask, in the preview and in the export; each source frame is worked
    // out once (the frame after the last chunk too, as smoothing reads it).
    const stats = await runs();
    check(
      stats.runs <= stats.frames + 2 * stats.chunks && stats.runs >= stats.frames,
      `${stats.runs} runs for ${stats.frames} frames: ${JSON.stringify(stats)}`,
    );
    for (let i = 0; i < 15; i++) await frame(page, S + i * (S / 30));
    const again = await runs();
    check(
      again.runs <= again.frames + 2 * again.chunks,
      `looking on: ${again.runs} runs for ${again.frames} frames`,
    );

    // Clones over the plain clip, and hovering a tile shows it without touching the project.
    await page.evaluate(() => {
      for (let i = 0; i < 3; i++) window.renderlyTimeline["options"].store.undo();
    });
    check(furthest(await frame(page, S), plain) === 0, "undone, the clip is as it was");
    const tile = page.locator('.r-library__item[data-key="builtin.people/clones@1.0.0"]');
    await tile.hover();
    await until(
      page,
      () => window.renderlyViewer.previewing?.key === "builtin.people/clones@1.0.0",
    );
    await until(page, () => window.renderlyViewer.stats?.persons.now === 0);
    await page.locator(".editor__viewer").screenshot({ path: join(OUT, "people-hover.png") });
    await tile.locator(".r-library__apply").click();
    await page.mouse.move(800, 300);
    const clones = await frame(page, S);
    check(furthest(clones, plain) > 60, "clones change the picture");
    check(furthest(clones, await frame(page, S, "export")) === 0, "clones: preview = export");
    await page.locator(".editor__viewer").screenshot({ path: join(OUT, "people-clones.png") });
    return `${stats.runs} runs for ${stats.frames} frames with 3 readers in preview and export; preview = export`;
  },

  async "cut-out speed: playback at 1080p, as found and prepared"({ context }) {
    await givePersonModel(context);
    const lines = [];
    for (const [name, fps] of [
      ["people-1080p30.mp4", 30],
      ["people-1080p60.mp4", 60],
    ]) {
      const { page } = await editorWithPeople(context, name, fps);
      await page.evaluate(() => {
        const t = window.renderlyTimeline;
        const clip = t.sequence.tracks.flatMap((x) => x.clips)[0];
        const r = t["options"].store.dispatch({
          type: "component.setMany",
          payload: { clips: [clip.id], component: "cutout", field: "enabled", value: true },
        });
        if (!r.ok) throw new Error(r.error.message);
      });
      const cold = await playFor(page, 8);
      await page.evaluate(() => window.renderlyActions.run("persons.prepare"));
      await until(
        page,
        () =>
          window.renderlyExports.jobs.list().find((j) => j.kind === "person-masks")?.state ===
          "done",
        null,
        { timeout: 120_000 },
      );
      const { rate } = await page.evaluate(() => {
        const s = window.renderlyInputs.service.stats;
        return { rate: s.frames / (s.ms / 1000) };
      });
      const ready = await playFor(page, 8);
      const say = (r) =>
        `${r.fps.toFixed(1)} fps at least, ${r.dropped} of ${r.presented + r.dropped} dropped, own mask on ${(r.share * 100).toFixed(0)}%, speed ${r.speed.toFixed(2)}`;
      lines.push(
        `1080p${fps}: as found ${say(cold)}; prepared ${say(ready)}; model ${rate.toFixed(1)} frames/s`,
      );
      log(lines.at(-1));
      check(ready.share > 0.99, `prepared, ${ready.waiting} pictures waited for their mask`);
      check(cold.speed > 0.95 && ready.speed > 0.95, "playback keeps its speed");
      await page.close();
    }
    return lines.join("; ");
  },

  async "cut-out masks: the same on both devices, in any order, one model run a frame"({
    context,
  }) {
    // The input service alone, as the engine asks it, without a cache.
    const page = await openLab(context);
    await until(page, () => window.aiLabReady === true, null, { timeout: 120_000 });
    page.setDefaultTimeout(600_000);
    await page.evaluate((source) => aiLab.reset({ source }), LOCAL_MODELS);
    await page.evaluate(() => aiLab.refresh());
    const download = await page.evaluate(() => aiLab.download("modnet"));
    check(download.result.ok, `download: ${JSON.stringify(download.result)}`);
    const r = await page.evaluate(
      async ({ AI, MEDIA, url }) => {
        const { InputService } = await import(AI);
        const { unpackFrames, chunkKey } = await import(MEDIA);
        const file = await (await fetch(url)).blob();
        const make = (device) =>
          new InputService({
            media: () => ({ file, fingerprint: { size: file.size, modified: 0, head: "x" } }),
            cache: () => null,
            installed: () => true,
            device,
          });
        /** The chunks' masks in the order asked for. */
        const get = (service, chunks) =>
          new Promise((resolve, reject) => {
            const { port1, port2 } = new MessageChannel();
            const end = service.connect(port1);
            const out = new Map();
            port2.onmessage = async ({ data }) => {
              if (data.type === "unavailable") return reject(new Error(data.reason));
              if (data.type !== "chunk") return;
              out.set(data.id.chunk, await unpackFrames(data.packed));
              if (out.size < chunks.length) return;
              end();
              resolve(chunks.map((c) => out.get(c)));
            };
            const ids = chunks.map((chunk) => ({ input: "personMask", media: "m", chunk }));
            void chunkKey;
            port2.postMessage({ type: "want", chunks: ids });
          });
        const far = (a, b) => {
          let max = 0;
          let sum = 0;
          for (let i = 0; i < a.data.length; i++) {
            const d = Math.abs(a.data[i] - b.data[i]);
            max = Math.max(max, d);
            sum += d;
          }
          return a.data.length === b.data.length ? { max, mean: sum / a.data.length } : null;
        };
        const gpu = make("auto");
        const played = await get(gpu, [0, 1, 2, 3]);
        const stats = { ...gpu.stats };
        // Two consumers asking for the same frames at once: worked out once.
        const shared = make("auto");
        await Promise.all([get(shared, [5, 6]), get(shared, [5, 6])]);
        const once = { ...shared.stats };
        // The speed once the model is warm.
        const warm = performance.now();
        const row = await get(
          shared,
          Array.from({ length: 12 }, (_, i) => 7 + i),
        );
        const speed = (12 * 15) / ((performance.now() - warm) / 1000);
        // Each on its own, so its frames fall into other batches than in the run above.
        const colds = [];
        const alone = make("auto");
        for (const chunk of [3, 1, 8, 12, 16, 10, 14])
          colds.push({ chunk, masks: (await get(alone, [chunk]))[0] });
        const cold = colds[0].masks;
        const cpu = make("wasm");
        const [wasm] = await get(cpu, [3]);
        for (const s of [gpu, shared, alone, cpu]) s.dispose();
        const people = played[3].data.reduce((n, v) => n + (v > 127), 0) / played[3].data.length;
        return {
          cold: far(cold, played[3]),
          colds: colds.map((c) => far(c.masks, played[c.chunk] ?? row[c.chunk - 7]).max),
          wasm: far(wasm, played[3]),
          device: stats.device,
          size: [played[0].width, played[0].height],
          stats,
          once,
          speed,
          people,
        };
      },
      {
        AI: `${FS}/packages/ai/src/index.ts`,
        MEDIA: `${FS}/packages/media/src/index.ts`,
        url: `${FS}/test-media/people/people-1080p30.mp4`,
      },
    );
    check(r.cold?.max === 0, `a chunk alone and after others: ${JSON.stringify(r.cold)}`);
    check(
      r.colds.every((max) => max === 0),
      `chunks alone and in a row: ${r.colds.join(", ")}`,
    );
    check(r.wasm && r.wasm.mean < 0.5, `${r.device} against wasm: ${JSON.stringify(r.wasm)}`);
    check(r.people > 0.05 && r.people < 0.6, `people are ${r.people} of the picture`);
    check(r.stats.frames === 60 && r.stats.runs === 61, `runs: ${JSON.stringify(r.stats)}`);
    check(r.once.chunks === 2 && r.once.frames === 30, `two askers: ${JSON.stringify(r.once)}`);
    return `${r.device}, ${r.size.join("×")}: cold = played; against wasm max ${r.wasm.max}, mean ${r.wasm.mean.toFixed(4)}; ${r.stats.runs} runs for ${r.stats.frames} frames (one ahead); two askers ${r.once.frames} frames; ${r.speed.toFixed(1)} frames/s warm`;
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
      `${MEDIA_URL}/speech/en-short.wav`,
    );
    await page.evaluate(
      (url) => aiLab.stage(url, "en-talk.wav"),
      `${MEDIA_URL}/speech/en-talk.wav`,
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

    // Kept as one analysis cache entry (decision 0049), with the index.
    const kept = await page.evaluate(() => aiLab.cacheFiles());
    check(
      kept.includes("cache/analysis/index.json") &&
        kept.some((f) => /^cache\/analysis\/speech\/[^/]+\/[0-9a-f]{32}\.entry$/.test(f)) &&
        !kept.some((f) => f.endsWith(".json") && f.includes("/speech/")),
      `the transcript is a cache entry: ${kept.join(", ")}`,
    );
    // A transcript kept the old way (before S9.2) is moved into the cache and answers at once.
    await page.evaluate(() => aiLab.clearCache());
    await page.evaluate(
      (transcript) =>
        aiLab.writeOldTranscript({
          name: "en-short.wav",
          model: "whisper-base",
          language: "auto",
          transcript,
        }),
      {
        language: first.result.language,
        device: first.result.device,
        words: first.result.words,
        model: first.result.model,
      },
    );
    const moved = await page.evaluate(() =>
      aiLab.transcribe({ name: "en-short.wav", model: "whisper-base", language: "auto" }),
    );
    const movedFiles = await page.evaluate(() => aiLab.cacheFiles());
    check(
      moved.result.cached === true &&
        JSON.stringify(moved.result.words) === JSON.stringify(first.result.words) &&
        !movedFiles.some((f) => f.endsWith(".json") && f.includes("/speech/")),
      `the old transcript was moved in: cached ${moved.result.cached}, files ${movedFiles.join(", ")}`,
    );
    const stats = await page.evaluate(() => aiLab.cacheStats());
    check(stats?.migrated === 1, `one old transcript moved: ${JSON.stringify(stats)}`);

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
    return `${webgpu ? "WebGPU" : "WASM"}: ${first.result.words.length} words in ${(first.ms / 1000).toFixed(1)} s, WER ${(score.rate * 100).toFixed(1)}%, cache ${again.ms.toFixed(1)} ms, an old transcript moved in and read in ${moved.ms.toFixed(1)} ms, cancelled after 40 s of 655 with no new cache file (${after.length} before and after)`;
  },

  async "transcribe memory: a model too big for this browser, in plain words"({ context }) {
    // A 32-bit browser (this machine's Chrome is one) gives WebAssembly about 1 GB: whisper-small
    // and large-v3 turbo cannot make their sessions there. In such a browser the real failure is
    // checked: small fails with the runtime's out-of-memory message, which the app recognises.
    // (Turbo is not tried: loading it there can take the whole browser down, which is why the
    // windows refuse to run a model that does not fit.) In any browser, the windows are then
    // checked with the memory set to 1,024 MB.
    const lab = await openLab(context);
    await until(lab, () => window.aiLabReady === true, null, { timeout: 120_000 });
    lab.setDefaultTimeout(1_200_000);
    const available = await lab.evaluate(() => aiLab.wasmMemoryMb());
    await lab.evaluate((source) => aiLab.reset({ source }), LOCAL_MODELS);
    await lab.evaluate(() => aiLab.refresh());
    for (const model of ["whisper-base", "whisper-small"]) {
      const download = await lab.evaluate((id) => aiLab.download(id), model);
      check(download.result.ok, `download ${model}: ${JSON.stringify(download.result)}`);
    }
    let real = `this browser gives WebAssembly ${!Number.isFinite(available) ? "more than every model needs" : `${available} MB`}`;
    if (Number.isFinite(available)) {
      await lab.evaluate(
        (url) => aiLab.stage(url, "en-short.wav"),
        `${MEDIA_URL}/speech/en-short.wav`,
      );
      const run = await lab.evaluate(() =>
        aiLab.transcribe({ name: "en-short.wav", model: "whisper-small", cache: false }),
      );
      check(
        run.result.ok === false &&
          (await lab.evaluate((message) => aiLab.isOutOfMemory(message), run.result.message)),
        `whisper-small in ${available} MB: ${JSON.stringify(run.result)}`,
      );
      real += `; whisper-small failed with "${run.result.message}", recognised as out of memory`;
    }
    await lab.close();

    await context.addInitScript(() => {
      window.__renderlyTestMemoryMb = 1024;
    });
    const page = await editorWith(context, "en-short.wav");
    await page.getByRole("button", { name: /More actions for en-short/ }).click();
    await page.getByRole("menuitem", { name: "Transcribe speech" }).click();
    const dialog = page.getByRole("dialog", { name: "Transcribe speech" });
    await dialog.waitFor();
    const model = dialog.getByRole("combobox", { name: "Model" });
    const run = dialog.getByRole("button", { name: "Transcribe", exact: true });
    // Large-v3 turbo is not downloaded; of the two that are, the window starts on the one that fits.
    await model.filter({ hasText: "Whisper base" }).waitFor();
    check((await dialog.locator("[data-too-big]").count()) === 0, "no warning for base");
    check(await run.isEnabled(), "Transcribe is on for base");
    await model.click();
    await page.getByRole("option", { name: "Whisper small" }).click();
    const warning = dialog.locator("[data-too-big]");
    await warning.waitFor();
    const words = await warning.innerText();
    check(
      /^Whisper small is too big for this browser: it needs about \d+ MB of memory to load, and this browser gives it only 1024 MB\. Use Whisper base instead, or a 64-bit browser\.$/.test(
        words.trim(),
      ),
      `the words: ${words}`,
    );
    check(!/bad_alloc|session/i.test(words), "no runtime message");
    check(await run.isDisabled(), "Transcribe is off for a model that does not fit");
    await shots(page, dialog, "too-big");
    await dialog.getByRole("button", { name: "Close" }).click();

    // Consent to download turbo says so before 760 MB are fetched.
    await page.getByRole("button", { name: "Speech models" }).click();
    const list = page.getByRole("dialog", { name: "Speech models" });
    await list.waitFor();
    await modelRow(page, "whisper-large-v3-turbo")
      .getByRole("button", { name: /Download/ })
      .click();
    const consent = page.getByRole("dialog", { name: "Download Whisper large v3 turbo?" });
    await consent.waitFor();
    const consentWords = await consent.locator("[data-too-big]").innerText();
    check(
      /too big for this browser.*Use Whisper base instead, or a 64-bit browser\./.test(
        consentWords,
      ),
      `consent: ${consentWords}`,
    );
    await consent.getByRole("button", { name: "Not now" }).click();
    return `${real}; at 1024 MB the window starts on base, refuses small with plain words, and the consent for turbo warns`;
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
      `${MEDIA_URL}/speech/en-short.wav`,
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

    await chooseTab(page, "Library contents", "Captions");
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

  // S11.5: a recording is transcribed from the Transcript tab, then edited by its words. Its
  // captions, made from the same transcript, are linked to it: they say independently which word
  // is spoken when, and must be cut with it.
  async "transcript: delete, undo, restore, follow, review"({ context }) {
    const S = 705_600_000;
    const lab = await openLab(context);
    await until(lab, () => window.aiLabReady === true, null, { timeout: 120_000 });
    lab.setDefaultTimeout(600_000);
    await lab.evaluate((source) => aiLab.reset({ source }), LOCAL_MODELS);
    await lab.evaluate(() => aiLab.refresh());
    const download = await lab.evaluate(() => aiLab.download("whisper-base"));
    check(download.result.ok, `download: ${JSON.stringify(download.result)}`);
    await lab.close();

    const page = await editorWith(context, "en-short.wav");
    page.setDefaultTimeout(60_000);
    await page.evaluate(() => {
      const { store } = window.renderlyTimeline["options"];
      const media = store.project.media[0];
      const fps = store.project.sequences[0].fps;
      const frame = (705_600_000 * fps[1]) / fps[0];
      const run = (type, payload) => {
        const result = store.dispatch({ type, payload });
        if (!result.ok) throw new Error(`${type}: ${JSON.stringify(result.error)}`);
      };
      run("track.add", {
        sequence: window.renderlyTimeline.sequence.id,
        id: "tsp0000000000000",
        kind: "audio",
      });
      run("clip.add", {
        track: "tsp0000000000000",
        clips: [
          {
            id: "ca00000000000000",
            media: media.id,
            start: 0,
            duration: Math.floor(media.duration / frame) * frame,
            in: 0,
          },
        ],
      });
    });
    const panel = page.locator(".transcript");
    const list = panel.getByRole("listbox", { name: "Words spoken" });
    await chooseTab(page, "Library contents", "Transcript");
    await panel.getByText("en-short.wav has no transcript yet.").waitFor();
    await shots(page, panel, "transcript-missing");
    await panel.getByRole("button", { name: "Transcribe" }).click();
    const dialog = page.getByRole("dialog", { name: "Transcribe speech" });
    await dialog.getByRole("button", { name: "Transcribe", exact: true }).click();
    await dialog.locator("[data-words]").waitFor({ timeout: 300_000 });
    const total = Number(await dialog.locator("[data-words]").getAttribute("data-words"));
    await dialog.getByRole("button", { name: "Close" }).click();
    await list.waitFor();

    // Captions from the kept transcript, linked to the clip. Before the project is opened again:
    // a 32-bit browser then measures too little memory for the model and refuses.
    await chooseTab(page, "Library contents", "Captions");
    await page
      .locator(".captions__toolbar")
      .getByRole("button", { name: "Generate captions" })
      .click();
    const generate = page.getByRole("dialog", { name: "Generate captions" });
    await until(page, () => document.querySelector("[data-sources]")?.dataset.sources === "1");
    await generate.getByRole("button", { name: "Generate", exact: true }).click();
    await generate.waitFor({ state: "hidden" });
    await until(
      page,
      () => window.renderlyTimeline["options"].store.project.sequences[0].tracks.length === 2,
    );

    // The test speech is read without hesitating: one kept "that" becomes "uhmm" (as long, so the
    // kept file stays whole), then the project is opened again.
    const planted = await page.evaluate(async () => {
      const found = [];
      const walk = async (dir, path) => {
        for await (const entry of dir.values())
          if (entry.kind === "directory") await walk(entry, `${path}/${entry.name}`);
          else if (path.includes("/analysis/speech/")) found.push(entry);
      };
      await walk(await navigator.storage.getDirectory(), "");
      let count = 0;
      for (const handle of found) {
        const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
        const text = new TextDecoder("latin1").decode(bytes);
        const at = text.indexOf('"text":"that"');
        if (at < 0) continue;
        bytes.set(new TextEncoder().encode("uhmm"), at + 8);
        const writable = await handle.createWritable();
        await writable.write(bytes);
        await writable.close();
        count++;
      }
      return count;
    });
    check(planted === 1, `${planted} kept transcripts changed`);
    await page.reload();
    await until(page, () => window.renderlyTimeline?.sequence !== undefined);
    await until(page, () => !window.renderlyTimeline["options"].readOnly());

    await chooseTab(page, "Library contents", "Transcript");
    await list.waitFor();
    await page.setViewportSize({ width: 1600, height: 900 });

    const snapshot = () =>
      page.evaluate(() => {
        const { store, view } = window.renderlyTimeline["options"];
        const sequence = store.project.sequences[0];
        const clips = (captions) =>
          sequence.tracks
            .filter((t) => Boolean(t.captions) === captions)
            .flatMap((t) => t.clips)
            .map((c) => ({
              start: c.start,
              in: c.in,
              duration: c.duration,
              words: c.components.find((k) => k.type === "captions")?.words,
            }));
        return {
          json: JSON.stringify({ ...store.project, revision: 0 }),
          undo: store.undoLabels.length,
          label: store.undoLabels[0],
          clips: clips(false),
          captions: clips(true),
          playhead: view.get().playhead,
          end: Math.max(...clips(false).map((c) => c.start + c.duration)),
        };
      });
    const words = () =>
      list.evaluate((el) =>
        [...el.querySelectorAll("[data-word]")].map((w) => ({
          text: w.textContent,
          removed: w.classList.contains("transcript__word--removed"),
          selected: w.getAttribute("aria-selected") === "true",
        })),
      );
    const before = await snapshot();
    const all = await words();
    check(all.length === total && !all.some((w) => w.removed), `${all.length} of ${total} words`);

    // A double click selects the sentence and moves the playhead to it; Delete takes it out.
    await list.getByRole("option", { name: "seldom", exact: true }).dblclick();
    await until(
      page,
      () => document.querySelectorAll('.transcript__word[aria-selected="true"]').length > 3,
    );
    const chosen = (await words()).filter((w) => w.selected).map((w) => w.text);
    check(/^I have seldom .*\.$/.test(chosen.join(" ")), `selected: ${chosen.join(" ")}`);
    const heard = before.captions.flatMap((c) => c.words);
    const first = heard.findIndex((w, i) => chosen.every((x, k) => heard[i + k]?.text === x));
    check(first > 0, "the captions hold the sentence");
    const [from, to] = [heard[first], heard[first + chosen.length - 1]];
    const at = (await snapshot()).playhead;
    // The captions keep the recogniser's times; the panel listens where the word really starts.
    check(
      at >= from.start - 0.2 * S && at < from.end,
      `playhead ${at / S} s, the word at ${from.start / S}`,
    );
    await shots(page, page, "transcript-selected");
    await list.focus();
    await page.keyboard.press("Delete");
    await until(page, () => document.querySelector(".transcript__word--removed") !== null);
    const deleted = await snapshot();
    check(deleted.undo === before.undo + 1, `${deleted.undo - before.undo} undo steps`);
    check(deleted.label === `Delete ${chosen.length} words`, `undo label ${deleted.label}`);
    const [left, right] = deleted.clips;
    check(deleted.clips.length === 2, `${deleted.clips.length} clips of the recording`);
    const gone = [left.in + left.duration, right.in];
    const next = heard[first + chosen.length];
    check(
      gone[0] > heard[first - 1].start && gone[0] <= from.start + 0.08 * S,
      `the cut starts at ${gone[0] / S} s, the sentence at ${from.start / S} s`,
    );
    check(
      gone[1] >= to.end - 0.08 * S && gone[1] <= next.start + 0.08 * S,
      `the cut ends at ${gone[1] / S} s, the next word starts at ${next.start / S} s`,
    );
    check(right.start === left.start + left.duration, "the space closed");
    check(deleted.end === before.end - (gone[1] - gone[0]), "the rest moved by what went");
    check(
      JSON.stringify(deleted.captions.map((c) => [c.start, c.in, c.duration])) ===
        JSON.stringify(deleted.clips.map((c) => [c.start, c.in, c.duration])),
      "the captions are cut with the sound",
    );
    // How loud the recording is where it was cut, against its speech.
    const levels = await page.evaluate(
      ({ cuts, heard }) => {
        const { store } = window.renderlyTimeline["options"];
        const peaks = window.renderlyTimeline.waveforms.get(store.project.media[0], 0);
        const around = (t) => peaks.peakBetween(t - 0.01, t + 0.01);
        const spoken = heard.map((w) => peaks.peakBetween(w.start, w.end)).sort((a, b) => a - b);
        return { cuts: cuts.map(around), speech: spoken[spoken.length >> 1] };
      },
      {
        cuts: gone.map((t) => t / S),
        heard: heard.map((w) => ({ start: w.start / S, end: w.end / S })),
      },
    );
    check(
      levels.cuts.every((l) => l >= 0 && l < levels.speech * 0.25),
      `peaks at the cuts ${levels.cuts.join(", ")} against ${levels.speech} of speech`,
    );
    const removed = await words();
    await shots(page, page, "transcript-deleted");

    // Undo gives the bytes back; deleting again and restoring does too.
    await page.keyboard.press("Control+z");
    check((await snapshot()).json === before.json, "undo restored the project");
    await page.keyboard.press("Control+Shift+z");
    check((await snapshot()).json === deleted.json, "redo");
    await until(
      page,
      () => document.querySelector('.transcript__word--removed[aria-selected="true"]') !== null,
    );
    await panel.getByRole("button", { name: "Restore the selected removed words" }).click();
    await until(page, () => document.querySelector(".transcript__word--removed") === null);
    const restored = await snapshot();
    check(restored.undo === deleted.undo + 1, "restoring is one undo step");
    check(restored.json === before.json, "restoring gives the project back as it was");

    // Playing: the marked word is the caption word under the playhead.
    await list.getByRole("option", { name: "seldom", exact: true }).click();
    await page.keyboard.press("Space");
    await page.evaluate(() => {
      const { view } = window.renderlyTimeline["options"];
      const seen = (window.__followed = []);
      const look = () => {
        const word = document.querySelector(".transcript__word--spoken")?.textContent;
        const { playhead, playing } = view.get();
        if (playing && word && seen.at(-1)?.word !== word) seen.push({ word, playhead });
        requestAnimationFrame(look);
      };
      look();
    });
    await until(page, () => window.__followed.length >= 12);
    await page.keyboard.press("Space");
    await until(page, () => !window.renderlyTimeline["options"].view.get().playing);
    const followed = await page.evaluate(() => window.__followed);
    for (const { word, playhead } of followed) {
      const near = heard.filter((w) => w.start <= playhead + 0.2 * S).slice(-3);
      check(
        near.some((w) => w.text === word),
        `"${word}" marked at ${playhead / S} s, the captions say ${near.map((w) => w.text)}`,
      );
    }

    // Review: the hesitation and the silences are listed and ticked; one kept stays.
    await panel.getByRole("button", { name: "Clean up" }).click();
    const review = panel.getByRole("region", { name: "Filler words and silences" });
    const longer = review.getByRole("textbox", { name: "Silences longer than" });
    await longer.fill("0.4");
    await longer.press("Enter");
    await until(
      page,
      () =>
        document.querySelectorAll('[data-kind="silence"]').length > 2 &&
        document.querySelectorAll('[data-kind="filler"]').length > 0,
    );
    const listed = async (kind) => review.locator(`[data-kind="${kind}"]`).count();
    const [fillers, silences] = [await listed("filler"), await listed("silence")];
    check(
      await review.getByRole("checkbox", { name: /^Remove uhmm at/ }).isChecked(),
      "the hesitation is ticked",
    );
    const sure = await review.locator('[data-kind="filler"] input:checked').count();
    await review.locator('[data-kind="silence"] input').first().uncheck();
    check((await snapshot()).json === before.json, "reviewing changes nothing");
    await shots(page, page, "transcript-review");
    const count = sure + silences - 1;
    await review.getByRole("button", { name: `Remove ${count}`, exact: true }).click();
    await until(page, () => document.querySelector(".transcript__word--removed") !== null);
    const cleaned = await snapshot();
    check(cleaned.undo === restored.undo + 1, "removing the ticked ones is one undo step");
    check(
      (await listed("silence")) === 1 && (await listed("filler")) === fillers - sure,
      `left: ${await listed("silence")} silences, ${await listed("filler")} filler words`,
    );
    check(
      !(await review.locator('[data-kind="silence"] input').first().isChecked()),
      "the one that was kept stays unticked",
    );
    const gaps = cleaned.clips
      .slice(1)
      .map((c, i) => c.in - cleaned.clips[i].in - cleaned.clips[i].duration);
    check(
      cleaned.end === before.end - gaps.reduce((a, b) => a + b, 0),
      "the recording is shorter by what went",
    );
    await shots(page, page, "transcript-reviewed");
    await page.keyboard.press("Control+z");
    check((await snapshot()).json === before.json, "one undo brings them all back");
    return `${total} words; a sentence of ${chosen.length} cut ${((gone[1] - gone[0]) / S).toFixed(2)} s (${removed.filter((w) => w.removed).length} struck pieces), peaks at the cuts ${levels.cuts.join(" and ")} of 255 against ${levels.speech} of speech; undo and restore gave the same bytes; ${followed.length} words followed; ${sure} hesitation(s) and ${silences - 1} of ${silences} silences removed in one step, ${((before.end - cleaned.end) / S).toFixed(1)} s shorter`;
  },

  // The M4 exit (S4.8): a video of Arabic speech and one of Hindi (FLEURS, test media), each
  // auto-captioned on device with large-v3 turbo, given an animated caption style from the picker
  // (its hover preview first), exported with a subtitle file next to it, and checked:
  // - the hover preview changes the picture but not the project, its history or the export path;
  // - the export path's frame equals the preview's (within the golden tolerance);
  // - the encoded file's frames show the captions where the preview has them;
  // - the caption page's text, laid out by our text engine with the project's font, runs right to
  //   left (Arabic) and is shaped into conjuncts (Devanagari), with the advance width the
  //   browser's own text drawing gives for the same font file (as `pnpm test:text` checks);
  // - the subtitle file reads back as the caption pages.
  async "M4 exit: Arabic and Hindi captioned on device, styled, exported"({ context }) {
    // Nothing may come from the network: models and fonts are local.
    let outside = 0;
    await context.route(/^https?:\/\/(?!localhost[:/])/, (route) => {
      outside++;
      return route.abort();
    });
    await context.addInitScript(() => {
      window.showSaveFilePicker = async (options) => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("outside", { create: true });
        window.savedFiles = [...(window.savedFiles ?? []), options.suggestedName];
        return dir.getFileHandle(options.suggestedName, { create: true });
      };
    });
    const lab = await openLab(context);
    await until(lab, () => window.aiLabReady === true, null, { timeout: 120_000 });
    // The runtime holds the model in WebAssembly memory while it makes a session: a 32-bit
    // browser (this machine's Chrome is one) cannot reserve more than about 1 GB, so turbo never
    // loads there ("std::bad_alloc"). Such a browser skips this check; verify runs it in Edge too.
    // Measured as the app measures it (memory.ts in @renderly/ai: Infinity when every model fits).
    const wasmMb = await lab.evaluate(() => aiLab.wasmMemoryMb());
    if (Number.isFinite(wasmMb))
      return `skipped: this browser gives WebAssembly only ${wasmMb} MB (a 32-bit build?), too little for large-v3 turbo`;
    check(
      await lab.evaluate(() => aiLab.webgpu()),
      "no WebGPU adapter: large-v3 turbo on WebAssembly is too slow for this check",
    );
    lab.setDefaultTimeout(1_200_000);
    await lab.evaluate((source) => aiLab.reset({ source }), LOCAL_MODELS);
    await lab.evaluate(() => aiLab.refresh());
    const download = await lab.evaluate(() => aiLab.download("whisper-large-v3-turbo"));
    check(download.result.ok, `download: ${JSON.stringify(download.result)}`);
    await lab.close();

    const results = [];
    for (const lang of M4_LANGUAGES) results.push(await m4Language(context, lang));
    check(outside === 0, `${outside} requests left the machine`);
    return results.join("; ");
  },
};

const peopleReady = () =>
  existsSync(join(MEDIA, "models", "Xenova", "modnet")) &&
  ["people-1080p30.mp4", "people-1080p60.mp4"].every((f) => existsSync(join(MEDIA, "people", f)));

async function main() {
  mkdirSync(OUT, { recursive: true });
  const haveModels = existsSync(join(MEDIA, "models", "onnx-community"));
  const haveSpeech = existsSync(join(SPEECH, "en-short.wav"));
  log(`starting the dev server on ${PORT}; browser: ${channel}`);
  running = await startServer();
  const files = serveMedia();
  // Headless Chrome offers pages no WebGPU adapter unless asked (Edge does by default); without
  // one, recognition falls back to WebAssembly, where large-v3 turbo takes over 15 minutes for
  // the M4 exit's two minutes of speech.
  const browser = await chromium.launch({
    channel,
    headless: true,
    args: ["--enable-unsafe-webgpu"],
  });
  let failed = 0;
  try {
    for (const [name, run] of Object.entries(scenarios)) {
      if (only && !name.includes(only)) continue;
      if (name.startsWith("M4 exit") && !m4Ready()) {
        log(
          `SKIP ${name}: needs test-media/speech/{ar,hi}-fleurs.wav (node scripts/make-speech-media.mjs), the whisper-large-v3-turbo model (node scripts/fetch-ai-models.mjs) and the Noto fonts (node scripts/fetch-fonts.mjs)`,
        );
        continue;
      }
      if (/^(transcribe|transcript|generate)/.test(name) && !(haveModels && haveSpeech)) {
        log(
          `SKIP ${name}: run node scripts/fetch-ai-models.mjs and node scripts/make-speech-media.mjs first`,
        );
        continue;
      }
      if (name.startsWith("cut-out") && !peopleReady()) {
        log(
          `SKIP ${name}: needs the MODNet model (node scripts/fetch-ai-models.mjs --only modnet) and footage of a person at test-media/people/people-1080p30.mp4 and people-1080p60.mp4`,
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
    files?.close();
    await stop(running);
    running = null;
  }
  log(failed === 0 ? "all checks passed" : `${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
