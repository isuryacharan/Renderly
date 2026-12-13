// Stickers (S3.10): pictures of pack sticker items, drawn into a layer's target for the compositor,
// in the render worker, the export worker and the golden page alike (preview equals export).
//
// Every sticker is drawn into a 2D canvas of its own size (an OffscreenCanvas, so it works in
// workers) and that canvas is uploaded and fitted into the layer's target like a video frame, with
// its transparency (premultiplied, as the canvas holds it). What the canvas shows is a function of
// the sticker's time only:
// - a still picture: always the same;
// - an animated picture (APNG, GIF, animated WebP): every frame is decoded once, up front, with
//   ImageDecoder (WebCodecs); the frame shown is the one whose span holds the time, looping;
// - a Lottie file: the scene of the checked subset (@renderly/packs lottie.ts) at the frame of that
//   time, drawn with the canvas's paths.
// Decoding is asynchronous: until a sticker is ready it draws nothing; `ready()` resolves once every
// sticker given so far is decoded (export waits for it before its first frame).

import { lottieFrameAt, lottieInfo, lottieScene, type LottieInfo } from "@renderly/packs";
import * as THREE from "three";
import { Pass } from "./gpu";
import { openAnimation } from "@renderly/media";
import { frameIndexAt, isMediaImageKey, stickerMicros } from "./image-frames";
import { fitUvScale, pictureBox, type Fit } from "./layout";
import type { MediaImages } from "./media-images";

export { frameIndexAt, stickerMicros } from "./image-frames";

/** A sticker item as the engine is given it (by the editor, the export snapshot, a test page). */
export interface StickerData {
  /** pack/item@version, as clips name it. */
  key: string;
  kind: "image" | "animated" | "lottie";
  /** The picture file's bytes (a Lottie file's JSON text as UTF-8). */
  bytes: Uint8Array;
  /** The picture's type ("image/png", …), for the decoder. */
  mime: string;
  /** Animated pictures and Lottie files loop; false holds the last frame. */
  loop: boolean;
}

/** The largest side a sticker canvas gets (larger Lottie canvases are drawn scaled down). */
const MAX_SIDE = 2048;

interface Frame {
  bitmap: ImageBitmap;
  /** When the frame ends, in microseconds from the start of the animation. */
  end: number;
}

interface Loaded {
  width: number;
  height: number;
  frames?: Frame[];
  /** Microseconds the animation lasts (animated pictures). */
  total?: number;
  lottie?: { json: unknown; info: LottieInfo; scale: number };
}

interface Entry {
  data: StickerData;
  loading: Promise<void>;
  loaded: Loaded | null;
  canvas: OffscreenCanvas | null;
  texture: THREE.CanvasTexture<OffscreenCanvas> | null;
  /** What the canvas shows now (a frame index or a Lottie frame), so it is drawn only on change. */
  shown: number | null;
}

const FRAGMENT = /* glsl */ `
uniform sampler2D tSticker;
uniform vec2 uScale;     // the fit, about the centre
uniform float uTopFirst; // 1: the texture's first row is the picture's top (an image file's)
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec2 d = 0.5 + (vec2(vUv.x, 1.0 - vUv.y) - 0.5) * uScale;
  if (any(lessThan(d, vec2(0.0))) || any(greaterThan(d, vec2(1.0)))) {
    fragColor = vec4(0.0);
    return;
  }
  // Premultiplied, as the canvas holds it (the texture is uploaded without conversion).
  fragColor = texture(tSticker, vec2(d.x, uTopFirst > 0.5 ? d.y : 1.0 - d.y));
}`;

export class StickerRuntime {
  private readonly entries = new Map<string, Entry>();
  private readonly pass = new Pass(FRAGMENT, {
    tSticker: { value: null },
    uScale: { value: new THREE.Vector2(1, 1) },
    uTopFirst: { value: 0 },
  });
  /** Per layer: what its target last received, so an unchanged sticker is not drawn again. */
  private readonly drawn = new Map<
    number,
    { target: THREE.WebGLRenderTarget; key: string; shown: string }
  >();

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    /** Called when a sticker has been decoded: the picture may change. */
    private readonly onReady?: () => void,
    /** The project's image files (decision 0064), drawn by the same pass under their own keys. */
    private readonly images?: MediaImages,
  ) {}

  /** Something else was drawn into `layer`'s target (a decoded frame): draw its sticker again. */
  forget(layer: number): void {
    this.drawn.delete(layer);
  }

  /** Gives the runtime a sticker clips name by `key`, or takes it away (null). */
  set(key: string, data: StickerData | null): void {
    const existing = this.entries.get(key);
    if (existing && data && existing.data.bytes === data.bytes) return;
    if (existing) this.release(existing);
    this.entries.delete(key);
    for (const [layer, d] of this.drawn) if (d.key === key) this.drawn.delete(layer);
    if (!data) return;
    const entry: Entry = {
      data,
      loading: Promise.resolve(),
      loaded: null,
      canvas: null,
      texture: null,
      shown: null,
    };
    entry.loading = decode(data).then(
      (loaded) => {
        if (this.entries.get(key) !== entry) {
          for (const frame of loaded?.frames ?? []) frame.bitmap.close();
          return;
        }
        entry.loaded = loaded;
        this.onReady?.();
      },
      (error: unknown) => console.warn(`Sticker ${key} could not be decoded`, error),
    );
    this.entries.set(key, entry);
  }

  /** Resolves once every sticker given so far is decoded (or has failed to). */
  async ready(): Promise<void> {
    await Promise.all([...this.entries.values()].map((e) => e.loading));
  }

  /** Whether a sticker is ready to draw. */
  has(key: string): boolean {
    return this.entries.get(key)?.loaded != null;
  }

  /**
   * Draws sticker `key` at its time `time` (flicks) into `target`, fitted, with its transparency.
   * Returns the share of the target its picture covers, or null when the sticker is not ready.
   * An image file takes the clip's `fit`; a sticker is always shown whole.
   */
  draw(
    layer: number,
    key: string,
    time: number,
    target: THREE.WebGLRenderTarget,
    fit: Fit = "fit",
  ): [number, number] | null {
    if (isMediaImageKey(key)) {
      const picture = this.images?.at(key, time);
      if (!picture) return null;
      const { texture, size, frame } = picture;
      return this.paintInto(
        layer,
        key,
        `${texture.id}:${frame}:${fit}`,
        target,
        texture,
        size,
        fit,
      );
    }
    const entry = this.entries.get(key);
    const loaded = entry?.loaded;
    if (!entry || !loaded) return null;
    const shown = this.paint(entry, loaded, time);
    const texture = entry.texture as THREE.CanvasTexture<OffscreenCanvas>;
    return this.paintInto(layer, key, String(shown), target, texture, loaded, "fit");
  }

  /** Draws a picture into a layer's target, unless that is what the target holds already. */
  private paintInto(
    layer: number,
    key: string,
    shown: string,
    target: THREE.WebGLRenderTarget,
    texture: THREE.Texture,
    size: { width: number; height: number },
    fit: Fit,
  ): [number, number] {
    const scale = fitUvScale(size, { width: target.width, height: target.height }, fit);
    const last = this.drawn.get(layer);
    if (last && last.target === target && last.key === key && last.shown === shown)
      return pictureBox(scale);
    const u = this.pass.uniforms;
    (u["tSticker"] as THREE.IUniform).value = texture;
    (u["uScale"]?.value as THREE.Vector2).set(scale[0], scale[1]);
    (u["uTopFirst"] as THREE.IUniform).value = isMediaImageKey(key) ? 1 : 0;
    this.pass.run(this.renderer, target);
    this.drawn.set(layer, { target, key, shown });
    return pictureBox(scale);
  }

  /** Brings the entry's canvas to `time`; returns what it shows (a frame index or Lottie frame). */
  private paint(entry: Entry, loaded: Loaded, time: number): number {
    const { data } = entry;
    let shown = 0;
    if (loaded.frames && loaded.frames.length > 1)
      shown = frameIndexAt(
        loaded.frames.map((f) => f.end),
        stickerMicros(time),
        data.loop,
      );
    else if (loaded.lottie)
      shown = lottieFrameAt(loaded.lottie.info, time / 705_600_000, data.loop);
    if (entry.canvas && entry.shown === shown) return shown;
    if (!entry.canvas) {
      entry.canvas = new OffscreenCanvas(loaded.width, loaded.height);
      const texture = new THREE.CanvasTexture(entry.canvas);
      texture.colorSpace = THREE.NoColorSpace;
      texture.premultiplyAlpha = true;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = true;
      entry.texture = texture;
    }
    const g = entry.canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, loaded.width, loaded.height);
    if (loaded.frames) {
      const frame = loaded.frames[shown];
      if (frame) g.drawImage(frame.bitmap, 0, 0, loaded.width, loaded.height);
    } else if (loaded.lottie) drawLottie(g, loaded.lottie.json, shown, loaded.lottie.scale);
    entry.shown = shown;
    (entry.texture as THREE.CanvasTexture<OffscreenCanvas>).needsUpdate = true;
    return shown;
  }

  private release(entry: Entry): void {
    for (const frame of entry.loaded?.frames ?? []) frame.bitmap.close();
    entry.texture?.dispose();
    entry.loaded = null;
  }

  dispose(): void {
    for (const entry of this.entries.values()) this.release(entry);
    this.entries.clear();
    this.drawn.clear();
    this.pass.dispose();
  }
}

/** Draws a Lottie file's scene at `frame` into a 2D canvas, scaled by `scale`. */
export function drawLottie(
  g: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  json: unknown,
  frame: number,
  scale: number,
): void {
  const scene = lottieScene(json, frame);
  const css = ([r, gr, b, a]: readonly number[]) =>
    `rgba(${Math.round((r ?? 0) * 255)}, ${Math.round((gr ?? 0) * 255)}, ${Math.round((b ?? 0) * 255)}, ${a ?? 1})`;
  for (const draw of scene.draws) {
    const [a, b, c, d, e, f] = draw.matrix;
    g.setTransform(a * scale, b * scale, c * scale, d * scale, e * scale, f * scale);
    const path = new Path2D();
    for (const commands of draw.paths)
      for (let i = 0; i < commands.length;) {
        const op = commands[i++];
        const n = (k: number) => commands[i + k] as number;
        if (op === 0) {
          path.moveTo(n(0), n(1));
          i += 2;
        } else if (op === 1) {
          path.bezierCurveTo(n(0), n(1), n(2), n(3), n(4), n(5));
          i += 6;
        } else path.closePath();
      }
    if (draw.fill) {
      g.fillStyle = css(draw.fill.color);
      g.fill(path, draw.fill.rule);
    }
    if (draw.stroke) {
      g.strokeStyle = css(draw.stroke.color);
      g.lineWidth = draw.stroke.width;
      g.lineCap = draw.stroke.cap;
      g.lineJoin = draw.stroke.join;
      g.miterLimit = draw.stroke.miterLimit;
      g.stroke(path);
    }
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
}

/** Decodes a sticker's picture: every frame of an animated one, or the Lottie file. */
async function decode(data: StickerData): Promise<Loaded> {
  if (data.kind === "lottie") {
    const json: unknown = JSON.parse(new TextDecoder().decode(data.bytes));
    const info = lottieInfo(json);
    const scale = Math.min(1, MAX_SIDE / Math.max(info.width, info.height));
    return {
      width: Math.max(1, Math.round(info.width * scale)),
      height: Math.max(1, Math.round(info.height * scale)),
      lottie: { json, info, scale },
    };
  }
  const decoder =
    data.kind === "animated"
      ? await openAnimation(new Blob([data.bytes as BlobPart]), data.mime)
      : null;
  if (decoder) {
    try {
      const count = decoder.tracks.selectedTrack?.frameCount ?? 1;
      const frames: Frame[] = [];
      let end = 0;
      for (let i = 0; i < count; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        // A frame with no duration lasts a tenth of a second (as browsers show such pictures).
        end += image.duration && image.duration > 0 ? image.duration : 100_000;
        const bitmap = await createImageBitmap(image, {
          premultiplyAlpha: "premultiply",
          colorSpaceConversion: "none",
        });
        image.close();
        frames.push({ bitmap, end });
      }
      const first = frames[0]?.bitmap;
      if (!first) throw new Error("no frames");
      return { width: first.width, height: first.height, frames, total: end };
    } finally {
      decoder.close();
    }
  }
  // A still picture (or an animated one where the browser has no ImageDecoder: its first frame).
  const bitmap = await createImageBitmap(new Blob([data.bytes as BlobPart], { type: data.mime }), {
    premultiplyAlpha: "premultiply",
    colorSpaceConversion: "none",
  });
  return { width: bitmap.width, height: bitmap.height, frames: [{ bitmap, end: 1 }], total: 1 };
}

/** The picture type of a sticker file, from its name. */
export function stickerMime(path: string, kind: StickerData["kind"]): string {
  if (kind === "lottie") return "application/json";
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "gif") return "image/gif";
  if (extension === "webp") return "image/webp";
  return "image/png";
}
