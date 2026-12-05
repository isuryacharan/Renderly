// Animated previews of library items (owner's request of 2026-11-30): a short looping WebM of the
// item over the preview footage, made by scripts/make-pack-previews.mjs and named in the pack
// catalogue's index. One is fetched only when its tile is hovered or focused, once: it is kept in
// this browser's Cache Storage (`renderly-pack-previews`, by URL; a pack version never changes,
// so neither does its preview) and as an object URL for the page's life, so playing it again
// fetches nothing, offline too.

import { budgets } from "@renderly/media";

const CACHE = "renderly-pack-previews";

const urls = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();
let version = 0;

/** The object URL of a preview already fetched, else undefined. */
export function previewUrl(url: string): string | undefined {
  return urls.get(url);
}

async function fetchPreview(url: string): Promise<Blob | null> {
  // No Cache Storage here (or it fails): fetched each session.
  const cache = typeof caches === "undefined" ? null : await caches.open(CACHE).catch(() => null);
  const kept = await cache?.match(url).catch(() => undefined);
  if (kept) return kept.blob();
  const response = await fetch(url);
  if (!response.ok) return null;
  if (cache) await cache.put(url, response.clone()).catch(() => undefined);
  return response.blob();
}

/** Fetches a preview (once); listeners hear when it is ready. */
export function requestPreview(url: string): Promise<string | null> {
  // A low-spec device plays no hover video (decision 0022): the still stays.
  if (!budgets().hoverPreviews) return Promise.resolve(null);
  const known = urls.get(url);
  if (known) return Promise.resolve(known);
  let running = pending.get(url);
  if (running) return running;
  running = fetchPreview(url)
    .catch(() => null)
    .then((blob) => {
      pending.delete(url);
      if (!blob) return null;
      const objectUrl = URL.createObjectURL(blob);
      urls.set(url, objectUrl);
      version++;
      for (const listener of listeners) listener();
      return objectUrl;
    });
  pending.set(url, running);
  return running;
}

export function subscribePreviews(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const previewsVersion = () => version;
