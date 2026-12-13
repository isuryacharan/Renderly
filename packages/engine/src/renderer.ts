// The render worker: owns the OffscreenCanvas and its WebGL2 context, plays a layered edit list
// from a pool of decode workers (frames arrive straight from them over MessagePorts), composites
// the layers and puts the result on screen.
//
// Clips with sound follow the audio clock: the playhead is the timeline time being heard when the
// next refresh reaches the screen. Otherwise playback runs on the display refresh. Either way the
// start waits until the decoders are primed and the display is steady (see PREROLL_FRAMES).
//
// Decoder scheduling: on every layer, the run at the playhead and the runs coming up
// (timeline.ts `wantedRuns`) get a decoder stream, current runs first and top layer first. When
// there are not enough decoders for every current run, the layers left over show keyframe-only
// updates from a reserved decoder instead of stalling the others.

import type { LutData } from "./grade-shader";
import { ClockBuffer, heardSessionTime, PlaybackState } from "@renderly/audio";
import {
  budgetsFor,
  DecodeClient,
  DEFAULT_MAX_FRAMES_IN_FLIGHT,
  FLICKS_PER_SECOND,
  UNKNOWN_DEVICE,
  withGpu,
  type Budgets,
  type DeviceInfo,
  type DecodedFrame,
  type Endpoint,
  type MediaInput,
  type OpenResult,
} from "@renderly/media";
import type { BackgroundSettings } from "@renderly/core";
import * as THREE from "three";
import { BLACK_BACKGROUND } from "./blend";
import { Compositor, FrameCache, type PackItemData } from "./compositor";
import { FrameQueue } from "./frame-queue";
import { FrameUploader } from "./frame-upload";
import { makeTarget } from "./gpu";
import { viewRect, workingSize, type PreviewScale, type Size, type ViewerView } from "./layout";
import {
  decodedFrameBytes,
  halfFloatTargetBytes,
  MemoryBudget,
  mipmappedTextureBytes,
} from "./memory";
import { Presenter } from "./present";
import { Loupe, ScopeRenderer, type LoupeColours } from "./scopes-gpu";
import type { ScopeSettings } from "./scopes";
import type { CachedRange, RangePlay } from "./prerender";
import type { FromRenderer, LayerStats, LoadResult, RenderStats, ToRenderer } from "./protocol";
import { RefreshMeter } from "./refresh-meter";
import { Retimer } from "./retime";
import { drawRetimed, readOf, seekPair, seekRun } from "./retime-layer";
import { LatestWins, SETTLE_MS } from "./scrub";
import { MediaImages, type MediaImageData } from "./media-images";
import { InputClient, type InputNeed } from "./input-client";
import {
  givePersons,
  pictured,
  personNeeds,
  personNeedsAhead,
  type PersonState,
  type Pictured,
} from "./person-input";
import type { StickerData } from "./sticker-runtime";
import type { BackgroundImageData } from "./background-image";
import type { TextFontData, TextItemData } from "./text-layouts";
import { textStats } from "./text-runtime";
import { timelineWords } from "./mask-text";
import {
  IDENTITY,
  runAnimates,
  runDraw,
  runIdAt,
  runTransformAt,
  frameDraws,
  quickRun,
  adjustmentsChange,
  imageUses,
  stickerDraws,
  stickersAt,
  textsChange,
  shownTime,
  sourceTime,
  timelineDuration,
  timelineTime,
  toTimeline,
  wantedRuns,
  withOverride,
  type Cut,
  type PreviewOverride,
  type Run,
  type Timeline,
} from "./timeline";

/** What the renderer needs from its worker scope. */
export interface RendererScope extends Endpoint {
  requestAnimationFrame(callback: (now: number) => void): number;
}

interface Gpu {
  canvas: OffscreenCanvas;
  renderer: THREE.WebGLRenderer;
  uploader: FrameUploader;
  presenter: Presenter;
  compositor: Compositor;
  cache: FrameCache;
  /** Reduced-size pictures while dragging (keyframes), with an uploader that skips mipmaps. */
  scrubCompositor: Compositor;
  fastUploader: FrameUploader;
  /** Pictures between source frames (S9.5). */
  retimer: Retimer;
  /** The project's image files, for both compositors (decision 0064). */
  images: MediaImages;
}

type SourceInfo = Extract<OpenResult, { ok: true }>;

interface Slot {
  client: DecodeClient;
  /** Source the decoder has open, or -1. */
  source: number;
  stream: Stream | null;
  lastUsed: number;
}

/** A decoded frame placed on the timeline. */
interface TimelineFrame {
  decoded: DecodedFrame;
  run: number;
  time: number;
  duration: number;
}

interface Stream {
  run: number;
  slot: Slot;
  /** Timeline time of its first frame. */
  from: number;
  queue: FrameQueue<TimelineFrame>;
  ended: boolean;
  stopped: boolean;
  stop: () => void;
  /** Lifts the stream's pacing (once its run plays). */
  unpace: () => void;
}

/** Per layer, indexed like `timeline.layers`. */
interface LayerState {
  currentRun: number;
  /** The frame in the layer's target, if any. */
  shown: { run: number; time: number; duration: number } | null;
  /** What that picture is of, for its person mask (S11.1); null for a file that is no media. */
  picture: Pictured | null;
  cutAt: number | null;
  presented: number;
  presentedSinceReport: number;
  dropped: number;
  late: number;
  keyframes: number;
  lastKeyframeAt: number;
  /**
   * Under FPS lag: the run and hold start (`run:time`) the picture in the target is for, so the
   * frames of the rest of the hold are passed over.
   */
  heldFor: string | null;
  /**
   * Of a retimed run (S9.5) while playing: the frame its picture is made from, kept until the
   * next one takes its place, and what the picture was last drawn for.
   */
  pair: { run: number; a: TimelineFrame; drawn: string } | null;
}

/**
 * A prerendered range as a decoder stream plays it (S9.3): a run of its own file. Their ids, and
 * their files' numbers, start where no timeline run's or source's do.
 */
interface RangeRun {
  id: number;
  range: CachedRange;
  run: Run;
}
const RANGE_IDS = 1e9;
/** How long before a range begins it may take a decoder from a layer being drawn. */
const RANGE_TAKES_DECODER = 0.5 * FLICKS_PER_SECOND;

const STATS_INTERVAL_MS = 1000;
/**
 * Playback start. Starting a hardware decoder briefly stalls the GPU, which delays display
 * refreshes by 30-100 ms; a clock already running then skips frames. So the clock waits until
 * the decoders have filled their frames-in-flight budget (they are then idle, waiting for credit)
 * and the last few refreshes arrived on time. MAX_START_WAIT_MS bounds the wait on a machine that
 * never looks steady.
 */
const PREROLL_FRAMES = DEFAULT_MAX_FRAMES_IN_FLIGHT;
/** The smallest GPU memory ceiling an allocation failure lowers it to. */
const MIN_GPU_CEILING = 128 * 1024 * 1024;
const STEADY_REFRESHES = 3;
const MAX_START_WAIT_MS = 1000;
/**
 * For this long after the display clock starts, a late refresh delays the clock instead of
 * skipping frames: the first uploads from a new decoder can still stall the GPU once or twice.
 */
const START_GRACE_MS = 500;
/** Runs after the current one that always have a decoder ready, and how far ahead in time. */
const MIN_RUNS_AHEAD = 2;
const LOOKAHEAD = 1.5 * FLICKS_PER_SECOND;
/** Image files are decoded this far before their clips start (a large photo takes ~0.3 s). */
const IMAGE_LOOKAHEAD = 3 * FLICKS_PER_SECOND;
/**
 * Runs per layer that may be prepared at once. More than there are decoders: a decoder is freed
 * as soon as its run is fully decoded (its frames wait in the render queue), so a string of clips
 * a few frames long is prepared one after another on whichever decoder frees up first.
 */
const MAX_PREPARED_RUNS = 8;
/**
 * Gap between decode submissions for streams prepared while the picture is playing. Feeding a
 * hardware decoder 4K frames in a burst stalls the GPU thread and drops frames on screen; 8 ms
 * per decoder does not (measured in S0.5, also with three decoders at once). Streams started
 * before the clock runs are not paced: nothing is moving on screen yet.
 */
const PREPARE_PACE_MS = 8;
/** How often a layer without a decoder is refreshed from its nearest keyframe. */
const KEYFRAME_INTERVAL_MS = 500;
/**
 * Keyframe pictures shown while dragging fit within this size. Uploading and compositing them at
 * full 4K, with mipmaps, delayed the page's own frames by 40-55 ms right after the GPU had been
 * idle (S0.7); decoding alone did not.
 */
const SCRUB_PICTURE_MAX: Size = { width: 960, height: 540 };
const scrubSize = (working: Size): Size => {
  const fit = Math.min(
    1,
    SCRUB_PICTURE_MAX.width / working.width,
    SCRUB_PICTURE_MAX.height / working.height,
  );
  return {
    width: Math.max(2, Math.round(working.width * fit)),
    height: Math.max(2, Math.round(working.height * fit)),
  };
};
/** Minimum gap between a layer's keyframe seeks while scrubbing: up to 40 updates a second. */
const MIN_KEYFRAME_SEEK_GAP_MS = 25;
/**
 * The renderer's GPU memory ceiling: render targets, the upload texture and decoded frames on
 * loan. Targets past it are refused; frames are bounded by the decoders' in-flight limit.
 */
export const GPU_MEMORY_CEILING = 1536 * 1024 * 1024;

/**
 * Whether a decoder failure is the machine running out of decoding resources (WebCodecs reports
 * "QuotaExceededError", a reclaimed codec, or insufficient resources) rather than a bad file.
 */
export function isResourceError(message: string): boolean {
  return /QuotaExceeded|reclaim|insufficient resources|out of memory|allocation failed|too many/i.test(
    message,
  );
}

const newLayerState = (): LayerState => ({
  currentRun: -1,
  shown: null,
  picture: null,
  cutAt: null,
  presented: 0,
  presentedSinceReport: 0,
  dropped: 0,
  late: 0,
  keyframes: 0,
  lastKeyframeAt: -Infinity,
  heldFor: null,
  pair: null,
});

/** Text layers drawn since the last report: how many, and their mean and largest CPU time. */
export function serveRenderer(scope: RendererScope): void {
  let gpu: Gpu | null = null;
  const budget = new MemoryBudget(GPU_MEMORY_CEILING);
  /**
   * The device's budgets (decision 0022): from the main thread's measurements and this worker's
   * own GPU. On a "high" device they are the M0 values above.
   */
  let budgets: Budgets = budgetsFor(UNKNOWN_DEVICE);
  /** Frames each decoder may have out, and what a stream needs before playback starts. */
  let framesInFlight = DEFAULT_MAX_FRAMES_IN_FLIGHT;
  let prerollFrames = PREROLL_FRAMES;
  /** Times the GPU said it was out of memory, and the ceiling was lowered for it. */
  let outOfMemory = 0;
  /** Errors in the refresh loop: reported once each, the loop goes on. */
  const tickErrors = new Set<string>();
  /**
   * Runs whose decoder stream failed: not tried again before `until` (250 ms, doubling to 4 s),
   * so a file that keeps failing neither spins the refresh loop nor repeats its message.
   */
  const streamBackoff = new Map<number, { count: number; until: number }>();
  /** Decoders for streams; the last decoder in the pool is kept for keyframe updates and seeks. */
  let slots: Slot[] = [];
  let reserved: Slot | null = null;
  let sources: { input: MediaInput; info: SourceInfo | null }[] = [];
  let timeline: Timeline = {
    runs: [],
    layers: [],
    adjustments: [],
    stickers: [],
    texts: [],
    shapes: [],
    transitions: [],
    duration: 0,
  };
  let sequence: Size = { width: 2, height: 2 };
  let canvasSize: Size = { width: 1, height: 1 };
  let scale: PreviewScale = 1;
  let contextLost = false;
  let contextRestores = 0;
  let clock: ClockBuffer | null = null;
  /** How the picture sits in the canvas, and the colour around it. */
  let view: ViewerView = { zoom: null, pan: { x: 0, y: 0 } };
  let background = 0x000000;
  /** Where the sound ends, when it runs past the last picture: playback goes on to there. */
  let soundEnd = 0;
  /** The sequence's background (behind the clips; `background` is the viewer's, around them). */
  let canvasBackground: BackgroundSettings = BLACK_BACKGROUND;
  /** Written every refresh: [playhead, playing (1 or 0), refresh count]. Read by the main thread. */
  let playheadOut: Float64Array | null = null;
  let refreshCount = 0;

  const streams = new Map<number, Stream>();
  let layers: LayerState[] = [];
  let playing = false;
  let playFrom = 0;
  let clockStart: number | null = null;
  let playhead = 0;
  /** Colour lookup tables by id, kept to hand them to a new compositor. */
  const luts = new Map<string, LutData>();
  /** Pack effects by `pack/item@version` (S3.2), kept likewise. */
  const effectItems = new Map<string, PackItemData>();
  /** Sticker items clips name (S3.10), kept to give a new compositor after a context loss. */
  const stickerItems = new Map<string, StickerData>();
  const mediaImages = new Map<string, MediaImageData>();
  /** Background pictures by file (version 18), kept likewise. */
  const backgroundImages = new Map<string, BackgroundImageData>();
  let textFonts: TextFontData[] = [];
  /** Text-related pack items (S4.5 text animations, S4.8 caption styles), kept likewise. */
  const textItems = new Map<string, TextItemData>();
  /** AI inputs (S11.1, S11.2): null while there is no input service to ask. */
  let inputs: InputClient | null = null;
  /** The masks of the last composite, and how many were the frame's own since the last report. */
  let persons: PersonState = { exact: 0, waiting: 0, unavailable: [] };
  let personsExact = 0;
  let personsWaiting = 0;
  /** What the last composite needs: an exact frame waits for it. */
  let personsNeeded: InputNeed[] = [];
  /** What each layer's picture in the scrub compositor is of. */
  const scrubPictures = new Map<number, Pictured>();
  /** An effect that cannot run is reported once (both compositors would report it). */
  const effectErrors = new Set<string>();
  const reportEffect = (key: string, message: string) => {
    if (effectErrors.has(key)) return;
    effectErrors.add(key);
    post({ type: "effect-error", key, message });
  };
  /** The layer whose matte the viewer shows instead of the picture (S2.7), or null. */
  let matte: number | null = null;
  /** Scopes on screen (S6.4), or null: then nothing below is made and no scope work runs. */
  let scopeSettings: ScopeSettings | null = null;
  let scopes: ScopeRenderer | null = null;
  /** The picture changed since the scopes last ran (a magnifier move alone redraws, not this). */
  let scopesDue = false;
  /** The magnifier (S6.4): the frame point it is centred on, or null. */
  let magnifier: { x: number; y: number; colours: LoupeColours } | null = null;
  let loupe: Loupe | null = null;
  /** Scope objects hold raw GL objects (pixel buffers, fences): a lost context ends them. */
  const dropScopes = () => {
    scopes?.dispose();
    scopes = null;
    loupe?.dispose();
    loupe = null;
    budget.set("scopes", 0);
  };
  /** The hover preview's extra effect on one clip (S3.4), or null. Preview only. */
  let override: PreviewOverride | null = null;
  /** The playhead of the last composite: adjustment layers recomposite when they change. */
  let composedAt = 0;
  let dirty = false;
  let keyframeBusy = false;
  let exactChain: Promise<unknown> = Promise.resolve();
  /** What is on screen when it is not the composite: a cached frame while scrubbing. */
  let display: THREE.Texture | null = null;

  // Scrubbing.
  let scrubbing = false;
  let scrubTarget = 0;
  let lastMoveAt = 0;
  let settled = true;
  /** Exact time each layer's picture was decoded for, while settling. */
  let layerExactAt: (number | null)[] = [];
  const settleWaiters: (() => void)[] = [];
  let scrubJobs: LatestWins<{ t: number; exact: boolean }>[] = [];
  let lastKeyframeSeek: number[] = [];
  const newScrubStats = () => ({
    requests: 0,
    updates: 0,
    keyframes: 0,
    keyframesOnFrame: 0,
    exact: 0,
    cacheHits: 0,
  });
  let scrubStats = newScrubStats();
  // Prerendered ranges (S9.3, decision 0055), shown only while playing.
  /** The ranges offered, by start, each with the number its stream and file go by. */
  let ranges: RangeRun[] = [];
  let nextRangeId = RANGE_IDS;
  /** The files of the ranges offered. */
  const rangeFiles = new Map<number, { input: MediaInput; info: SourceInfo | null }>();
  /** The sequence's frame and a range's length in flicks, or 0 before they are known. */
  let grid = { frame: 0, length: 0 };
  /** The range being shown, or null while drawing live. */
  let inRange: RangeRun | null = null;
  /** Back from a range: its last picture stays until every layer has one of its own. */
  let leaving = false;
  let rangeTarget: THREE.WebGLRenderTarget | null = null;
  /** The frame of a range on screen. */
  let rangeShown: { time: number; duration: number } | null = null;
  const newRangeStats = () => ({ presented: 0, dropped: 0, late: 0, entered: 0 });
  let rangeStats = newRangeStats();
  /** How each range has played live since this play started, and which changed since the report. */
  const livePlays = new Map<number, RangePlay>();
  const livePlaysChanged = new Set<number>();
  let liveFrame = -1;
  let liveLate = -1;
  /** Audio session this playback follows; 0 when it runs on the display refresh. */
  let audioSession = 0;
  let goSent = false;
  /** Time of the first frame this play put on the bottom layer, to check resume continuity. */
  let firstShown: number | null = null;

  // Stats since the last play started.
  let syncChecks = 0;
  let outOfSync = 0;
  let syncMinMs = Infinity;
  let syncMaxMs = -Infinity;
  let cutsPassed = 0;
  let cutsHeld = 0;
  let maxHoldMs = 0;
  let cutsInexact = 0;
  let droppedAtCuts = 0;
  let opens = 0;
  // Per report interval.
  let tickTotal = 0;
  let tickMax = 0;
  let ticks = 0;
  let lastReport = 0;
  // Playback frames decoded since the last report, and their total decode time (submission to
  // output), for the performance HUD.
  let decodeTotal = 0;
  let decodes = 0;
  let lastTick: number | null = null;
  let refreshMax = 0;
  const refreshes = new RefreshMeter();
  let steadyRefreshes = 0;
  let playRequestedAt = 0;
  let startLatency = 0;

  const post = (message: FromRenderer) => scope.postMessage(message, []);
  const runOf = (id: number) => timeline.runs[id] as Run;
  const sourceOf = (source: number) =>
    source >= RANGE_IDS ? rangeFiles.get(source) : sources[source];

  function init(
    canvas: OffscreenCanvas,
    ports: MessagePort[],
    audioClock: SharedArrayBuffer,
    size: Size,
    playheadBuffer?: SharedArrayBuffer,
    testSeekDelayMs = 0,
    device: DeviceInfo = UNKNOWN_DEVICE,
  ): void {
    clock = new ClockBuffer(audioClock);
    if (playheadBuffer) playheadOut = new Float64Array(playheadBuffer);
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(1);
    renderer.autoClear = false;
    applyDevice(device, renderer.getContext());
    // three.js prevents the default on loss, so the browser gives the context back when it can.
    canvas.addEventListener("webglcontextlost", () => {
      contextLost = true;
      dropScopes();
      gpu?.retimer.releaseAll();
      post({ type: "gpu-context", lost: true });
    });
    canvas.addEventListener("webglcontextrestored", () => {
      contextLost = false;
      contextRestores++;
      post({ type: "gpu-context", lost: false });
      // three.js re-creates its GPU objects on next use; the pictures must be redrawn, and the
      // image files read again (their decoded pictures were given back once on the GPU).
      gpu?.images.reset();
      repaint();
    });
    const images = new MediaImages(renderer, budget, imageArrived);
    for (const [key, image] of mediaImages) images.set(key, image);
    gpu = {
      canvas,
      images,
      renderer,
      uploader: new FrameUploader(renderer),
      presenter: new Presenter(renderer),
      compositor: new Compositor(
        renderer,
        budget,
        "",
        reportEffect,
        () => {
          // An effect's images arrived: redraw the picture with them.
          gpu?.cache.clear();
          if (!playing) composite();
        },
        images,
      ),
      cache: new FrameCache(renderer, budget, budgets.frameCacheEntries),
      scrubCompositor: new Compositor(renderer, budget, "scrub ", reportEffect, undefined, images),
      retimer: new Retimer(renderer, budget),
      fastUploader: new FrameUploader(renderer, false),
    };
    for (const [id, lut] of luts) {
      gpu.compositor.setLut(id, lut);
      gpu.scrubCompositor.setLut(id, lut);
    }
    for (const [key, item] of effectItems) {
      gpu.compositor.setEffectItem(key, item);
      gpu.scrubCompositor.setEffectItem(key, item);
    }
    for (const [key, item] of stickerItems) {
      gpu.compositor.setSticker(key, item);
      gpu.scrubCompositor.setSticker(key, item);
    }
    for (const [file, image] of backgroundImages) {
      gpu.compositor.setBackgroundImage(file, image);
      gpu.scrubCompositor.setBackgroundImage(file, image);
    }
    gpu.compositor.setTextFonts(textFonts);
    gpu.scrubCompositor.setTextFonts(textFonts);
    for (const [key, item] of textItems) {
      gpu.compositor.setTextItem(key, item);
      gpu.scrubCompositor.setTextItem(key, item);
    }
    gpu.compositor.setMatte(matte);
    gpu.scrubCompositor.setMatte(matte);
    setCanvasBackground(canvasBackground);
    resize(size);
    const pool = ports.map((port) => ({
      client: new DecodeClient(port),
      source: -1,
      stream: null,
      lastUsed: 0,
    }));
    if (testSeekDelayMs > 0) for (const slot of pool) slot.client.setTestSeekDelay(testSeekDelayMs);
    reserved = pool.pop() ?? null;
    slots = pool;
    scope.requestAnimationFrame(tick);
    post({ type: "ready" });
  }

  /**
   * The budgets for this device, with this worker's GPU (its largest texture and whether it
   * draws in software), and tells the main thread what the GPU is.
   */
  function applyDevice(
    device: DeviceInfo,
    gl: WebGLRenderingContext | WebGL2RenderingContext,
  ): void {
    let info = device;
    try {
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      const name = String(
        gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "",
      );
      const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
      info = withGpu(device, { maxTextureSize, renderer: name });
      post({ type: "gpu", maxTextureSize, renderer: name, software: info.softwareGpu === true });
    } catch {
      // A context that cannot say: the budgets from the main thread's figures.
    }
    budgets = budgetsFor(info);
    budget.setCeiling(budgets.gpuMemoryMB * 1024 * 1024);
    framesInFlight = budgets.framesInFlight;
    prerollFrames = Math.min(PREROLL_FRAMES, framesInFlight);
  }

  /**
   * The GPU ran out of memory (WebGL's OUT_OF_MEMORY): the ceiling halves (to 128 MB at least),
   * the scrub cache is emptied, and the picture is drawn again inside the new ceiling. Targets
   * past it are refused, so the preview shows less instead of failing.
   */
  function checkOutOfMemory(): void {
    const gl = gpu?.renderer.getContext();
    if (!gl || contextLost) return;
    if (gl.getError() !== gl.OUT_OF_MEMORY) return;
    outOfMemory++;
    budget.setCeiling(Math.max(MIN_GPU_CEILING, Math.floor(budget.ceiling / 2)));
    gpu?.cache.clear();
    post({
      type: "error",
      message: `The GPU ran out of memory: the preview now keeps under ${Math.round(budget.ceiling / 1048576)} MB.`,
    });
    if (!playing) compositeDue = true;
  }

  function resize(size: Size): void {
    canvasSize = { width: Math.max(1, size.width), height: Math.max(1, size.height) };
    gpu?.renderer.setSize(canvasSize.width, canvasSize.height, false);
    dirty = scopesDue = true;
  }

  function rebuildTargets(): void {
    gpu?.compositor.resize(workingSize(sequence, scale));
    gpu?.retimer.releaseAll();
    gpu?.cache.resize(workingSize(sequence, scale));
    gpu?.scrubCompositor.resize(scrubSize(workingSize(sequence, scale)));
    dropRangeTarget();
    display = null;
    for (const state of layers) state.shown = state.picture = null;
  }

  /** Redraws the pictures after the targets were lost or rebuilt. */
  /**
   * Something the picture depends on changed while paused (a hover preview, a text or sticker
   * item): the next refresh composites once for all of them (newest wins).
   */
  let compositeDue = false;

  /** An image file, or an animated one's next frame, was decoded: redraw what is on screen. */
  function imageArrived(): void {
    gpu?.cache.clear();
    if (playing) return;
    if (scrubbing && scrubJobs.length > 0)
      for (const job of scrubJobs) job.request({ t: scrubTarget, exact: settled });
    else compositeDue = true;
  }

  /** Resolves once the image files on screen at `t` can be drawn. */
  async function imagesReady(t: number): Promise<void> {
    await gpu?.images.prepare(stickerDraws(timeline, t));
  }

  function repaint(): void {
    if (!playing) void showExact(playhead);
  }

  // --- decoders ---

  async function openOn(slot: Slot, source: number): Promise<OpenResult> {
    const entry = sourceOf(source);
    if (!entry) throw new Error(`No source ${source}`);
    const result = await slot.client.open(entry.input, framesInFlight);
    slot.source = result.ok ? source : -1;
    opens++;
    return result;
  }

  /** An idle stream decoder, preferring one that already has `source` open. */
  function idleSlot(source: number): Slot | null {
    const idle = slots.filter((slot) => !slot.stream);
    return (
      idle.find((slot) => slot.source === source) ??
      idle.sort((a, b) => a.lastUsed - b.lastUsed)[0] ??
      null
    );
  }

  /**
   * Starts a decoder stream for run `id` if a decoder is free. It decodes from timeline time `t`
   * when that falls inside the run (playback starting mid-run), else from the run's start.
   */
  function ensureStream(id: number, t: number): void {
    const planned = timeline.runs[id];
    if (!planned || streams.has(id)) return;
    const run = quickRun(planned);
    const backoff = streamBackoff.get(id);
    if (backoff && performance.now() < backoff.until) return;
    const slot = idleSlot(run.source);
    if (!slot) return;
    const stream: Stream = {
      run: id,
      slot,
      from: Math.max(run.start, t),
      queue: new FrameQueue<TimelineFrame>(),
      ended: false,
      stopped: false,
      stop: () => {},
      unpace: () => {},
    };
    slot.stream = stream;
    slot.lastUsed = performance.now();
    streams.set(id, stream);
    const from = t > run.start ? sourceTime(run, t) : run.in;
    // Unpaced only for runs under the playhead before the clock starts: nothing moves yet. A paced
    // stream is unpaced once its run plays (`advance`).
    const atPlayhead = t >= run.start && t < run.end;
    const paceMs = clockStart === null && atPlayhead ? 0 : PREPARE_PACE_MS;
    startStream(stream, run, from, paceMs)
      .then(() => streamBackoff.delete(id))
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        const count = (streamBackoff.get(id)?.count ?? 0) + 1;
        streamBackoff.set(id, {
          count,
          until: performance.now() + Math.min(4000, 250 * 2 ** (count - 1)),
        });
        // A decoder out of resources (decision 0022): each decoder may hold fewer frames from
        // now on, and this one opens its file again under the new budget.
        if (isResourceError(text) && framesInFlight > 2) {
          framesInFlight--;
          prerollFrames = Math.min(prerollFrames, framesInFlight);
          slot.source = -1;
        }
        if (count === 1) post({ type: "error", message: `Run ${id}: ${text}` });
        retire(stream);
      });
  }

  async function startStream(stream: Stream, run: Run, from: number, paceMs: number) {
    const { slot } = stream;
    if (slot.source !== run.source) {
      const result = await openOn(slot, run.source);
      if (!result.ok) throw new Error(`Cannot open source ${run.source}`);
    }
    if (stream.stopped) return;
    if (run.freeze) {
      // A freeze frame: one exact frame, shown for the whole run.
      const decoded = await seekRun(slot.client, run, run.in, "exact");
      if (decoded && !stream.stopped)
        stream.queue.push({
          decoded,
          run: stream.run,
          time: run.start,
          duration: run.end - run.start,
        });
      else decoded?.release();
      stream.ended = true;
      if (slot.stream === stream) slot.stream = null;
      return;
    }
    const playback = slot.client.play(
      from,
      run.out,
      (decoded) => {
        if (stream.stopped) {
          decoded.release();
          return;
        }
        if (decoded.decodeMs !== undefined) {
          decodeTotal += decoded.decodeMs;
          decodes++;
        }
        stream.queue.push(
          run.source >= RANGE_IDS
            ? {
                decoded,
                run: stream.run,
                // On the sequence's frames exactly: the file's own times are rounded.
                time: run.start + Math.round(decoded.time / grid.frame) * grid.frame,
                duration: grid.frame,
              }
            : {
                decoded,
                run: stream.run,
                time: timelineTime(run, decoded.time),
                duration: timelineDuration(run, decoded.time, decoded.duration),
              },
        );
      },
      paceMs,
      readOf(run, budgets.reverseHoldMB * 1024 * 1024),
    );
    stream.stop = playback.stop;
    // Paced to prepare it while something else plays; once its run plays it must keep up with
    // the clock, which at speeds above 1× means more frames a second than the pace allows.
    let paced = paceMs > 0;
    stream.unpace = () => {
      if (!paced) return;
      paced = false;
      playback.pace(0);
    };
    await playback.done;
    stream.ended = true;
    // Everything is decoded and queued here: the decoder can prepare another run.
    if (slot.stream === stream) slot.stream = null;
  }

  /** Starts a decoder stream for a prerendered range, if a decoder is free. */
  function ensureRangeStream(entry: RangeRun, t: number): void {
    const { id, run, range } = entry;
    const slot = streams.has(id) ? null : idleSlot(run.source);
    if (!slot) return;
    const stream: Stream = {
      run: id,
      slot,
      from: Math.max(run.start, t),
      queue: new FrameQueue<TimelineFrame>(),
      ended: false,
      stopped: false,
      stop: () => {},
      unpace: () => {},
    };
    slot.stream = stream;
    slot.lastUsed = performance.now();
    streams.set(id, stream);
    const paceMs = clockStart === null && t >= run.start ? 0 : PREPARE_PACE_MS;
    startStream(stream, run, stream.from - run.start, paceMs).catch((error: unknown) => {
      // A file that cannot be played (cut short, deleted): drawn live from here on, and the
      // editor is told, which deletes it.
      const wanted = !stream.stopped;
      retire(stream);
      if (!wanted) return;
      ranges = ranges.filter((other) => other !== entry);
      rangeFiles.delete(id);
      if (inRange === entry) leaveRange();
      post({
        type: "range-failed",
        key: range.key,
        message: error instanceof Error ? error.message : String(error),
      });
      if (playing) schedule(playhead);
    });
  }

  /** Stops a stream, frees its decoder and releases what it still holds. */
  function retire(stream: Stream): number {
    if (stream.stopped) return 0;
    stream.stopped = true;
    stream.stop();
    const left = stream.queue.clear();
    for (const frame of left) frame.decoded.release();
    if (stream.slot.stream === stream) stream.slot.stream = null;
    streams.delete(stream.run);
    return left.length;
  }

  function retireAll(): void {
    for (const stream of [...streams.values()]) retire(stream);
    for (const state of layers) dropPair(state);
  }

  /** Lets go of the frame a retimed layer's pictures were made from. */
  function dropPair(state: LayerState): void {
    state.pair?.a.decoded.release();
    state.pair = null;
  }

  // --- pictures ---

  /**
   * Uploads a frame into its layer's target and releases it at once. Returns false when it could
   * not be uploaded (context lost, or no target under the memory ceiling).
   */
  function show(
    layerIndex: number,
    decoded: DecodedFrame,
    run: number,
    time: number,
    duration: number,
  ) {
    try {
      const state = layers[layerIndex];
      if (!state) return false;
      state.shown = { run, time, duration };
      const runInfo = timeline.runs[run];
      const info = sources[runInfo?.source ?? -1]?.info;
      const layer = timeline.layers[layerIndex]?.layer ?? 0;
      const target = gpu?.compositor.layerTarget(layer);
      if (!gpu || !info || !target || contextLost) return false;
      const fit = runInfo?.transform.fit ?? "fit";
      state.picture = runInfo ? pictured(runInfo, decoded, info, target) : null;
      gpu.compositor.setPictureBox(
        layer,
        gpu.uploader.upload(decoded.frame, info.rotation, target, fit),
      );
      budget.set(
        "upload",
        mipmappedTextureBytes(decoded.frame.codedWidth, decoded.frame.codedHeight),
      );
      return true;
    } finally {
      decoded.release();
    }
  }

  /**
   * Draws a retimed run's picture at `t` (S9.5) from the frame there and the one after it. Both
   * stay the caller's to release.
   */
  function showRetimed(
    layerIndex: number,
    id: number,
    t: number,
    a: DecodedFrame,
    b: DecodedFrame | null,
  ): boolean {
    const state = layers[layerIndex];
    const run = timeline.runs[id];
    const info = sources[run?.source ?? -1]?.info;
    if (!state || !run?.retime) return false;
    // The picture is of this output frame: that is what rests on a pause.
    state.shown = { run: id, time: t, duration: run.retime.frame };
    if (!gpu || !info || contextLost) return false;
    budget.set("upload", mipmappedTextureBytes(a.frame.codedWidth, a.frame.codedHeight));
    // A picture between two frames takes the mask of the first: the matte follows its edges.
    state.picture = pictured(run, a, info, workingSize(sequence, scale));
    return drawRetimed({
      retimer: gpu.retimer,
      compositor: gpu.compositor,
      uploader: gpu.uploader,
      layer: timeline.layers[layerIndex]?.layer ?? 0,
      run,
      rotation: info.rotation,
      t,
      a,
      b,
    });
  }

  /** Decodes and shows a retimed run's exact picture at `t`. False when a newer read replaced it. */
  async function showPairAt(
    client: DecodeClient,
    layerIndex: number,
    id: number,
    t: number,
    wanted: () => boolean,
  ): Promise<boolean> {
    const run = runOf(id);
    const pair = await seekPair(client, run, sourceTime(run, t));
    if (!pair) return false;
    try {
      return wanted() && showRetimed(layerIndex, id, t, pair.a, pair.b);
    } finally {
      pair.a.release();
      pair.b?.release();
    }
  }

  /**
   * Composites every layer that has a run at the playhead, with that run's transform; `at` is the
   * time the layers' frames were shown for, when that is not the playhead (an exact frame whose
   * decode a later seek overtook: its picture must not take the newer playhead's time).
   */
  function composite(at: number = playhead): void {
    if (!gpu || contextLost) return;
    const draws = timeline.layers.flatMap(({ layer }, i) => {
      const state = layers[i];
      if (!state || state.currentRun < 0 || !state.shown) return [];
      return [runDraw(layer, runOf(state.currentRun), at, scale)];
    });
    // One place builds a frame (adjustment layers, transitions); a hovered item from the
    // library rides on it (S3.4), never reaching export or the project. Below full preview
    // quality motion blur takes fewer samples (`previewSamples`, decision 0039).
    const frame = withOverride(frameDraws(timeline, draws, at, scale), override, at);
    askPersons(frame, at);
    gpu.compositor.composite(frame);
    gpu.retimer.keepOnly(
      new Set(
        timeline.layers.flatMap(({ layer }, i) =>
          timeline.runs[layers[i]?.currentRun ?? -1]?.retime ? [layer] : [],
        ),
      ),
    );
    composedAt = at;
    display = null;
    dirty = scopesDue = true;
  }

  /** About what half a second of masks takes to work out (0.35-0.4 s at 30 fps, 0.7 s at 60). */
  const LATE_LEAD = FLICKS_PER_SECOND / 2;

  /**
   * Gives the compositor the person masks of the layers' pictures (S11.1), as far as they are
   * here, and asks for the rest and for those of the next seconds. While one is late the nearest
   * stands in, so a cut-out may trail the picture; the stats say so, and the frame is drawn
   * again once it has its own.
   */
  function askPersons(frame: ReturnType<typeof frameDraws>, at: number): void {
    if (!gpu) return;
    const pictures = new Map<number, Pictured>();
    timeline.layers.forEach(({ layer }, i) => {
      const picture = layers[i]?.picture;
      if (picture) pictures.set(layer, picture);
    });
    const needs = personNeeds(gpu.compositor, frame, pictures);
    personsNeeded = [...needs.values()];
    persons = givePersons(gpu.compositor, inputs, needs, pictures);
    personsExact += persons.exact;
    personsWaiting += persons.waiting;
    const ahead = personNeedsAhead(gpu.compositor, timeline, at, new Set(needs.keys()));
    // Playing on with masks late, the ones under the playhead would be late again: first the
    // footage from LATE_LEAD on, which can still be in time.
    const late = playing && persons.waiting > 0;
    const soon = personNeedsAhead(gpu.compositor, timeline, at + LATE_LEAD, new Set(needs.keys()));
    inputs?.want(late ? [...soon, ...personsNeeded, ...ahead] : [...personsNeeded, ...ahead]);
  }

  /** Shows the exact frames at timeline time `t`. Resolves with the bottom layer's frame time. */
  function showExact(t: number): Promise<number | null> {
    // One at a time: two running together seek the same decoder, and the newer seek cancels the
    // older one, leaving a layer undrawn (seen in the S0.8 parity test).
    const next = exactChain.then(() => showExactNow(t));
    exactChain = next.catch(() => null);
    return next;
  }

  async function showExactNow(t: number): Promise<number | null> {
    let bottom: number | null = null;
    for (const [i] of timeline.layers.entries()) {
      // Playback started while this seek was decoding: its frames would be stale.
      if (playing) return bottom;
      const state = layers[i] as LayerState;
      const id = runIdAt(timeline, i, t);
      state.currentRun = id;
      if (id < 0 || !reserved) continue;
      const run = runOf(id);
      if (reserved.source !== run.source && !(await openOn(reserved, run.source)).ok) continue;
      if (run.retime) {
        await showPairAt(reserved.client, i, id, t, () => !playing);
        if (playing) return bottom;
        if (i === 0) bottom = t;
        continue;
      }
      const decoded = await seekRun(reserved.client, run, sourceTime(run, t), "exact");
      if (!decoded) continue;
      if (playing) {
        decoded.release();
        return bottom;
      }
      const time = timelineTime(run, decoded.time);
      show(i, decoded, id, time, timelineDuration(run, decoded.time, decoded.duration));
      state.heldFor = run.hold ? `${id}:${shownTime(run, t)}` : null;
      if (i === 0) bottom = time;
    }
    await imagesReady(t);
    if (playing) return bottom;
    composite(t);
    return bottom;
  }

  /** Refreshes a layer that has no decoder from the keyframe at or before `t`. */
  function keyframeUpdate(layerIndex: number, id: number, t: number, now: number): void {
    const state = layers[layerIndex];
    if (!state || !reserved || keyframeBusy || now - state.lastKeyframeAt < KEYFRAME_INTERVAL_MS) {
      return;
    }
    keyframeBusy = true;
    state.lastKeyframeAt = now;
    const slot = reserved;
    const run = quickRun(runOf(id));
    void (async () => {
      try {
        if (slot.source !== run.source && !(await openOn(slot, run.source)).ok) return;
        const decoded = await seekRun(slot.client, run, sourceTime(run, t), "keyframe");
        if (!decoded) return;
        if (!playing || state.currentRun !== id) {
          decoded.release();
          return;
        }
        if (
          show(
            layerIndex,
            decoded,
            id,
            timelineTime(run, decoded.time),
            timelineDuration(run, decoded.time, decoded.duration),
          )
        ) {
          state.keyframes++;
          if (!inRange && !leaving) composite();
        }
      } finally {
        keyframeBusy = false;
      }
    })();
  }

  // --- scrubbing ---

  /** Composite-cache key: the 60 fps frame at `t`. */
  const frameKey = (t: number) => Math.floor((t * 60) / FLICKS_PER_SECOND);

  /** Each layer scrubs on its own decoder; layers past the pool size share. */
  function scrubSlot(layerIndex: number): Slot | null {
    const pool = [...slots, ...(reserved ? [reserved] : [])];
    return pool[layerIndex % pool.length] ?? null;
  }

  function scrubJob(layerIndex: number) {
    return async ({ t: requested, exact }: { t: number; exact: boolean }) => {
      let t = requested;
      // An all-intra source (a proxy, decision 0048) is not spaced: its keyframe at the playhead
      // is the exact frame and decodes cheaply, so a drag gets one per display frame.
      const intraId = runIdAt(timeline, layerIndex, t);
      const intra = intraId >= 0 && sources[quickRun(runOf(intraId)).source]?.info?.intra === true;
      if (!exact && !intra) {
        // Space keyframe seeks: a 4K keyframe decode on every display frame keeps the GPU busy
        // enough to delay the page's own frames. Then take the newest target.
        const wait =
          (lastKeyframeSeek[layerIndex] ?? -Infinity) +
          MIN_KEYFRAME_SEEK_GAP_MS -
          performance.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        lastKeyframeSeek[layerIndex] = performance.now();
        if (settled) return; // an exact request is on its way
        t = scrubTarget;
      }
      const state = layers[layerIndex];
      const slot = scrubSlot(layerIndex);
      if (!state || !slot) return;
      const id = runIdAt(timeline, layerIndex, t);
      state.currentRun = id;
      if (id < 0) {
        if (exact) await imagesReady(t);
        if (playing) return;
        composite();
        if (exact) markExact(layerIndex, t);
        return;
      }
      const run = exact ? runOf(id) : quickRun(runOf(id));
      if (slot.source !== run.source && !(await openOn(slot, run.source)).ok) return;
      const asked = sourceTime(run, t);
      if (exact && run.retime) {
        if (await showPairAt(slot.client, layerIndex, id, t, () => scrubbing)) {
          await imagesReady(t);
          if (playing) return;
          composite();
          scrubStats.updates++;
          scrubStats.exact++;
        }
        if (scrubbing) markExact(layerIndex, t);
        return;
      }
      const decoded = await seekRun(slot.client, run, asked, exact ? "exact" : "keyframe");
      if (!decoded) return;
      if (!scrubbing) {
        decoded.release();
        return;
      }
      if (!exact) {
        const onFrame = decoded.time <= asked && asked < decoded.time + decoded.duration;
        if (showFast(layerIndex, decoded, id)) {
          scrubStats.updates++;
          scrubStats.keyframes++;
          if (onFrame) scrubStats.keyframesOnFrame++;
        }
        return;
      }
      if (
        show(
          layerIndex,
          decoded,
          id,
          timelineTime(run, decoded.time),
          timelineDuration(run, decoded.time, decoded.duration),
        )
      ) {
        await imagesReady(t);
        if (playing) return;
        composite();
        scrubStats.updates++;
        scrubStats.exact++;
      }
      markExact(layerIndex, t);
    };
  }

  /** Uploads a keyframe into the reduced-size scrub compositor and shows its composite. */
  function showFast(layerIndex: number, decoded: DecodedFrame, id: number): boolean {
    try {
      const run = runOf(id);
      const info = sources[run.source]?.info;
      const layer = timeline.layers[layerIndex]?.layer ?? 0;
      const target = gpu?.scrubCompositor.layerTarget(layer);
      if (!gpu || !info || !target || contextLost) return false;
      gpu.scrubCompositor.setPictureBox(
        layer,
        gpu.fastUploader.upload(decoded.frame, info.rotation, target, run.transform.fit),
      );
      const picture = pictured(run, decoded, info, target);
      if (picture) scrubPictures.set(layer, picture);
      else scrubPictures.delete(layer);
      const draws = timeline.layers.flatMap(({ layer: l }, i) => {
        const current = runIdAt(timeline, i, scrubTarget);
        return current < 0 ? [] : [runDraw(l, runOf(current), scrubTarget, scale)];
      });
      // One place builds a frame (adjustment layers, transitions); a hovered item from the
      // library rides on it (S3.4), never reaching export or the project.
      const frame = withOverride(
        frameDraws(timeline, draws, scrubTarget, scale),
        override,
        scrubTarget,
      );
      // Masks that are here already; the resting frame asks for its own.
      const needs = personNeeds(gpu.scrubCompositor, frame, scrubPictures);
      givePersons(gpu.scrubCompositor, inputs, needs, scrubPictures);
      gpu.scrubCompositor.composite(frame);
      display = gpu.scrubCompositor.texture;
      dirty = scopesDue = true;
      return true;
    } finally {
      decoded.release();
    }
  }

  function scrubTo(t: number): void {
    if (playing) stopPlayback();
    if (!scrubbing) {
      scrubbing = true;
      scrubStats = newScrubStats();
      scrubJobs = timeline.layers.map((_, i) => new LatestWins(scrubJob(i)));
      lastKeyframeSeek = timeline.layers.map(() => -Infinity);
    }
    scrubTarget = t;
    lastMoveAt = performance.now();
    settled = false;
    scrubStats.requests++;
    playhead = t;
    // An exact frame already composited for this time goes straight on screen.
    const cached = gpu?.cache.get(frameKey(t));
    if (cached) {
      display = cached;
      dirty = scopesDue = true;
      scrubStats.updates++;
      scrubStats.cacheHits++;
      for (const job of scrubJobs) job.cancel();
      return;
    }
    for (const job of scrubJobs) job.request({ t, exact: false });
    // Nothing to decode (texts, stickers, images alone): the next refresh draws it.
    if (scrubJobs.length === 0) compositeDue = true;
  }

  /** The playhead rested: replace keyframe pictures with exact frames for the target. */
  function settle(): void {
    settled = true;
    layerExactAt = timeline.layers.map(() => null);
    const cached = gpu?.cache.get(frameKey(scrubTarget));
    if (cached) {
      display = cached;
      dirty = scopesDue = true;
      // The cache is half size: still render the full exact frame for the resting picture.
    }
    for (const job of scrubJobs) job.request({ t: scrubTarget, exact: true });
    if (scrubJobs.length === 0)
      void showExact(scrubTarget).finally(() => {
        if (settled) for (const resolve of settleWaiters.splice(0)) resolve();
      });
  }

  function markExact(layerIndex: number, t: number): void {
    if (t !== scrubTarget || !settled) return;
    layerExactAt[layerIndex] = t;
    if (layerExactAt.every((at) => at === scrubTarget)) {
      const texture = gpu?.compositor.texture;
      if (texture && persons.waiting === 0) gpu?.cache.store(frameKey(scrubTarget), texture);
      for (const resolve of settleWaiters.splice(0)) resolve();
    }
  }

  /**
   * Starts each layer's scrub decoder and pushes one of its frames through the GPU import, off
   * screen, so the first drag after loading does not pay for it (it delayed the page's frames by
   * up to 50 ms in S0.7 measurements).
   */
  async function warmScrubDecoders(t: number): Promise<void> {
    if (!gpu) return;
    const scratch = makeTarget(2, 2);
    try {
      for (const [i] of timeline.layers.entries()) {
        const id = runIdAt(timeline, i, t);
        const slot = scrubSlot(i);
        if (id < 0 || !slot) continue;
        const run = runOf(id);
        if (slot.source !== run.source && !(await openOn(slot, run.source)).ok) continue;
        const decoded = await seekRun(slot.client, run, sourceTime(run, t), "keyframe");
        if (!decoded) continue;
        const info = sources[run.source]?.info;
        if (info && !contextLost) gpu.uploader.upload(decoded.frame, info.rotation, scratch);
        decoded.release();
      }
    } finally {
      scratch.dispose();
    }
  }

  /** Settles now and resolves once every layer shows its exact frame. */
  async function finishScrub(): Promise<number> {
    if (!scrubbing) return playhead;
    const done = new Promise<void>((resolve) => settleWaiters.push(resolve));
    settle();
    await done;
    scrubbing = false;
    const shown = layers[0]?.shown;
    const time = shown && layers[0]?.currentRun === shown.run ? shown.time : scrubTarget;
    playhead = time;
    return time;
  }

  function endScrub(): void {
    scrubbing = false;
    for (const job of scrubJobs) job.cancel();
    for (const resolve of settleWaiters.splice(0)) resolve();
  }

  // --- playback ---

  function stopPlayback(): void {
    playing = false;
    inRange = null;
    leaving = false;
    retireAll();
  }

  // --- prerendered ranges (S9.3) ---

  /**
   * Ranges stand in for the whole picture while it plays, so they are left alone whenever the
   * picture is not simply the project's: a matte view, an item being tried, scopes (they measure
   * the frame itself) and the magnifier.
   */
  const rangesOn = () =>
    matte === null && override === null && scopeSettings === null && magnifier === null;

  function setRanges(offered: CachedRange[], frame: number, length: number): void {
    if (grid.frame !== frame || grid.length !== length) livePlays.clear();
    grid = { frame, length };
    const old = new Map(ranges.map((entry) => [`${entry.range.key}@${entry.range.start}`, entry]));
    ranges = offered.map((range) => {
      const name = `${range.key}@${range.start}`;
      const kept = old.get(name);
      old.delete(name);
      if (kept && kept.range.end === range.end) return kept;
      const id = nextRangeId++;
      rangeFiles.set(id, { input: range.file, info: null });
      return {
        id,
        range,
        run: {
          source: id,
          in: 0,
          // Past the last frame's start however its time was rounded.
          out: range.end - range.start,
          start: range.start,
          end: range.end,
          layer: -1,
          transform: IDENTITY,
        },
      };
    });
    ranges.sort((a, b) => a.range.start - b.range.start);
    const ids = new Set(ranges.map(({ id }) => id));
    for (const id of [...rangeFiles.keys()]) if (!ids.has(id)) rangeFiles.delete(id);
    for (const stream of [...streams.values()])
      if (stream.run >= RANGE_IDS && !ids.has(stream.run)) retire(stream);
    if (inRange && !ids.has(inRange.id)) leaveRange();
  }

  const rangeAtTime = (t: number) =>
    ranges.find(({ range }) => range.start <= t && t < range.end) ?? null;

  /** Where the ranges that follow one another from `entry` end. */
  function stretchEnd(entry: RangeRun): number {
    let { end } = entry.range;
    for (const { range } of ranges) if (range.start === end) ({ end } = range);
    return end;
  }

  /** Live drawing takes over: the range's last picture holds until every layer has one. */
  function leaveRange(): void {
    if (!inRange) return;
    inRange = null;
    leaving = true;
  }

  /**
   * The range to show at `t`, or null to draw live. One is entered at the play's start or where it
   * begins, with its first frame decoded, and kept to its end: never taken up half way.
   */
  function rangeFor(t: number): RangeRun | null {
    const here = rangesOn() ? rangeAtTime(t) : null;
    if (here === inRange) return here;
    const entering =
      here !== null &&
      (clockStart === null
        ? t === playFrom
        : (composedAt < here.range.start || inRange !== null || playFrom === t) &&
          (streams.get(here.id)?.queue.length ?? 0) > 0);
    if (!entering) {
      leaveRange();
      return null;
    }
    inRange = here;
    leaving = false;
    rangeStats.entered++;
    // What the layers hold is of before the range.
    for (const state of layers) {
      dropPair(state);
      state.shown = null;
      state.cutAt = null;
      state.heldFor = null;
    }
    return here;
  }

  function dropRangeTarget(): void {
    if (!rangeTarget) return;
    if (display === rangeTarget.texture) display = null;
    rangeTarget.dispose();
    rangeTarget = null;
    budget.release("range");
  }

  /** Puts a range's frame on screen in place of the composite. */
  function showRangeFrame({ decoded, time, duration }: TimelineFrame): boolean {
    try {
      if (!gpu || contextLost) return false;
      if (!rangeTarget) {
        const { width, height } = workingSize(sequence, scale);
        if (!budget.reserve("range", halfFloatTargetBytes(width, height))) return false;
        rangeTarget = makeTarget(width, height);
      }
      gpu.uploader.upload(decoded.frame, 0, rangeTarget, "stretch");
      budget.set(
        "upload",
        mipmappedTextureBytes(decoded.frame.codedWidth, decoded.frame.codedHeight),
      );
      rangeShown = { time, duration };
      display = rangeTarget.texture;
      dirty = true;
      return true;
    } finally {
      decoded.release();
    }
  }

  /** `advance` through a range: its frame for the playhead, if a new one is due. */
  function advanceRange(entry: RangeRun): void {
    for (const [i, state] of layers.entries()) state.currentRun = runIdAt(timeline, i, playhead);
    const stream = streams.get(entry.id);
    stream?.unpace();
    const pick = stream?.queue.take(playhead) ?? { frame: null, dropped: [] };
    for (const frame of pick.dropped) frame.decoded.release();
    rangeStats.dropped += pick.dropped.length;
    if (pick.frame) {
      firstShown ??= pick.frame.time;
      if (showRangeFrame(pick.frame)) {
        rangeStats.presented++;
        for (const state of layers) if (state.currentRun >= 0) state.presentedSinceReport++;
      } else rangeStats.dropped++;
    } else if (!rangeShown || playhead >= rangeShown.time + rangeShown.duration) rangeStats.late++;
    if (audioSession) checkSync();
  }

  /**
   * Counts the sequence's frames that fell due while drawing live and the ones not seen on time:
   * passed between two refreshes, or due with a layer's frame still missing. It decides which
   * ranges are over budget on this device (prerender.ts `rangeNeed`).
   */
  function measureLive(now: number, late: boolean): void {
    if (grid.frame <= 0) return;
    const index = Math.floor(playhead / grid.frame);
    const since = index - liveFrame;
    const settling = clockStart === null || now - clockStart < START_GRACE_MS;
    // The first refresh, the start, and a jump of over a second (a tab in the background).
    const counted =
      liveFrame >= 0 && !settling && since > 0 && since * grid.frame < FLICKS_PER_SECOND;
    const start = Math.floor(playhead / grid.length) * grid.length;
    const play = livePlays.get(start) ?? { start, due: 0, missed: 0 };
    if (counted) {
      play.due += since;
      play.missed += since - 1;
    }
    if (late && !settling && liveLate !== index && play.missed < play.due) {
      play.missed++;
      liveLate = index;
    }
    if (since !== 0) liveFrame = index;
    if (counted || late) {
      livePlays.set(start, play);
      livePlaysChanged.add(start);
    }
  }

  function play(from: number, session: number): void {
    // Nothing to play: no pictures, and no sound past `from` (a timeline of sound alone plays on
    // the audio clock with an empty picture). Texts, shapes, stickers and adjustment layers are pictures
    // with nothing to decode: they play on the display clock like a gap does.
    const pictures =
      timeline.runs.length > 0 ||
      timeline.texts.length > 0 ||
      timeline.shapes.length > 0 ||
      timeline.stickers.length > 0 ||
      timeline.adjustments.length > 0;
    if (!pictures && !(session > 0 && soundEnd > from)) return;
    endScrub();
    stopPlayback();
    playing = true;
    audioSession = session;
    goSent = false;
    firstShown = null;
    rangeShown = null;
    rangeStats = newRangeStats();
    livePlays.clear();
    livePlaysChanged.clear();
    liveFrame = -1;
    playFrom = from;
    playhead = from;
    clockStart = null;
    layers = timeline.layers.map((_, i) => {
      const state = newLayerState();
      state.currentRun = runIdAt(timeline, i, from);
      state.shown = layers[i]?.shown ?? null;
      state.picture = layers[i]?.picture ?? null;
      return state;
    });
    syncChecks = outOfSync = 0;
    syncMinMs = Infinity;
    syncMaxMs = -Infinity;
    cutsPassed = cutsHeld = cutsInexact = droppedAtCuts = opens = 0;
    maxHoldMs = 0;
    budget.resetPeak();
    if (gpu) gpu.compositor.refused = 0;
    playRequestedAt = performance.now();
    startLatency = 0;
    schedule(from);
  }

  /**
   * Keeps decoder streams on the runs `wantedRuns` asks for, current runs first, and retires the
   * rest. Decoders are limited; runs left without one fall back to keyframe updates.
   */
  function schedule(t: number): void {
    const entry = rangeFor(t);
    const next = rangesOn()
      ? ranges.find(({ range }) => range.start > t && range.start <= t + LOOKAHEAD)
      : undefined;
    const cached = [entry, next].filter((r) => r !== null && r !== undefined);
    // Within a range nothing is decoded live until it is about to be needed, where the ranges end.
    const live = entry ? stretchEnd(entry) : t;
    const needed = !entry || (live - t <= LOOKAHEAD && live < timeline.duration);
    const { current, ahead } = needed
      ? wantedRuns(timeline, live, {
          minAhead: entry ? 0 : MIN_RUNS_AHEAD,
          lookahead: entry ? 0 : LOOKAHEAD,
          maxStreams: MAX_PREPARED_RUNS,
        })
      : { current: [], ahead: [] };
    // Runs that begin under the range coming up are not needed before it ends.
    const soon = entry || !next ? ahead : ahead.filter((id) => runOf(id).start < next.range.start);
    const wanted = new Set([...current, ...soon, ...cached.map(({ id }) => id)]);
    for (const stream of [...streams.values()]) {
      if (!wanted.has(stream.run)) {
        const left = retire(stream);
        if (stream.run < RANGE_IDS && runOf(stream.run).end <= t) droppedAtCuts += left;
      } else if (
        entry &&
        stream.run < RANGE_IDS &&
        stream.from !== Math.max(runOf(stream.run).start, live)
      )
        // Started before the range, or for where another list of ranges ended.
        retire(stream);
    }
    // The range about to begin takes a decoder from the lowest layer when every one is busy: a
    // timeline with more layers than decoders is what ranges are for.
    const due = !entry && next && next.range.start - t <= RANGE_TAKES_DECODER ? next : null;
    if (due && !streams.has(due.id) && !idleSlot(due.id)) {
      const last = streams.get([...soon, ...current].findLast((id) => streams.has(id)) ?? -1);
      if (last) retire(last);
    }
    if (entry || due) for (const range of cached) ensureRangeStream(range, t);
    for (const id of current) ensureStream(id, live);
    for (const range of cached) ensureRangeStream(range, t);
    for (const id of soon) ensureStream(id, live);
    if (mediaImages.size > 0 && gpu) {
      const images = imageUses(timeline, t, IMAGE_LOOKAHEAD);
      gpu.images.plan(images.now, images.ahead);
    }
  }

  /**
   * True when every current run that has a stream is primed, or when nothing is to be shown at
   * the playhead (a gap, or a timeline of sound alone), so the clock can start.
   */
  function primed(): boolean {
    if (inRange) {
      const stream = streams.get(inRange.id);
      if (!stream) return false;
      return stream.queue.length >= prerollFrames || (stream.ended && stream.queue.length > 0);
    }
    // An image file on screen at the start is worth a short wait, like a decoder's first frames.
    if (
      mediaImages.size > 0 &&
      performance.now() - playRequestedAt < MAX_START_WAIT_MS &&
      imageUses(timeline, playhead, 0).now.some(({ key }) => gpu?.images.pending(key))
    )
      return false;
    let any = false;
    for (const state of layers) {
      const stream = streams.get(state.currentRun);
      if (!stream) continue;
      any = true;
      const ready =
        stream.queue.length >= prerollFrames || (stream.ended && stream.queue.length > 0);
      if (!ready) return false;
    }
    return any || layers.every((state) => state.currentRun < 0);
  }

  function pollScopes(): void {
    if (scopes && !contextLost) {
      const frame = scopes.poll();
      if (frame) {
        const transfer: Transferable[] = [];
        if (frame.histogram) transfer.push(frame.histogram.buffer);
        for (const image of [frame.waveform, frame.parade, frame.vectorscope])
          if (image) transfer.push(image.strength.buffer);
        scope.postMessage({ type: "scopes", frame } satisfies FromRenderer, transfer);
      }
    }
    if (loupe && !contextLost) {
      const value = loupe.poll();
      if (value && magnifier) post({ type: "magnifier-value", ...value });
    }
  }

  function tick(now: number): void {
    // The next refresh is asked for first: an error in this one must not stop the picture.
    scope.requestAnimationFrame(tick);
    try {
      refresh(now);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (!tickErrors.has(text)) {
        tickErrors.add(text);
        post({ type: "error", message: `Preview: ${text}` });
      }
    }
  }

  function refresh(now: number): void {
    const start = performance.now();
    // Finished scope and magnifier reads first: fetching one waits for the GPU process to reach
    // it, which is quickest before this refresh queues its own work.
    pollScopes();
    // Previews or items changed while paused: one composite for the newest (see "preview-effect").
    if (compositeDue) {
      compositeDue = false;
      if (!playing) composite();
    }
    const refresh = lastTick === null ? 0 : now - lastTick;
    lastTick = now;
    refreshMax = Math.max(refreshMax, refresh);
    refreshes.add(refresh);
    const lateRefresh = refreshes.isLate(refresh);
    steadyRefreshes = refreshes.period !== null && !lateRefresh ? steadyRefreshes + 1 : 0;

    if (scrubbing && !settled && now - lastMoveAt >= SETTLE_MS) settle();
    if (playing) {
      const isPrimed = clockStart === null && primed();
      const ready =
        isPrimed &&
        (steadyRefreshes >= STEADY_REFRESHES || now - playRequestedAt > MAX_START_WAIT_MS);
      const time = audioSession
        ? audioTime(now, ready)
        : refreshTime(now, ready, refresh, lateRefresh);
      if (time !== null) advance(time, now);
    }

    if (dirty && gpu && !contextLost) {
      const texture = display ?? gpu.compositor.texture;
      if (texture) {
        const rect = viewRect(sequence, canvasSize, view);
        gpu.presenter.present(texture, rect, background);
        if (magnifier && display !== rangeTarget?.texture) {
          loupe ??= new Loupe(gpu.renderer);
          loupe.draw(texture, rect, magnifier.x, magnifier.y, magnifier.colours, sequence);
        }
      }
      dirty = false;
    }
    // Scopes of the frame as shown (S6.4): only when it changed, and only those on screen. A frame
    // skipped while earlier ones are still read back is done on a later refresh.
    // Never of a prerendered range: turned on during one, they wait for live drawing.
    if (
      scopeSettings &&
      scopesDue &&
      gpu &&
      !contextLost &&
      (display === null || display !== rangeTarget?.texture)
    ) {
      const texture = display ?? gpu.compositor.texture;
      scopes ??= new ScopeRenderer(gpu.renderer);
      scopes.set(scopeSettings.kinds);
      if (!texture || scopes.run(texture)) scopesDue = false;
      budget.set("scopes", scopes.bytes);
    }
    refreshCount++;
    if (playheadOut) {
      playheadOut[0] = playhead;
      playheadOut[1] = playing ? 1 : 0;
      playheadOut[2] = refreshCount;
    }

    measureMemory();
    const elapsed = performance.now() - start;
    tickTotal += elapsed;
    tickMax = Math.max(tickMax, elapsed);
    ticks++;
    if (now - lastReport >= STATS_INTERVAL_MS) {
      checkOutOfMemory();
      report(now - lastReport);
      lastReport = now;
    }
  }

  /** Moves playback to timeline time `time`: schedules decoders and shows each layer's frame. */
  function advance(time: number, now: number): void {
    playhead = time;
    if (playhead >= Math.max(timeline.duration, soundEnd)) {
      // The frame that stays after the end is drawn live, never a range's.
      const fromRange = inRange !== null || leaving;
      stopPlayback();
      if (fromRange) void showExact(Math.max(0, timeline.duration - Math.max(1, grid.frame)));
      return;
    }
    schedule(playhead);
    if (inRange) {
      liveFrame = -1;
      advanceRange(inRange);
      return;
    }
    const lateBefore = lateFrames();
    let starved = false;
    let changed = false;
    for (const [i] of timeline.layers.entries()) {
      const state = layers[i] as LayerState;
      const id = runIdAt(timeline, i, playhead);
      if (id !== state.currentRun) {
        if (id >= 0) {
          cutsPassed++;
          state.cutAt = now;
        }
        state.currentRun = id;
        changed = true; // a layer starts, ends or changes transform
      }
      if (state.pair && state.pair.run !== id) dropPair(state);
      if (id < 0) continue;
      const stream = streams.get(id);
      if (!stream) {
        starved = true;
        keyframeUpdate(i, id, playhead, now);
        continue;
      }
      stream.unpace();
      if (runOf(id).retime) {
        if (advanceRetimed(i, stream, now)) changed = true;
        continue;
      }
      const pick = stream.queue.take(playhead);
      for (const frame of pick.dropped) frame.decoded.release();
      state.dropped += pick.dropped.length;
      if (state.cutAt !== null) droppedAtCuts += pick.dropped.length;
      const frame = pick.frame;
      // FPS lag: the picture of a hold stays until the next hold starts.
      const run = runOf(id);
      const held = run.hold ? `${id}:${shownTime(run, playhead)}` : null;
      if (frame && held !== null && held === state.heldFor && state.shown?.run === id) {
        frame.decoded.release();
      } else if (frame) {
        if (state.cutAt !== null) firstFrameOfCut(state, frame, now);
        state.heldFor = held;
        if (show(i, frame.decoded, frame.run, frame.time, frame.duration)) {
          if (i === 0) firstShown ??= frame.time;
          state.presented++;
          state.presentedSinceReport++;
          changed = true;
        } else {
          state.dropped++;
        }
      } else if (
        (held === null || held !== state.heldFor) &&
        (!state.shown ||
          state.shown.run !== id ||
          playhead >= state.shown.time + state.shown.duration)
      ) {
        if (!stream.ended || stream.queue.length > 0) state.late++;
      }
    }
    if (leaving) liveFrame = -1;
    else measureLive(now, starved || lateFrames() > lateBefore);
    if (leaving) {
      if (layers.some((s) => s.currentRun >= 0 && !s.shown && streams.has(s.currentRun))) {
        // The range's picture holds; `composedAt` follows so a range ahead counts as ahead.
        composedAt = playhead;
        return;
      }
      leaving = false;
      changed = true;
    }
    // An animated layer changes every refresh, even on the same frame, and so does grain.
    const animated =
      (override !== null && playhead >= override.start && playhead < override.end) ||
      layers.some((state) => {
        const run = runOf(state.currentRun);
        return run !== undefined && runAnimates(run);
      });
    if (
      changed ||
      animated ||
      adjustmentsChange(timeline, composedAt, playhead) ||
      stickersAt(timeline, composedAt, playhead) ||
      textsChange(timeline, composedAt, playhead)
    )
      composite();
    if (audioSession) checkSync();
  }

  const lateFrames = () => layers.reduce((n, state) => n + state.late, 0);

  /**
   * A retimed layer's share of `advance`: its picture is made for each frame of the sequence, as
   * export makes it, not for each display refresh. True when it drew one.
   */
  function advanceRetimed(layerIndex: number, stream: Stream, now: number): boolean {
    const state = layers[layerIndex] as LayerState;
    const run = runOf(stream.run);
    const length = run.retime?.frame ?? 1;
    const at = Math.max(run.start, Math.floor(playhead / length) * length);
    const pick = stream.queue.take(shownTime(run, at));
    for (const frame of pick.dropped) frame.decoded.release();
    state.dropped += pick.dropped.length;
    if (pick.frame) {
      if (state.cutAt !== null) firstFrameOfCut(state, pick.frame, now);
      dropPair(state);
      state.pair = { run: stream.run, a: pick.frame, drawn: "" };
    }
    const pair = state.pair;
    const next = stream.queue.peek();
    // Waiting for a frame that should be here: the picture stands still meanwhile.
    if (!stream.ended && !next && (!pair || playhead >= pair.a.time + pair.a.duration))
      state.late++;
    if (!pair) return false;
    const drawn = `${at}|${next?.time ?? ""}`;
    if (pair.drawn === drawn) return false;
    pair.drawn = drawn;
    if (!showRetimed(layerIndex, stream.run, at, pair.a.decoded, next?.decoded ?? null)) {
      state.dropped++;
      return false;
    }
    if (layerIndex === 0) firstShown ??= at;
    state.presented++;
    state.presentedSinceReport++;
    return true;
  }

  /** Records hold time and exactness for the first frame shown after a cut. */
  function firstFrameOfCut(state: LayerState, frame: TimelineFrame, now: number): void {
    const holdMs = now - (state.cutAt ?? now);
    if (holdMs > 0) {
      cutsHeld++;
      maxHoldMs = Math.max(maxHoldMs, holdMs);
    }
    // The first frame after a cut must be the one covering the playhead.
    if (!(frame.time <= playhead && playhead < frame.time + frame.duration)) cutsInexact++;
    state.cutAt = null;
  }

  /** Display-refresh clock, for clips without sound. */
  function refreshTime(now: number, ready: boolean, refresh: number, lateRefresh: boolean) {
    if (clockStart === null && ready) {
      clockStart = now;
      startLatency = now - playRequestedAt;
    }
    if (clockStart === null) return null;
    if (now - clockStart < START_GRACE_MS && lateRefresh) {
      clockStart += refresh - (refreshes.period ?? refresh);
    }
    return playFrom + Math.round(((now - clockStart) * FLICKS_PER_SECOND) / 1000);
  }

  /**
   * Audio clock: the session time heard when this refresh reaches the screen (assumed to be one
   * refresh period from now). Before the picture is ready the audio is held with the go flag.
   */
  function audioTime(now: number, ready: boolean) {
    if (!clock) return null;
    if (!goSent && ready) {
      clock.setGo(audioSession);
      goSent = true;
    }
    const reading = clock.read();
    const mapping = clock.readMapping();
    if (
      !reading ||
      !mapping ||
      reading.session !== audioSession ||
      (reading.state !== PlaybackState.Playing && reading.state !== PlaybackState.Stopping)
    ) {
      return null;
    }
    const displayAt = performance.timeOrigin + now + (refreshes.period ?? 0);
    const heard = heardSessionTime(reading, mapping, displayAt);
    if (heard === null) return null;
    if (clockStart === null) {
      clockStart = now;
      startLatency = now - playRequestedAt;
    }
    return playFrom + heard;
  }

  /**
   * Records how far the heard time is into the bottom layer's frame (the layer the sound comes
   * from). In sync: 0 <= offset < duration.
   */
  function checkSync(): void {
    const bottom = layers[0]?.shown;
    const shown = inRange ? rangeShown : bottom;
    if (!shown) return;
    // A layer on keyframe-only updates lags by design; sync is measured on decoded playback.
    if (!inRange && (layers[0]?.currentRun !== bottom?.run || !streams.has(bottom?.run ?? -1)))
      return;
    const offset = playhead - shown.time;
    const ms = (offset * 1000) / FLICKS_PER_SECOND;
    syncChecks++;
    if (offset < 0 || offset >= shown.duration) outOfSync++;
    syncMinMs = Math.min(syncMinMs, ms);
    syncMaxMs = Math.max(syncMaxMs, ms);
  }

  /** Accounts for decoded frames on loan; render targets account for themselves. */
  function measureMemory(): void {
    let frames = 0;
    for (const slot of [...slots, ...(reserved ? [reserved] : [])]) {
      const info = sourceOf(slot.source)?.info;
      if (info) frames += slot.client.outstanding * decodedFrameBytes(info.width, info.height);
    }
    budget.set("frames", frames);
  }

  function report(intervalMs: number): void {
    const perLayer: LayerStats[] = timeline.layers.map(({ layer }, i) => {
      const state = layers[i] ?? newLayerState();
      return {
        layer,
        fps: Math.round((state.presentedSinceReport * 10000) / intervalMs) / 10,
        presented: state.presented,
        dropped: state.dropped,
        late: state.late,
        keyframes: state.keyframes,
        decoding: streams.has(state.currentRun),
      };
    });
    const active = perLayer.filter((_, i) => (layers[i]?.currentRun ?? -1) >= 0);
    const sum = (key: "presented" | "dropped" | "late") =>
      perLayer.reduce((n, layer) => n + layer[key], 0);
    const mb = (bytes: number) => Math.round(bytes / 1048576);
    const stats: RenderStats = {
      fps: active.length ? Math.min(...active.map((layer) => layer.fps)) : 0,
      presented: sum("presented") + rangeStats.presented,
      dropped: sum("dropped") + rangeStats.dropped,
      late: sum("late") + rangeStats.late,
      tickMeanMs: ticks ? Math.round((tickTotal / ticks) * 100) / 100 : 0,
      tickMaxMs: Math.round(tickMax * 100) / 100,
      decodeMeanMs: decodes ? Math.round((decodeTotal / decodes) * 10) / 10 : 0,
      decodedPerSecond: Math.round((decodes * 10000) / intervalMs) / 10,
      refreshMaxMs: Math.round(refreshMax * 10) / 10,
      playhead,
      startLatencyMs: Math.round(startLatency),
      playing,
      contextLost,
      contextRestores,
      working: workingSize(sequence, scale),
      framesOutstanding: [...slots, ...(reserved ? [reserved] : [])].reduce(
        (n, slot) => n + slot.client.outstanding,
        0,
      ),
      queued: [...streams.values()].reduce((n, stream) => n + stream.queue.length, 0),
      audioClock: audioSession !== 0,
      firstShown,
      sync: {
        checks: syncChecks,
        outOfSync,
        minMs: syncChecks ? Math.round(syncMinMs * 10) / 10 : 0,
        maxMs: syncChecks ? Math.round(syncMaxMs * 10) / 10 : 0,
      },
      cuts: {
        passed: cutsPassed,
        held: cutsHeld,
        maxHoldMs: Math.round(maxHoldMs * 10) / 10,
        inexact: cutsInexact,
        droppedAtCuts,
      },
      decoders: {
        pool: slots.length + (reserved ? 1 : 0),
        busy: slots.filter((slot) => slot.stream).length,
        opens,
      },
      layers: perLayer,
      scrub: { ...scrubStats, skipped: scrubJobs.reduce((n, job) => n + job.skipped, 0) },
      memory: {
        usedMB: mb(budget.used),
        peakMB: mb(budget.peak),
        ceilingMB: mb(budget.ceiling),
        refused: gpu?.compositor.refused ?? 0,
        outOfMemory,
      },
      tier: budgets.tier,
      ranges: {
        offered: ranges.length,
        showing: inRange !== null,
        ...rangeStats,
        live: [...livePlaysChanged].flatMap((start) => {
          const play = livePlays.get(start);
          return play ? [{ ...play }] : [];
        }),
      },
      persons: {
        exact: personsExact,
        waiting: personsWaiting,
        now: persons.waiting,
        unavailable: persons.unavailable,
      },
      effects: gpu?.compositor.effectStatus() ?? [],
      text: textStats(gpu?.compositor.textStats() ?? { times: [], glyphs: 0, frames: 0 }),
      scopes: {
        ...(scopes?.timing() ?? {
          frames: 0,
          gpuMeanMs: null,
          gpuMaxMs: null,
          cpuMeanMs: 0,
          cpuMaxMs: 0,
          skipped: 0,
        }),
        exact: scopes?.exact ?? true,
      },
    };
    post({ type: "stats", stats });
    livePlaysChanged.clear();
    for (const state of layers) state.presentedSinceReport = 0;
    tickTotal = tickMax = ticks = refreshMax = 0;
    decodeTotal = decodes = 0;
    personsExact = personsWaiting = 0;
  }

  // --- loading ---

  /** What fills the frame behind the clips, in the preview and the scrub pictures alike. */
  function setCanvasBackground(next: BackgroundSettings): void {
    canvasBackground = next;
    gpu?.compositor.setBackground(next);
    gpu?.scrubCompositor.setBackground(next);
  }

  async function load(
    inputs: MediaInput[],
    cuts: Cut[] | null,
    size?: Size,
    background?: BackgroundSettings,
  ): Promise<LoadResult> {
    setCanvasBackground(background ?? BLACK_BACKGROUND);
    if (!reserved) throw new Error("Renderer is not initialised");
    stopPlayback();
    endScrub();
    timeline = {
      runs: [],
      layers: [],
      adjustments: [],
      stickers: [],
      texts: [],
      shapes: [],
      transitions: [],
      duration: 0,
    };
    layers = [];
    sources = inputs.map((input) => ({ input, info: null }));
    // Open each source once to learn its size and duration, spreading them over the decoders.
    const pool = [...slots, reserved];
    const results: OpenResult[] = [];
    for (const [i, entry] of sources.entries()) {
      const result = await openOn(pool[i % pool.length] as Slot, i);
      results.push(result);
      if (result.ok) entry.info = result;
    }
    const first = results[0];
    if (results.some((result) => !result.ok) || (!first?.ok && cuts === null)) {
      return { sources: results, cuts: [], duration: 0 };
    }
    const resolved =
      cuts ?? (first?.ok ? [{ source: 0, in: 0, out: first.duration, start: 0 }] : []);
    timeline = toTimeline(resolved);
    streamBackoff.clear();
    layers = timeline.layers.map(() => newLayerState());
    const bottom = timeline.runs[timeline.layers[0]?.ids[0] ?? 0];
    const opening = sources[bottom?.source ?? 0]?.info ?? (first?.ok ? first : null);
    sequence = size ?? (opening ? { width: opening.width, height: opening.height } : sequence);
    rebuildTargets();
    playhead = size ? 0 : (bottom?.start ?? 0);
    await showExact(playhead);
    await warmScrubDecoders(playhead);
    return { sources: results, cuts: resolved, duration: timeline.duration };
  }

  /**
   * Changes the edit list without starting over: sources are only added (`added` are appended),
   * decoders keep their open files, and streams and queued frames of runs that did not change
   * carry over. Playback keeps going; a layer whose run changed shows its last frame until the
   * new run's first frame is decoded. When paused, the exact frame at the playhead is redrawn.
   */
  async function update(
    added: MediaInput[],
    cuts: Cut[],
    size: Size,
    background?: BackgroundSettings,
  ): Promise<LoadResult> {
    if (!reserved) throw new Error("Renderer is not initialised");
    const results: OpenResult[] = [];
    // New files open on the reserved decoder, which exact seeks also use: take turns with them
    // (an open in the middle of a seek replaces the seek's file: "No file is open").
    const slot = reserved;
    const opening = exactChain.then(async () => {
      for (const input of added) {
        sources.push({ input, info: null });
        const index = sources.length - 1;
        const result = await openOn(slot, index);
        results.push(result);
        const entry = sources[index];
        if (result.ok && entry) entry.info = result;
      }
    });
    exactChain = opening.catch(() => null);
    await opening;
    // Adjustment layers read no source: they always stay.
    const usable = cuts.filter(
      (cut) =>
        cut.adjustment ||
        cut.sticker !== undefined ||
        cut.generator !== undefined ||
        cut.text !== undefined ||
        cut.shape !== undefined ||
        sources[cut.source]?.info,
    );
    // A quick copy that cannot be opened is done without.
    const next = toTimeline(
      usable.map((cut) => {
        if (!cut.quick || sources[cut.quick.source]?.info) return cut;
        const rest = { ...cut };
        delete rest.quick;
        return rest;
      }),
    );
    const key = (run: Run) =>
      [
        run.source,
        run.in,
        run.out,
        run.start,
        run.layer,
        JSON.stringify(run.transform),
        JSON.stringify(run.keys ?? null),
        JSON.stringify(run.parents ?? null),
        JSON.stringify(run.matte ?? null),
        run.matteSource ?? false,
        run.freeze ?? false,
        JSON.stringify(run.timing ?? null),
        JSON.stringify(run.sourceClock ?? null),
        run.reverse ?? "",
        JSON.stringify(run.retime ?? null),
        JSON.stringify(run.quick ?? null),
        run.media ?? "",
      ].join("|");
    const newIds = new Map(next.runs.map((run, id) => [key(run), id]));
    const remap = (id: number) => {
      const run = timeline.runs[id];
      return run ? (newIds.get(key(run)) ?? -1) : -1;
    };

    // Streams of unchanged runs move to their new ids; the rest stop.
    const moved: Stream[] = [];
    for (const stream of [...streams.values()]) {
      // A range's stream is no run's: which ranges still hold was said before this edit.
      if (stream.run >= RANGE_IDS) continue;
      const id = remap(stream.run);
      if (id < 0) {
        retire(stream);
        continue;
      }
      streams.delete(stream.run);
      stream.run = id;
      for (const frame of stream.queue.clear()) stream.queue.push({ ...frame, run: id });
      moved.push(stream);
    }
    for (const stream of moved) streams.set(stream.run, stream);

    // Layer states follow their layer number; what a layer shows keeps showing.
    const oldLayers = new Map(timeline.layers.map(({ layer }, i) => [layer, layers[i]]));
    const nextLayers = next.layers.map(({ layer }, i) => {
      const state = oldLayers.get(layer) ?? newLayerState();
      state.currentRun = runIdAt(next, i, playhead);
      if (state.shown) {
        const id = remap(state.shown.run);
        const run = id >= 0 ? id : state.currentRun;
        state.shown = run >= 0 ? { ...state.shown, run } : null;
      }
      if (state.pair) {
        const id = remap(state.pair.run);
        if (id >= 0) state.pair.run = id;
        else dropPair(state);
      }
      oldLayers.delete(layer);
      return state;
    });
    for (const state of oldLayers.values()) if (state) dropPair(state);
    timeline = next;
    streamBackoff.clear();
    layers = nextLayers;
    const appliedAt = refreshCount;
    if (background) setCanvasBackground(background);
    if (size.width !== sequence.width || size.height !== sequence.height) {
      sequence = size;
      rebuildTargets();
    }
    // Composites cached for scrubbing show the old edit.
    gpu?.cache.clear();
    if (playing) {
      schedule(playhead);
      if (!inRange && !leaving) composite();
    } else if (scrubbing) {
      for (const job of scrubJobs) job.cancel();
      scrubJobs = timeline.layers.map((_, i) => new LatestWins(scrubJob(i)));
      lastKeyframeSeek = timeline.layers.map(() => -Infinity);
      // The layers waiting for an exact frame are the new ones; otherwise a scrub that is
      // settling would wait for layers that no longer exist and never end.
      if (settled) layerExactAt = timeline.layers.map(() => null);
      for (const job of scrubJobs) job.request({ t: scrubTarget, exact: settled });
      if (scrubJobs.length === 0) {
        if (settled) settle();
        else compositeDue = true;
      }
    } else {
      await showExact(playhead);
    }
    return {
      sources: results,
      cuts: usable,
      duration: Math.max(timeline.duration, soundEnd),
      refresh: appliedAt,
    };
  }

  async function handle(message: ToRenderer): Promise<void> {
    switch (message.type) {
      case "init":
        init(
          message.canvas,
          message.decoders,
          message.audioClock,
          message.size,
          message.playhead,
          message.testSeekDelayMs,
          message.device,
        );
        return;
      case "resize":
        resize(message.size);
        return;
      case "inputs":
        inputs = new InputClient(message.port, () => {
          // A picture at rest is drawn again with what came; playback takes it as it goes.
          gpu?.cache.clear();
          if (!playing && (persons.waiting > 0 || persons.unavailable.length > 0))
            compositeDue = true;
        });
        if (!playing) compositeDue = true;
        return;
      case "lut":
        if (message.lut) luts.set(message.id, message.lut);
        else luts.delete(message.id);
        gpu?.compositor.setLut(message.id, message.lut);
        gpu?.scrubCompositor.setLut(message.id, message.lut);
        // A new LUT changes the picture on screen; while playing, the next refresh shows it.
        if (!playing) composite();
        return;
      case "effect-item":
        if (message.item) effectItems.set(message.key, message.item);
        else effectItems.delete(message.key);
        effectErrors.delete(message.key);
        gpu?.compositor.setEffectItem(message.key, message.item);
        gpu?.scrubCompositor.setEffectItem(message.key, message.item);
        gpu?.cache.clear();
        if (!playing) composite();
        return;
      case "text-fonts":
        textFonts = message.fonts;
        gpu?.compositor.setTextFonts(textFonts);
        gpu?.scrubCompositor.setTextFonts(textFonts);
        gpu?.cache.clear();
        if (!playing) composite();
        return;
      case "text-item":
        if (message.item) textItems.set(message.key, message.item);
        else textItems.delete(message.key);
        gpu?.compositor.setTextItem(message.key, message.item);
        gpu?.scrubCompositor.setTextItem(message.key, message.item);
        gpu?.cache.clear();
        // On the next refresh, as for "preview-effect": a pack arriving sends all its items at
        // once (a caption pack, six), and a composite for each held a software GPU ~30 s.
        if (!playing) compositeDue = true;
        return;
      case "sticker-item":
        if (message.item) stickerItems.set(message.key, message.item);
        else stickerItems.delete(message.key);
        gpu?.compositor.setSticker(message.key, message.item);
        gpu?.scrubCompositor.setSticker(message.key, message.item);
        gpu?.cache.clear();
        if (!playing) compositeDue = true;
        return;
      case "media-image":
        if (message.image) mediaImages.set(message.key, message.image);
        else mediaImages.delete(message.key);
        gpu?.images.set(message.key, message.image);
        imageArrived();
        return;
      case "background-image":
        if (message.image) backgroundImages.set(message.file, message.image);
        else backgroundImages.delete(message.file);
        gpu?.compositor.setBackgroundImage(message.file, message.image);
        gpu?.scrubCompositor.setBackgroundImage(message.file, message.image);
        gpu?.cache.clear();
        if (!playing) compositeDue = true;
        return;
      case "preview-effect":
        override = message.override;
        // Composites cached for scrubbing do not have it (or still have it).
        gpu?.cache.clear();
        // Drawn on the next refresh, not now: moving across the library (or Tab through it)
        // sends a burst, and only the newest is worth a frame. Composited at once, each queued a
        // full render on the GPU; on a software GPU the page then waited seconds behind them.
        if (!playing) compositeDue = true;
        return;
      case "matte":
        matte = message.layer;
        gpu?.compositor.setMatte(matte);
        gpu?.scrubCompositor.setMatte(matte);
        // Composites cached for scrubbing show the other view.
        gpu?.cache.clear();
        if (!playing) composite();
        return;
      case "scopes": {
        const on = message.settings !== null && message.settings.kinds.length > 0;
        scopeSettings = on ? message.settings : null;
        // Off costs nothing: the targets and read buffers go too.
        if (!on && scopes) {
          scopes.dispose();
          scopes = null;
          budget.set("scopes", 0);
        }
        dirty = scopesDue = true;
        return;
      }
      case "magnifier":
        magnifier = message.point ? { ...message.point, colours: message.colours } : null;
        if (!magnifier && loupe) {
          loupe.dispose();
          loupe = null;
        }
        dirty = true;
        return;
      case "pick": {
        const index = timeline.layers.findIndex(({ layer }) => layer === message.layer);
        const state = layers[index];
        const color =
          gpu && !contextLost && state && state.currentRun >= 0 && state.shown
            ? gpu.compositor.pickSource(
                message.layer,
                runTransformAt(runOf(state.currentRun), playhead),
                message.x,
                message.y,
              )
            : null;
        post({ type: "picked", id: message.id, color });
        return;
      }
      case "load":
        soundEnd = 0;
        post({
          type: "loaded",
          id: message.id,
          result: await load(message.sources, message.cuts, message.size, message.canvasBackground),
        });
        return;
      case "update":
        soundEnd = message.end ?? 0;
        post({
          type: "loaded",
          id: message.id,
          result: await update(message.added, message.cuts, message.size, message.canvasBackground),
        });
        return;
      case "view":
        view = message.view;
        background = message.background;
        dirty = scopesDue = true;
        return;
      case "play":
        play(message.from, message.session);
        return;
      case "ranges":
        setRanges(message.ranges, message.frame, message.length);
        if (playing) schedule(playhead);
        return;
      case "pause": {
        // A range's picture stands in only while it moves: the frame that stays is drawn live.
        const fromRange = inRange !== null || leaving || display === rangeTarget?.texture;
        const resting = inRange ? rangeShown : null;
        stopPlayback();
        // A resting playhead is frame-exact: the start of the bottom layer's frame on screen.
        // Resuming from there shows that same frame first.
        const shown = layers[0]?.shown;
        if (resting) playhead = resting.time;
        else if (shown && layers[0]?.currentRun === shown.run) playhead = shown.time;
        post({ type: "paused", id: message.id, time: playhead });
        // What played from a quick copy is drawn again from the footage itself.
        if (fromRange || layers.some(({ currentRun }) => timeline.runs[currentRun]?.quick))
          repaint();
        return;
      }
      case "read-frame": {
        stopPlayback();
        playhead = message.time;
        // Scripted items start their sandbox asynchronously: an exact frame waits for them.
        await gpu?.compositor.effectsReady();
        // So does everything else decoded or loaded on its own time, as export waits for it:
        // stickers' pictures, the background picture, and the fonts of texts and text masks
        // (version 18). Otherwise a frame read early lacks them and differs from the export's.
        await gpu?.compositor.stickersReady();
        await gpu?.compositor.backgroundReady();
        await gpu?.compositor.textReady(timelineWords(timeline, sequence));
        await showExact(message.time);
        // And its person masks: drawn again with every layer's own (S11.1).
        if (persons.waiting > 0 && inputs) {
          await inputs.ready(personsNeeded);
          composite(message.time);
        }
        const pixels = gpu?.compositor.readPixels();
        if (!pixels) throw new Error("No composite to read");
        const { width, height } = workingSize(sequence, scale);
        scope.postMessage({ type: "frame-pixels", id: message.id, pixels, width, height }, [
          pixels.buffer,
        ]);
        return;
      }
      case "scrub":
        scrubTo(message.time);
        return;
      case "scrub-end":
        post({ type: "scrubbed", id: message.id, time: await finishScrub() });
        return;
      case "seek":
        stopPlayback();
        playhead = message.time;
        post({ type: "seeked", id: message.id, time: await showExact(message.time) });
        return;
      case "preview-scale":
        scale = message.scale;
        rebuildTargets();
        repaint();
        return;
      case "lose-context": {
        // Already lost (a test asking twice): nothing more to lose, and the extension cannot be
        // fetched from a lost context.
        if (contextLost) return;
        const gl = gpu?.renderer.getContext();
        const extension = gl?.getExtension("WEBGL_lose_context");
        if (!extension) throw new Error("WEBGL_lose_context is not available");
        extension.loseContext();
        if (message.restoreAfterMs >= 0)
          setTimeout(() => extension.restoreContext(), message.restoreAfterMs);
        return;
      }
    }
  }

  scope.onmessage = (event: MessageEvent<ToRenderer>) => {
    const message = event.data;
    handle(message).catch((error: unknown) => {
      const text = error instanceof Error ? error.message : String(error);
      post(
        "id" in message && typeof message.id === "number"
          ? { type: "error", id: message.id, message: text }
          : { type: "error", message: text },
      );
    });
  };
}
