// The pack filter items this browser has installed (S3.1 `filter` items: a `.cube` or PNG LUT and
// a starting intensity), for the library's LUTs tab. The effect library hands every pack it
// installs to `install` (library.ts); the filters in it are kept here with their table read and
// their `.cube` text, which is what goes into a project when one is applied.

import { effectItemKey } from "@renderly/core";
import { parseCube, type LutData } from "@renderly/engine";
import { loadPackFromFiles, type FilterItem } from "@renderly/packs";
import { cubeText, lutFromPixels } from "./png-lut";

export interface FilterEntry {
  /** `pack/item@version`. */
  key: string;
  pack: string;
  version: string;
  item: FilterItem;
  /** The table, as the project will read it back from `text`. */
  lut: LutData;
  /** The `.cube` text a project stores. */
  text: string;
}

/** Decodes a PNG into 8-bit RGBA, rows top first; null where the browser cannot. */
export type PngDecoder = (
  bytes: Uint8Array,
) => Promise<{ width: number; height: number; rgba: Uint8ClampedArray } | null>;

/** The browser's own PNG decoder, with no colour conversion (a LUT is data, not a picture). */
export const browserPngDecoder: PngDecoder = async (bytes) => {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: "image/png" }), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = g.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, rgba: data };
};

export class FilterLibrary {
  private readonly items = new Map<string, FilterEntry>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(private readonly decodePng: PngDecoder = browserPngDecoder) {}

  /** Keeps the filter items of a pack (one that does not validate, or has none, adds nothing). */
  async install(
    files: Readonly<Record<string, Uint8Array | string>>,
    { builtin = false }: { builtin?: boolean } = {},
  ): Promise<void> {
    const loaded = await loadPackFromFiles(files, builtin ? { allowBuiltin: true } : {});
    if (!loaded.ok) return;
    const { id: pack, version } = loaded.pack.manifest;
    let added = false;
    for (const item of loaded.pack.items) {
      if (item.type !== "filter") continue;
      const text = await this.tableText(files[item.lutFile], item.def);
      if (!text) continue;
      const parsed = parseCube(text);
      if (!parsed.ok) continue;
      const key = effectItemKey({ pack, item: item.def.id, version });
      this.items.set(key, { key, pack, version, item: item.def, lut: parsed.lut, text });
      added = true;
    }
    if (added) this.changed();
  }

  private async tableText(
    data: Uint8Array | string | undefined,
    item: FilterItem,
  ): Promise<string | null> {
    if (data === undefined) return null;
    if (/\.cube$/i.test(item.lut))
      return typeof data === "string" ? data : new TextDecoder().decode(data);
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const image = await this.decodePng(bytes).catch(() => null);
    if (!image) return null;
    const lut = lutFromPixels(image.rgba, image.width, image.height, item.lutLayout ?? "hald");
    return lut ? cubeText(lut, item.name) : null;
  }

  all(): FilterEntry[] {
    return [...this.items.values()];
  }

  get(key: string): FilterEntry | undefined {
    return this.items.get(key);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get revision(): number {
    return this.version;
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

/** The app's one filter library. */
export const filterLibrary = new FilterLibrary();
