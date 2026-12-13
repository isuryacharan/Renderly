// Images as media (decision 0064): the still and animated pictures of a project's image files,
// decoded in the render worker, the export worker and the golden page alike and drawn into a
// layer's target by the sticker pass (sticker-runtime.ts), so a clip of one goes through every
// stage a video clip does.
//
// A project may hold hundreds of photos, so nothing is decoded until it is needed: `prepare`
// (awaited by exact frames and by every export frame) decodes what one frame shows, `want` starts
// what playback reaches next. Each file is decoded once while it is kept; pictures not on screen
// are given back, the least recently used first, past a share of the GPU budget.
//
// - Size: at most MAX_SIDE and MAX_PIXELS (and the GPU's texture size), scaled down once with the
//   browser's high-quality filter; a mipmap chain serves the sizes it is shown at.
// - Colour: converted to sRGB by the file's own profile. Alpha is premultiplied.
// - Orientation: the file's own (EXIF) is applied by the decoder.
// - Animation: the frame shown is the one whose span holds the source time, looping: a function
//   of time alone. Every frame is decoded once to learn its length; frames are kept up to
//   ANIMATION_BYTES and the rest decoded again when they are shown.

import { frameMicros, openAnimation, type ImageDecoderLike } from "@renderly/media";
import * as THREE from "three";
import {
  frameIndexAt,
  isMediaImageKey,
  keptSize,
  MAX_SIDE,
  stickerMicros,
  type ImageUse,
} from "./image-frames";
import type { Size } from "./layout";
import { mipmappedTextureBytes, type MemoryBudget } from "./memory";

/** An image file as the engine is given it: read by the decoder in the worker, never by the page. */
export interface MediaImageData {
  file: Blob;
  /** Its type ("image/png", …), for the decoder. */
  mime: string;
  animated: boolean;
}

/** Bytes of decoded frames one animated image keeps. */
const ANIMATION_BYTES = 128 * 1024 * 1024;
/** The share of the GPU budget images not on screen may hold together with those that are. */
const KEPT_SHARE = 1 / 3;
/** How long after an image did not fit before playback tries to decode it ahead again. */
const RETRY_MS = 2000;

interface Entry {
  key: string;
  data: MediaImageData;
  /** The decode under way or done; null when nothing is held. */
  loading: Promise<void> | null;
  failed: string | null;
  /** When decoding ahead may be tried again after it did not fit. */
  retryAt: number;
  size: Size | null;
  texture: THREE.Texture | null;
  /** Animated: when each frame ends (µs), the frames kept, and the decoder for the others. */
  ends: number[];
  frames: Map<number, ImageBitmap>;
  decoder: ImageDecoderLike | null;
  /** Frames being decoded again for playback. */
  fetching: Set<number>;
  /** The frame the texture holds. */
  shown: number;
  used: number;
  /** Bytes accounted for it, under `account` in the budget. */
  bytes: number;
  account: string;
}

/** What `at` gives: the picture to draw, as a texture with its first row at the top. */
export interface ImagePicture {
  texture: THREE.Texture;
  size: Size;
  /** The animation's frame the texture holds (0 for a still). */
  frame: number;
}

export class MediaImages {
  private readonly entries = new Map<string, Entry>();
  private clock = 0;
  private made = 0;
  /** The images of the frame being drawn: never given back for another. */
  private needed = new Set<string>();
  /** Times a file was decoded from its start (tests). */
  decodes = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    /** Called when a picture has arrived: the frame may change. */
    private readonly onReady?: () => void,
    /** Prefix of its budget entries. */
    private readonly name = "",
  ) {}

  /** The GPU objects are gone (a lost context): every picture is decoded again when needed. */
  reset(): void {
    for (const [key, { data }] of [...this.entries]) {
      this.set(key, null);
      this.set(key, data);
    }
  }

  /** Gives the image draws name by `key`, or takes it away (null). The same file changes nothing. */
  set(key: string, data: MediaImageData | null): void {
    const existing = this.entries.get(key);
    if (existing && data && existing.data.file === data.file) return;
    if (existing) this.release(existing);
    this.entries.delete(key);
    if (data)
      this.entries.set(key, {
        key,
        data,
        loading: null,
        failed: null,
        retryAt: 0,
        size: null,
        texture: null,
        ends: [],
        frames: new Map(),
        decoder: null,
        fetching: new Set(),
        shown: -1,
        used: 0,
        bytes: 0,
        account: `${this.name}image ${++this.made}`,
      });
  }

  /**
   * Resolves once every image `draws` name can be drawn at its time. With `strict` (export) one
   * that cannot be read is an error; otherwise its clip draws nothing.
   */
  async prepare(draws: readonly { sticker?: ImageUse }[], strict = false): Promise<void> {
    const uses = draws.flatMap((d) =>
      d.sticker && isMediaImageKey(d.sticker.key) ? [d.sticker] : [],
    );
    this.needed = new Set(uses.map((u) => u.key));
    for (const { key, time } of uses) {
      const entry = this.entries.get(key);
      if (!entry) {
        if (strict) throw new Error("An image of this project was not given to the export");
        continue;
      }
      // Decoding ahead gives up when there is no room; asked for by a frame, others make room.
      for (let i = 0; i < 3 && !entry.texture && entry.failed === null; i++) await this.load(entry);
      if (entry.failed === null) await this.frameAt(entry, this.indexAt(entry, time));
      if (strict && !entry.texture)
        throw new Error(`An image could not be drawn: ${entry.failed ?? "not enough memory"}`);
    }
  }

  /**
   * Playback shows `now` and reaches `ahead` soon (draws as `prepare` takes them): decodes what is
   * missing, the images on screen first.
   */
  plan(now: readonly ImageUse[], ahead: readonly ImageUse[]): void {
    this.needed = new Set(now.map((u) => u.key));
    for (const { key, time } of [...now, ...ahead]) this.want(key, time);
  }

  /** Starts decoding an image playback is about to show at `time` (and its next frames). */
  want(key: string, time: number): void {
    const entry = this.entries.get(key);
    if (!entry || entry.failed !== null) return;
    if (!entry.texture) {
      if (!entry.loading && (this.needed.has(key) || performance.now() >= entry.retryAt))
        void this.load(entry);
      return;
    }
    if (entry.ends.length < 2) return;
    const index = this.indexAt(entry, time);
    for (let i = 0; i < 3; i++) {
      const next = (index + i) % entry.ends.length;
      if (!entry.frames.has(next)) this.fetchFrame(entry, next);
    }
  }

  /** Whether an image is still on its way (a play waits for it; one that failed does not). */
  pending(key: string): boolean {
    const entry = this.entries.get(key);
    return entry !== undefined && entry.failed === null && entry.texture === null;
  }

  /** The picture of `key` at `time`, or null when it is not here (yet). */
  at(key: string, time: number): ImagePicture | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.used = ++this.clock;
    if (!entry.texture || !entry.size) {
      this.want(key, time);
      return null;
    }
    if (entry.ends.length > 1) {
      const index = this.indexAt(entry, time);
      const bitmap = entry.frames.get(index);
      // A frame that is not here yet: the one on screen stays (exact frames are prepared).
      if (bitmap && index !== entry.shown) {
        entry.texture.image = bitmap;
        entry.texture.needsUpdate = true;
        entry.shown = index;
      } else if (!bitmap && index !== entry.shown) this.fetchFrame(entry, index);
    }
    return { texture: entry.texture, size: entry.size, frame: entry.shown };
  }

  private fetchFrame(entry: Entry, index: number): void {
    if (entry.fetching.has(index)) return;
    entry.fetching.add(index);
    void this.frameAt(entry, index)
      .catch((error: unknown) => console.warn(`Frame ${index} of an image is lost`, error))
      .finally(() => entry.fetching.delete(index));
  }

  private indexAt(entry: Entry, time: number): number {
    return entry.ends.length > 1 ? frameIndexAt(entry.ends, stickerMicros(time), true) : 0;
  }

  private load(entry: Entry): Promise<void> {
    entry.used = ++this.clock;
    entry.loading ??= this.decode(entry).then(
      () => {
        if (this.entries.get(entry.key) !== entry) this.release(entry);
        else if (entry.texture) this.onReady?.();
      },
      (error: unknown) => {
        this.release(entry);
        entry.failed = error instanceof Error ? error.message : String(error);
        console.warn(`Image ${entry.key} could not be decoded`, error);
      },
    );
    return entry.loading;
  }

  private async decode(entry: Entry): Promise<void> {
    this.decodes++;
    const decoder = entry.data.animated
      ? await openAnimation(entry.data.file, entry.data.mime)
      : null;
    if (decoder) {
      entry.decoder = decoder;
      await this.decodeAnimation(entry, decoder);
      return;
    }
    // A still picture (or the first frame, where the browser cannot read an animation).
    let bitmap = await createImageBitmap(entry.data.file, {
      premultiplyAlpha: "premultiply",
      colorSpaceConversion: "default",
      imageOrientation: "from-image",
    });
    try {
      let size = keptSize(bitmap, this.maxSide());
      // Too big for the memory left: half the size, rather than nothing.
      while (!this.reserve(entry, mipmappedTextureBytes(size.width, size.height))) {
        if (!this.needed.has(entry.key) || Math.max(size.width, size.height) < 512) {
          if (this.needed.has(entry.key)) throw new Error("not enough graphics memory");
          entry.loading = null;
          entry.retryAt = performance.now() + RETRY_MS;
          return;
        }
        size = { width: Math.ceil(size.width / 2), height: Math.ceil(size.height / 2) };
      }
      if (size.width !== bitmap.width || size.height !== bitmap.height) {
        const scaled = await createImageBitmap(bitmap, {
          premultiplyAlpha: "premultiply",
          resizeWidth: size.width,
          resizeHeight: size.height,
          resizeQuality: "high",
        });
        bitmap.close();
        bitmap = scaled;
      }
      entry.texture = makeTexture(bitmap);
      entry.size = size;
      entry.shown = 0;
      entry.ends = [1];
      // On the GPU now, so the decoded picture can go.
      this.renderer.initTexture(entry.texture);
    } finally {
      bitmap.close();
    }
  }

  /** Decodes every frame once for its length, keeping the first ones that fit. */
  private async decodeAnimation(entry: Entry, decoder: ImageDecoderLike): Promise<void> {
    const count = decoder.tracks.selectedTrack?.frameCount ?? 1;
    let end = 0;
    let frameBytes = 0;
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      try {
        end += frameMicros(image);
        entry.ends.push(end);
        if (i === 0) {
          const size = keptSize(
            { width: image.displayWidth, height: image.displayHeight },
            this.maxSide(),
          );
          frameBytes = size.width * size.height * 4;
          const held = Math.min(ANIMATION_BYTES, frameBytes * count);
          if (!this.reserve(entry, mipmappedTextureBytes(size.width, size.height) + held))
            throw new Error("not enough graphics memory");
          entry.size = size;
        }
        if (i === 0 || (entry.frames.size + 1) * frameBytes <= ANIMATION_BYTES)
          entry.frames.set(i, await bitmapOf(image, entry.size as Size));
      } finally {
        image.close();
      }
    }
    entry.texture = makeTexture(entry.frames.get(0) as ImageBitmap);
    entry.shown = 0;
    if (entry.frames.size === count) {
      decoder.close();
      entry.decoder = null;
    }
  }

  /** Brings frame `index` of an animated image here (frames past ANIMATION_BYTES come again). */
  private async frameAt(entry: Entry, index: number): Promise<void> {
    const { decoder, size } = entry;
    if (!decoder || !size || entry.frames.has(index)) return;
    try {
      const { image } = await decoder.decode({ frameIndex: index });
      const bitmap = await bitmapOf(image, size).finally(() => image.close());
      if (entry.decoder !== decoder || entry.frames.has(index)) {
        bitmap.close();
        return;
      }
      // The oldest frames make room; not the one the texture may still have to upload.
      const keep = Math.max(4, Math.floor(ANIMATION_BYTES / (size.width * size.height * 4)));
      for (const [i, frame] of entry.frames) {
        if (entry.frames.size < keep) break;
        if (i === entry.shown) continue;
        entry.frames.delete(i);
        frame.close();
      }
      entry.frames.set(index, bitmap);
      this.onReady?.();
    } catch (error) {
      // A decode overtaken by the image being taken away.
      if (entry.decoder === decoder) throw error;
    }
  }

  private maxSide(): number {
    return Math.min(MAX_SIDE, this.renderer.capabilities.maxTextureSize);
  }

  /** Accounts for `bytes` of an image, giving back others that are not on screen to make room. */
  private reserve(entry: Entry, bytes: number): boolean {
    const held = () => [...this.entries.values()].reduce((sum, e) => sum + e.bytes, 0);
    const spare = () =>
      [...this.entries.values()]
        .filter((e) => e !== entry && e.texture && !this.needed.has(e.key))
        .sort((a, b) => a.used - b.used)[0];
    const limit = this.budget.ceiling * KEPT_SHARE;
    for (let old = spare(); old && held() + bytes > limit; old = spare()) this.giveBack(old);
    for (;;) {
      if (
        (this.needed.has(entry.key) || held() + bytes <= limit) &&
        this.budget.reserve(entry.account, bytes)
      ) {
        entry.bytes = bytes;
        return true;
      }
      const old = spare();
      if (!old) return false;
      this.giveBack(old);
    }
  }

  /** Forgets an image's picture; it is decoded again when it is next needed. */
  private giveBack(entry: Entry): void {
    this.release(entry);
    entry.loading = null;
  }

  private release(entry: Entry): void {
    entry.texture?.dispose();
    entry.texture = null;
    entry.size = null;
    entry.decoder?.close();
    entry.decoder = null;
    for (const frame of entry.frames.values()) frame.close();
    entry.frames.clear();
    entry.ends = [];
    entry.shown = -1;
    entry.bytes = 0;
    this.budget.release(entry.account);
  }

  dispose(): void {
    for (const entry of this.entries.values()) this.release(entry);
    this.entries.clear();
  }
}

function bitmapOf(image: VideoFrame, size: Size): Promise<ImageBitmap> {
  const scaled = size.width !== image.displayWidth || size.height !== image.displayHeight;
  return createImageBitmap(image, {
    premultiplyAlpha: "premultiply",
    ...(scaled
      ? { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high" as const }
      : {}),
  });
}

/** A texture of a premultiplied bitmap, its first row at the top (bitmaps are never flipped). */
function makeTexture(bitmap: ImageBitmap): THREE.Texture {
  const texture = new THREE.Texture(bitmap);
  texture.colorSpace = THREE.NoColorSpace;
  texture.flipY = false;
  texture.premultiplyAlpha = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
