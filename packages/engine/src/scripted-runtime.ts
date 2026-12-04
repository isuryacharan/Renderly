// Scripted packs (tier 2, spec §7.4), the GPU half (S3.9): runs what a sandboxed script describes.
// The script never touches the GPU. Its `setup` returns geometry buffers, programs (shader files of
// the item) and targets; its `frame` and `step` return passes of draws with uniforms; this runtime
// checks each description (packs `checkSetup`, `checkCall`) and executes it through three.js, in
// preview and export alike (the compositor calls it for a transition draw, one code path).
//
// - Instances: a setup is made per output size and seed (the use's), and kept while in use (a
//   few at most). Its geometry becomes three.js buffers once; its programs are compiled once (a
//   compile check first, whose messages name the author's file and line).
// - Time: a frame is called with the transition's progress, time and frame index (whole frames
//   of the sequence, as every effect). Math.random is reseeded before every call from the use's
//   seed and the call, so every call is a pure function of its arguments.
// - `temporal: simulated` (Smoke): the item takes a fixed number of steps over its progress; the
//   runtime runs step(n) for n = 0, 1, ... into the state targets, keeps a checkpoint (every
//   state picture, both halves of a ping-pong pair) every `checkpointEvery` steps, and after a
//   seek back restores the nearest one and steps forward. A restored state is a bit-for-bit copy,
//   so frame N is the same cold, after playing from 0, or after seeking back.
// - Budgets: a call past its CPU or memory budget, a description the checks refuse, a shader that
//   does not compile, or pictures past the memory ceiling suspend the item: it is reported once
//   and the transition draws as a plain cut (the compositor's fallback). The render worker never
//   waits on a script beyond its budget.
// - Sandboxes: QuickJS (synchronous, the default) answers each call at once. The worker sandbox
//   answers later: `prepare` must run (and be awaited) before the draw, asking for every call the
//   draw will make; a draw whose answers are missing draws as a cut without suspending.

import {
  callSeed,
  checkCall,
  checkSetup,
  decodeResult,
  DEFAULT_SANDBOX_LIMITS,
  GraphError,
  loadQuickJs,
  OUT,
  QuickJsSandbox,
  ScriptError,
  targetPixels,
  WorkerSandbox,
  type CallArgs,
  type CallSpec,
  type CameraSpec,
  type GeometrySpec,
  type ProgramSpec,
  type RawResult,
  type SandboxLimits,
  type ScriptedItemData,
  type ScriptFunction,
  type SetupSpec,
  type TargetSpec,
} from "@renderly/packs/scripted";
import type { TransitionUse } from "@renderly/core";
import * as THREE from "three";
import type { HostValues } from "./effect-program";
import type { EffectStatus } from "./effect-runtime";
import { halfFloatTargetBytes, type MemoryBudget } from "./memory";

export type ScriptBackend = "quickjs" | "worker";

/** Checkpoints a simulation keeps at most (each holds every state picture). */
const MAX_CHECKPOINTS = 32;
/** Setups kept per item (sizes and seeds in use). */
const MAX_INSTANCES = 3;
/** Answers kept for an asynchronous sandbox, per item. */
const MAX_ANSWERS = 2048;

const HEADER = [
  "precision highp float;",
  "precision highp int;",
  "precision highp sampler2D;",
  "uniform sampler2D u_from;",
  "uniform sampler2D u_to;",
  "uniform float u_progress;",
  "uniform float u_time;",
  "uniform int u_frame;",
  "uniform vec2 u_resolution;",
  "uniform mat4 u_projection;",
  "uniform mat4 u_view;",
];
const HOST_UNIFORMS = new Set([
  "u_from",
  "u_to",
  "u_progress",
  "u_time",
  "u_frame",
  "u_resolution",
  "u_projection",
  "u_view",
]);
const FULLSCREEN_VERTEX = [
  "in vec3 position;",
  "out vec2 v_uv;",
  "void main() {",
  "  v_uv = position.xy * 0.5 + 0.5;",
  "  gl_Position = vec4(position.xy, 0.0, 1.0);",
  "}",
].join("\n");

/** One triangle over the whole target (the draws that name no geometry). */
const FULLSCREEN = new THREE.BufferGeometry();
FULLSCREEN.setAttribute(
  "position",
  new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
);
const IDENTITY = new THREE.Matrix4();

/** A program's source with the files it joins, for mapping compiler lines back to them. */
interface Assembled {
  source: string;
  /** [first line, file] of each joined file, in order (1-based lines of `source`). */
  files: [number, string][];
}

function assemble(
  stage: "vertex" | "fragment",
  files: string[],
  shaders: Readonly<Record<string, string>>,
  fullscreen: boolean,
): Assembled {
  const head = [...HEADER];
  if (stage === "fragment") {
    if (fullscreen) head.push("in vec2 v_uv;");
    head.push("layout(location = 0) out vec4 o_color;");
  }
  // Line 1 is the version line three.js writes (and the compile check too).
  let line = head.length + 2;
  const parts: string[] = [head.join("\n")];
  const map: [number, string][] = [];
  if (files.length === 0) {
    parts.push(FULLSCREEN_VERTEX);
  } else {
    for (const file of files) {
      const text = shaders[file] ?? "";
      map.push([line, file]);
      parts.push(text);
      line += text.split("\n").length;
    }
  }
  return { source: parts.join("\n"), files: map };
}

/** "file line N: reason" for each error of a compiler log. */
function messages(log: string, assembled: Assembled, stage: string): string[] {
  const out: string[] = [];
  for (const raw of log.split(/\r?\n/)) {
    const m = /^(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(raw.trim());
    if (!m) {
      if (raw.trim() && !/compilation terminated/i.test(raw)) out.push(`${stage}: ${raw.trim()}`);
      continue;
    }
    const at = Number(m[1]);
    let file = `${stage} (host declarations)`;
    let first = 1;
    for (const [start, name] of assembled.files)
      if (at >= start) {
        file = name;
        first = start;
      }
    out.push(
      file.includes("host")
        ? `${file} line ${at}: ${m[2]}`
        : `${file} line ${at - first + 1}: ${m[2]}`,
    );
  }
  return out.length > 0 ? out : [`${stage}: ${log.trim() || "does not compile"}`];
}

interface ActiveUniform {
  type: number;
  size: number;
}

/** Compiles and links with the raw context: null and the active uniforms, or the messages. */
function compileCheck(
  gl: WebGL2RenderingContext,
  vertex: Assembled,
  fragment: Assembled,
): { ok: true; uniforms: Map<string, ActiveUniform> } | { ok: false; messages: string[] } {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  try {
    if (!vs || !fs || !program) return { ok: false, messages: ["the GPU context is lost"] };
    const problems: string[] = [];
    for (const [shader, assembled, stage] of [
      [vs, vertex, "vertex shader"],
      [fs, fragment, "fragment shader"],
    ] as const) {
      gl.shaderSource(shader, `#version 300 es\n${assembled.source}`);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        problems.push(...messages(gl.getShaderInfoLog(shader) ?? "", assembled, stage));
    }
    if (problems.length > 0) return { ok: false, messages: problems };
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      return { ok: false, messages: [`does not link: ${gl.getProgramInfoLog(program) ?? ""}`] };
    const uniforms = new Map<string, ActiveUniform>();
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      if (info) uniforms.set(info.name, { type: info.type, size: info.size });
    }
    return { ok: true, uniforms };
  } finally {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    if (program) gl.deleteProgram(program);
  }
}

// WebGL's uniform type numbers, written out: this module is imported where there is no WebGL
// (unit tests of code that imports the engine), so it cannot read them from
// WebGL2RenderingContext at load.
/** SAMPLER_2D, SAMPLER_3D, INT_SAMPLER_2D, UNSIGNED_INT_SAMPLER_2D. */
const SAMPLERS = new Set<number>([0x8b5e, 0x8b5f, 0x8dca, 0x8dd2]);
/** Numbers per value of FLOAT, INT, BOOL, UNSIGNED_INT, the vectors and mat3 and mat4. */
const LENGTHS = new Map<number, number>([
  [0x1406, 1],
  [0x1404, 1],
  [0x8b56, 1],
  [0x1405, 1],
  [0x8b50, 2],
  [0x8b51, 3],
  [0x8b52, 4],
  [0x8b53, 2],
  [0x8b54, 3],
  [0x8b55, 4],
  [0x8b5b, 9],
  [0x8b5c, 16],
]);

/** The value three.js is given for a uniform of `type`, before a draw sets it. */
function defaultValue(type: number): unknown {
  if (SAMPLERS.has(type)) return null;
  switch (LENGTHS.get(type)) {
    case 2:
      return new THREE.Vector2();
    case 3:
      return new THREE.Vector3();
    case 4:
      return new THREE.Vector4();
    case 9:
      return new THREE.Matrix3();
    case 16:
      return new THREE.Matrix4();
    default:
      return 0;
  }
}

function toValue(numbers: number[]): unknown {
  switch (numbers.length) {
    case 2:
      return new THREE.Vector2(...numbers);
    case 3:
      return new THREE.Vector3(...numbers);
    case 4:
      return new THREE.Vector4(...numbers);
    case 9:
      return new THREE.Matrix3().fromArray(numbers);
    default:
      return new THREE.Matrix4().fromArray(numbers);
  }
}

interface Program {
  spec: ProgramSpec;
  material: THREE.RawShaderMaterial;
  /** The program's own uniforms (not the host's), with their types. */
  uniforms: Map<string, ActiveUniform>;
}

interface Instance {
  key: string;
  setup: SetupSpec;
  width: number;
  height: number;
  geometries: Map<string, THREE.BufferGeometry>;
  programs: Map<string, Program>;
  /** Drawable objects per program and geometry ("" for the full-screen triangle). */
  objects: Map<string, THREE.Object3D>;
  /** Each target's pictures: one, or two for ping-pong (written: the last; read: the first). */
  targets: Map<string, THREE.WebGLRenderTarget[]>;
  out: THREE.WebGLRenderTarget;
  budgetKey: string;
  /** The simulation, for `temporal: simulated` items. */
  sim: Simulation | null;
}

interface Simulation {
  /** The transition (window and parameters) the state belongs to. */
  owner: string;
  /** Steps the state targets hold (steps 0 to step - 1 have run). */
  step: number;
  /** Checkpoints by step: every state target's pictures, in order. */
  checkpoints: Map<number, Map<string, THREE.WebGLRenderTarget[]>>;
}

interface ItemState {
  data: ScriptedItemData;
  backend: ScriptBackend;
  quickjs: QuickJsSandbox | null;
  worker: WorkerSandbox | null;
  starting: Promise<void>;
  suspended: string | null;
  reported: boolean;
  instances: Map<string, Instance>;
  /** Answers of an asynchronous sandbox, by call. */
  answers: Map<string, RawResult>;
  /** Moving average of the time per frame (calls and GPU submission), ms. */
  ms: number | null;
  /** The last frame's script time (sandbox calls), steps run and total, for benchmarks. */
  last: { scriptMs: number; steps: number; totalMs: number };
}

/** What a transition draw gives the runtime. */
export interface ScriptedDraw {
  use: TransitionUse;
  /** Where the window starts: the simulation belongs to one window. */
  start: number;
  host: HostValues;
}

/** Thrown inside a draw when an asynchronous sandbox has not answered a call yet. */
class Pending extends Error {}

export class ScriptedRuntime {
  private readonly items = new Map<string, ItemState>();
  private readonly gl: WebGL2RenderingContext;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly copy: THREE.RawShaderMaterial;
  private readonly copyMesh: THREE.Mesh;
  private readonly fill: THREE.RawShaderMaterial;
  private readonly fillMesh: THREE.Mesh;
  private readonly used = new Set<string>();
  /** Which sandbox new items get (the prototypes' comparison switches it). */
  backend: ScriptBackend = "quickjs";
  limits: SandboxLimits = DEFAULT_SANDBOX_LIMITS;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    private readonly name = "",
    /** Called once per item that cannot run or is suspended, with the reason. */
    private readonly onError?: (key: string, message: string) => void,
    /** Called when an item became ready to draw (its sandbox started). */
    private readonly onReady?: () => void,
  ) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.copy = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: `precision highp float;\n${FULLSCREEN_VERTEX}`,
      fragmentShader: [
        "precision highp float;",
        "uniform sampler2D tImage;",
        "in vec2 v_uv;",
        "out vec4 o_color;",
        "void main() { o_color = texelFetch(tImage, ivec2(gl_FragCoord.xy), 0); }",
      ].join("\n"),
      uniforms: { tImage: { value: null } },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.copyMesh = new THREE.Mesh(FULLSCREEN, this.copy);
    this.copyMesh.frustumCulled = false;
    this.fill = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: `precision highp float;\n${FULLSCREEN_VERTEX}`,
      fragmentShader: [
        "precision highp float;",
        "uniform vec4 uValue;",
        "in vec2 v_uv;",
        "out vec4 o_color;",
        "void main() { o_color = uValue; }",
      ].join("\n"),
      uniforms: { uValue: { value: new THREE.Vector4() } },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.fillMesh = new THREE.Mesh(FULLSCREEN, this.fill);
    this.fillMesh.frustumCulled = false;
  }

  /**
   * Sets every pixel of `target` to `value` exactly (and clears its depth). A draw, not a clear:
   * three.js premultiplies a clear colour by its alpha, which would turn [0, 0, 1, 0] into zeros.
   */
  private fillTarget(target: THREE.WebGLRenderTarget, value: readonly number[]): void {
    const r = this.renderer;
    r.setRenderTarget(target);
    if (target.depthBuffer) r.clear(false, true, false);
    (this.fill.uniforms["uValue"]?.value as THREE.Vector4).set(
      value[0] ?? 0,
      value[1] ?? 0,
      value[2] ?? 0,
      value[3] ?? 0,
    );
    this.scene.add(this.fillMesh);
    r.render(this.scene, this.camera);
    this.scene.remove(this.fillMesh);
  }

  has(key: string): boolean {
    return this.items.has(key);
  }

  /** Gives the runtime a scripted item, or takes it away (null). Starts its sandbox. */
  setItem(key: string, data: ScriptedItemData | null): void {
    this.drop(key);
    if (!data) return;
    const state: ItemState = {
      data,
      backend: this.backend,
      quickjs: null,
      worker: null,
      starting: Promise.resolve(),
      suspended: null,
      reported: false,
      instances: new Map(),
      answers: new Map(),
      ms: null,
      last: { scriptMs: 0, steps: 0, totalMs: 0 },
    };
    const limits = this.limits;
    state.starting = (
      state.backend === "quickjs"
        ? loadQuickJs().then((module) => {
            state.quickjs = new QuickJsSandbox(module, data.script, data.scriptFile, limits);
          })
        : WorkerSandbox.create(data.script, data.scriptFile, limits).then((sandbox) => {
            state.worker = sandbox;
          })
    ).then(
      () => {
        if (this.items.get(key) === state) this.onReady?.();
        else state.quickjs?.dispose();
      },
      (error: unknown) => this.suspend(key, state, error),
    );
    this.items.set(key, state);
  }

  /** Resolves once every item's sandbox has started (or failed to). */
  async ready(): Promise<void> {
    await Promise.all([...this.items.values()].map((s) => s.starting));
  }

  private suspend(key: string, state: ItemState, error: unknown): void {
    if (state.suspended) return;
    const reason =
      error instanceof ScriptError || error instanceof GraphError ? error.message : String(error);
    state.suspended = `${state.data.item.name} (${key}) is suspended: ${reason}`;
    state.quickjs?.dispose();
    state.worker?.dispose();
    for (const inst of state.instances.values()) this.releaseInstance(key, inst);
    state.instances.clear();
    if (!state.reported) {
      state.reported = true;
      this.onError?.(key, state.suspended);
    }
  }

  /** The reason `key` is suspended, or null. */
  suspended(key: string): string | null {
    return this.items.get(key)?.suspended ?? null;
  }

  /** The last frame's costs of `key`: script time, steps run, total CPU time (ms). */
  lastFrame(key: string): { scriptMs: number; steps: number; totalMs: number } | null {
    return this.items.get(key)?.last ?? null;
  }

  // --- calls ---

  private ctx(state: ItemState, size: { width: number; height: number }, seed: number) {
    void state;
    return { width: size.width, height: size.height, aspect: size.width / size.height, seed };
  }

  private callKey(inst: string, name: ScriptFunction, index: number, params: unknown): string {
    return `${inst}|${name}|${index}|${JSON.stringify(params)}`;
  }

  /** The answer to one call: at once from QuickJS, from the prepared answers for a worker. */
  private answer(state: ItemState, key: string, name: ScriptFunction, args: CallArgs): RawResult {
    if (state.backend === "quickjs") {
      if (!state.quickjs) throw new Pending();
      const started = performance.now();
      try {
        return state.quickjs.call(name, args);
      } finally {
        state.last.scriptMs += performance.now() - started;
      }
    }
    const raw = state.answers.get(key);
    if (!raw) throw new Pending();
    return raw;
  }

  private instanceKey(size: { width: number; height: number }, seed: number): string {
    return `${size.width}x${size.height}:${seed >>> 0}`;
  }

  /**
   * For an asynchronous sandbox: asks for every call the next draw of this transition will make
   * (setup if new, the steps from where the simulation can start, the frame) and keeps the
   * answers. Nothing to do for QuickJS.
   */
  async prepare(
    key: string,
    draw: ScriptedDraw,
    size: { width: number; height: number },
  ): Promise<void> {
    const state = this.items.get(key);
    if (!state || state.backend !== "worker") return;
    await state.starting;
    const sandbox = state.worker;
    if (!sandbox || state.suspended) return;
    const seed = draw.use.seed >>> 0;
    const ik = this.instanceKey(size, seed);
    const ctx = this.ctx(state, size, seed);
    const params = draw.use.params;
    const wanted: [string, ScriptFunction, CallArgs][] = [];
    if (!state.instances.has(ik))
      wanted.push([
        this.callKey(ik, "setup", 0, null),
        "setup",
        { ctx, seed: callSeed(seed, "setup", 0) },
      ]);
    const temporal = state.data.item.temporal;
    if (temporal) {
      const target = Math.round((draw.host.progress ?? 0) * temporal.steps);
      const sim = state.instances.get(ik)?.sim;
      const owner = this.owner(draw);
      let from = 0;
      if (sim && sim.owner === owner) {
        if (sim.step <= target) from = sim.step;
        else for (const k of sim.checkpoints.keys()) if (k <= target && k > from) from = k;
      }
      for (let n = from; n < target; n++)
        wanted.push([
          this.callKey(ik, "step", n, params),
          "step",
          { ctx, a: n, b: params, seed: callSeed(seed, "step", n) },
        ]);
    }
    const t = { progress: draw.host.progress ?? 0, time: draw.host.time, frame: draw.host.frame };
    wanted.push([
      this.callKey(ik, "frame", draw.host.frame, params),
      "frame",
      { ctx, a: t, b: params, seed: callSeed(seed, "frame", draw.host.frame) },
    ]);
    const missing = wanted.filter(([k]) => !state.answers.has(k));
    const started = performance.now();
    try {
      // Sent all at once: the worker answers in order, one message each.
      const results = await Promise.all(missing.map(([, name, args]) => sandbox.call(name, args)));
      missing.forEach(([k], i) => state.answers.set(k, results[i] as RawResult));
      while (state.answers.size > MAX_ANSWERS)
        state.answers.delete(state.answers.keys().next().value as string);
    } catch (error) {
      this.suspend(key, state, error);
    } finally {
      state.last.scriptMs = performance.now() - started;
    }
  }

  private owner(draw: ScriptedDraw): string {
    return `${draw.start}|${JSON.stringify(draw.use.params)}`;
  }

  // --- drawing ---

  /**
   * Runs a scripted transition over `from` and `to` (pictures of the output size). Returns its
   * picture, valid until the next call, or null when it cannot draw now (suspended, starting, an
   * answer still missing, no memory): the caller then draws a plain cut.
   */
  runTransition(
    key: string,
    draw: ScriptedDraw,
    from: THREE.Texture,
    to: THREE.Texture,
    size: { width: number; height: number },
  ): THREE.Texture | null {
    const state = this.items.get(key);
    if (!state || state.suspended) return null;
    const progress = draw.host.progress ?? 0;
    // A transition is exactly its clips at its ends, without running the script.
    if (progress <= 0) return from;
    if (progress >= 1) return to;
    const started = performance.now();
    state.last = {
      scriptMs: state.backend === "quickjs" ? 0 : state.last.scriptMs,
      steps: 0,
      totalMs: 0,
    };
    try {
      const inst = this.instance(key, state, draw, size);
      if (!inst) return null;
      const params = draw.use.params;
      const seed = draw.use.seed >>> 0;
      const ctx = this.ctx(state, size, seed);
      const host = { from, to, progress, time: draw.host.time, frame: draw.host.frame };
      const temporal = state.data.item.temporal;
      if (temporal)
        this.simulate(key, state, inst, draw, Math.round(progress * temporal.steps), host, ctx);
      const t = { progress, time: draw.host.time, frame: draw.host.frame };
      const raw = this.answer(
        state,
        this.callKey(inst.key, "frame", draw.host.frame, params),
        "frame",
        {
          ctx,
          a: t,
          b: params,
          seed: callSeed(seed, "frame", draw.host.frame),
        },
      );
      const call = checkCall(decodeResult(raw), inst.setup, "frame()");
      for (const pass of call.passes)
        if (pass.target !== OUT && inst.setup.targets.get(pass.target)?.state)
          throw new GraphError(`frame() writes the state target "${pass.target}": only step() may`);
      this.clearScratch(inst);
      this.execute(inst, call, host);
      this.used.add(key);
      return inst.out.texture;
    } catch (error) {
      if (error instanceof Pending) return null;
      this.suspend(key, state, error);
      return null;
    } finally {
      const ms = performance.now() - started;
      state.last.totalMs = ms;
      state.ms = state.ms === null ? ms : state.ms * 0.9 + ms * 0.1;
    }
  }

  /** The setup for this size and seed, made on first use. Null past the memory ceiling. */
  private instance(
    key: string,
    state: ItemState,
    draw: ScriptedDraw,
    size: { width: number; height: number },
  ): Instance | null {
    const seed = draw.use.seed >>> 0;
    const ik = this.instanceKey(size, seed);
    const known = state.instances.get(ik);
    if (known) {
      // Most recently used last.
      state.instances.delete(ik);
      state.instances.set(ik, known);
      return known;
    }
    const raw = this.answer(state, this.callKey(ik, "setup", 0, null), "setup", {
      ctx: this.ctx(state, size, seed),
      seed: callSeed(seed, "setup", 0),
    });
    const shaders = new Set(Object.keys(state.data.shaders));
    const setup = checkSetup(decodeResult(raw), shaders, state.data.item.temporal !== undefined);
    while (state.instances.size >= MAX_INSTANCES) {
      const [oldest, old] = state.instances.entries().next().value as [string, Instance];
      this.releaseInstance(key, old);
      state.instances.delete(oldest);
    }
    const inst = this.build(key, state, ik, setup, size);
    if (!inst) throw new GraphError("its pictures are past the memory ceiling");
    state.instances.set(ik, inst);
    return inst;
  }

  private build(
    key: string,
    state: ItemState,
    ik: string,
    setup: SetupSpec,
    size: { width: number; height: number },
  ): Instance | null {
    const { width, height } = size;
    // Memory first: every picture (and its depth), and the geometry.
    const wantsDepth = [...setup.programs.values()].some((p) => p.depth);
    let bytes = halfFloatTargetBytes(width, height) + (wantsDepth ? width * height * 4 : 0);
    for (const t of setup.targets.values()) {
      const [w, h] = targetPixels(t.size, width, height);
      bytes += (t.pingPong ? 2 : 1) * (halfFloatTargetBytes(w, h) + (t.depth ? w * h * 4 : 0));
    }
    for (const g of setup.geometries.values()) {
      for (const a of g.attributes.values()) bytes += a.data.byteLength;
      for (const a of g.instanced.values()) bytes += a.data.byteLength;
      bytes += g.index?.byteLength ?? 0;
    }
    const budgetKey = `${this.name}scripted ${key} ${ik}`;
    if (!this.budget.reserve(budgetKey, bytes)) return null;

    const programs = new Map<string, Program>();
    for (const [name, spec] of setup.programs) {
      const fullscreen = spec.vertex.length === 0;
      const vertex = assemble("vertex", spec.vertex, state.data.shaders, fullscreen);
      const fragment = assemble("fragment", spec.fragment, state.data.shaders, fullscreen);
      const checked = compileCheck(this.gl, vertex, fragment);
      if (!checked.ok) {
        this.budget.release(budgetKey);
        for (const p of programs.values()) p.material.dispose();
        throw new GraphError(`program "${name}" does not compile: ${checked.messages.join("; ")}`);
      }
      const uniforms: Record<string, THREE.IUniform> = {};
      const own = new Map<string, ActiveUniform>();
      for (const [u, info] of checked.uniforms) {
        uniforms[u] = { value: defaultValue(info.type) };
        if (!HOST_UNIFORMS.has(u) && !u.includes("[")) own.set(u, info);
      }
      programs.set(name, {
        spec,
        uniforms: own,
        material: new THREE.RawShaderMaterial({
          glslVersion: THREE.GLSL3,
          vertexShader: vertex.source,
          fragmentShader: fragment.source,
          uniforms,
          depthTest: spec.depth,
          depthWrite: spec.depth,
          side:
            spec.cull === "none"
              ? THREE.DoubleSide
              : spec.cull === "back"
                ? THREE.FrontSide
                : THREE.BackSide,
          ...blending(spec.blend),
        }),
      });
    }
    const geometries = new Map<string, THREE.BufferGeometry>();
    for (const [name, spec] of setup.geometries) geometries.set(name, toGeometry(spec));
    const targets = new Map<string, THREE.WebGLRenderTarget[]>();
    for (const [name, t] of setup.targets) {
      const [w, h] = targetPixels(t.size, width, height);
      targets.set(
        name,
        Array.from({ length: t.pingPong ? 2 : 1 }, () => newTarget(w, h, t.filter, t.depth)),
      );
    }
    const inst: Instance = {
      key: ik,
      setup,
      width,
      height,
      geometries,
      programs,
      objects: new Map(),
      targets,
      out: newTarget(width, height, "linear", wantsDepth),
      budgetKey,
      sim: state.data.item.temporal ? { owner: "", step: -1, checkpoints: new Map() } : null,
    };
    return inst;
  }

  /** Brings the state targets to `target` steps: from where they are, a checkpoint, or the start. */
  private simulate(
    key: string,
    state: ItemState,
    inst: Instance,
    draw: ScriptedDraw,
    target: number,
    host: HostPictures,
    ctx: Record<string, number>,
  ): void {
    const sim = inst.sim;
    const temporal = state.data.item.temporal;
    if (!sim || !temporal) return;
    const owner = this.owner(draw);
    if (sim.owner !== owner) {
      for (const cp of sim.checkpoints.values()) this.releaseCheckpoint(key, inst, cp);
      sim.checkpoints.clear();
      sim.owner = owner;
      sim.step = -1;
    }
    if (sim.step < 0 || sim.step > target) {
      let best = 0;
      for (const k of sim.checkpoints.keys()) if (k <= target && k > best) best = k;
      const cp = sim.checkpoints.get(best);
      if (cp) this.restore(inst, cp);
      else this.resetState(inst);
      sim.step = cp ? best : 0;
    }
    const every = temporal.checkpointEvery ?? 16;
    const params = draw.use.params;
    const seed = draw.use.seed >>> 0;
    while (sim.step < target) {
      const n = sim.step;
      const raw = this.answer(state, this.callKey(inst.key, "step", n, params), "step", {
        ctx,
        a: n,
        b: params,
        seed: callSeed(seed, "step", n),
      });
      const call = checkCall(decodeResult(raw), inst.setup, `step(${n})`);
      if (call.passes.some((p) => p.target === OUT))
        throw new GraphError(`step(${n}) writes "out": only frame() may`);
      this.clearScratch(inst);
      this.execute(inst, call, host);
      sim.step = n + 1;
      state.last.steps++;
      if (
        sim.step % every === 0 &&
        !sim.checkpoints.has(sim.step) &&
        sim.checkpoints.size < MAX_CHECKPOINTS
      )
        this.checkpoint(key, inst, sim);
    }
  }

  private stateTargets(inst: Instance): [string, THREE.WebGLRenderTarget[], TargetSpec][] {
    const out: [string, THREE.WebGLRenderTarget[], TargetSpec][] = [];
    for (const [name, list] of inst.targets) {
      const spec = inst.setup.targets.get(name);
      if (spec?.state) out.push([name, list, spec]);
    }
    return out;
  }

  private resetState(inst: Instance): void {
    for (const [, list, spec] of this.stateTargets(inst))
      for (const target of list) this.fillTarget(target, spec.initial);
  }

  /** Clears every target that is not state, so nothing carries from one call to the next. */
  private clearScratch(inst: Instance): void {
    const r = this.renderer;
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    for (const [name, list] of inst.targets) {
      if (inst.setup.targets.get(name)?.state) continue;
      for (const target of list) {
        r.setRenderTarget(target);
        r.clear(true, true, false);
      }
    }
  }

  private copyInto(source: THREE.WebGLRenderTarget, into: THREE.WebGLRenderTarget): void {
    (this.copy.uniforms["tImage"] as THREE.IUniform).value = source.texture;
    this.scene.add(this.copyMesh);
    this.renderer.setRenderTarget(into);
    this.renderer.render(this.scene, this.camera);
    this.scene.remove(this.copyMesh);
  }

  private checkpoint(key: string, inst: Instance, sim: Simulation): void {
    const pictures = new Map<string, THREE.WebGLRenderTarget[]>();
    let bytes = 0;
    for (const [, list] of this.stateTargets(inst))
      for (const t of list) bytes += halfFloatTargetBytes(t.width, t.height);
    if (
      !this.budget.reserve(`${this.name}scripted ${key} ${inst.key} checkpoint ${sim.step}`, bytes)
    )
      return;
    for (const [name, list, spec] of this.stateTargets(inst))
      pictures.set(
        name,
        list.map((t) => {
          const copy = newTarget(t.width, t.height, spec.filter, false);
          this.copyInto(t, copy);
          return copy;
        }),
      );
    sim.checkpoints.set(sim.step, pictures);
  }

  private restore(inst: Instance, cp: Map<string, THREE.WebGLRenderTarget[]>): void {
    for (const [name, list] of this.stateTargets(inst)) {
      const saved = cp.get(name);
      if (saved) list.forEach((t, i) => this.copyInto(saved[i] as THREE.WebGLRenderTarget, t));
    }
  }

  private releaseCheckpoint(
    key: string,
    inst: Instance,
    cp: Map<string, THREE.WebGLRenderTarget[]>,
  ): void {
    for (const list of cp.values()) for (const t of list) t.dispose();
    for (const [step, other] of inst.sim?.checkpoints ?? [])
      if (other === cp)
        this.budget.release(`${this.name}scripted ${key} ${inst.key} checkpoint ${step}`);
  }

  /** Executes checked passes. */
  private execute(inst: Instance, call: CallSpec, host: HostPictures): void {
    const r = this.renderer;
    for (const pass of call.passes) {
      const writes =
        pass.target === OUT ? null : (inst.targets.get(pass.target) as THREE.WebGLRenderTarget[]);
      const target = writes ? (writes[writes.length - 1] as THREE.WebGLRenderTarget) : inst.out;
      if (pass.clear) this.fillTarget(target, pass.clear);
      r.setRenderTarget(target);
      for (const draw of pass.draws) {
        const program = inst.programs.get(draw.program) as Program;
        const u = program.material.uniforms;
        for (const [name, info] of program.uniforms)
          (u[name] as THREE.IUniform).value = defaultValue(info.type);
        for (const [name, spec] of draw.uniforms) {
          const info = program.uniforms.get(name);
          if (!info) continue; // a uniform the shader does not use
          const slot = u[name] as THREE.IUniform;
          if (SAMPLERS.has(info.type)) {
            if (spec.kind !== "texture")
              throw new GraphError(`uniform ${name} is a texture: give {texture}`);
            slot.value = this.texture(inst, spec.name, host);
          } else {
            const length = LENGTHS.get(info.type) ?? 0;
            const given =
              spec.kind === "number" ? [spec.value] : spec.kind === "vector" ? spec.value : null;
            if (!given || given.length !== length)
              throw new GraphError(`uniform ${name} needs ${length} number(s)`);
            slot.value = length === 1 ? given[0] : toValue(given);
          }
        }
        setHost(u, "u_from", host.from);
        setHost(u, "u_to", host.to);
        setHost(u, "u_progress", host.progress);
        setHost(u, "u_time", host.time);
        setHost(u, "u_frame", host.frame);
        setHost(u, "u_resolution", new THREE.Vector2(target.width, target.height));
        const [projection, view] = matrices(draw.camera, target.width / target.height);
        setHost(u, "u_projection", projection);
        setHost(u, "u_view", view);
        const object = this.object(inst, program, draw.program, draw.geometry);
        const geometry = draw.geometry === null ? null : inst.setup.geometries.get(draw.geometry);
        if (geometry && geometry.instances > 0)
          ((object as THREE.Mesh).geometry as THREE.InstancedBufferGeometry).instanceCount =
            draw.instances ?? geometry.instances;
        this.scene.add(object);
        r.render(this.scene, this.camera);
        this.scene.remove(object);
      }
      if (writes && writes.length === 2) writes.reverse();
    }
  }

  private texture(inst: Instance, name: string, host: HostPictures): THREE.Texture {
    if (name === "from") return host.from;
    if (name === "to") return host.to;
    const list = inst.targets.get(name) as THREE.WebGLRenderTarget[];
    return (list[0] as THREE.WebGLRenderTarget).texture;
  }

  private object(
    inst: Instance,
    program: Program,
    programName: string,
    geometryName: string | null,
  ): THREE.Object3D {
    const id = `${programName}|${geometryName ?? ""}`;
    let object = inst.objects.get(id);
    if (!object) {
      const spec = geometryName === null ? null : inst.setup.geometries.get(geometryName);
      const geometry =
        geometryName === null
          ? FULLSCREEN
          : (inst.geometries.get(geometryName) as THREE.BufferGeometry);
      object =
        spec?.mode === "points"
          ? new THREE.Points(geometry, program.material)
          : spec?.mode === "lines"
            ? new THREE.LineSegments(geometry, program.material)
            : new THREE.Mesh(geometry, program.material);
      object.frustumCulled = false;
      inst.objects.set(id, object);
    }
    return object;
  }

  // --- status and memory ---

  /** Items suspended, and the time per frame of those that ran since the last call. */
  status(): EffectStatus[] {
    const out: EffectStatus[] = [];
    for (const [key, state] of this.items) {
      if (state.suspended) out.push({ key, name: state.data.item.name, error: state.suspended });
      else if (this.used.has(key) && state.ms !== null)
        out.push({
          key,
          name: state.data.item.name,
          ms: Math.round(state.ms * 100) / 100,
          slow: state.ms > 4,
        });
    }
    this.used.clear();
    return out;
  }

  private releaseInstance(key: string, inst: Instance): void {
    for (const cp of inst.sim?.checkpoints.values() ?? []) this.releaseCheckpoint(key, inst, cp);
    for (const g of inst.geometries.values()) g.dispose();
    for (const p of inst.programs.values()) p.material.dispose();
    for (const list of inst.targets.values()) for (const t of list) t.dispose();
    inst.out.dispose();
    this.budget.release(inst.budgetKey);
  }

  /** Frees every item's pictures (the working size changed); they are made again on next use. */
  releaseTargetsAll(): void {
    for (const [key, state] of this.items) {
      for (const inst of state.instances.values()) this.releaseInstance(key, inst);
      state.instances.clear();
    }
  }

  private drop(key: string): void {
    const state = this.items.get(key);
    if (!state) return;
    for (const inst of state.instances.values()) this.releaseInstance(key, inst);
    state.quickjs?.dispose();
    state.worker?.dispose();
    this.items.delete(key);
  }

  dispose(): void {
    for (const key of [...this.items.keys()]) this.drop(key);
    this.copy.dispose();
    this.fill.dispose();
  }
}

interface HostPictures {
  from: THREE.Texture;
  to: THREE.Texture;
  progress: number;
  time: number;
  frame: number;
}

function setHost(u: Record<string, THREE.IUniform>, name: string, value: unknown): void {
  const slot = u[name];
  if (slot) slot.value = value;
}

function blending(blend: ProgramSpec["blend"]): Partial<THREE.ShaderMaterialParameters> {
  switch (blend) {
    case "none":
      return { blending: THREE.NoBlending };
    case "normal":
      return { blending: THREE.NormalBlending, transparent: true };
    case "premultiplied":
      return {
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        transparent: true,
      };
    case "add":
      return {
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneFactor,
        transparent: true,
      };
  }
}

function newTarget(
  width: number,
  height: number,
  filter: "linear" | "nearest",
  depth: boolean,
): THREE.WebGLRenderTarget {
  const f = filter === "nearest" ? THREE.NearestFilter : THREE.LinearFilter;
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: f,
    magFilter: f,
    depthBuffer: depth,
    generateMipmaps: false,
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  return target;
}

function toGeometry(spec: GeometrySpec): THREE.BufferGeometry {
  const geometry =
    spec.instanced.size > 0 ? new THREE.InstancedBufferGeometry() : new THREE.BufferGeometry();
  for (const [name, a] of spec.attributes)
    geometry.setAttribute(name, new THREE.BufferAttribute(a.data, a.size));
  for (const [name, a] of spec.instanced)
    geometry.setAttribute(name, new THREE.InstancedBufferAttribute(a.data, a.size));
  if (spec.index) geometry.setIndex(new THREE.BufferAttribute(spec.index, 1));
  // Without a `position` attribute three.js cannot tell how many vertices to draw.
  geometry.setDrawRange(0, spec.index ? spec.index.length : spec.vertices);
  if (geometry instanceof THREE.InstancedBufferGeometry) geometry.instanceCount = spec.instances;
  return geometry;
}

const projectionCamera = new THREE.PerspectiveCamera();
const orthographicCamera = new THREE.OrthographicCamera();

/** u_projection and u_view of a draw's camera (the identity without one). */
function matrices(camera: CameraSpec | null, aspect: number): [THREE.Matrix4, THREE.Matrix4] {
  if (!camera) return [IDENTITY, IDENTITY];
  let cam: THREE.Camera;
  if (camera.kind === "perspective") {
    const c = projectionCamera;
    c.fov = camera.fov;
    c.aspect = aspect;
    c.near = camera.near;
    c.far = camera.far;
    c.updateProjectionMatrix();
    cam = c;
  } else {
    const c = orthographicCamera;
    c.left = camera.left;
    c.right = camera.right;
    c.top = camera.top;
    c.bottom = camera.bottom;
    c.near = camera.near;
    c.far = camera.far;
    c.updateProjectionMatrix();
    cam = c;
  }
  cam.position.set(...camera.position);
  cam.updateMatrixWorld(true);
  return [cam.projectionMatrix.clone(), cam.matrixWorldInverse.clone()];
}
