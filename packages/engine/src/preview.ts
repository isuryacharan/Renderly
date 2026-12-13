// Main-thread side of the preview: starts a pool of decode workers, a render worker and the audio
// output, connects the decoders to the renderer with MessageChannels and hands the canvas and the
// audio clock to the renderer. After that the main thread only forwards commands, receives a stats
// message once a second, and lets the audio output refresh its timing mapping.

import { connectInputs } from "./input-client";
import type { LutData } from "./grade-shader";
import type { PackItemData } from "./compositor";
import type { MediaImageData } from "./media-images";
import type { StickerData } from "./sticker-runtime";
import type { BackgroundImageData } from "./background-image";
import type { TextFontData, TextItemData } from "./text-layouts";
import type { BackgroundSettings } from "@renderly/core";
import {
  createAudioOutput,
  OUTPUT_SAMPLE_RATE,
  padTo,
  planFromCuts,
  sameSources,
  type AudioOpenResult,
  type AudioOutput,
  type MixPlan,
} from "@renderly/audio";
import {
  budgetsFor,
  startDecodeWorker,
  superviseWorker,
  UNKNOWN_DEVICE,
  type DeviceInfo,
  type Flicks,
  type MediaInput,
  type OpenResult,
  type Supervised,
} from "@renderly/media";
import type { CachedRange } from "./prerender";
import type { PreviewScale, Size, ViewerView } from "./layout";
import type { FromRenderer, LoadResult, RenderStats, ToRenderer } from "./protocol";
import type { Cut, PreviewOverride } from "./timeline";
import type { ScopeFrame, ScopeSettings } from "./scopes";
import type { LoupeColours } from "./scopes-gpu";

export interface OpenedMedia {
  video: OpenResult;
  /** When this is not ok, playback runs on the display refresh, silently. */
  audio: AudioOpenResult;
}

export interface LoadedTimeline extends LoadResult {
  /** Audio result per source. Playback follows the audio clock when any source has audio. */
  audio: AudioOpenResult[];
}

/**
 * Decode workers in the pool on a "high" device: five for streams (current runs on every layer
 * and the runs coming up) and one kept for keyframe-only updates and seeks. Smaller devices get
 * fewer (the device profile, decision 0022).
 */
export const DECODER_POOL_SIZE = 6;

/** The workers a preview runs, which a test may end (`testKill`). */
export type PreviewWorker = "render" | "decode" | "audio";

/** The GPU the render worker draws with, as it reported at start. */
export interface GpuInfo {
  maxTextureSize: number;
  renderer: string;
  software: boolean;
}

export interface PreviewOptions {
  /** What the main thread measured of the device; its budgets size the preview. */
  device?: DeviceInfo;
}

export interface Preview {
  /** Opens one file as a timeline of one cut. */
  open(input: MediaInput): Promise<OpenedMedia>;
  /** Opens several files and plays `cuts` over them, at `size` (default: the first file's). */
  load(sources: MediaInput[], cuts: Cut[], size?: Size): Promise<LoadedTimeline>;
  /**
   * Changes the edit list in place, while playing too: `added` files are appended to the loaded
   * ones and `cuts` refer to all of them. Decoders and unchanged runs carry over.
   *
   * `mix` is the sound (planned over the same sources); left out, it is layer 0's cuts at full
   * volume. During playback, new volumes, pans and fades go straight to the mix; a change to what
   * is decoded restarts the sound at the playhead so picture and sound stay in sync.
   */
  update(
    added: MediaInput[],
    cuts: Cut[],
    size: Size,
    background?: BackgroundSettings,
    mix?: MixPlan,
    /** The sequence's length, when its sound runs past its last picture. */
    end?: Flicks,
  ): Promise<LoadedTimeline>;
  /** Fitted (zoom null) or zoomed and panned; `background` (0xRRGGBB) fills around the picture. */
  setView(view: ViewerView, background: number): void;
  /** Gives the renderer a colour lookup table clips name by `id`, or takes it away (null). */
  setLut(id: string, lut: LutData | null): void;
  /** Shows `layer`'s matte (its alpha as grey) instead of the picture; null shows the picture. */
  setMatte(layer: number | null): void;
  /**
   * Scopes (S6.4): the scopes on screen, computed on the GPU from each frame presented; null (or
   * no kinds) turns them off and the renderer does no scope work.
   */
  setScopes(settings: ScopeSettings | null): void;
  /** Each presented frame's scopes, while some are on. Returns a function that stops listening. */
  onScopes(listener: (frame: ScopeFrame) => void): () => void;
  /**
   * The magnifier (S6.4) centred on the point (x, y) of the frame, 0..1 from the top left, drawn
   * over the picture on screen only; null hides it.
   */
  setMagnifier(point: { x: number; y: number } | null, colours: LoupeColours): void;
  /** The magnifier's centre pixel: RGB as the frame holds it (0..1), and which pixel. */
  onMagnifierValue(
    listener: (value: { rgb: [number, number, number]; texel: [number, number] }) => void,
  ): () => void;
  /** Gives the renderer a pack effect clips name by `key` (pack/item@version), or takes it away. */
  setEffectItem(key: string, item: PackItemData | null): void;
  /** A sticker item sticker clips name by `key`, or null to forget it (S3.10). */
  setSticker(key: string, item: StickerData | null): void;
  /** An image file clips show by `key` (`mediaImageKey`), or null to forget it. */
  setImage(key: string, image: MediaImageData | null): void;
  /** A background picture the background names by its file (version 18), or null to forget it. */
  setBackgroundImage(file: string, image: BackgroundImageData | null): void;
  /**
   * Every font text clips may use (S4.3), replacing the ones given before: the files of each font
   * key the project's texts name (or of its stand-in; none: missing). A text whose fonts were never
   * given is not drawn until they are.
   */
  setTextFonts(fonts: TextFontData[]): void;
  /**
   * A text-related pack item texts name by `key` (pack/item@version): a text animation (S4.5) or
   * a caption style (S4.8); null forgets it. A text naming an item not given draws without it.
   */
  setTextItem(key: string, item: TextItemData | null): void;
  /**
   * The hover preview (S3.4): shows one more effect on one clip, in this preview only (no command,
   * nothing saved, never exported); null ends it and the picture is as before.
   */
  setPreviewEffect(override: PreviewOverride | null): void;
  /**
   * The prerendered ranges playback may show (S9.3, decision 0055), replacing the ones offered
   * before. Offer fewer before an `update` that changes a range's pictures, more after it.
   * `frame` and `length`: the sequence's frame and a range's length in flicks.
   */
  setRanges(ranges: CachedRange[], frame: Flicks, length: Flicks): void;
  /** A range's file could not be played; it was drawn live and is no longer offered. */
  onRangeFailed(listener: (key: string, message: string) => void): void;
  /** A pack effect cannot run (its shader does not compile; it is skipped): once per effect. */
  onEffectError(listener: (key: string, message: string) => void): void;
  /**
   * The colour of `layer`'s own picture (before its key, grade and mask) at the point (x, y) of
   * the frame, 0..1 from the top left, as shown now: 8-bit straight RGBA, or null.
   */
  pickSource(layer: number, x: number, y: number): Promise<[number, number, number, number] | null>;
  /** The playhead and whether it is playing, as of the renderer's last refresh. Cheap. */
  readPlayhead(): { time: Flicks; playing: boolean; refreshes: number };
  play(from: Flicks): void;
  /** Stops; resolves with the playhead, where `play` should resume. */
  pause(): Promise<Flicks>;
  /** Shows the exact frame at `time`; resolves with the frame's start time, or null. */
  seek(time: Flicks): Promise<Flicks | null>;
  /** Parity test: the exact frame at `time`, composited, as 8-bit RGBA (rows bottom first). */
  readFrame(time: Flicks): Promise<Uint8Array>;
  /** Dragging the playhead: call on every move. Keyframe pictures while moving, exact at rest. */
  scrub(time: Flicks): void;
  /** The drag ended: resolves with the time of the exact frame on screen. */
  scrubEnd(): Promise<Flicks>;
  setPreviewScale(scale: PreviewScale): void;
  /** Test hook: loses the WebGL context and restores it after `restoreAfterMs` (never if < 0). */
  loseContext(restoreAfterMs: number): void;
  /**
   * The renderer's GPU context was lost (true) or came back (false). While lost the picture
   * holds; once back it is drawn again. A context that never comes back means the browser has
   * turned graphics off for the page (decision record 0021).
   */
  onContext(listener: (lost: boolean) => void): void;
  onStats(listener: (stats: RenderStats) => void): void;
  onError(listener: (message: string) => void): void;
  /**
   * The preview cannot go on: one of its workers died (decision 0022). Called once, with the
   * reason in words; the owner disposes it and starts a new one from the project.
   */
  onFailure(listener: (reason: string) => void): void;
  /** The GPU the render worker found, once it reported it. */
  onGpu(listener: (gpu: GpuInfo) => void): void;
  /** Tests only: ends one of the preview's workers the way a crash does. */
  testKill(which: PreviewWorker): void;
  readonly audio: AudioOutput;
  dispose(): void;
}

/** An element's effective CSS zoom, 1 where the browser does not report it. */
function zoomOf(element: Element): number {
  const zoom = (element as { currentCSSZoom?: unknown }).currentCSSZoom;
  return typeof zoom === "number" && Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

/** Canvas size in device pixels, exact where the browser reports it. */
function devicePixelSize(entry: ResizeObserverEntry): Size {
  const box = entry.devicePixelContentBoxSize?.[0];
  if (box) return { width: box.inlineSize, height: box.blockSize };
  // CSS zoom (the editor's interface scale) multiplies what each CSS pixel covers.
  const ratio = (globalThis.devicePixelRatio || 1) * zoomOf(entry.target);
  return {
    width: Math.round(entry.contentRect.width * ratio),
    height: Math.round(entry.contentRect.height * ratio),
  };
}

type Reply = Extract<FromRenderer, { id: number }>;

/**
 * Tests only: a `slow-seek=<ms>` query parameter on the page makes every decoder seek wait that
 * long, so races that need a slow machine show up on a fast one (`pnpm verify` uses it).
 */
export function testSeekDelayMs(): number {
  const value = new URLSearchParams(globalThis.location?.search ?? "").get("slow-seek");
  const ms = Number(value);
  return value !== null && Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export async function createPreview(
  canvas: HTMLCanvasElement,
  options: PreviewOptions = {},
): Promise<Preview> {
  const device = options.device ?? UNKNOWN_DEVICE;
  const budgets = budgetsFor(device);
  const failureListeners: ((reason: string) => void)[] = [];
  let failure: string | null = null;
  const watched: Supervised[] = [];
  const fail = (reason: string) => {
    if (failure !== null) return;
    failure = reason;
    // Requests waiting on the renderer will never be answered.
    for (const request of pending.values()) request.reject(new Error(reason));
    pending.clear();
    for (const listener of failureListeners) listener(reason);
  };
  const audio = await createAudioOutput({ onFailure: fail });
  const decoders = Array.from({ length: budgets.decoderPool }, () => startDecodeWorker());
  const render = new Worker(new URL("./render-worker.ts", import.meta.url), {
    type: "module",
    name: "render",
  });
  // A long shader compile on a software GPU can hold the renderer for a while: 45 s.
  const renderWatch = superviseWorker(render, {
    name: "render",
    onFailure: fail,
    timeoutMs: 45_000,
  });
  const decodeWatches = decoders.map((decoder) =>
    superviseWorker(decoder.worker, { name: "decode", onFailure: fail }),
  );
  watched.push(renderWatch, ...decodeWatches);
  const inputLink = connectInputs();
  if (inputLink)
    render.postMessage({ type: "inputs", port: inputLink.port } satisfies ToRenderer, [
      inputLink.port,
    ]);
  const gpuListeners: ((gpu: GpuInfo) => void)[] = [];
  let gpuInfo: GpuInfo | null = null;
  const send = (message: ToRenderer, transfer: Transferable[] = []) =>
    render.postMessage(message, transfer);

  let nextId = 1;
  let session = 0;
  let hasAudio = false;
  let cuts: Cut[] = [];
  let duration = 0;
  let inputs: MediaInput[] = [];
  let sound: AudioOpenResult[] = [];
  const playheadBuffer = new SharedArrayBuffer(3 * Float64Array.BYTES_PER_ELEMENT);
  const playheadView = new Float64Array(playheadBuffer);
  const pending = new Map<number, { resolve: (m: Reply) => void; reject: (e: Error) => void }>();
  const statsListeners: ((stats: RenderStats) => void)[] = [];
  const scopeListeners: ((frame: ScopeFrame) => void)[] = [];
  const magnifierListeners: ((value: {
    rgb: [number, number, number];
    texel: [number, number];
  }) => void)[] = [];
  const errorListeners: ((message: string) => void)[] = [];
  const effectErrorListeners: ((key: string, message: string) => void)[] = [];
  const rangeListeners: ((key: string, message: string) => void)[] = [];
  const contextListeners: ((lost: boolean) => void)[] = [];
  // The renderer says it is ready once it has its GPU context, or why it could not get one.
  let started: { resolve: () => void; reject: (error: Error) => void } | null = null;
  const ready = new Promise<void>((resolve, reject) => (started = { resolve, reject }));
  const reportError = (message: string) => {
    for (const listener of errorListeners) listener(message);
  };

  render.onmessage = (event: MessageEvent<FromRenderer>) => {
    const message = event.data;
    switch (message.type) {
      case "stats":
        for (const listener of statsListeners) listener(message.stats);
        return;
      case "scopes":
        for (const listener of scopeListeners) listener(message.frame);
        return;
      case "magnifier-value":
        for (const listener of magnifierListeners)
          listener({ rgb: message.rgb, texel: message.texel });
        return;
      case "effect-error":
        for (const listener of effectErrorListeners) listener(message.key, message.message);
        return;
      case "range-failed":
        for (const listener of rangeListeners) listener(message.key, message.message);
        return;
      case "gpu-context":
        for (const listener of contextListeners) listener(message.lost);
        return;
      case "error":
        if (started && message.id === undefined) {
          // The renderer could not start (no GPU context): createPreview fails with the reason.
          started.reject(new Error(message.message));
          started = null;
          return;
        }
        if (message.id !== undefined && pending.has(message.id)) {
          pending.get(message.id)?.reject(new Error(message.message));
          pending.delete(message.id);
          return;
        }
        reportError(message.message);
        return;
      case "loaded":
      case "seeked":
      case "paused":
      case "frame-pixels":
      case "scrubbed":
      case "picked":
        pending.get(message.id)?.resolve(message);
        pending.delete(message.id);
        return;
      case "ready":
        started?.resolve();
        started = null;
        return;
      case "gpu":
        gpuInfo = {
          maxTextureSize: message.maxTextureSize,
          renderer: message.renderer,
          software: message.software,
        };
        for (const listener of gpuListeners) listener(gpuInfo);
        return;
    }
  };

  const ratio = (globalThis.devicePixelRatio || 1) * zoomOf(canvas);
  const offscreen = canvas.transferControlToOffscreen();
  send(
    {
      type: "init",
      canvas: offscreen,
      decoders: decoders.map((decoder) => decoder.port),
      audioClock: audio.clock,
      playhead: playheadBuffer,
      testSeekDelayMs: testSeekDelayMs(),
      device,
      size: {
        width: Math.round(canvas.clientWidth * ratio),
        height: Math.round(canvas.clientHeight * ratio),
      },
    },
    [offscreen, ...decoders.map((decoder) => decoder.port)],
  );

  const observer = new ResizeObserver(([entry]) => {
    if (entry) send({ type: "resize", size: devicePixelSize(entry) });
  });
  try {
    observer.observe(canvas, { box: "device-pixel-content-box" });
  } catch {
    observer.observe(canvas);
  }

  try {
    await ready;
  } catch (error) {
    for (const watch of watched) watch.dispose();
    observer.disconnect();
    render.terminate();
    for (const decoder of decoders) decoder.terminate();
    audio.dispose();
    throw error;
  }

  function request<T extends Reply>(build: (id: number) => ToRenderer): Promise<T> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      if (failure !== null) return reject(new Error(failure));
      pending.set(id, { resolve: (message) => resolve(message as T), reject });
      send(build(id));
    });
  }

  const loadAudio = (sources: MediaInput[]) =>
    audio.load(sources).catch((error: unknown): AudioOpenResult[] => {
      reportError(`Audio: ${String(error)}`);
      return sources.map(() => ({ ok: false, reason: "unsupported-format" }));
    });

  /** Without a mix from the caller, the sound is layer 0's unmuted cuts at full volume. */
  const soundCuts = (list: readonly Cut[]) =>
    list.filter((cut) => (cut.layer ?? 0) === 0 && !cut.muted);
  /** The mix the caller gave, or null to use the cuts. */
  let mixGiven: MixPlan | null = null;
  const currentMix = () => mixGiven ?? planFromCuts(soundCuts(cuts), OUTPUT_SAMPLE_RATE);

  function setTimeline(list: Cut[], end: number): void {
    cuts = list;
    duration = end;
    // A cut of no source is silence the caller asked for: a lane of it keeps the audio clock
    // running with nothing else to hear (recording past the end of the timeline, S8.4).
    hasAudio = currentMix().lanes.some((lane) =>
      lane.some((cut) => cut.source < 0 || sound[cut.source]?.ok === true),
    );
  }

  async function loadTimeline(
    sources: MediaInput[],
    list: Cut[] | null,
    size?: Size,
  ): Promise<LoadedTimeline> {
    audio.stop();
    const [video, opened] = await Promise.all([
      request<Extract<Reply, { type: "loaded" }>>((id) => ({
        type: "load",
        id,
        sources,
        cuts: list,
        ...(size ? { size } : {}),
      })),
      loadAudio(sources),
    ]);
    inputs = [...sources];
    sound = opened;
    setTimeline(video.result.cuts, video.result.duration);
    return { ...video.result, audio: opened };
  }

  function startSound(from: Flicks): void {
    session++;
    // The sound runs to the end of the timeline, silent past the last sounding clip, so the clock
    // it drives keeps going while pictures still play.
    if (hasAudio) audio.play(session, from, padTo(currentMix(), duration));
    send({ type: "play", from, session: hasAudio ? session : 0 });
  }

  return {
    audio,
    async load(sources, list, size) {
      return loadTimeline(sources, list, size);
    },
    async update(added, list, size, background, mix, end) {
      const before = currentMix();
      const wasPlaying = playheadView[1] === 1;
      if (added.length > 0) {
        inputs = [...inputs, ...added];
        if (wasPlaying) audio.stop();
        sound = await loadAudio(inputs);
      }
      const reply = await request<Extract<Reply, { type: "loaded" }>>((id) => ({
        type: "update",
        id,
        added,
        cuts: list,
        size,
        ...(background ? { canvasBackground: background } : {}),
        ...(end !== undefined ? { end } : {}),
      }));
      mixGiven = mix ?? null;
      setTimeline(reply.result.cuts, reply.result.duration);
      const after = currentMix();
      const playing = wasPlaying && playheadView[1] === 1;
      if (
        playing &&
        (added.length > 0 || !sameSources(padTo(before, duration), padTo(after, duration)))
      )
        startSound(playheadView[0] ?? 0);
      else if (playing && JSON.stringify(before) !== JSON.stringify(after))
        audio.update(session, padTo(after, duration));
      return { ...reply.result, audio: sound.slice(inputs.length - added.length) };
    },
    setView: (view, background) => send({ type: "view", view, background }),
    setLut: (id, lut) => send({ type: "lut", id, lut }),
    setMatte: (layer) => send({ type: "matte", layer }),
    setScopes: (settings) => send({ type: "scopes", settings }),
    onScopes: (listener) => {
      scopeListeners.push(listener);
      return () => void scopeListeners.splice(scopeListeners.indexOf(listener) >>> 0, 1);
    },
    setMagnifier: (point, colours) => send({ type: "magnifier", point, colours }),
    onMagnifierValue: (listener) => {
      magnifierListeners.push(listener);
      return () => void magnifierListeners.splice(magnifierListeners.indexOf(listener) >>> 0, 1);
    },
    setEffectItem: (key, item) => send({ type: "effect-item", key, item }),
    setSticker: (key, item) => send({ type: "sticker-item", key, item }),
    setImage: (key, image) => send({ type: "media-image", key, image }),
    setBackgroundImage: (file, image) => send({ type: "background-image", file, image }),
    setTextFonts: (fonts) => send({ type: "text-fonts", fonts }),
    setTextItem: (key, item) => send({ type: "text-item", key, item }),
    setPreviewEffect: (override) => send({ type: "preview-effect", override }),
    setRanges: (ranges, frame, length) => send({ type: "ranges", ranges, frame, length }),
    onRangeFailed: (listener) => void rangeListeners.push(listener),
    onEffectError: (listener) => void effectErrorListeners.push(listener),
    async pickSource(layer, x, y) {
      const reply = await request<Extract<Reply, { type: "picked" }>>((id) => ({
        type: "pick",
        id,
        layer,
        x,
        y,
      }));
      return reply.color;
    },
    readPlayhead: () => ({
      time: playheadView[0] ?? 0,
      playing: playheadView[1] === 1,
      refreshes: playheadView[2] ?? 0,
    }),
    async open(input) {
      const loaded = await loadTimeline([input], null);
      return {
        video: loaded.sources[0] ?? {
          ok: false,
          reason: "unsupported-format",
          detail: "Nothing loaded",
        },
        audio: loaded.audio[0] ?? { ok: false, reason: "no-audio-track" },
      };
    },
    play(from) {
      startSound(from);
    },
    async pause() {
      audio.stop();
      const reply = await request<Extract<Reply, { type: "paused" }>>((id) => ({
        type: "pause",
        id,
      }));
      return reply.time;
    },
    async seek(time) {
      audio.stop();
      const reply = await request<Extract<Reply, { type: "seeked" }>>((id) => ({
        type: "seek",
        id,
        time,
      }));
      return reply.time;
    },
    async readFrame(time) {
      const reply = await request<Extract<Reply, { type: "frame-pixels" }>>((id) => ({
        type: "read-frame",
        id,
        time,
      }));
      return reply.pixels;
    },
    scrub(time) {
      audio.stop();
      send({ type: "scrub", time });
    },
    async scrubEnd() {
      const reply = await request<Extract<Reply, { type: "scrubbed" }>>((id) => ({
        type: "scrub-end",
        id,
      }));
      return reply.time;
    },
    setPreviewScale: (scale) => send({ type: "preview-scale", scale }),
    loseContext: (restoreAfterMs) => send({ type: "lose-context", restoreAfterMs }),
    onContext: (listener) => void contextListeners.push(listener),
    onStats: (listener) => void statsListeners.push(listener),
    onError: (listener) => void errorListeners.push(listener),
    onFailure: (listener) => {
      failureListeners.push(listener);
      if (failure !== null) listener(failure);
    },
    onGpu: (listener) => {
      gpuListeners.push(listener);
      if (gpuInfo) listener(gpuInfo);
    },
    testKill(which) {
      if (which === "render") renderWatch.kill();
      else if (which === "decode") decodeWatches[0]?.kill();
      else audio.testKill();
    },
    dispose() {
      for (const watch of watched) watch.dispose();
      observer.disconnect();
      render.terminate();
      inputLink?.end();
      for (const decoder of decoders) decoder.terminate();
      audio.dispose();
    },
  };
}
