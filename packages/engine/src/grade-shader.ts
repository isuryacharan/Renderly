// The grade in GLSL (S2.6), and its uniforms. The same function grades a clip's layer as the
// compositor samples it and, in a pass of its own, everything below an adjustment layer. What is
// worked out per grade comes from grade.ts (`planGrade`); the CPU reference (reference.ts) writes
// every stage out again.
//
// Stage order: sharpen (on the source picture: it needs its neighbours) → LUT → white balance and
// exposure (linear light) → tone curve → saturation and vibrance → vignette → grain.

import * as THREE from "three";
import { CURVE_SIZE, LUMA, isNoGrade, planGrade, type Grade, type GradePlan } from "./grade";

export const GRADE_GLSL = /* glsl */ `
precision highp sampler3D;
uniform int uGradeOn;
uniform float uSharpen;
uniform int uLutOn;
uniform sampler3D tLut;
uniform float uLutSize;
uniform float uLutIntensity;
uniform int uBalanceOn;
uniform mat3 uBalance;
uniform int uCurveOn;
uniform sampler2D tCurve;
uniform float uSaturation;
uniform float uVibrance;
uniform float uVignette;
uniform float uGrain;
uniform int uSeed;

/** A premultiplied sample of image at uv, sharpened (unsharp mask over the four neighbours). */
vec4 sharpenedAt(sampler2D image, vec2 uv) {
  vec4 c = texture(image, uv);
  if (uGradeOn == 0 || uSharpen <= 0.0) return c;
  vec2 t = 1.0 / vec2(textureSize(image, 0));
  vec4 n = texture(image, uv + vec2(t.x, 0.0)) + texture(image, uv - vec2(t.x, 0.0)) +
           texture(image, uv + vec2(0.0, t.y)) + texture(image, uv - vec2(0.0, t.y));
  return max(c + uSharpen * 1.5 * (c - 0.25 * n), 0.0);
}

float toLinear1(float c) { return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
float toEncoded1(float c) {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(max(c, 0.0), 1.0 / 2.4) - 0.055;
}

float curveAt(float x) {
  float f = clamp(x, 0.0, 1.0) * ${CURVE_SIZE - 1}.0;
  int i = int(floor(f));
  int j = min(i + 1, ${CURVE_SIZE - 1});
  float a = texelFetch(tCurve, ivec2(i, 0), 0).r;
  float b = texelFetch(tCurve, ivec2(j, 0), 0).r;
  return mix(a, b, f - float(i));
}

float grainNoise(ivec2 p, int seed) {
  uint h = (uint(p.x) * 1973u) ^ (uint(p.y) * 9277u) ^ (uint(seed) * 26699u);
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  h = h ^ (h >> 16u);
  return float(h) / 4294967296.0;
}

/**
 * Grades straight colour c (0..1). pos is where the pixel is in the graded picture (0..1, y
 * down), aspect its width / height (for the vignette), pixel the output pixel (for grain, which
 * stays put on screen like film grain).
 */
vec3 gradeColor(vec3 c, vec2 pos, float aspect, ivec2 pixel) {
  c = clamp(c, 0.0, 1.0);
  if (uLutOn == 1) {
    vec3 at = (c * (uLutSize - 1.0) + 0.5) / uLutSize;
    c = mix(c, texture(tLut, at).rgb, uLutIntensity);
  }
  if (uBalanceOn == 1) {
    vec3 lin = vec3(toLinear1(c.r), toLinear1(c.g), toLinear1(c.b));
    lin = max(uBalance * lin, 0.0);
    c = clamp(vec3(toEncoded1(lin.r), toEncoded1(lin.g), toEncoded1(lin.b)), 0.0, 1.0);
  }
  if (uCurveOn == 1) c = vec3(curveAt(c.r), curveAt(c.g), curveAt(c.b));
  if (uSaturation != 0.0 || uVibrance != 0.0) {
    float luma = dot(c, vec3(${LUMA[0]}, ${LUMA[1]}, ${LUMA[2]}));
    float s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
    c = luma + (c - luma) * (1.0 + uSaturation) * (1.0 + uVibrance * (1.0 - s));
    c = clamp(c, 0.0, 1.0);
  }
  if (uVignette != 0.0) {
    vec2 d = (pos - 0.5) * vec2(aspect, 1.0);
    float r = length(d) / length(vec2(aspect, 1.0) * 0.5);
    float w = smoothstep(0.4, 1.0, r) * 0.8;
    c = uVignette > 0.0 ? c * (1.0 - uVignette * w) : mix(c, vec3(1.0), -uVignette * w);
  }
  if (uGrain > 0.0) c += (grainNoise(pixel, uSeed) - 0.5) * uGrain * 0.16;
  return clamp(c, 0.0, 1.0);
}`;

export function gradeUniforms(): Record<string, THREE.IUniform> {
  return {
    uGradeOn: { value: 0 },
    uSharpen: { value: 0 },
    uLutOn: { value: 0 },
    tLut: { value: EMPTY_LUT },
    uLutSize: { value: 2 },
    uLutIntensity: { value: 1 },
    uBalanceOn: { value: 0 },
    uBalance: { value: new THREE.Matrix3() },
    uCurveOn: { value: 0 },
    tCurve: { value: EMPTY_CURVE },
    uSaturation: { value: 0 },
    uVibrance: { value: 0 },
    uVignette: { value: 0 },
    uGrain: { value: 0 },
    uSeed: { value: 0 },
  };
}

function lutTexture(size: number, data: Float32Array): THREE.Data3DTexture {
  // RGB → RGBA half floats: linear filtering of half-float 3D textures is part of WebGL2.
  const rgba = new Uint16Array(size * size * size * 4);
  for (let i = 0; i < size * size * size; i++) {
    rgba[i * 4] = THREE.DataUtils.toHalfFloat(data[i * 3] ?? 0);
    rgba[i * 4 + 1] = THREE.DataUtils.toHalfFloat(data[i * 3 + 1] ?? 0);
    rgba[i * 4 + 2] = THREE.DataUtils.toHalfFloat(data[i * 3 + 2] ?? 0);
    rgba[i * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
  }
  const texture = new THREE.Data3DTexture(rgba, size, size, size);
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.HalfFloatType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapR = texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

function curveTexture(curve: Float32Array): THREE.DataTexture {
  const texture = new THREE.DataTexture(curve, curve.length, 1, THREE.RedFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

const EMPTY_CURVE = curveTexture(new Float32Array(CURVE_SIZE));
const EMPTY_LUT = lutTexture(2, new Float32Array(24));

/** A colour lookup table as the compositor holds it. */
export interface LutData {
  size: number;
  /** RGB floats, red fastest, then green, then blue (the `.cube` order). */
  data: Float32Array;
}

/**
 * Per-grade GPU state: plans and curve textures are kept for the grades in use (a few), LUT
 * textures for the LUTs the engine was given.
 */
export class GradeTextures {
  private readonly plans = new Map<string, { plan: GradePlan; curve: THREE.DataTexture | null }>();
  private readonly luts = new Map<string, { size: number; texture: THREE.Data3DTexture }>();

  setLut(id: string, lut: LutData | null): void {
    this.luts.get(id)?.texture.dispose();
    this.luts.delete(id);
    if (lut) this.luts.set(id, { size: lut.size, texture: lutTexture(lut.size, lut.data) });
  }

  hasLut(id: string): boolean {
    return this.luts.has(id);
  }

  private planFor(grade: Grade) {
    const key = JSON.stringify(grade);
    let entry = this.plans.get(key);
    if (!entry) {
      const plan = planGrade(grade);
      entry = { plan, curve: plan.curve ? curveTexture(plan.curve) : null };
      if (this.plans.size >= 32) {
        const [oldest, value] = this.plans.entries().next().value as [string, typeof entry];
        value.curve?.dispose();
        this.plans.delete(oldest);
      }
      this.plans.set(key, entry);
    }
    return entry;
  }

  /** Sets a pass's grade uniforms. `seed` changes the grain from frame to frame. */
  apply(
    u: Record<string, THREE.IUniform>,
    grade: Grade,
    lut: string,
    lutIntensity: number,
    seed: number,
  ): void {
    const table = lut ? this.luts.get(lut) : undefined;
    const lutOn = table !== undefined && lutIntensity > 0;
    const on = lutOn || !isNoGrade(grade);
    (u["uGradeOn"] as THREE.IUniform).value = on ? 1 : 0;
    if (!on) return;
    const { plan, curve } = this.planFor(grade);
    (u["uSharpen"] as THREE.IUniform).value = grade.sharpen;
    (u["uLutOn"] as THREE.IUniform).value = lutOn ? 1 : 0;
    (u["tLut"] as THREE.IUniform).value = table?.texture ?? EMPTY_LUT;
    (u["uLutSize"] as THREE.IUniform).value = table?.size ?? 2;
    (u["uLutIntensity"] as THREE.IUniform).value = lutIntensity;
    (u["uBalanceOn"] as THREE.IUniform).value = plan.balance ? 1 : 0;
    if (plan.balance) (u["uBalance"]?.value as THREE.Matrix3).set(...plan.balance);
    (u["uCurveOn"] as THREE.IUniform).value = curve ? 1 : 0;
    (u["tCurve"] as THREE.IUniform).value = curve ?? EMPTY_CURVE;
    (u["uSaturation"] as THREE.IUniform).value = grade.saturation;
    (u["uVibrance"] as THREE.IUniform).value = grade.vibrance;
    (u["uVignette"] as THREE.IUniform).value = grade.vignette;
    (u["uGrain"] as THREE.IUniform).value = grade.grain;
    (u["uSeed"] as THREE.IUniform).value = seed;
  }

  dispose(): void {
    for (const { curve } of this.plans.values()) curve?.dispose();
    for (const { texture } of this.luts.values()) texture.dispose();
    this.plans.clear();
    this.luts.clear();
  }
}
