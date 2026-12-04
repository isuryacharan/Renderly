// Reference copy (S3.9) of the owner's transitions proof of concept, unchanged but for this
// header, formatting and type-only imports: the scripted ports in packs/scripted are compared with it
// (`pnpm test:scripted`). A test fixture, never part of the app.
/* eslint-disable */
// @ts-nocheck

import * as THREE from "three";
import { FULLSCREEN_VERT } from "./glsl";
import { type EffectDef, perspCamera, disposeScene, mulberry32 } from "./types";

/**
 * Glass Shatter: an impact point cracks clip A into Voronoi shards (computed on the CPU
 * at setup: seeds on jittered rings around the impact, so shards are small near it and
 * large far away, like real glass). The crack spreads out from the impact with glowing
 * edges and a camera shake; then each shard spins around its own random axis and flies
 * toward the viewer with gravity, catching specular glints, revealing clip B.
 */

type Pt = [number, number];

/** Keeps the part of a convex polygon where a·p <= c. */
function clip(poly: Pt[], ax: number, ay: number, c: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const dp = ax * p[0] + ay * p[1] - c;
    const dq = ax * q[0] + ay * q[1] - c;
    if (dp <= 0) out.push(p);
    if (dp * dq < 0) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/**
 * Spiderweb crack layout, like real impact glass: jittered spokes radiating from the
 * impact crossed by jittered rings that grow geometrically, so shards are tiny slivers
 * near the impact and big plates far away. Grid vertices are shared between neighbours,
 * so the pieces tile the frame exactly. Some cells are split diagonally for variety,
 * and every piece is clipped to the frame.
 */
function spiderweb(impact: Pt, w: number, h: number, rand: () => number): Pt[][] {
  const spokes = 15;
  const angles: number[] = [];
  for (let j = 0; j < spokes; j++) angles.push(((j + (rand() - 0.5) * 0.7) / spokes) * Math.PI * 2);
  const radii: number[] = [0];
  for (let r = 0.03; r < 2.2; r *= 1.5 + rand() * 0.25) radii.push(r);

  const grid: Pt[][] = radii.map((r, i) =>
    angles.map((a) => {
      const rr = i === 0 ? 0 : r * (0.85 + rand() * 0.3);
      const aa = a + (i === 0 ? 0 : (rand() - 0.5) * 0.12);
      return [impact[0] + Math.cos(aa) * rr, impact[1] + Math.sin(aa) * rr] as Pt;
    }),
  );

  const pieces: Pt[][] = [];
  for (let i = 0; i < radii.length - 1; i++) {
    for (let j = 0; j < spokes; j++) {
      const k = (j + 1) % spokes;
      const a = grid[i][j],
        b = grid[i][k],
        c = grid[i + 1][k],
        d = grid[i + 1][j];
      if (i === 0)
        pieces.push([a, c, d]); // innermost ring: wedges
      else if (rand() < 0.45) pieces.push([a, b, c], [a, c, d]);
      else pieces.push([a, b, c, d]);
    }
  }
  return pieces
    .map((poly) => {
      let p = clip(poly, 1, 0, w / 2);
      p = clip(p, -1, 0, w / 2);
      p = clip(p, 0, 1, h / 2);
      return clip(p, 0, -1, h / 2);
    })
    .filter((p) => p.length >= 3);
}

const SHARD_VERT = /* glsl */ `
attribute vec2 aCenter;
attribute vec4 aRand;
attribute float aBary;     // 1 at the shard centre, 0 on its outline
uniform float uProgress;
uniform vec2 uImpact;
varying vec2 vUv;
varying float vBary;
varying float vCrack;
varying float vFly;
varying vec3 vNormal;

vec3 rotateAxis(vec3 v, vec3 k, float a){
  return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a));
}

void main(){
  vUv = uv;
  vBary = aBary;
  float dist = length(aCenter - uImpact);
  // crack front races out from the impact in the first ~20% of the transition
  float crackAt = 0.02 + dist * 0.11;
  float crack = smoothstep(crackAt, crackAt + 0.04, uProgress);
  // shards near the impact leave first
  float delay = 0.2 + dist * 0.28 + aRand.x * 0.08;
  // every shard finishes exactly at progress 1
  float t = clamp((uProgress - delay) / (1.0 - delay), 0.0, 1.0);
  vCrack = crack;
  vFly = t;

  vec3 axis = normalize(aRand.yzw - 0.5 + 1e-3);
  float ang = t * t * (3.0 + aRand.x * 6.0);
  vec3 local = vec3(position.xy - aCenter, 0.0);
  local *= (1.0 - 0.015 * crack) * (1.0 - smoothstep(0.7, 1.0, t));   // hairline gaps, shrink away at the end
  local = rotateAxis(local, axis, ang);
  vNormal = rotateAxis(vec3(0.0, 0.0, 1.0), axis, ang);

  vec2 dir = normalize(aCenter - uImpact + 1e-4);
  vec3 pos = vec3(aCenter, 0.0) + local;
  pos.xy += dir * (0.004 * crack + t * (0.5 + aRand.y * 0.9));
  pos.z += crack * 0.004 * (aRand.z - 0.5) + t * (0.5 + aRand.z * 0.7);
  pos.y -= 0.9 * t * t;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

const SHARD_FRAG = /* glsl */ `
uniform sampler2D tA;
varying vec2 vUv;
varying float vBary;
varying float vCrack;
varying float vFly;
varying vec3 vNormal;
void main(){
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec3 L = normalize(vec3(-0.4, 0.6, 1.0));
  float lit = mix(1.0, 0.55 + 0.45 * max(dot(n, L), 0.0), smoothstep(0.0, 0.15, vFly));
  float spec = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 30.0) * smoothstep(0.0, 0.2, vFly);
  vec3 col = texture2D(tA, vUv).rgb * lit;
  col = mix(col, col * vec3(0.85, 0.95, 1.08), vFly);      // glassy tint in flight
  // crack line ~1.5 px wide whatever the shard size
  float edge = 1.0 - smoothstep(0.0, fwidth(vBary) * 1.6, vBary);
  col += vec3(0.8, 0.9, 1.0) * edge * vCrack * (0.9 + 1.4 * spec);
  // a faint bevel just inside the edge
  col += vec3(0.6, 0.75, 0.9) * (1.0 - smoothstep(0.0, 0.08, vBary)) * vCrack * 0.12;
  col += vec3(1.0) * spec * 1.0;
  gl_FragColor = vec4(col, 1.0);
}
`;

const BG_FRAG = /* glsl */ `
uniform sampler2D tB;
uniform float uProgress;
varying vec2 vUv;
void main(){
  // clip B settles from a slight zoom and brightens as the glass clears
  float z = 1.0 + 0.08 * (1.0 - smoothstep(0.15, 1.0, uProgress));
  // the plane is 6% oversized so the camera shake never shows an edge
  vec3 col = texture2D(tB, (vUv - 0.5) * 1.06 / z + 0.5).rgb;
  col *= mix(0.35, 1.0, smoothstep(0.15, 0.75, uProgress));
  gl_FragColor = vec4(col, 1.0);
}
`;

export const shatterEffect: EffectDef = {
  id: "shatter",
  name: "Glass Shatter",
  description:
    "An impact cracks clip A into Voronoi glass shards that spin toward you with glints, revealing clip B.",
  swatch:
    "conic-gradient(from 10deg at 58% 46%, #e0f2fe 0 8%, #0ea5e9 8% 21%, #bae6fd 21% 33%, #0c4a6e 33% 47%, #7dd3fc 47% 61%, #082f49 61% 74%, #e0f2fe 74% 86%, #38bdf8 86%)",
  bloom: 0.45,
  create(ctx) {
    const A = ctx.aspect;
    const scene = new THREE.Scene();
    const camera = perspCamera(A);
    const baseZ = camera.position.z;

    // --- shard layout ---
    const rand = mulberry32(99);
    const impact: Pt = [(0.58 - 0.5) * A, 0.46 - 0.5];
    const cells = spiderweb(impact, A, 1, rand);

    const pos: number[] = [];
    const uvs: number[] = [];
    const centers: number[] = [];
    const rands: number[] = [];
    const bary: number[] = [];
    for (const cell of cells) {
      const cx = cell.reduce((s, p) => s + p[0], 0) / cell.length;
      const cy = cell.reduce((s, p) => s + p[1], 0) / cell.length;
      const rnd = [rand(), rand(), rand(), rand()];
      for (let i = 0; i < cell.length; i++) {
        const p = cell[i];
        const q = cell[(i + 1) % cell.length];
        for (const [x, y, b] of [
          [cx, cy, 1],
          [p[0], p[1], 0],
          [q[0], q[1], 0],
        ]) {
          pos.push(x, y, 0);
          uvs.push(x / A + 0.5, y + 0.5);
          centers.push(cx, cy);
          rands.push(...rnd);
          bary.push(b);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute("aCenter", new THREE.Float32BufferAttribute(centers, 2));
    geo.setAttribute("aRand", new THREE.Float32BufferAttribute(rands, 4));
    geo.setAttribute("aBary", new THREE.Float32BufferAttribute(bary, 1));

    const shardMat = new THREE.ShaderMaterial({
      vertexShader: SHARD_VERT,
      fragmentShader: SHARD_FRAG,
      uniforms: {
        tA: { value: ctx.texA },
        uProgress: { value: 0 },
        uImpact: { value: new THREE.Vector2(...impact) },
      },
      side: THREE.DoubleSide,
    });
    const shards = new THREE.Mesh(geo, shardMat);
    shards.frustumCulled = false;
    scene.add(shards);

    const bgMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BG_FRAG,
      uniforms: { tB: { value: ctx.texB }, uProgress: { value: 0 } },
    });
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(A * 1.06, 1.06), bgMat);
    bg.position.z = -0.01;
    scene.add(bg);

    return {
      scene,
      camera,
      update(progress) {
        shardMat.uniforms.uProgress.value = progress;
        bgMat.uniforms.uProgress.value = progress;
        // a short, decaying camera shake on impact
        const s = progress > 0.02 ? Math.exp(-(progress - 0.02) * 16) * 0.012 : 0;
        camera.position.set(Math.sin(progress * 420) * s, Math.cos(progress * 330) * s, baseZ);
      },
      dispose() {
        disposeScene(scene);
      },
    };
  },
};
