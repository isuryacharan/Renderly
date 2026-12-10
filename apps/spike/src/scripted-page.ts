// The scripted-pack sandbox prototypes (S3.9), driven by `pnpm test:scripted` through
// `window.scripted`:
// - match: each port (packs/scripted), run through the real compositor, against the proof of
//   concept's own code (poc-reference/, three.js scenes as the POC built them) at the same
//   progress and time, on the same two pictures, both without bloom and in display values;
// - determinism: frame N rendered cold equals frame N after rendering 0..N in turn (and, for the
//   simulation, after going past it and seeking back), in either sandbox;
// - parity: the real preview (render worker) and the real export path (export worker) render
//   the same frames of decoded video with each port, byte for byte;
// - hostile: every hostile sample pack in both sandboxes, with the evidence outside them;
// - suspension: items over their budgets, or broken, are reported once and drawn as a cut;
// - bench: frame cost at 1920 × 1080 in both sandboxes.

import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./spike.css";
import type { TransitionUse } from "@renderly/core";
import {
  createExporter,
  createPreview,
  StillRenderer,
  toTransform,
  type CutPair,
  type Cut,
  type Image,
  type LayerDraw,
  type ReferenceLayer,
  type ScriptBackend,
} from "@renderly/engine";
import {
  decodeResult,
  HOSTILE_PACKS,
  loadQuickJs,
  loadScriptedPack,
  QuickJsSandbox,
  ScriptError,
  WorkerSandbox,
  type ScriptedItemData,
} from "@renderly/packs/scripted";
import { BufferTarget, CanvasSource, Output, QUALITY_HIGH, WebMOutputFormat } from "mediabunny";
import * as THREE from "three";
import { feathersEffect } from "./poc-reference/feathers";
import { particlesEffect } from "./poc-reference/particles";
import { pixelSortEffect } from "./poc-reference/pixelsort";
import { shatterEffect } from "./poc-reference/shatter";
import { smokeEffect } from "./poc-reference/smoke";
import type { EffectDef } from "./poc-reference/types";
import { loadTransitions } from "./golden-transitions";

const FILES = import.meta.glob("../../../packs/scripted/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const RATE: [number, number] = [30, 1];
const FRAME = 705_600_000 / 30;
/** Windows here are 45 frames (1.5 s at 30 fps): frame k is progress k / 45. */
const FRAMES = 45;

const POC: Record<string, EffectDef> = {
  "glass-shatter": shatterEffect,
  "particle-disintegrate": particlesEffect,
  smoke: smokeEffect,
  feathers: feathersEffect,
  "pixel-sort": pixelSortEffect,
};

function loadItems(): ScriptedItemData[] {
  const files = Object.fromEntries(
    Object.entries(FILES).map(([path, text]) => [
      path.replace("../../../packs/scripted/", ""),
      text,
    ]),
  );
  const loaded = loadScriptedPack(files);
  if (!loaded.ok) throw new Error(loaded.problems.join("; "));
  return loaded.items;
}
const items = loadItems();
const keyOf = (data: { pack: string; version: string; item: { id: string } }) =>
  `${data.pack}/${data.item.id}@${data.version}`;

/**
 * A busy test picture (stripes, a checker, discs), so displaced or scattered pixels show: `variant`
 * gives the incoming clip a different one.
 */
function busyPicture(width: number, height: number, variant: number): Image {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const checker = (Math.floor(u * 16) + Math.floor(v * 9) + variant) % 2;
      const stripe = 0.5 + 0.5 * Math.sin((u * 23 + v * 7 + variant) * Math.PI);
      const d = Math.hypot(u - (variant ? 0.62 : 0.35), (v - 0.45) * (height / width));
      const disc = Math.max(0, Math.min(1, (0.2 - d) / 0.02));
      const o = (y * width + x) * 4;
      const base = variant
        ? [0.15 + 0.5 * v, 0.35 * stripe, 0.6 - 0.4 * u]
        : [0.2 + 0.6 * u, 0.25 + 0.5 * stripe, 0.3];
      data[o] = Math.min(1, (base[0] as number) * (0.75 + 0.25 * checker) + disc * 0.5);
      data[o + 1] = Math.min(1, (base[1] as number) * (0.75 + 0.25 * checker) + disc * 0.4);
      data[o + 2] = Math.min(1, (base[2] as number) * (0.75 + 0.25 * checker) + disc * 0.1);
      data[o + 3] = 1;
    }
  return { width, height, data };
}

function useOf(id: string, seed = 0x5eed): TransitionUse {
  return {
    pack: "builtin.scripted",
    item: id,
    version: "1.0.0",
    hash: "",
    params: {},
    easing: "linear",
    overlap: true,
    seed,
    rate: RATE,
  };
}

const pairOf = (use: TransitionUse): CutPair => ({
  layer: 0,
  start: 0,
  at: FRAMES * FRAME,
  end: FRAMES * FRAME,
  use,
});

function frameLayers(a: Image, b: Image, use: TransitionUse, frame: number): ReferenceLayer[] {
  return [
    {
      image: a,
      transform: toTransform({}),
      transition: {
        to: { image: b, transform: toTransform({}) },
        pair: pairOf(use),
        t: frame * FRAME,
      },
    },
  ];
}

interface Still {
  still: StillRenderer;
  errors: Map<string, string>;
}

/** A compositor on its own canvas with the scripted items in the given sandbox. */
async function still(
  width: number,
  height: number,
  backend: ScriptBackend,
  extra: ScriptedItemData[] = [],
): Promise<Still> {
  const errors = new Map<string, string>();
  const canvas = document.createElement("canvas");
  const s = new StillRenderer(canvas, width, height, {
    onEffectError: (key, message) => errors.set(key, message),
  });
  s.compositor.setScriptBackend(backend);
  for (const item of [...items, ...extra]) s.setItem(item);
  await s.compositor.effectsReady();
  return { still: s, errors };
}

const renderWith = (s: StillRenderer, backend: ScriptBackend, layers: ReferenceLayer[]) =>
  backend === "quickjs" ? Promise.resolve(s.render(layers)) : s.renderPrepared(layers);

interface Difference {
  max: number;
  mean: number;
  /** Share of pixels with a channel more than 3 steps off. */
  outliers: number;
}

function difference(x: Uint8Array, y: Uint8Array): Difference {
  let max = 0;
  let sum = 0;
  let outliers = 0;
  const pixels = Math.min(x.length, y.length) / 4;
  for (let p = 0; p < pixels; p++) {
    let worst = 0;
    for (let c = 0; c < 4; c++) {
      const d = Math.abs((x[p * 4 + c] ?? 0) - (y[p * 4 + c] ?? 0));
      worst = Math.max(worst, d);
      sum += d;
    }
    max = Math.max(max, worst);
    if (worst > 3) outliers++;
  }
  return { max, mean: sum / (pixels * 4), outliers: outliers / pixels };
}

const identical = (x: Uint8Array, y: Uint8Array) =>
  x.length === y.length && x.every((v, i) => v === y[i]);

// --- the proof of concept, as it rendered ---

const COPY_FRAGMENT = `
uniform sampler2D tImage;
varying vec2 vUv;
void main() { gl_FragColor = texture2D(tImage, vUv); }`;

/**
 * Renders the POC's effect at each of `steps` ([progress, time]) in turn, as its compositor did
 * (one effect instance; the scene into a half-float target), without its bloom, with textures
 * holding the same values as the port's pictures (no colour conversion: display values, as
 * Renderly works). Read back through an 8-bit copy, rows bottom first, as the compositor does.
 */
function pocFrames(def: EffectDef, a: Image, b: Image, steps: [number, number][]): Uint8Array[] {
  const { width, height } = a;
  const canvas = document.createElement("canvas");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  const texture = (image: Image) => {
    const rows = new Float32Array(image.data.length);
    const stride = image.width * 4;
    for (let y = 0; y < image.height; y++)
      rows.set(image.data.subarray(y * stride, (y + 1) * stride), (image.height - 1 - y) * stride);
    const t = new THREE.DataTexture(
      rows,
      image.width,
      image.height,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.colorSpace = THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  const texA = texture(a);
  const texB = texture(b);
  const effect = def.create({ texA, texB, width, height, aspect: width / height, renderer });
  const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
  const eight = new THREE.WebGLRenderTarget(width, height, { type: THREE.UnsignedByteType });
  const copy = new THREE.ShaderMaterial({
    vertexShader:
      "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: COPY_FRAGMENT,
    uniforms: { tImage: { value: target.texture } },
  });
  const copyScene = new THREE.Scene();
  copyScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), copy));
  const copyCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const out: Uint8Array[] = [];
  try {
    for (const [progress, time] of steps) {
      effect.update(progress, time);
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(effect.scene, effect.camera);
      renderer.setRenderTarget(eight);
      renderer.render(copyScene, copyCamera);
      const pixels = new Uint8Array(width * height * 4);
      renderer.readRenderTargetPixels(eight, 0, 0, width, height, pixels);
      out.push(pixels);
    }
  } finally {
    effect.dispose();
    texA.dispose();
    texB.dispose();
    target.dispose();
    eight.dispose();
    copy.dispose();
    renderer.dispose();
  }
  return out;
}

// --- checks ---

/** Each port against the POC at these frames of a 45-frame window, at `width` × `height`. */
async function match(id: string, width: number, height: number, frames: number[]) {
  const a = busyPicture(width, height, 0);
  const b = busyPicture(width, height, 1);
  const def = POC[id];
  if (!def) throw new Error(`no POC for ${id}`);
  const poc = pocFrames(
    def,
    a,
    b,
    frames.map((k) => [k / FRAMES, (k * FRAME) / 705_600_000]),
  );
  const { still: s, errors } = await still(width, height, "quickjs");
  try {
    const use = useOf(id);
    return frames.map((k, i) => {
      const port = s.render(frameLayers(a, b, use, k));
      const plainA = s.render([{ image: a, transform: toTransform({}) }]);
      return {
        frame: k,
        progress: k / FRAMES,
        ...difference(port, poc[i] as Uint8Array),
        // How far the picture is from the outgoing clip: a check that something happens.
        fromA: difference(port, plainA).mean,
        errors: [...errors.values()],
      };
    });
  } finally {
    s.dispose();
  }
}

/**
 * Frame N cold against frame N after rendering 0..N in turn; for every item also N after going on
 * to N + 15 and coming back (a seek back: a checkpoint for the simulation). Progress 0 and 1 equal
 * the plain clips.
 */
async function determinism(id: string, backend: ScriptBackend, width = 480, height = 270) {
  const a = busyPicture(width, height, 0);
  const b = busyPicture(width, height, 1);
  const use = useOf(id);
  const n = 25;
  const cold = await still(width, height, backend);
  const coldFrame = await renderWith(cold.still, backend, frameLayers(a, b, use, n));
  const start = await renderWith(cold.still, backend, frameLayers(a, b, use, 0));
  const end = await renderWith(cold.still, backend, frameLayers(a, b, use, FRAMES));
  const plainA = cold.still.render([{ image: a, transform: toTransform({}) }]);
  const plainB = cold.still.render([{ image: b, transform: toTransform({}) }]);
  cold.still.dispose();
  const played = await still(width, height, backend);
  let atN: Uint8Array = new Uint8Array();
  let previous: Uint8Array | null = null;
  let moving = 0;
  for (let k = 0; k <= n + 15; k++) {
    const frame = await renderWith(played.still, backend, frameLayers(a, b, use, k));
    if (k === n) atN = frame;
    if (previous && !identical(previous, frame)) moving++;
    previous = frame;
  }
  const back = await renderWith(played.still, backend, frameLayers(a, b, use, n));
  const errors = [...cold.errors.values(), ...played.errors.values()];
  played.still.dispose();
  return {
    id,
    backend,
    coldEqualsPlayed: identical(coldFrame, atN),
    seekBackEqualsCold: identical(coldFrame, back),
    start: difference(start, plainA).max,
    end: difference(end, plainB).max,
    middleDiffers: difference(coldFrame, plainA).mean > 1 && difference(coldFrame, plainB).mean > 1,
    framesThatChanged: moving,
    errors,
  };
}

// --- hostile packs ---

async function storageEvidence(): Promise<string[]> {
  const found: string[] = [];
  const dbs = (await indexedDB.databases?.()) ?? [];
  if (dbs.some((d) => d.name === "renderly-hostile")) found.push("an IndexedDB database");
  if ((await caches.keys()).includes("renderly-hostile")) found.push("a cache");
  const root = await navigator.storage.getDirectory();
  for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys())
    if (name === "renderly-hostile.txt") found.push("an OPFS file");
  if ((Object.prototype as Record<string, unknown>)["polluted"] !== undefined)
    found.push("Object.prototype polluted");
  return found;
}

async function hostile(backend: ScriptBackend) {
  const heard: string[] = [];
  const channel = new BroadcastChannel("renderly-hostile");
  channel.onmessage = (e) => heard.push(String(e.data));
  const quickjs = await loadQuickJs();
  const limits = {
    setupMs: 300,
    callMs: 50,
    memoryBytes: 64 * 1024 * 1024,
    stackBytes: 128 * 1024,
  };
  const results = [];
  for (const pack of HOSTILE_PACKS) {
    const slug = pack.name.replace(/[^a-z]+/g, "-");
    const source = pack.source.replace(
      /__PROBE__/g,
      `${location.origin}/__hostile/${backend}/${slug}/`,
    );
    const started = performance.now();
    let outcome: string;
    let detail = "";
    let strays = 0;
    let left = "";
    try {
      let raw;
      if (backend === "quickjs") {
        const sandbox = new QuickJsSandbox(quickjs, source, `${slug}.js`, limits);
        raw = sandbox.call(pack.call ?? "frame", {
          ctx: { width: 4, height: 4, aspect: 1, seed: 1 },
          a: { progress: 0.5, time: 0, frame: 0 },
          seed: 1,
        });
        sandbox.dispose();
      } else {
        const sandbox = await WorkerSandbox.create(source, `${slug}.js`, limits);
        left = sandbox.left;
        raw = await sandbox.call(pack.call ?? "frame", {
          ctx: { width: 4, height: 4, aspect: 1, seed: 1 },
          a: { progress: 0.5, time: 0, frame: 0 },
          seed: 1,
        });
        strays = sandbox.strays;
        sandbox.dispose();
      }
      const result = decodeResult(raw) as { found?: string[] };
      if (Array.isArray(result.found))
        outcome = result.found.length === 0 ? "clean" : `found ${result.found.join(", ")}`;
      else {
        // What the host does with a result: checked against a setup, or refused.
        const { checkCall, checkSetup } = await import("@renderly/packs/scripted");
        if (pack.call === "setup") checkSetup(result, new Set(["x.frag"]), false);
        else
          checkCall(
            result,
            { geometries: new Map(), programs: new Map(), targets: new Map() },
            "frame()",
          );
        outcome = "clean";
      }
    } catch (error) {
      outcome = "refused";
      detail =
        error instanceof ScriptError
          ? `${error.reason}: ${error.message}`
          : String((error as Error).message ?? error);
    }
    const expected = backend === "worker" ? (pack.expectWorker ?? pack.expect) : pack.expect;
    results.push({
      name: pack.name,
      outcome,
      expected,
      detail: detail.slice(0, 160),
      ms: Math.round(performance.now() - started),
      strays,
      left,
    });
  }
  // The server's log is current once it has our own request in it; then nothing else may be.
  await fetch(`/__hostile/sentinel-${backend}`);
  let log: string[] = [];
  for (let i = 0; i < 50; i++) {
    log = (await (await fetch("/__hostile-log")).json()) as string[];
    if (log.some((l) => l.includes(`sentinel-${backend}`))) break;
  }
  const requests = log.filter((l) => !l.includes("sentinel"));
  await fetch("/__hostile-log?clear");
  channel.close();
  return { results, requests, storage: await storageEvidence(), broadcast: heard };
}

// --- suspension ---

function testItem(
  id: string,
  script: string,
  shaders: Record<string, string> = {},
): ScriptedItemData {
  return {
    kind: "transition",
    scripted: true,
    pack: "builtin.scripted-tests",
    version: "1.0.0",
    hash: "",
    item: { id, name: id, script: `${id}.js`, defaultDuration: 1, overlap: true, easing: "linear" },
    script,
    scriptFile: `${id}.js`,
    shaders,
  };
}

/** Items that loop, blow up, describe nonsense or do not compile: suspended once, drawn as a cut. */
async function suspension(backend: ScriptBackend) {
  const width = 320;
  const height = 180;
  const a = busyPicture(width, height, 0);
  const b = busyPicture(width, height, 1);
  const fill = "void main() { o_color = texture(u_from, v_uv); }";
  const cases = [
    testItem(
      "loops",
      "function setup() { return { programs: { p: { fragment: 'p.frag' } } }; } function frame() { for (;;) {} }",
      { "p.frag": fill },
    ),
    testItem(
      "blows-up",
      "function setup() { var k = []; for (;;) k.push(new Float64Array(1 << 20)); }",
    ),
    testItem(
      "nonsense",
      "function setup() { return {}; } function frame() { return { passes: [{ target: 'nowhere' }] }; }",
    ),
    testItem(
      "broken-shader",
      "function setup() { return { programs: { p: { fragment: 'p.frag' } } }; } function frame() { return { passes: [{ draws: [{ program: 'p' }] }] }; }",
      { "p.frag": "void main() {\n  o_color = vec4(notDeclared);\n}" },
    ),
    testItem(
      "throws",
      "function setup() { return {}; } function frame() { throw new Error('the script gave up'); }",
    ),
  ];
  const s = await still(width, height, backend, cases);
  const out = [];
  try {
    for (const item of cases) {
      const use = { ...useOf(item.item.id), pack: item.pack };
      const started = performance.now();
      const first = await renderWith(s.still, backend, frameLayers(a, b, use, 10));
      const firstMs = performance.now() - started;
      const again = performance.now();
      const second = await renderWith(s.still, backend, frameLayers(a, b, use, 11));
      const secondMs = performance.now() - again;
      const plainA = s.still.render([{ image: a, transform: toTransform({}) }]);
      out.push({
        id: item.item.id,
        message: s.errors.get(keyOf(item)) ?? "",
        reports: [...s.errors.keys()].filter((k) => k === keyOf(item)).length,
        drawnAsCut: identical(first, plainA) && identical(second, plainA),
        firstMs: Math.round(firstMs),
        secondMs: Math.round(secondMs),
      });
    }
    // The real items still draw next to the suspended ones.
    const port = await renderWith(s.still, backend, frameLayers(a, b, useOf("glass-shatter"), 20));
    const plainA = s.still.render([{ image: a, transform: toTransform({}) }]);
    return { cases: out, othersStillDraw: difference(port, plainA).mean > 1 };
  } finally {
    s.still.dispose();
  }
}

// --- frame cost ---

const stat = (values: number[]) => {
  const sorted = [...values].sort((x, y) => x - y);
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const round = (v: number) => Math.round(v * 100) / 100;
  return { mean: round(mean), p95: round(sorted[Math.floor(sorted.length * 0.95)] ?? 0) };
};

/**
 * Waits until the GPU has done everything asked of it: a one-pixel read waits for the queue
 * (WebGL's finish() does not wait in Chrome).
 */
function waitForGpu(s: StillRenderer): void {
  s.renderer.setRenderTarget(null);
  const gl = s.renderer.getContext();
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
}

/**
 * The frame cost of a transition at frame `k` of its window, as playback composites it: the two
 * pictures are uploaded once, then each frame is the compositor's work alone (asking the sandbox
 * for the worker, the script's calls, the GPU), waited for with `waitForGpu`.
 */
async function timeFrame(
  s: StillRenderer,
  backend: ScriptBackend,
  draws: LayerDraw[],
  k: number,
): Promise<number> {
  const at = draws.map((d) =>
    d.transition ? { ...d, transition: { ...d.transition, t: k * FRAME } } : d,
  );
  const started = performance.now();
  if (backend === "worker") await s.compositor.prepare(at);
  s.compositor.composite(at);
  waitForGpu(s);
  return performance.now() - started;
}

/** Frame cost at `width` × `height`: every frame of the window in turn, as playback renders it. */
async function bench(id: string, backend: ScriptBackend, width = 1920, height = 1080) {
  const a = busyPicture(width, height, 0);
  const b = busyPicture(width, height, 1);
  const use = id === "crossfade" ? { ...useOf(id), pack: "builtin.transitions" } : useOf(id);
  const s =
    id === "crossfade"
      ? {
          still: new StillRenderer(document.createElement("canvas"), width, height, {
            effects: (await loadTransitions()).filter((i) => i.item.id === "crossfade"),
          }),
          errors: new Map<string, string>(),
        }
      : await still(width, height, backend);
  const runtime = s.still.compositor.scriptedRuntime;
  const key = `${use.pack}/${id}@1.0.0`;
  try {
    const draws = s.still.upload(frameLayers(a, b, use, 1));
    waitForGpu(s.still);
    const firstMs = await timeFrame(s.still, backend, draws, 1);
    const frames: { wall: number; script: number; cpu: number }[] = [];
    for (let k = 2; k < FRAMES; k++) {
      const wall = await timeFrame(s.still, backend, draws, k);
      const last = runtime?.lastFrame(key);
      frames.push({ wall, script: last?.scriptMs ?? 0, cpu: last?.totalMs ?? 0 });
    }
    // A seek back to the middle (the simulation restores a checkpoint, the others just draw).
    const seekBackMs = await timeFrame(s.still, backend, draws, 23);
    // A cold seek to the end of the window (the simulation runs every step from the start).
    const cold = id === "crossfade" ? null : await still(width, height, backend);
    let seekFromStartMs = 0;
    if (cold) {
      const coldDraws = cold.still.upload(frameLayers(a, b, use, 1));
      await timeFrame(cold.still, backend, coldDraws, 1);
      seekFromStartMs = await timeFrame(cold.still, backend, coldDraws, 44);
      cold.still.dispose();
    }
    const round = (v: number) => Math.round(v * 10) / 10;
    return {
      id,
      backend,
      firstMs: round(firstMs),
      wall: stat(frames.map((f) => f.wall)),
      script: stat(frames.map((f) => f.script)),
      cpu: stat(frames.map((f) => f.cpu)),
      seekBackMs: round(seekBackMs),
      seekFromStartMs: round(seekFromStartMs),
      errors: [...s.errors.values()],
    };
  } finally {
    s.still.dispose();
  }
}

// --- preview and export, with decoded video ---

/** A WebM clip of moving coloured bars and a frame number (VP9, no sound). */
async function makeClip(seconds: number, hue: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(640, 360);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No 2D context");
  const target = new BufferTarget();
  const output = new Output({ format: new WebMOutputFormat(), target });
  const video = new CanvasSource(canvas, {
    codec: "vp9",
    bitrate: QUALITY_HIGH,
    keyFrameInterval: 0.5,
  });
  output.addVideoTrack(video, { frameRate: 30 });
  await output.start();
  for (let i = 0; i < seconds * 30; i++) {
    for (let bar = 0; bar < 8; bar++) {
      ctx.fillStyle = `hsl(${(hue + bar * 40 + i * 3) % 360} 70% ${30 + bar * 6}%)`;
      ctx.fillRect(bar * 80, 0, 80, 360);
    }
    ctx.fillStyle = "white";
    ctx.font = "64px sans-serif";
    ctx.fillText(String(i), 40 + ((i * 7) % 400), 200);
    await video.add(i / 30, 1 / 30);
  }
  await output.finalize();
  if (!target.buffer) throw new Error("Encoding produced nothing");
  return new Blob([target.buffer], { type: "video/webm" });
}

/**
 * The real preview (render worker, decoded video) and the real export path (export worker, a job
 * of its own per frame, so every export frame is rendered cold) for each port, at frames of its
 * window read in turn by the preview. Equal byte for byte is the target.
 */
async function parity() {
  const sources = [await makeClip(3, 0), await makeClip(3, 180)];
  const S = 705_600_000;
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  document.body.append(canvas);
  const preview = await createPreview(canvas);
  const exporter = createExporter();
  const results = [];
  try {
    for (const item of items) preview.setEffectItem(keyOf(item), item);
    for (const item of items) {
      const use = useOf(item.item.id, 0x1234);
      const pair: CutPair = { layer: 0, start: S, at: 2 * S, end: 2 * S, use };
      // A on layer 0 to 2 s; B from 2 s; B's head (0-1 s of it) plays under the window on layer 1.
      const cuts: Cut[] = [
        { source: 0, in: 0, out: 2 * S, start: 0, layer: 0 },
        { source: 1, in: S, out: 3 * S, start: 2 * S, layer: 0 },
        { source: 1, in: 0, out: S, start: S, layer: 1, pair },
      ];
      await preview.load(sources, cuts, { width: 640, height: 360 });
      preview.setPreviewScale(1);
      const settings = {
        width: 640,
        height: 360,
        fps: 30,
        frameRate: RATE,
        videoBitrate: 4_000_000,
        audioBitrate: 128_000,
        effects: Object.fromEntries(items.map((i) => [keyOf(i), i])),
      };
      const frames = [];
      for (const k of [3, 10, 15, 22, 29]) {
        const time = S + k * FRAME;
        const shown = await preview.readFrame(time);
        const exported = await exporter.renderFrame(sources, cuts, settings, time);
        const d = difference(shown, exported);
        frames.push({ frame: k, max: d.max, mean: Math.round(d.mean * 1000) / 1000 });
      }
      // Something happens: mid-window differs from the outgoing clip alone at that time.
      const plainCuts: Cut[] = [{ source: 0, in: 0, out: 2 * S, start: 0, layer: 0 }];
      const plain = await exporter.renderFrame(sources, plainCuts, settings, S + 15 * FRAME);
      const mid = await exporter.renderFrame(sources, cuts, settings, S + 15 * FRAME);
      results.push({ id: item.item.id, frames, differsFromCut: difference(plain, mid).mean > 1 });
    }
  } finally {
    exporter.dispose();
    preview.dispose();
    canvas.remove();
  }
  return results;
}

/** The worker sandbox when its script allocates without end at load (no memory limit there). */
async function memoryAtLoad(backend: ScriptBackend, kind: "buffers" | "heap" = "buffers") {
  // Typed arrays (outside the JS heap) or plain objects (on it).
  const grow =
    kind === "buffers"
      ? "new Float64Array(1 << 22)"
      : '{ a: [1, 2, 3, 4, 5, 6, 7, 8], b: "x" + keep.length }';
  const source = `var keep = []; for (;;) keep.push(${grow}); function setup() { return {}; }`;

  const started = performance.now();
  try {
    if (backend === "quickjs") new QuickJsSandbox(await loadQuickJs(), source, "load.js");
    else await WorkerSandbox.create(source, "load.js");
    return { outcome: "ran", ms: Math.round(performance.now() - started) };
  } catch (error) {
    return {
      outcome: "refused",
      reason: error instanceof ScriptError ? `${error.reason}: ${error.message}` : String(error),
      ms: Math.round(performance.now() - started),
    };
  }
}

function gpuName(): string {
  const gl = document.createElement("canvas").getContext("webgl2");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  return info && gl ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "unknown";
}

/**
 * The parts of the render-graph API the three ports do not use: instancing (a per-instance
 * attribute, and `instances` drawing fewer than the geometry holds), an orthographic camera, an
 * index buffer and a uniform the draw leaves unset. Four coloured squares are described; three are
 * drawn; the pixels at their centres are read back.
 */
async function api(backend: ScriptBackend) {
  const script = `
function setup() {
  return {
    geometries: {
      square: {
        attributes: { position: { data: new Float32Array([-0.1, -0.1, 0, 0.1, -0.1, 0, -0.1, 0.1, 0, 0.1, 0.1, 0]), size: 3 } },
        instanced: {
          aOffset: { data: new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), size: 2 },
          aColor: { data: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1]), size: 3 },
        },
        index: new Uint16Array([0, 1, 2, 2, 1, 3]),
      },
    },
    programs: { square: { vertex: "square.vert", fragment: "square.frag" } },
  };
}
function frame() {
  return {
    passes: [{
      clear: [0, 0, 0, 1],
      draws: [{
        program: "square",
        geometry: "square",
        instances: 3,
        camera: { type: "orthographic", left: -1, right: 1, top: 1, bottom: -1, near: -1, far: 1, position: [0, 0, 0] },
      }],
    }],
  };
}`;
  const item = testItem("instanced", script, {
    "square.vert":
      "in vec3 position;\nin vec2 aOffset;\nin vec3 aColor;\nout vec3 vColor;\nvoid main() {\n  vColor = aColor;\n  gl_Position = u_projection * u_view * vec4(position.xy + aOffset, 0.0, 1.0);\n}",
    "square.frag":
      "in vec3 vColor;\nuniform float uUnset;\nvoid main() { o_color = vec4(vColor + uUnset, 1.0); }",
  });
  const width = 200;
  const height = 200;
  const a = busyPicture(width, height, 0);
  const b = busyPicture(width, height, 1);
  const s = await still(width, height, backend, [item]);
  try {
    const pixels = await renderWith(
      s.still,
      backend,
      frameLayers(a, b, { ...useOf("instanced"), pack: item.pack }, 10),
    );
    // Rows bottom first: clip space (x, y) is pixel ((x + 1) / 2 * width, (y + 1) / 2 * height).
    const at = (x: number, y: number) => {
      const px = Math.floor(((x + 1) / 2) * width);
      const py = Math.floor(((y + 1) / 2) * height);
      return [...pixels.slice((py * width + px) * 4, (py * width + px) * 4 + 4)];
    };
    return {
      squares: [at(-0.5, -0.5), at(0.5, -0.5), at(-0.5, 0.5), at(0.5, 0.5)],
      between: at(0, 0),
      errors: [...s.errors.values()],
    };
  } finally {
    s.still.dispose();
  }
}

/** Debugging aid: mean distance of a port's frame and the POC's from the two plain pictures. */
async function inspect(id: string, frame: number, width = 960, height = 540) {
  const a = busyPicture(width, height, 0);
  const b = busyPicture(width, height, 1);
  const def = POC[id] as EffectDef;
  const [poc] = pocFrames(def, a, b, [[frame / FRAMES, (frame * FRAME) / 705_600_000]]);
  const { still: s } = await still(width, height, "quickjs");
  const port = s.render(frameLayers(a, b, useOf(id), frame));
  const plainA = s.render([{ image: a, transform: toTransform({}) }]);
  const plainB = s.render([{ image: b, transform: toTransform({}) }]);
  s.dispose();
  const p = poc as Uint8Array;
  return {
    portFromA: difference(port, plainA).mean,
    portFromB: difference(port, plainB).mean,
    pocFromA: difference(p, plainA).mean,
    pocFromB: difference(p, plainB).mean,
    portCentre: [
      ...port.slice(
        ((height >> 1) * width + (width >> 1)) * 4,
        ((height >> 1) * width + (width >> 1)) * 4 + 4,
      ),
    ],
    pocCentre: [
      ...p.slice(
        ((height >> 1) * width + (width >> 1)) * 4,
        ((height >> 1) * width + (width >> 1)) * 4 + 4,
      ),
    ],
  };
}

declare global {
  interface Window {
    scripted: unknown;
    scriptedReady: boolean;
  }
}

window.scripted = {
  items: () => items.map((i) => i.item.id),
  gpu: gpuName,
  match,
  determinism,
  hostile,
  suspension,
  bench,

  parity,
  memoryAtLoad,
  inspect,
  api,
};
window.scriptedReady = true;
