// Thumbnails of library items (S3.4): each item rendered by the real compositor and pack runtime
// over the fixed sample picture (sample-picture.ts), in a worker of its own so compiling shaders
// never holds up the page. Requests are answered one at a time, in order.

import type { EffectItemData } from "./effect-program";

export type ThumbnailRequest = {
  type: "render";
  id: number;
  item: EffectItemData;
  width: number;
  height: number;
  /** The clip time the item is shown at, in seconds (effects that move are caught mid-motion). */
  seconds: number;
};

export type ThumbnailReply = {
  type: "rendered";
  id: number;
  /** A WebP still, or null when the item could not be rendered at all. */
  blob: Blob | null;
  /** Why the item cannot run (its thumbnail is then the picture without it), or null. */
  error: string | null;
};

export interface Thumbnailer {
  render(
    item: EffectItemData,
    options?: { width?: number; height?: number; seconds?: number },
  ): Promise<{ blob: Blob | null; error: string | null }>;
  dispose(): void;
}

/** Starts the thumbnail worker. */
export function createThumbnailer(): Thumbnailer {
  const worker = new Worker(new URL("./thumbnail-worker.ts", import.meta.url), {
    type: "module",
    name: "thumbnails",
  });
  let next = 1;
  const waiting = new Map<number, (reply: ThumbnailReply) => void>();
  worker.onmessage = (event: MessageEvent<ThumbnailReply>) => {
    const done = waiting.get(event.data.id);
    waiting.delete(event.data.id);
    done?.(event.data);
  };
  return {
    render(item, { width = 192, height = 108, seconds = 1 } = {}) {
      const id = next++;
      return new Promise((resolve) => {
        waiting.set(id, (reply) => resolve({ blob: reply.blob, error: reply.error }));
        const request: ThumbnailRequest = { type: "render", id, item, width, height, seconds };
        worker.postMessage(request);
      });
    },
    dispose() {
      worker.terminate();
      for (const done of waiting.values())
        done({ type: "rendered", id: 0, blob: null, error: null });
      waiting.clear();
    },
  };
}
