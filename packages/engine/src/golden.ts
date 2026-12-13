// Golden frames on the GPU: test pictures loaded straight into the real compositor's layer targets
// (no video decoding), composited with the real shader, read back as 8-bit RGBA (rows bottom
// first). `pnpm test:golden` compares the result with the CPU reference (reference.ts).

import type { BackgroundSettings } from "@renderly/core";
import * as THREE from "three";
import { Compositor, type LayerDraw, type PackItemData } from "./compositor";
import { Pass } from "./gpu";
import { MemoryBudget } from "./memory";
import { Presenter } from "./present";
import type { Image, ReferenceLayer } from "./reference";
import type { MediaImageData } from "./media-images";
import type { StickerData } from "./sticker-runtime";
import type { BackgroundImageData } from "./background-image";
import { textMaskDraw } from "./mask-text";
import type { TextFontData, TextItemData } from "./text-layouts";

const COPY = /* glsl */ `
uniform sampler2D tImage;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(tImage, vUv);
}`;

export interface GoldenOptions {
  /** Pack effects the layers use. */
  effects?: readonly PackItemData[];
  /** Effects that cannot run (each once), as the editor would show them. */
  onEffectError?: (key: string, message: string) => void;
  /** Sticker items the layers name (S3.10); `renderGoldenReady` waits until they are decoded. */
  stickers?: readonly StickerData[];
  /** Image files the layers name as stickers, by their key (decision 0064). */
  images?: Readonly<Record<string, MediaImageData>>;
  /** Fonts text layers use (S4.3); `renderGoldenReady` waits until their texts can be drawn. */
  fonts?: readonly TextFontData[];
  /** Text-related pack items texts name (S4.5, S4.8), by pack/item@version. */
  textItems?: Readonly<Record<string, TextItemData>>;
  /** Pictures of picture backgrounds (version 18); `renderGoldenReady` waits for them. */
  backgroundImages?: readonly BackgroundImageData[];
}

/** Renders `layers` (bottom first) over `background` at `width` × `height` with the compositor. */
export function renderGolden(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  width: number,
  height: number,
  layers: readonly ReferenceLayer[],
  background?: BackgroundSettings,
  options: GoldenOptions = {},
): Uint8Array {
  return renderGoldenFrames(canvas, width, height, [layers], background, options)[0] as Uint8Array;
}

/**
 * Renders several frames in turn with one compositor, as playback does (the determinism check:
 * the last of them must equal the same frame rendered on its own).
 */
export function renderGoldenFrames(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  width: number,
  height: number,
  frames: readonly (readonly ReferenceLayer[])[],
  background?: BackgroundSettings,
  options: GoldenOptions = {},
): Uint8Array[] {
  const still = new StillRenderer(canvas, width, height, options);
  try {
    if (background) still.compositor.setBackground(background);
    return frames.map((layers) => still.render(layers));
  } finally {
    still.dispose();
  }
}

/**
 * The compositor on its own canvas, for pictures that are not video: golden frames, and the
 * effects library's thumbnails (S3.4), which run an item over a fixed sample picture. One
 * renderer for many pictures; give it items as they come.
 */
export class StillRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly compositor: Compositor;
  private readonly copy = new Pass(COPY, { tImage: { value: null } });
  /** Pictures kept uploaded (`keep`): drawn again each frame without another upload. */
  private readonly kept = new Map<Image, THREE.DataTexture>();
  private presenter: Presenter | null = null;

  constructor(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    width: number,
    height: number,
    options: GoldenOptions = {},
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
    this.renderer.setPixelRatio(1);
    this.renderer.autoClear = false;
    this.compositor = new Compositor(
      this.renderer,
      new MemoryBudget(Infinity),
      "",
      options.onEffectError,
    );
    this.compositor.resize({ width, height });
    for (const item of options.effects ?? []) this.setItem(item);
    for (const sticker of options.stickers ?? []) this.compositor.setSticker(sticker.key, sticker);
    for (const [key, image] of Object.entries(options.images ?? {}))
      this.compositor.images.set(key, image);
    if (options.fonts) this.compositor.setTextFonts(options.fonts);
    for (const [key, item] of Object.entries(options.textItems ?? {}))
      this.compositor.setTextItem(key, item);
    for (const image of options.backgroundImages ?? [])
      this.compositor.setBackgroundImage(image.file, image);
    this.size = { width, height };
  }

  private readonly size: { width: number; height: number };

  /** Resolves once every sticker and effect image given so far is decoded. */
  async ready(frames: readonly (readonly ReferenceLayer[])[] = []): Promise<void> {
    const texts = frames.flatMap((layers) =>
      layers.flatMap((l) => {
        const own = l.text ? [{ text: l.text.text, time: l.text.time }] : [];
        // A text mask's words (version 18).
        const words =
          l.transform.mask &&
          textMaskDraw(l.transform.mask, l.transform, l.box ?? [1, 1], this.size);
        return words ? [...own, { text: words.text, time: 0 }] : own;
      }),
    );
    await Promise.all([
      this.compositor.stickersReady(),
      this.compositor.effectsReady(),
      this.compositor.textReady(texts),
      this.compositor.backgroundReady(),
      this.compositor.images.prepare(frames.flat(), true),
    ]);
  }

  setItem(item: PackItemData): void {
    this.compositor.setEffectItem(`${item.pack}/${item.item.id}@${item.version}`, item);
  }

  /** Composites `layers` (bottom first); 8-bit RGBA, rows bottom first. */
  render(layers: readonly ReferenceLayer[]): Uint8Array {
    return finish(this.compositor, this.upload(layers));
  }

  /** Loads `layers`' pictures and returns the frame's draws, for compositing again and again. */
  upload(layers: readonly ReferenceLayer[]): LayerDraw[] {
    return uploadFrame(this.renderer, this.compositor, this.copy, layers, this.kept);
  }

  /**
   * The same, after asking an asynchronous script sandbox (S3.9's worker prototype) for what the
   * frame needs; with QuickJS it is `render`.
   */
  async renderPrepared(layers: readonly ReferenceLayer[]): Promise<Uint8Array> {
    const draws = this.upload(layers);
    await this.compositor.prepare(draws);
    return finish(this.compositor, draws);
  }

  /**
   * Composites `layers` and draws the result over the whole canvas (Pack Studio's sample view):
   * the same composite as `render`, shown instead of read back.
   */
  show(layers: readonly ReferenceLayer[]): void {
    this.compositor.composite(this.upload(layers));
    const texture = this.compositor.texture;
    if (!texture) return;
    this.presenter ??= new Presenter(this.renderer);
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.presenter.present(texture, { x: 0, y: 0, width: size.x, height: size.y });
  }

  /** Keeps `image` uploaded from now on (a picture drawn every frame), until `dispose`. */
  keep(image: Image): void {
    if (!this.kept.has(image)) this.kept.set(image, uploadTexture(image));
  }

  dispose(): void {
    for (const texture of this.kept.values()) texture.dispose();
    this.kept.clear();
    this.presenter?.dispose();
    this.copy.dispose();
    this.compositor.dispose();
    this.renderer.dispose();
    // Give the GPU context back now rather than when it is collected: a page has only so many.
    if (!this.renderer.getContext().isContextLost()) this.renderer.forceContextLoss();
  }
}

/**
 * `renderGoldenFrames` for layers with stickers (S3.10): waits until the stickers are decoded,
 * then renders the frames in turn with one compositor.
 */
export async function renderGoldenReady(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  width: number,
  height: number,
  frames: readonly (readonly ReferenceLayer[])[],
  background?: BackgroundSettings,
  options: GoldenOptions = {},
): Promise<Uint8Array[]> {
  const still = new StillRenderer(canvas, width, height, options);
  try {
    if (background) still.compositor.setBackground(background);
    await still.ready(frames);
    return frames.map((layers) => still.render(layers));
  } finally {
    still.dispose();
  }
}

/** A transition's incoming clip goes on layer PIECES + i, out of the way of the real layers. */
/** Where track mattes' sources are uploaded (S7.5), eight layers per clip. */
const MATTES = 2000;
const PIECES = 1000;

/** A picture as a float texture, its rows flipped into GL's bottom-first order. */
function uploadTexture(image: Image): THREE.DataTexture {
  const rows = new Float32Array(image.data.length);
  const stride = image.width * 4;
  for (let y = 0; y < image.height; y++)
    rows.set(image.data.subarray(y * stride, (y + 1) * stride), (image.height - 1 - y) * stride);
  const texture = new THREE.DataTexture(
    rows,
    image.width,
    image.height,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function finish(compositor: Compositor, draws: LayerDraw[]): Uint8Array {
  compositor.composite(draws);
  const pixels = compositor.readPixels();
  if (!pixels) throw new Error("Nothing composited");
  return pixels;
}

/** Loads the layers' pictures into the compositor and returns the frame's draws. */
function uploadFrame(
  renderer: THREE.WebGLRenderer,
  compositor: Compositor,
  copy: Pass,
  layers: readonly ReferenceLayer[],
  kept: ReadonlyMap<Image, THREE.DataTexture>,
): LayerDraw[] {
  const upload = (
    layer: number,
    { image, box, adjustment, lut, transform, sticker, generator, text, shape }: ReferenceLayer,
  ): void => {
    if (lut && transform.lut) compositor.setLut(transform.lut, lut);
    // A sticker's or a generator's picture, a text and a shape are drawn by the compositor itself.
    if (adjustment || sticker || generator || text || shape) return;
    // Also says that the picture is another one (its person matte is worked out again).
    compositor.setPictureBox(layer, box ?? [1, 1]);
    const target = compositor.layerTarget(layer);
    if (!target) throw new Error("No layer target");
    // GL rows go bottom first: the picture's rows are flipped on the way in.
    const held = kept.get(image);
    const texture = held ?? uploadTexture(image);
    (copy.uniforms["tImage"] as THREE.IUniform).value = texture;
    copy.run(renderer, target);
    if (!held) texture.dispose();
  };
  const draw = (
    layer: number,
    {
      transform,
      adjustment,
      seed,
      clipTime,
      sticker,
      generator,
      text,
      shape,
      motion,
    }: ReferenceLayer,
  ) => ({
    layer,
    transform,
    ...(motion ? { motion } : {}),
    ...(adjustment ? { adjustment } : {}),
    ...(sticker ? { sticker } : {}),
    ...(generator ? { generator } : {}),
    ...(text ? { text: { text: text.text, time: text.time } } : {}),
    ...(shape ? { shape: { shape: shape.shape, time: shape.time } } : {}),
    ...(seed === undefined ? {} : { seed }),
    ...(clipTime === undefined ? {} : { clipTime }),
  });
  // A track matte's source (S7.5) gets a layer of its own, as the editor's timeline gives it, and
  // its draw goes with the clip it mattes (timeline.ts `withMattes`); an isolated compound's
  // matte goes with its group draw.
  let slots = MATTES;
  const withMatte = (own: LayerDraw, l: ReferenceLayer): LayerDraw => {
    if (!l.matte) return own;
    const slot = slots;
    slots += 8;
    // An offline source has no picture: the compositor leaves the clip unmatted.
    if (!l.matte.offline) upload(slot, l.matte.source);
    return {
      ...own,
      matte: {
        source: withMatte(draw(slot, l.matte.source), l.matte.source),
        channel: l.matte.channel,
        invert: l.matte.invert,
      },
    };
  };
  // Compounds drawn isolated (S7.2) hold their members: every drawing layer gets its own number.
  let next = 0;
  const build = (list: readonly ReferenceLayer[]): LayerDraw[] =>
    list.map((l) => {
      if (l.group) {
        const members = build(l.group.layers);
        return withMatte(
          {
            ...draw(members[0]?.layer ?? next, l),
            group: { box: l.box ?? [1, 1], depth: l.group.depth, members },
          },
          l,
        );
      }
      const layer = next++;
      upload(layer, l);
      if (l.transition) upload(PIECES + layer, l.transition.to);
      const tr = l.transition;
      if (l.matte) return withMatte(draw(layer, l), l);
      if (!tr || l.adjustment) return draw(layer, l);
      return {
        ...draw(layer, l),
        transition: {
          from: draw(layer, l),
          to: draw(PIECES + layer, tr.to),
          pair: tr.pair,
          t: tr.t,
        },
      };
    });
  return build(layers);
}
