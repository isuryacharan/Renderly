// The export worker: decodes the edit list with its own decoders, composites every output frame
// with the same uploader and compositor as the preview, encodes with VideoEncoder / AudioEncoder
// (through mediabunny) and streams the MP4 to a writable file. Memory stays flat: frames are
// produced one at a time with encoder back-pressure, audio goes through a small ring in fixed
// chunks, and the file is written as it grows (the index goes at the end).
//
// S2.8: the container (MP4, MOV, WebM, Matroska; WAV and Ogg for sound only; GIF), the codecs, a
// quality or a bitrate, the frame rate (NTSC rates included) and a range of the timeline are
// settings; a job can be paused. A GIF goes through the same loop: each composited frame is read
// back and written by our own encoder (gif.ts).
//
// S9.4 (decision 0051): an export that gains from it is split into chunks that other
// export workers ("helpers", this same code and this same `Job`) render and encode side by side;
// this worker mixes the sound once and writes everything to the one file, in order
// (export-plan.ts, export-chunks.ts).
//
// Jobs follow the shared job protocol (core `jobs.ts`): progress, pause, cancel, typed result.

import type { LutData } from "./grade-shader";
import type { MediaImageData } from "./media-images";
import type { StickerData } from "./sticker-runtime";
import type { BackgroundImageData } from "./background-image";
import { textMaskDraw } from "./mask-text";
import type { TextFontData, TextItemData } from "./text-layouts";
import {
  cutEnd,
  LaneMix,
  laneRings,
  mixStart,
  LoudnessMeter,
  NoiseProfiler,
  type LoudnessResult,
  OUTPUT_SAMPLE_RATE,
  padTo,
  planFromCuts,
  serveAudioDecoder,
  toFrames,
  type MixPlan,
} from "@renderly/audio";
import {
  DecodeClient,
  FLICKS_PER_SECOND,
  type DecodedFrame,
  type Endpoint,
  type MediaInput,
  type OpenResult,
} from "@renderly/media";
import {
  AudioSample,
  AudioSampleSource,
  EncodedPacket,
  EncodedVideoPacketSource,
  MkvOutputFormat,
  MovOutputFormat,
  Mp4OutputFormat,
  NullTarget,
  OggOutputFormat,
  Output,
  Quality,
  QUALITY_HIGH,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  QUALITY_VERY_HIGH,
  StreamTarget,
  VideoSample,
  VideoSampleSource,
  WavOutputFormat,
  WebMOutputFormat,
  type AudioCodec,
  type OutputFormat,
  type VideoCodec,
} from "mediabunny";
import type { BackgroundSettings, GraphText } from "@renderly/core";
import * as THREE from "three";
import { BLACK_BACKGROUND } from "./blend";
import { Compositor, type PackItemData } from "./compositor";
import {
  ChunkCoordinator,
  ChunkFailure,
  type ChunkHelper,
  type FromHelper,
  type ToHelper,
} from "./export-chunks";
import { KEYFRAME_SECONDS, planChunks, videoBitrate } from "./export-plan";
import { FrameQueue } from "./frame-queue";
import { InputClient } from "./input-client";
import {
  givePersons,
  pictured,
  personNeeds,
  personNeedsAhead,
  type Pictured,
} from "./person-input";
import { FrameUploader } from "./frame-upload";
import { GifWriter, gifDelays } from "./gif";
import { containRect } from "./layout";
import { BASE_DECODERS, framesEach } from "./export-plan";
import { MemoryBudget, decodedFrameBytes } from "./memory";
import { CACHE_KEY_EVERY, type CacheEncoding } from "./prerender";
import { Presenter } from "./present";
import { Retimer } from "./retime";
import { drawRetimed, readOf, seekRun } from "./retime-layer";
import {
  runIdAt,
  sourceTime,
  shownTime,
  timelineDuration,
  timelineTime,
  toTimeline,
  wantedRuns,
  type Cut,
  type Run,
  type Timeline,
  runDraw,
  frameDraws,
  stickerDraws,
  toTransform,
} from "./timeline";

/** Where the export goes: a video container, a sound-only one, or an animated GIF. */
/** Why an export cannot start while texts' fonts are missing (the job's failure message). */
export function fontsMissingMessage(missing: readonly string[]): string {
  return `The fonts of some texts are not loaded (${missing.join(", ")}), so they would be left out of the export. Try again once they have loaded.`;
}

export type ExportContainer = "mp4" | "mov" | "webm" | "mkv" | "wav" | "ogg" | "gif";

/** A quality target instead of a bitrate (mediabunny scales it to the size and frame rate). */
export type ExportQuality = "low" | "medium" | "high" | "very-high";

export interface ExportSettings {
  width: number;
  height: number;
  /** Whole frames per second; FLICKS_PER_SECOND must be divisible by it (24, 25, 30, 50, 60). */
  fps: number;
  /** An exact rate such as [30000, 1001]; wins over `fps`. One frame must be whole flicks. */
  frameRate?: readonly [number, number];
  videoBitrate: number;
  audioBitrate: number;
  /** Default "mp4". */
  container?: ExportContainer;
  /** Default "avc". */
  videoCodec?: VideoCodec;
  /** Default "aac" ("pcm-s16" in WAV, "opus" in Ogg). */
  audioCodec?: AudioCodec;
  /** When given, the video aims for this quality and `videoBitrate` is ignored. */
  quality?: ExportQuality;
  /** Timeline times [from, to) in flicks; left out, the whole sequence and its sound. */
  range?: { from: number; to: number };
  /**
   * The sequence's length when it runs past the cuts given (clips left out of the picture, such
   * as captions exported only as a subtitle file): the export still runs to it.
   */
  duration?: number;
  /** What fills the frame behind the clips; black when left out. */
  background?: BackgroundSettings;
  /** Sound only: no video track (the pictures are not rendered). */
  audioOnly?: boolean;
  /** Colour lookup tables the clips name, by id (S2.6). */
  luts?: Record<string, LutData>;
  /** Pack effects the clips name, by pack/item@version (S3.2). */
  effects?: Record<string, PackItemData>;
  /** Sticker items the sticker clips name, by pack/item@version (S3.10). */
  stickers?: Record<string, StickerData>;
  /** The image files image clips show, by their key (`mediaImageKey`, decision 0064). */
  images?: Record<string, MediaImageData>;
  /** The picture of a picture background (version 18), by its file. */
  backgroundImages?: Record<string, BackgroundImageData>;
  /** Fonts text clips use (S4.3), carried in the export's snapshot. */
  fonts?: TextFontData[];
  /** Text-related pack items texts name (S4.5 text animations, S4.8 caption styles), by key. */
  textItems?: Record<string, TextItemData>;
  /** Tests: returns a hash of every frame's pixels as given to the encoder (slow). */
  hashFrames?: boolean;
}

/**
 * Where an export's time goes, in ms: waiting for decoded frames, drawing (uploads, texts,
 * compositing), making the frame for the encoder, waiting for the encoder, and the sound.
 */
export interface ExportStages {
  decode: number;
  draw: number;
  frame: number;
  encode: number;
  audio: number;
}

export type ExportResult =
  | {
      ok: true;
      frames: number;
      seconds: number;
      heapStartMB: number | null;
      heapPeakMB: number | null;
      gpuPeakMB: number;
      /** Where the time went, in ms, summed over the workers (benchmarks read it). */
      stages: ExportStages;
      /** Workers that rendered and encoded: 1 is a single pass. */
      workers: number;
      /** Output frames where a chunk other than the first begins. */
      joins?: number[];
      /** Why workers were let go part way, if any were (their chunks were done again). */
      retired?: string[];
      /** With `hashFrames`: one hash per output frame. */
      frameHashes?: number[];
    }
  | { ok: false; reason: "cancelled" }
  /**
   * `gpuLost`: the GPU context was lost part way (decision 0021); `crashed`: the export's worker
   * died (decision 0022). Running it again may well work after either.
   */
  | { ok: false; reason: "failed"; message: string; gpuLost?: true; crashed?: boolean };

/**
 * Why an export stopped when its GPU context was lost: the frames after the loss would be blank,
 * so it fails cleanly (the partial file removed) instead of writing them.
 */
export const GPU_LOST_MESSAGE =
  "The graphics processor was reset during the export, so it stopped and the unfinished file was removed";

export type ToExporter =
  /** Decoders for this worker, added to those it has. */
  | { type: "init"; decoders: MessagePort[] }
  /** Where AI inputs come from (S11.1, input-client.ts): the app's input service. */
  | { type: "inputs"; port: MessagePort }
  | {
      type: "start";
      id: number;
      file: FileSystemFileHandle;
      sources: MediaInput[];
      cuts: Cut[];
      settings: ExportSettings;
      /** The sound; left out, layer 0's unmuted cuts at full volume. */
      mix?: MixPlan;
      /** Other export workers to render and encode on (S9.4); left out, a single pass. */
      helpers?: MessagePort[];
    }
  /** Makes this worker a helper of another export worker, reached through `port`. */
  | { type: "help"; port: MessagePort }
  /** The worker behind `helpers[helper]` of export `id` died. */
  | { type: "helper-lost"; id: number; helper: number; reason: string }
  | { type: "cancel"; id: number }
  /**
   * Test hook: loses export `id`'s GPU context, as a graphics-process crash would: now, or just
   * before frame `atFrame` is drawn.
   */
  | { type: "lose-context"; id: number; atFrame?: number }
  /** Holds an export where it is (`paused`), or lets it go on. */
  | { type: "pause"; id: number; paused: boolean }
  /**
   * Prerendering (S9.3, decision 0055): opens a timeline whose ranges are then asked for one by one,
   * each drawn as an export of it would be and written to a file of its own, pictures only.
   */
  | {
      type: "prerender-open";
      id: number;
      sources: MediaInput[];
      cuts: Cut[];
      settings: ExportSettings;
      encoding: CacheEncoding;
    }
  /** The range's frames from timeline time `from`; answered by "prerendered". */
  | {
      type: "prerender-range";
      id: number;
      from: number;
      frames: number;
      file: FileSystemFileHandle;
    }
  | { type: "prerender-close"; id: number }
  /** Null test: mixes `frames` samples from timeline time `from` exactly as export would. */
  | {
      type: "render-audio";
      id: number;
      sources: MediaInput[];
      mix: MixPlan;
      from: number;
      frames: number;
    }
  /**
   * Loudness (S8.1): measures the mix of timeline [from, to) (flicks) as export makes it. Progress
   * counts seconds; cancel by id ends it with a null result.
   */
  | {
      type: "measure-loudness";
      id: number;
      sources: MediaInput[];
      mix: MixPlan;
      from: number;
      to: number;
    }
  /** Noise reduction (S8.3): what the noise of that mix is like; as `measure-loudness` otherwise. */
  | {
      type: "measure-noise";
      id: number;
      sources: MediaInput[];
      mix: MixPlan;
      from: number;
      to: number;
    }
  /** Parity test: composite one frame exactly as export would, and return its pixels. */
  | {
      type: "render-frame";
      id: number;
      sources: MediaInput[];
      cuts: Cut[];
      settings: ExportSettings;
      time: number;
    };

export type FromExporter =
  | {
      type: "progress";
      id: number;
      frames: number;
      total: number;
      heapMB: number | null;
      gpuMB: number;
      /** Sent once the job is holding at `frames` (paused): nothing more until it resumes. */
      held?: true;
    }
  | { type: "done"; id: number; result: ExportResult }
  | { type: "frame"; id: number; pixels: Uint8Array; width: number; height: number }
  | { type: "audio"; id: number; left: Float32Array; right: Float32Array }
  /** A prerendered range's end: the file's bytes, or why there is none (null: it was closed). */
  | { type: "prerendered"; id: number; bytes: number; error?: string | null }
  /** A loudness measurement's end: null when it was cancelled. */
  | { type: "loudness"; id: number; result: LoudnessResult | null }
  /** A noise profile, or null when there was too little sound to tell; `cancelled` when it was. */
  | { type: "noise"; id: number; profile: number[] | null; cancelled: boolean }
  | { type: "error"; id: number; message: string };

const PROGRESS_INTERVAL_MS = 500;

const QUALITIES: Record<ExportQuality, Quality> = {
  low: QUALITY_LOW,
  medium: QUALITY_MEDIUM,
  high: QUALITY_HIGH,
  "very-high": QUALITY_VERY_HIGH,
};

function outputFormat(container: ExportContainer): OutputFormat {
  switch (container) {
    case "mov":
      return new MovOutputFormat({ fastStart: false });
    case "webm":
      return new WebMOutputFormat();
    case "mkv":
      return new MkvOutputFormat();
    case "wav":
      return new WavOutputFormat();
    case "ogg":
      return new OggOutputFormat();
    default:
      return new Mp4OutputFormat({ fastStart: false });
  }
}

function defaultAudioCodec(container: ExportContainer): AudioCodec {
  if (container === "wav") return "pcm-s16";
  if (container === "ogg" || container === "webm" || container === "mkv") return "opus";
  return "aac";
}

/** The video encoder's settings: the same for a single pass and for every chunk. */
const videoEncoding = (settings: ExportSettings) => ({
  codec: settings.videoCodec ?? ("avc" as const),
  bitrate: settings.quality ? QUALITIES[settings.quality] : settings.videoBitrate,
  keyFrameInterval: KEYFRAME_SECONDS,
});

const rateOf = (settings: ExportSettings): readonly [number, number] =>
  settings.frameRate ?? [settings.fps, 1];

const emptyStages = (): ExportStages => ({ decode: 0, draw: 0, frame: 0, encode: 0, audio: 0 });

/** RGBA rows bottom first (as GL reads them) to top first. */
function flipRows(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const row = width * 4;
  const out = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++)
    out.set(pixels.subarray((height - 1 - y) * row, (height - y) * row), y * row);
  return out;
}
const AUDIO_CHUNK = 1024;
/**
 * How much earlier in the source a stream that starts inside a clip begins: more than rounding
 * between source and timeline times can hide, so the frame showing there is always decoded.
 */
const START_MARGIN = FLICKS_PER_SECOND / 50;
/** What reversed clips may hold in memory together, shared out evenly (256 MB each of four). */
const HOLD_BYTES = 1024 * 1024 * 1024;
const EXPORT_GPU_CEILING = 1536 * 1024 * 1024;

interface Slot {
  client: DecodeClient;
  source: number;
  /** The last stream given it, until that is retired. */
  owner: Stream | null;
  /** Settles once the last stream given this decoder has let go of it. */
  last: Promise<void>;
}

interface TimelineFrame {
  decoded: DecodedFrame;
  time: number;
  duration: number;
}

interface Stream {
  run: number;
  slot: Slot;
  queue: FrameQueue<TimelineFrame>;
  ended: boolean;
  stopped: boolean;
  /** When a frame was last asked of it, counted in requests. */
  asked: number;
  stop: () => void;
  /** Wakes whoever waits for the next frame or the end. */
  wake: (() => void) | null;
  /** Settles once the decoder has let go of this stream. */
  finished: Promise<void>;
}

/** What a helper needs to draw and encode any frame of the export. */
interface HelperJob {
  sources: MediaInput[];
  cuts: Cut[];
  settings: ExportSettings;
  /** Timeline time of output frame 0. */
  from: number;
}

/** What outside messages can do to a running export. */
interface Running {
  loseContext(atFrame?: number): void;
  pause(paused: boolean): void;
  helperLost(helper: number, reason: string): void;
}

/** JS heap of this worker in MB, where the browser reports it. */
function heapMB(): number | null {
  const memory = (performance as { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? Math.round((memory.usedJSHeapSize / 1048576) * 10) / 10 : null;
}

/**
 * The stream a range file is written through: on closing, its last box (an ignored `free` box)
 * takes the file's own length, so a file cut short later is told from a whole one (storage
 * ranges.ts `wholeRange` reads it).
 */
function withLength(writable: FileSystemWritableFileStream) {
  let end = 0;
  const stream = new WritableStream<{ data: Uint8Array<ArrayBuffer>; position: number }>({
    write: ({ data, position }) => {
      end = Math.max(end, position + data.byteLength);
      return writable.write({ type: "write", data, position });
    },
    close: async () => {
      const tail = new Uint8Array(16);
      const view = new DataView(tail.buffer);
      view.setUint32(0, tail.length);
      tail.set([0x66, 0x72, 0x65, 0x65], 4);
      view.setBigUint64(8, BigInt(end + tail.length));
      await writable.write({ type: "write", data: tail, position: end });
      end += tail.length;
      await writable.close();
    },
    abort: (reason) => writable.abort(reason),
  });
  return { stream, bytes: () => end };
}

export function serveExporter(endpoint: Endpoint): void {
  const slots: Slot[] = [];
  const cancelled = new Set<number>();
  const paused = new Set<number>();
  const running = new Map<number, Running>();
  const post = (message: FromExporter, transfer: Transferable[] = []) =>
    endpoint.postMessage(message, transfer);

  /** AI inputs (S11.1): null without an input service, and clips are drawn without them. */
  let inputs: InputClient | null = null;

  /** One export or parity render: its GL context, decoders and timeline. */
  class Job {
    readonly timeline: Timeline;
    readonly budget = new MemoryBudget(EXPORT_GPU_CEILING);
    readonly canvas: OffscreenCanvas;
    readonly renderer: THREE.WebGLRenderer;
    readonly uploader: FrameUploader;
    readonly compositor: Compositor;
    readonly presenter: Presenter;
    /** The GPU context was lost: every frame from then on would be wrong. */
    lost = false;
    /** Test hook: the frame before which the context is lost. */
    loseAt = -1;
    readonly streams = new Map<number, Stream>();
    readonly infos: (Extract<OpenResult, { ok: true }> | null)[] = [];
    /** The words of the clips' text masks (version 18). */
    readonly maskTexts: { text: GraphText; time: number }[];
    /** Per layer index: the run and frame interval in its target. */
    readonly shown: ({ run: number; time: number; duration: number } | null)[];
    /** Per layer index, under FPS lag: the run and hold start its picture is for. */
    readonly held: (string | null)[];
    /** What each layer's picture is of, for its person mask (S11.1). */
    readonly pictures = new Map<number, Pictured>();
    /** Why the last frame lacked person masks it reads, or null (S11.1). */
    personsMissing: string | null = null;
    /** True once the export is to stop: a frame no longer waits for its masks. */
    stopping: () => boolean = () => false;
    /** Pictures between source frames (S9.5), and per layer index the frame they start from. */
    readonly retimer: Retimer;
    readonly pairs: ({ run: number; a: TimelineFrame } | null)[];
    /** Time spent waiting for decoded frames, in ms. */
    waited = 0;
    /** Frames asked of the streams so far. */
    private asks = 0;
    /** The first decoding error, if any. */
    trouble: string | null = null;

    constructor(
      readonly sources: MediaInput[],
      cuts: Cut[],
      readonly settings: ExportSettings,
    ) {
      this.timeline = toTimeline(cuts);
      // Text masks (version 18) draw words too: their fonts are waited for with the texts'.
      this.maskTexts = cuts.flatMap((cut) => {
        const transform = toTransform(cut.transform);
        const size = { width: settings.width, height: settings.height };
        const placed = transform.mask && textMaskDraw(transform.mask, transform, [1, 1], size);
        return placed ? [{ text: placed.text, time: 0 }] : [];
      });
      this.shown = this.timeline.layers.map(() => null);
      this.held = this.timeline.layers.map(() => null);
      this.pairs = this.timeline.layers.map(() => null);
      this.canvas = new OffscreenCanvas(settings.width, settings.height);
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      });
      this.renderer.setPixelRatio(1);
      this.renderer.autoClear = false;
      this.renderer.setSize(settings.width, settings.height, false);
      this.canvas.addEventListener("webglcontextlost", () => (this.lost = true));
      this.uploader = new FrameUploader(this.renderer);
      this.retimer = new Retimer(this.renderer, this.budget);
      this.compositor = new Compositor(this.renderer, this.budget);
      this.compositor.resize({ width: settings.width, height: settings.height });
      this.compositor.setBackground(settings.background ?? BLACK_BACKGROUND);
      for (const [id, lut] of Object.entries(settings.luts ?? {})) this.compositor.setLut(id, lut);
      for (const [key, item] of Object.entries(settings.effects ?? {}))
        this.compositor.setEffectItem(key, item);
      for (const [key, item] of Object.entries(settings.stickers ?? {}))
        this.compositor.setSticker(key, item);
      for (const [key, image] of Object.entries(settings.images ?? {}))
        this.compositor.images.set(key, image);
      for (const [file, image] of Object.entries(settings.backgroundImages ?? {}))
        this.compositor.setBackgroundImage(file, image);
      this.compositor.setTextFonts(settings.fonts ?? []);
      for (const [key, item] of Object.entries(settings.textItems ?? {}))
        this.compositor.setTextItem(key, item);
      this.presenter = new Presenter(this.renderer);
    }

    async openSources(): Promise<void> {
      inputs?.forget();
      // Pack effects' images are decoded before the first frame, so every frame has them.
      await this.compositor.effectsReady();
      // So are stickers' pictures (every frame of an animated one).
      await this.compositor.stickersReady();
      // And the background picture.
      await this.compositor.backgroundReady();
      // And texts' fonts and layouts, so no frame is written without its text: an export whose
      // texts' fonts were not given (the editor still loading them) fails instead.
      const missing = await this.compositor.textReady(
        this.timeline.texts
          .flatMap(({ runs }) =>
            runs.flatMap((run) => (run.text ? [{ text: run.text, time: 0 }] : [])),
          )
          .concat(this.maskTexts),
      );
      if (missing.length > 0) throw new Error(fontsMissingMessage(missing));
      // The first decoder opens every source with pictures to show once, to learn sizes and
      // rotation. The others may have no picture at all: a song's file.
      const shown = new Set(this.timeline.runs.map((run) => run.source));
      const slot = slots[0];
      if (!slot) throw new Error("Exporter has no decoders");
      for (const [i, input] of this.sources.entries()) {
        if (!shown.has(i)) continue;
        const result = await slot.client.open(input, framesEach(slots.length));
        this.infos[i] = result.ok ? result : null;
        if (!result.ok) throw new Error(`Cannot open source ${i}: ${result.reason}`);
        slot.source = i;
      }
    }

    /** Forgets what is on screen, so the next frame may be any: nothing carries over to it. */
    async restart(): Promise<void> {
      const streams = [...this.streams.values()];
      for (const stream of streams) this.retire(stream);
      // The frames retimed layers start from are the old streams' (S9.5): they go back first, or
      // a stopped decoder waits for them.
      for (const i of this.pairs.keys()) this.dropPair(i);
      await Promise.all(streams.map((stream) => stream.finished));
      this.shown.fill(null);
      this.held.fill(null);
    }

    private idleSlot(source: number): Slot | null {
      // A stream that has ended keeps its decoder until its last frames are drawn: the next one
      // would wait for them to be given back, and their layer may come after its own.
      const idle = slots.filter(
        ({ owner, client }) => (!owner || owner.ended) && client.outstanding === 0,
      );
      return idle.find((slot) => slot.source === source) ?? idle[0] ?? null;
    }

    /** Keeps streams on the runs at `t` and the next ones; retires runs already finished. */
    schedule(t: number): void {
      const { current, ahead } = wantedRuns(this.timeline, t, {
        minAhead: 1,
        lookahead: 0,
        maxStreams: slots.length,
      });
      const wanted = new Set([...current, ...ahead]);
      for (const stream of [...this.streams.values()]) {
        if (!wanted.has(stream.run)) this.retire(stream);
      }
      for (const id of [...current, ...ahead]) this.ensure(id, t);
    }

    /**
     * Takes a decoder back for a run on screen at `t` when every one is busy: from the stream
     * prepared furthest ahead, else from the layer asked most recently. The layers are asked in
     * turn, so that one is needed again last. Its run starts again from the frame it is at when
     * its layer's turn comes, so any number of layers get their exact frames, only slower.
     */
    private makeRoom(id: number, t: number): void {
      const busy = slots.flatMap(({ owner }) => (owner && owner.run !== id ? [owner] : []));
      const start = (stream: Stream) => (this.timeline.runs[stream.run] as Run).start;
      const ahead = busy.filter((stream) => start(stream) > t);
      const pick =
        ahead.length > 0
          ? ahead.reduce((a, b) => (start(b) > start(a) ? b : a))
          : busy.reduce<Stream | null>((a, b) => (a && a.asked > b.asked ? a : b), null);
      if (pick) this.retire(pick);
    }

    private ensure(id: number, t: number): void {
      const run = this.timeline.runs[id];
      if (!run || this.streams.has(id)) return;
      const slot = this.idleSlot(run.source);
      if (!slot) return;
      const stream: Stream = {
        run: id,
        slot,
        queue: new FrameQueue<TimelineFrame>(),
        ended: false,
        stopped: false,
        asked: 0,
        stop: () => {},
        wake: null,
        finished: Promise.resolve(),
      };
      slot.owner = stream;
      this.streams.set(id, stream);
      const from = t > run.start ? Math.max(run.in, sourceTime(run, t) - START_MARGIN) : run.in;
      stream.finished = this.play(stream, run, from, slot.last).catch((error: unknown) => {
        // Retired: its file may have been closed under it.
        if (stream.stopped) return;
        this.ended(stream);
        this.trouble ??= `Run ${id}: ${String(error)}`;
        post({ type: "error", id: 0, message: `Run ${id}: ${String(error)}` });
      });
      slot.last = stream.finished;
    }

    /** Every frame of `stream` is in its queue. */
    private ended(stream: Stream): void {
      stream.ended = true;
      stream.wake?.();
    }

    /** `before`: what had the decoder last. A file is opened only once that has let go of it. */
    private async play(
      stream: Stream,
      run: Run,
      from: number,
      before: Promise<void>,
    ): Promise<void> {
      const { slot } = stream;
      if (slot.source !== run.source) {
        await before;
        if (stream.stopped) return;
      }
      if (slot.source !== run.source) {
        slot.source = -1;
        const result = await slot.client.open(
          this.sources[run.source] as MediaInput,
          framesEach(slots.length),
        );
        if (!result.ok) throw new Error(`Cannot open source ${run.source}`);
        slot.source = run.source;
      }
      if (stream.stopped) return;
      if (run.freeze) {
        // A freeze frame: one exact frame, shown for the whole run.
        const decoded = await seekRun(slot.client, run, run.in, "exact");
        if (decoded && !stream.stopped)
          stream.queue.push({ decoded, time: run.start, duration: run.end - run.start });
        else decoded?.release();
        this.ended(stream);
        return;
      }
      const onFrame = (decoded: DecodedFrame) => {
        if (stream.stopped) {
          decoded.release();
          return;
        }
        stream.queue.push({
          decoded,
          time: timelineTime(run, decoded.time),
          duration: timelineDuration(run, decoded.time, decoded.duration),
        });
        stream.wake?.();
      };
      const playback = slot.client.play(
        from,
        run.out,
        onFrame,
        0,
        readOf(run, HOLD_BYTES / Math.max(BASE_DECODERS, slots.length)),
      );
      stream.stop = playback.stop;
      await playback.done;
      this.ended(stream);
    }

    private retire(stream: Stream): void {
      stream.stopped = true;
      stream.stop();
      for (const frame of stream.queue.clear()) frame.decoded.release();
      // A stopped decoder may be waiting for a retimed layer's frame too.
      for (const [i, pair] of this.pairs.entries()) if (pair?.run === stream.run) this.dropPair(i);
      // Once its frames are gone, its decoder may be working for another.
      if (stream.slot.owner === stream) stream.slot.owner = null;
      this.streams.delete(stream.run);
      stream.wake?.();
    }

    /**
     * Waits until the frame showing at `t` on run `id` is certain (a later frame has arrived, or
     * the stream ended), then returns it, or null if the frame already uploaded still covers `t`.
     */
    private async frameAt(id: number, t: number): Promise<TimelineFrame | null> {
      for (;;) {
        const stream = this.streams.get(id);
        if (!stream) {
          this.ensure(id, t);
          if (this.streams.has(id)) continue;
          this.makeRoom(id, t);
          this.ensure(id, t);
          if (!this.streams.has(id)) await new Promise((resolve) => setTimeout(resolve, 2));
          continue;
        }
        stream.asked = ++this.asks;
        const later = hasLater(stream.queue, t);
        if (later || stream.ended) {
          const pick = stream.queue.take(t);
          for (const frame of pick.dropped) frame.decoded.release();
          return pick.frame;
        }
        // Frames already passed go back at once: the decoder has only a few out at a time, and
        // `t` can be further ahead than that (a fast clip, or the next hold under FPS lag).
        for (const frame of stream.queue.passed(t)) frame.decoded.release();
        await new Promise<void>((resolve) => {
          stream.wake = resolve;
          setTimeout(resolve, 50);
        });
      }
    }

    /** A retimed layer's picture at `t`, from the frame there and the one after it (S9.5). */
    private async drawRetimed(i: number, layer: number, id: number, t: number): Promise<void> {
      const run = this.timeline.runs[id] as Run;
      const asked = performance.now();
      const frame = await this.frameAt(id, shownTime(run, t));
      this.waited += performance.now() - asked;
      if (frame) {
        this.dropPair(i);
        this.pairs[i] = { run: id, a: frame };
      }
      const pair = this.pairs[i];
      const info = this.infos[run.source];
      if (!pair || !info) return;
      this.picture(layer, pictured(run, pair.a.decoded, info, this.settings));
      drawRetimed({
        retimer: this.retimer,
        compositor: this.compositor,
        uploader: this.uploader,
        layer,
        run,
        rotation: info.rotation,
        t,
        a: pair.a.decoded,
        b: this.streams.get(id)?.queue.peek()?.decoded ?? null,
      });
      this.shown[i] = { run: id, time: pair.a.time, duration: pair.a.duration };
    }

    private dropPair(i: number): void {
      this.pairs[i]?.a.decoded.release();
      this.pairs[i] = null;
    }

    /** Composites output frame time `t` into the canvas. */
    async render(t: number): Promise<void> {
      this.schedule(t);
      for (const [i, { layer }] of this.timeline.layers.entries()) {
        const id = runIdAt(this.timeline, i, t);
        if (this.pairs[i] && this.pairs[i]?.run !== id) this.dropPair(i);
        if (id < 0) {
          this.shown[i] = null;
          continue;
        }
        if (this.timeline.runs[id]?.retime) {
          await this.drawRetimed(i, layer, id, t);
          continue;
        }
        // Not retimed (any more): its pictures' memory goes back.
        this.retimer.release(layer);
        const asked = performance.now();
        const run = this.timeline.runs[id] as Run;
        // FPS lag: the picture of a hold is the one at its start (fps-lag.ts), wherever in the
        // hold drawing begins.
        const at = shownTime(run, t);
        const frame = await this.frameAt(id, at);
        this.waited += performance.now() - asked;
        const held = run.hold ? `${id}:${at}` : null;
        if (held !== null && held === this.held[i] && this.shown[i]?.run === id) {
          frame?.decoded.release();
          continue;
        }
        this.held[i] = held;
        if (!frame) continue; // the uploaded frame still covers t
        try {
          const info = this.infos[run.source];
          const target = this.compositor.layerTarget(layer);
          if (info && target) {
            this.compositor.setPictureBox(
              layer,
              this.uploader.upload(frame.decoded.frame, info.rotation, target, run.transform.fit),
            );
            this.picture(layer, pictured(run, frame.decoded, info, target));
          }
          this.shown[i] = { run: id, time: frame.time, duration: frame.duration };
        } finally {
          frame.decoded.release();
        }
      }
      const draws = this.timeline.layers.flatMap(({ layer }, i) => {
        const shown = this.shown[i];
        const id = runIdAt(this.timeline, i, t);
        if (!shown || id < 0) return [];
        return [runDraw(layer, this.timeline.runs[id] as Run, t)];
      });
      // Image files are decoded as they are needed, and this frame waits for its own.
      await this.compositor.images.prepare(stickerDraws(this.timeline, t), true);
      const frameOf = frameDraws(this.timeline, draws, t);
      await this.persons(frameOf, t);
      this.compositor.composite(frameOf);
      const texture = this.compositor.texture;
      const { width, height } = this.settings;
      if (texture)
        this.presenter.present(texture, containRect({ width, height }, { width, height }));
      let frames = 0;
      for (const slot of slots) {
        const info = this.infos[slot.source];
        if (info) frames += slot.client.outstanding * decodedFrameBytes(info.width, info.height);
      }
      this.budget.set("frames", frames);
    }

    private picture(layer: number, of: Pictured | null): void {
      if (of) this.pictures.set(layer, of);
      else this.pictures.delete(layer);
    }

    /** Every frame gets its own person masks (S11.1): waits for them, and asks ahead. */
    private async persons(draws: ReturnType<typeof frameDraws>, t: number): Promise<void> {
      const needs = personNeeds(this.compositor, draws, this.pictures);
      if (inputs && needs.size > 0)
        await inputs.ready(
          [...needs.values()],
          personNeedsAhead(this.compositor, this.timeline, t),
          this.stopping,
        );
      const given = givePersons(this.compositor, inputs, needs, this.pictures);
      this.personsMissing = given.unavailable[0] ?? null;
    }

    /** The canvas as output frame `k`, for the encoder. The caller closes it. */
    sample(k: number): VideoSample {
      const [num, den] = rateOf(this.settings);
      return new VideoSample(
        new VideoFrame(this.canvas, {
          timestamp: Math.round((k * 1e6 * den) / num),
          duration: Math.round((1e6 * den) / num),
        }),
      );
    }

    /** Draws output frame `k` (timeline time `t`) and gives it to the encoder. */
    async encode(
      k: number,
      t: number,
      video: VideoSampleSource | null,
      stages: ExportStages,
    ): Promise<void> {
      if (k === this.loseAt) this.loseContext();
      const drawn = performance.now();
      const waited = this.waited;
      await this.render(t);
      this.checkContext();
      stages.decode += this.waited - waited;
      stages.draw += performance.now() - drawn - (this.waited - waited);
      if (!video) return;
      const made = performance.now();
      const sample = this.sample(k);
      const adding = performance.now();
      stages.frame += adding - made;
      await video.add(sample);
      sample.close();
      stages.encode += performance.now() - adding;
    }

    /** Tests: a hash (FNV-1a over RGBA words) of the canvas, as the encoder is given it. */
    hash(): number {
      const gl = this.renderer.getContext();
      const { width, height } = this.settings;
      const pixels = new Uint8Array(width * height * 4);
      const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
      let hash = 0x811c9dc5;
      for (const word of new Uint32Array(pixels.buffer)) hash = Math.imul(hash ^ word, 0x01000193);
      return hash >>> 0;
    }

    dispose(): void {
      for (const stream of [...this.streams.values()]) this.retire(stream);
      for (const i of this.pairs.keys()) this.dropPair(i);
      this.retimer.dispose();
      this.compositor.dispose();
      this.uploader.dispose();
      this.presenter.dispose();
      this.renderer.dispose();
      // Give the context back now rather than when it is collected: a page has only so many.
      if (!this.lost) this.renderer.forceContextLoss();
    }

    /** Test hook: loses the GPU context, as a graphics-process crash would. */
    loseContext(): void {
      this.renderer.getContext().getExtension("WEBGL_lose_context")?.loseContext();
    }

    /** Fails the export when the GPU context was lost (now or at any time since it started). */
    checkContext(): void {
      if (this.lost || this.renderer.getContext().isContextLost()) {
        this.lost = true;
        throw new GpuLost();
      }
    }
  }

  class GpuLost extends Error {
    constructor() {
      super(GPU_LOST_MESSAGE);
    }
  }

  /** True when the queue holds a frame starting after `t`. */
  function hasLater(queue: FrameQueue<TimelineFrame>, t: number): boolean {
    return queue.lastTime() > t;
  }

  async function exportJob(
    id: number,
    file: FileSystemFileHandle,
    sources: MediaInput[],
    cuts: Cut[],
    settings: ExportSettings,
    mix?: MixPlan,
    helpers: MessagePort[] = [],
  ): Promise<ExportResult> {
    const startedAt = performance.now();
    const heapStart = heapMB();
    let heapPeak = heapStart;
    const stages = emptyStages();
    const container = settings.container ?? "mp4";
    const gif = container === "gif";
    const soundOnly = settings.audioOnly === true || container === "wav" || container === "ogg";
    const [rateNum, rateDen] = rateOf(settings);
    const frameFlicks = (FLICKS_PER_SECOND * rateDen) / rateNum;
    if (!Number.isInteger(frameFlicks))
      return {
        ok: false,
        reason: "failed",
        message: `Unsupported frame rate ${rateNum}/${rateDen}`,
      };
    // With helpers, this worker draws nothing (unless every helper is lost).
    const job = helpers.length > 0 ? null : new Job(sources, cuts, settings);
    if (job)
      running.set(id, {
        loseContext: (atFrame) =>
          atFrame === undefined ? job.loseContext() : (job.loseAt = atFrame),
        pause: () => {},
        helperLost: () => {},
      });
    // With helpers: what is asked before they are at work (a worker may die as it starts).
    const early: ((parts: Running) => void)[] = [];
    if (!job)
      running.set(id, {
        loseContext: (atFrame) => early.push((parts) => parts.loseContext(atFrame)),
        pause: () => {},
        helperLost: (helper, reason) => early.push((parts) => parts.helperLost(helper, reason)),
      });
    const hashes: number[] = [];
    const isCancelled = () => cancelled.has(id);
    if (job) job.stopping = isCancelled;
    const writable = await file.createWritable();

    // Audio: the same mix as playback (lane-mix.ts), decoded by the same code into one ring per
    // lane and mixed in fixed chunks.
    const given =
      mix ??
      planFromCuts(
        cuts.filter((cut) => (cut.layer ?? 0) === 0 && !cut.muted),
        OUTPUT_SAMPLE_RATE,
      );
    // The whole export runs to the end of the pictures or of the sound, whichever is later; a
    // range picks part of it.
    const soundEnd = Math.max(0, ...given.lanes.flat().map(cutEnd));
    const full = Math.max(
      (job?.timeline ?? toTimeline(cuts)).duration,
      soundEnd,
      settings.duration ?? 0,
    );
    const from = Math.max(0, Math.min(full, settings.range?.from ?? 0));
    const to = Math.max(from, Math.min(full, settings.range?.to ?? full));
    const plan = padTo(given, full);

    let output: Output | null = null;
    let video: VideoSampleSource | null = null;
    let packets: EncodedVideoPacketSource | null = null;
    let parts: ChunkCoordinator | null = null;
    let audio: AudioSampleSource | null = null;
    let sound: Awaited<ReturnType<typeof startMix>> | null = null;
    const gifWriter = gif ? new GifWriter(settings.width, settings.height) : null;
    try {
      if (to <= from) throw new Error("There is nothing to export in this range");
      if (!gif) {
        output = new Output({
          format: outputFormat(container),
          target: new StreamTarget(writable as unknown as WritableStream),
        });
        if (!soundOnly) {
          const encoding = videoEncoding(settings);
          if (job) video = new VideoSampleSource(encoding);
          else packets = new EncodedVideoPacketSource(encoding.codec);
          output.addVideoTrack((video ?? packets) as VideoSampleSource, {
            frameRate: rateNum / rateDen,
          });
        }
        sound = await startMix(sources, plan, from, AUDIO_CHUNK);
        if (sound.mix) {
          const codec = settings.audioCodec ?? defaultAudioCodec(container);
          audio = new AudioSampleSource(
            codec.startsWith("pcm-") ? { codec } : { codec, bitrate: settings.audioBitrate },
          );
          output.addAudioTrack(audio);
        } else if (soundOnly) throw new Error("There is no sound to export");
      }

      const pictures = !soundOnly;
      // Sound only: one step per second of sound, so progress and pause still work.
      const stepFlicks = pictures ? frameFlicks : FLICKS_PER_SECOND;
      const total = Math.ceil((to - from) / stepFlicks);
      const stepSeconds = pictures ? rateDen / rateNum : 1;
      const totalSamples = Math.round(((to - from) * OUTPUT_SAMPLE_RATE) / FLICKS_PER_SECOND);
      let samplesWritten = 0;
      const planes = [new Float32Array(AUDIO_CHUNK), new Float32Array(AUDIO_CHUNK)];
      const delays = gif ? gifDelays(total, rateNum / rateDen) : [];

      let over = false;
      const stop = () => over || isCancelled();
      /** Encodes audio up to sample `until` of the export, in fixed chunks. */
      const writeAudioUntil = async (until: number) => {
        const mixing = sound?.mix;
        if (!audio || !mixing || !sound) return;
        while (samplesWritten < until && !stop()) {
          const want = Math.min(AUDIO_CHUNK, until - samplesWritten);
          let count = await mixChunk(mixing, planes, want, sound.state, stop);
          if (count === 0) {
            // Past the end of the sound: silence.
            for (const plane of planes) plane.fill(0, 0, want);
            count = want;
          }
          const data = new Float32Array(count * 2);
          data.set((planes[0] as Float32Array).subarray(0, count), 0);
          data.set((planes[1] as Float32Array).subarray(0, count), count);
          const sample = new AudioSample({
            data,
            format: "f32-planar",
            numberOfChannels: 2,
            sampleRate: OUTPUT_SAMPLE_RATE,
            timestamp: samplesWritten / OUTPUT_SAMPLE_RATE,
          });
          await audio.add(sample);
          sample.close();
          samplesWritten += count;
        }
      };

      let lastProgress = 0;
      if (pictures) await job?.openSources();
      if (output) await output.start();
      if (gifWriter) await writable.write(gifWriter.start() as Uint8Array<ArrayBuffer>);
      if (packets) {
        const source = packets;
        parts = splitExport(id, helpers, { sources, cuts, settings, from }, total, (p) => {
          heapPeak = Math.max(heapPeak ?? 0, (heapMB() ?? 0) + p.heapMB);
        });
        const split = parts;
        for (const ask of early) ask(running.get(id) as Running);
        const samplesAt = (frames: number) =>
          Math.min(totalSamples, Math.round(frames * stepSeconds * OUTPUT_SAMPLE_RATE));
        // The sound runs beside the pictures, no further ahead than the chunks in the window.
        const sounding = (async () => {
          const started = performance.now();
          for (let at = 0; at < total && !stop();) {
            if (paused.has(id) || split.soundLimit <= at) {
              await split.changed();
              continue;
            }
            at = Math.min(split.soundLimit, at + Math.ceil(rateNum / rateDen));
            await writeAudioUntil(samplesAt(at));
            split.soundReached(at);
          }
          stages.audio = performance.now() - started;
        })().catch((error: unknown) => split.fail(error));
        try {
          await split.write(async ({ data, key, timestamp, duration, config }) => {
            await source.add(
              new EncodedPacket(data, key ? "key" : "delta", timestamp, duration),
              config && { decoderConfig: config },
            );
          }, isCancelled);
          await sounding;
        } finally {
          // After a failure the sound stops too, before the file is given up.
          over = true;
          await sounding;
        }
        Object.assign(stages, { ...split.stages, audio: stages.audio });
      }
      for (let k = 0; !packets && k < total; k++) {
        if (paused.has(id) && !isCancelled()) {
          // Held: say at once how far it got (progress is otherwise sent every 500 ms), so a
          // paused job shows its exact count.
          post({
            type: "progress",
            id,
            frames: k,
            total,
            heapMB: heapMB(),
            gpuMB: job ? Math.round(job.budget.used / 1048576) : 0,
            held: true,
          });
          while (paused.has(id) && !isCancelled()) await new Promise((r) => setTimeout(r, 50));
        }
        if (isCancelled()) break;
        if (pictures && job) {
          await job.encode(k, from + k * frameFlicks, video, stages);
          if (settings.hashFrames) hashes.push(job.hash());
          if (gifWriter) {
            const pixels = job.compositor.readPixels();
            if (!pixels) throw new Error("No composite");
            const frame = gifWriter.frame(
              flipRows(pixels, settings.width, settings.height),
              delays[k] ?? 0,
            );
            await writable.write(frame as Uint8Array<ArrayBuffer>);
          }
        }
        const sounding = performance.now();
        await writeAudioUntil(
          Math.min(totalSamples, Math.round((k + 1) * stepSeconds * OUTPUT_SAMPLE_RATE)),
        );
        stages.audio += performance.now() - sounding;
        const heap = heapMB();
        if (heap !== null) heapPeak = Math.max(heapPeak ?? heap, heap);
        if (performance.now() - lastProgress > PROGRESS_INTERVAL_MS || k === total - 1) {
          lastProgress = performance.now();
          post({
            type: "progress",
            id,
            frames: k + 1,
            total,
            heapMB: heap,
            gpuMB: job ? Math.round(job.budget.used / 1048576) : 0,
          });
        }
      }
      if (isCancelled()) {
        await abandon(output, writable);
        await removeFile(file);
        return { ok: false, reason: "cancelled" };
      }
      await writeAudioUntil(totalSamples);
      if (output) await output.finalize();
      else {
        if (gifWriter) await writable.write(gifWriter.end() as Uint8Array<ArrayBuffer>);
        await writable.close();
      }
      return {
        ok: true,
        frames: pictures ? total : 0,
        seconds: Math.round((performance.now() - startedAt) / 100) / 10,
        heapStartMB: heapStart,
        heapPeakMB: heapPeak,
        gpuPeakMB: job ? Math.round(job.budget.peak / 1048576) : (parts?.gpuPeakMB ?? 0),
        stages,
        workers: Math.max(1, helpers.length),
        ...(parts ? { joins: parts.joins } : {}),
        ...(parts && parts.retired.length > 0 ? { retired: parts.retired } : {}),
        ...(settings.hashFrames ? { frameHashes: parts?.hashes ?? hashes } : {}),
      };
    } catch (error) {
      const gpuLost = job?.lost ?? (error instanceof ChunkFailure && error.gpuLost);
      parts?.stop();
      await abandon(output, writable);
      await removeFile(file);
      return {
        ok: false,
        reason: "failed",
        message: error instanceof Error ? error.message : String(error),
        ...(gpuLost ? { gpuLost: true as const } : {}),
      };
    } finally {
      running.delete(id);
      cancelled.delete(id);
      paused.delete(id);
      parts?.stop();
      sound?.close();
      job?.dispose();
    }
  }

  /**
   * Splits an export over `helpers` and reports its progress. Every message between the workers
   * goes straight between them, never through the page.
   */
  function splitExport(
    id: number,
    ports: MessagePort[],
    work: HelperJob,
    total: number,
    onProgress: (parts: ChunkCoordinator) => void,
  ): ChunkCoordinator {
    const { settings, from, cuts } = work;
    const rate = rateOf(settings);
    let last = 0;
    let told = false;
    const heard = (message: FromHelper) => {
      const now = performance.now();
      const held = parts.held;
      if (message.type === "frame") onProgress(parts);
      if (held ? told : now - last < PROGRESS_INTERVAL_MS && parts.frames < total) return;
      last = now;
      told = held;
      post({
        type: "progress",
        id,
        frames: parts.frames,
        total,
        heapMB: heapMB(),
        gpuMB: parts.gpuMB,
        ...(held ? { held: true } : {}),
      });
    };
    const reach = (port: MessagePort): ChunkHelper => {
      const helper: ChunkHelper = { send: (message) => port.postMessage(message) };
      port.onmessage = (event: MessageEvent<FromHelper>) => {
        parts.receive(helper, event.data);
        heard(event.data);
      };
      return helper;
    };
    const helpers = ports.map(reach);
    const workers = ports.length;
    const parts: ChunkCoordinator = new ChunkCoordinator({
      chunks: planChunks({
        total,
        rate,
        from,
        cuts: cuts.map((cut) => cut.start),
        workers,
        bitrate: videoBitrate(settings),
      }),
      helpers,
      job: work,
      fallback: () => {
        const channel = new MessageChannel();
        serveHelper(channel.port1, true);
        return reach(channel.port2);
      },
      window: workers + 2,
      gpuCeilingMB: EXPORT_GPU_CEILING / 1048576,
    });
    running.set(id, {
      loseContext: (atFrame) => parts.loseContext(atFrame),
      pause: (hold) => {
        told = false;
        parts.pause(hold);
        // Nothing at work: nobody will say it is holding.
        if (parts.held) heard({ type: "held" });
      },
      helperLost: (helper, reason) => {
        const lost = helpers[helper];
        if (lost) parts.lost(lost, reason);
      },
    });
    if (paused.has(id)) parts.pause(true);
    return parts;
  }

  /**
   * Draws and encodes the chunks another export worker asks for. Each chunk has an encoder of its
   * own, flushed at its end, so it decodes from its first frame and nothing crosses a seam; its
   * frames come from the same `Job.encode` as a single pass. `last`: no other helper is left, so
   * an error ends the export, and a source that cannot be decoded is left out as in a single pass.
   */
  function serveHelper(port: MessagePort, last: boolean): void {
    let job: Job | null = null;
    let from = 0;
    let holding = false;
    let stopped = false;
    let work: Promise<void> = Promise.resolve();
    const say = (message: FromHelper) => port.postMessage(message);
    const then = (step: () => Promise<void>) => {
      work = work.then(async () => {
        if (stopped) return;
        try {
          await step();
        } catch (error) {
          if (!stopped)
            say({
              type: "failed",
              message: error instanceof Error ? error.message : String(error),
              gpuLost: job?.lost ?? false,
            });
          stopped = true;
        }
      });
    };

    const encodeChunk = async (index: number, first: number, end: number) => {
      const drawing = job as Job;
      const { settings } = drawing;
      const [num, den] = rateOf(settings);
      const frameFlicks = (FLICKS_PER_SECOND * den) / num;
      const stages = emptyStages();
      await drawing.restart();
      const video = new VideoSampleSource({
        ...videoEncoding(settings),
        onEncodedPacket: (packet, meta) => {
          const config = meta?.decoderConfig;
          say({
            type: "packet",
            packet: {
              data: packet.data,
              key: packet.type === "key",
              timestamp: packet.timestamp,
              duration: packet.duration,
              ...(config ? { config: plainConfig(config) } : {}),
            },
          });
        },
      });
      // The container is the export's, so the encoder is set up for it; its bytes go nowhere.
      const output = new Output({
        format: outputFormat(settings.container ?? "mp4"),
        target: new NullTarget(),
      });
      output.addVideoTrack(video, { frameRate: num / den });
      await output.start();
      for (let k = first; k < end && !stopped; k++) {
        if (holding) {
          say({ type: "held" });
          while (holding && !stopped) await new Promise((r) => setTimeout(r, 50));
          if (stopped) break;
        }
        await drawing.encode(k, from + k * frameFlicks, video, stages);
        if (drawing.trouble && !last) throw new Error(drawing.trouble);
        say({
          type: "frame",
          frame: k,
          heapMB: heapMB(),
          gpuMB: Math.round(drawing.budget.used / 1048576),
          ...(settings.hashFrames ? { hash: drawing.hash() } : {}),
        });
      }
      if (stopped) {
        await output.cancel();
        return;
      }
      await output.finalize();
      const gpuPeakMB = Math.round(drawing.budget.peak / 1048576);
      say({ type: "done", index, stages, gpuPeakMB });
    };

    port.onmessage = (event: MessageEvent<ToHelper<HelperJob>>) => {
      const message = event.data;
      switch (message.type) {
        case "open":
          then(async () => {
            const { sources, cuts, settings } = message.job;
            from = message.job.from;
            job = new Job(sources, cuts, settings);
            await job.openSources();
          });
          return;
        case "chunk":
          then(() => encodeChunk(message.index, message.from, message.to));
          return;
        case "pause":
          holding = message.paused;
          return;
        case "lose-context":
          if (message.atFrame === undefined) job?.loseContext();
          else if (job) job.loseAt = message.atFrame;
          return;
        case "stop":
          stopped = true;
          if (job) job.stopping = () => true;
          void work.then(() => {
            job?.dispose();
            port.close();
          });
      }
    };
  }

  /** A decoder configuration that can be posted: the browser may give live objects. */
  function plainConfig(config: VideoDecoderConfig): VideoDecoderConfig {
    const { colorSpace, ...rest } = config;
    if (!colorSpace) return rest;
    const { primaries, transfer, matrix, fullRange } = colorSpace;
    return {
      ...rest,
      colorSpace: {
        primaries: primaries ?? null,
        transfer: transfer ?? null,
        matrix: matrix ?? null,
        fullRange: fullRange ?? null,
      },
    };
  }

  /** Stops writing after a cancel or a failure, so the file can be removed. */
  async function abandon(output: Output | null, writable: FileSystemWritableFileStream) {
    try {
      if (output && output.state !== "pending") await output.cancel();
    } catch {
      // already failed
    }
    try {
      await writable.abort();
    } catch {
      // the output closed it already
    }
  }

  /**
   * Opens the sources' audio and starts filling one ring per lane of `plan` from timeline time
   * `from`. `mix` is null when nothing sounds.
   */
  async function startMix(sources: MediaInput[], plan: MixPlan, from: number, chunk: number) {
    const channel = new MessageChannel();
    serveAudioDecoder(channel.port1 as unknown as Endpoint);
    const port = channel.port2;
    const state: { error: string | null } = { error: null };
    const loaded = new Promise<{ ok: boolean }[]>((resolve, reject) => {
      port.onmessage = (
        event: MessageEvent<{ type: string; results?: { ok: boolean }[]; message?: string }>,
      ) => {
        if (event.data.type === "loaded") resolve(event.data.results ?? []);
        else if (event.data.type === "error") {
          state.error = event.data.message ?? "Audio decoding failed";
          reject(new Error(state.error));
        }
      };
    });
    port.postMessage({ type: "load", id: 1, sources });
    const results = await loaded;
    const sounds = plan.lanes.some((lane) => lane.some((cut) => results[cut.source]?.ok));
    const close = () => {
      port.postMessage({ type: "stop" });
      port.close();
      channel.port1.close();
    };
    if (!sounds) return { mix: null, close, state };
    const rings = laneRings(plan, OUTPUT_SAMPLE_RATE);
    // The lanes start the plan's declared history before `from`, as in playback (0047).
    const first = toFrames(from, OUTPUT_SAMPLE_RATE);
    const start = mixStart(plan, first);
    port.postMessage({
      type: "fill",
      session: 1,
      from: start === first ? from : (start * 705_600_000) / OUTPUT_SAMPLE_RATE,
      lanes: rings.map((ring, i) => ({
        ring: ring.buffer,
        capacity: ring.capacity,
        cuts: plan.lanes[i] ?? [],
      })),
    });
    return {
      mix: new LaneMix(rings, plan, first, chunk),
      close,
      state,
    };
  }

  /** Mixes up to `frames` frames once every lane has them (or has ended); 0 when all have ended. */
  async function mixChunk(
    mix: LaneMix,
    out: Float32Array[],
    frames: number,
    state: { error: string | null },
    stop: () => boolean = () => false,
  ): Promise<number> {
    // Audio effects' declared history (decision 0047) is mixed away first, as the lanes allow.
    while ((!mix.prime() || mix.available() < frames) && !mix.done && !stop()) {
      if (state.error) throw new Error(`Audio: ${state.error}`);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    return mix.mix(out, frames);
  }

  /** The null test's export side: `frames` mixed samples from `from`, as export makes them. */
  async function renderAudio(sources: MediaInput[], plan: MixPlan, from: number, frames: number) {
    const sound = await startMix(sources, plan, from, AUDIO_CHUNK);
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    try {
      const planes = [new Float32Array(AUDIO_CHUNK), new Float32Array(AUDIO_CHUNK)];
      for (let done = 0; sound.mix && done < frames;) {
        const got = await mixChunk(
          sound.mix,
          planes,
          Math.min(AUDIO_CHUNK, frames - done),
          sound.state,
        );
        if (got === 0) break;
        left.set((planes[0] as Float32Array).subarray(0, got), done);
        right.set((planes[1] as Float32Array).subarray(0, got), done);
        done += got;
      }
      return { left, right };
    } finally {
      sound.close();
    }
  }

  /**
   * Plays the mix of timeline [from, to), mixed exactly as export mixes it (the same lanes,
   * decoders and chunks), to `meter` (an R128 meter, a noise profiler). False when cancelled.
   */
  async function measureMix(
    id: number,
    meter: { push(planes: Float32Array[], frames: number): void },
    sources: MediaInput[],
    plan: MixPlan,
    from: number,
    to: number,
  ): Promise<boolean> {
    const total = Math.max(
      0,
      toFrames(to, OUTPUT_SAMPLE_RATE) - toFrames(from, OUTPUT_SAMPLE_RATE),
    );
    const seconds = Math.ceil(total / OUTPUT_SAMPLE_RATE);
    const stop = () => cancelled.has(id);
    const sound = await startMix(sources, plan, from, AUDIO_CHUNK);
    try {
      const planes = [new Float32Array(AUDIO_CHUNK), new Float32Array(AUDIO_CHUNK)];
      let last = 0;
      for (let done = 0; sound.mix && done < total && !stop();) {
        const want = Math.min(AUDIO_CHUNK, total - done);
        let got = await mixChunk(sound.mix, planes, want, sound.state, stop);
        if (got === 0) {
          // Past the end of the sound: silence, which the gates leave out.
          for (const plane of planes) plane.fill(0, 0, want);
          got = want;
        }
        meter.push(planes, got);
        done += got;
        if (performance.now() - last > PROGRESS_INTERVAL_MS) {
          last = performance.now();
          post({
            type: "progress",
            id,
            frames: Math.floor(done / OUTPUT_SAMPLE_RATE),
            total: seconds,
            heapMB: heapMB(),
            gpuMB: 0,
          });
        }
      }
      if (stop()) return false;
      post({ type: "progress", id, frames: seconds, total: seconds, heapMB: heapMB(), gpuMB: 0 });
      return true;
    } finally {
      cancelled.delete(id);
      sound.close();
    }
  }

  /** Timelines open for prerendering, by id. */
  interface Prerender {
    job: Promise<Job>;
    encoding: CacheEncoding;
    /** Where the last whole range ended: one that follows it goes on with the same decoders. */
    reached: number;
    /** Settles once the range being drawn has let go of everything. */
    working: Promise<unknown>;
  }
  const prerenders = new Map<number, Prerender>();

  /** Draws and writes one range; null bytes when it was closed meanwhile. */
  async function prerenderRange(
    id: number,
    from: number,
    frames: number,
    file: FileSystemFileHandle,
  ): Promise<number | null> {
    const open = prerenders.get(id);
    if (!open) return null;
    const job = await open.job;
    const { encoding } = open;
    const [num, den] = rateOf(job.settings);
    const frameFlicks = (FLICKS_PER_SECOND * den) / num;
    const writable = await file.createWritable();
    let failure: unknown = null;
    let writing: Promise<void> = Promise.resolve();
    let output: Output | null = null;
    let encoder: VideoEncoder | null = null;
    const closed = () => !prerenders.has(id);
    job.stopping = closed;
    const stages = emptyStages();
    try {
      if (open.reached !== from) await job.restart();
      open.reached = -1;
      const counted = withLength(writable);
      output = new Output({
        format: new Mp4OutputFormat({ fastStart: false }),
        target: new StreamTarget(counted.stream, { chunked: true }),
      });
      const source = new EncodedVideoPacketSource(encoding.codec);
      output.addVideoTrack(source, { frameRate: num / den });
      await output.start();
      let written = 0;
      let told = performance.now();
      encoder = new VideoEncoder({
        output: (chunk, meta) => {
          const packet = EncodedPacket.fromEncodedChunk(chunk).clone({
            timestamp: (written * den) / num,
            duration: den / num,
          });
          written++;
          writing = writing
            .then(() => source.add(packet, meta))
            .catch((error: unknown) => void (failure ??= error));
        },
        error: (error) => void (failure ??= error),
      });
      encoder.configure(encoding.config);
      const field = encoding.codec === "avc" ? "avc" : "vp9";
      for (let k = 0; k < frames && !closed(); k++) {
        if (paused.has(id)) {
          post({
            type: "progress",
            id,
            frames: k,
            total: frames,
            heapMB: null,
            gpuMB: 0,
            held: true,
          });
          while (paused.has(id) && !closed()) await new Promise((r) => setTimeout(r, 30));
          if (closed()) break;
        }
        await job.encode(k, from + k * frameFlicks, null, stages);
        if (job.trouble) throw new Error(job.trouble);
        // Kept frames must be right: one whose person masks could not be had is not (S11.1).
        if (job.personsMissing) throw new Error(job.personsMissing);
        const frame = new VideoFrame(job.canvas, { timestamp: Math.round((k * 1e6 * den) / num) });
        encoder.encode(frame, {
          keyFrame: k % CACHE_KEY_EVERY === 0,
          [field]: { quantizer: encoding.quantizer },
        });
        frame.close();
        while (encoder.encodeQueueSize > 3 && !failure) await new Promise((r) => setTimeout(r, 1));
        if (failure) throw failure as Error;
        // Not every frame: the page redraws what shows progress each time.
        if (performance.now() - told > PROGRESS_INTERVAL_MS) {
          told = performance.now();
          post({
            type: "progress",
            id,
            frames: k + 1,
            total: frames,
            heapMB: null,
            gpuMB: Math.round(job.budget.used / 1048576),
          });
        }
      }
      if (closed()) {
        await abandon(output, writable);
        return null;
      }
      await encoder.flush();
      await writing;
      if (failure) throw failure as Error;
      if (written !== frames) throw new Error(`${written} of ${frames} frames were encoded`);
      await output.finalize();
      open.reached = from + frames * frameFlicks;
      return counted.bytes();
    } catch (error) {
      await abandon(output, writable);
      throw error;
    } finally {
      if (encoder && encoder.state !== "closed") encoder.close();
    }
  }

  /** Removes a partial file after a cancel or failure. */
  async function removeFile(file: FileSystemFileHandle): Promise<void> {
    try {
      await (file as FileSystemFileHandle & { remove?: () => Promise<void> }).remove?.();
    } catch {
      // nothing more to do
    }
  }

  async function renderFrame(
    sources: MediaInput[],
    cuts: Cut[],
    settings: ExportSettings,
    time: number,
  ) {
    const job = new Job(sources, cuts, settings);
    try {
      await job.openSources();
      await job.render(time);
      const pixels = job.compositor.readPixels();
      if (!pixels) throw new Error("No composite");
      return pixels;
    } finally {
      job.dispose();
    }
  }

  endpoint.onmessage = (event: MessageEvent<ToExporter>) => {
    const message = event.data;
    switch (message.type) {
      case "init":
        for (const port of message.decoders)
          slots.push({
            client: new DecodeClient(port),
            source: -1,
            owner: null,
            last: Promise.resolve(),
          });
        return;
      case "inputs":
        inputs = new InputClient(message.port, undefined, true);
        return;
      case "start":
        exportJob(
          message.id,
          message.file,
          message.sources,
          message.cuts,
          message.settings,
          message.mix,
          message.helpers,
        ).then(
          (result) => post({ type: "done", id: message.id, result }),
          (error: unknown) =>
            post({
              type: "done",
              id: message.id,
              result: { ok: false, reason: "failed", message: String(error) },
            }),
        );
        return;
      case "cancel":
        cancelled.add(message.id);
        return;
      case "help":
        serveHelper(message.port, false);
        return;
      case "helper-lost":
        running.get(message.id)?.helperLost(message.helper, message.reason);
        return;
      case "lose-context":
        running.get(message.id)?.loseContext(message.atFrame);
        return;
      case "pause":
        if (message.paused) paused.add(message.id);
        else paused.delete(message.id);
        running.get(message.id)?.pause(message.paused);
        return;
      case "prerender-open": {
        const job = (async () => {
          const opened = new Job(message.sources, message.cuts, message.settings);
          try {
            await opened.openSources();
          } catch (error) {
            opened.dispose();
            throw error;
          }
          return opened;
        })();
        // Said when a range is asked for.
        job.catch(() => undefined);
        prerenders.set(message.id, {
          job,
          encoding: message.encoding,
          reached: -1,
          working: Promise.resolve(),
        });
        return;
      }
      case "prerender-range": {
        const range = prerenderRange(message.id, message.from, message.frames, message.file);
        const open = prerenders.get(message.id);
        if (open) open.working = range.catch(() => undefined);
        range.then(
          (bytes) =>
            post({
              type: "prerendered",
              id: message.id,
              bytes: bytes ?? 0,
              ...(bytes === null ? { error: null } : {}),
            }),
          (error: unknown) =>
            post({
              type: "prerendered",
              id: message.id,
              bytes: 0,
              error: error instanceof Error ? error.message : String(error),
            }),
        );
        return;
      }
      case "prerender-close": {
        const open = prerenders.get(message.id);
        prerenders.delete(message.id);
        paused.delete(message.id);
        void open?.working
          .then(() => open.job)
          .then(
            (job) => job.dispose(),
            () => undefined,
          );
        return;
      }
      case "render-audio":
        renderAudio(message.sources, message.mix, message.from, message.frames).then(
          ({ left, right }) =>
            post({ type: "audio", id: message.id, left, right }, [left.buffer, right.buffer]),
          (error: unknown) => post({ type: "error", id: message.id, message: String(error) }),
        );
        return;
      case "measure-loudness":
      case "measure-noise": {
        const { type, id, sources, mix, from, to } = message;
        const loudness =
          type === "measure-loudness" ? new LoudnessMeter(OUTPUT_SAMPLE_RATE, 2) : null;
        const noise = loudness ? null : new NoiseProfiler();
        const meter = (loudness ?? noise) as LoudnessMeter | NoiseProfiler;
        measureMix(id, meter, sources, mix, from, to).then(
          (done) => {
            if (loudness) post({ type: "loudness", id, result: done ? loudness.result() : null });
            else
              post({
                type: "noise",
                id,
                profile: done ? (noise as NoiseProfiler).finish() : null,
                cancelled: !done,
              });
          },
          (error: unknown) => post({ type: "error", id, message: String(error) }),
        );
        return;
      }
      case "render-frame":
        renderFrame(message.sources, message.cuts, message.settings, message.time).then(
          (pixels) =>
            post(
              {
                type: "frame",
                id: message.id,
                pixels,
                width: message.settings.width,
                height: message.settings.height,
              },
              [pixels.buffer],
            ),
          (error: unknown) => post({ type: "error", id: message.id, message: String(error) }),
        );
        return;
    }
  };
}
