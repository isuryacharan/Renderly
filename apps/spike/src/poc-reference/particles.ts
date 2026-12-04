// Reference copy (S3.9) of the owner's transitions proof of concept, unchanged but for this
// header, formatting and type-only imports: the scripted ports in packs/scripted are compared with it
// (`pnpm test:scripted`). A test fixture, never part of the app.
/* eslint-disable */
// @ts-nocheck

import * as THREE from "three";
import { NOISE, FULLSCREEN_VERT } from "./glsl";
import { type EffectDef, perspCamera, fullscreenPlane, disposeScene, mulberry32 } from "./types";

/**
 * Particle disintegrate: the frame is a grid of ~50-100k GPU points. A noisy sweep
 * releases each cell; it lifts off as a particle coloured from clip A, swirls through
 * a vortex with turbulence and depth, recolours to clip B mid-flight and lands back in
 * its own cell. A background plane shows A for cells not yet released, B for cells
 * that have landed, and darkness in between, so the image is pixel-exact at rest.
 */

// Shared release schedule. FLIGHT is the share of the transition one particle spends in the air.
const SCHEDULE = /* glsl */ `
uniform float uAspect;
const float FLIGHT = 0.42;
float releaseAt(vec2 cell){
  float n = snoise(vec3(cell * vec2(uAspect, 1.0) * 2.5, 1.7)) * 0.5 + 0.5;
  return clamp(cell.x * 0.55 + n * 0.45, 0.0, 1.0) * (1.0 - FLIGHT);
}
`;

const POINT_VERT = /* glsl */ `
attribute vec2 aCell;
attribute vec4 aRand;
uniform sampler2D tA;
uniform sampler2D tB;
uniform float uProgress;
uniform float uTime;
uniform float uCellPx;
uniform float uCamDist;
varying vec3 vColor;
varying float vShape;
${NOISE}
${SCHEDULE}

void main(){
  float lt = clamp((uProgress - releaseAt(aCell)) / FLIGHT, 0.0, 1.0);
  if (lt <= 0.0 || lt >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }

  float arc = sin(3.14159265 * lt);           // 0 at take-off and landing, 1 mid-flight
  vec3 pos = vec3((aCell.x - 0.5) * uAspect, aCell.y - 0.5, 0.0);

  // vortex swirl around the frame centre (returns to 0 at landing)
  float ang = arc * (1.2 + aRand.x * 2.4) * (1.0 - 0.25 * length(pos.xy));
  float s = sin(ang), c = cos(ang);
  pos.xy = mat2(c, -s, s, c) * pos.xy;

  // turbulence, depth and a little wind
  vec3 seed = vec3(aCell * 3.0, uTime * 0.25 + aRand.y * 10.0);
  vec3 turb = vec3(snoise(seed), snoise(seed + 17.0), snoise(seed + 31.0));
  pos += turb * vec3(0.22, 0.22, 0.35) * arc;
  pos.z += arc * (0.05 + aRand.z * 0.3);
  pos.x += arc * 0.18 * (aRand.w - 0.3);

  // colour: A at take-off, B on landing, energised mid-flight
  vec3 ca = texture2D(tA, aCell).rgb;
  vec3 cb = texture2D(tB, aCell).rgb;
  vec3 col = mix(ca, cb, smoothstep(0.35, 0.65, lt));
  vec3 energy = mix(vec3(0.35, 0.65, 1.0), vec3(1.0, 0.45, 0.9), aRand.y);
  col = mix(col, energy * (0.3 + dot(col, vec3(0.333))), arc * 0.25);
  // a few sparks run hot enough to bloom, the rest stay close to the source colour
  float spark = step(0.9, aRand.z);
  vColor = col * (1.0 + arc * (0.15 + spark * 1.8));
  vShape = smoothstep(0.0, 0.15, min(lt, 1.0 - lt));

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = uCellPx * 1.08 * mix(1.0, 0.45 + aRand.x * 0.9, arc);
  gl_PointSize = size * (uCamDist / -mv.z);
}
`;

const POINT_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vShape;
void main(){
  vec2 c = gl_PointCoord - 0.5;
  // square when sitting in its cell, round glowing dot in flight
  float d = mix(max(abs(c.x), abs(c.y)), length(c), vShape);
  float a = 1.0 - smoothstep(0.42, 0.5, d);
  a *= mix(1.0, smoothstep(0.5, 0.05, length(c)), vShape * 0.6);
  if (a < 0.02) discard;
  gl_FragColor = vec4(vColor, a);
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
  float lt = (uProgress - releaseAt(cell)) / FLIGHT;
  vec3 a = texture2D(tA, vUv).rgb;
  vec3 b = texture2D(tB, vUv).rgb;
  vec3 col = lt <= 0.0 ? a : (lt >= 1.0 ? b : mix(a, b, lt) * 0.12);
  gl_FragColor = vec4(col, 1.0);
}
`;

export const particlesEffect: EffectDef = {
  id: "particles",
  name: "Particle Disintegrate",
  description:
    "Clip A breaks into ~100k glowing particles that swirl through a vortex and reassemble as clip B.",
  swatch:
    "radial-gradient(circle at 50% 50%, #ffffff 0%, #8fd3ff 12%, #6a5cff 32%, #d14bd8 52%, #0b0b1a 78%)",
  bloom: 0.5,
  create(ctx) {
    const scene = new THREE.Scene();
    const camera = perspCamera(ctx.aspect);

    const cols = Math.max(64, Math.round(ctx.width / 5));
    const rows = Math.max(36, Math.round(cols / ctx.aspect));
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
    scene.add(fullscreenPlane(ctx.aspect, bgMat));

    const cells = new Float32Array(count * 2);
    const rands = new Float32Array(count * 4);
    const rand = mulberry32(42);
    for (let y = 0, i = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++, i++) {
        cells[i * 2] = (x + 0.5) / cols;
        cells[i * 2 + 1] = (y + 0.5) / rows;
        for (let k = 0; k < 4; k++) rands[i * 4 + k] = rand();
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setAttribute("aCell", new THREE.BufferAttribute(cells, 2));
    geo.setAttribute("aRand", new THREE.BufferAttribute(rands, 4));

    const pointMat = new THREE.ShaderMaterial({
      vertexShader: POINT_VERT,
      fragmentShader: POINT_FRAG,
      uniforms: {
        tA: { value: ctx.texA },
        tB: { value: ctx.texB },
        uProgress: { value: 0 },
        uTime: { value: 0 },
        uAspect: { value: ctx.aspect },
        uCellPx: { value: ctx.height / rows },
        uCamDist: { value: camera.position.z },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const points = new THREE.Points(geo, pointMat);
    points.frustumCulled = false;
    scene.add(points);

    return {
      scene,
      camera,
      update(progress, time) {
        bgMat.uniforms.uProgress.value = progress;
        pointMat.uniforms.uProgress.value = progress;
        pointMat.uniforms.uTime.value = time;
      },
      dispose() {
        disposeScene(scene);
      },
    };
  },
};
