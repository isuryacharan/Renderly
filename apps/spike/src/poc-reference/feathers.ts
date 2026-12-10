// Reference copy (R.5) of the owner's transitions proof of concept, unchanged but for this
// header, formatting and type-only imports: the scripted ports in packs/scripted are compared with it
// (`pnpm test:scripted`). A test fixture, never part of the app.
/* eslint-disable */
// @ts-nocheck

import * as THREE from "three";
import { NOISE, FULLSCREEN_VERT } from "./glsl";
import { type EffectDef, perspCamera, fullscreenPlane, disposeScene, mulberry32 } from "./types";

/**
 * Feathers flying: clip A is cut into a grid of ~1300 instanced, bendable quads.
 * A noisy left-to-right gust releases them; each tile stretches and morphs into a
 * feather silhouette (shaft, asymmetric vane, barbs, split notches) that still shows
 * its own piece of clip A, then flutters, tumbles and curls away on the wind in 3D.
 * Clip B is revealed underneath with a soft shadow where feathers just lifted off.
 */

const SCHEDULE = /* glsl */ `
uniform float uAspect;
const float FLIGHT = 0.5;
float releaseAt(vec2 cell){
  float n = snoise(vec3(cell * vec2(uAspect, 1.0) * 3.0, 4.2)) * 0.5 + 0.5;
  return clamp(cell.x * 0.6 + n * 0.4, 0.0, 1.0) * (1.0 - FLIGHT);
}
`;

const FEATHER_VERT = /* glsl */ `
attribute vec2 aCell;      // centre of this tile in frame uv
attribute vec4 aRand;
uniform float uProgress;
uniform float uTime;
uniform vec2 uCellSize;    // tile size in world units
uniform vec2 uCellUv;      // tile size in uv units
varying vec2 vLocal;
varying vec2 vTexUv;
varying float vMorph;
varying float vShade;
varying float vSeed;
${NOISE}
${SCHEDULE}

mat3 rotX(float a){ float s = sin(a), c = cos(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 rotY(float a){ float s = sin(a), c = cos(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 rotZ(float a){ float s = sin(a), c = cos(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }

void main(){
  vLocal = uv;
  vSeed = aRand.w;
  float age = clamp((uProgress - releaseAt(aCell)) / FLIGHT, 0.0, 1.0);
  float morph = smoothstep(0.0, 0.14, age);
  vMorph = morph;
  if (age <= 0.0 || age >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vShade = 1.0; vTexUv = aCell; return; }

  // tile → feather: stretch along its length, shrink away at the very end
  vec2 scale = mix(vec2(1.0), vec2(1.15, 2.3), morph) * (1.0 - smoothstep(0.82, 1.0, age));
  vec2 size = uCellSize * scale;
  vTexUv = clamp(aCell + (uv - 0.5) * uCellUv * scale, 0.0, 1.0);

  vec3 lp = vec3((uv.x - 0.5) * size.x, (uv.y - 0.5) * size.y, 0.0);
  // the vane curls and waves along its length
  float bend = (0.5 + aRand.x) * morph * (0.6 + 0.4 * sin(uTime * 3.0 + aRand.y * 6.2831));
  lp.z += bend * (uv.y - 0.5) * (uv.y - 0.5) * size.y * 1.6;
  lp.z += sin(uv.y * 6.0 + uTime * 5.0 + aRand.z * 10.0) * 0.08 * size.x * morph;

  // flutter and tumble
  float rz = (aRand.z - 0.5) * 3.5 * morph + sin(uTime * 2.0 + aRand.w * 10.0) * 0.5 * morph + morph * age * (aRand.x - 0.5) * 4.0;
  float rx = sin(uTime * 4.0 + aRand.y * 20.0) * 0.9 * morph + morph * age * 2.5;
  float ry = cos(uTime * 3.0 + aRand.x * 20.0) * 0.7 * morph;
  mat3 R = rotZ(rz) * rotY(ry) * rotX(rx);
  vec3 rp = R * lp;
  vec3 nrm = R * vec3(0.0, 0.0, 1.0);
  vShade = 0.6 + 0.4 * abs(dot(nrm, normalize(vec3(0.3, 0.5, 1.0))));

  // the gust: accelerate right and up, drift toward camera, sway
  float e = age * age;
  vec3 drift = vec3(1.9 + aRand.x * 1.0, 0.3 + aRand.y * 0.5, 0.15 + aRand.z * 0.4) * e;
  drift.x += sin(age * 6.0 + aRand.w * 6.2831) * 0.05 * age;
  drift.y += cos(age * 5.0 + aRand.x * 6.2831) * 0.07 * age;
  drift += vec3(snoise(vec3(aCell * 2.0, age * 1.5)), snoise(vec3(aCell * 2.0 + 5.0, age * 1.5)), 0.0) * 0.12 * age;

  vec3 start = vec3((aCell.x - 0.5) * uAspect, aCell.y - 0.5, 0.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(start + rp + drift, 1.0);
}
`;

const FEATHER_FRAG = /* glsl */ `
uniform sampler2D tA;
varying vec2 vLocal;
varying vec2 vTexUv;
varying float vMorph;
varying float vShade;
varying float vSeed;
${NOISE}

void main(){
  float x = (vLocal.x - 0.5) * 2.0;    // -1..1 across the vane
  float y = vLocal.y;                   // 0 = quill tip, 1 = feather tip
  float ax = abs(x);

  // vane outline: rounded tip, narrow base, one side slightly narrower
  float yy = clamp((y - 0.14) / 0.86, 0.0, 1.0);
  float width = pow(sin(3.14159265 * pow(yy, 0.8)), 0.65) * (x > 0.0 ? 0.95 : 0.78);
  float ragged = snoise(vec3(y * 26.0, x * 1.5, vSeed * 40.0)) * 0.07;
  float vane = smoothstep(width + 0.02, width - 0.05, ax + ragged * ax);

  // barbs sweep toward the tip; a few split notches near the edge
  float barb = fract(y * 24.0 - ax * 3.0 + vSeed * 3.0);
  float split = step(0.93, fract(y * 3.3 + vSeed * 5.0)) * smoothstep(0.35, 0.6, ax);
  vane *= 1.0 - split * smoothstep(0.85, 0.95, barb);
  // fluffy, see-through down at the base
  vane *= mix(0.55, 1.0, smoothstep(0.12, 0.35, y));

  float shaft = smoothstep(0.07, 0.025, ax) * step(y, 0.97);
  float shape = max(vane, shaft);
  float alpha = mix(1.0, shape, vMorph);
  if (alpha < 0.45) discard;

  vec3 col = texture2D(tA, vTexUv).rgb;
  float lines = 0.86 + 0.14 * sin(barb * 6.2831);
  col *= mix(1.0, lines * vShade, vMorph);
  col = mix(col, vec3(1.0, 0.98, 0.94), shaft * vMorph * 0.65);
  // a soft sheen along the edges catches the light
  col += vec3(1.0, 0.97, 0.9) * smoothstep(0.6, 1.0, ax / max(width, 0.01)) * 0.12 * vMorph;
  gl_FragColor = vec4(col, 1.0);
}
`;

const BG_FRAG = /* glsl */ `
uniform sampler2D tA;
uniform sampler2D tB;
uniform float uProgress;
uniform vec2 uGrid;
varying vec2 vUv;
${NOISE}
${SCHEDULE}
void main(){
  vec2 cell = (floor(vUv * uGrid) + 0.5) / uGrid;
  float age = (uProgress - releaseAt(cell)) / FLIGHT;
  vec3 a = texture2D(tA, vUv).rgb;
  vec3 b = texture2D(tB, vUv).rgb;
  // B sits in shadow right after its feather lifts off, then brightens
  b *= mix(0.6, 1.0, smoothstep(0.0, 0.3, age));
  gl_FragColor = vec4(age <= 0.0 ? a : b, 1.0);
}
`;

export const feathersEffect: EffectDef = {
  id: "feathers",
  name: "Feathers Flying",
  description:
    "A gust of wind turns clip A into hundreds of 3D feathers that flutter and tumble away, revealing clip B.",
  swatch:
    "linear-gradient(135deg, #f7f1e6 0%, #e9d9c0 25%, #c9a77c 45%, #7a6a8f 70%, #2b2f4a 100%)",
  bloom: 0.2,
  create(ctx) {
    const scene = new THREE.Scene();
    const camera = perspCamera(ctx.aspect);

    const cols = 48;
    const rows = Math.max(12, Math.round(cols / ctx.aspect));
    const count = cols * rows;

    const bgMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BG_FRAG,
      uniforms: {
        tA: { value: ctx.texA },
        tB: { value: ctx.texB },
        uProgress: { value: 0 },
        uAspect: { value: ctx.aspect },
        uGrid: { value: new THREE.Vector2(cols, rows) },
      },
      depthWrite: false,
    });
    const bg = fullscreenPlane(ctx.aspect, bgMat);
    bg.renderOrder = -1;
    scene.add(bg);

    // one bendable quad, instanced per tile
    const base = new THREE.PlaneGeometry(1, 1, 1, 12);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute("position", base.getAttribute("position"));
    geo.setAttribute("uv", base.getAttribute("uv"));
    const cells = new Float32Array(count * 2);
    const rands = new Float32Array(count * 4);
    const rand = mulberry32(1234);
    for (let y = 0, i = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++, i++) {
        cells[i * 2] = (x + 0.5) / cols;
        cells[i * 2 + 1] = (y + 0.5) / rows;
        for (let k = 0; k < 4; k++) rands[i * 4 + k] = rand();
      }
    }
    geo.setAttribute("aCell", new THREE.InstancedBufferAttribute(cells, 2));
    geo.setAttribute("aRand", new THREE.InstancedBufferAttribute(rands, 4));
    geo.instanceCount = count;

    const featherMat = new THREE.ShaderMaterial({
      vertexShader: FEATHER_VERT,
      fragmentShader: FEATHER_FRAG,
      uniforms: {
        tA: { value: ctx.texA },
        uProgress: { value: 0 },
        uTime: { value: 0 },
        uAspect: { value: ctx.aspect },
        uCellSize: { value: new THREE.Vector2(ctx.aspect / cols, 1 / rows) },
        uCellUv: { value: new THREE.Vector2(1 / cols, 1 / rows) },
      },
      side: THREE.DoubleSide,
    });
    const feathers = new THREE.Mesh(geo, featherMat);
    feathers.frustumCulled = false;
    scene.add(feathers);

    return {
      scene,
      camera,
      update(progress, time) {
        bgMat.uniforms.uProgress.value = progress;
        featherMat.uniforms.uProgress.value = progress;
        featherMat.uniforms.uTime.value = time;
      },
      dispose() {
        base.dispose();
        disposeScene(scene);
      },
    };
  },
};
