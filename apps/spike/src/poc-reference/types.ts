// Reference copy (S3.9) of the owner's transitions proof of concept, unchanged but for this
// header, formatting and type-only imports: the scripted ports in packs/scripted are compared with it
// (`pnpm test:scripted`). A test fixture, never part of the app.
/* eslint-disable */
// @ts-nocheck

import * as THREE from "three";

/** Everything an effect needs to build itself. */
export interface EffectContext {
  /** Frame of the outgoing clip, already fitted to the output size. */
  texA: THREE.Texture;
  /** Frame of the incoming clip, already fitted to the output size. */
  texB: THREE.Texture;
  width: number;
  height: number;
  /** width / height. The world is `aspect` units wide and 1 unit tall, centred on the origin. */
  aspect: number;
  /** For effects that run their own offscreen passes (simulations, sorting) inside update(). */
  renderer: THREE.WebGLRenderer;
}

/** A live instance of an effect, bound to one output size. */
export interface TransitionEffect {
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  /** progress: 0 → 1 across the transition. time: timeline seconds (deterministic, also during export). */
  update(progress: number, time: number): void;
  dispose(): void;
}

export interface EffectDef {
  id: string;
  name: string;
  description: string;
  /** CSS background used for the effect card swatch. */
  swatch: string;
  /** Peak bloom strength during the transition (0 = no bloom). */
  bloom: number;
  create(ctx: EffectContext): TransitionEffect;
}

// ---- small helpers shared by the effects ----

export function orthoCamera(aspect: number): THREE.OrthographicCamera {
  const cam = new THREE.OrthographicCamera(-aspect / 2, aspect / 2, 0.5, -0.5, -10, 10);
  cam.position.z = 5;
  return cam;
}

export const PERSP_FOV = 35;

/** Perspective camera placed so the z = 0 plane exactly fills the frame. */
export function perspCamera(aspect: number): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(PERSP_FOV, aspect, 0.01, 50);
  cam.position.z = 0.5 / Math.tan(THREE.MathUtils.degToRad(PERSP_FOV / 2));
  return cam;
}

export function fullscreenPlane(aspect: number, material: THREE.Material): THREE.Mesh {
  return new THREE.Mesh(new THREE.PlaneGeometry(aspect, 1), material);
}

/** Disposes every geometry and material in a scene. */
export function disposeScene(scene: THREE.Scene): void {
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    mesh.geometry?.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat?.dispose();
  });
}

/** Deterministic PRNG so effects look identical in preview and export. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- GPGPU helpers for multi-pass effects ----

const PASS_VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** A full-screen shader pass rendered into a render target (or the screen). */
export class GpuPass {
  readonly material: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mesh: THREE.Mesh;

  constructor(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: PASS_VERT,
      fragmentShader,
      uniforms,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  get uniforms() {
    return this.material.uniforms;
  }

  run(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null): void {
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

export function makeTarget(
  w: number,
  h: number,
  opts: {
    type?: THREE.TextureDataType;
    filter?: THREE.MinificationTextureFilter & THREE.MagnificationTextureFilter;
  } = {},
): THREE.WebGLRenderTarget {
  const filter = opts.filter ?? THREE.LinearFilter;
  return new THREE.WebGLRenderTarget(w, h, {
    type: opts.type ?? THREE.HalfFloatType,
    minFilter: filter,
    magFilter: filter,
    depthBuffer: false,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  });
}

/** Two render targets swapped after each write (read from one, write the other). */
export class PingPong {
  read: THREE.WebGLRenderTarget;
  write: THREE.WebGLRenderTarget;
  constructor(w: number, h: number, opts: Parameters<typeof makeTarget>[2] = {}) {
    this.read = makeTarget(w, h, opts);
    this.write = makeTarget(w, h, opts);
  }
  swap(): void {
    [this.read, this.write] = [this.write, this.read];
  }
  dispose(): void {
    this.read.dispose();
    this.write.dispose();
  }
}
