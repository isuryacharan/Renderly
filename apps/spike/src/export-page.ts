// Parallel export (S9.4, decision 0051), driven through `window.exportBench`: timelines that are
// bound by different things (the encoder, decoding, drawing, texts, sound), exported into the
// browser's private storage.

import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./spike.css";
import { effectItemKey } from "@renderly/core";
import { OUTPUT_SAMPLE_RATE, planMix, type MixPlan } from "@renderly/audio";
import type { AudioGraph } from "@renderly/core";
import {
  createExporter,
  type Cut,
  type Exporter,
  type ExportJob,
  type ExportProgress,
  type ExportResult,
  type ExportSettings,
} from "@renderly/engine";
import type { MediaInput } from "@renderly/media";
import { loadScriptedPack } from "@renderly/packs/scripted";
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, VideoSampleSink } from "mediabunny";
import { loadBuiltin } from "./golden-builtin";

const S = 705_600_000;

const SCRIPTED = import.meta.glob("../../../packs/scripted/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

function scriptedItems() {
  const loaded = loadScriptedPack(
    Object.fromEntries(
      Object.entries(SCRIPTED).map(([path, text]) => [
        path.replace("../../../packs/scripted/", ""),
        text,
      ]),
    ),
  );
  if (!loaded.ok) throw new Error(loaded.problems.join("; "));
  return loaded.items;
}

export interface BenchTimeline {
  sources: MediaInput[];
  cuts: Cut[];
  settings: ExportSettings;
  /** The sound; left out, layer 0's own. */
  mix?: MixPlan;
}

/**
 * Twelve tracks of sound with audio effects everywhere (decision 0047): an equaliser and a
 * compressor on every clip, a compressor and a limiter on every track and on the master.
 */
function chainedMix(seconds: number): MixPlan {
  const effect = (type: string, i: number, values: Record<string, unknown>) => ({
    type,
    id: String(i).padStart(16, "0"),
    enabled: true,
    values,
  });
  const eq = effect("audioEq", 1, { lowCut: true, lowCutFrequency: 90, peak1Gain: 4 });
  const compressor = effect("audioCompressor", 2, { threshold: -28, ratio: 4, knee: 6 });
  const limiter = effect("audioLimiter", 3, { ceiling: -1, release: 50 });
  const tracks = Array.from({ length: 12 }, (_, i) => i);
  const graph = {
    sequence: "s",
    tracks: tracks.map((i) => ({
      id: `t${i}`,
      name: "",
      kind: "audio",
      effects: [compressor, limiter],
    })),
    voices: tracks.map((track) => ({
      clip: `c${track}`,
      track,
      media: "e",
      stream: 0,
      in: track * 7 * S,
      start: 0,
      end: Math.round(seconds * S),
      gain: -18,
      pan: ((track % 5) - 2) / 2,
      channels: "stereo",
      fadeIn: S,
      fadeOut: S,
      fadeInCurve: "equalPower",
      fadeOutCurve: "sCurve",
      effects: [eq, compressor],
    })),
    duration: Math.round(seconds * S),
    masterEffects: [compressor, limiter],
  };
  return planMix(graph as unknown as AudioGraph, () => 0, OUTPUT_SAMPLE_RATE);
}

const media = (name: string): MediaInput => ({ url: `/__test-media/file/${name}` });
const settingsAt = (width: number, height: number, fps = 30): ExportSettings => ({
  width,
  height,
  fps,
  videoBitrate: Math.round(width * height * 4),
  audioBitrate: 192_000,
});

async function notoSans() {
  const bytes = new Uint8Array(await (await fetch("/__text-fonts/NotoSans.ttf")).arrayBuffer());
  return [
    {
      key: { family: "Noto Sans", weight: 400, italic: false },
      files: [{ subset: "", bytes }],
    },
  ];
}

const solid = (color: string) => ({
  kind: "solid" as const,
  color,
  stops: [
    { at: 0, color: "#ffffff" },
    { at: 1, color: "#9a9a9a" },
  ],
  angle: 90,
});

const textStyle = (size: number, decorated: boolean) => ({
  font: { family: "Noto Sans", weight: 400, italic: false },
  size,
  letterSpacing: 0,
  lineSpacing: 1.2,
  align: "center" as const,
  case: "none" as const,
  fill: solid("#ffffff"),
  strokes: decorated
    ? [{ color: "#000000", width: 8, join: "round" as const, position: "outside" as const }]
    : [],
  shadow: { enabled: decorated, color: "#000000b3", offset: [6, 6] as [number, number], blur: 16 },
  glow: { enabled: false, color: "#ffd060", radius: 24, strength: 0.6 },
  box: {
    enabled: false,
    color: "#000000b3",
    padding: [24, 12] as [number, number],
    radius: 8,
    extent: "block" as const,
  },
});

/** A wave through the characters, for as long as the text runs. */
const wave = {
  duration: 2 * S,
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
      },
    },
  ],
};

const textCut = (
  content: string,
  size: number,
  duration: number,
  layer: number,
  x: number,
  y: number,
  decorated: boolean,
) =>
  ({
    source: -1,
    in: 0,
    out: duration,
    start: 0,
    layer,
    muted: true,
    transform: { x, y },
    text: {
      content,
      style: textStyle(size, decorated),
      runs: [],
      boxMode: "auto",
      width: 1600,
      duration,
      animation: { loop: wave },
    },
  }) as unknown as Cut;

/** `count` cuts of `length` seconds each, at scattered places of `source`. */
const scattered = (source: number, count: number, length: number, layer = 0, span = 40): Cut[] =>
  Array.from({ length: count }, (_, i) => {
    const at = Math.round(((i * 17.3) % span) * 30) / 30;
    return {
      source,
      in: Math.round(at * S),
      out: Math.round((at + length) * S),
      start: Math.round(i * length * S),
      layer,
    };
  });

/** `count` clips on screen at once, cut half way through at different moments. */
const layered = async (count: number, seconds: number): Promise<BenchTimeline> => ({
  sources: [media("b_1080p60_h264_1min.mp4")],
  cuts: Array.from({ length: count }, (_, layer) => {
    const cut = Math.round((seconds / 2 + layer / 30) * 30) / 30;
    const transform = {
      x: ((layer % 4) - 1.5) / 4,
      y: (Math.floor(layer / 4) - 1.5) / 4,
      scale: 0.25,
    };
    const at = (start: number, end: number, from: number): Cut => ({
      source: 0,
      in: Math.round(from * S),
      out: Math.round((from + end - start) * S),
      start: Math.round(start * S),
      layer,
      transform,
    });
    return [at(0, cut, layer), at(cut, seconds, 20 + layer)];
  }).flat(),
  settings: settingsAt(1920, 1080),
});

const timelines: Record<string, (seconds: number) => Promise<BenchTimeline>> = {
  /** One 1080p60 clip cut every 4 s: bound by the encoder. */
  async plain(seconds) {
    return {
      sources: [media("e_1080p60_h264_12min.mp4")],
      cuts: scattered(0, Math.ceil(seconds / 4), 4, 0, 600),
      settings: settingsAt(1920, 1080),
    };
  },
  /** The same with twelve tracks of sound and effects on all of them: bound by the mix. */
  async sound(seconds) {
    const plain = await (timelines["plain"] as (s: number) => Promise<BenchTimeline>)(seconds);
    return { ...plain, mix: chainedMix(seconds) };
  },
  /** The same as a WebM: VP9 has no hardware encoder here, so it is bound by the CPU. */
  async vp9(seconds) {
    const plain = await (timelines["plain"] as (s: number) => Promise<BenchTimeline>)(seconds);
    return {
      ...plain,
      settings: {
        ...plain.settings,
        container: "webm",
        videoCodec: "vp9",
        videoBitrate: 4_000_000,
      },
    };
  },
  /** The WebM at 3840 × 2160. */
  async vp9uhd(seconds) {
    const vp9 = await (timelines["vp9"] as (s: number) => Promise<BenchTimeline>)(seconds);
    return {
      ...vp9,
      settings: { ...vp9.settings, width: 3840, height: 2160, videoBitrate: 16_000_000 },
    };
  },
  /** AV1 in a WebM (software where the machine has no hardware encoder for it). */
  async av1(seconds) {
    const vp9 = await (timelines["vp9"] as (s: number) => Promise<BenchTimeline>)(seconds);
    return { ...vp9, settings: { ...vp9.settings, videoCodec: "av1" } };
  },
  /** Scripted transitions end to end (a simulation in QuickJS on every frame): bound by scripts. */
  async scripted(seconds) {
    const items = scriptedItems();
    const item = items.find((i) => i.item.id === "smoke");
    if (!item) throw new Error("no scripted smoke");
    const key = `${item.pack}/${item.item.id}@${item.version}`;
    const cuts: Cut[] = [];
    // Clips of 2 s on layer 0; the second half of each runs under a transition to the next one.
    const source = (i: number) => Math.round((i * 7) % 50) * S;
    for (let i = 0; i < Math.ceil(seconds / 2); i++) {
      const start = 2 * i * S;
      cuts.push({ source: 0, in: source(i) + S, out: source(i) + 3 * S, start, layer: 0 });
      const use = {
        pack: item.pack,
        item: item.item.id,
        version: item.version,
        hash: "",
        params: {},
        easing: "linear" as const,
        overlap: true,
        seed: 0x1234 + i,
        rate: [30, 1] as [number, number],
      };
      if (i + 1 < Math.ceil(seconds / 2))
        cuts.push({
          source: 0,
          in: source(i + 1),
          out: source(i + 1) + S,
          start: start + S,
          layer: 1,
          pair: { layer: 0, start: start + S, at: start + 2 * S, end: start + 2 * S, use },
        });
    }
    return {
      sources: [media("b_1080p60_h264_1min.mp4")],
      cuts,
      settings: { ...settingsAt(1920, 1080), effects: { [key]: item } },
    };
  },
  /** 4K60 HEVC cut every 4 s, exported at 1080p30: bound by decoding. */
  async decode4k(seconds) {
    return {
      sources: [media("f_4k60_hevc_60mbps_3min.mp4")],
      cuts: scattered(0, Math.ceil(seconds / 4), 4, 0, 160),
      settings: settingsAt(1920, 1080),
    };
  },
  /** The same from 4K60 H.264. */
  async decode4kAvc(seconds) {
    const hevc = await (timelines["decode4k"] as (s: number) => Promise<BenchTimeline>)(seconds);
    return { ...hevc, sources: [media("g_4k60_h264_50mbps_3min.mp4")] };
  },
  /** Four, eight and fourteen 1080p60 clips on screen at once, each from its own place. */
  layers4: (seconds) => layered(4, seconds),
  layers8: (seconds) => layered(8, seconds),
  layers14: (seconds) => layered(14, seconds),
  /** Three 1080p layers with five effects each. */
  async effects(seconds) {
    const items = await loadBuiltin();
    const ids = ["vhs-tape", "film-grain", "rgb-glitch", "vignette", "light-leaks"];
    const uses = ids.map((id, n) => {
      const item = items.find((i) => i.item.id === id);
      if (!item)
        throw new Error(`no builtin effect ${id}: ${items.map((i) => i.item.id).join(", ")}`);
      const use = {
        id: `bench${n}`.padEnd(16, "0"),
        pack: item.pack,
        item: item.item.id,
        version: item.version,
        enabled: true,
        hash: "",
        params: {},
        seed: 0x0b111e55 + n,
        rate: [30, 1] as [number, number],
      };
      return { use, item, key: effectItemKey(use) };
    });
    const place = [
      {},
      { x: -0.25, y: -0.25, scale: 0.45 },
      { x: 0.25, y: 0.25, scale: 0.45, opacity: 0.85 },
    ];
    return {
      sources: [media("e_1080p60_h264_12min.mp4"), media("b_1080p60_h264_1min.mp4")],
      cuts: place.flatMap((transform, layer) =>
        scattered(layer === 1 ? 1 : 0, Math.ceil(seconds / 5), 5, layer, 40).map((cut) => ({
          ...cut,
          transform: { ...transform, effects: uses.map((u) => u.use) },
        })),
      ) as Cut[],
      settings: {
        ...settingsAt(1920, 1080),
        effects: Object.fromEntries(uses.map((u) => [u.key, u.item])),
      },
    };
  },
  /** Sixty texts, each character moving, over a 1080p clip: bound by the worker's JavaScript. */
  async texts(seconds) {
    const duration = Math.round(seconds * S);
    return {
      sources: [media("b_1080p60_h264_1min.mp4")],
      cuts: [
        ...scattered(0, Math.ceil(seconds / 5), 5),
        ...Array.from({ length: 60 }, (_, i) =>
          textCut(
            `Animated title number ${i + 1} over the picture`,
            30,
            duration,
            i + 1,
            ((i % 4) + 0.5) / 4 - 0.5,
            (Math.floor(i / 4) + 0.5) / 15 - 0.5,
            i % 4 === 0,
          ),
        ),
      ],
      settings: { ...settingsAt(1920, 1080), fonts: await notoSans() },
    };
  },
};

interface RunOptions {
  /** 1 is a single pass; left out, the app's own choice for this machine. */
  workers?: number;
  /** Hash the pixels of every frame given to the encoder. */
  hash?: boolean;
  /** Timeline range in seconds. */
  range?: [number, number];
  settings?: Partial<ExportSettings>;
}

const build = (name: string, seconds: number) => {
  const make = timelines[name];
  if (!make) throw new Error(`no timeline ${name}`);
  return make(seconds);
};
const store = () => navigator.storage.getDirectory();

/** The exports started by `start`, by file name. */
const running = new Map<
  string,
  { exporter: Exporter; job: ExportJob; progress: ExportProgress[]; done: Promise<Finished> }
>();
interface Finished {
  ms: number;
  result: ExportResult;
}

/** Starts an export of a timeline into the file `file`; `finish` waits for it. */
async function start(file: string, name: string, seconds: number, options: RunOptions = {}) {
  const { sources, cuts, settings, mix } = await build(name, seconds);
  const handle = await (await store()).getFileHandle(file, { create: true });
  const exporter = createExporter();
  const progress: ExportProgress[] = [];
  const began = performance.now();
  const job = exporter.start({
    file: handle,
    sources,
    cuts,
    settings: {
      ...settings,
      ...options.settings,
      ...(options.hash ? { hashFrames: true } : {}),
      ...(options.range ? { range: { from: options.range[0] * S, to: options.range[1] * S } } : {}),
    },
    ...(mix ? { mix } : {}),
    ...(options.workers === undefined ? {} : { workers: options.workers }),
    onProgress: (p) => progress.push(p),
  });
  const done = job.done.then((result) => {
    const ms = performance.now() - began;
    exporter.dispose();
    return { ms, result };
  });
  running.set(file, { exporter, job, progress, done });
}

/** Waits for an export: its time and result, and how its progress went. */
async function finish(file: string) {
  const run = running.get(file);
  if (!run) throw new Error(`no export ${file}`);
  const finished = await run.done;
  running.delete(file);
  return { ...finished, progress: run.progress };
}

async function exportTo(file: string, name: string, seconds: number, options?: RunOptions) {
  await start(file, name, seconds, options);
  return finish(file);
}

/** Whether `file` is there (a cancelled or failed export removes it). */
const exists = async (file: string) =>
  (await store()).getFileHandle(file).then(
    () => true,
    () => false,
  );

const open = async (file: string) =>
  new Input({
    source: new BlobSource(await (await (await store()).getFileHandle(file)).getFile()),
    formats: ALL_FORMATS,
  });

/** Decodes a file back: every frame's time, the keyframes, the sound's length. */
async function inspect(file: string) {
  const input = await open(file);
  const video = await input.getPrimaryVideoTrack();
  const audio = await input.getPrimaryAudioTrack();
  if (!video) throw new Error("no video track");
  const times: number[] = [];
  for await (const sample of new VideoSampleSink(video).samples()) {
    times.push(sample.timestamp);
    sample.close();
  }
  const keyframes: number[] = [];
  let packets = 0;
  for await (const packet of new EncodedPacketSink(video).packets()) {
    if (packet.type === "key") keyframes.push(packet.timestamp);
    packets++;
  }
  const size = (await (await (await store()).getFileHandle(file)).getFile()).size;
  return {
    times,
    packets,
    keyframes,
    size,
    duration: await video.computeDuration(),
    audio: audio ? await audio.computeDuration() : null,
  };
}

/**
 * How close the decoded frames `at` are to what was drawn (PSNR of the luma, in dB): the export
 * path draws each again, and both are read through the same canvas.
 */
async function quality(
  file: string,
  name: string,
  seconds: number,
  at: number[],
  settings?: Partial<ExportSettings>,
) {
  const timeline = await build(name, seconds);
  const full = { ...timeline.settings, ...settings };
  const { width, height, fps } = full;
  const exporter = createExporter();
  const input = await open(file);
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error("no video track");
  const sink = new VideoSampleSink(track);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("no 2d canvas");
  const luma = (p: Uint8ClampedArray | Uint8Array, i: number) =>
    0.2126 * (p[i] ?? 0) + 0.7152 * (p[i + 1] ?? 0) + 0.0722 * (p[i + 2] ?? 0);
  const out: number[] = [];
  for (const k of at) {
    const drawn = await exporter.renderFrame(
      timeline.sources,
      timeline.cuts,
      full,
      Math.round((k * S) / fps),
    );
    const sample = await sink.getSample((k + 0.5) / fps);
    if (!sample) throw new Error(`no frame ${k}`);
    sample.draw(context, 0, 0, width, height);
    sample.close();
    const { data } = context.getImageData(0, 0, width, height);
    let sum = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const d = luma(data, (y * width + x) * 4) - luma(drawn, ((height - 1 - y) * width + x) * 4);
        sum += d * d;
      }
    out.push(10 * Math.log10((255 * 255) / Math.max(1e-9, sum / (width * height))));
  }
  exporter.dispose();
  return out;
}

const hooks = { timelines, running, start, finish, exportTo, exists, inspect, quality };
declare global {
  interface Window {
    exportBench: typeof hooks;
  }
}
Object.assign(window, { exportBench: hooks, pageReadyAt: performance.now() });
