// Reference copy (S3.9) of the owner's transitions proof of concept, unchanged but for this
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
  makeTarget,
  mulberry32,
} from "./types";

/**
 * Smoke: clip A is carried away by a real 2D fluid simulation and dissolves into smoke
 * made of its own colours, revealing clip B.
 *
 * Stable-fluids solver on the GPU (semi-Lagrangian advection, vorticity confinement,
 * divergence + 20 Jacobi pressure iterations, gradient subtraction). Instead of advecting
 * colour, it advects a *UV-offset map*, so clip A keeps playing while being swirled.
 * The same field carries A's opacity (which melts where smoke is thick) and smoke density.
 *
 * Determinism: the simulation advances a fixed number of steps per unit of progress
 * (not per rendered frame) and re-simulates from the start after a backward seek, so
 * preview at 60 fps and export at 30 fps produce the same state for the same progress.
 */

const STEPS = 140; // simulation steps across the whole transition
const SIM_SECONDS = 2.2; // virtual time those steps cover
const DT = SIM_SECONDS / STEPS;
const PRESSURE_ITERS = 20;

const H = /* glsl */ `
uniform vec2 texelSize;
varying vec2 vUv;
`;

const ADVECT_VEL = /* glsl */ `${H}
uniform sampler2D uVelocity;
uniform float dt;
uniform float dissipation;
void main(){
  vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;
  gl_FragColor = texture2D(uVelocity, coord) / (1.0 + dissipation * dt);
}`;

const ADVECT_FIELD = /* glsl */ `${H}
uniform sampler2D uVelocity;
uniform sampler2D uField;
uniform float dt;
uniform float uFade;
void main(){
  vec2 back = dt * texture2D(uVelocity, vUv).xy * texelSize;
  vec4 f = texture2D(uField, vUv - back);
  f.xy -= back;                                  // uv map stored as an offset from identity
  f.z *= exp(-dt * (uFade + 3.0 * f.w));         // A's opacity melts where smoke is thick
  f.w *= exp(-dt * 0.5);                         // smoke thins out
  gl_FragColor = f;
}`;

const SPLAT = /* glsl */ `${H}
uniform sampler2D uTarget;
uniform vec2 uPoint;
uniform vec4 uValue;
uniform float uRadius;
uniform float uAspect;
void main(){
  vec2 d = vUv - uPoint;
  d.x *= uAspect;
  gl_FragColor = texture2D(uTarget, vUv) + uValue * exp(-dot(d, d) / uRadius);
}`;

const CURL = /* glsl */ `${H}
uniform sampler2D uVelocity;
void main(){
  float L = texture2D(uVelocity, vUv - vec2(texelSize.x, 0.0)).y;
  float R = texture2D(uVelocity, vUv + vec2(texelSize.x, 0.0)).y;
  float T = texture2D(uVelocity, vUv + vec2(0.0, texelSize.y)).x;
  float B = texture2D(uVelocity, vUv - vec2(0.0, texelSize.y)).x;
  gl_FragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`;

const VORTICITY = /* glsl */ `${H}
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform float curl;
uniform float dt;
void main(){
  float L = texture2D(uCurl, vUv - vec2(texelSize.x, 0.0)).x;
  float R = texture2D(uCurl, vUv + vec2(texelSize.x, 0.0)).x;
  float T = texture2D(uCurl, vUv + vec2(0.0, texelSize.y)).x;
  float B = texture2D(uCurl, vUv - vec2(0.0, texelSize.y)).x;
  float C = texture2D(uCurl, vUv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= curl * C;
  force.y *= -1.0;
  vec2 vel = texture2D(uVelocity, vUv).xy + force * dt;
  gl_FragColor = vec4(clamp(vel, -1000.0, 1000.0), 0.0, 1.0);
}`;

const DIVERGENCE = /* glsl */ `${H}
uniform sampler2D uVelocity;
void main(){
  vec2 C = texture2D(uVelocity, vUv).xy;
  float L = texture2D(uVelocity, vUv - vec2(texelSize.x, 0.0)).x;
  float R = texture2D(uVelocity, vUv + vec2(texelSize.x, 0.0)).x;
  float T = texture2D(uVelocity, vUv + vec2(0.0, texelSize.y)).y;
  float B = texture2D(uVelocity, vUv - vec2(0.0, texelSize.y)).y;
  // solid walls: reflect velocity at the borders
  if (vUv.x - texelSize.x < 0.0) L = -C.x;
  if (vUv.x + texelSize.x > 1.0) R = -C.x;
  if (vUv.y + texelSize.y > 1.0) T = -C.y;
  if (vUv.y - texelSize.y < 0.0) B = -C.y;
  gl_FragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`;

const SCALE = /* glsl */ `${H}
uniform sampler2D uTexture;
uniform float value;
void main(){ gl_FragColor = value * texture2D(uTexture, vUv); }`;

const PRESSURE = /* glsl */ `${H}
uniform sampler2D uPressure;
uniform sampler2D uDivergence;
void main(){
  float L = texture2D(uPressure, vUv - vec2(texelSize.x, 0.0)).x;
  float R = texture2D(uPressure, vUv + vec2(texelSize.x, 0.0)).x;
  float T = texture2D(uPressure, vUv + vec2(0.0, texelSize.y)).x;
  float B = texture2D(uPressure, vUv - vec2(0.0, texelSize.y)).x;
  float div = texture2D(uDivergence, vUv).x;
  gl_FragColor = vec4((L + R + B + T - div) * 0.25, 0.0, 0.0, 1.0);
}`;

const GRADIENT = /* glsl */ `${H}
uniform sampler2D uPressure;
uniform sampler2D uVelocity;
void main(){
  float L = texture2D(uPressure, vUv - vec2(texelSize.x, 0.0)).x;
  float R = texture2D(uPressure, vUv + vec2(texelSize.x, 0.0)).x;
  float T = texture2D(uPressure, vUv + vec2(0.0, texelSize.y)).x;
  float B = texture2D(uPressure, vUv - vec2(0.0, texelSize.y)).x;
  vec2 vel = texture2D(uVelocity, vUv).xy - vec2(R - L, T - B);
  gl_FragColor = vec4(vel, 0.0, 1.0);
}`;

const FILL = /* glsl */ `
uniform vec4 uValue;
void main(){ gl_FragColor = uValue; }`;

const DISPLAY = /* glsl */ `
uniform sampler2D tA;
uniform sampler2D tB;
uniform sampler2D tField;
uniform float uProgress;
varying vec2 vUv;
void main(){
  vec4 f = texture2D(tField, vUv);
  vec3 a = texture2D(tA, clamp(vUv + f.xy, 0.0, 1.0)).rgb;
  vec3 b = texture2D(tB, vUv).rgb;
  float endFade = 1.0 - smoothstep(0.8, 1.0, uProgress);
  float opacity = clamp(f.z, 0.0, 1.0) * endFade;
  float smoke = clamp(f.w, 0.0, 1.5) * (1.0 - smoothstep(0.82, 1.0, uProgress));
  vec3 col = mix(b, a, opacity);
  // smoke is made of A's own colours, lifted toward a soft white
  vec3 smokeCol = mix(a, vec3(0.93, 0.95, 1.0), 0.4);
  col = mix(col, smokeCol, clamp(smoke * 0.6, 0.0, 0.85));
  gl_FragColor = vec4(col, 1.0);
}`;

interface Emitter {
  start: number;
  dur: number;
  x: number;
  y: number;
  angle: number;
  turn: number;
  force: number;
}

export const smokeEffect: EffectDef = {
  id: "smoke",
  name: "Smoke",
  description:
    "A real fluid simulation (Navier–Stokes) sweeps clip A into swirling smoke made of its own colours, revealing clip B.",
  swatch:
    "radial-gradient(circle at 30% 40%, #f1f5f9 0 10%, transparent 30%), radial-gradient(circle at 65% 60%, #cbd5e1 0 12%, transparent 35%), linear-gradient(135deg, #475569, #94a3b8 45%, #1e293b)",
  bloom: 0,
  create(ctx) {
    const { renderer } = ctx;
    const scene = new THREE.Scene();
    const camera = orthoCamera(ctx.aspect);

    const simH = 160;
    const simW = Math.round(simH * ctx.aspect);
    const texel = new THREE.Vector2(1 / simW, 1 / simH);

    const velocity = new PingPong(simW, simH);
    const pressure = new PingPong(simW, simH);
    const field = new PingPong(simW, simH);
    const divergence = makeTarget(simW, simH, { filter: THREE.NearestFilter });
    const curlT = makeTarget(simW, simH, { filter: THREE.NearestFilter });

    const t = () => ({ value: texel });
    const p = {
      advectVel: new GpuPass(ADVECT_VEL, {
        texelSize: t(),
        uVelocity: { value: null },
        dt: { value: DT },
        dissipation: { value: 0.25 },
      }),
      advectField: new GpuPass(ADVECT_FIELD, {
        texelSize: t(),
        uVelocity: { value: null },
        uField: { value: null },
        dt: { value: DT },
        uFade: { value: 0 },
      }),
      splat: new GpuPass(SPLAT, {
        texelSize: t(),
        uTarget: { value: null },
        uPoint: { value: new THREE.Vector2() },
        uValue: { value: new THREE.Vector4() },
        uRadius: { value: 0.003 },
        uAspect: { value: ctx.aspect },
      }),
      curl: new GpuPass(CURL, { texelSize: t(), uVelocity: { value: null } }),
      vorticity: new GpuPass(VORTICITY, {
        texelSize: t(),
        uVelocity: { value: null },
        uCurl: { value: null },
        curl: { value: 28 },
        dt: { value: DT },
      }),
      divergence: new GpuPass(DIVERGENCE, { texelSize: t(), uVelocity: { value: null } }),
      scale: new GpuPass(SCALE, {
        texelSize: t(),
        uTexture: { value: null },
        value: { value: 0.8 },
      }),
      pressure: new GpuPass(PRESSURE, {
        texelSize: t(),
        uPressure: { value: null },
        uDivergence: { value: null },
      }),
      gradient: new GpuPass(GRADIENT, {
        texelSize: t(),
        uPressure: { value: null },
        uVelocity: { value: null },
      }),
      fill: new GpuPass(FILL, { uValue: { value: new THREE.Vector4() } }),
    };

    // a deterministic schedule of smoke jets that sweep across the frame
    const rand = mulberry32(2024);
    const emitters: Emitter[] = Array.from({ length: 10 }, (_, i) => ({
      start: 0.0 + i * 0.05 + rand() * 0.03,
      dur: 0.16 + rand() * 0.12,
      x: 0.08 + ((i * 0.37 + rand() * 0.2) % 0.84),
      y: 0.12 + rand() * 0.76,
      angle: -0.6 + rand() * 1.7, // mostly rightward and upward
      turn: (rand() - 0.5) * 6,
      force: 130 + rand() * 120,
    }));

    let step = 0;

    const fill = (pp: PingPong, v: [number, number, number, number]) => {
      p.fill.uniforms.uValue.value.set(...v);
      p.fill.run(renderer, pp.read);
      p.fill.run(renderer, pp.write);
    };
    const reset = () => {
      fill(velocity, [0, 0, 0, 1]);
      fill(pressure, [0, 0, 0, 1]);
      fill(field, [0, 0, 1, 0]);
      step = 0;
    };

    const splat = (
      pp: PingPong,
      x: number,
      y: number,
      v: [number, number, number, number],
      radius: number,
    ) => {
      const u = p.splat.uniforms;
      u.uTarget.value = pp.read.texture;
      u.uPoint.value.set(x, y);
      u.uValue.value.set(...v);
      u.uRadius.value = radius;
      p.splat.run(renderer, pp.write);
      pp.swap();
    };

    const simStep = (prog: number) => {
      // forces
      for (const e of emitters) {
        const life = (prog - e.start) / e.dur;
        if (life < 0 || life > 1) continue;
        const a = e.angle + e.turn * life;
        const env = Math.sin(Math.PI * life);
        const ex = e.x + Math.cos(e.angle) * life * 0.12;
        const ey = e.y + Math.sin(e.angle) * life * 0.12;
        splat(
          velocity,
          ex,
          ey,
          [Math.cos(a) * e.force * env, Math.sin(a) * e.force * env, 0, 0],
          0.0025,
        );
        splat(field, ex, ey, [0, 0, 0, 0.09 * env], 0.004);
      }

      // vorticity confinement
      p.curl.uniforms.uVelocity.value = velocity.read.texture;
      p.curl.run(renderer, curlT);
      p.vorticity.uniforms.uVelocity.value = velocity.read.texture;
      p.vorticity.uniforms.uCurl.value = curlT.texture;
      p.vorticity.run(renderer, velocity.write);
      velocity.swap();

      // projection: make the velocity divergence-free
      p.divergence.uniforms.uVelocity.value = velocity.read.texture;
      p.divergence.run(renderer, divergence);
      p.scale.uniforms.uTexture.value = pressure.read.texture;
      p.scale.run(renderer, pressure.write);
      pressure.swap();
      p.pressure.uniforms.uDivergence.value = divergence.texture;
      for (let i = 0; i < PRESSURE_ITERS; i++) {
        p.pressure.uniforms.uPressure.value = pressure.read.texture;
        p.pressure.run(renderer, pressure.write);
        pressure.swap();
      }
      p.gradient.uniforms.uPressure.value = pressure.read.texture;
      p.gradient.uniforms.uVelocity.value = velocity.read.texture;
      p.gradient.run(renderer, velocity.write);
      velocity.swap();

      // advection
      p.advectField.uniforms.uVelocity.value = velocity.read.texture;
      p.advectField.uniforms.uField.value = field.read.texture;
      p.advectField.uniforms.uFade.value = 0.15 + 2.2 * smoothstep(0.25, 0.85, prog);
      p.advectField.run(renderer, field.write);
      field.swap();
      p.advectVel.uniforms.uVelocity.value = velocity.read.texture;
      p.advectVel.run(renderer, velocity.write);
      velocity.swap();
    };

    const display = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: DISPLAY,
      uniforms: {
        tA: { value: ctx.texA },
        tB: { value: ctx.texB },
        tField: { value: field.read.texture },
        uProgress: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    });
    scene.add(fullscreenPlane(ctx.aspect, display));
    reset();

    return {
      scene,
      camera,
      update(progress) {
        const target = Math.round(progress * STEPS);
        if (target < step) reset();
        while (step < target) simStep(step++ / STEPS);
        display.uniforms.tField.value = field.read.texture;
        display.uniforms.uProgress.value = progress;
        renderer.setRenderTarget(null);
      },
      dispose() {
        disposeScene(scene);
        Object.values(p).forEach((x) => x.dispose());
        [velocity, pressure, field].forEach((x) => x.dispose());
        divergence.dispose();
        curlT.dispose();
      },
    };
  },
};

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
