// Thumbnails of library items (S3.4): each item rendered by the real compositor and pack runtime
// over the fixed sample picture (sample-picture.ts), in a worker of its own so compiling shaders
// never holds up the page. Requests are answered one at a time, in order. Transitions are shown
// part way from the sample picture into its dusk twin, LUTs (project LUTs and pack filters) as a
// clip's LUT stage over the sample picture: the same compositor code preview and export run.

import { superviseWorker, type Supervised } from "@renderly/media";
import type { EffectItemData } from "./effect-program";
import type { LutData } from "./grade-shader";

export type ThumbnailRequest =
  | {
      type: "render";
      id: number;
      item: EffectItemData;
      width: number;
      height: number;
      /** The clip time the item is shown at, in seconds (effects that move are caught mid-motion). */
      seconds: number;
    }
  | {
      type: "renderTransition";
      id: number;
      item: EffectItemData;
      width: number;
      height: number;
      /** How far through the transition, 0 to 1. */
      progress: number;
    }
  | {
      type: "renderLut";
      id: number;
      lut: LutData;
      /** How much of the LUT is mixed in, 0 to 1. */
      intensity: number;
      width: number;
      height: number;
    }
  /** Test hook: loses the worker's GPU context, as a graphics-process crash would. */
  | { type: "lose-context" };

/** A request for a picture (every request but the test hook). */
export type DrawRequest = Exclude<ThumbnailRequest, { type: "lose-context" }>;

export type ThumbnailReply = {
  type: "rendered";
  id: number;
  /** A WebP still, or null when the item could not be rendered at all. */
  blob: Blob | null;
  /** Why the item cannot run (its thumbnail is then the picture without it), or null. */
  error: string | null;
};

type Rendered = { blob: Blob | null; error: string | null };

export interface Thumbnailer {
  render(
    item: EffectItemData,
    options?: { width?: number; height?: number; seconds?: number },
  ): Promise<Rendered>;
  /** A transition item part way through (half way unless `progress` says otherwise). */
  renderTransition(
    item: EffectItemData,
    options?: { width?: number; height?: number; progress?: number },
  ): Promise<Rendered>;
  /** A colour lookup table over the sample picture, mixed in by `intensity`. */
  renderLut(
    lut: LutData,
    intensity: number,
    options?: { width?: number; height?: number },
  ): Promise<Rendered>;
  /** Test hook: loses the worker's GPU context, as a graphics-process crash would. */
  loseContext(): void;
  dispose(): void;
}

/**
 * Starts the thumbnail worker. A worker that dies (decision 0022) answers its waiting requests
 * with no picture and the reason, and the next request starts a new one.
 */
export function createThumbnailer(): Thumbnailer {
  let next = 1;
  const waiting = new Map<number, (reply: ThumbnailReply) => void>();
  let current: { worker: Worker; watch: Supervised } | null = null;
  const start = () => {
    const worker = new Worker(new URL("./thumbnail-worker.ts", import.meta.url), {
      type: "module",
      name: "thumbnails",
    });
    const started = {
      worker,
      // Compiling an item's shaders on a software GPU can take a while.
      watch: superviseWorker(worker, {
        name: "thumbnail",
        timeoutMs: 60_000,
        onFailure: (reason) => {
          if (current === started) current = null;
          for (const [id, done] of waiting)
            done({ type: "rendered", id, blob: null, error: reason });
          waiting.clear();
        },
      }),
    };
    worker.onmessage = (event: MessageEvent<ThumbnailReply>) => {
      const done = waiting.get(event.data.id);
      waiting.delete(event.data.id);
      done?.(event.data);
    };
    return started;
  };
  const send = (request: DrawRequest) =>
    new Promise<Rendered>((resolve) => {
      current ??= start();
      waiting.set(request.id, (reply) => resolve({ blob: reply.blob, error: reply.error }));
      current.worker.postMessage(request);
    });
  return {
    render(item, { width = 192, height = 108, seconds = 1 } = {}) {
      return send({ type: "render", id: next++, item, width, height, seconds });
    },
    renderTransition(item, { width = 192, height = 108, progress = 0.5 } = {}) {
      return send({ type: "renderTransition", id: next++, item, width, height, progress });
    },
    renderLut(lut, intensity, { width = 192, height = 108 } = {}) {
      return send({ type: "renderLut", id: next++, lut, intensity, width, height });
    },
    loseContext() {
      current?.worker.postMessage({ type: "lose-context" } satisfies ThumbnailRequest);
    },
    dispose() {
      current?.watch.dispose();
      current?.worker.terminate();
      current = null;
      for (const done of waiting.values())
        done({ type: "rendered", id: 0, blob: null, error: null });
      waiting.clear();
    },
  };
}
