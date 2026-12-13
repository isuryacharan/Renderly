// The declarative pack runtime (S3.2), its GPU half: runs effect items' fragment passes, in
// order, over a picture. Used by the compositor for effects on clips and on adjustment layers,
// in preview and export alike (one code path).
//
// - Every pass is compiled once per shader text (a cache keyed by a hash of the source, shared by
//   every runtime in the worker). A shader that does not compile is reported once, with the
//   compiler's messages mapped back to the author's file and line, and the item is skipped from
//   then on: the layer is drawn without it and the editor carries on.
// - Named render targets are half-float, at their `scale` of the output, made on first use and
//   budgeted in the MemoryBudget; a ping-pong target is two pictures swapped after each pass that
//   writes it. Every target is cleared before each use, so nothing carries from one frame to the
//   next.
// - Curves and gradients reach the shader as 256 × 1 textures (cached by their values). Images
//   (S3.4) are the item's own image files, decoded once when the item is given (upright in v_uv,
//   premultiplied, display values); `ready()` resolves once every image is decoded, and export
//   waits for it before its first frame.
// - Bloom is the host's: the bright part of the result, halved, blurred both ways, added back.
// - Each item's time on the GPU is measured with EXT_disjoint_timer_query_webgl2 when the browser
//   has it, otherwise as CPU time around its passes; a moving average per item says when it is
//   over its share of the frame (EFFECT_BUDGET_MS).

import * as THREE from "three";
import {
  bloomAmount,
  buildProgram,
  compileMessages,
  effectDataKey,
  passUniforms,
  resolvedParams,
  sourceHash,
  targetSize,
  type EffectItemData,
  type EffectProgram,
  type HostValues,
  type UniformValue,
} from "./effect-program";
import { aiInputUniform } from "@renderly/packs";
import { makeTarget, Pass, PASS_VERTEX } from "./gpu";
import { halfFloatTargetBytes, type MemoryBudget } from "./memory";

/** An effect's share of a 60 fps frame before the inspector warns that it is slow. */
export const EFFECT_BUDGET_MS = 4;

/** One effect to run: the item, its stored values, and the host values of this frame. */
export interface EffectStep {
  program: EffectProgram;
  params: Readonly<Record<string, unknown>>;
  host: HostValues;
  /** The AI inputs its passes read, by uniform name (S11.2: `u_personMask`). */
  pictures?: Readonly<Record<string, THREE.Texture>>;
  /** The app's own items: sets the uniforms the host works out for them. */
  bind?: (uniforms: Record<string, THREE.IUniform>) => void;
}

export interface EffectStatus {
  key: string;
  name: string;
  /** Why it is skipped (it does not compile), when it is. */
  error?: string;
  /** Mean time per frame on the GPU (or the CPU, without timer queries), in ms. */
  ms?: number;
  /** True when `ms` is over EFFECT_BUDGET_MS. */
  slow?: boolean;
}

/** Results of compiling shader texts, by source hash: null compiles, a string is the log. */
const compiled = new Map<string, string | null>();

/** Compiles and links one pass against the pass vertex shader; null when it works. */
function compileLog(gl: WebGL2RenderingContext, fragment: string): string | null {
  const key = sourceHash(fragment);
  const known = compiled.get(key);
  if (known !== undefined) return known;
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  let log: string | null = null;
  try {
    if (!vs || !fs || !program) return null; // a lost context: try again later
    gl.shaderSource(vs, PASS_VERTEX);
    gl.compileShader(vs);
    gl.shaderSource(fs, fragment);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) log = gl.getShaderInfoLog(fs) ?? "";
    else {
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        log = `ERROR: 0:0: ${gl.getProgramInfoLog(program) ?? "does not link"}`;
    }
  } finally {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    if (program) gl.deleteProgram(program);
  }
  if (!gl.isContextLost()) compiled.set(key, log);
  return log;
}

const BLOOM_DOWN = /* glsl */ `
uniform sampler2D tImage;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 t = 1.0 / vec2(textureSize(tImage, 0));
  vec4 c = 0.25 * (texture(tImage, vUv + vec2(-t.x, -t.y)) + texture(tImage, vUv + vec2(t.x, -t.y)) +
                   texture(tImage, vUv + vec2(-t.x, t.y)) + texture(tImage, vUv + vec2(t.x, t.y)));
  float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  fragColor = c * smoothstep(0.55, 1.0, l);
}`;

/** A 9-tap binomial blur in 5 linear fetches (the prelude's rl_blur9). */
const BLOOM_BLUR = /* glsl */ `
uniform sampler2D tImage;
uniform vec2 uStep;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 d = uStep / vec2(textureSize(tImage, 0));
  fragColor = texture(tImage, vUv) * 0.2734375 +
    (texture(tImage, vUv + d * 1.3333333) + texture(tImage, vUv - d * 1.3333333)) * 0.328125 +
    (texture(tImage, vUv + d * 3.1111111) + texture(tImage, vUv - d * 3.1111111)) * 0.03515625;
}`;

const BLOOM_ADD = /* glsl */ `
uniform sampler2D tImage;
uniform sampler2D tBloom;
uniform float uAmount;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec4 c = texture(tImage, vUv);
  vec4 b = texture(tBloom, vUv) * uAmount;
  fragColor = vec4(min(c.rgb + b.rgb, vec3(1.0)), max(c.a, min(1.0, b.a)));
}`;

interface ItemState {
  program: EffectProgram;
  /** Why it is skipped; null while it works. */
  error: string | null;
  /** One material per pass, made once its shader compiled. */
  passes: Pass[] | null;
  /** Named targets: one picture, or two for ping-pong (the second is the one written next). */
  targets: Map<string, THREE.WebGLRenderTarget[]>;
  targetsFor: string;
  /** Moving average of the time per frame, ms. */
  ms: number | null;
  /** The app's own items: uniforms of their own (bound by the step's `bind`). */
  extra?: () => Record<string, THREE.IUniform>;
  /** The item's images by path from its item file, once decoded (image parameters). */
  images: Map<string, THREE.Texture>;
  /** Resolves once the item's images are decoded (or failed to). */
  imagesReady: Promise<void>;
}

const EMPTY = new THREE.DataTexture(new Uint8Array(4), 1, 1);
EMPTY.needsUpdate = true;

interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

export class EffectRuntime {
  private readonly items = new Map<string, ItemState>();
  private work: THREE.WebGLRenderTarget[] = [];
  private workSize = "";
  private bloomTargets: THREE.WebGLRenderTarget[] = [];
  private bloomSize = "";
  private readonly ramps = new Map<string, THREE.DataTexture>();
  private readonly down = new Pass(BLOOM_DOWN, { tImage: { value: null } });
  private readonly blur = new Pass(BLOOM_BLUR, {
    tImage: { value: null },
    uStep: { value: new THREE.Vector2(1, 0) },
  });
  private readonly add = new Pass(BLOOM_ADD, {
    tImage: { value: null },
    tBloom: { value: null },
    uAmount: { value: 0 },
  });
  private readonly gl: WebGL2RenderingContext;
  private readonly timer: TimerExt | null;
  /** Timer queries waiting for their result, oldest first. */
  private readonly pending: { key: string; query: WebGLQuery }[] = [];
  /** Effects whose error has been reported (once each). */
  private readonly reported = new Set<string>();
  /** Effects that ran since the last `status` call, and so are still in use. */
  private readonly used = new Set<string>();

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    private readonly name = "",
    /** Called once per effect that cannot run, with a readable reason. */
    private readonly onError?: (key: string, message: string) => void,
    /** Called when an item's images have been decoded: what is on screen may change. */
    private readonly onImages?: () => void,
  ) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.timer = this.gl.getExtension("EXT_disjoint_timer_query_webgl2") as TimerExt | null;
  }

  /** Gives the runtime a pack effect, or takes it away (null). */
  setItem(key: string, data: EffectItemData | null): void {
    this.dropItem(key);
    this.reported.delete(key);
    if (!data) return;
    const built = buildProgram(data);
    if (!built.ok) {
      this.items.set(key, this.newState(placeholder(data), built.message));
      return;
    }
    const state = this.newState(built.program, null);
    if (data.images && Object.keys(data.images).length > 0)
      state.imagesReady = this.decodeImages(state, data.images);
    this.items.set(key, state);
  }

  /** Decodes an item's images into textures; one that does not decode reads as empty. */
  private async decodeImages(
    state: ItemState,
    images: Readonly<Record<string, Uint8Array>>,
  ): Promise<void> {
    await Promise.all(
      Object.entries(images).map(async ([path, bytes]) => {
        try {
          const type = /\.png$/i.test(path)
            ? "image/png"
            : /\.webp$/i.test(path)
              ? "image/webp"
              : "image/jpeg";
          const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type }), {
            // Upright in v_uv (its origin is the bottom-left), premultiplied like every picture.
            imageOrientation: "flipY",
            premultiplyAlpha: "premultiply",
            colorSpaceConversion: "none",
          });
          if (this.items.get(state.program.key) !== state) {
            bitmap.close();
            return;
          }
          const texture = new THREE.Texture(bitmap);
          texture.flipY = false;
          texture.premultiplyAlpha = false;
          texture.colorSpace = THREE.NoColorSpace;
          texture.minFilter = texture.magFilter = THREE.LinearFilter;
          texture.generateMipmaps = false;
          texture.needsUpdate = true;
          state.images.set(path, texture);
        } catch {
          // An image that does not decode reads as empty, like an image never chosen.
        }
      }),
    );
    this.onImages?.();
  }

  /** Resolves once every item's images are decoded. */
  async ready(): Promise<void> {
    await Promise.all([...this.items.values()].map((state) => state.imagesReady));
  }

  /** Adds one of the app's own items (builtin-color.ts), with its own uniforms. */
  setProgram(program: EffectProgram, extra?: () => Record<string, THREE.IUniform>): void {
    this.dropItem(program.key);
    this.items.set(program.key, { ...this.newState(program, null), ...(extra ? { extra } : {}) });
  }

  private newState(program: EffectProgram, error: string | null): ItemState {
    return {
      program,
      error,
      passes: null,
      targets: new Map(),
      targetsFor: "",
      ms: null,
      images: new Map(),
      imagesReady: Promise.resolve(),
    };
  }

  /** The program for `key` when it can run: known, and compiled (compiles it the first time). */
  program(key: string): EffectProgram | null {
    const state = this.items.get(key);
    if (!state) return null;
    if (!state.error && !state.passes) this.compile(state);
    if (state.error) {
      if (!this.reported.has(key)) {
        this.reported.add(key);
        this.onError?.(key, state.error);
      }
      return null;
    }
    return state.program;
  }

  private compile(state: ItemState): void {
    const problems: string[] = [];
    for (const pass of state.program.passes) {
      const log = compileLog(this.gl, pass.source);
      if (log !== null) problems.push(...compileMessages(log, pass));
    }
    if (problems.length > 0) {
      state.error = `${state.program.name} (${state.program.key}) cannot run: ${problems.join("; ")}`;
      return;
    }
    state.passes = state.program.passes.map((pass) => {
      const uniforms: Record<string, THREE.IUniform> = state.extra?.() ?? {};
      // Every name a pass may read, so three.js binds what the shader uses.
      for (const name of uniformNames(state.program, pass.uniforms))
        uniforms[name] = { value: null };
      return new Pass(pass.source, uniforms, { complete: true });
    });
  }

  /**
   * Runs `steps` in order over `source` (a picture at `size`), each reading what the one before
   * wrote. Returns the result, which stays valid until the next call, or null when nothing ran
   * (every step skipped, or no memory for the working pictures).
   */
  run(
    steps: readonly EffectStep[],
    source: THREE.Texture,
    size: { width: number; height: number },
  ): THREE.Texture | null {
    if (steps.length === 0) return null;
    if (!this.workTargets(size)) return null;
    let input = source;
    let next = 0;
    let ran = false;
    for (const step of steps) {
      const state = this.items.get(step.program.key);
      if (!state?.passes) continue;
      const output = this.work[next] as THREE.WebGLRenderTarget;
      const started = this.begin(step.program.key);
      const ok = this.runItem(state, step, { ...step.pictures, u_source: input }, output, size);
      this.end(step.program.key, started);
      if (!ok) continue;
      this.used.add(step.program.key);
      input = output.texture;
      next = 1 - next;
      ran = true;
    }
    return ran ? input : null;
  }

  /**
   * Runs a transition item over two pictures at `size` (S3.3): `from` and `to` reach its passes
   * as u_from and u_to. Returns the result, valid until the next call, or null when it cannot run.
   */
  runTransition(
    step: EffectStep,
    from: THREE.Texture,
    to: THREE.Texture,
    size: { width: number; height: number },
  ): THREE.Texture | null {
    const state = this.items.get(step.program.key);
    if (!state?.passes || !this.workTargets(size)) return null;
    const output = this.work[0] as THREE.WebGLRenderTarget;
    const started = this.begin(step.program.key);
    const ok = this.runItem(state, step, { u_from: from, u_to: to }, output, size);
    this.end(step.program.key, started);
    if (!ok) return null;
    this.used.add(step.program.key);
    return output.texture;
  }

  /**
   * Runs a generator item (S12.1), which reads no picture, into `target` at the target's size.
   * False when it cannot run.
   */
  runGenerator(step: EffectStep, target: THREE.WebGLRenderTarget): boolean {
    const state = this.items.get(step.program.key);
    if (!state?.passes) return false;
    const r = this.renderer;
    r.setRenderTarget(target);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    const started = this.begin(step.program.key);
    const ok = this.runItem(state, step, {}, target, target);
    this.end(step.program.key, started);
    if (ok) this.used.add(step.program.key);
    return ok;
  }

  private runItem(
    state: ItemState,
    step: EffectStep,
    pictures: Readonly<Record<string, THREE.Texture>>,
    output: THREE.WebGLRenderTarget,
    size: { width: number; height: number },
  ): boolean {
    const { program } = state;
    const passes = state.passes;
    if (!passes || !this.itemTargets(state, size)) return false;
    const r = this.renderer;
    for (const list of state.targets.values())
      for (const target of list) {
        r.setRenderTarget(target);
        r.setClearColor(0x000000, 0);
        r.clear(true, false, false);
      }
    const values = resolvedParams(program, step.params);
    const bloom = bloomAmount(program, values, step.host);
    // With bloom, the passes write a scratch picture that the bloom then adds to.
    const out = bloom > 0 ? this.bloomScratch(size) : output;
    if (!out) return false;
    program.passes.forEach((pass, index) => {
      const material = passes[index] as Pass;
      const u = material.uniforms;
      const writes = pass.target === "out" ? null : state.targets.get(pass.target);
      const target = writes ? (writes[writes.length - 1] as THREE.WebGLRenderTarget) : out;
      const host = passUniforms(program, index, values, step.host, [target.width, target.height]);
      for (const [name, value] of Object.entries(host)) this.setUniform(u, name, value, state);
      for (const [name, picture] of Object.entries(pictures)) setValue(u, name, picture);
      for (const t of program.targets) {
        const list = state.targets.get(t.name);
        // A ping-pong target reads what was written last (the first of the two).
        setValue(u, `t_${t.name}`, list?.[0]?.texture ?? EMPTY);
      }
      step.bind?.(u);
      material.run(r, target);
      if (writes && writes.length === 2) writes.reverse();
    });
    if (bloom > 0) this.bloom(out, output, bloom, size);
    return true;
  }

  private setUniform(
    u: Record<string, THREE.IUniform>,
    name: string,
    value: UniformValue,
    state: ItemState,
  ): void {
    const slot = u[name];
    if (!slot) return;
    switch (value.kind) {
      case "float":
      case "int":
      case "uint":
      case "bool":
        slot.value = value.value;
        return;
      case "vec2":
        if (slot.value instanceof THREE.Vector2) slot.value.set(...value.value);
        else slot.value = new THREE.Vector2(...value.value);
        return;
      case "vec4":
        if (slot.value instanceof THREE.Vector4) slot.value.set(...value.value);
        else slot.value = new THREE.Vector4(...value.value);
        return;
      case "curve":
      case "gradient":
        slot.value = this.ramp(value.kind, value.key, value.data);
        return;
      case "image":
        // One of the item's own images, by its path from the item file; none reads as empty.
        slot.value = state.images.get(value.ref) ?? EMPTY;
        return;
    }
  }

  /** A curve's or gradient's 256 × 1 texture, kept while in use (a few dozen at most). */
  private ramp(kind: "curve" | "gradient", key: string, data: Float32Array): THREE.DataTexture {
    const id = `${kind}:${key}`;
    let texture = this.ramps.get(id);
    if (!texture) {
      texture =
        kind === "curve"
          ? new THREE.DataTexture(data, 256, 1, THREE.RedFormat, THREE.FloatType)
          : new THREE.DataTexture(data, 256, 1, THREE.RGBAFormat, THREE.FloatType);
      texture.minFilter = texture.magFilter = THREE.LinearFilter;
      texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.colorSpace = THREE.NoColorSpace;
      texture.needsUpdate = true;
      if (this.ramps.size >= 64) {
        const [oldest, old] = this.ramps.entries().next().value as [string, THREE.DataTexture];
        old.dispose();
        this.ramps.delete(oldest);
      }
      this.ramps.set(id, texture);
    }
    return texture;
  }

  /** The two working pictures effects write in turn, at the output size; false past the budget. */
  private workTargets(size: { width: number; height: number }): boolean {
    const key = `${size.width}x${size.height}`;
    if (this.workSize === key && this.work.length === 2) return true;
    this.releaseWork();
    const bytes = halfFloatTargetBytes(size.width, size.height);
    if (!this.budget.reserve(`${this.name}effects`, 2 * bytes)) return false;
    this.work = [makeTarget(size.width, size.height), makeTarget(size.width, size.height)];
    this.workSize = key;
    return true;
  }

  private itemTargets(state: ItemState, size: { width: number; height: number }): boolean {
    const key = `${size.width}x${size.height}`;
    if (state.targetsFor === key) return true;
    this.releaseTargets(state);
    let bytes = 0;
    const made = new Map<string, THREE.WebGLRenderTarget[]>();
    for (const t of state.program.targets) {
      const [w, h] = targetSize(size.width, size.height, t.scale ?? 1);
      const count = t.pingPong ? 2 : 1;
      bytes += count * halfFloatTargetBytes(w, h);
      made.set(
        t.name,
        Array.from({ length: count }, () => makeTarget(w, h)),
      );
    }
    if (bytes > 0 && !this.budget.reserve(`${this.name}effect ${state.program.key}`, bytes)) {
      for (const list of made.values()) for (const target of list) target.dispose();
      return false;
    }
    state.targets = made;
    state.targetsFor = key;
    return true;
  }

  /** A full-size scratch picture and two half-size ones, for bloom. */
  private bloomScratch(size: { width: number; height: number }): THREE.WebGLRenderTarget | null {
    const key = `${size.width}x${size.height}`;
    if (this.bloomSize !== key) {
      this.releaseBloom();
      const [w, h] = targetSize(size.width, size.height, 0.5);
      const bytes = halfFloatTargetBytes(size.width, size.height) + 2 * halfFloatTargetBytes(w, h);
      if (!this.budget.reserve(`${this.name}bloom`, bytes)) return null;
      this.bloomTargets = [makeTarget(size.width, size.height), makeTarget(w, h), makeTarget(w, h)];
      this.bloomSize = key;
    }
    return this.bloomTargets[0] ?? null;
  }

  private bloom(
    scratch: THREE.WebGLRenderTarget,
    output: THREE.WebGLRenderTarget,
    amount: number,
    size: { width: number; height: number },
  ): void {
    const [, a, b] = this.bloomTargets;
    if (!a || !b || size.width < 2) return;
    const r = this.renderer;
    (this.down.uniforms["tImage"] as THREE.IUniform).value = scratch.texture;
    this.down.run(r, a);
    const u = this.blur.uniforms;
    (u["tImage"] as THREE.IUniform).value = a.texture;
    (u["uStep"]?.value as THREE.Vector2).set(1, 0);
    this.blur.run(r, b);
    (u["tImage"] as THREE.IUniform).value = b.texture;
    (u["uStep"]?.value as THREE.Vector2).set(0, 1);
    this.blur.run(r, a);
    const add = this.add.uniforms;
    (add["tImage"] as THREE.IUniform).value = scratch.texture;
    (add["tBloom"] as THREE.IUniform).value = a.texture;
    (add["uAmount"] as THREE.IUniform).value = amount;
    this.add.run(r, output);
  }

  // --- time per frame ---

  private begin(key: string): number {
    this.poll();
    if (this.timer && this.pending.length < 32) {
      const query = this.gl.createQuery();
      if (query) {
        this.gl.beginQuery(this.timer.TIME_ELAPSED_EXT, query);
        this.pending.push({ key, query });
        return -1;
      }
    }
    return performance.now();
  }

  private end(key: string, started: number): void {
    if (started < 0 && this.timer) {
      this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      return;
    }
    this.sample(key, performance.now() - started);
  }

  /** Reads the timer queries that have finished (results arrive a frame or more later). */
  private poll(): void {
    if (!this.timer) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.timer.GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length > 0) {
      const first = this.pending[0] as { key: string; query: WebGLQuery };
      if (!gl.getQueryParameter(first.query, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      const ns = gl.getQueryParameter(first.query, gl.QUERY_RESULT) as number;
      gl.deleteQuery(first.query);
      if (!disjoint) this.sample(first.key, ns / 1e6);
    }
  }

  private sample(key: string, ms: number): void {
    const state = this.items.get(key);
    if (!state) return;
    state.ms = state.ms === null ? ms : state.ms * 0.9 + ms * 0.1;
  }

  /** Every effect that cannot run, and the time of those that ran since the last call. */
  status(): EffectStatus[] {
    this.poll();
    const out: EffectStatus[] = [];
    for (const [key, state] of this.items) {
      if (state.program.builtin) continue;
      if (state.error) out.push({ key, name: state.program.name, error: state.error });
      else if (this.used.has(key) && state.ms !== null)
        out.push({
          key,
          name: state.program.name,
          ms: Math.round(state.ms * 100) / 100,
          slow: state.ms > EFFECT_BUDGET_MS,
        });
    }
    this.used.clear();
    return out;
  }

  // --- memory ---

  private releaseTargets(state: ItemState): void {
    for (const list of state.targets.values()) for (const target of list) target.dispose();
    state.targets = new Map();
    state.targetsFor = "";
    this.budget.release(`${this.name}effect ${state.program.key}`);
  }

  private releaseWork(): void {
    for (const target of this.work) target.dispose();
    this.work = [];
    this.workSize = "";
    this.budget.release(`${this.name}effects`);
  }

  private releaseBloom(): void {
    for (const target of this.bloomTargets) target.dispose();
    this.bloomTargets = [];
    this.bloomSize = "";
    this.budget.release(`${this.name}bloom`);
  }

  private dropItem(key: string): void {
    const state = this.items.get(key);
    if (!state) return;
    this.releaseTargets(state);
    for (const pass of state.passes ?? []) pass.dispose();
    for (const texture of state.images.values()) {
      texture.dispose();
      (texture.image as ImageBitmap | null)?.close?.();
    }
    this.items.delete(key);
  }

  /** Frees the pictures (the working size changed); they are made again on next use. */
  releaseTargetsAll(): void {
    for (const state of this.items.values()) this.releaseTargets(state);
    this.releaseWork();
    this.releaseBloom();
  }

  dispose(): void {
    for (const key of [...this.items.keys()]) this.dropItem(key);
    this.releaseWork();
    this.releaseBloom();
    for (const texture of this.ramps.values()) texture.dispose();
    this.ramps.clear();
    for (const { query } of this.pending) this.gl.deleteQuery(query);
    this.pending.length = 0;
    this.down.dispose();
    this.blur.dispose();
    this.add.dispose();
  }
}

/** Every uniform name a pass of `program` may read. */
function uniformNames(program: EffectProgram, pass: Readonly<Record<string, unknown>>): string[] {
  return [
    "u_source",
    "u_from",
    "u_to",
    "u_progress",
    "u_time",
    "u_frame",
    "u_resolution",
    "u_seed",
    "u_random",
    "u_targetSize",
    "u_layerScale",
    ...(program.aiInputs ?? []).map(aiInputUniform),
    ...program.params.map((p) => `p_${p.key}`),
    ...program.targets.map((t) => `t_${t.name}`),
    ...Object.keys(program.uniforms),
    ...Object.keys(pass),
  ];
}

function setValue(u: Record<string, THREE.IUniform>, name: string, value: unknown): void {
  const slot = u[name];
  if (slot) slot.value = value;
}

/** A stand-in program for an item that cannot be built, so its error is reported like the rest. */
function placeholder(data: EffectItemData): EffectProgram {
  return {
    key: effectDataKey(data),
    kind: data.kind ?? "effect",
    name: data.item.name,
    slot: "slot" in data.item ? data.item.slot : "stylize",
    params: data.item.params,
    targets: [],
    passes: [],
    uniforms: {},
    bloom: 0,
  };
}
