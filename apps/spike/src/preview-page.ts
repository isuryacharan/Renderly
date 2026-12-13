// S0.3 / S0.4 preview page. Measurements are kept on `window.previewResults` for a test driver.

import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./spike.css";
import { AudioRing, OUTPUT_SAMPLE_RATE, serveAudioDecoder } from "@renderly/audio";
import {
  createExporter,
  createPreview,
  planMix,
  type CachedRange,
  type Cut,
  type MixPlan,
  type ExportProgress,
  type ExportSettings,
  type Exporter,
  type PreviewScale,
  type RenderStats,
} from "@renderly/engine";
import {
  createProber,
  createProxies,
  FLICKS_PER_SECOND,
  flicksToSeconds,
  type Endpoint,
  type MediaInput,
} from "@renderly/media";
import { AnalysisCache, readPeaks, savePeaks } from "@renderly/storage";
import { beepOnsets } from "./beeps";
import { routeThroughProject, type ProjectCheck } from "./project-load";
import { layerList, shortClipList, stressList } from "./stress";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const mediaSelect = $<HTMLSelectElement>("media");
const fileInput = $<HTMLInputElement>("file");
const statsEl = $<HTMLPreElement>("stats");
const logEl = $<HTMLPreElement>("log");

const preview = await createPreview($<HTMLCanvasElement>("view"));
// With ?project, every edit list goes through a real project first (S1.8; see project-load.ts).
const projectChecks: ProjectCheck[] = [];
if (new URLSearchParams(location.search).has("project"))
  routeThroughProject(preview, (check) => {
    projectChecks.push(check);
    console.info(`project-check: ${JSON.stringify(check)}`);
  });
const history: RenderStats[] = [];
const errors: string[] = [];

// Main-thread load while the workers play: long tasks (> 50 ms) and timer lag.
let longTasks = 0;
new PerformanceObserver((list) => (longTasks += list.getEntries().length)).observe({
  type: "longtask",
});
let maxTimerLagMs = 0;
let expected = performance.now() + 100;
setInterval(() => {
  const now = performance.now();
  maxTimerLagMs = Math.max(maxTimerLagMs, now - expected);
  expected = now + 100;
}, 100);

function log(line: string): void {
  logEl.textContent += `${line}\n`;
}

preview.onError((message) => {
  errors.push(message);
  log(`Error: ${message}`);
});

// HUD: the benchmark's numbers over the viewer, updated with every stats report.
const hud = $<HTMLPreElement>("hud");
document.addEventListener("keydown", (event) => {
  if (event.key === "h" && !(event.target instanceof HTMLInputElement)) hud.hidden = !hud.hidden;
});
preview.onStats((stats) => {
  const audio = preview.audio.diagnostics();
  const dropped = stats.presented ? ((stats.dropped / stats.presented) * 100).toFixed(2) : "0.00";
  hud.textContent = [
    `${stats.fps.toFixed(1)} fps  ${stats.dropped} dropped (${dropped}%)  ${stats.late} late`,
    `sync ${stats.sync.outOfSync}/${stats.sync.checks} off  underruns ${audio.underruns}`,
    `cuts ${stats.cuts.passed}  held ${stats.cuts.held} (max ${stats.cuts.maxHoldMs} ms)  inexact ${stats.cuts.inexact}`,
    `decoders ${stats.decoders.busy}/${stats.decoders.pool}  GPU ${stats.memory.usedMB}/${stats.memory.ceilingMB} MB`,
    `scrub ${stats.scrub.updates} updates  worker tick ${stats.tickMaxMs} ms`,
  ].join("\n");
});

let playhead = 0;
preview.onStats((stats) => {
  history.push(stats);
  if (history.length > 900) history.shift();
  if (stats.playing) playhead = stats.playhead;
  const audio = preview.audio.diagnostics();
  statsEl.textContent =
    `${stats.playing ? "playing" : "paused"} at ${flicksToSeconds(stats.playhead).toFixed(2)} s` +
    ` (${stats.audioClock ? "audio clock" : "display clock"})\n` +
    `fps ${stats.fps}  presented ${stats.presented}  dropped ${stats.dropped}  late ${stats.late}\n` +
    `sync: ${stats.sync.outOfSync} of ${stats.sync.checks} refreshes out of sync, offset ` +
    `${stats.sync.minMs}..${stats.sync.maxMs} ms\n` +
    `audio: ${audio.underruns} underruns, largest step ${audio.maxStep.toFixed(4)} steady, ` +
    `${audio.maxStepTransition.toFixed(4)} at starts and stops\n` +
    `worker tick mean ${stats.tickMeanMs} ms, max ${stats.tickMaxMs} ms; start ${stats.startLatencyMs} ms\n` +
    `working ${stats.working.width}x${stats.working.height}  frames on loan ${stats.framesOutstanding}\n` +
    `context ${stats.contextLost ? "LOST" : "ok"}, restored ${stats.contextRestores} times\n` +
    `cuts: ${stats.cuts.passed} passed, ${stats.cuts.held} held (max ${stats.cuts.maxHoldMs} ms), ` +
    `${stats.cuts.inexact} inexact, ${stats.cuts.droppedAtCuts} frames dropped at cuts
` +
    `decoders: ${stats.decoders.busy} of ${stats.decoders.pool} busy, ${stats.decoders.opens} opens
` +
    `layers: ${stats.layers.map((l) => `${l.layer}: ${l.fps} fps${l.decoding ? "" : ` (keyframes ${l.keyframes})`}`).join(", ")}
` +
    `GPU memory: ${stats.memory.usedMB} MB, peak ${stats.memory.peakMB} of ${stats.memory.ceilingMB} MB` +
    `${stats.memory.refused ? `, ${stats.memory.refused} targets refused` : ""}
` +
    `main thread: ${longTasks} long tasks, max timer lag ${Math.round(maxTimerLagMs)} ms`;
});

function selectedInput(): { name: string; input: MediaInput } | null {
  const picked = fileInput.files?.[0];
  if (picked) return { name: picked.name, input: picked };
  const name = mediaSelect.value;
  return name ? { name, input: { url: `/__test-media/file/${encodeURIComponent(name)}` } } : null;
}

async function open(): Promise<void> {
  const selected = selectedInput();
  if (!selected) return log("Choose a file first.");
  const { video, audio } = await preview.open(selected.input);
  playhead = 0;
  log(
    video.ok
      ? `Opened ${selected.name}: ${video.width}x${video.height} ${video.codec}, rotation ` +
          `${video.rotation}; audio ${audio.ok ? `${audio.codec} ${audio.channels} ch` : audio.reason}`
      : `Cannot open ${selected.name}: ${JSON.stringify(video)}`,
  );
}

async function pause(): Promise<number> {
  playhead = await preview.pause();
  return playhead;
}

/**
 * Decodes `seconds` of an edit list's audio from timeline time `from`, through the same decoder
 * code the audio worker runs, and returns where the beeps land, in samples from `from`.
 * One source and no cuts means the whole file.
 */
async function decodedBeeps(
  sources: MediaInput[],
  cuts: Cut[] | null,
  from: number,
  seconds: number,
): Promise<number[]> {
  const channel = new MessageChannel();
  serveAudioDecoder(channel.port1 as unknown as Endpoint);
  const port = channel.port2;
  const loaded = new Promise<{ type: string; results?: { ok: boolean }[] }>((resolve) => {
    port.onmessage = (event: MessageEvent<{ type: string; results?: { ok: boolean }[] }>) =>
      resolve(event.data);
  });
  port.postMessage({ type: "load", id: 1, sources });
  const reply = await loaded;
  if (!reply.results?.some((result) => result.ok)) throw new Error("No usable audio");
  const frames = Math.round(seconds * OUTPUT_SAMPLE_RATE);
  // One lane (stereo), as the mix's decode service fills it.
  const ring = AudioRing.create(2, frames + 1);
  const list = cuts ?? [{ source: 0, in: 0, out: 24 * 3600 * FLICKS_PER_SECOND, start: 0 }];
  port.postMessage({
    type: "fill",
    session: 1,
    from,
    lanes: [{ ring: ring.buffer, capacity: frames + 1, cuts: list }],
  });
  while (ring.readable < frames) await new Promise((r) => setTimeout(r, 20));
  port.postMessage({ type: "stop" });
  const samples = new Float32Array(frames);
  ring.read([samples, new Float32Array(frames)], 0, frames);
  port.close();
  return beepOnsets(samples, OUTPUT_SAMPLE_RATE);
}

let exporter: Exporter | null = null;
const getExporter = () => (exporter ??= createExporter());

/**
 * Exports into the browser's private file storage (automation cannot use a save dialog), then
 * streams the file to test-media/out/ through the dev server so ffprobe can check it.
 */
async function exportTest(
  sources: MediaInput[],
  cuts: Cut[],
  settings: ExportSettings,
  name: string,
  cancelAfterMs?: number,
  mix?: MixPlan,
) {
  const root = await navigator.storage.getDirectory();
  const file = await root.getFileHandle(name, { create: true });
  const progress: (ExportProgress & { atS: number; mainHeapMB: number | null })[] = [];
  const startedAt = performance.now();
  const job = getExporter().start({
    file,
    sources,
    cuts,
    settings,
    ...(mix ? { mix } : {}),
    onProgress: (p) => {
      const memory = (performance as { memory?: { usedJSHeapSize: number } }).memory;
      const mainHeapMB = memory ? Math.round(memory.usedJSHeapSize / 104857.6) / 10 : null;
      progress.push({
        ...p,
        atS: Math.round((performance.now() - startedAt) / 100) / 10,
        mainHeapMB,
      });
    },
  });
  if (cancelAfterMs !== undefined) setTimeout(() => job.cancel(), cancelAfterMs);
  const result = await job.done;
  let uploadedBytes: number | null = null;
  let fileStillThere = true;
  try {
    const written = await (await root.getFileHandle(name)).getFile();
    if (result.ok) {
      const reply = await fetch(`/__test-media/upload/${encodeURIComponent(name)}`, {
        method: "POST",
        body: written,
      });
      uploadedBytes = ((await reply.json()) as { bytes: number }).bytes;
    }
  } catch {
    fileStillThere = false;
  }
  return { result, progress, uploadedBytes, fileStillThere };
}

/** Compares the preview's and the export's composite of the same frames, byte by byte. */
async function parityTest(
  sources: MediaInput[],
  cuts: Cut[],
  settings: ExportSettings,
  times: number[],
) {
  await preview.load(sources, cuts);
  preview.setPreviewScale(1);
  const frames = [];
  for (const time of times) {
    const a = await preview.readFrame(time);
    const b = await getExporter().renderFrame(sources, cuts, settings, time);
    let maxDiff = 0;
    let differing = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
      if (d > 0) differing++;
      if (d > maxDiff) maxDiff = d;
    }
    frames.push({ time, sameSize: a.length === b.length, maxDiff, differing });
  }
  return frames;
}

/**
 * Drags the playhead for `seconds`, one scrub request per animation frame, sweeping back and forth
 * over `span` flicks from `from`. Measures main-thread frame times, then ends the drag and checks
 * that the resting picture is the exact frame for the last position.
 */
async function scrubTest(from: number, span: number, seconds = 4) {
  const frames: number[] = [];
  let last = performance.now();
  const startedAt = last;
  let target = from;
  await new Promise<void>((resolve) => {
    const step = (now: number) => {
      frames.push(now - last);
      last = now;
      const phase = ((now - startedAt) / 1000 / seconds) * 2;
      const tri = phase % 2 < 1 ? phase % 1 : 1 - (phase % 1);
      target = Math.round(from + tri * span);
      preview.scrub(target);
      if (now - startedAt < seconds * 1000) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
  const resting = await preview.scrubEnd();
  const frame = FLICKS_PER_SECOND / 60;
  return {
    requests: frames.length,
    maxUiFrameMs: Math.round(Math.max(...frames.slice(1)) * 10) / 10,
    uiFramesOver20ms: frames.slice(1).filter((ms) => ms > 20).length,
    /** When the slow frames happened, in ms from the start of the drag. */
    slowFramesAtMs: frames
      .map((ms, i) => ({ ms, at: frames.slice(0, i + 1).reduce((sum, x) => sum + x, 0) }))
      .slice(1)
      .filter((frame) => frame.ms > 20)
      .map((frame) => Math.round(frame.at)),
    target,
    resting,
    exact: resting <= target && target < resting + frame,
  };
}

/**
 * Makes a proxy (S9.1) of the first `seconds` of `input` into the browser's private storage, for
 * the benchmark's proxied rows. Returns the proxy as a file and how long it took.
 */
async function makeProxy(input: MediaInput, name: string, seconds?: number) {
  const root = await navigator.storage.getDirectory();
  const target = await root.getFileHandle(name, { create: true });
  const proxies = createProxies();
  const started = performance.now();
  try {
    const result = await proxies.make(input, target, () => {}, {
      ...(seconds === undefined ? {} : { seconds }),
    }).done;
    if (!result.ok) throw new Error(result.reason === "failed" ? result.message : result.reason);
    return {
      file: await target.getFile(),
      frames: result.value.frames,
      bytes: result.value.bytes,
      ms: Math.round(performance.now() - started),
    };
  } finally {
    proxies.close();
  }
}

const results = {
  history,
  errors,
  projectChecks,
  main: () => ({ longTasks, maxTimerLagMs: Math.round(maxTimerLagMs) }),
  resetMain: () => {
    longTasks = 0;
    maxTimerLagMs = 0;
  },
  pause,
  decodedBeeps,
  stressList,
  shortClipList,
  layerList,
  exportTest,
  planMix,
  createProber,
  AnalysisCache,
  readPeaks,
  savePeaks,
  parityTest,
  scrubTest,
  makeProxy,
  FLICKS_PER_SECOND,
};
/**
 * Benchmark (R.2): gives the renderer the app's own effects and returns how a clip names each
 * (`{ id, key, use }`), so a benchmark can put a stack of them on layers. Loaded on first use.
 */
async function benchEffects(ids: string[]) {
  const { effectItemKey } = await import("@renderly/core");
  const { loadBuiltin } = await import("./golden-builtin");
  const items = await loadBuiltin();
  return ids.map((id, n) => {
    const item = items.find((i) => i.item.id === id);
    if (!item) throw new Error(`no builtin effect ${id}`);
    const use = {
      id: `bench${n}`.padEnd(16, "0"),
      pack: item.pack,
      item: item.item.id,
      version: item.version,
      hash: "",
      params: {},
      seed: 0x0b111e55 + n,
      rate: [60, 1] as [number, number],
    };
    preview.setEffectItem(effectItemKey(use), item);
    return { id, key: effectItemKey(use), use };
  });
}

/**
 * Benchmark (S9.3, decision 0055): renders the first `seconds` of `cuts` for playback, range by
 * range through the export worker into browser storage, and gives them to the preview. `effects`
 * as `benchEffects` returns them. Returns how fast that went and how large the files are.
 */
async function benchPrerender(
  sources: MediaInput[],
  cuts: Cut[],
  size: { width: number; height: number; fps: number },
  seconds: number,
  effects: { key: string; use: { item: string } }[],
) {
  const { cacheEncoding, encodingName, rangeAt, rangeFrames } = await import("@renderly/engine");
  const { loadBuiltin } = await import("./golden-builtin");
  const items = await loadBuiltin();
  const encoding = await cacheEncoding(size.width, size.height);
  if (!encoding) throw new Error("no encoder for rendered ranges");
  const root = await navigator.storage.getDirectory();
  const settings: ExportSettings = {
    ...size,
    videoBitrate: 0,
    audioBitrate: 0,
    effects: Object.fromEntries(
      effects.map(({ key, use }) => {
        const item = items.find((i) => i.item.id === use.item);
        if (!item) throw new Error(`no builtin effect ${use.item}`);
        return [key, item];
      }),
    ),
  };
  const open = getExporter().prerender({ sources, cuts, settings, encoding });
  const fps = [size.fps, 1] as const;
  const duration = seconds * FLICKS_PER_SECOND;
  const ranges: CachedRange[] = [];
  let bytes = 0;
  const started = performance.now();
  for (let i = 0; i * rangeFrames(fps) < seconds * size.fps; i++) {
    const { from, to, frames } = rangeAt(i, fps, duration);
    const file = await root.getFileHandle(`bench-range-${i}.mp4`, { create: true });
    bytes += (await open.range({ from, frames, file })) ?? 0;
    ranges.push({ key: `bench-${i}`, file: await file.getFile(), start: from, end: to });
  }
  const ms = performance.now() - started;
  open.close();
  return {
    ranges,
    encoding: encodingName(encoding),
    fps: Math.round((seconds * size.fps * 1000) / ms),
    mbPerMinute: Math.round((bytes / 1048576 / seconds) * 600) / 10,
  };
}

/**
 * Benchmark (S7.2): a real project, evaluated by core, with a compound clip of three 1080p layers
 * (a full-frame one and two smaller, overlapping, one multiplied) over a full-frame 1080p layer;
 * the compound is turned, cropped and at 85% opacity, so it is drawn isolated through its
 * intermediate. Returns the edit list the evaluator lowers it to, for `preview.load`.
 */
async function benchCompound(seconds: number): Promise<Cut[]> {
  const core = await import("@renderly/core");
  const { cutsFromGraph } = await import("@renderly/engine");
  const id = (p: string) => p.padEnd(16, "0");
  const S = 705_600_000;
  // Every layer reads inside the one-minute test file: the last from 25 s for at most 32 s.
  const length = Math.round((seconds + 2) * 60) * (S / 60);
  const clip = (name: string, inFrame: number, transform: Record<string, unknown> = {}) => ({
    id: id(`c${name}`),
    media: id("mb"),
    start: 0,
    duration: length,
    in: inFrame * (S / 60),
    speed: 1,
    enabled: true,
    components: Object.keys(transform).length ? [{ type: "transform", ...transform }] : [],
  });
  const project = core.projectSchema().parse({
    format: "renderly",
    version: core.CURRENT_VERSION,
    id: id("pj"),
    name: "Bench",
    revision: 0,
    media: [
      {
        id: id("mb"),
        name: "b.mp4",
        link: "handle",
        path: "b.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 60 * S,
        video: { width: 1920, height: 1080, fps: [60, 1], codec: "avc" },
      },
    ],
    sequences: [
      {
        id: id("sq"),
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [60, 1],
        tracks: [
          { id: id("tv1"), kind: "video", clips: [clip("base", 0)] },
          {
            id: id("tv2"),
            kind: "video",
            clips: [
              {
                id: id("ck"),
                sequence: id("nq"),
                start: 0,
                duration: length,
                in: 0,
                speed: 1,
                enabled: true,
                components: [
                  {
                    type: "transform",
                    position: [0.1, 0.05],
                    scale: [0.7, 0.7],
                    rotation: 6,
                    opacity: 0.85,
                  },
                  { type: "crop", left: 0.05, top: 0.05, right: 0.05, bottom: 0.05 },
                ],
              },
            ],
          },
        ],
      },
      {
        id: id("nq"),
        name: "Nest",
        width: 1920,
        height: 1080,
        fps: [60, 1],
        tracks: [
          { id: id("tn1"), kind: "video", clips: [clip("n1", 360)] },
          {
            id: id("tn2"),
            kind: "video",
            clips: [clip("n2", 900, { position: [-0.2, -0.15], scale: [0.5, 0.5] })],
          },
          {
            id: id("tn3"),
            kind: "video",
            clips: [clip("n3", 1500, { position: [0.15, 0.1], scale: [0.55, 0.55] })].map((c) => ({
              ...c,
              components: [...c.components, { type: "blend", mode: "multiply" }],
            })),
          },
        ],
      },
    ],
  });
  return cutsFromGraph(core.evaluateSequence(project, id("sq")), () => 0);
}

/**
 * Benchmark (S7.4): a real project, evaluated by core, with ten layers (a full-frame 4K clip, five
 * stickers and four texts) under a camera that pushes in, travels and turns on keys all the way.
 * Returns the edit list the evaluator lowers it to, for `preview.load`.
 */
async function benchCamera(seconds: number, motionBlur: boolean): Promise<Cut[]> {
  const core = await import("@renderly/core");
  const { cutsFromGraph } = await import("@renderly/engine");
  const id = (p: string) => p.padEnd(16, "0");
  const S = 705_600_000;
  const length = Math.round((seconds + 4) * 60) * (S / 60);
  const span = { start: 0, duration: length, in: 0, speed: 1, enabled: true };
  const place = (n: number, scale: number) => ({
    type: "transform",
    position: [((n % 5) - 2) * 0.18, n < 5 ? -0.25 : 0.25],
    scale: [scale, scale],
  });
  const steps = Math.ceil(length / (2 * S));
  const keys = (v: (i: number) => unknown) =>
    Array.from({ length: steps + 1 }, (_, i) => ({ t: i * 2 * S, v: v(i), ease: "auto" }));
  const text = core.componentDefaults("text") as { style: Record<string, unknown> };
  const tracks = [
    {
      id: id("tv"),
      kind: "video",
      clips: [{ ...span, id: id("cv"), media: id("mb"), components: [] }],
    },
    ...Array.from({ length: 5 }, (_, n) => ({
      id: id(`ts${n}`),
      kind: "video",
      clips: [
        {
          ...span,
          id: id(`cs${n}`),
          sticker: { pack: "builtin.stickers", item: "bench-ring", version: "1.0.0" },
          components: [place(n, 0.2)],
        },
      ],
    })),
    ...Array.from({ length: 4 }, (_, n) => ({
      id: id(`tx${n}`),
      kind: "text",
      clips: [
        {
          ...span,
          id: id(`cx${n}`),
          components: [
            place(5 + n, 1),
            {
              ...text,
              content: `Layer ${n + 1}`,
              style: {
                ...text.style,
                font: { family: "Noto Sans", weight: 400, italic: false },
                size: 60,
              },
            },
          ],
        },
      ],
    })),
    {
      id: id("te"),
      kind: "effect",
      clips: [
        {
          ...span,
          id: id("cam"),
          components: [
            {
              type: "camera",
              motionBlur,
              keys: {
                scale: keys((i) => (i % 2 ? [0.4, 0.4] : [0.9, 0.9])),
                position: keys((i) => [Math.cos(i) * 0.15, Math.sin(i) * 0.1]),
                rotation: keys((i) => (i % 2 ? 8 : -8)),
              },
            },
          ],
        },
      ],
    },
  ];
  const project = core.projectSchema().parse({
    format: "renderly",
    version: core.CURRENT_VERSION,
    id: id("pj"),
    name: "Bench",
    revision: 0,
    media: [
      {
        id: id("mb"),
        name: "a.mp4",
        link: "handle",
        path: "a.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 420 * S,
        video: { width: 3840, height: 2160, fps: [60, 1], codec: "avc" },
      },
    ],
    sequences: [{ id: id("sq"), name: "Main", width: 3840, height: 2160, fps: [60, 1], tracks }],
  });
  return cutsFromGraph(core.evaluateSequence(project, id("sq")), () => 0);
}

Object.assign(window, {
  previewResults: results,
  preview,
  benchEffects,
  benchCompound,
  benchCamera,
  benchPrerender,
});

$("open").addEventListener("click", () => void open());
$("play").addEventListener("click", () => preview.play(playhead));
$("pause").addEventListener("click", () => void pause());
$("start").addEventListener("click", () => {
  playhead = 0;
  void preview.seek(0);
});
$<HTMLSelectElement>("scale").addEventListener("change", (event) => {
  preview.setPreviewScale(Number((event.target as HTMLSelectElement).value) as PreviewScale);
});
$("lose").addEventListener("click", () => preview.loseContext(1000));

// The test-media list exists only on the dev server; a production build uses the file picker.
const list = (await fetch("/__test-media/list")
  .then((response) => response.json())
  .catch(() => [])) as { name: string }[];
for (const { name } of list) mediaSelect.append(new Option(name, name));

// For the benchmark runner: when the page became usable, in ms since navigation started.
Object.assign(window, { pageReadyAt: performance.now() });
