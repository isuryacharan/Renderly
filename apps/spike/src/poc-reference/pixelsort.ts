// Reference copy (R.5) of the owner's transitions proof of concept, unchanged but for this
// header, formatting and type-only imports: the scripted ports in packs/scripted are compared with it
// (`pnpm test:scripted`). A test fixture, never part of the app.
/* eslint-disable */
// @ts-nocheck

import * as THREE from "three";
import { FULLSCREEN_VERT } from "./glsl";
import {
  type EffectDef,
  orthoCamera,
  fullscreenPlane,
  disposeScene,
  GpuPass,
  PingPong,
} from "./types";

/**
 * Pixel Sort: a real glitch-art pixel sort, done on the GPU every frame.
 *
 * Within each column, every run of pixels whose brightness is inside a threshold window
 * becomes a "span", and each span is sorted by brightness. On a GPU:
 *  1. mark span starts (a pixel outside the window is a span of its own),
 *  2. Hillis–Steele prefix sum of the start flags → a span index per pixel (log2 N passes),
 *  3. key = spanIndex + brightness, so one global sort keeps spans in place and sorts inside them,
 *  4. bitonic sort of every column by key (log2 N · (log2 N + 1) / 2 passes).
 * That's ~60 full-screen passes per sorted image at 720p, on float32 targets.
 *
 * The transition lowers the threshold for A until each column is one sorted gradient,
 * crossfades to B's fully sorted state, then raises the threshold so B "un-sorts".
 * With the window at [1, 1] nothing moves, so the first and last frames are exact.
 */

const INIT = /* glsl */ `
uniform sampler2D tSrc;
uniform float uLo;
uniform int uH;            // real (unpadded) height
uniform vec2 uSize;        // sort target size (width, padded height)
varying vec2 vUv;
float lum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
bool inWindow(vec3 c){ return lum(c) >= uLo; }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (p.y >= uH) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }   // padding: own span
  vec2 uv = (vec2(p) + 0.5) / vec2(uSize.x, float(uH));
  vec3 c = texture2D(tSrc, uv).rgb;
  vec3 prev = texture2D(tSrc, uv - vec2(0.0, 1.0 / float(uH))).rgb;
  bool start = p.y == 0 || !inWindow(c) || !inWindow(prev);
  gl_FragColor = vec4(c, start ? 1.0 : 0.0);
}
`;

const SCAN = /* glsl */ `
uniform sampler2D tSrc;
uniform int uOffset;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 v = texelFetch(tSrc, p, 0);
  if (p.y >= uOffset) v.a += texelFetch(tSrc, ivec2(p.x, p.y - uOffset), 0).a;
  gl_FragColor = v;
}
`;

const KEY = /* glsl */ `
uniform sampler2D tSrc;
uniform float uLo;
uniform int uH;
float lum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 v = texelFetch(tSrc, p, 0);
  float l = lum(v.rgb);
  // columns are grouped into random-width bands that sort in opposite directions,
  // which tears smooth gradients into streaks instead of leaving them in order
  float band = floor(float(p.x) / (6.0 + 30.0 * fract(sin(floor(float(p.x) / 36.0) * 12.9898) * 43758.5)));
  bool flip = fract(sin(band * 78.233 + float(p.x / 36) * 3.1) * 43758.5) > 0.5;
  float sortKey = flip ? 1.0 - clamp(l, 0.0, 1.0) : clamp(l, 0.0, 1.0);
  // padding rows sort to the end; pixels outside the window keep a fixed key
  float key = p.y >= uH ? 1e6 + float(p.y) : v.a + (l >= uLo ? sortKey * 0.999 : 0.0);
  gl_FragColor = vec4(v.rgb, key);
}
`;

const BITONIC = /* glsl */ `
uniform sampler2D tSrc;
uniform int uK;
uniform int uJ;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  int i = p.y;
  int l = i ^ uJ;
  vec4 a = texelFetch(tSrc, p, 0);
  vec4 b = texelFetch(tSrc, ivec2(p.x, l), 0);
  bool ascending = (i & uK) == 0;
  bool keepMin = (i < l) == ascending;
  bool aSmaller = a.a <= b.a;
  gl_FragColor = (keepMin == aSmaller) ? a : b;
}
`;

const DISPLAY = /* glsl */ `
uniform sampler2D tA;
uniform sampler2D tB;
uniform sampler2D tSortA;
uniform sampler2D tSortB;
uniform float uMix;
uniform float uSortA;     // 0 = show the original full-res frame, 1 = show the sorted one
uniform float uSortB;
uniform float uYScale;    // real height / padded height
varying vec2 vUv;
void main(){
  vec2 uv = vec2(vUv.x, vUv.y * uYScale);
  vec3 a = mix(texture2D(tA, vUv).rgb, texture2D(tSortA, uv).rgb, uSortA);
  vec3 b = mix(texture2D(tB, vUv).rgb, texture2D(tSortB, uv).rgb, uSortB);
  gl_FragColor = vec4(mix(a, b, uMix), 1.0);
}
`;

/** Sorts one image into its own ping-pong pair; the result ends up in `pp.read`. */
class Sorter {
  readonly pp: PingPong;
  constructor(
    private w: number,
    private h: number,
    private n: number,
    private passes: { init: GpuPass; scan: GpuPass; key: GpuPass; bitonic: GpuPass },
  ) {
    this.pp = new PingPong(w, n, { type: THREE.FloatType, filter: THREE.NearestFilter });
  }

  sort(renderer: THREE.WebGLRenderer, src: THREE.Texture, lo: number): THREE.Texture {
    const { init, scan, key, bitonic } = this.passes;
    const pp = this.pp;
    init.uniforms.tSrc.value = src;
    init.uniforms.uLo.value = lo;
    init.uniforms.uH.value = this.h;
    init.uniforms.uSize.value.set(this.w, this.n);
    init.run(renderer, pp.write);
    pp.swap();

    for (let off = 1; off < this.n; off *= 2) {
      scan.uniforms.tSrc.value = pp.read.texture;
      scan.uniforms.uOffset.value = off;
      scan.run(renderer, pp.write);
      pp.swap();
    }

    key.uniforms.tSrc.value = pp.read.texture;
    key.uniforms.uLo.value = lo;
    key.uniforms.uH.value = this.h;
    key.run(renderer, pp.write);
    pp.swap();

    for (let k = 2; k <= this.n; k *= 2) {
      for (let j = k / 2; j >= 1; j /= 2) {
        bitonic.uniforms.tSrc.value = pp.read.texture;
        bitonic.uniforms.uK.value = k;
        bitonic.uniforms.uJ.value = j;
        bitonic.run(renderer, pp.write);
        pp.swap();
      }
    }
    return pp.read.texture;
  }
}

export const pixelSortEffect: EffectDef = {
  id: "pixelsort",
  name: "Pixel Sort",
  description:
    "A real GPU pixel sort (prefix-sum scan plus bitonic sort, about 60 passes per frame). Clip A melts into sorted light streaks, then clip B un-sorts out of them.",
  swatch: "linear-gradient(90deg, #ff3d7f, #ffb23d, #fff4c2, #3dd6ff, #6a3dff, #ff3d7f)",
  bloom: 0,
  create(ctx) {
    const { renderer } = ctx;
    const scene = new THREE.Scene();
    const camera = orthoCamera(ctx.aspect);

    // full width, half height: streaks run vertically, so vertical resolution matters less
    const w = ctx.width;
    const h = Math.round(ctx.height / 2);
    const n = 2 ** Math.ceil(Math.log2(h));
    const passes = {
      init: new GpuPass(INIT, {
        tSrc: { value: null },
        uLo: { value: 1 },
        uH: { value: h },
        uSize: { value: new THREE.Vector2() },
      }),
      scan: new GpuPass(SCAN, { tSrc: { value: null }, uOffset: { value: 1 } }),
      key: new GpuPass(KEY, { tSrc: { value: null }, uLo: { value: 1 }, uH: { value: h } }),
      bitonic: new GpuPass(BITONIC, { tSrc: { value: null }, uK: { value: 2 }, uJ: { value: 1 } }),
    };
    const sorterA = new Sorter(w, h, n, passes);
    const sorterB = new Sorter(w, h, n, passes);

    const display = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: DISPLAY,
      uniforms: {
        tA: { value: ctx.texA },
        tB: { value: ctx.texB },
        tSortA: { value: null },
        tSortB: { value: null },
        uMix: { value: 0 },
        uSortA: { value: 0 },
        uSortB: { value: 0 },
        uYScale: { value: h / n },
      },
      depthTest: false,
      depthWrite: false,
    });
    scene.add(fullscreenPlane(ctx.aspect, display));

    // threshold: 1 = nothing sorted, 0 = whole column is one sorted span
    const easeInOut = (x: number) => x * x * (3 - 2 * x);

    return {
      scene,
      camera,
      update(progress) {
        const u = display.uniforms;
        const loA = 1 - easeInOut(Math.min(1, progress / 0.5));
        const loB = easeInOut(Math.max(0, (progress - 0.5) / 0.5));
        u.uMix.value = Math.min(1, Math.max(0, (progress - 0.44) / 0.12));
        // only sort what is on screen; both are sorted during the crossfade
        if (progress < 0.56) u.tSortA.value = sorterA.sort(renderer, ctx.texA, loA);
        if (progress > 0.44) u.tSortB.value = sorterB.sort(renderer, ctx.texB, loB);
        // near the untouched threshold, show the full-res original (the sort runs at half height)
        u.uSortA.value = Math.min(1, (1 - loA) / 0.08);
        u.uSortB.value = Math.min(1, (1 - loB) / 0.08);
        renderer.setRenderTarget(null);
      },
      dispose() {
        disposeScene(scene);
        Object.values(passes).forEach((p) => p.dispose());
        sorterA.pp.dispose();
        sorterB.pp.dispose();
      },
    };
  },
};
