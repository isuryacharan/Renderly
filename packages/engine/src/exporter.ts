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
// Jobs follow the shared job protocol (core `jobs.ts`): progress, pause, cancel, typed result.

import type { LutData } from "./grade-shader";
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
  MkvOutputFormat,
  MovOutputFormat,
  Mp4OutputFormat,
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
import { FrameQueue } from "./frame-queue";
import { FrameUploader } from "./frame-upload";
import { GifWriter, gifDelays } from "./gif";
import { containRect } from "./layout";
import { MemoryBudget, decodedFrameBytes } from "./memory";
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
  /** The picture of a picture background (version 18), by its file. */
  backgroundImages?: Record<string, BackgroundImageData>;
  /** Fonts text clips use (S4.3), carried in the export's snapshot. */
  fonts?: TextFontData[];
  /** Text-related pack items texts name (S4.5 text animations, S4.8 caption styles), by key. */
  textItems?: Record<string, TextItemData>;
}

export type ExportResult =
  | {
      ok: true;
      frames: number;
      seconds: number;
      heapStartMB: number | null;
      heapPeakMB: number | null;
      gpuPeakMB: number;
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
  | { type: "init"; decoders: MessagePort[] }
  | {
      type: "start";
      id: number;
      file: FileSystemFileHandle;
      sources: MediaInput[];
      cuts: Cut[];
      settings: ExportSettings;
      /** The sound; left out, layer 0's unmuted cuts at full volume. */
      mix?: MixPlan;
    }
  | { type: "cancel"; id: number }
  /**
   * Test hook: loses export `id`'s GPU context, as a graphics-process crash would: now, or just
   * before frame `atFrame` is drawn.
   */
  | { type: "lose-context"; id: number; atFrame?: number }
  /** Holds an export where it is (`paused`), or lets it go on. */
  | { type: "pause"; id: number; paused: boolean }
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
  /** A loudness measurement's end: null when it was cancelled. */
  | { type: "loudness"; id: number; result: LoudnessResult | null }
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

/** RGBA rows bottom first (as GL reads them) to top first. */
function flipRows(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const row = width * 4;
  const out = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++)
    out.set(pixels.subarray((height - 1 - y) * row, (height - y) * row), y * row);
  return out;
}
const AUDIO_CHUNK = 1024;
const EXPORT_GPU_CEILING = 1536 * 1024 * 1024;

interface Slot {
  client: DecodeClient;
  source: number;
  busy: boolean;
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
  stop: () => void;
  /** Wakes whoever waits for the next frame or the end. */
  wake: (() => void) | null;
}

/** JS heap of this worker in MB, where the browser reports it. */
function heapMB(): number | null {
  const memory = (performance as { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? Math.round((memory.usedJSHeapSize / 1048576) * 10) / 10 : null;
}

export function serveExporter(endpoint: Endpoint): void {
  let slots: Slot[] = [];
  const cancelled = new Set<number>();
  const paused = new Set<number>();
  /** Running exports' jobs, for the context-loss test hook. */
  const running = new Map<number, Job>();
  const post = (message: FromExporter, transfer: Transferable[] = []) =>
    endpoint.postMessage(message, transfer);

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
    /** Pictures between source frames (S9.5), and per layer index the frame they start from. */
    readonly retimer: Retimer;
    readonly pairs: ({ run: number; a: TimelineFrame } | null)[];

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
      for (const [file, image] of Object.entries(settings.backgroundImages ?? {}))
        this.compositor.setBackgroundImage(file, image);
      this.compositor.setTextFonts(settings.fonts ?? []);
      for (const [key, item] of Object.entries(settings.textItems ?? {}))
        this.compositor.setTextItem(key, item);
      this.presenter = new Presenter(this.renderer);
    }

    async openSources(): Promise<void> {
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
      // The first decoder opens every source once to learn sizes and rotation.
      const slot = slots[0];
      if (!slot) throw new Error("Exporter has no decoders");
      for (const [i, input] of this.sources.entries()) {
        const result = await slot.client.open(input);
        this.infos[i] = result.ok ? result : null;
        if (!result.ok) throw new Error(`Cannot open source ${i}: ${result.reason}`);
      }
      slot.source = this.sources.length - 1;
    }

    private idleSlot(source: number): Slot | null {
      const idle = slots.filter((slot) => !slot.busy);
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

    private ensure(id: number, t: number): void {
      const run = this.timeline.runs[id];
      if (!run || this.streams.has(id)) return;
      const slot = this.idleSlot(run.source);
      if (!slot) return;
      slot.busy = true;
      const stream: Stream = {
        run: id,
        slot,
        queue: new FrameQueue<TimelineFrame>(),
        ended: false,
        stopped: false,
        stop: () => {},
        wake: null,
      };
      this.streams.set(id, stream);
      const from = t > run.start ? sourceTime(run, t) : run.in;
      void this.play(stream, run, from).catch((error: unknown) => {
        stream.ended = true;
        stream.wake?.();
        post({ type: "error", id: 0, message: `Run ${id}: ${String(error)}` });
      });
    }

    private async play(stream: Stream, run: Run, from: number): Promise<void> {
      const { slot } = stream;
      if (slot.source !== run.source) {
        const result = await slot.client.open(this.sources[run.source] as MediaInput);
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
        stream.ended = true;
        stream.wake?.();
        slot.busy = false;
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
      const playback = slot.client.play(from, run.out, onFrame, 0, readOf(run));
      stream.stop = playback.stop;
      await playback.done;
      stream.ended = true;
      stream.wake?.();
      slot.busy = false;
    }

    private retire(stream: Stream): void {
      stream.stopped = true;
      stream.stop();
      for (const frame of stream.queue.clear()) frame.decoded.release();
      stream.slot.busy = false;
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
          this.schedule(t);
          if (!this.streams.get(id)) await new Promise((resolve) => setTimeout(resolve, 2));
          continue;
        }
        const later = hasLater(stream.queue, t);
        if (later || stream.ended) {
          const pick = stream.queue.take(t);
          for (const frame of pick.dropped) frame.decoded.release();
          return pick.frame;
        }
        await new Promise<void>((resolve) => {
          stream.wake = resolve;
          setTimeout(resolve, 50);
        });
      }
    }

    /** A retimed layer's picture at `t`, from the frame there and the one after it (S9.5). */
    private async drawRetimed(i: number, layer: number, id: number, t: number): Promise<void> {
      const run = this.timeline.runs[id] as Run;
      const frame = await this.frameAt(id, shownTime(run, t));
      if (frame) {
        this.dropPair(i);
        this.pairs[i] = { run: id, a: frame };
      }
      const pair = this.pairs[i];
      const info = this.infos[run.source];
      if (!pair || !info) return;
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
        const frame = await this.frameAt(id, t);
        const run = this.timeline.runs[id] as Run;
        // FPS lag: the picture of a hold stays until the next hold starts (fps-lag.ts).
        const held = run.hold ? `${id}:${shownTime(run, t)}` : null;
        if (held !== null && held === this.held[i] && this.shown[i]?.run === id) {
          frame?.decoded.release();
          continue;
        }
        this.held[i] = held;
        if (!frame) continue; // the uploaded frame still covers t
        try {
          const info = this.infos[run.source];
          const target = this.compositor.layerTarget(layer);
          if (info && target)
            this.compositor.setPictureBox(
              layer,
              this.uploader.upload(frame.decoded.frame, info.rotation, target, run.transform.fit),
            );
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
      this.compositor.composite(frameDraws(this.timeline, draws, t));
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
  ): Promise<ExportResult> {
    const startedAt = performance.now();
    const heapStart = heapMB();
    let heapPeak = heapStart;
    const container = settings.container ?? "mp4";
    const gif = container === "gif";
    const soundOnly = settings.audioOnly === true || container === "wav" || container === "ogg";
    const [rateNum, rateDen] = settings.frameRate ?? [settings.fps, 1];
    const frameFlicks = (FLICKS_PER_SECOND * rateDen) / rateNum;
    if (!Number.isInteger(frameFlicks))
      return {
        ok: false,
        reason: "failed",
        message: `Unsupported frame rate ${rateNum}/${rateDen}`,
      };
    const job = new Job(sources, cuts, settings);
    running.set(id, job);
    const isCancelled = () => cancelled.has(id);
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
    const full = Math.max(job.timeline.duration, soundEnd, settings.duration ?? 0);
    const from = Math.max(0, Math.min(full, settings.range?.from ?? 0));
    const to = Math.max(from, Math.min(full, settings.range?.to ?? full));
    const plan = padTo(given, full);

    let output: Output | null = null;
    let video: VideoSampleSource | null = null;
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
          video = new VideoSampleSource({
            codec: settings.videoCodec ?? "avc",
            bitrate: settings.quality ? QUALITIES[settings.quality] : settings.videoBitrate,
            keyFrameInterval: 2,
          });
          output.addVideoTrack(video, { frameRate: rateNum / rateDen });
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

      /** Encodes audio up to sample `until` of the export, in fixed chunks. */
      const writeAudioUntil = async (until: number) => {
        const mixing = sound?.mix;
        if (!audio || !mixing || !sound) return;
        while (samplesWritten < until && !isCancelled()) {
          const want = Math.min(AUDIO_CHUNK, until - samplesWritten);
          let count = await mixChunk(mixing, planes, want, sound.state, isCancelled);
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
      if (pictures) await job.openSources();
      if (output) await output.start();
      if (gifWriter) await writable.write(gifWriter.start() as Uint8Array<ArrayBuffer>);
      for (let k = 0; k < total; k++) {
        if (paused.has(id) && !isCancelled()) {
          // Held: say at once how far it got (progress is otherwise sent every 500 ms), so a
          // paused job shows its exact count.
          post({
            type: "progress",
            id,
            frames: k,
            total,
            heapMB: heapMB(),
            gpuMB: Math.round(job.budget.used / 1048576),
            held: true,
          });
          while (paused.has(id) && !isCancelled()) await new Promise((r) => setTimeout(r, 50));
        }
        if (isCancelled()) break;
        if (pictures) {
          if (k === job.loseAt) job.loseContext();
          await job.render(from + k * frameFlicks);
          job.checkContext();
          if (gifWriter) {
            const pixels = job.compositor.readPixels();
            if (!pixels) throw new Error("No composite");
            const frame = gifWriter.frame(
              flipRows(pixels, settings.width, settings.height),
              delays[k] ?? 0,
            );
            await writable.write(frame as Uint8Array<ArrayBuffer>);
          } else if (video) {
            const frame = new VideoFrame(job.canvas, {
              timestamp: Math.round((k * 1e6 * rateDen) / rateNum),
              duration: Math.round((1e6 * rateDen) / rateNum),
            });
            const sample = new VideoSample(frame);
            await video.add(sample);
            sample.close();
          }
        }
        await writeAudioUntil(
          Math.min(totalSamples, Math.round((k + 1) * stepSeconds * OUTPUT_SAMPLE_RATE)),
        );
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
            gpuMB: Math.round(job.budget.used / 1048576),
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
        gpuPeakMB: Math.round(job.budget.peak / 1048576),
      };
    } catch (error) {
      await abandon(output, writable);
      await removeFile(file);
      return {
        ok: false,
        reason: "failed",
        message: error instanceof Error ? error.message : String(error),
        ...(job.lost ? { gpuLost: true as const } : {}),
      };
    } finally {
      running.delete(id);
      cancelled.delete(id);
      paused.delete(id);
      sound?.close();
      job.dispose();
    }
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
   * Loudness of the mix of timeline [from, to), mixed exactly as export mixes it (the same lanes,
   * decoders and chunks), through an R128 meter. Null when cancelled.
   */
  async function measureLoudness(
    id: number,
    sources: MediaInput[],
    plan: MixPlan,
    from: number,
    to: number,
  ): Promise<LoudnessResult | null> {
    const meter = new LoudnessMeter(OUTPUT_SAMPLE_RATE, 2);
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
      if (stop()) return null;
      post({ type: "progress", id, frames: seconds, total: seconds, heapMB: heapMB(), gpuMB: 0 });
      return meter.result();
    } finally {
      cancelled.delete(id);
      sound.close();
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
        slots = message.decoders.map((port) => ({
          client: new DecodeClient(port),
          source: -1,
          busy: false,
        }));
        return;
      case "start":
        exportJob(
          message.id,
          message.file,
          message.sources,
          message.cuts,
          message.settings,
          message.mix,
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
      case "lose-context": {
        const job = running.get(message.id);
        if (message.atFrame === undefined) job?.loseContext();
        else if (job) job.loseAt = message.atFrame;
        return;
      }
      case "pause":
        if (message.paused) paused.add(message.id);
        else paused.delete(message.id);
        return;
      case "render-audio":
        renderAudio(message.sources, message.mix, message.from, message.frames).then(
          ({ left, right }) =>
            post({ type: "audio", id: message.id, left, right }, [left.buffer, right.buffer]),
          (error: unknown) => post({ type: "error", id: message.id, message: String(error) }),
        );
        return;
      case "measure-loudness":
        measureLoudness(message.id, message.sources, message.mix, message.from, message.to).then(
          (result) => post({ type: "loudness", id: message.id, result }),
          (error: unknown) => post({ type: "error", id: message.id, message: String(error) }),
        );
        return;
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
