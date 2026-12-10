// Scopes on the GPU (S6.4), in the render worker, from the composited frame as presented.
//
// Each scope is one draw of points (no vertex data: gl_VertexID picks the sample) that reads the
// frame with texelFetch in the vertex shader and lands on its bin with additive blending into a
// float target: the waveform (columns × 256, four points per sample, one per channel R, G, B and
// Y'; the parade is its R, G and B channels, the histogram its columns summed) and the
// vectorscope (256 × 256, one point per sample, in four copies added up when drawn). Then small full-screen passes turn the counts into the
// pictures the panel shows (8-bit, straight alpha, rows top first), and those, with the
// histogram's raw counts, are read back asynchronously: readPixels into pixel buffers and a
// fence, polled on later refreshes, so the GPU never waits for the CPU or the CPU for the GPU.
// Only the scopes on screen are computed; with none, nothing here runs or exists.
//
// The magnifier (`Loupe`) draws an enlarged square of the frame's own pixels around a point over
// the presented picture (preview only: it is never part of the frame) and reads the centre
// pixel's value back the same way.

import * as THREE from "three";
import { Pass } from "./gpu";
import type { Rect } from "./layout";
import {
  LEVELS,
  VECTOR_SIZE,
  paradeBand,
  sampleGrid,
  scopeTargets,
  traceGain,
  type SampleGrid,
  type ScopeFrame,
  type ScopeKind,
} from "./scopes";

const SAMPLE = /* glsl */ `
uniform sampler2D tFrame;
uniform ivec2 uFrame;
uniform ivec2 uGrid;
// The grid sample's texel (as scopes.ts sampleTexel) and its value, clamped to 0..1.
vec3 sampleAt(int s, out int column) {
  int i = s % uGrid.x;
  int j = s / uGrid.x;
  column = i;
  ivec2 texel = min(uFrame - 1, ((2 * ivec2(i, j) + 1) * uFrame) / (2 * uGrid));
  return clamp(texelFetch(tFrame, texel, 0).rgb, 0.0, 1.0);
}
float level(float v) { return floor(v * 255.0 + 0.5); }
float luma(vec3 c) { return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; }
`;

const WAVEFORM_VERTEX = /* glsl */ `
${SAMPLE}
out vec4 vCount;
void main() {
  int column;
  vec3 c = sampleAt(gl_VertexID / 4, column);
  int channel = gl_VertexID % 4;
  float v = channel == 0 ? c.r : channel == 1 ? c.g : channel == 2 ? c.b : luma(c);
  vCount = vec4(equal(ivec4(channel), ivec4(0, 1, 2, 3)));
  gl_Position = vec4(
    (float(column) + 0.5) / float(uGrid.x) * 2.0 - 1.0,
    (level(v) + 0.5) / 128.0 - 1.0,
    0.0,
    1.0
  );
  gl_PointSize = 1.0;
}`;

const VECTOR_VERTEX = /* glsl */ `
${SAMPLE}
out vec4 vCount;
void main() {
  int column;
  vec3 c = sampleAt(gl_VertexID, column);
  float y = luma(c);
  vec2 cbcr = vec2((c.b - y) / 1.8556, (c.r - y) / 1.5748);
  vec2 bin = clamp(floor(cbcr * 256.0 + 128.5), 0.0, 255.0);
  // One of four copies of the 256 × 256 bins, side by side, by sample: a flat picture's samples
  // would otherwise all blend into one pixel, one after another.
  vec2 copy = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 256.0;
  vCount = vec4(1.0, 0.0, 0.0, 0.0);
  gl_Position = vec4((bin + copy + 0.5) / 256.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}`;

const COUNT_FRAGMENT = /* glsl */ `
in vec4 vCount;
out vec4 fragColor;
void main() { fragColor = vCount; }`;

// The histogram is the waveform's columns summed: no 256 bins hammered by every sample's blend
// (which cost more than all the rest put together), and its sums, drawn without blending, are
// 32-bit floats wherever the GPU can draw those, so exact. Summed in two steps, slices of SLICE columns into
// a 256 × slices target and those into 256 × 1, so the work is spread over many fragments.
const SLICE = 16;
const HISTOGRAM_SUM = /* glsl */ `
uniform sampler2D tCounts;
uniform int uColumns;
uniform int uSlice;
out vec4 fragColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 sum = vec4(0.0);
  for (int k = 0; k < uSlice; k++) {
    int x = p.y * uSlice + k;
    if (x >= uColumns) break;
    sum += texelFetch(tCounts, ivec2(x, p.x), 0);
  }
  fragColor = sum;
}`;
const HISTOGRAM_TOTAL = /* glsl */ `
uniform sampler2D tSlices;
uniform int uSlices;
out vec4 fragColor;
void main() {
  int level = int(gl_FragCoord.x);
  vec4 sum = vec4(0.0);
  for (int k = 0; k < uSlices; k++) sum += texelFetch(tSlices, ivec2(level, k), 0);
  fragColor = sum;
}`;

// --- display pictures (counts → 8-bit strength, rows top first: target row 0 is level 255) ---
//
// Only how strongly each point shows changes from frame to frame (each scope's colours are
// fixed), so a display pass writes strength alone, four columns to a texel: a quarter of the
// bytes to read back, which is most of the scopes' cost. The panel colours them (scopes.ts
// \`colourScope\`).

const PACKED = /* glsl */ `
out vec4 fragColor;
float strength(int x, int y);
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int x = p.x * 4;
  fragColor = vec4(strength(x, p.y), strength(x + 1, p.y), strength(x + 2, p.y), strength(x + 3, p.y));
}`;

const WAVEFORM_DISPLAY = /* glsl */ `
uniform sampler2D tCounts;
uniform float uGain;
uniform int uColumns;
${PACKED}
float strength(int x, int y) {
  if (x >= uColumns) return 0.0;
  float count = texelFetch(tCounts, ivec2(x, 255 - y), 0).a;
  return 1.0 - exp(-count * uGain);
}`;

const PARADE_DISPLAY = /* glsl */ `
uniform sampler2D tCounts;
uniform float uGain;
uniform int uBand;
uniform int uColumns;
${PACKED}
float strength(int px, int y) {
  if (px >= uBand * 3) return 0.0;
  int channel = px / uBand;
  int x = (px % uBand) * 3;
  float count = 0.0;
  for (int k = 0; k < 3; k++) {
    if (x + k >= uColumns) break;
    vec4 c = texelFetch(tCounts, ivec2(x + k, 255 - y), 0);
    count += channel == 0 ? c.r : channel == 1 ? c.g : c.b;
  }
  return 1.0 - exp(-count * uGain);
}`;

const VECTOR_DISPLAY = /* glsl */ `
uniform sampler2D tCounts;
uniform float uScale;
${PACKED}
float strength(int x, int y) {
  ivec2 bin = ivec2(x, 255 - y);
  float count = texelFetch(tCounts, bin, 0).r + texelFetch(tCounts, bin + ivec2(256, 0), 0).r +
    texelFetch(tCounts, bin + ivec2(0, 256), 0).r + texelFetch(tCounts, bin + ivec2(256), 0).r;
  return clamp(log(1.0 + count) * uScale, 0.0, 1.0);
}`;

// --- the magnifier ---

const LOUPE_FRAGMENT = /* glsl */ `
uniform sampler2D tImage;
uniform ivec2 uCentre;
uniform int uCount;
uniform float uCell;
uniform vec3 uGrid;
uniform vec3 uEdge;
uniform vec3 uOutside;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 at = vUv * float(uCount);
  ivec2 cell = ivec2(floor(at));
  ivec2 texel = uCentre + ivec2(cell.x, cell.y) - uCount / 2;
  ivec2 size = textureSize(tImage, 0);
  bool inside = all(greaterThanEqual(texel, ivec2(0))) && all(lessThan(texel, size));
  vec3 colour = inside ? clamp(texelFetch(tImage, texel, 0).rgb, 0.0, 1.0) : uOutside;
  vec2 f = fract(at) * uCell;
  // A thin grid between pixels, a frame around the centre pixel and around the whole loupe.
  if (f.x < 1.0 || f.y < 1.0) colour = mix(colour, uGrid, 0.35);
  bool centre = cell == ivec2(uCount / 2);
  if (centre && (f.x < 2.0 || f.y < 2.0 || f.x > uCell - 2.0 || f.y > uCell - 2.0)) colour = uEdge;
  vec2 edge = min(vUv, 1.0 - vUv) * float(uCount) * uCell;
  if (min(edge.x, edge.y) < 2.0) colour = uEdge;
  fragColor = vec4(colour, 1.0);
}`;

const PROBE_FRAGMENT = /* glsl */ `
uniform sampler2D tImage;
uniform ivec2 uTexel;
out vec4 fragColor;
void main() {
  ivec2 size = textureSize(tImage, 0);
  fragColor = texelFetch(tImage, clamp(uTexel, ivec2(0), size - 1), 0);
}`;

interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

/** A draw of `count` points, no vertex data used: the shader works from gl_VertexID. */
class Scatter {
  private readonly scene = new THREE.Scene();
  private readonly geometry = new THREE.BufferGeometry();
  private readonly points: THREE.Points;
  readonly material: THREE.RawShaderMaterial;
  private capacity = 0;

  constructor(vertex: string) {
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: `precision highp float;\nprecision highp int;\n${vertex}`,
      fragmentShader: `precision highp float;\n${COUNT_FRAGMENT}`,
      uniforms: {
        tFrame: { value: null },
        uFrame: { value: new THREE.Vector2() },
        uGrid: { value: new THREE.Vector2() },
      },
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
  }

  run(
    renderer: THREE.WebGLRenderer,
    target: THREE.WebGLRenderTarget,
    frame: THREE.Texture,
    size: { width: number; height: number },
    grid: SampleGrid,
    count: number,
  ): void {
    // three.js draws as many points as its position attribute has; the values are never read.
    if (count > this.capacity) {
      this.capacity = count;
      this.geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(new Uint8Array(count * 3), 3),
      );
    }
    this.geometry.setDrawRange(0, count);
    const u = this.material.uniforms;
    (u["tFrame"] as THREE.IUniform).value = frame;
    (u["uFrame"]?.value as THREE.Vector2).set(size.width, size.height);
    (u["uGrid"]?.value as THREE.Vector2).set(grid.columns, grid.rows);
    renderer.setRenderTarget(target);
    renderer.render(this.scene, camera);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

// three.js sends a Vector2 uniform as floats; integer uniforms take plain numbers or ivec values.
// The shaders declare ivec2, so the uniforms are given as Int32Array-backed values.
function ivec2(): { value: Int32Array } {
  return { value: new Int32Array(2) };
}

interface PendingRead {
  sync: WebGLSync;
  buffer: WebGLBuffer;
  bytes: number;
  parts: {
    offset: number;
    bytes: number;
    float: boolean;
    name: string;
    w: number;
    h: number;
    width: number;
  }[];
  grid: SampleGrid;
  issuedAt: number;
}

/** A target to read back; `width` is the picture's own width (its target packs 4 to a texel). */
interface ReadPart {
  name: string;
  target: THREE.WebGLRenderTarget;
  float: boolean;
  width: number;
}

/** Texels of a row of `width` strengths, four to a texel. */
const packed = (width: number) => Math.ceil(width / 4);

const rgb = (c: [number, number, number]) => new THREE.Vector3(c[0] / 255, c[1] / 255, c[2] / 255);

/** readPixels into pixel buffers behind a fence; results are fetched once the GPU is done. */
class AsyncReads {
  private readonly pending: PendingRead[] = [];
  private readonly free: WebGLBuffer[] = [];

  constructor(private readonly gl: WebGL2RenderingContext) {}

  get busy(): number {
    return this.pending.length;
  }

  /**
   * Reads `parts` one after another into one pixel buffer behind one fence: fetching a buffer is
   * a round trip to the browser's GPU process, so one per frame, not one per scope.
   */
  issue(renderer: THREE.WebGLRenderer, parts: ReadPart[], grid: SampleGrid): void {
    const gl = this.gl;
    const read: PendingRead["parts"] = [];
    let bytes = 0;
    for (const part of parts) {
      const { width: w, height: h } = part.target;
      read.push({
        offset: bytes,
        bytes: w * h * 4 * (part.float ? 4 : 1),
        float: part.float,
        name: part.name,
        w,
        h,
        width: part.width,
      });
      bytes += w * h * 4 * (part.float ? 4 : 1);
    }
    const buffer = this.free.pop() ?? gl.createBuffer();
    if (!buffer || bytes === 0) return;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
    parts.forEach((part, i) => {
      const at = read[i] as PendingRead["parts"][number];
      renderer.setRenderTarget(part.target);
      gl.readPixels(0, 0, at.w, at.h, gl.RGBA, part.float ? gl.FLOAT : gl.UNSIGNED_BYTE, at.offset);
    });
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      this.free.push(buffer);
      return;
    }
    gl.flush();
    this.pending.push({ sync, buffer, bytes, parts: read, grid, issuedAt: performance.now() });
  }

  /** The oldest read the GPU has finished, or null. */
  poll(): {
    parts: Map<string, { data: ArrayBufferView; w: number; h: number; width: number }>;
    grid: SampleGrid;
  } | null {
    const gl = this.gl;
    const first = this.pending[0];
    if (!first) return null;
    const status = gl.getSyncParameter(first.sync, gl.SYNC_STATUS) as number;
    if (status !== gl.SIGNALED) return null;
    this.pending.shift();
    gl.deleteSync(first.sync);
    const all = new Uint8Array(first.bytes);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, first.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, all);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.free.push(first.buffer);
    // Each part gets a buffer of its own, so each can be transferred on its own.
    const parts = new Map<string, { data: ArrayBufferView; w: number; h: number; width: number }>();
    for (const part of first.parts) {
      const own = all.slice(part.offset, part.offset + part.bytes);
      const data = part.float ? new Float32Array(own.buffer) : own;
      parts.set(part.name, { data, w: part.w, h: part.h, width: part.width });
    }
    return { parts, grid: first.grid };
  }

  dispose(): void {
    for (const read of this.pending) {
      this.gl.deleteSync(read.sync);
      this.gl.deleteBuffer(read.buffer);
    }
    this.pending.length = 0;
    for (const buffer of this.free) this.gl.deleteBuffer(buffer);
    this.free.length = 0;
  }
}

const countTarget = (width: number, height: number, type: THREE.TextureDataType) => {
  const target = new THREE.WebGLRenderTarget(width, height, {
    type,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    generateMipmaps: false,
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  return target;
};

const pictureTarget = (width: number, height: number) =>
  countTarget(width, height, THREE.UnsignedByteType);

export interface ScopeTiming {
  /** Frames whose scopes were computed since the last call. */
  frames: number;
  /** Mean and largest GPU time of one frame's scopes (timer queries), or null without them. */
  gpuMeanMs: number | null;
  gpuMaxMs: number | null;
  /** Mean and largest CPU time in the worker per frame (issuing the work, fetching results). */
  cpuMeanMs: number;
  cpuMaxMs: number;
  /** Frames skipped because two reads were still in flight. */
  skipped: number;
}

/** At most this many frames of scopes are on their way back at once; a newer frame waits. */
const IN_FLIGHT = 2;

export class ScopeRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly countType: THREE.TextureDataType;
  /** Sums of counts (the histogram's) need no blending: 32-bit wherever floats can be drawn to. */
  private readonly sumType: THREE.TextureDataType;
  /** True when counts are exact (32-bit float blending); else half floats, exact to 2048. */
  readonly exact: boolean;
  private readonly histogramSlices = new Pass(HISTOGRAM_SUM, {
    tCounts: { value: null },
    uColumns: { value: 1 },
    uSlice: { value: SLICE },
  });
  private readonly histogram = new Pass(HISTOGRAM_TOTAL, {
    tSlices: { value: null },
    uSlices: { value: 1 },
  });
  private readonly waveform = new Scatter(WAVEFORM_VERTEX);
  private readonly vector = new Scatter(VECTOR_VERTEX);
  private readonly waveDisplay = new Pass(WAVEFORM_DISPLAY, {
    tCounts: { value: null },
    uGain: { value: 1 },
    uColumns: { value: 1 },
  });
  private readonly paradeDisplay = new Pass(PARADE_DISPLAY, {
    tCounts: { value: null },
    uGain: { value: 1 },
    uBand: { value: 1 },
    uColumns: { value: 1 },
  });
  private readonly vectorDisplay = new Pass(VECTOR_DISPLAY, {
    tCounts: { value: null },
    uScale: { value: 1 },
  });
  private targets = new Map<string, THREE.WebGLRenderTarget>();
  private readonly reads: AsyncReads;
  private readonly timer: TimerExt | null;
  private readonly queries: WebGLQuery[] = [];
  private gpuTimes: number[] = [];
  private cpuTimes: number[] = [];
  private skipped = 0;
  private kinds: ScopeKind[] = [];

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.exact = this.gl.getExtension("EXT_float_blend") !== null;
    this.countType = this.exact ? THREE.FloatType : THREE.HalfFloatType;
    this.sumType =
      this.gl.getExtension("EXT_color_buffer_float") !== null ? THREE.FloatType : this.countType;
    this.reads = new AsyncReads(this.gl);
    this.timer = this.gl.getExtension("EXT_disjoint_timer_query_webgl2") as TimerExt | null;
  }

  set(kinds: readonly ScopeKind[]): void {
    this.kinds = [...kinds];
  }

  get active(): boolean {
    return this.kinds.length > 0;
  }

  /** Bytes of GPU memory the scope targets take. */
  get bytes(): number {
    let n = 0;
    for (const target of this.targets.values())
      n +=
        target.width *
        target.height *
        (target.texture.type === THREE.UnsignedByteType
          ? 4
          : target.texture.type === THREE.FloatType
            ? 16
            : 8);
    return n;
  }

  private target(
    name: string,
    width: number,
    height: number,
    kind: "count" | "sum" | "picture" = "count",
  ) {
    let target = this.targets.get(name);
    if (target && (target.width !== width || target.height !== height)) {
      target.dispose();
      target = undefined;
    }
    if (!target) {
      target =
        kind === "picture"
          ? pictureTarget(width, height)
          : countTarget(width, height, kind === "sum" ? this.sumType : this.countType);
      this.targets.set(name, target);
    }
    return target;
  }

  /**
   * Counts the frame's scopes into float targets (no display pictures, no read): used by `run`,
   * and by tests through `readCounts`.
   */
  count(frame: THREE.Texture, kinds: readonly ScopeKind[] = this.kinds): SampleGrid {
    const r = this.renderer;
    const image = frame.image as { width: number; height: number };
    const size = { width: image.width, height: image.height };
    const grid = sampleGrid(size.width, size.height);
    const samples = grid.columns * grid.rows;
    const need = scopeTargets(kinds);
    const clearColour = r.getClearColor(new THREE.Color());
    const clearAlpha = r.getClearAlpha();
    r.setScissorTest(false);
    r.setClearColor(0x000000, 0);
    const clear = (target: THREE.WebGLRenderTarget) => {
      r.setRenderTarget(target);
      r.clear(true, false, false);
    };
    if (need.waveform) {
      const target = this.target("waveform", grid.columns, LEVELS);
      clear(target);
      this.waveform.run(r, target, frame, size, grid, samples * 4);
      if (need.histogram) {
        const slices = Math.ceil(grid.columns / SLICE);
        const part = this.target("histogram-slices", LEVELS, slices, "sum");
        const u = this.histogramSlices.uniforms;
        (u["tCounts"] as THREE.IUniform).value = target.texture;
        (u["uColumns"] as THREE.IUniform).value = grid.columns;
        this.histogramSlices.run(r, part);
        const v = this.histogram.uniforms;
        (v["tSlices"] as THREE.IUniform).value = part.texture;
        (v["uSlices"] as THREE.IUniform).value = slices;
        this.histogram.run(r, this.target("histogram", LEVELS, 1, "sum"));
      }
    }
    if (need.vectorscope) {
      const target = this.target("vectorscope", VECTOR_SIZE * 2, VECTOR_SIZE * 2);
      clear(target);
      this.vector.run(r, target, frame, size, grid, samples);
    }
    r.setClearColor(clearColour, clearAlpha);
    return grid;
  }

  /**
   * The scopes of the frame on screen: counted, drawn into pictures and read back without
   * waiting. Returns false when two earlier frames are still on their way (this one is skipped).
   */
  run(frame: THREE.Texture): boolean {
    if (!this.active) return false;
    const started = performance.now();
    this.pollTimes();
    if (this.reads.busy >= IN_FLIGHT) {
      this.skipped++;
      return false;
    }
    const query = this.beginTimer();
    const r = this.renderer;
    const grid = this.count(frame);
    const gain = traceGain(grid.rows);
    const parts: ReadPart[] = [];
    if (this.kinds.includes("histogram"))
      parts.push({
        name: "histogram",
        target: this.target("histogram", LEVELS, 1, "sum"),
        float: true,
        width: LEVELS,
      });
    const counts = this.targets.get("waveform");
    if (this.kinds.includes("waveform") && counts) {
      const u = this.waveDisplay.uniforms;
      (u["tCounts"] as THREE.IUniform).value = counts.texture;
      (u["uGain"] as THREE.IUniform).value = gain;
      (u["uColumns"] as THREE.IUniform).value = grid.columns;
      const target = this.target("waveform-picture", packed(grid.columns), LEVELS, "picture");
      this.waveDisplay.run(r, target);
      parts.push({ name: "waveform", target, float: false, width: grid.columns });
    }
    if (this.kinds.includes("parade") && counts) {
      const band = paradeBand(grid.columns);
      const u = this.paradeDisplay.uniforms;
      (u["tCounts"] as THREE.IUniform).value = counts.texture;
      (u["uGain"] as THREE.IUniform).value = gain / 3;
      (u["uBand"] as THREE.IUniform).value = band;
      (u["uColumns"] as THREE.IUniform).value = grid.columns;
      const target = this.target("parade-picture", packed(band * 3), LEVELS, "picture");
      this.paradeDisplay.run(r, target);
      parts.push({ name: "parade", target, float: false, width: band * 3 });
    }
    const vector = this.targets.get("vectorscope");
    if (this.kinds.includes("vectorscope") && vector) {
      const u = this.vectorDisplay.uniforms;
      (u["tCounts"] as THREE.IUniform).value = vector.texture;
      // A bin holding 1/64 of all samples is drawn at full strength.
      (u["uScale"] as THREE.IUniform).value = 1 / Math.log(1 + (grid.columns * grid.rows) / 64);
      const target = this.target(
        "vectorscope-picture",
        packed(VECTOR_SIZE),
        VECTOR_SIZE,
        "picture",
      );
      this.vectorDisplay.run(r, target);
      parts.push({ name: "vectorscope", target, float: false, width: VECTOR_SIZE });
    }
    this.reads.issue(r, parts, grid);
    this.endTimer(query);
    r.setRenderTarget(null);
    this.cpuTimes.push(performance.now() - started);
    return true;
  }

  /** The newest scopes the GPU has finished, ready to send, or null. */
  poll(): ScopeFrame | null {
    if (!this.active && this.reads.busy === 0) return null;
    const started = performance.now();
    let done = this.reads.poll();
    if (!done) return null;
    // Older finished frames are passed over for the newest.
    for (let next = this.reads.poll(); next; next = this.reads.poll()) done = next;
    const frame: ScopeFrame = { grid: done.grid };
    const picture = (name: string) => {
      const part = done.parts.get(name);
      return part
        ? {
            width: part.width,
            height: part.h,
            stride: part.w * 4,
            strength: part.data as Uint8Array,
          }
        : undefined;
    };
    const histogram = done.parts.get("histogram");
    if (histogram) frame.histogram = histogram.data as Float32Array;
    const waveform = picture("waveform");
    if (waveform) frame.waveform = waveform;
    const parade = picture("parade");
    if (parade) frame.parade = parade;
    const vectorscope = picture("vectorscope");
    if (vectorscope) frame.vectorscope = vectorscope;
    const last = this.cpuTimes.length - 1;
    if (last >= 0) this.cpuTimes[last] = (this.cpuTimes[last] ?? 0) + performance.now() - started;
    return frame;
  }

  /**
   * Tests and golden checks: the raw counts of `frame`, read at once (this waits for the GPU).
   * Histogram 256 × 4, waveform columns × 256 × 4 (rows bottom first: level 0 first), vectorscope
   * 256 × 256 (the R channel of each texel).
   */
  readCounts(frame: THREE.Texture): {
    grid: SampleGrid;
    histogram: Float32Array;
    waveform: Float32Array;
    vectorscope: Float32Array;
  } {
    const grid = this.count(frame, ["histogram", "waveform", "vectorscope"]);
    const read = (name: string) => {
      const target = this.targets.get(name) as THREE.WebGLRenderTarget;
      const out = new Float32Array(target.width * target.height * 4);
      this.renderer.setRenderTarget(target);
      this.gl.readPixels(0, 0, target.width, target.height, this.gl.RGBA, this.gl.FLOAT, out);
      return out;
    };
    const histogram = read("histogram");
    const waveform = read("waveform");
    const vectorRgba = read("vectorscope");
    // The four copies added up.
    const vectorscope = new Float32Array(VECTOR_SIZE * VECTOR_SIZE);
    const side = VECTOR_SIZE * 2;
    const at = (x: number, y: number) => vectorRgba[(y * side + x) * 4] ?? 0;
    for (let y = 0; y < VECTOR_SIZE; y++)
      for (let x = 0; x < VECTOR_SIZE; x++)
        vectorscope[y * VECTOR_SIZE + x] =
          at(x, y) +
          at(x + VECTOR_SIZE, y) +
          at(x, y + VECTOR_SIZE) +
          at(x + VECTOR_SIZE, y + VECTOR_SIZE);
    this.renderer.setRenderTarget(null);
    return { grid, histogram, waveform, vectorscope };
  }

  /** Time per frame since the last call. */
  timing(): ScopeTiming {
    this.pollTimes();
    const stats = (values: number[]) =>
      values.length
        ? {
            mean: Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 1000) / 1000,
            max: Math.round(Math.max(...values) * 1000) / 1000,
          }
        : null;
    const gpu = stats(this.gpuTimes);
    const cpu = stats(this.cpuTimes);
    const out: ScopeTiming = {
      frames: this.cpuTimes.length,
      gpuMeanMs: gpu?.mean ?? null,
      gpuMaxMs: gpu?.max ?? null,
      cpuMeanMs: cpu?.mean ?? 0,
      cpuMaxMs: cpu?.max ?? 0,
      skipped: this.skipped,
    };
    this.gpuTimes = [];
    this.cpuTimes = [];
    this.skipped = 0;
    return out;
  }

  private beginTimer(): WebGLQuery | null {
    if (!this.timer || this.queries.length >= 8) return null;
    const query = this.gl.createQuery();
    if (!query) return null;
    this.gl.beginQuery(this.timer.TIME_ELAPSED_EXT, query);
    return query;
  }

  private endTimer(query: WebGLQuery | null): void {
    if (!query || !this.timer) return;
    this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
    this.queries.push(query);
  }

  private pollTimes(): void {
    if (!this.timer) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.timer.GPU_DISJOINT_EXT) as boolean;
    while (this.queries.length > 0) {
      const query = this.queries[0] as WebGLQuery;
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      this.queries.shift();
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
      gl.deleteQuery(query);
      if (!disjoint) this.gpuTimes.push(ns / 1e6);
    }
  }

  /** Frees the targets (the scopes were turned off); they are made again when needed. */
  release(): void {
    for (const target of this.targets.values()) target.dispose();
    this.targets.clear();
  }

  dispose(): void {
    this.release();
    this.reads.dispose();
    for (const query of this.queries) this.gl.deleteQuery(query);
    this.queries.length = 0;
    this.histogramSlices.dispose();
    this.histogram.dispose();
    this.waveform.dispose();
    this.vector.dispose();
    this.waveDisplay.dispose();
    this.paradeDisplay.dispose();
    this.vectorDisplay.dispose();
  }
}

/** Pixels of the frame across the loupe, and its size on the canvas in device pixels. */
export const LOUPE_PIXELS = 15;
export const LOUPE_CELL = 10;

export interface LoupeColours {
  grid: [number, number, number];
  edge: [number, number, number];
  outside: [number, number, number];
}

/** The magnifier: an enlarged square of the frame's pixels over the presented picture. */
export class Loupe {
  private readonly pass = new Pass(LOUPE_FRAGMENT, {
    tImage: { value: null },
    uCentre: ivec2(),
    uCount: { value: LOUPE_PIXELS },
    uCell: { value: LOUPE_CELL },
    uGrid: { value: new THREE.Vector3() },
    uEdge: { value: new THREE.Vector3() },
    uOutside: { value: new THREE.Vector3() },
  });
  private readonly probe = new Pass(PROBE_FRAGMENT, { tImage: { value: null }, uTexel: ivec2() });
  private probeTarget: THREE.WebGLRenderTarget | null = null;
  private readonly reads: AsyncReads;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.reads = new AsyncReads(renderer.getContext() as WebGL2RenderingContext);
  }

  /**
   * Draws the loupe centred on the point (x, y) of the frame (0..1 from the top left) where the
   * picture sits at `rect` on the canvas, and starts reading that pixel's value. `frame` is the
   * sequence's size: the pixel is reported in its pixels (the picture may be a reduced preview).
   */
  draw(
    image: THREE.Texture,
    rect: Rect,
    x: number,
    y: number,
    colours: LoupeColours,
    frame: { width: number; height: number },
  ): void {
    const r = this.renderer;
    const { width, height } = image.image as { width: number; height: number };
    const texel = [
      Math.min(width - 1, Math.max(0, Math.floor(x * width))),
      Math.min(height - 1, Math.max(0, Math.floor((1 - y) * height))),
    ];
    const u = this.pass.uniforms;
    (u["tImage"] as THREE.IUniform).value = image;
    ((u["uCentre"] as THREE.IUniform).value as Int32Array).set(texel);
    (u["uGrid"] as THREE.IUniform).value = rgb(colours.grid);
    (u["uEdge"] as THREE.IUniform).value = rgb(colours.edge);
    (u["uOutside"] as THREE.IUniform).value = rgb(colours.outside);
    const side = LOUPE_PIXELS * LOUPE_CELL;
    const cx = rect.x + x * rect.width;
    const cy = rect.y + (1 - y) * rect.height;
    r.setRenderTarget(null);
    r.setViewport(Math.round(cx - side / 2), Math.round(cy - side / 2), side, side);
    this.pass.run(r, null);
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    r.setViewport(0, 0, size.x, size.y);

    if (this.reads.busy >= IN_FLIGHT) return;
    this.probeTarget ??= countTarget(1, 1, THREE.FloatType);
    const p = this.probe.uniforms;
    (p["tImage"] as THREE.IUniform).value = image;
    ((p["uTexel"] as THREE.IUniform).value as Int32Array).set(texel);
    this.probe.run(r, this.probeTarget);
    // The read carries the pixel it is of, in the sequence's pixels from the top left.
    this.reads.issue(r, [{ name: "value", target: this.probeTarget, float: true, width: 1 }], {
      columns: Math.min(frame.width - 1, Math.floor(x * frame.width)),
      rows: Math.min(frame.height - 1, Math.floor(y * frame.height)),
    });
    r.setRenderTarget(null);
  }

  /**
   * The newest pixel value read: RGB as the frame holds it (0..1, may be outside), and which
   * pixel of the sequence it is (from the top left), or null.
   */
  poll(): { rgb: [number, number, number]; texel: [number, number] } | null {
    let done = this.reads.poll();
    if (!done) return null;
    for (let next = this.reads.poll(); next; next = this.reads.poll()) done = next;
    const value = done.parts.get("value")?.data as Float32Array | undefined;
    if (!value) return null;
    return {
      rgb: [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0],
      texel: [done.grid.columns, done.grid.rows],
    };
  }

  dispose(): void {
    this.pass.dispose();
    this.probe.dispose();
    this.probeTarget?.dispose();
    this.reads.dispose();
  }
}
