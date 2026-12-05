// Pack Studio's renderer (S3.6): an item in development drawn over the sample pictures (the ones
// the library's thumbnails use, sample-picture.ts) by the real compositor and pack runtime, in a
// worker of its own, onto a canvas the Studio panel hands over. Effects run on the sample picture
// as on a clip; transitions go from it into its dusk twin and back to the start, with a pause at
// each end. Nothing here is a render path of its own: the worker composites with `StillRenderer`,
// the compositor that golden frames and thumbnails use, which is the preview's and export's code.
//
// A new version of an item is first rendered on a fresh compositor: when it does not compile, the
// worker says why and keeps drawing the version before (the last good one). When it does, that
// render is also the cold half of the determinism check, and the checks run at once:
// - determinism (AGENTS rule 4): frame N rendered cold equals frame N after rendering 0 to N in
//   turn, byte for byte;
// - for transitions, the endpoints: progress 0 equals the outgoing picture and 1 the incoming one,
//   within one 8-bit step.
// The time per frame of the item comes from the runtime's own measurement (GPU timer queries where
// the browser has them, else CPU time), reported once a second.

import type { EffectParamValue } from "@renderly/core";
import { superviseWorker } from "@renderly/media";
import type { EffectItemData } from "./effect-program";
import type { EffectStatus } from "./effect-runtime";

/** The sample view's size, and the checks' (smaller: they render several frames twice). */
export const STUDIO_VIEW = { width: 640, height: 360 } as const;
export const STUDIO_CHECK = { width: 320, height: 180 } as const;
/** Frames per second of the sample's clock. */
export const STUDIO_RATE: [number, number] = [30, 1];
/** The frame the determinism check compares (as the golden frames' check does). */
export const DETERMINISM_FRAME = 12;
/** A transition's window on the sample, in frames, and the pause at each end. */
export const TRANSITION_FRAMES = 30;
export const TRANSITION_HOLD = 12;
/** An effect's sample loops after this many frames. */
export const EFFECT_LOOP = 90;

export interface StudioChecks {
  /** The item checked, `pack/item@version`. */
  key: string;
  /** Frame N rendered cold against frame N after 0 to N: pixels that differ, largest step. */
  determinism: { pass: boolean; frame: number; differing: number; largest: number };
  /** Transitions: largest step from the outgoing picture at 0 and the incoming one at 1. */
  endpoints?: { pass: boolean; start: number; end: number };
  /** How long the checks took, in ms. */
  ms: number;
}

export type StudioRequest =
  | { type: "init"; canvas: OffscreenCanvas }
  /** A version of the item to show (it replaces the one shown only if it compiles). */
  | { type: "item"; id: number; item: EffectItemData; params: Record<string, EffectParamValue> }
  | { type: "params"; params: Record<string, EffectParamValue> }
  /** Runs the checks on the item shown, with its current values. */
  | { type: "check"; id: number }
  | { type: "play"; on: boolean }
  /** Tests: frame `frame` of the item shown, read back (8-bit RGBA, rows bottom first). */
  | { type: "read"; id: number; frame: number };

export type StudioReply =
  | { type: "item"; id: number; ok: true }
  | { type: "item"; id: number; ok: false; message: string }
  | { type: "checks"; id: number; checks: StudioChecks | null; error?: string }
  | { type: "times"; effects: EffectStatus[] }
  | { type: "pixels"; id: number; pixels: Uint8Array | null };

export interface StudioRenderer {
  /** Shows `item` if it compiles; otherwise keeps the one before and says why. */
  setItem(
    item: EffectItemData,
    params: Record<string, EffectParamValue>,
  ): Promise<{ ok: true } | { ok: false; message: string }>;
  setParams(params: Record<string, EffectParamValue>): void;
  /** Runs the checks on the item shown (null when there is none). */
  check(): Promise<StudioChecks | null>;
  /** Checks run by `setItem` arrive here too. */
  onChecks(listener: (checks: StudioChecks) => void): void;
  /** The item's time per frame (or its error), once a second while it is drawn. */
  onTimes(listener: (effects: EffectStatus[]) => void): void;
  setPlaying(on: boolean): void;
  read(frame: number): Promise<Uint8Array | null>;
  dispose(): void;
}

/** Starts the Studio worker drawing onto `canvas` (handed over to it). */
export function createStudioRenderer(canvas: HTMLCanvasElement): StudioRenderer {
  const worker = new Worker(new URL("./studio-worker.ts", import.meta.url), {
    type: "module",
    name: "pack-studio",
  });
  canvas.width = STUDIO_VIEW.width;
  canvas.height = STUDIO_VIEW.height;
  const offscreen = canvas.transferControlToOffscreen();
  const post = (request: StudioRequest, transfer: Transferable[] = []) =>
    worker.postMessage(request, transfer);
  post({ type: "init", canvas: offscreen }, [offscreen]);
  let next = 1;
  const waiting = new Map<number, (reply: StudioReply) => void>();
  // A Studio worker that dies (decision 0022) answers what waits with nothing; reopening Pack
  // Studio starts a new one (its canvas went with the old worker).
  const watch = superviseWorker(worker, {
    name: "Pack Studio",
    timeoutMs: 60_000,
    onFailure: () => {
      for (const done of waiting.values()) done({ type: "pixels", id: 0, pixels: null });
      waiting.clear();
    },
  });
  const checkListeners = new Set<(checks: StudioChecks) => void>();
  const timeListeners = new Set<(effects: EffectStatus[]) => void>();
  worker.onmessage = (event: MessageEvent<StudioReply>) => {
    const reply = event.data;
    if (reply.type === "times") {
      for (const listener of timeListeners) listener(reply.effects);
      return;
    }
    if (reply.type === "checks" && reply.checks)
      for (const listener of checkListeners) listener(reply.checks);
    const done = waiting.get(reply.id);
    waiting.delete(reply.id);
    done?.(reply);
  };
  const ask = (request: StudioRequest & { id: number }) =>
    new Promise<StudioReply>((resolve) => {
      waiting.set(request.id, resolve);
      post(request);
    });
  return {
    async setItem(item, params) {
      const reply = await ask({ type: "item", id: next++, item, params });
      if (reply.type !== "item") return { ok: false, message: "No reply" };
      return reply.ok ? { ok: true } : { ok: false, message: reply.message };
    },
    setParams: (params) => post({ type: "params", params }),
    async check() {
      const reply = await ask({ type: "check", id: next++ });
      return reply.type === "checks" ? reply.checks : null;
    },
    onChecks: (listener) => void checkListeners.add(listener),
    onTimes: (listener) => void timeListeners.add(listener),
    setPlaying: (on) => post({ type: "play", on }),
    async read(frame) {
      const reply = await ask({ type: "read", id: next++, frame });
      return reply.type === "pixels" ? reply.pixels : null;
    },
    dispose() {
      watch.dispose();
      worker.terminate();
      for (const done of waiting.values()) done({ type: "pixels", id: 0, pixels: null });
      waiting.clear();
    },
  };
}
