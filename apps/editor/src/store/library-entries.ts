// Store items in the library (S3.8): the library's tabs list the store's items next to the
// installed ones, each with a download state. An installed store pack's items carry the store's
// still and preview when the store has them, and items of packs no index lists are marked
// unreviewed.

import type { ItemType } from "@renderly/packs";
import type { LibraryEntry } from "../effects/library";
import { packStore } from "./store";

/** `entries` (installed) with their store marks, followed by the store's items not installed. */
export function withStore(kind: ItemType, entries: readonly LibraryEntry[]): LibraryEntry[] {
  const index = packStore.index;
  const out = entries.map((entry): LibraryEntry => {
    const installed = packStore.installedItem(entry.key);
    if (!installed) return entry;
    const listed = index?.items.find((i) => i.key === entry.key);
    return {
      ...entry,
      download: "installed",
      pack: installed.pin.id,
      ...(installed.unreviewed ? { unreviewed: true } : {}),
      ...(!entry.thumbnail && listed?.thumbnail
        ? { thumbnail: packStore.url(listed.thumbnail) }
        : {}),
      ...(!entry.preview && listed?.preview ? { preview: packStore.url(listed.preview) } : {}),
    };
  });
  const keys = new Set(out.map((e) => e.key));
  for (const entry of packStore.libraryEntries(kind)) if (!keys.has(entry.key)) out.push(entry);
  return out;
}

/** A library source's subscription to the store as well. */
export function subscribeWithStore(
  subscribe: (listener: () => void) => () => void,
  listener: () => void,
): () => void {
  const a = subscribe(listener);
  const b = packStore.subscribe(listener);
  return () => {
    a();
    b();
  };
}

/** The store's revision, to add to a library's own (both only grow). */
export const storeRevision = () => packStore.revision;
