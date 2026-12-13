// Optical flow on the GPU (S9.5, decision 0052): where each part of one picture went in the next,
// both ways, measured by a pyramid of Lucas-Kanade steps (Lucas and Kanade 1981; Bouguet's
// pyramidal form). Ported from the owner's proof of concept and extended: both directions in one
// pass, a median after each level, smoothing that stops at picture edges, a check of one direction
// against the other, and a test for cuts.
//
// It measures on a small grid (`flowGrid`: at most 480 cells on the long side, laid over the
// picture, not the bars round it), so it costs the same for any footage and preview size and the
// preview measures the same motion as export. Every result is a pure function of the two pictures.
//
// Targets, all half-float: per level the pair's luma (A in red, B in green) and tint (blue, alpha), and the luma's gradients;
// flow as (A to B) in xy and (B to A) in zw, in cells of its level; `trust`, how far each
// direction is to be believed (1 to 0); and `cut`, one pixel, 1 when the pictures are of
// different scenes.

import * as THREE from "three";
import { makeTarget, Pass } from "./gpu";
import { halfFloatTargetBytes } from "./memory";

/** The long side of the grid flow is measured on. */
export const FLOW_LONG_SIDE = 480;
/** Pyramid levels: each halves the grid. */
export const FLOW_LEVELS = 5;
const ITERATIONS = 3;

/** The measuring grid for a picture `width` × `height`: never finer than the picture. */
export function flowGrid(width: number, height: number): { width: number; height: number } {
  const k = Math.min(1, FLOW_LONG_SIDE / Math.max(width, height));
  return {
    width: Math.max(16, Math.round(width * k)),
    height: Math.max(16, Math.round(height * k)),
  };
}

const levelsOf = (grid: { width: number; height: number }) => {
  const sizes = [grid];
  while (sizes.length < FLOW_LEVELS) {
    const last = sizes[sizes.length - 1] as typeof grid;
    if (Math.min(last.width, last.height) < 16) break;
    sizes.push({ width: Math.ceil(last.width / 2), height: Math.ceil(last.height / 2) });
  }
  return sizes;
};

/** Bytes the targets of one pair's flow take. */
export function flowBytes(grid: { width: number; height: number }): number {
  // Per level: luma, gradients and two flows; on the finest also the trust and one pixel.
  return (
    levelsOf(grid).reduce((n, s) => n + 4 * halfFloatTargetBytes(s.width, s.height), 0) +
    halfFloatTargetBytes(grid.width, grid.height) +
    8
  );
}

/** A picture's place in its texture: `share` of it, centred (the bars are outside). */
const IN_BOX = /* glsl */ `
vec2 inBox(vec2 uv, vec2 share) { return 0.5 + (uv - 0.5) * share; }`;

const LUMA = /* glsl */ `
uniform sampler2D tA;
uniform sampler2D tB;
uniform vec2 uShare;
uniform vec2 uGrid;
in vec2 vUv;
out vec4 fragColor;
${IN_BOX}
const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
// Brightness, and half of red less blue: enough to tell two scenes of like brightness apart.
vec2 tone(vec3 c) { return vec2(dot(c, Y), 0.5 * (c.r - c.b)); }
void main() {
  // Sixteen bilinear taps over the cell's own area.
  vec4 sum = vec4(0.0);
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++) {
      vec2 uv = inBox(vUv + (vec2(float(i), float(j)) - 1.5) / (4.0 * uGrid), uShare);
      sum += vec4(tone(textureLod(tA, uv, 0.0).rgb), tone(textureLod(tB, uv, 0.0).rgb)).xzyw;
    }
  fragColor = sum / 16.0;
}`;

const DOWN = /* glsl */ `
uniform sampler2D tFine;
uniform vec2 uFine;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec4 sum = vec4(0.0);
  for (int j = 0; j < 2; j++)
    for (int i = 0; i < 2; i++)
      sum += textureLod(tFine, vUv + (2.0 * vec2(float(i), float(j)) - 1.0) / uFine, 0.0);
  fragColor = sum / 4.0;
}`;

/** The pair's gradients: A's in xy, B's in zw (Scharr's 3 × 3 operator). */
const GRADIENT = /* glsl */ `
uniform sampler2D tLuma;
out vec4 fragColor;
ivec2 size;
vec2 at(ivec2 p) { return texelFetch(tLuma, clamp(p, ivec2(0), size - 1), 0).xy; }
void main() {
  size = textureSize(tLuma, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 a = at(p + ivec2(-1, -1)), b = at(p + ivec2(0, -1)), c = at(p + ivec2(1, -1));
  vec2 d = at(p + ivec2(-1, 0)), f = at(p + ivec2(1, 0));
  vec2 g = at(p + ivec2(-1, 1)), h = at(p + ivec2(0, 1)), k = at(p + ivec2(1, 1));
  vec2 dx = (3.0 * (c - a) + 10.0 * (f - d) + 3.0 * (k - g)) / 32.0;
  vec2 dy = (3.0 * (g - a) + 10.0 * (h - b) + 3.0 * (k - c)) / 32.0;
  fragColor = vec4(dx.x, dy.x, dx.y, dy.y);
}`;

/** One level of the pyramid: starts at the coarser level's flow and corrects it. */
const STEP = /* glsl */ `
uniform sampler2D tLuma;
uniform sampler2D tGradient;
uniform sampler2D tCoarse;
uniform vec2 uSize;
uniform bool uFirst;
in vec2 vUv;
out vec4 fragColor;
const int R = 3;
void main() {
  ivec2 size = ivec2(uSize);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 flow = uFirst ? vec4(0.0) : textureLod(tCoarse, vUv, 0.0) * (uSize / vec2(textureSize(tCoarse, 0))).xyxy;
  // The window's structure: how well its pattern fixes a motion, for A (x) and B (y).
  vec2 xx = vec2(1e-4), yy = vec2(1e-4), xy = vec2(0.0);
  vec2 value[49];
  vec4 slope[49];
  int n = 0;
  for (int j = -R; j <= R; j++)
    for (int i = -R; i <= R; i++) {
      ivec2 q = clamp(p + ivec2(i, j), ivec2(0), size - 1);
      float w = exp(-float(i * i + j * j) / 9.0);
      vec4 g = texelFetch(tGradient, q, 0);
      value[n] = texelFetch(tLuma, q, 0).xy;
      slope[n] = g * w;
      xx += w * g.xz * g.xz;
      yy += w * g.yw * g.yw;
      xy += w * g.xz * g.yw;
      n++;
    }
  vec2 det = xx * yy - xy * xy;
  for (int k = 0; k < ${ITERATIONS}; k++) {
    vec4 sum = vec4(0.0);
    n = 0;
    for (int j = -R; j <= R; j++)
      for (int i = -R; i <= R; i++) {
        vec2 at = vec2(clamp(p + ivec2(i, j), ivec2(0), size - 1)) + 0.5;
        float b = textureLod(tLuma, (at + flow.xy) / uSize, 0.0).y;
        float a = textureLod(tLuma, (at + flow.zw) / uSize, 0.0).x;
        sum += slope[n] * (value[n].xxyy - vec4(b, b, a, a));
        n++;
      }
    vec2 du = (yy * sum.xz - xy * sum.yw) / det;
    vec2 dv = (xx * sum.yw - xy * sum.xz) / det;
    flow += clamp(vec4(du.x, dv.x, du.y, dv.y), -3.0, 3.0);
  }
  // A motion past the picture's half is a mistake, not a motion.
  fragColor = clamp(flow, -0.5 * uSize.xyxy, 0.5 * uSize.xyxy);
}`;

/** The middle of each 3 × 3 neighbourhood, per component: takes out single wrong cells. */
const MEDIAN = /* glsl */ `
uniform sampler2D tFlow;
out vec4 fragColor;
#define order(a, b) t = min(a, b); b = max(a, b); a = t;
void main() {
  ivec2 size = textureSize(tFlow, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 v[9];
  for (int k = 0; k < 9; k++)
    v[k] = texelFetch(tFlow, clamp(p + ivec2(k % 3 - 1, k / 3 - 1), ivec2(0), size - 1), 0);
  vec4 t;
  order(v[1], v[2]) order(v[4], v[5]) order(v[7], v[8])
  order(v[0], v[1]) order(v[3], v[4]) order(v[6], v[7])
  order(v[1], v[2]) order(v[4], v[5]) order(v[7], v[8])
  order(v[0], v[3]) order(v[5], v[8]) order(v[4], v[7])
  order(v[3], v[6]) order(v[1], v[4]) order(v[2], v[5])
  order(v[4], v[7]) order(v[4], v[2]) order(v[6], v[4])
  order(v[4], v[2])
  fragColor = v[4];
}`;

/** Smooths the finest flow over 5 × 5 cells of like brightness, so it stops at edges. */
const SMOOTH = /* glsl */ `
uniform sampler2D tFlow;
uniform sampler2D tLuma;
out vec4 fragColor;
void main() {
  ivec2 size = textureSize(tFlow, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 here = texelFetch(tLuma, p, 0).xy;
  vec4 sum = vec4(0.0), total = vec4(0.0);
  for (int j = -2; j <= 2; j++)
    for (int i = -2; i <= 2; i++) {
      ivec2 q = clamp(p + ivec2(i, j), ivec2(0), size - 1);
      vec2 d = texelFetch(tLuma, q, 0).xy - here;
      vec4 w = exp(-float(i * i + j * j) / 4.0 - d * d / 0.005).xxyy;
      sum += w * texelFetch(tFlow, q, 0);
      total += w;
    }
  fragColor = sum / total;
}`;

/**
 * How far each direction is to be believed, per cell: the way there and back must end where it
 * started (a part hidden in the other picture does not), and the brightness must match. z is 1
 * where neither does: what a cut is told by.
 */
const TRUST = /* glsl */ `
uniform sampler2D tFlow;
uniform sampler2D tLuma;
uniform vec2 uSize;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec4 f = textureLod(tFlow, vUv, 0.0);
  vec4 here = textureLod(tLuma, vUv, 0.0);
  vec2 ub = vUv + f.xy / uSize, ua = vUv + f.zw / uSize;
  vec2 ab = f.xy + textureLod(tFlow, ub, 0.0).zw;
  vec2 ba = f.zw + textureLod(tFlow, ua, 0.0).xy;
  vec2 lost = vec2(dot(ab, ab), dot(ba, ba));
  vec2 moved = vec2(dot(f.xy, f.xy), dot(f.zw, f.zw));
  vec4 inB = textureLod(tLuma, ub, 0.0), inA = textureLod(tLuma, ua, 0.0);
  vec2 light = max(abs(here.xy - vec2(inB.y, inA.x)), abs(here.zw - vec2(inB.w, inA.z)));
  vec2 allowed = 0.5 + 0.02 * moved;
  vec2 trust = (1.0 - smoothstep(allowed, 3.0 * allowed, lost)) * (1.0 - smoothstep(0.05, 0.12, light));
  // What has left the picture cannot be judged.
  trust.x *= all(equal(clamp(ub, 0.0, 1.0), ub)) ? 1.0 : 0.0;
  trust.y *= all(equal(clamp(ua, 0.0, 1.0), ua)) ? 1.0 : 0.0;
  fragColor = vec4(trust, step(0.07, min(light.x, light.y)), 1.0);
}`;

/**
 * One pixel: 1 when the pictures are of different scenes, so nothing between them exists. After
 * the best motion found, most of a cut's picture still does not match, in either direction.
 */
const CUT = /* glsl */ `
uniform sampler2D tTrust;
out vec4 fragColor;
void main() {
  vec3 sum = vec3(0.0);
  for (int j = 0; j < 18; j++)
    for (int i = 0; i < 32; i++)
      sum += textureLod(tTrust, (vec2(float(i), float(j)) + 0.5) / vec2(32.0, 18.0), 0.0).xyz;
  sum /= 576.0;
  fragColor = vec4(step(0.35, sum.z) * step(0.5 * (sum.x + sum.y), 0.45), sum.z, sum.xy);
}`;

interface Level {
  width: number;
  height: number;
  luma: THREE.WebGLRenderTarget;
  gradient: THREE.WebGLRenderTarget;
  flow: THREE.WebGLRenderTarget;
  scratch: THREE.WebGLRenderTarget;
}

/** The targets of one measured pair. */
export class FlowField {
  readonly levels: Level[];
  readonly trust: THREE.WebGLRenderTarget;
  readonly cut: THREE.WebGLRenderTarget;

  constructor(readonly grid: { width: number; height: number }) {
    this.levels = levelsOf(grid).map(({ width, height }) => ({
      width,
      height,
      luma: makeTarget(width, height),
      gradient: makeTarget(width, height),
      flow: makeTarget(width, height),
      scratch: makeTarget(width, height),
    }));
    this.trust = makeTarget(grid.width, grid.height);
    this.cut = makeTarget(1, 1);
  }

  /** The finest flow: A to B in xy, B to A in zw, in cells of the grid. */
  get flow(): THREE.Texture {
    return (this.levels[0] as Level).flow.texture;
  }

  dispose(): void {
    for (const level of this.levels)
      for (const t of [level.luma, level.gradient, level.flow, level.scratch]) t.dispose();
    this.trust.dispose();
    this.cut.dispose();
  }
}

const texture = () => ({ value: null as THREE.Texture | null });
const vec2 = () => ({ value: new THREE.Vector2() });

/** The passes that measure a pair; one per renderer, for any number of fields. */
export class FlowMeter {
  private readonly luma = new Pass(LUMA, {
    tA: texture(),
    tB: texture(),
    uShare: vec2(),
    uGrid: vec2(),
  });
  private readonly down = new Pass(DOWN, { tFine: texture(), uFine: vec2() });
  private readonly gradient = new Pass(GRADIENT, { tLuma: texture() });
  private readonly step = new Pass(STEP, {
    tLuma: texture(),
    tGradient: texture(),
    tCoarse: texture(),
    uSize: vec2(),
    uFirst: { value: false },
  });
  private readonly median = new Pass(MEDIAN, { tFlow: texture() });
  private readonly smooth = new Pass(SMOOTH, { tFlow: texture(), tLuma: texture() });
  private readonly trust = new Pass(TRUST, { tFlow: texture(), tLuma: texture(), uSize: vec2() });
  private readonly cut = new Pass(CUT, { tTrust: texture() });

  constructor(private readonly renderer: THREE.WebGLRenderer) {}

  /** Measures `a` against `b` (each with its picture over `share` of it) into `field`. */
  measure(
    field: FlowField,
    a: THREE.Texture,
    b: THREE.Texture,
    share: readonly [number, number],
  ): void {
    const r = this.renderer;
    const { levels, grid } = field;
    set(this.luma, { tA: a, tB: b, uShare: share, uGrid: [grid.width, grid.height] });
    this.luma.run(r, (levels[0] as Level).luma);
    for (let i = 1; i < levels.length; i++) {
      const fine = levels[i - 1] as Level;
      set(this.down, { tFine: fine.luma.texture, uFine: [fine.width, fine.height] });
      this.down.run(r, (levels[i] as Level).luma);
    }
    for (let i = levels.length - 1; i >= 0; i--) {
      const level = levels[i] as Level;
      const coarse = levels[i + 1];
      set(this.gradient, { tLuma: level.luma.texture });
      this.gradient.run(r, level.gradient);
      set(this.step, {
        tLuma: level.luma.texture,
        tGradient: level.gradient.texture,
        tCoarse: coarse?.flow.texture ?? null,
        uSize: [level.width, level.height],
        uFirst: !coarse,
      });
      this.step.run(r, level.scratch);
      set(this.median, { tFlow: level.scratch.texture });
      this.median.run(r, level.flow);
    }
    const finest = levels[0] as Level;
    set(this.smooth, { tFlow: finest.flow.texture, tLuma: finest.luma.texture });
    this.smooth.run(r, finest.scratch);
    [finest.flow, finest.scratch] = [finest.scratch, finest.flow];
    set(this.trust, {
      tFlow: finest.flow.texture,
      tLuma: finest.luma.texture,
      uSize: [grid.width, grid.height],
    });
    this.trust.run(r, field.trust);
    set(this.cut, { tTrust: field.trust.texture });
    this.cut.run(r, field.cut);
  }

  dispose(): void {
    for (const pass of [
      this.luma,
      this.down,
      this.gradient,
      this.step,
      this.median,
      this.smooth,
      this.trust,
      this.cut,
    ])
      pass.dispose();
  }
}

/** Sets a pass's uniforms: pairs go into its vectors, the rest as they are. */
export function set(
  pass: Pass,
  values: Record<string, THREE.Texture | null | number | boolean | readonly [number, number]>,
): void {
  for (const [name, value] of Object.entries(values)) {
    const uniform = pass.uniforms[name] as THREE.IUniform;
    if (Array.isArray(value)) (uniform.value as THREE.Vector2).set(value[0], value[1]);
    else uniform.value = value;
  }
}
