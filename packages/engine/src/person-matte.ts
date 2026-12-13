// The cut-out on the GPU (S11.1, decision 0059): a person mask of the source frame (a few hundred
// pixels wide, from the input service) made to follow the picture's own edges, and what is drawn
// with it: a clip's cut-out, and the `u_personMask` picture of pack effects (S11.2).
//
// Refinement is the guided filter with a colour guide (He, Sun and Tang, "Guided Image Filtering",
// 2013): in every window the matte is the linear function of the picture's colour that fits the
// mask best, a = (Σ + ε)⁻¹ cov(I, p), b = p̄ − a·Ī. The windows are Gaussian. a and b are worked
// out at no more than 360 lines and read smoothly at full size, where a·I + b follows the full
// picture's edges ("Fast Guided Filter", He and Sun, 2015).
//
// Everything is a pure function of the picture, its mask and the settings, so the preview at rest
// and export agree.

import type { CutoutValues } from "@renderly/core";
import * as THREE from "three";
import { blurPlan, hexColor } from "./blend";
import { makeTarget, Pass } from "./gpu";
import type { InputMask } from "./input-client";
import { halfFloatTargetBytes, type MemoryBudget } from "./memory";

/** A layer's person mask, and which part of it the layer's picture shows. */
export interface PersonPicture {
  mask: InputMask;
  /** The share of the footage the picture shows per axis, about its centre (1: all; "fill"). */
  crop: readonly [number, number];
}

/** The layer a matte is of: its picture, the share of the target it covers, and its revision. */
export interface MatteLayer {
  layer: number;
  target: THREE.WebGLRenderTarget;
  box: readonly [number, number];
  /** Changes whenever the target's picture does. */
  serial: number;
}

/** The filter works at no more lines than this (nor more than half the picture's). */
const GUIDE_LINES = 360;
const EPSILON = 0.0015;
const MAX_RADIUS = 48;
/** `edge` at ±1 moves the edge by this share of the picture's shorter side. */
export const EDGE_REACH = 0.02;

const HEAD = /* glsl */ `
in vec2 vUv;
`;

/** Guide and mask, and their products: 13 numbers whose local means the filter needs. */
const PREPARE = /* glsl */ `
${HEAD}
uniform sampler2D tLayer;
uniform sampler2D tMask;
uniform vec2 uBox;
uniform vec2 uCrop;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;
void main() {
  vec2 at = 0.5 + (vUv - 0.5) * uBox;
  // Four taps: the guide is at most half the picture's size.
  vec2 h = 0.25 * uBox * fwidth(vUv);
  vec3 I = clamp(0.25 * (texture(tLayer, at + h).rgb + texture(tLayer, at - h).rgb +
    texture(tLayer, at + vec2(h.x, -h.y)).rgb + texture(tLayer, at + vec2(-h.x, h.y)).rgb), 0.0, 1.0);
  float p = texture(tMask, 0.5 + (vec2(vUv.x, 1.0 - vUv.y) - 0.5) * uCrop).r;
  o0 = vec4(I, p);
  o1 = vec4(I * p, I.r * I.r);
  o2 = vec4(I.r * I.g, I.r * I.b, I.g * I.g, I.g * I.b);
  o3 = vec4(I.b * I.b, 0.0, 0.0, 1.0);
}`;

const gaussian = (count: number) => /* glsl */ `
${HEAD}
${Array.from({ length: count }, (_, i) => `uniform sampler2D t${i};`).join("\n")}
uniform vec2 uStep;
uniform int uRadius;
uniform float uWeights[${MAX_RADIUS + 1}];
${Array.from({ length: count }, (_, i) => `layout(location = ${i}) out vec4 o${i};`).join("\n")}
void main() {
  vec2 px = uStep / vec2(textureSize(t0, 0));
${Array.from({ length: count }, (_, i) => `  o${i} = texture(t${i}, vUv) * uWeights[0];`).join("\n")}
  for (int i = 1; i <= ${MAX_RADIUS}; i++) {
    if (i > uRadius) break;
    vec2 d = px * float(i);
    float w = uWeights[i];
${Array.from({ length: count }, (_, i) => `    o${i} += (texture(t${i}, vUv + d) + texture(t${i}, vUv - d)) * w;`).join("\n")}
  }
}`;

const SOLVE = /* glsl */ `
${HEAD}
uniform sampler2D t0;
uniform sampler2D t1;
uniform sampler2D t2;
uniform sampler2D t3;
out vec4 fragColor;
void main() {
  vec4 a = texture(t0, vUv);
  vec4 b = texture(t1, vUv);
  vec4 c = texture(t2, vUv);
  float bb = texture(t3, vUv).r;
  vec3 I = a.rgb;
  vec3 cov = b.rgb - I * a.a;
  float rr = b.a - I.r * I.r + ${EPSILON};
  float rg = c.r - I.r * I.g;
  float rb = c.g - I.r * I.b;
  float gg = c.b - I.g * I.g + ${EPSILON};
  float gb = c.a - I.g * I.b;
  bb = bb - I.b * I.b + ${EPSILON};
  vec3 x = vec3(gg * bb - gb * gb, gb * rb - rg * bb, rg * gb - gg * rb);
  float det = rr * x.x + rg * x.y + rb * x.z;
  mat3 inverse = mat3(
    x,
    vec3(x.y, rr * bb - rb * rb, rb * rg - rr * gb),
    vec3(x.z, rb * rg - rr * gb, rr * gg - rg * rg)) / max(det, 1e-9);
  vec3 k = inverse * cov;
  fragColor = vec4(k, a.a - dot(k, I));
}`;

/** The matte at a point of the picture (0..1), of colour `c`. */
const REFINED = /* glsl */ `
uniform sampler2D tFit;
float refined(vec2 p, vec3 c) {
  vec4 k = texture(tFit, p);
  return smoothstep(0.1, 0.9, dot(k.rgb, clamp(c, 0.0, 1.0)) + k.a);
}`;

/** The matte as a layer's picture: grey, opaque inside the picture. */
const MATTE = /* glsl */ `
${HEAD}
uniform sampler2D tLayer;
uniform vec2 uBox;
${REFINED}
out vec4 fragColor;
void main() {
  vec2 p = 0.5 + (vUv - 0.5) / uBox;
  if (any(lessThan(p, vec2(0.0))) || any(greaterThan(p, vec2(1.0)))) { fragColor = vec4(0.0); return; }
  fragColor = vec4(vec3(refined(p, texture(tLayer, vUv).rgb)), 1.0);
}`;

/**
 * The matte grown or shrunk by a distance: the largest or smallest value within a disc. Red is
 * moved by uMove.x pixels (below 0: shrunk), green by uMove.y (the outline's outer edge).
 */
const SPREAD = /* glsl */ `
${HEAD}
uniform sampler2D tMatte;
uniform vec2 uMove;
out vec4 fragColor;
float moved(float by) {
  float m = texture(tMatte, vUv).r;
  if (abs(by) < 0.01) return m;
  vec2 px = 1.0 / vec2(textureSize(tMatte, 0));
  for (int ring = 1; ring <= 3; ring++)
    for (int i = 0; i < 24; i++) {
      float a = (float(i) + 0.5 * float(ring)) * 0.2617993878;
      float s = texture(tMatte, vUv + vec2(cos(a), sin(a)) * px * abs(by) * float(ring) / 3.0).r;
      m = by > 0.0 ? max(m, s) : min(m, s);
    }
  return m;
}
void main() { fragColor = vec4(moved(uMove.x), moved(uMove.y), 0.0, 1.0); }`;

/** The background without the people, small: colour times (1 − matte), and (1 − matte). */
const PLATE = /* glsl */ `
${HEAD}
uniform sampler2D tLayer;
uniform sampler2D tMatte;
out vec4 fragColor;
void main() {
  vec2 h = 0.25 * fwidth(vUv);
  vec4 c = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    vec2 at = vUv + h * vec2(i % 2 == 0 ? -1.0 : 1.0, i < 2 ? -1.0 : 1.0);
    vec4 s = texture(tLayer, at);
    c += 0.25 * vec4(s.rgb, s.a) * (1.0 - texture(tMatte, at).r);
  }
  fragColor = c;
}`;

const CUT = /* glsl */ `
${HEAD}
uniform sampler2D tLayer;
uniform sampler2D tSpread;
uniform sampler2D tPlate;
uniform vec2 uBox;
uniform int uBackground;   // 0 nothing, 1 the footage out of focus, 2 a colour
uniform vec3 uColor;
uniform float uEdge;
uniform float uOutline;
uniform vec3 uOutlineColor;
${REFINED}
out vec4 fragColor;
void main() {
  vec4 c = texture(tLayer, vUv);
  vec2 p = 0.5 + (vUv - 0.5) / uBox;
  if (any(lessThan(p, vec2(0.0))) || any(greaterThan(p, vec2(1.0)))) { fragColor = c; return; }
  float m = refined(p, c.rgb);
  float o = 0.0;
  if (uEdge != 0.0 || uOutline > 0.0) {
    vec2 s = texture(tSpread, vUv).rg;
    if (uEdge > 0.0) m = max(m, s.r);
    if (uEdge < 0.0) m = min(m, s.r);
    if (uOutline > 0.0) o = s.g;
  }
  vec4 plate = texture(tPlate, vUv);
  vec4 under = uBackground == 0 ? vec4(0.0)
    : uBackground == 1 ? vec4(plate.rgb / max(plate.a, 1e-3), 1.0) : vec4(uColor, 1.0);
  under = mix(under, vec4(uOutlineColor, 1.0), o);
  fragColor = mix(under, c, m);
}`;

interface LayerMatte {
  mask: THREE.DataTexture;
  fit: THREE.WebGLRenderTarget;
  /** What `fit` was worked out for. */
  key: string;
  cut: THREE.WebGLRenderTarget | null;
  cutKey: string;
}

const set = (u: Record<string, THREE.IUniform>, name: string, value: unknown) => {
  (u[name] as THREE.IUniform).value = value;
};
const vec = (u: Record<string, THREE.IUniform>, name: string, x: number, y: number) =>
  (u[name]?.value as THREE.Vector2).set(x, y);

const gaussianUniforms = (count: number) => ({
  ...Object.fromEntries(Array.from({ length: count }, (_, i) => [`t${i}`, { value: null }])),
  uStep: { value: new THREE.Vector2(1, 0) },
  uRadius: { value: 0 },
  uWeights: { value: new Array<number>(MAX_RADIUS + 1).fill(0) },
});

/** Weights of a Gaussian, the centre's first. */
export function gaussianWeights(sigma: number): number[] {
  const radius = Math.min(MAX_RADIUS, Math.ceil(2.5 * sigma));
  const raw = Array.from({ length: radius + 1 }, (_, i) => Math.exp(-(i * i) / (2 * sigma ** 2)));
  const total = raw.reduce((sum, w, i) => sum + (i === 0 ? w : 2 * w), 0);
  return raw.map((w) => w / total);
}

/** The size the filter works at for a picture of `width` × `height`, and its windows' width. */
export function guidePlan(width: number, height: number) {
  const scale = Math.min(0.5, GUIDE_LINES / Math.min(width, height));
  const w = Math.max(2, Math.round(width * scale));
  const h = Math.max(2, Math.round(height * scale));
  return { width: w, height: h, sigma: Math.max(3, Math.min(w, h) / 72) };
}

export class PersonMattes {
  private readonly layers = new Map<number, LayerMatte>();
  /** The filter's working pictures: two sets of four, and one for a and b. */
  private work: {
    size: string;
    means: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
    fit: THREE.WebGLRenderTarget;
  } | null = null;
  /** Full-size matte, half-size matte and its spread, the small blurred background. */
  private scratch = new Map<string, THREE.WebGLRenderTarget>();
  private readonly passes = {
    prepare: new Pass(PREPARE, {
      tLayer: { value: null },
      tMask: { value: null },
      uBox: { value: new THREE.Vector2(1, 1) },
      uCrop: { value: new THREE.Vector2(1, 1) },
    }),
    blur4: new Pass(gaussian(4), gaussianUniforms(4)),
    blur1: new Pass(gaussian(1), gaussianUniforms(1)),
    solve: new Pass(SOLVE, {
      t0: { value: null },
      t1: { value: null },
      t2: { value: null },
      t3: { value: null },
    }),
    matte: new Pass(MATTE, {
      tLayer: { value: null },
      tFit: { value: null },
      uBox: { value: new THREE.Vector2(1, 1) },
    }),
    spread: new Pass(SPREAD, {
      tMatte: { value: null },
      uMove: { value: new THREE.Vector2() },
    }),
    plate: new Pass(PLATE, { tLayer: { value: null }, tMatte: { value: null } }),
    cut: new Pass(CUT, {
      tLayer: { value: null },
      tFit: { value: null },
      tSpread: { value: null },
      tPlate: { value: null },
      uBox: { value: new THREE.Vector2(1, 1) },
      uBackground: { value: 0 },
      uColor: { value: new THREE.Vector3() },
      uEdge: { value: 0 },
      uOutline: { value: 0 },
      uOutlineColor: { value: new THREE.Vector3() },
    }),
  };
  /** Float targets where they can be drawn to: the filter takes small differences of products. */
  private readonly type: THREE.TextureDataType;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    private readonly name = "",
  ) {
    const float =
      renderer.extensions.has("EXT_color_buffer_float") &&
      renderer.extensions.has("OES_texture_float_linear");
    this.type = float ? THREE.FloatType : THREE.HalfFloatType;
  }

  /** A layer's `a` and `b` for its picture and mask; null past the memory ceiling. */
  private fit(of: MatteLayer, person: PersonPicture): LayerMatte | null {
    const width = of.target.width * of.box[0];
    const height = of.target.height * of.box[1];
    const plan = guidePlan(width, height);
    const entry = this.layerFor(of.layer, plan.width, plan.height);
    if (!entry) return null;
    const key = `${of.serial}|${person.mask.id}|${of.box.join()}|${person.crop.join()}`;
    if (entry.key === key) return entry;
    const work = this.workFor(plan.width, plan.height);
    if (!work) return null;
    const { mask } = person;
    const held = entry.mask.image;
    // Another size needs new storage.
    if (held.width !== mask.width || held.height !== mask.height) entry.mask.dispose();
    entry.mask.image = { data: mask.data, width: mask.width, height: mask.height };
    entry.mask.needsUpdate = true;
    const r = this.renderer;
    const { prepare, blur4, solve, blur1 } = this.passes;
    set(prepare.uniforms, "tLayer", of.target.texture);
    set(prepare.uniforms, "tMask", entry.mask);
    vec(prepare.uniforms, "uBox", of.box[0], of.box[1]);
    vec(prepare.uniforms, "uCrop", person.crop[0], person.crop[1]);
    prepare.run(r, work.means[0]);
    const weights = gaussianWeights(plan.sigma);
    this.gauss(blur4, work.means, weights);
    work.means[0].textures.forEach((t, i) => set(solve.uniforms, `t${i}`, t));
    solve.run(r, entry.fit);
    this.gauss(blur1, [entry.fit, work.fit], weights);
    entry.key = key;
    return entry;
  }

  /** Blurs pair[0] both ways, through pair[1]. */
  private gauss(
    pass: Pass,
    pair: readonly [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget],
    weights: readonly number[],
  ): void {
    const u = pass.uniforms;
    const slots = u["uWeights"]?.value as number[];
    slots.fill(0);
    weights.forEach((w, i) => (slots[i] = w));
    set(u, "uRadius", weights.length - 1);
    for (const [from, into, x, y] of [
      [pair[0], pair[1], 1, 0],
      [pair[1], pair[0], 0, 1],
    ] as const) {
      from.textures.forEach((t, i) => set(u, `t${i}`, t));
      vec(u, "uStep", x, y);
      pass.run(this.renderer, into);
    }
  }

  private layerFor(layer: number, width: number, height: number): LayerMatte | null {
    const existing = this.layers.get(layer);
    if (existing && existing.fit.width === width && existing.fit.height === height) return existing;
    this.release(layer);
    if (!this.budget.reserve(`${this.name}matte ${layer}`, halfFloatTargetBytes(width, height)))
      return null;
    const mask = new THREE.DataTexture(null, 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
    mask.minFilter = mask.magFilter = THREE.LinearFilter;
    mask.colorSpace = THREE.NoColorSpace;
    mask.unpackAlignment = 1;
    const entry = { mask, fit: makeTarget(width, height), key: "", cut: null, cutKey: "" };
    this.layers.set(layer, entry);
    return entry;
  }

  private workFor(width: number, height: number) {
    const size = `${width}x${height}`;
    if (this.work?.size === size) return this.work;
    this.releaseWork();
    const share = this.type === THREE.FloatType ? 2 : 1;
    const bytes = halfFloatTargetBytes(width, height) * (8 * share + 1);
    if (!this.budget.reserve(`${this.name}matte filter`, bytes)) return null;
    const means = () => {
      const target = new THREE.WebGLRenderTarget(width, height, {
        count: 4,
        type: this.type,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        generateMipmaps: false,
      });
      for (const texture of target.textures) texture.colorSpace = THREE.NoColorSpace;
      return target;
    };
    this.work = { size, means: [means(), means()], fit: makeTarget(width, height) };
    return this.work;
  }

  private releaseWork(): void {
    if (!this.work) return;
    for (const target of [...this.work.means, this.work.fit]) target.dispose();
    this.work = null;
    this.budget.release(`${this.name}matte filter`);
  }

  private scratchTarget(name: string, width: number, height: number, eightBit = true) {
    const w = Math.max(2, Math.round(width));
    const h = Math.max(2, Math.round(height));
    const existing = this.scratch.get(name);
    if (existing && existing.width === w && existing.height === h) return existing;
    existing?.dispose();
    this.scratch.delete(name);
    const bytes = halfFloatTargetBytes(w, h) / (eightBit ? 2 : 1);
    if (!this.budget.reserve(`${this.name}matte ${name}`, bytes)) return null;
    const target = makeTarget(w, h, eightBit);
    this.scratch.set(name, target);
    return target;
  }

  /**
   * The refined matte as a picture the shape of the layer's target: grey, opaque where the clip's
   * picture is. Valid until the next call; null when there is no memory for it.
   */
  matte(of: MatteLayer, person: PersonPicture, share = 1): THREE.WebGLRenderTarget | null {
    const entry = this.fit(of, person);
    const target =
      entry &&
      this.scratchTarget(
        share === 1 ? "full" : "half",
        of.target.width * share,
        of.target.height * share,
      );
    if (!entry || !target) return null;
    const { matte } = this.passes;
    set(matte.uniforms, "tLayer", of.target.texture);
    set(matte.uniforms, "tFit", entry.fit.texture);
    vec(matte.uniforms, "uBox", of.box[0], of.box[1]);
    matte.run(this.renderer, target);
    return target;
  }

  /** The layer's picture cut out; null (draw it as it is) when there is no memory for it. */
  cut(of: MatteLayer, person: PersonPicture, values: CutoutValues): THREE.WebGLRenderTarget | null {
    const entry = this.fit(of, person);
    if (!entry) return null;
    const { width, height } = of.target;
    const key = `${entry.key}|${JSON.stringify(values)}`;
    if (entry.cut?.width === width && entry.cut.height === height) {
      if (entry.cutKey === key) return entry.cut;
    } else {
      entry.cut?.dispose();
      entry.cut = null;
      const bytes = halfFloatTargetBytes(width, height);
      if (!this.budget.reserve(`${this.name}cut ${of.layer}`, bytes)) return null;
      entry.cut = makeTarget(width, height);
    }
    entry.cutKey = "";
    const r = this.renderer;
    const u = this.passes.cut.uniforms;
    const shorter = Math.min(width * of.box[0], height * of.box[1]);
    const edge = values.edge * EDGE_REACH * shorter;
    const outline = values.outlineWidth * shorter;
    const spreads = edge !== 0 || outline > 0;
    const half = spreads || values.background === "blur" ? this.matte(of, person, 0.5) : null;
    if ((spreads || values.background === "blur") && !half) return null;
    set(u, "tSpread", null);
    set(u, "tPlate", null);
    if (spreads && half) {
      const into = this.scratchTarget("spread", half.width, half.height);
      if (!into) return null;
      set(this.passes.spread.uniforms, "tMatte", half.texture);
      vec(this.passes.spread.uniforms, "uMove", edge / 2, (edge + outline) / 2);
      this.passes.spread.run(r, into);
      set(u, "tSpread", into.texture);
    }
    if (values.background === "blur" && half) {
      const plan = blurPlan(width, height, values.blur);
      const a = this.scratchTarget("plate", plan.width, plan.height, false);
      const b = this.scratchTarget("plate 2", plan.width, plan.height, false);
      if (!a || !b) return null;
      set(this.passes.plate.uniforms, "tLayer", of.target.texture);
      set(this.passes.plate.uniforms, "tMatte", half.texture);
      this.passes.plate.run(r, a);
      this.gauss(this.passes.blur1, [a, b], plan.weights);
      set(u, "tPlate", a.texture);
    }
    set(u, "tLayer", of.target.texture);
    set(u, "tFit", entry.fit.texture);
    vec(u, "uBox", of.box[0], of.box[1]);
    set(u, "uBackground", ["none", "blur", "color"].indexOf(values.background));
    (u["uColor"]?.value as THREE.Vector3).set(...hexColor(values.color));
    set(u, "uEdge", edge);
    set(u, "uOutline", outline);
    (u["uOutlineColor"]?.value as THREE.Vector3).set(...hexColor(values.outlineColor));
    this.passes.cut.run(r, entry.cut);
    entry.cutKey = key;
    return entry.cut;
  }

  /** Gives back the memory of layers that are not in `layers`. */
  keepOnly(layers: ReadonlySet<number>): void {
    for (const layer of [...this.layers.keys()]) if (!layers.has(layer)) this.release(layer);
    if (this.layers.size === 0) this.releaseShared();
  }

  private release(layer: number): void {
    const entry = this.layers.get(layer);
    if (!entry) return;
    entry.mask.dispose();
    entry.fit.dispose();
    entry.cut?.dispose();
    this.layers.delete(layer);
    this.budget.release(`${this.name}matte ${layer}`);
    this.budget.release(`${this.name}cut ${layer}`);
  }

  private releaseShared(): void {
    this.releaseWork();
    for (const [name, target] of this.scratch) {
      target.dispose();
      this.budget.release(`${this.name}matte ${name}`);
    }
    this.scratch.clear();
  }

  /** Also after a lost context: what was worked out is gone. */
  releaseAll(): void {
    for (const layer of [...this.layers.keys()]) this.release(layer);
    this.releaseShared();
  }

  dispose(): void {
    this.releaseAll();
    for (const pass of Object.values(this.passes)) pass.dispose();
  }
}
