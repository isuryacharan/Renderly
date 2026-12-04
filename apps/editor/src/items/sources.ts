// The library's Presets and Stickers tabs (S3.10), served by the shared library panel
// (EffectsLibrary.tsx). Presets: click applies to the selected clips (else the clip at the
// playhead), "+" to the clip at the playhead. Stickers: click and "+" add one at the playhead.
// A sticker tile shows its own picture once its pack is here (fetched when the tile comes into
// view); presets and Lottie stickers show their kind's icon.

import type { LibrarySource } from "../effects/EffectsLibrary";
import { drawLottie } from "@renderly/engine";
import { lottieFrameAt, lottieInfo } from "@renderly/packs";
import { itemLibrary } from "./library";

const urls = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

function thumbnailUrl(key: string): string | undefined {
  const cached = urls.get(key);
  if (cached) return cached;
  const entry = itemLibrary.get(key);
  if (entry?.kind !== "sticker") return undefined;
  if (entry.def.kind === "lottie") {
    // A Lottie tile shows its middle frame, drawn as the engine draws it.
    const json: unknown = JSON.parse(new TextDecoder().decode(entry.data.bytes));
    const info = lottieInfo(json);
    const scale = Math.min(1, 192 / Math.max(info.width, info.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(info.width * scale));
    canvas.height = Math.max(1, Math.round(info.height * scale));
    const g = canvas.getContext("2d");
    if (!g) return undefined;
    drawLottie(g, json, lottieFrameAt(info, (info.op - info.ip) / info.fr / 2, true), scale);
    const url = canvas.toDataURL("image/png");
    urls.set(key, url);
    return url;
  }
  const url = URL.createObjectURL(
    new Blob([entry.data.bytes as BlobPart], { type: entry.data.mime }),
  );
  urls.set(key, url);
  return url;
}

function requestThumbnail(key: string): void {
  if (itemLibrary.get(key)) return;
  void itemLibrary.load(key).then(() => {
    version++;
    for (const listener of listeners) listener();
  });
}

const shared = {
  subscribe: (l: () => void) => itemLibrary.subscribe(l),
  revision: () => itemLibrary.revision,
  subscribeThumbnails: (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  thumbnailsVersion: () => version,
  hoverPreview: false,
  draggable: false,
};

export const presetSource: LibrarySource = {
  ...shared,
  kind: "preset",
  entries: () => itemLibrary.entries("presets"),
  thumbnailUrl: () => undefined,
  requestThumbnail: () => undefined,
  applyAction: "presets.apply",
  addAction: "presets.addAtPlayhead",
  icon: "keyframe",
};

export const stickerSource: LibrarySource = {
  ...shared,
  kind: "sticker",
  entries: () => itemLibrary.entries("stickers"),
  thumbnailUrl,
  requestThumbnail,
  applyAction: "stickers.apply",
  addAction: "stickers.addAtPlayhead",
  icon: "image",
};
