// Picture backgrounds (schema version 18): a still picture from the project's images/ folder,
// magnified to cover the frame and drawn behind every clip, in the render worker, the export
// worker and the golden page alike (preview equals export).
//
// The picture's file is given as bytes and decoded here once (createImageBitmap, so it works in
// workers) into 8-bit straight RGBA, rows top first, at most MAX_SIDE on its longer side. It is
// uploaded as it is (no colour conversion, no premultiplying) and sampled with linear filtering:
// the frame's point (u, v) reads the picture at 0.5 + (u - 0.5, v - 0.5) × `coverScale`, and the
// colour goes over the background colour by its alpha. The CPU reference (reference.ts) does the
// same with `sampleBilinear` over the same pixels.

import * as THREE from "three";
import type { Size } from "./layout";
import type { MemoryBudget } from "./memory";

/** A background picture as the engine is given it (by the editor, the export snapshot, a test). */
export interface BackgroundImageData {
  /** Its path in the project folder (images/<name>), as the background names it. */
  file: string;
  /** The file's bytes. */
  bytes: Uint8Array;
  /** Its type ("image/png", …), for the decoder. */
  mime: string;
}

/** A decoded picture: 8-bit straight RGBA, rows top first. */
export interface DecodedPicture {
  width: number;
  height: number;
  pixels: Uint8Array;
}

/** The longer side a background picture keeps (larger ones are scaled down once, on decode). */
export const MAX_SIDE = 4096;

/** The picture types a background may be. */
export const BACKGROUND_IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
};

/** The type of a picture from its file name, or null when it is not one a background takes. */
export function backgroundImageMime(name: string): string | null {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return (extension && BACKGROUND_IMAGE_TYPES[extension]) || null;
}

/**
 * How much of the picture one frame coordinate spans, about the centre, so that the picture
 * covers the frame (magnified until both sides fill it; the rest is cut off evenly).
 */
export function coverScale(frame: Size, picture: Size): [number, number] {
  const zoom = Math.max(frame.width / picture.width, frame.height / picture.height);
  return [frame.width / (picture.width * zoom), frame.height / (picture.height * zoom)];
}

/** Decodes a picture's bytes into straight RGBA (first frame only), scaled to MAX_SIDE. */
export async function decodeBackgroundImage(data: BackgroundImageData): Promise<DecodedPicture> {
  const bitmap = await createImageBitmap(new Blob([data.bytes as BlobPart], { type: data.mime }), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) throw new Error("No 2D canvas to decode the background picture");
    g.drawImage(bitmap, 0, 0, width, height);
    const pixels = g.getImageData(0, 0, width, height).data;
    return {
      width,
      height,
      pixels: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.length),
    };
  } finally {
    bitmap.close();
  }
}

interface Entry {
  data: BackgroundImageData;
  loading: Promise<void>;
  texture: THREE.DataTexture | null;
  size: Size | null;
}

/** The background pictures a compositor has been given, decoded and uploaded once each. */
export class BackgroundImages {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly budget: MemoryBudget,
    private readonly name: string,
    /** Called when a picture has been decoded: the frame may change. */
    private readonly onReady?: () => void,
    /** Uploads a new picture's texture to the GPU at once, outside any frame's drawing. */
    private readonly upload?: (texture: THREE.Texture) => void,
  ) {}

  /** Gives a picture by its file, or takes it away (null). The same bytes again change nothing. */
  set(file: string, data: BackgroundImageData | null): void {
    const existing = this.entries.get(file);
    if (data && existing && existing.data.bytes === data.bytes) return;
    if (existing) this.release(file, existing);
    if (!data) return;
    const entry: Entry = { data, loading: Promise.resolve(), texture: null, size: null };
    entry.loading = decodeBackgroundImage(data).then(
      (picture) => {
        if (this.entries.get(file) !== entry) return;
        const bytes = picture.width * picture.height * 4;
        if (!this.budget.reserve(this.key(file), bytes)) return;
        const texture = new THREE.DataTexture(
          picture.pixels,
          picture.width,
          picture.height,
          THREE.RGBAFormat,
          THREE.UnsignedByteType,
        );
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.wrapS = THREE.ClampToEdgeWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.generateMipmaps = false;
        texture.flipY = false;
        texture.colorSpace = THREE.NoColorSpace;
        texture.needsUpdate = true;
        entry.texture = texture;
        entry.size = { width: picture.width, height: picture.height };
        this.upload?.(texture);
        this.onReady?.();
      },
      () => {
        // A picture that cannot be decoded draws as the background colour.
      },
    );
    this.entries.set(file, entry);
  }

  /** The uploaded picture of `file` and its size, once decoded. */
  get(file: string): { texture: THREE.DataTexture; size: Size } | null {
    const entry = this.entries.get(file);
    return entry?.texture && entry.size ? { texture: entry.texture, size: entry.size } : null;
  }

  /** Resolves once every picture given so far is decoded (export waits for it). */
  async ready(): Promise<void> {
    await Promise.all([...this.entries.values()].map((e) => e.loading));
  }

  private key(file: string): string {
    return `${this.name}background ${file}`;
  }

  private release(file: string, entry: Entry): void {
    entry.texture?.dispose();
    if (entry.texture) this.budget.release(this.key(file));
    this.entries.delete(file);
  }

  dispose(): void {
    for (const [file, entry] of [...this.entries]) this.release(file, entry);
  }
}
