// Shapes on the GPU (S10.1, decision 0057): draws a `ShapeScene` (shape-scene.ts) into a picture
// of the output size, in the render worker, the export worker and the golden page alike. The
// compositor then treats the picture as it treats a text's: effects, masks, opacity, blend mode.
//
// Two draws per batch of paints. First every edge, one instance each, adds its signed area to a
// one-channel float picture (the "sums"); each paint has a rectangle of it to itself, packed in
// shelves, so paints that overlap in the frame do not mix. Then every paint, one instance each and
// in order, turns its sums into coverage by its rule and lays its ink over the picture. A scene
// whose paints do not fit the sums together takes more batches.

import * as THREE from "three";
import { makeTarget, type PixelRect, withinRect } from "./gpu";
import type { Size } from "./layout";
import { halfFloatTargetBytes, type MemoryBudget } from "./memory";
import { Ramps, sceneRect, type ShapePaint, type ShapeScene } from "./shape-scene";
import { RAMP_SIZE } from "./text-scene";

const HEAD = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
`;

const EDGE_VERTEX = /* glsl */ `${HEAD}
in vec2 corner;
in vec4 a_edge;
in vec4 a_place; // where its paint is in the sums (x, y), nothing, the height of its rectangle
uniform vec2 u_target;
flat out vec4 v_edge;
flat out vec2 v_place;
void main() {
  // Every pixel of its columns, from its top down to the rectangle's bottom.
  vec2 from = vec2(floor(min(a_edge.x, a_edge.z)), floor(min(a_edge.y, a_edge.w)));
  vec2 to = vec2(ceil(max(a_edge.x, a_edge.z)), a_place.w);
  vec2 p = mix(from, to, corner) + a_place.xy;
  gl_Position = vec4(p.x / u_target.x * 2.0 - 1.0, 1.0 - p.y / u_target.y * 2.0, 0.0, 1.0);
  v_edge = a_edge;
  v_place = a_place.xy;
}`;

/** The signed area of the pixel below the edge: `edgeCoverage` of @renderly/vector. */
const EDGE_FRAGMENT = /* glsl */ `${HEAD}
uniform vec2 u_target;
flat in vec4 v_edge;
flat in vec2 v_place;
out vec4 o_color;
float under(float u) {
  return u <= 0.0 ? 0.0 : u >= 1.0 ? u - 0.5 : u * u * 0.5;
}
void main() {
  vec2 p = floor(vec2(gl_FragCoord.x, u_target.y - gl_FragCoord.y)) - v_place;
  float left = max(p.x, min(v_edge.x, v_edge.z));
  float right = min(p.x + 1.0, max(v_edge.x, v_edge.z));
  float width = right - left;
  if (width <= 0.0) discard;
  float slope = (v_edge.w - v_edge.y) / (v_edge.z - v_edge.x);
  float a = p.y + 1.0 - (v_edge.y + (left - v_edge.x) * slope);
  float b = p.y + 1.0 - (v_edge.y + (right - v_edge.x) * slope);
  float mean;
  if (a >= 1.0 && b >= 1.0) mean = 1.0;
  else if (a <= 0.0 && b <= 0.0) mean = 0.0;
  else if (abs(b - a) < 1e-3) mean = clamp((a + b) * 0.5, 0.0, 1.0);
  else mean = (under(b) - under(a)) / (b - a);
  o_color = vec4(v_edge.z > v_edge.x ? mean * width : -mean * width, 0.0, 0.0, 1.0);
}`;

const PAINT_VERTEX = /* glsl */ `${HEAD}
in vec2 corner;
in vec4 a_rect;
in vec4 a_sums;
in vec4 a_color;
in vec4 a_turn;
in vec4 a_shift;
uniform vec2 u_target;
flat out vec2 v_from;
flat out vec4 v_sums;
flat out vec4 v_color;
flat out vec4 v_turn;
flat out vec4 v_shift;
void main() {
  vec2 p = mix(a_rect.xy, a_rect.zw, corner);
  gl_Position = vec4(p.x / u_target.x * 2.0 - 1.0, 1.0 - p.y / u_target.y * 2.0, 0.0, 1.0);
  v_from = a_rect.xy;
  v_sums = a_sums;
  v_color = a_color;
  v_turn = a_turn;
  v_shift = a_shift;
}`;

/** `ruleCoverage`, `gradientAt` and the ramp, as reference.ts `shapePicture` has them. */
const PAINT_FRAGMENT = /* glsl */ `${HEAD}
uniform vec2 u_target;
uniform sampler2D u_sums;
uniform sampler2D u_ramps;
flat in vec2 v_from;
// Where its sums are (x, y), its rule (0 non-zero, 1 even-odd), its opacity.
flat in vec4 v_sums;
flat in vec4 v_color;
// The gradient's matrix (a b c d), then (e, f, row, focal); no gradient has row -1, and a radial
// one its row plus 0.5.
flat in vec4 v_turn;
flat in vec4 v_shift;
out vec4 o_color;
void main() {
  vec2 at = vec2(gl_FragCoord.x, u_target.y - gl_FragCoord.y);
  ivec2 p = ivec2(floor(at) - v_from + v_sums.xy);
  float sum = abs(texelFetch(u_sums, ivec2(p.x, textureSize(u_sums, 0).y - 1 - p.y), 0).r);
  float cover;
  if (v_sums.z < 0.5) cover = min(1.0, sum);
  else {
    float m = mod(sum, 2.0);
    cover = m > 1.0 ? 2.0 - m : m;
  }
  cover *= v_sums.w;
  if (cover <= 0.0) discard;
  vec4 c = v_color;
  if (v_shift.z >= 0.0) {
    float row = floor(v_shift.z);
    vec2 g = vec2(
      v_turn.x * at.x + v_turn.z * at.y + v_shift.x,
      v_turn.y * at.x + v_turn.w * at.y + v_shift.y
    );
    float t = g.x;
    if (v_shift.z - row > 0.25) {
      float focal = v_shift.w;
      vec2 d = vec2(g.x - focal, g.y);
      float along = d.x * focal;
      float room = 1.0 - focal * focal;
      t = (along + sqrt(along * along + dot(d, d) * room)) / room;
    }
    float f = clamp(t, 0.0, 1.0) * ${RAMP_SIZE - 1}.0;
    float i = min(${RAMP_SIZE - 2}.0, floor(f));
    ivec2 k = ivec2(int(i), int(row));
    c = mix(texelFetch(u_ramps, k, 0), texelFetch(u_ramps, k + ivec2(1, 0), 0), f - i);
  }
  o_color = c * cover;
}`;

/** Instanced quads with named four-float attributes, rewritten for every draw. */
class Instances {
  readonly scene = new THREE.Scene();
  readonly material: THREE.RawShaderMaterial;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private buffer: THREE.InstancedInterleavedBuffer | null = null;
  private readonly stride: number;
  private count = 0;

  constructor(
    private readonly names: readonly string[],
    vertexShader: string,
    fragmentShader: string,
    uniforms: Record<string, THREE.IUniform>,
    add: boolean,
  ) {
    this.stride = names.length * 4;
    this.geometry.setAttribute(
      "corner",
      new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2),
    );
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    const under = add ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor;
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader,
      fragmentShader,
      uniforms,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      transparent: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: under,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: under,
    });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** Room for `count` instances; returns the floats to write them into. */
  begin(count: number): Float32Array {
    let buffer = this.buffer;
    if (!buffer || buffer.count < count) {
      let room = Math.max(256, buffer?.count ?? 0);
      while (room < count) room *= 2;
      buffer = new THREE.InstancedInterleavedBuffer(
        new Float32Array(room * this.stride),
        this.stride,
      );
      buffer.setUsage(THREE.DynamicDrawUsage);
      const made = buffer;
      this.names.forEach((name, i) =>
        this.geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(made, 4, i * 4)),
      );
      // The old buffer's vertex array would keep pointing at it.
      this.geometry.dispose();
      this.buffer = buffer;
    }
    this.count = count;
    return buffer.array as Float32Array;
  }

  draw(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, camera: THREE.Camera) {
    const buffer = this.buffer;
    if (!buffer || this.count === 0) return;
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, this.count * this.stride);
    buffer.needsUpdate = true;
    this.geometry.instanceCount = this.count;
    (this.material.uniforms["u_target"]?.value as THREE.Vector2).set(target.width, target.height);
    renderer.setRenderTarget(target);
    renderer.render(this.scene, camera);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

interface Placed {
  paint: ShapePaint;
  x: number;
  y: number;
}

/** The most edges one draw takes (32 bytes each), unless one paint alone has more. */
const MAX_EDGES = 1 << 17;

/** Paints in batches, each paint given a place in a `size` picture (shelves, in paint order). */
export function packPaints(paints: readonly ShapePaint[], size: Size): Placed[][] {
  const batches: Placed[][] = [];
  let batch: Placed[] = [];
  let [x, y, shelf] = [0, 0, 0];
  let edges = 0;
  for (const paint of paints) {
    const w = paint.rect[2] - paint.rect[0];
    const h = paint.rect[3] - paint.rect[1];
    if (x + w > size.width) [x, y, shelf] = [0, y + shelf, 0];
    const more = paint.edges.length / 4;
    if (y + h > size.height || (edges > 0 && edges + more > MAX_EDGES)) {
      batches.push(batch);
      batch = [];
      [x, y, shelf] = [0, 0, 0];
      edges = 0;
    }
    edges += more;
    batch.push({ paint, x, y });
    x += w;
    shelf = Math.max(shelf, h);
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** The most rows of ramps one draw takes: within every WebGL 2 texture size. */
const MAX_ROWS = 1024;

/** Scenes drawn one over the other as one, or as few as their gradients' ramps allow. */
export function joinScenes(scenes: readonly ShapeScene[]): ShapeScene[] {
  const out: ShapeScene[] = [];
  let paints: ShapePaint[] = [];
  let ramps: Float32Array[] = [];
  let rows = 0;
  const end = () => {
    if (paints.length === 0) return;
    if (rows === 0) {
      out.push({ paints, ...new Ramps().finish() });
      paints = [];
      return;
    }
    const all = new Float32Array(rows * RAMP_SIZE * 4);
    let at = 0;
    for (const part of ramps) {
      all.set(part, at);
      at += part.length;
    }
    out.push({ paints, ramps: all, rows });
    [paints, ramps, rows] = [[], [], 0];
  };
  for (const scene of scenes) {
    const shaded = scene.paints.some((p) => p.gradient);
    if (shaded && rows > 0 && rows + scene.rows > MAX_ROWS) end();
    const first = rows;
    for (const paint of scene.paints)
      paints.push(
        paint.gradient && first > 0
          ? { ...paint, gradient: { ...paint.gradient, row: paint.gradient.row + first } }
          : paint,
      );
    if (shaded) {
      ramps.push(scene.ramps);
      rows += scene.rows;
    }
  }
  end();
  return out;
}

export class ShapeRuntime {
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly edges = new Instances(
    ["a_edge", "a_place"],
    EDGE_VERTEX,
    EDGE_FRAGMENT,
    { u_target: { value: new THREE.Vector2(1, 1) } },
    true,
  );
  private readonly paints = new Instances(
    ["a_rect", "a_sums", "a_color", "a_turn", "a_shift"],
    PAINT_VERTEX,
    PAINT_FRAGMENT,
    {
      u_target: { value: new THREE.Vector2(1, 1) },
      u_sums: { value: null },
      u_ramps: { value: null },
    },
    false,
  );
  private sums: THREE.WebGLRenderTarget | null = null;
  private picture: THREE.WebGLRenderTarget | null = null;
  private ramps: THREE.DataTexture | null = null;
  private region: PixelRect | null = null;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    private readonly name = "",
  ) {}

  /**
   * Draws a scene into a picture of `size` (premultiplied); null past the memory ceiling, and
   * `bounded` when it draws nothing. `bounded`: only `lastRegion()` of the picture is cleared and drawn, for a
   * caller that reads nothing outside it (as `TextRuntime.draw`).
   */
  draw(scene: ShapeScene, size: Size, bounded = false): THREE.WebGLRenderTarget | null {
    this.region = null;
    const box = sceneRect(scene);
    if (!box && bounded) return null;
    const targets = this.targets(size);
    if (!targets) return null;
    const { sums, picture } = targets;
    const r = this.renderer;
    const region = bounded ? box : null;
    this.region = region;
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    withinRect(r, picture, region, () => {
      r.setRenderTarget(picture);
      r.clear(true, false, false);
    });
    this.lay(scene, sums, picture);
    return picture;
  }

  /**
   * Draws scenes over `output` (premultiplied, of the output size), first at the bottom, in as
   * few draws as their sums fit in. Past the memory ceiling it draws nothing.
   */
  drawOver(scenes: readonly ShapeScene[], output: THREE.WebGLRenderTarget): void {
    const targets = this.targets(output);
    if (!targets) return;
    for (const scene of joinScenes(scenes)) this.lay(scene, targets.sums, output);
  }

  /** A scene's paints over what `into` holds. */
  private lay(
    scene: ShapeScene,
    sums: THREE.WebGLRenderTarget,
    into: THREE.WebGLRenderTarget,
  ): void {
    if (scene.paints.length === 0) return;
    const r = this.renderer;
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    this.uploadRamps(scene);
    const u = this.paints.material.uniforms;
    (u["u_sums"] as THREE.IUniform).value = sums.texture;
    (u["u_ramps"] as THREE.IUniform).value = this.ramps;
    for (const batch of packPaints(scene.paints, sums)) {
      let count = 0;
      let used: [number, number, number, number] = [0, 0, 0, 0];
      for (const { paint, x, y } of batch) {
        count += paint.edges.length / 4;
        used = [
          0,
          0,
          Math.max(used[2], x + paint.rect[2] - paint.rect[0]),
          Math.max(used[3], y + paint.rect[3] - paint.rect[1]),
        ];
      }
      const all = this.edges.begin(count);
      const quads = this.paints.begin(batch.length);
      let o = 0;
      batch.forEach(({ paint, x, y }, i) => {
        const [, y0, , y1] = paint.rect;
        const { edges } = paint;
        const bottom = y1 - y0;
        for (let e = 0; e < edges.length; e += 4, o += 8) {
          all[o] = edges[e] as number;
          all[o + 1] = edges[e + 1] as number;
          all[o + 2] = edges[e + 2] as number;
          all[o + 3] = edges[e + 3] as number;
          all[o + 4] = x;
          all[o + 5] = y;
          all[o + 7] = bottom;
        }
        const g = paint.gradient;
        const [a, b, c, d, e, f] = g?.matrix ?? [0, 0, 0, 0, 0, 0];
        const row = g ? g.row + (g.kind === 2 ? 0.5 : 0) : -1;
        quads.set(
          [
            ...paint.rect,
            ...[x, y, paint.rule === "evenodd" ? 1 : 0, paint.opacity],
            ...paint.color,
            ...[a, b, c, d],
            ...[e, f, row, g?.focal ?? 0],
          ],
          i * 20,
        );
      });
      withinRect(r, sums, used, () => {
        r.setRenderTarget(sums);
        r.clear(true, false, false);
        this.edges.draw(r, sums, this.camera);
      });
      this.paints.draw(r, into, this.camera);
    }
  }

  /** The part of the picture the last bounded `draw` wrote (null: the whole picture). */
  lastRegion(): PixelRect | null {
    return this.region;
  }

  private uploadRamps(scene: ShapeScene): void {
    const kept = this.ramps;
    // Nothing reads them.
    if (kept && scene.paints.every((p) => !p.gradient)) return;
    if (kept && kept.image.height === scene.rows) {
      (kept.image.data as Float32Array).set(scene.ramps);
      kept.needsUpdate = true;
      return;
    }
    kept?.dispose();
    const next = new THREE.DataTexture(
      new Float32Array(scene.ramps),
      RAMP_SIZE,
      scene.rows,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    next.minFilter = THREE.NearestFilter;
    next.magFilter = THREE.NearestFilter;
    next.colorSpace = THREE.NoColorSpace;
    next.needsUpdate = true;
    this.ramps = next;
  }

  /** The sums and the picture (output size), made on first use. */
  private targets(
    size: Size,
  ): { sums: THREE.WebGLRenderTarget; picture: THREE.WebGLRenderTarget } | null {
    if (this.picture && this.sums) {
      if (this.picture.width === size.width && this.picture.height === size.height)
        return { sums: this.sums, picture: this.picture };
      this.releaseTargets();
    }
    const { width, height } = size;
    if (
      !this.budget.reserve(
        `${this.name}shapes`,
        halfFloatTargetBytes(width, height) + width * height * 4,
      )
    )
      return null;
    // Without blending into 32-bit floats, 16-bit ones: sums near 1 are then 1/2048 coarse.
    const full = this.renderer.extensions.has("EXT_float_blend");
    const sums = new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RedFormat,
      type: full ? THREE.FloatType : THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      generateMipmaps: false,
    });
    sums.texture.colorSpace = THREE.NoColorSpace;
    this.sums = sums;
    this.picture = makeTarget(width, height);
    return { sums, picture: this.picture };
  }

  /** Drops the pictures (a new output size). */
  releaseTargets(): void {
    this.sums?.dispose();
    this.picture?.dispose();
    this.sums = null;
    this.picture = null;
    this.budget.release(`${this.name}shapes`);
  }

  dispose(): void {
    this.releaseTargets();
    this.ramps?.dispose();
    this.edges.dispose();
    this.paints.dispose();
  }
}
