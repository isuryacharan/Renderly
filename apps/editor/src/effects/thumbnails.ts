// Thumbnails of library items (S3.4; stills from the catalogue since 2026-11-30). An item the
// pack catalogue has a still for shows that still (made with its animated preview by
// scripts/make-pack-previews.mjs, through the real compositor, over the preview footage), loaded
// by the <img> when its tile comes into view: no pack is fetched for it. Any other item (a pack
// added by hand) is rendered by the engine (its own worker, the real compositor and pack runtime)
// over the fixed sample picture, on first sight of its tile, one at a time, once its pack is here,
// and kept for the page's life as an object URL keyed by `pack/item@version` (a version never
// changes, rule 7, so its picture never does).

import { createThumbnailer, type Thumbnailer } from "@renderly/engine";
import { effectLibrary } from "./library";

let worker: Thumbnailer | null = null;
const urls = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();
let version = 0;

const still = (key: string) => effectLibrary.entries().find((e) => e.key === key)?.thumbnail;

/** A thumbnail's URL: the catalogue's still, or a rendered one once made; undefined before. */
export function thumbnailUrl(key: string): string | undefined {
  return urls.get(key) ?? still(key);
}

/** Asks for an item's thumbnail; listeners hear when it arrives. */
export function requestThumbnail(key: string): Promise<string | null> {
  const known = thumbnailUrl(key);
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

/** How many thumbnails have been rendered by the engine (the end-to-end checks read it). */
export const thumbnailCount = () => urls.size;
