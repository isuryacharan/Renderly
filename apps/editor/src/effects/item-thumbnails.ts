// Thumbnails of the library's transitions and LUTs: rendered by the engine's thumbnail worker (the
// real compositor, as effect thumbnails are in thumbnails.ts), one at a time, on first sight of a
// tile, and kept for the page's life as object URLs by library key. A transition is shown 30% in
// from the sample picture into its dusk twin, a LUT over the sample picture at full intensity. A
// key's picture never changes: an item version is fixed (rule 7) and a project LUT's id names one
// file that is never rewritten.

import { createThumbnailer, type LutData, type Thumbnailer } from "@renderly/engine";
import { transitionLibrary } from "./transitions";

let worker: Thumbnailer | null = null;
const urls = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();
let version = 0;

export const itemThumbnailUrl = (key: string): string | undefined => urls.get(key);

function remember(
  key: string,
  start: () => Promise<{ blob: Blob | null }>,
): Promise<string | null> {
  const known = urls.get(key);
  if (known) return Promise.resolve(known);
  const running = pending.get(key);
  if (running) return running;
  const done = start().then(({ blob }) => {
    pending.delete(key);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    urls.set(key, url);
    version++;
    for (const listener of listeners) listener();
    return url;
  });
  pending.set(key, done);
  return done;
}

const thumbnailer = () => (worker ??= createThumbnailer());

/** How far in a transition is shown: before a dip has gone all the way to its colour. */
const TRANSITION_PROGRESS = 0.3;

/** Asks for a transition's thumbnail (by `pack/item@version`). */
export function requestTransitionThumbnail(key: string): Promise<string | null> {
  const item = transitionLibrary.get(key);
  if (!item) return Promise.resolve(null);
  return remember(key, () =>
    thumbnailer().renderTransition(item, { progress: TRANSITION_PROGRESS }),
  );
}

/** Asks for a LUT's thumbnail under its library key. */
export function requestLutThumbnail(key: string, lut: LutData | undefined): Promise<string | null> {
  if (!lut) return Promise.resolve(null);
  return remember(key, () => thumbnailer().renderLut(lut, 1));
}

export function subscribeItemThumbnails(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const itemThumbnailsVersion = () => version;

/** How many have been rendered (the end-to-end checks read it). */
export const itemThumbnailCount = () => urls.size;
