// Small helpers for full-screen shader passes. Colour is kept in display space: textures and
// targets use NoColorSpace so three.js never converts anything behind our back. Working targets
// are half-float so later effects can hold values above 1.

import * as THREE from "three";

const VERTEX = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** The vertex shader of pack passes: they read their texture coordinate as `v_uv`. */
export const PASS_VERTEX = `#version 300 es
in vec3 position;
out vec2 v_uv;
void main() {
  v_uv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const withoutVersion = (source: string) => source.replace(/^#version[^\n]*\n/, "");

/** One triangle that covers the whole viewport. */
const fullScreen = new THREE.BufferGeometry();
fullScreen.setAttribute(
  "position",
  new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
);
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

/** A fragment shader (GLSL ES 3.00) drawn over a whole target. */
export class Pass {
  readonly material: THREE.RawShaderMaterial;
  private readonly scene = new THREE.Scene();

  /**
   * `premultiplied`: blend over the target with premultiplied alpha instead of replacing it.
   * `add`: add to the target (a sum of pictures, each weighted by its own shader).
   * `complete`: `fragment` is a whole shader with its own version line (a pack pass, assembled by
   * the pack runtime), drawn with PASS_VERTEX.
   */
  constructor(
    fragment: string,
    uniforms: Record<string, THREE.IUniform>,
    options: { premultiplied?: boolean; add?: boolean; complete?: boolean } = {},
  ) {
    this.material = new THREE.RawShaderMaterial({
      ...(options.complete
        ? {
            // three.js writes the version line itself, above its own defines.
            glslVersion: THREE.GLSL3,
            vertexShader: withoutVersion(PASS_VERTEX),
            fragmentShader: withoutVersion(fragment),
          }
        : {
            glslVersion: THREE.GLSL3,
            vertexShader: `precision highp float;\n${VERTEX}`,
            fragmentShader: `precision highp float;\nprecision highp int;\n${fragment}`,
          }),
      uniforms,
      depthTest: false,
      depthWrite: false,
      ...(options.premultiplied
        ? {
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
            blendSrcAlpha: THREE.OneFactor,
            blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
            transparent: true,
          }
        : options.add
          ? {
              blending: THREE.CustomBlending,
              blendSrc: THREE.OneFactor,
              blendDst: THREE.OneFactor,
              blendSrcAlpha: THREE.OneFactor,
              blendDstAlpha: THREE.OneFactor,
              transparent: true,
            }
          : { blending: THREE.NoBlending }),
    });
    const mesh = new THREE.Mesh(fullScreen, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  get uniforms(): Record<string, THREE.IUniform> {
    return this.material.uniforms;
  }

  run(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null): void {
    renderer.setRenderTarget(target);
    renderer.render(this.scene, camera);
  }

  dispose(): void {
    this.material.dispose();
  }
}

/** A half-float render target, or 8-bit with `eightBit` (for caches that only store pictures). */
export function makeTarget(
  width: number,
  height: number,
  eightBit = false,
): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: eightBit ? THREE.UnsignedByteType : THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    generateMipmaps: false,
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  return target;
}

/** A rectangle of a target in pixels from its top-left, y down: x0, y0, x1, y1. */
export type PixelRect = readonly [number, number, number, number];

/** `rect` grown by `by` pixels on every side. */
export const growRect = (rect: PixelRect, by: number): PixelRect => [
  rect[0] - by,
  rect[1] - by,
  rect[2] + by,
  rect[3] + by,
];

/** The smallest rectangle holding both (null stands for nothing). */
export const unionRect = (a: PixelRect | null, b: PixelRect | null): PixelRect | null =>
  !a
    ? b
    : !b
      ? a
      : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** `rect` scaled by `sx`, `sy` (from one target's pixels to another's). */
export const scaleRect = (rect: PixelRect, sx: number, sy: number): PixelRect => [
  rect[0] * sx,
  rect[1] * sy,
  rect[2] * sx,
  rect[3] * sy,
];

/**
 * Runs `draw` with drawing into `target` limited to `rect` (whole pixels holding it, inside the
 * target); `rect` null draws the whole target. False, and nothing run, when the rectangle holds no
 * pixel of the target. Clears are limited too. three.js takes a target's scissor when it is made
 * current, so the target is made current again afterwards to turn the limit off.
 */
export function withinRect(
  renderer: THREE.WebGLRenderer,
  target: THREE.WebGLRenderTarget,
  rect: PixelRect | null,
  draw: () => void,
): boolean {
  if (!rect) {
    draw();
    return true;
  }
  const x0 = Math.max(0, Math.floor(rect[0]));
  const y0 = Math.max(0, Math.floor(rect[1]));
  const x1 = Math.min(target.width, Math.ceil(rect[2]));
  const y1 = Math.min(target.height, Math.ceil(rect[3]));
  if (x1 <= x0 || y1 <= y0) return false;
  target.scissor.set(x0, target.height - y1, x1 - x0, y1 - y0);
  target.scissorTest = true;
  try {
    draw();
  } finally {
    target.scissorTest = false;
    renderer.setRenderTarget(target);
  }
  return true;
}
