// Golden frames on the GPU: test pictures loaded straight into the real compositor's layer targets
// (no video decoding), composited with the real shader, read back as 8-bit RGBA (rows bottom
// first). `pnpm test:golden` compares the result with the CPU reference (reference.ts).

import type { BackgroundSettings } from "@renderly/core";
import * as THREE from "three";
import { Compositor } from "./compositor";
import { effectDataKey, type EffectItemData } from "./effect-program";
import { Pass } from "./gpu";
import { MemoryBudget } from "./memory";
import type { ReferenceLayer } from "./reference";

const COPY = /* glsl */ `
uniform sampler2D tImage;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(tImage, vUv);
}`;

export interface GoldenOptions {
  /** Pack effects the layers use. */
  effects?: readonly EffectItemData[];
  /** Effects that cannot run (each once), as the editor would show them. */
  onEffectError?: (key: string, message: string) => void;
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
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
  renderer.setPixelRatio(1);
  renderer.autoClear = false;
  const compositor = new Compositor(
    renderer,
    new MemoryBudget(Infinity),
    "",
    options.onEffectError,
  );
  const copy = new Pass(COPY, { tImage: { value: null } });
  try {
    compositor.resize({ width, height });
    if (background) compositor.setBackground(background);
    for (const item of options.effects ?? []) compositor.setEffectItem(effectDataKey(item), item);
    return frames.map((layers) => drawFrame(renderer, compositor, copy, layers));
  } finally {
    copy.dispose();
    compositor.dispose();
    renderer.dispose();
  }
}

/** A transition's incoming clip goes on layer PIECES + i, out of the way of the real layers. */
const PIECES = 1000;

function drawFrame(
  renderer: THREE.WebGLRenderer,
  compositor: Compositor,
  copy: Pass,
  layers: readonly ReferenceLayer[],
): Uint8Array {
  const upload = (
    layer: number,
    { image, box, adjustment, lut, transform }: ReferenceLayer,
  ): void => {
    if (lut && transform.lut) compositor.setLut(transform.lut, lut);
    if (adjustment) return;
    if (box) compositor.setPictureBox(layer, box);
    const target = compositor.layerTarget(layer);
    if (!target) throw new Error("No layer target");
    // GL rows go bottom first: flip the picture's rows on the way in.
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
    (copy.uniforms["tImage"] as THREE.IUniform).value = texture;
    copy.run(renderer, target);
    texture.dispose();
  };
  const draw = (layer: number, { transform, adjustment, seed, clipTime }: ReferenceLayer) => ({
    layer,
    transform,
    ...(adjustment ? { adjustment } : {}),
    ...(seed === undefined ? {} : { seed }),
    ...(clipTime === undefined ? {} : { clipTime }),
  });
  layers.forEach((l, layer) => {
    upload(layer, l);
    if (l.transition) upload(PIECES + layer, l.transition.to);
  });
  compositor.composite(
    layers.map((l, layer) => {
      const tr = l.transition;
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
    }),
  );
  const pixels = compositor.readPixels();
  if (!pixels) throw new Error("Nothing composited");
  return pixels;
}
