// Pictures between two source frames, and blur along the footage's own motion (S9.5, decision
// 0052). The preview, export and the tests all draw a retimed layer through this one class.
//
// A retimed layer keeps the frame on screen (A) and the one after it in playing order (B). At a
// time `phase` of the way from A to B its picture is
//   - nearest: A;
//   - blend: A and B mixed;
//   - flow: A and B each moved along the measured motion (flow.ts) to where it has got to, and
//     mixed. Where the two disagree (something uncovered, or a motion not followed) the picture
//     falls back to the nearer frame.
// Across a cut there is nothing between: A holds until B's time. The footage blur averages the
// picture along the measured motion over the shutter's share of an output frame.
//
// All of it is a pure function of the two frames, the phase and the settings. The flow of a pair
// is measured once and kept while the pair is on screen. Targets are reserved in the GPU budget;
// when one is refused the layer shows A, as without the setting.

import type { Interpolation } from "@renderly/core";
import * as THREE from "three";
import { FlowField, FlowMeter, flowBytes, flowGrid, set } from "./flow";
import { makeTarget, Pass } from "./gpu";
import { halfFloatTargetBytes, type MemoryBudget } from "./memory";

/** Samples along the longest footage blur. */
const BLUR_SAMPLES = 32;
/** Cells of the grid under one tile of the velocity maximum. */
const TILE = 12;

const LOOK = /* glsl */ `
uniform sampler2D tFlow;
uniform sampler2D tTrust;
uniform sampler2D tCut;
uniform vec2 uShare;
uniform vec2 uGrid;
uniform float uPhase;
vec2 inBox(vec2 uv) { return 0.5 + (uv - 0.5) * uShare; }
vec2 fromBox(vec2 uv) { return 0.5 + (uv - 0.5) / uShare; }
/** Where the part shown at \`uv\` at the phase was in A (xy) and is in B (zw). */
vec4 origins(vec2 uv) {
  vec2 a = uv, b = uv;
  for (int k = 0; k < 4; k++) {
    a = uv - uPhase * textureLod(tFlow, a, 0.0).xy / uGrid;
    b = uv - (1.0 - uPhase) * textureLod(tFlow, b, 0.0).zw / uGrid;
  }
  return vec4(a, b);
}`;

const BETWEEN = /* glsl */ `
uniform sampler2D tA;
uniform sampler2D tB;
uniform int uMode;
in vec2 vUv;
out vec4 fragColor;
${LOOK}
void main() {
  vec4 a = textureLod(tA, vUv, 0.0);
  vec2 uv = fromBox(vUv);
  if (uPhase <= 0.0 || texelFetch(tCut, ivec2(0), 0).x > 0.5 || any(lessThan(uv, vec2(0.0))) ||
      any(greaterThan(uv, vec2(1.0)))) {
    fragColor = a;
    return;
  }
  vec4 b = textureLod(tB, vUv, 0.0);
  if (uMode == 1) {
    fragColor = mix(a, b, uPhase);
    return;
  }
  vec4 from = origins(uv);
  // One answer followed from A, one from B; each reads both frames.
  vec2 toB = from.xy + textureLod(tFlow, from.xy, 0.0).xy / uGrid;
  vec2 toA = from.zw + textureLod(tFlow, from.zw, 0.0).zw / uGrid;
  vec4 a1 = textureLod(tA, inBox(clamp(from.xy, 0.0, 1.0)), 0.0);
  vec4 b1 = textureLod(tB, inBox(clamp(toB, 0.0, 1.0)), 0.0);
  vec4 b2 = textureLod(tB, inBox(clamp(from.zw, 0.0, 1.0)), 0.0);
  vec4 a2 = textureLod(tA, inBox(clamp(toA, 0.0, 1.0)), 0.0);
  vec3 d1 = a1.rgb - b1.rgb, d2 = a2.rgb - b2.rgb;
  float w1 = textureLod(tTrust, from.xy, 0.0).x * exp(-dot(d1, d1) * 60.0);
  float w2 = textureLod(tTrust, from.zw, 0.0).y * exp(-dot(d2, d2) * 60.0);
  vec4 sum = w1 * mix(a1, b1, uPhase) + w2 * mix(a2, b2, uPhase);
  float total = w1 + w2;
  // Beside a moving edge both answers may follow the wrong side. A motion found nearby may fit:
  // the one that carries A's colour to B's best.
  if (total < 1.0) {
    vec4 found = vec4(0.0);
    float least = 1e9;
    for (int ring = 1; ring <= 2; ring++)
      for (int k = 0; k < 8; k++) {
        float turn = float(k) * 0.785398;
        vec2 at = clamp(uv + float(ring) * 5.0 * vec2(cos(turn), sin(turn)) / uGrid, 0.0, 1.0);
        vec4 f = textureLod(tFlow, at, 0.0) * vec4(1.0, 1.0, -1.0, -1.0);
        for (int way = 0; way < 2; way++) {
          vec2 v = (way == 0 ? f.xy : f.zw) / uGrid;
          vec4 ca = textureLod(tA, inBox(clamp(uv - uPhase * v, 0.0, 1.0)), 0.0);
          vec4 cb = textureLod(tB, inBox(clamp(uv + (1.0 - uPhase) * v, 0.0, 1.0)), 0.0);
          vec3 d = ca.rgb - cb.rgb;
          float cost = dot(d, d);
          if (cost < least) { least = cost; found = mix(ca, cb, uPhase); }
        }
      }
    float w = (1.0 - total) * exp(-least * 60.0);
    sum += w * found;
    total += w;
  }
  // What nothing explains fades from one frame to the other.
  const float FLOOR = 0.02;
  fragColor = (sum + FLOOR * mix(a, b, uPhase)) / (total + FLOOR);
}`;

/** The motion shown at the phase, in shares of the picture per output frame's open shutter. */
const VELOCITY = /* glsl */ `
uniform float uOpen;
in vec2 vUv;
out vec4 fragColor;
${LOOK}
void main() {
  vec4 from = origins(vUv);
  float wa = textureLod(tTrust, from.xy, 0.0).x + 1e-3, wb = textureLod(tTrust, from.zw, 0.0).y + 1e-3;
  vec2 v = (wa * textureLod(tFlow, from.xy, 0.0).xy - wb * textureLod(tFlow, from.zw, 0.0).zw) / (wa + wb);
  // A motion neither direction vouches for is not blurred along.
  v *= smoothstep(0.0, 0.5, max(wa, wb));
  fragColor = vec4(v / uGrid * uOpen, 0.0, 1.0);
}`;

/** The longest velocity of each tile, then of the 3 × 3 tiles round it. */
const LONGEST = /* glsl */ `
uniform sampler2D tVelocity;
uniform int uTile;
uniform vec2 uAspect;
out vec4 fragColor;
void main() {
  ivec2 size = textureSize(tVelocity, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 first = uTile > 1 ? p * uTile : p - 1;
  int n = uTile > 1 ? uTile : 3;
  vec2 best = vec2(0.0);
  float longest = -1.0;
  for (int j = 0; j < n; j++)
    for (int i = 0; i < n; i++) {
      vec2 v = texelFetch(tVelocity, clamp(first + ivec2(i, j), ivec2(0), size - 1), 0).xy;
      float l = dot(v * uAspect, v * uAspect);
      if (l > longest) { longest = l; best = v; }
    }
  fragColor = vec4(best, 0.0, 1.0);
}`;

/**
 * The picture averaged over the shutter. At each moment a point shows what moves over it then: a
 * part that its own motion carries here, or, where nothing does, what is there now (or, under a
 * moving part, the nearest thing beside it: what it hides is not in the picture).
 */
const SMEAR = /* glsl */ `
uniform sampler2D tPicture;
uniform sampler2D tVelocity;
uniform sampler2D tLongest;
uniform sampler2D tCut;
uniform vec2 uShare;
uniform vec2 uPixels;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec4 here = textureLod(tPicture, vUv, 0.0);
  vec2 uv = 0.5 + (vUv - 0.5) / uShare;
  fragColor = here;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0))) ||
      texelFetch(tCut, ivec2(0), 0).x > 0.5) return;
  vec2 along = textureLod(tLongest, uv, 0.0).xy;
  float length_ = length(along * uPixels);
  if (length_ < 0.5) return;
  vec2 dir = along * uPixels / length_;
  float own = abs(dot(textureLod(tVelocity, uv, 0.0).xy * uPixels, dir));
  int n = min(${BLUR_SAMPLES}, int(ceil(length_ * 0.5)) * 2);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < n; i++) {
    float s = (float(i) + 0.5) / float(n) - 0.5;
    vec2 at = clamp(uv + along * s, 0.0, 1.0);
    vec4 there = textureLod(tPicture, 0.5 + (at - 0.5) * uShare, 0.0);
    float reach = 2.0 * abs(s) * length_;
    float theirs = abs(dot(textureLod(tVelocity, at, 0.0).xy * uPixels, dir));
    float covers = smoothstep(reach - 1.5, reach + 0.5, theirs);
    float mine = smoothstep(reach - 1.5, reach + 0.5, own);
    sum += mix(mix(here, there, mine), there, covers);
  }
  fragColor = sum / float(n);
}`;

export interface RetimeSettings {
  interpolation: Interpolation;
  /** The shutter in degrees; 0 for no footage blur. */
  shutter: number;
}

/** One source frame a layer needs: `id` names its picture, `upload` draws it and gives its share. */
export interface RetimeFrame {
  id: string;
  upload: (target: THREE.WebGLRenderTarget) => readonly [number, number];
}

interface Picture {
  target: THREE.WebGLRenderTarget;
  id: string | null;
  share: readonly [number, number];
}

interface LayerPictures {
  width: number;
  height: number;
  a: Picture;
  b: Picture;
  field: FlowField | null;
  measured: string | null;
  blur: {
    picture: THREE.WebGLRenderTarget;
    velocity: THREE.WebGLRenderTarget;
    tiles: THREE.WebGLRenderTarget;
    longest: THREE.WebGLRenderTarget;
  } | null;
}

const texture = () => ({ value: null as THREE.Texture | null });
const vec2 = () => ({ value: new THREE.Vector2() });
const look = () => ({
  tFlow: texture(),
  tTrust: texture(),
  tCut: texture(),
  uShare: vec2(),
  uGrid: vec2(),
  uPhase: { value: 0 },
});

export class Retimer {
  private readonly layers = new Map<number, LayerPictures>();
  private meter: FlowMeter | null = null;
  private readonly between = new Pass(BETWEEN, {
    ...look(),
    tA: texture(),
    tB: texture(),
    uMode: { value: 0 },
  });
  private readonly velocity = new Pass(VELOCITY, { ...look(), uOpen: { value: 0 } });
  private readonly longest = new Pass(LONGEST, {
    tVelocity: texture(),
    uTile: { value: 1 },
    uAspect: vec2(),
  });
  private readonly smear = new Pass(SMEAR, {
    tPicture: texture(),
    tVelocity: texture(),
    tLongest: texture(),
    tCut: texture(),
    uShare: vec2(),
    uPixels: vec2(),
  });
  /** Pairs measured and pictures made since the start, for the statistics. */
  readonly counts = { measured: 0, drawn: 0, refused: 0 };

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    private readonly name = "",
  ) {}

  /**
   * Draws the picture of `layer` into `out`: `a` is the frame on screen, `b` the next one when it
   * has arrived, `phase` how far between them the time is (0 to 1), and `frames` how many output
   * frames pass from `a` to `b` (what the blur's shutter is a share of). Returns the share of
   * `out` the picture covers, or null when the GPU budget has no room: draw `a` alone then.
   */
  draw(
    layer: number,
    settings: RetimeSettings,
    a: RetimeFrame,
    b: RetimeFrame | null,
    phase: number,
    frames: number,
    out: THREE.WebGLRenderTarget,
  ): readonly [number, number] | null {
    const pictures = this.pictures(layer, out.width, out.height);
    if (!pictures) return null;
    // The next frame of before is the one on screen now: its picture is already here.
    if (pictures.a.id !== a.id && pictures.b.id === a.id)
      [pictures.a, pictures.b] = [pictures.b, pictures.a];
    this.load(pictures.a, a);
    const share = pictures.a.share;
    const blurs = settings.shutter > 0 && b !== null && frames > 0;
    const at = b && settings.interpolation !== "nearest" ? Math.min(1, Math.max(0, phase)) : 0;
    if (!b || (at <= 0 && !blurs)) {
      this.copy(pictures.a, out);
      return share;
    }
    this.load(pictures.b, b);
    const field = this.measure(layer, pictures);
    if (!field) return null;
    const blur = blurs ? this.blurTargets(layer, pictures) : null;
    if (blurs && !blur) return null;
    this.counts.drawn++;
    const grid: [number, number] = [field.grid.width, field.grid.height];
    const seen = {
      tFlow: field.flow,
      tTrust: field.trust.texture,
      tCut: field.cut.texture,
      uShare: [share[0], share[1]] as [number, number],
      uGrid: grid,
      uPhase: at,
    };
    set(this.between, {
      ...seen,
      tA: pictures.a.target.texture,
      tB: pictures.b.target.texture,
      uMode: settings.interpolation === "flow" ? 2 : 1,
    });
    this.between.run(this.renderer, blur ? blur.picture : out);
    if (!blur) return share;
    const pixels: [number, number] = [out.width * share[0], out.height * share[1]];
    set(this.velocity, { ...seen, uOpen: settings.shutter / 360 / frames });
    this.velocity.run(this.renderer, blur.velocity);
    set(this.longest, { tVelocity: blur.velocity.texture, uTile: TILE, uAspect: grid });
    this.longest.run(this.renderer, blur.tiles);
    set(this.longest, { tVelocity: blur.tiles.texture, uTile: 1, uAspect: grid });
    this.longest.run(this.renderer, blur.longest);
    set(this.smear, {
      tPicture: blur.picture.texture,
      tVelocity: blur.velocity.texture,
      tLongest: blur.longest.texture,
      tCut: field.cut.texture,
      uShare: [share[0], share[1]],
      uPixels: pixels,
    });
    this.smear.run(this.renderer, out);
    return share;
  }

  /** Forgets a layer's pictures (it no longer shows a retimed clip) and gives its memory back. */
  release(layer: number): void {
    const held = this.layers.get(layer);
    if (!held) return;
    held.a.target.dispose();
    held.b.target.dispose();
    held.field?.dispose();
    if (held.blur) for (const target of Object.values(held.blur)) target.dispose();
    this.layers.delete(layer);
    for (const part of ["pictures", "flow", "blur"]) this.budget.release(this.key(layer, part));
  }

  /** Releases every layer not in `layers`. */
  keepOnly(layers: ReadonlySet<number>): void {
    for (const layer of [...this.layers.keys()]) if (!layers.has(layer)) this.release(layer);
  }

  releaseAll(): void {
    this.keepOnly(new Set());
  }

  dispose(): void {
    this.releaseAll();
    this.meter?.dispose();
    for (const pass of [this.between, this.velocity, this.longest, this.smear]) pass.dispose();
  }

  private key(layer: number, part: string): string {
    return `${this.name}retime ${part} ${layer}`;
  }

  private load(picture: Picture, frame: RetimeFrame): void {
    if (picture.id === frame.id) return;
    picture.share = frame.upload(picture.target);
    picture.id = frame.id;
  }

  /** A as it is: the first case of the shader, whatever the other textures hold. */
  private copy(a: Picture, out: THREE.WebGLRenderTarget): void {
    const t = a.target.texture;
    set(this.between, {
      tA: t,
      tB: t,
      tFlow: t,
      tTrust: t,
      tCut: t,
      uShare: [1, 1],
      uGrid: [1, 1],
      uPhase: 0,
      uMode: 0,
    });
    this.between.run(this.renderer, out);
  }

  private pictures(layer: number, width: number, height: number): LayerPictures | null {
    const held = this.layers.get(layer);
    if (held && held.width === width && held.height === height) return held;
    this.release(layer);
    if (!this.reserve(layer, "pictures", 2 * halfFloatTargetBytes(width, height))) return null;
    const picture = (): Picture => ({ target: makeTarget(width, height), id: null, share: [1, 1] });
    const made: LayerPictures = {
      width,
      height,
      a: picture(),
      b: picture(),
      field: null,
      measured: null,
      blur: null,
    };
    this.layers.set(layer, made);
    return made;
  }

  /** The pair's flow, measured when the pair is new. */
  private measure(layer: number, pictures: LayerPictures): FlowField | null {
    const { a, b, width, height } = pictures;
    const grid = flowGrid(
      Math.max(1, Math.round(width * a.share[0])),
      Math.max(1, Math.round(height * a.share[1])),
    );
    const pair = `${a.id}>${b.id}`;
    let field = pictures.field;
    if (!field || field.grid.width !== grid.width || field.grid.height !== grid.height) {
      field?.dispose();
      pictures.field = null;
      pictures.measured = null;
      if (!this.reserve(layer, "flow", flowBytes(grid))) return null;
      field = pictures.field = new FlowField(grid);
    }
    if (pictures.measured !== pair) {
      this.meter ??= new FlowMeter(this.renderer);
      this.meter.measure(field, a.target.texture, b.target.texture, a.share);
      pictures.measured = pair;
      this.counts.measured++;
    }
    return field;
  }

  private blurTargets(layer: number, pictures: LayerPictures) {
    const grid = (pictures.field as FlowField).grid;
    const tiles = {
      width: Math.ceil(grid.width / TILE),
      height: Math.ceil(grid.height / TILE),
    };
    const held = pictures.blur;
    if (held && held.velocity.width === grid.width && held.velocity.height === grid.height)
      return held;
    if (held) for (const target of Object.values(held)) target.dispose();
    pictures.blur = null;
    const bytes =
      halfFloatTargetBytes(pictures.width, pictures.height) +
      halfFloatTargetBytes(grid.width, grid.height) +
      2 * halfFloatTargetBytes(tiles.width, tiles.height);
    if (!this.reserve(layer, "blur", bytes)) return null;
    pictures.blur = {
      picture: makeTarget(pictures.width, pictures.height),
      velocity: makeTarget(grid.width, grid.height),
      tiles: makeTarget(tiles.width, tiles.height),
      longest: makeTarget(tiles.width, tiles.height),
    };
    return pictures.blur;
  }

  private reserve(layer: number, part: string, bytes: number): boolean {
    if (this.budget.reserve(this.key(layer, part), bytes)) return true;
    this.counts.refused++;
    return false;
  }
}
