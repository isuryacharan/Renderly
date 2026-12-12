// Drawn scenes whose motion is known exactly (S9.5): the true picture at any time between two
// frames can be drawn, so what the retimer makes can be measured against it.

import type { Interpolation } from "@renderly/core";
import * as THREE from "three";
import { makeTarget, Pass } from "./gpu";
import { MemoryBudget } from "./memory";
import { Retimer } from "./retime";

export type BetweenScene = "pan" | "crossing" | "turn" | "zoom" | "fast" | "cut" | "still" | "fade";
const SCENES: BetweenScene[] = ["pan", "crossing", "turn", "zoom", "fast", "cut", "still", "fade"];

/** Layered value noise: a texture with detail at every size, like footage. */
const SCENE = /* glsl */ `
uniform int uScene;
uniform float uTime;
uniform float uSpan;
uniform vec2 uSize;
in vec2 vUv;
out vec4 fragColor;
float hash(vec2 p) { uvec2 q = uvec2(ivec2(p) + 4096) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u; return float(n >> 8) / 16777216.0; }
float noise(vec2 p) { vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
vec3 cloth(vec2 p, vec3 a, vec3 b) {
  float n = 0.45 * noise(p / 90.0) + 0.3 * noise(p / 31.0 + 7.0) + 0.25 * noise(p / 11.0 + 3.0);
  return mix(a, b, smoothstep(0.25, 0.75, n)); }
vec3 sceneAt(float time) {
  // Pixels of a picture 960 wide; motions are per source frame in those pixels.
  vec2 p = vUv * uSize * (960.0 / uSize.x);
  vec2 c = vec2(480.0, 270.0);
  vec3 dark = vec3(0.08, 0.16, 0.28), light = vec3(0.75, 0.72, 0.6);
  vec3 col;
  if (uScene == 0) col = cloth(p - vec2(12.0, 5.0) * time, dark, light);
  else if (uScene == 1) {
    col = cloth(p + vec2(6.0, 0.0) * time, dark, light);
    float d = length(p - c - vec2(16.0, 4.0) * (time - 0.5));
    vec3 ball = cloth(p - vec2(16.0, 4.0) * time + 900.0, vec3(0.6, 0.1, 0.05), vec3(1.0, 0.75, 0.3));
    col = mix(ball, col, smoothstep(99.0, 101.0, d));
  } else if (uScene == 2) {
    float a = radians(3.0) * time; vec2 q = p - c;
    col = cloth(mat2(cos(a), -sin(a), sin(a), cos(a)) * q + c, dark, light);
  } else if (uScene == 3) col = cloth((p - c) / (1.0 + 0.04 * time) + c, dark, light);
  else if (uScene == 4) col = cloth(p - vec2(60.0, 10.0) * time, dark, light);
  else if (uScene == 5) col = time < 1.0 ? cloth(p - vec2(8.0, 0.0) * time, dark, light)
    : cloth(p * 1.3 + 3000.0, vec3(0.5, 0.2, 0.3), vec3(0.15, 0.5, 0.35));
  else if (uScene == 6) col = cloth(p, dark, light);
  else col = cloth(p - vec2(10.0, 0.0) * time, dark, light) * (1.0 - 0.15 * time);
  return col;
}
/** Averaged over \`uSpan\` source frames round the time (one sample when it is 0). */
void main() {
  int n = uSpan > 0.0 ? 64 : 1;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < n; i++)
    sum += sceneAt(uTime + (uSpan > 0.0 ? ((float(i) + 0.5) / 64.0 - 0.5) * uSpan : 0.0));
  fragColor = vec4(sum / float(n), 1.0);
}`;

function setup(canvas: OffscreenCanvas, width: number, height: number) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
  renderer.autoClear = false;
  const pass = new Pass(SCENE, {
    uScene: { value: 0 },
    uTime: { value: 0 },
    uSpan: { value: 0 },
    uSize: { value: new THREE.Vector2(width, height) },
  });
  const draw = (scene: BetweenScene, time: number, target: THREE.WebGLRenderTarget, span = 0) => {
    (pass.uniforms["uSpan"] as THREE.IUniform).value = span;
    (pass.uniforms["uScene"] as THREE.IUniform).value = SCENES.indexOf(scene);
    (pass.uniforms["uTime"] as THREE.IUniform).value = time;
    pass.run(renderer, target);
    return [1, 1] as const;
  };
  const read = (target: THREE.WebGLRenderTarget) => {
    const half = new Uint16Array(target.width * target.height * 4);
    renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, half);
    return Float32Array.from(half, (v) => THREE.DataUtils.fromHalfFloat(v));
  };
  const dispose = () => {
    pass.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  };
  return { renderer, draw, read, dispose };
}

/** Peak signal to noise, in dB, leaving out a border motion brings in from outside. */
function psnr(a: Float32Array, b: Float32Array, width: number, height: number, border: number) {
  let sum = 0;
  let n = 0;
  for (let y = border; y < height - border; y++)
    for (let x = border; x < width - border; x++)
      for (let c = 0; c < 3; c++) {
        const i = (y * width + x) * 4 + c;
        sum += ((a[i] as number) - (b[i] as number)) ** 2;
        n++;
      }
  return sum === 0 ? 99 : Math.round(-100 * Math.log10(sum / n)) / 10;
}

/** PSNR of each way of making the pictures at 1/4, 1/2 and 3/4, against the true ones. */
export function betweenTest(
  canvas: OffscreenCanvas,
  scene: BetweenScene,
  width: number,
  height: number,
) {
  const lab = setup(canvas, width, height);
  const retimer = new Retimer(lab.renderer, new MemoryBudget(Infinity));
  const out = makeTarget(width, height);
  const truth = makeTarget(width, height);
  const result: Record<string, number[]> = {};
  const images: Record<string, Float32Array> = {};
  lab.draw(scene, 0, truth);
  const first = lab.read(truth);
  lab.draw(scene, 1, truth);
  const second = lab.read(truth);
  /** The most a blended picture is off the same mix worked out here, in 8-bit steps. */
  let blendError = 0;
  for (const interpolation of ["nearest", "blend", "flow"] as Interpolation[])
    result[interpolation] = [0.25, 0.5, 0.75].map((phase) => {
      retimer.draw(
        0,
        { interpolation, shutter: 0 },
        { id: "a", upload: (t) => lab.draw(scene, 0, t) },
        { id: "b", upload: (t) => lab.draw(scene, 1, t) },
        phase,
        4,
        out,
      );
      lab.draw(scene, phase, truth);
      const made = lab.read(out);
      const real = lab.read(truth);
      if (interpolation === "blend")
        made.forEach((v, i) => {
          const mixed = (first[i] as number) * (1 - phase) + (second[i] as number) * phase;
          blendError = Math.max(blendError, Math.abs(v - mixed) * 255);
        });
      if (phase === 0.5) {
        images[interpolation] = made;
        images["truth"] = real;
      }
      return psnr(made, real, width, height, Math.round(width / 12));
    });
  const measured = retimer.counts.measured;
  retimer.dispose();
  lab.dispose();
  return { result, blendError, measured, images: { width, height, ...images } };
}

/**
 * PSNR of the footage blur at normal speed (one source frame an output frame) against the scene
 * truly averaged over the open shutter, and of the picture left sharp.
 */
export function smearTest(
  canvas: OffscreenCanvas,
  scene: BetweenScene,
  shutter: number,
  width: number,
  height: number,
) {
  const lab = setup(canvas, width, height);
  const retimer = new Retimer(lab.renderer, new MemoryBudget(Infinity));
  const out = makeTarget(width, height);
  const frame = (id: string, time: number) => ({
    id,
    upload: (t: THREE.WebGLRenderTarget) => lab.draw(scene, time, t),
  });
  const a = frame("a", 0);
  const b = frame("b", 1);
  retimer.draw(0, { interpolation: "nearest", shutter }, a, b, 0, 1, out);
  const made = lab.read(out);
  lab.draw(scene, 0, out, shutter / 360);
  const truth = lab.read(out);
  lab.draw(scene, 0, out);
  const sharp = lab.read(out);
  retimer.dispose();
  lab.dispose();
  const border = Math.round(width / 12);
  return {
    blurred: psnr(made, truth, width, height, border),
    sharp: psnr(sharp, truth, width, height, border),
    images: { width, height, made, truth },
  };
}

/** GPU milliseconds (median) of measuring a pair, of one picture from it, and with the blur. */
export function betweenCost(canvas: OffscreenCanvas, width: number, height: number) {
  const lab = setup(canvas, width, height);
  const budget = new MemoryBudget(Infinity);
  const retimer = new Retimer(lab.renderer, budget);
  const out = makeTarget(width, height);
  const gl = lab.renderer.getContext();
  const run = (
    interpolation: Interpolation,
    shutter: number,
    fresh: boolean,
    count: number,
  ): number => {
    const times: number[] = [];
    const a = { id: "a", upload: (t: THREE.WebGLRenderTarget) => lab.draw("crossing", 0, t) };
    const b = { id: "b", upload: (t: THREE.WebGLRenderTarget) => lab.draw("crossing", 1, t) };
    // Batches, because a single frame is shorter than the timing of a read-back.
    for (let k = 0; k < 12; k++) {
      const start = performance.now();
      for (let i = 0; i < count; i++) {
        const turn = fresh ? `${k}.${i}` : "";
        const [p, q] = fresh
          ? [
              { ...a, id: `a${turn}` },
              { ...b, id: `b${turn}` },
            ]
          : [a, b];
        retimer.draw(0, { interpolation, shutter }, p, q, (i % 7) / 8 + 0.1, 4, out);
      }
      lab.renderer.setRenderTarget(out);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Float32Array(4));
      times.push((performance.now() - start) / count);
    }
    return times.sort((x, y) => x - y)[6] as number;
  };
  run("flow", 180, true, 2);
  const round = (v: number) => Math.round(v * 100) / 100;
  const result = {
    size: `${width}x${height}`,
    blendMs: round(run("blend", 0, false, 30)),
    flowMs: round(run("flow", 0, false, 30)),
    flowBlurMs: round(run("flow", 180, false, 30)),
    flowNewPairMs: round(run("flow", 0, true, 10)),
    memoryMB: Math.round(budget.used / 1048576),
  };
  retimer.dispose();
  lab.dispose();
  return result;
}
