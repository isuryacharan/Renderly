// Thumbnails of library items (S3.4): rendered by the engine (its own worker, the real compositor
// and pack runtime) over the fixed sample picture, on first sight of a tile, one at a time, and
// kept for the page's life as object URLs keyed by `pack/item@version` (a version never changes,
// rule 7, so its picture never does).

import { createThumbnailer, type Thumbnailer } from "@renderly/engine";
import { effectLibrary } from "./library";

let worker: Thumbnailer | null = null;
const urls = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();
let version = 0;

/** A rendered thumbnail's URL, or undefined before it is made (or when it cannot be). */
export function thumbnailUrl(key: string): string | undefined {
  return urls.get(key);
}

/** Asks for an item's thumbnail; listeners hear when it arrives. */
export function requestThumbnail(key: string): Promise<string | null> {
  const known = urls.get(key);
  if (known) return Promise.resolve(known);
  const running = pending.get(key);
  if (running) return running;
  const item = effectLibrary.get(key);
  if (!item) return Promise.resolve(null);
  worker ??= createThumbnailer();
  const job = worker.render(item).then(({ blob }) => {
    pending.delete(key);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    urls.set(key, url);
    version++;
    for (const listener of listeners) listener();
    return url;
  });
  pending.set(key, job);
  return job;
}

export function subscribeThumbnails(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const thumbnailsVersion = () => version;

/** How many thumbnails have been rendered (the end-to-end checks read it). */
export const thumbnailCount = () => urls.size;
