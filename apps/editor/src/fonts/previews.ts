// Previews for the font picker (S4.2): each family's name drawn in the family itself, from a
// tiny font holding only those letters (the stylesheet API's `text=`, a few kilobytes; on the
// mirror, the family's preview.css). Only rows on screen ask, after scrolling settles; at most
// four load at once, each once per session. A preview that fails shows the name in the
// interface's typeface: the picker still works offline.

import { previewStylesheetUrl, parseFontFaceCss, type CatalogueFamily } from "@renderly/fonts";
import { fontSettings } from "./settings";

type State = "loading" | "ready" | "failed";

const states = new Map<string, State>();
const queue: CatalogueFamily[] = [];
const listeners = new Set<() => void>();
let running = 0;
const PARALLEL = 4;

/** The CSS family name a preview is registered under. */
export const previewFamilyName = (family: string) =>
  `renderly-preview-${family.toLowerCase().replace(/[^a-z0-9]/g, "-")}`;

/** Whether a family's preview is ready to draw with. */
export const previewReady = (family: string) => states.get(family) === "ready";

/** Calls `listener` whenever a preview becomes ready. */
export function subscribePreviews(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Asks for previews of these families (rows on screen); ones asked for before are skipped. */
export function requestPreviews(families: readonly CatalogueFamily[]): void {
  for (const family of families) {
    if (states.has(family.family)) continue;
    states.set(family.family, "loading");
    queue.push(family);
  }
  pump();
}

function pump(): void {
  while (running < PARALLEL && queue.length > 0) {
    const family = queue.shift();
    if (!family) break;
    running++;
    void load(family)
      .then(() => states.set(family.family, "ready"))
      .catch(() => states.set(family.family, "failed"))
      .finally(() => {
        running--;
        for (const listener of listeners) listener();
        pump();
      });
  }
}

async function load(family: CatalogueFamily): Promise<void> {
  const url = previewStylesheetUrl(fontSettings.source(), family, family.family);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status}`);
  const [rule] = parseFontFaceCss(await response.text(), url);
  if (!rule) throw new Error("no font in the preview stylesheet");
  const face = new FontFace(previewFamilyName(family.family), `url("${rule.url}")`, {
    style: rule.italic ? "italic" : "normal",
  });
  document.fonts.add(await face.load());
}
