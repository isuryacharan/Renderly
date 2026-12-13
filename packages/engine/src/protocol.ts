// Messages between the main thread and the render worker. Times are integer flicks.

import type { LutData } from "./grade-shader";
import type { PackItemData } from "./compositor";
import type { EffectStatus } from "./effect-runtime";
import type { MediaImageData } from "./media-images";
import type { StickerData } from "./sticker-runtime";
import type { BackgroundImageData } from "./background-image";
import type { TextFontData, TextItemData } from "./text-layouts";
import type { BackgroundSettings } from "@renderly/core";
import type { DeviceInfo, DeviceTier, Flicks, MediaInput, OpenResult } from "@renderly/media";
import type { CachedRange, RangePlay } from "./prerender";
import type { PreviewScale, Size, ViewerView } from "./layout";
import type { Cut, PreviewOverride } from "./timeline";
import type { ScopeFrame, ScopeSettings } from "./scopes";
import type { LoupeColours } from "./scopes-gpu";

export interface LayerStats {
  layer: number;
  /** Distinct frames uploaded per second over the last report interval. */
  fps: number;
  presented: number;
  dropped: number;
  late: number;
  /** Keyframe-only updates, used when the layer had no decoder. */
  keyframes: number;
  /** True when the layer's current run has a decoder stream. */
  decoding: boolean;
}

/** Person masks of the pictures composited (S11.1). */
export interface PersonStats {
  /** Over the last report interval: pictures with their own mask, and ones it was late for. */
  exact: number;
  waiting: number;
  /** Layers of the picture on screen whose own mask is not here yet. */
  now: number;
  /** Why masks cannot be had for the picture on screen (no model here, a file offline). */
  unavailable: string[];
}

export interface RenderStats {
  /** The lowest per-layer fps among layers showing something, over the last report interval. */
  fps: number;
  /** Totals since the last play started. */
  presented: number;
  /** Frames decoded but never shown: the playhead had passed them, or the context was lost. */
  dropped: number;
  /** Display refreshes where the frame due was not decoded yet (the picture held too long). */
  late: number;
  /** CPU time of the worker's per-refresh work, in ms. */
  tickMeanMs: number;
  tickMaxMs: number;
  /**
   * Playback frames decoded over the last report interval: their mean time from submission to
   * the decoder to its output (includes waiting in the decoder's queue), and how many a second.
   */
  decodeMeanMs: number;
  decodedPerSecond: number;
  /** Longest gap between two display refreshes in the worker. */
  refreshMaxMs: number;
  playhead: Flicks;
  /** Time from the play request to the clock starting, for the last play. */
  startLatencyMs: number;
  playing: boolean;
  contextLost: boolean;
  contextRestores: number;
  working: Size;
  /** Frames on loan from the decoder right now (the leak counter). */
  framesOutstanding: number;
  /** Frames received and waiting for their time. */
  queued: number;
  /** True when playback follows the audio clock. */
  audioClock: boolean;
  /** Start time of the first frame the current play put on screen. */
  firstShown: Flicks | null;
  /**
   * Picture against sound, checked every refresh while following the audio clock: how far the
   * heard time is into the frame on screen, in ms. In sync means 0 <= offset < frame duration.
   */
  sync: { checks: number; outOfSync: number; minMs: number; maxMs: number };
  /** Cut boundaries crossed since the last play started. */
  cuts: {
    passed: number;
    /** Boundaries where the old picture stayed up for at least one refresh. */
    held: number;
    maxHoldMs: number;
    /** Boundaries whose first frame was not the source frame due at that moment. */
    inexact: number;
    /** Frames decoded for either side of a cut but never shown. */
    droppedAtCuts: number;
  };
  decoders: {
    pool: number;
    /** Decoders decoding a stream right now (the pool keeps one more for keyframes and seeks). */
    busy: number;
    /** File opens since the last play started. */
    opens: number;
  };
  layers: LayerStats[];
  /**
   * GPU memory the renderer accounts for: render targets, the upload texture, decoded frames on
   * loan. Peak since the last play started. `refused`: targets not created at the ceiling.
   */
  memory: {
    usedMB: number;
    peakMB: number;
    ceilingMB: number;
    refused: number;
    /** Times the GPU reported running out of memory (each halved the ceiling). */
    outOfMemory: number;
  };
  /** The device's tier (decision 0022): its budgets are smaller below "high". */
  tier: DeviceTier;
  /**
   * Prerendered ranges (S9.3, decision 0055) since the last play started: frames shown from them,
   * and how ranges drawn live have played since the last report (totals of this play).
   */
  ranges: {
    offered: number;
    /** A range is on screen now. */
    showing: boolean;
    presented: number;
    dropped: number;
    late: number;
    /** Ranges begun. */
    entered: number;
    live: RangePlay[];
  };
  persons: PersonStats;
  /** Pack effects (S3.2): those that cannot run, and the time per frame of those that ran. */
  effects: EffectStatus[];
  /**
   * Text clips (S4.3), since the last report: text layers drawn and the glyphs they drew (each
   * glyph once), the frames that drew text, CPU time per layer (mean and largest) and per frame.
   */
  text: {
    layers: number;
    glyphs: number;
    frames: number;
    meanMs: number;
    maxMs: number;
    frameMs: number;
  };
  /**
   * Scopes (S6.4), since the last report: frames whose scopes were computed, their GPU time per
   * frame (timer queries; null where the browser has none) and the worker's CPU time per frame,
   * and frames skipped because earlier ones were still being read back. All 0 while no scope shows.
   */
  scopes: {
    frames: number;
    gpuMeanMs: number | null;
    gpuMaxMs: number | null;
    cpuMeanMs: number;
    cpuMaxMs: number;
    skipped: number;
    /** False when the GPU cannot blend 32-bit floats: counts above 2048 a bin are approximate. */
    exact: boolean;
  };
  /** Since the last scrub started. */
  scrub: {
    requests: number;
    /** New pictures put on screen: keyframes, exact frames and cache hits. */
    updates: number;
    keyframes: number;
    /**
     * Keyframe pictures that were the exact frame due at the time asked for (all of them on an
     * all-intra source such as a proxy, decision 0048).
     */
    keyframesOnFrame: number;
    exact: number;
    cacheHits: number;
    /** Seek requests replaced by a newer one before they ran. */
    skipped: number;
  };
}

export interface LoadResult {
  /** One result per source, in order. */
  sources: OpenResult[];
  /** The edit list in use: the one given, or one cut over the whole of source 0. */
  cuts: Cut[];
  duration: Flicks;
  /** Display refreshes the renderer had run when the edit list took effect. */
  refresh?: number;
}

export type ToRenderer =
  | {
      type: "init";
      canvas: OffscreenCanvas;
      /** One port per decode worker in the pool. */
      decoders: MessagePort[];
      /** The audio clock (see @renderly/audio ClockBuffer). */
      audioClock: SharedArrayBuffer;
      size: Size;
      /** The renderer writes [playhead, playing, refresh count] here every refresh. */
      playhead?: SharedArrayBuffer;
      /** Tests only: every decoder seek waits this long first (see `testSeekDelayMs`). */
      testSeekDelayMs?: number;
      /** What the main thread measured of the device (decision 0022); the GPU is added here. */
      device?: DeviceInfo;
    }
  /** The canvas's size in device pixels changed. */
  | { type: "resize"; size: Size }
  /** Where AI inputs come from (S11.1, input-client.ts): the app's input service. */
  | { type: "inputs"; port: MessagePort }
  /** Opens the sources and sets the edit list (null: one cut over the whole of source 0). */
  | {
      type: "load";
      id: number;
      sources: MediaInput[];
      cuts: Cut[] | null;
      /** The sequence's size; left out, the first source's size. */
      size?: Size;
      /** What fills the frame behind the clips; black when left out. */
      canvasBackground?: BackgroundSettings;
    }
  /**
   * Changes the edit list in place: `added` sources are appended to the ones already loaded, and
   * `cuts` refer to all of them. Replies with "loaded"; the result lists the added sources only.
   */
  | {
      type: "update";
      id: number;
      added: MediaInput[];
      cuts: Cut[];
      size: Size;
      canvasBackground?: BackgroundSettings;
      /** The sequence's length when sound runs past the last picture; playback stops there. */
      end?: Flicks;
    }
  /** A colour lookup table clips refer to by `id`, or null to forget it (S2.6). */
  | { type: "lut"; id: string; lut: LutData | null }
  /** A pack effect clips name by `key` (pack/item@version), or null to forget it (S3.2). */
  | { type: "effect-item"; key: string; item: PackItemData | null }
  /** A sticker item sticker clips name by `key` (pack/item@version), or null to forget it (S3.10). */
  | { type: "sticker-item"; key: string; item: StickerData | null }
  /** An image file clips show by `key` (decision 0064), or null to forget it. */
  | { type: "media-image"; key: string; image: MediaImageData | null }
  /** A background picture a sequence's background names by its file, or null to forget it. */
  | { type: "background-image"; file: string; image: BackgroundImageData | null }
  /**
   * A text-related pack item (S4.5 text animation, S4.8 caption style) texts name by `key`
   * (pack/item@version), or null to forget it.
   */
  | { type: "text-item"; key: string; item: TextItemData | null }
  /** Every font text clips may use (S4.3), replacing the ones given before. */
  | { type: "text-fonts"; fonts: TextFontData[] }
  /**
   * The hover preview (S3.4): one more effect on one clip, drawn by this renderer only; null
   * ends it. Never part of the edit list, and the export worker has no such message.
   */
  | { type: "preview-effect"; override: PreviewOverride | null }
  /**
   * The prerendered ranges (S9.3) playback may show in place of drawing live, replacing the ones
   * offered before; only ranges whose pictures are those of the edit list now in use. `frame` and
   * `length` are the sequence's frame and a range's length in flicks.
   */
  | { type: "ranges"; ranges: CachedRange[]; frame: Flicks; length: Flicks }
  /** The matte view (S2.7): shows `layer`'s alpha as grey instead of the picture; null ends it. */
  | { type: "matte"; layer: number | null }
  /**
   * Scopes (S6.4): the scopes on screen; null (or no kinds) turns them off, and
   * the renderer then does no scope work. Replies with "scopes" for each frame presented.
   */
  | { type: "scopes"; settings: ScopeSettings | null }
  /**
   * The magnifier (S6.4): an enlarged square of the frame's pixels centred on the point (x, y) of
   * the frame (0..1 from the top left), drawn over the picture on screen only; null hides it.
   * Replies with "magnifier-value" for the centre pixel.
   */
  | { type: "magnifier"; point: { x: number; y: number } | null; colours: LoupeColours }
  /**
   * The eyedropper (S2.7): replies with the colour of `layer`'s own picture (before its key, grade
   * and mask) at the point (x, y) of the frame, 0..1 from the top left, as shown at the playhead.
   */
  | { type: "pick"; id: number; layer: number; x: number; y: number }
  /** How the picture sits in the canvas, and the colour around it (0xRRGGBB). */
  | { type: "view"; view: ViewerView; background: number }
  /** `session` is the audio session to follow, or 0 to run on the display refresh. */
  | { type: "play"; from: Flicks; session: number }
  /** Stops and replies with the start of the frame on screen, where playback should resume. */
  | { type: "pause"; id: number }
  /** Shows the exact frame at `time`. */
  | { type: "seek"; id: number; time: Flicks }
  /** Parity test: shows the exact frame at `time` and replies with the composite's pixels. */
  | { type: "read-frame"; id: number; time: Flicks }
  /** Dragging: keyframe pictures while it moves, exact frames once it rests. Fire and forget. */
  | { type: "scrub"; time: Flicks }
  /** The drag ended: replies once every layer shows its exact frame. */
  | { type: "scrub-end"; id: number }
  | { type: "preview-scale"; scale: PreviewScale }
  /** Test hook: loses the WebGL context and restores it after `restoreAfterMs` (never if < 0). */
  | { type: "lose-context"; restoreAfterMs: number };

export type FromRenderer =
  | { type: "ready" }
  /** The GPU the renderer draws with (decision 0022), once at start. */
  | { type: "gpu"; maxTextureSize: number; renderer: string; software: boolean }
  | { type: "loaded"; id: number; result: LoadResult }
  | { type: "seeked"; id: number; time: Flicks | null }
  | { type: "paused"; id: number; time: Flicks }
  | { type: "frame-pixels"; id: number; pixels: Uint8Array; width: number; height: number }
  | { type: "scrubbed"; id: number; time: Flicks }
  /** 8-bit straight RGBA, or null where the layer shows nothing. */
  | { type: "picked"; id: number; color: [number, number, number, number] | null }
  | { type: "stats"; stats: RenderStats }
  /** One presented frame's scopes (S6.4), as asked for with "scopes". */
  | { type: "scopes"; frame: ScopeFrame }
  /** The magnifier's centre pixel: its RGB as the frame holds it (0..1) and which pixel it is. */
  | { type: "magnifier-value"; rgb: [number, number, number]; texel: [number, number] }
  /** A pack effect cannot run (its shader does not compile): it is skipped. Sent once. */
  | { type: "effect-error"; key: string; message: string }
  /** A range's file could not be played: it is drawn live, and the range is no longer offered. */
  | { type: "range-failed"; key: string; message: string }
  /**
   * The GPU context was lost (a driver fault, the graphics process restarting, too little graphics
   * memory) or came back; the picture is drawn again once it is back (decision record 0021).
   */
  | { type: "gpu-context"; lost: boolean }
  /** `id` is set when the error belongs to a request (open, seek); that request fails. */
  | { type: "error"; id?: number; message: string };
