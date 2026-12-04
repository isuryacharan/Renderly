// Glyph atlases. Pages are square textures packed with shelves; mask pages hold one byte per
// texel (coverage for the bitmap atlas, distance for the distance-field atlas), colour pages four
// (premultiplied RGBA, for emoji). Pages are counted against a memory account like the engine's
// other GPU memory; when no page has room and no new page may be made, the least recently used
// page not drawn in the current frame is cleared and reused (LRU by page). Pure: the GPU renderer
// uploads pages whose `version` changed.

import type { LoadedFont } from "./font";
import { rasterise } from "./raster";
import { distanceField } from "./sdf";

export type AtlasMode = "bitmap" | "sdf";

/** The engine's MemoryBudget fits this shape. */
export interface MemoryAccount {
  reserve(key: string, bytes: number): boolean;
  release(key: string): void;
}

export interface AtlasEntry {
  key: string;
  page: number;
  colour: boolean;
  /** Texels in the page. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Pixels (at `rasterSize`) from the glyph origin to the picture's left edge and up to its top. */
  left: number;
  top: number;
  /** Pixels per em of the picture (bitmap: the drawn size; distance field: the base size). */
  rasterSize: number;
  /** Horizontal shift the bitmap was made with (subpixel position), pixels. */
  dx: number;
}

export interface AtlasPage {
  index: number;
  colour: boolean;
  size: number;
  /** R8 (mask) or premultiplied RGBA8 (colour) texels. */
  data: Uint8Array;
  /** Bumped on every change, so the renderer knows to upload. */
  version: number;
  /** Bumped when the page is cleared, so instances built on it know to rebuild. */
  generation: number;
  lastUsed: number;
  shelves: { y: number; height: number; x: number }[];
  bottom: number;
  entries: Set<string>;
}

/** A colour glyph picture: premultiplied RGBA8, placed like a GlyphBitmap. */
export interface ColourPicture {
  width: number;
  height: number;
  left: number;
  top: number;
  rgba: Uint8Array;
}

/**
 * Draws colour glyphs (emoji). HarfBuzz gives the glyph, the cluster's text lets a browser
 * rasteriser draw it with its own colour-font support.
 */
export type ColourRasteriser = (
  font: LoadedFont,
  glyph: number,
  cluster: string,
  size: number,
) => ColourPicture | null;

export interface AtlasOptions {
  mode: AtlasMode;
  /** Texels per page side. Default 1024. */
  pageSize?: number;
  /** Most pages of each kind (mask, colour). Default 8. */
  maxPages?: number;
  /** Distance-field base size (pixels per em). Default 48. */
  sdfSize?: number;
  /** Distance-field spread in pixels at the base size. Default 6. */
  sdfSpread?: number;
  /** Subpixel positions per pixel for bitmaps. Default 4. */
  subpixel?: number;
  memory?: MemoryAccount;
  /** Prefix for memory keys. */
  name?: string;
}

const PAD = 1;
/** Colour glyphs are drawn at the next of these sizes (pixels per em) and scaled. */
const COLOUR_SIZES = [16, 24, 32, 48, 64, 96, 128, 192, 256];

export class GlyphAtlas {
  readonly mode: AtlasMode;
  readonly pageSize: number;
  readonly maxPages: number;
  readonly sdfSize: number;
  readonly sdfSpread: number;
  readonly subpixel: number;
  readonly pages: AtlasPage[] = [];
  readonly colourPages: AtlasPage[] = [];
  private readonly entries = new Map<string, AtlasEntry | null>();
  private frame = 1;
  private readonly name: string;
  stats = { evictions: 0, rasterised: 0, rasterMs: 0, refused: 0, full: 0, resets: 0 };

  constructor(
    options: AtlasOptions,
    private readonly colourRasteriser: ColourRasteriser | null = null,
  ) {
    this.mode = options.mode;
    this.pageSize = options.pageSize ?? 1024;
    this.maxPages = options.maxPages ?? 8;
    this.sdfSize = options.sdfSize ?? 48;
    this.sdfSpread = options.sdfSpread ?? 6;
    this.subpixel = options.subpixel ?? 4;
    this.memory = options.memory ?? null;
    this.name = options.name ?? "text-atlas";
  }

  private readonly memory: MemoryAccount | null;

  /** Starts a frame: pages touched from now on are not evicted until the next frame. */
  beginFrame(): void {
    this.frame++;
  }

  /** Marks a page as drawn in this frame. */
  touch(page: AtlasPage): void {
    page.lastUsed = this.frame;
  }

  /** Bytes held by all pages. */
  get bytes(): number {
    return [...this.pages, ...this.colourPages].reduce((s, p) => s + p.data.byteLength, 0);
  }

  get glyphCount(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e) n++;
    return n;
  }

  page(entry: AtlasEntry): AtlasPage {
    return (entry.colour ? this.colourPages : this.pages)[entry.page] as AtlasPage;
  }

  /**
   * The atlas entry of an outline glyph at `size` pixels per em with its origin at x (the
   * fractional part picks the subpixel bitmap), rasterising it if needed. Null for empty glyphs
   * and when nothing could be evicted.
   */
  outline(font: LoadedFont, glyph: number, size: number, x = 0): AtlasEntry | null {
    let key: string;
    let rasterSize: number;
    let dx = 0;
    if (this.mode === "sdf") {
      rasterSize = this.sdfSize;
      key = `${font.id}#${glyph}`;
    } else {
      rasterSize = Math.round(size * 4) / 4;
      dx = subpixelShift(x, this.subpixel);
      key = `${font.id}#${glyph}@${rasterSize}+${dx}`;
    }
    const have = this.entries.get(key);
    if (have !== undefined) {
      if (have) this.touch(this.page(have));
      return have;
    }
    const box = font.box(glyph);
    if (!box) {
      this.entries.set(key, null);
      return null;
    }
    const t0 = performance.now();
    const path = font.outline(glyph);
    let picture: {
      width: number;
      height: number;
      left: number;
      top: number;
      bytes: Uint8Array;
    } | null;
    if (this.mode === "sdf") {
      const f = distanceField(path, box, font.upem, this.sdfSize, this.sdfSpread);
      picture = f && { ...f, bytes: f.data };
    } else {
      const c = rasterise(path, box, font.upem, rasterSize, dx, PAD);
      picture = c && {
        width: c.width,
        height: c.height,
        left: c.left,
        top: c.top,
        bytes: Uint8Array.from(c.coverage, (v) => Math.round(v * 255)),
      };
    }
    this.stats.rasterMs += performance.now() - t0;
    this.stats.rasterised++;
    if (!picture) {
      this.entries.set(key, null);
      return null;
    }
    return this.place(key, false, picture, rasterSize, dx);
  }

  /** The atlas entry of a colour glyph (emoji), drawn by the colour rasteriser. */
  colour(font: LoadedFont, glyph: number, cluster: string, size: number): AtlasEntry | null {
    const rasterSize =
      COLOUR_SIZES.find((s) => s >= size) ?? (COLOUR_SIZES[COLOUR_SIZES.length - 1] as number);
    const key = `${font.id}#${glyph}@${rasterSize}`;
    const have = this.entries.get(key);
    if (have !== undefined) {
      if (have) this.touch(this.page(have));
      return have;
    }
    if (!this.colourRasteriser) return null;
    const t0 = performance.now();
    const pic = this.colourRasteriser(font, glyph, cluster, rasterSize);
    this.stats.rasterMs += performance.now() - t0;
    this.stats.rasterised++;
    if (!pic) {
      this.entries.set(key, null);
      return null;
    }
    return this.place(key, true, { ...pic, bytes: pic.rgba }, rasterSize, 0);
  }

  private place(
    key: string,
    colour: boolean,
    pic: { width: number; height: number; left: number; top: number; bytes: Uint8Array },
    rasterSize: number,
    dx: number,
  ): AtlasEntry | null {
    const w = pic.width + PAD;
    const h = pic.height + PAD;
    if (w > this.pageSize || h > this.pageSize) {
      this.stats.refused++;
      return null;
    }
    const list = colour ? this.colourPages : this.pages;
    let spot: { page: AtlasPage; x: number; y: number } | null = null;
    for (const page of list) {
      const s = allocate(page, w, h);
      if (s) {
        spot = { page, ...s };
        break;
      }
    }
    if (!spot) {
      const page = this.newPage(colour) ?? this.evict(colour);
      if (!page) {
        // Every page holds a glyph drawn in this frame.
        this.stats.refused++;
        this.stats.full++;
        return null;
      }
      const s = allocate(page, w, h);
      if (!s) return null;
      spot = { page, ...s };
    }
    const { page, x, y } = spot;
    const channels = colour ? 4 : 1;
    for (let row = 0; row < pic.height; row++)
      page.data.set(
        pic.bytes.subarray(row * pic.width * channels, (row + 1) * pic.width * channels),
        ((y + row) * page.size + x) * channels,
      );
    page.version++;
    page.entries.add(key);
    this.touch(page);
    const entry: AtlasEntry = {
      key,
      page: page.index,
      colour,
      x,
      y,
      width: pic.width,
      height: pic.height,
      left: pic.left,
      top: pic.top,
      rasterSize,
      dx,
    };
    this.entries.set(key, entry);
    return entry;
  }

  private newPage(colour: boolean): AtlasPage | null {
    const list = colour ? this.colourPages : this.pages;
    if (list.length >= this.maxPages) return null;
    const bytes = this.pageSize * this.pageSize * (colour ? 4 : 1);
    const memoryKey = `${this.name}:${colour ? "colour" : "mask"}:${list.length}`;
    if (this.memory && !this.memory.reserve(memoryKey, bytes)) return null;
    const page: AtlasPage = {
      index: list.length,
      colour,
      size: this.pageSize,
      data: new Uint8Array(bytes),
      version: 1,
      generation: 0,
      lastUsed: this.frame,
      shelves: [],
      bottom: 0,
      entries: new Set(),
    };
    list.push(page);
    return page;
  }

  /** Clears the least recently used page not drawn in this frame. */
  private evict(colour: boolean): AtlasPage | null {
    const list = colour ? this.colourPages : this.pages;
    let victim: AtlasPage | null = null;
    for (const page of list)
      if (page.lastUsed < this.frame && (!victim || page.lastUsed < victim.lastUsed)) victim = page;
    if (!victim) return null;
    for (const key of victim.entries) this.entries.delete(key);
    victim.entries.clear();
    victim.shelves = [];
    victim.bottom = 0;
    victim.data.fill(0);
    victim.version++;
    victim.generation++;
    this.stats.evictions++;
    return victim;
  }

  /**
   * Clears every page (keeping their memory). For a frame whose glyphs are spread over every
   * page so that none can be evicted: the caller lays its glyphs out again on empty pages.
   * Everything built on the old pages sees a new generation and rebuilds.
   */
  reset(): void {
    for (const page of [...this.pages, ...this.colourPages]) {
      page.entries.clear();
      page.shelves = [];
      page.bottom = 0;
      page.data.fill(0);
      page.version++;
      page.generation++;
    }
    this.entries.clear();
    this.stats.resets++;
  }

  /** Releases every page's memory. */
  dispose(): void {
    if (this.memory)
      for (const page of [...this.pages, ...this.colourPages])
        this.memory.release(`${this.name}:${page.colour ? "colour" : "mask"}:${page.index}`);
    this.pages.length = 0;
    this.colourPages.length = 0;
    this.entries.clear();
  }
}

/**
 * The subpixel shift a bitmap is made with for a glyph at x: the fraction of x rounded to the
 * nearest of `steps` positions (a whole pixel rounds to 0 and the glyph moves one pixel right:
 * see `bitmapOrigin`).
 */
export function subpixelShift(x: number, steps: number): number {
  const q = Math.round((x - Math.floor(x)) * steps);
  return q === steps ? 0 : q / steps;
}

/** The whole pixel a bitmap made with `subpixelShift(x)` is placed from. */
export function bitmapOrigin(x: number, steps: number): number {
  return Math.round((x - Math.floor(x)) * steps) === steps ? Math.floor(x) + 1 : Math.floor(x);
}

/** Shelf packing: the first shelf of a fitting height with room, else a new shelf. */
function allocate(page: AtlasPage, w: number, h: number): { x: number; y: number } | null {
  for (const shelf of page.shelves)
    if (shelf.height >= h && shelf.height <= h * 1.5 + 4 && shelf.x + w <= page.size) {
      const x = shelf.x;
      shelf.x += w;
      return { x, y: shelf.y };
    }
  const height = Math.ceil(h / 4) * 4;
  if (page.bottom + height > page.size) return null;
  const shelf = { y: page.bottom, height, x: w };
  page.shelves.push(shelf);
  page.bottom += height;
  return { x: 0, y: shelf.y };
}
