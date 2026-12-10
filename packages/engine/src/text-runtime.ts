// Text clips on the GPU (S4.3, S4.5): draws a `TextScene` (text-scene.ts) into a picture of the
// output size, the text placed in the frame, in the render worker, the export worker and the
// golden page alike. The compositor then runs the clip's effects over that picture and draws it
// with its mask, opacity and blend mode, as it draws a clip with effects (compositor.ts).
//
// Each pass is drawn into a cleared scratch picture with MAX blending (the union of its shapes),
// blurred when it is a shadow or a glow (two Gaussian passes, transparent outside the frame), and
// laid over the text picture with premultiplied "over". Shapes are instanced quads; a glyph's
// coverage comes from its distance field, read with texelFetch and interpolated in the shader
// (not by the texture unit), so every GPU computes the same value the CPU reference does.

import * as THREE from "three";
import type { GraphText } from "@renderly/core";
import type { GlyphAtlas } from "@renderly/text";
import {
  growRect,
  makeTarget,
  Pass,
  type PixelRect,
  scaleRect,
  unionRect,
  withinRect,
} from "./gpu";
import type { Size } from "./layout";
import { halfFloatTargetBytes, type MemoryBudget } from "./memory";
import { TextLayouts, type TextFontData, type TextItemData } from "./text-layouts";
import {
  FieldAtlases,
  gaussianWeights,
  RAMP_SIZE,
  type TextQuad,
  type TextScene,
} from "./text-scene";
import type { RenderStats } from "./protocol";
import type { Transform } from "./timeline";

const FLOATS = 36;

const VERTEX = /* glsl */ `
precision highp float;
in vec2 corner;
in vec4 a_rect;
in vec4 a_uv;
in vec4 a_m;
in vec4 a_t;
in vec4 a_edge;
in vec4 a_color;
in vec4 a_grad;
in vec4 a_misc;
in vec4 a_mix;
uniform vec2 u_target;
flat out vec4 v_inverse;
flat out vec2 v_offset;
flat out vec4 v_rect;
flat out vec4 v_uv;
flat out vec4 v_edge;
flat out vec4 v_color;
flat out vec4 v_grad;
flat out vec4 v_misc;
flat out vec4 v_mix;
flat out vec2 v_shape;
void main() {
  vec2 p = mix(a_rect.xy, a_rect.zw, corner);
  vec2 q = vec2(a_m.x * p.x + a_m.z * p.y + a_t.x, a_m.y * p.x + a_m.w * p.y + a_t.y);
  gl_Position = vec4(q.x / u_target.x * 2.0 - 1.0, 1.0 - q.y / u_target.y * 2.0, 0.0, 1.0);
  // The fragment works out its layout position from its own pixel centre through the inverse
  // matrix, as the CPU reference does, rather than from interpolated coordinates (which some
  // GPUs interpolate less exactly, and differently where the atlas put the glyph).
  float det = a_m.x * a_m.w - a_m.y * a_m.z;
  float k = det == 0.0 ? 0.0 : 1.0 / det;
  vec4 inv = vec4(a_m.w, -a_m.y, -a_m.z, a_m.x) * k;
  v_inverse = inv;
  v_offset = vec2(-(inv.x * a_t.x + inv.z * a_t.y), -(inv.y * a_t.x + inv.w * a_t.y));
  v_rect = a_rect;
  v_uv = a_uv;
  v_edge = a_edge;
  v_color = a_color;
  v_grad = a_grad;
  v_misc = a_misc;
  v_mix = a_mix;
  v_shape = a_t.zw;
}`;

/** The same shading as text-scene.ts `quadAt` (fieldAt, roundBoxDistance, coverage, colour). */
const FRAGMENT = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2DArray u_field;
uniform sampler2D u_ramps;
uniform sampler2DArray u_colour;
flat in vec4 v_inverse;
flat in vec2 v_offset;
flat in vec4 v_rect;
uniform vec2 u_target;
flat in vec4 v_uv;
flat in vec4 v_edge;
flat in vec4 v_color;
flat in vec4 v_grad;
flat in vec4 v_misc;
flat in vec4 v_mix;
flat in vec2 v_shape;
out vec4 o_color;

// p counts texels from the entry's corner, so the arithmetic is the same wherever the atlas put
// the glyph (a frame must not depend on which glyphs earlier frames added).
float texel(ivec2 p, int page) {
  ivec2 size = ivec2(v_uv.zw) - ivec2(v_uv.xy);
  p = clamp(p, ivec2(0), size - 1) + ivec2(v_uv.xy);
  return texelFetch(u_field, ivec3(p, page), 0).r;
}

float fieldAt(vec2 t) {
  vec2 f = t - 0.5;
  vec2 i = floor(f);
  vec2 w = f - i;
  ivec2 a = ivec2(i);
  int page = int(v_shape.x + 0.5);
  float top = mix(texel(a, page), texel(a + ivec2(1, 0), page), w.x);
  float bottom = mix(texel(a + ivec2(0, 1), page), texel(a + ivec2(1, 1), page), w.x);
  return mix(top, bottom, w.y);
}

// A colour glyph's picture (premultiplied RGBA8), bilinear inside its entry, as fieldAt.
vec4 colourTexel(ivec2 p, int page) {
  ivec2 size = ivec2(v_uv.zw) - ivec2(v_uv.xy);
  p = clamp(p, ivec2(0), size - 1) + ivec2(v_uv.xy);
  return texelFetch(u_colour, ivec3(p, page), 0);
}

vec4 colourAt(vec2 t) {
  vec2 f = t - 0.5;
  vec2 i = floor(f);
  vec2 w = f - i;
  ivec2 a = ivec2(i);
  int page = int(v_shape.x + 0.5);
  vec4 top = mix(colourTexel(a, page), colourTexel(a + ivec2(1, 0), page), w.x);
  vec4 bottom = mix(colourTexel(a + ivec2(0, 1), page), colourTexel(a + ivec2(1, 1), page), w.x);
  return mix(top, bottom, w.y);
}

float roundBox(vec2 p, vec2 h, float r) {
  vec2 q = abs(p) - h + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float ramp(float d, float soft) {
  return clamp(d / soft + 0.5, 0.0, 1.0);
}

void main() {
  vec2 at = vec2(gl_FragCoord.x, u_target.y - gl_FragCoord.y);
  vec2 v_layout = vec2(
    v_inverse.x * at.x + v_inverse.z * at.y + v_offset.x,
    v_inverse.y * at.x + v_inverse.w * at.y + v_offset.y
  );
  if (v_layout.x < v_rect.x || v_layout.x >= v_rect.z || v_layout.y < v_rect.y || v_layout.y >= v_rect.w) discard;
  vec2 v_tex = (v_layout - v_rect.xy) / (v_rect.zw - v_rect.xy) * (v_uv.zw - v_uv.xy);
  if (v_shape.y > 1.5) {
    vec4 picture = colourAt(v_tex);
    if (max(max(picture.r, picture.g), max(picture.b, picture.a)) <= 0.0) discard;
    o_color = picture * v_misc.y;
    return;
  }
  float outer = v_edge.x;
  float inner = v_edge.y;
  float soft = v_edge.z;
  float scale = v_edge.w;
  float d;
  if (v_shape.y < 0.5) {
    d = (fieldAt(v_tex) - 0.5) * scale;
  } else {
    vec2 centre = (v_uv.xy + v_uv.zw) * 0.5;
    vec2 half_ = (v_uv.zw - v_uv.xy) * 0.5;
    d = -roundBox(v_layout - centre, half_, v_misc.z) * scale;
  }
  float cover = ramp(d + outer, soft);
  if (inner >= 0.0) cover = max(0.0, cover - ramp(d - inner, soft));
  cover *= v_misc.y;
  if (cover <= 0.0) discard;
  vec4 c = v_color;
  float kind = v_grad.w;
  if (kind > 0.5) {
    float t = kind < 1.5
      ? v_grad.x * v_layout.x + v_grad.y * v_layout.y + v_grad.z
      : length(v_layout - v_grad.xy) * v_grad.z;
    float f = clamp(t, 0.0, 1.0) * ${RAMP_SIZE - 1}.0;
    float i0 = min(${RAMP_SIZE - 2}.0, floor(f));
    float w = f - i0;
    int row = int(v_misc.x + 0.5);
    c = mix(texelFetch(u_ramps, ivec2(int(i0), row), 0), texelFetch(u_ramps, ivec2(int(i0) + 1, row), 0), w);
  }
  float a = c.a;
  if (v_mix.a > 0.0 && a > 0.0) c.rgb = (c.rgb / a + (v_mix.rgb - c.rgb / a) * v_mix.a) * a;
  o_color = c * cover;
}`;

/** One direction of a Gaussian blur, transparent outside the picture (alpha kept). */
const BLUR = /* glsl */ `
uniform sampler2D tImage;
uniform ivec2 uStep;
uniform int uRadius;
uniform float uWeights[49];
in vec2 vUv;
out vec4 fragColor;
void main() {
  ivec2 size = textureSize(tImage, 0);
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 sum = texelFetch(tImage, at, 0) * uWeights[0];
  for (int i = 1; i <= uRadius; i++) {
    ivec2 a = at + uStep * i;
    ivec2 b = at - uStep * i;
    if (a.x < size.x && a.y < size.y) sum += texelFetch(tImage, a, 0) * uWeights[i];
    if (b.x >= 0 && b.y >= 0) sum += texelFetch(tImage, b, 0) * uWeights[i];
  }
  fragColor = sum;
}`;

const OVER = /* glsl */ `
uniform sampler2D tImage;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(tImage, vUv);
}`;

/**
 * An atlas's pages as layers of one texture, uploaded when they change: R8 for a distance-field
 * atlas's mask pages, RGBA8 for the colour atlas's colour pages (emoji).
 */
class PageTexture {
  readonly texture: THREE.DataArrayTexture;
  private readonly versions: number[] = [];
  private readonly channels: number;

  constructor(
    private readonly atlas: GlyphAtlas,
    readonly colour = false,
  ) {
    const size = atlas.pageSize;
    this.channels = colour ? 4 : 1;
    const data = new Uint8Array(size * size * atlas.maxPages * this.channels);
    this.texture = new THREE.DataArrayTexture(data, size, size, atlas.maxPages);
    this.texture.format = colour ? THREE.RGBAFormat : THREE.RedFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.unpackAlignment = 1;
    this.texture.needsUpdate = true;
  }

  sync(): void {
    const layer = this.atlas.pageSize * this.atlas.pageSize * this.channels;
    const data = this.texture.image.data as Uint8Array;
    for (const page of this.colour ? this.atlas.colourPages : this.atlas.pages) {
      if (this.versions[page.index] === page.version) continue;
      data.set(page.data, page.index * layer);
      this.versions[page.index] = page.version;
      this.texture.addLayerUpdate(page.index);
      this.texture.needsUpdate = true;
    }
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** What the text layers drawn since the last report cost: see `TextRuntime.takeStats`. */
export interface TextDrawStats {
  times: number[];
  glyphs: number;
  frames: number;
}

/** A report's text figures (`RenderStats.text`) from what `takeStats` gave. */
export function textStats({ times, glyphs, frames }: TextDrawStats): RenderStats["text"] {
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const total = times.reduce((a, b) => a + b, 0);
  return {
    layers: times.length,
    glyphs,
    frames,
    meanMs: round(times.length ? total / times.length : 0),
    maxMs: round(times.length ? Math.max(...times) : 0),
    frameMs: round(frames ? total / frames : 0),
  };
}

/** The glyphs a scene draws: its fill and colour glyphs (strokes and shadows repeat them). */
export function sceneGlyphs(scene: Pick<TextScene, "passes">): number {
  let n = 0;
  for (const pass of scene.passes)
    if (pass.kind === "fill" || pass.kind === "colour")
      for (const quad of pass.quads) if (quad.shape !== 1) n++;
  return n;
}

export class TextRuntime {
  readonly layouts: TextLayouts;
  private readonly atlases: FieldAtlases;
  private readonly pages = new Map<GlyphAtlas, PageTexture>();
  private readonly empty: THREE.DataArrayTexture;
  /** Bound to `u_colour` when no colour glyph is drawn. */
  private readonly emptyColour: THREE.DataArrayTexture;
  private ramps: THREE.DataTexture | null = null;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly material: THREE.RawShaderMaterial;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private buffer: THREE.InstancedInterleavedBuffer | null = null;
  private capacity = 0;
  private readonly blur = new Pass(BLUR, {
    tImage: { value: null },
    uStep: { value: new THREE.Vector2(1, 0) },
    uRadius: { value: 0 },
    uWeights: { value: new Array<number>(49).fill(0) },
  });
  private readonly over = new Pass(OVER, { tImage: { value: null } }, { premultiplied: true });
  private picture: THREE.WebGLRenderTarget | null = null;
  private readonly scratch = new Map<string, [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]>();
  /** Since the last `takeStats`: CPU ms per text layer drawn, glyphs drawn, frames with text. */
  private times: number[] = [];
  private glyphs = 0;
  private frames = 0;
  private counted = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    private readonly name = "",
    onReady?: () => void,
    onError?: (key: string, message: string) => void,
  ) {
    this.layouts = new TextLayouts(onReady, onError);
    this.atlases = new FieldAtlases(budget, `${name}text`);
    this.empty = new THREE.DataArrayTexture(new Uint8Array(1), 1, 1, 1);
    this.empty.format = THREE.RedFormat;
    this.empty.needsUpdate = true;
    this.emptyColour = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1);
    this.emptyColour.format = THREE.RGBAFormat;
    this.emptyColour.needsUpdate = true;
    this.geometry.setAttribute(
      "corner",
      new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2),
    );
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        u_target: { value: new THREE.Vector2(1, 1) },
        u_field: { value: this.empty },
        u_colour: { value: this.emptyColour },
        u_ramps: { value: null },
      },
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendEquationAlpha: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** Gives every font texts may use (see text-layouts.ts). */
  setFonts(fonts: readonly TextFontData[]): void {
    this.layouts.setFonts(fonts);
  }

  /** Gives a text-related pack item by key, or takes it away (see text-layouts.ts). */
  setItem(key: string, data: TextItemData | null): void {
    this.layouts.setItem(key, data);
  }

  /** Resolves once the given texts can be drawn (their fonts loaded and laid out). */
  ready(texts: readonly { text: GraphText; time: number }[], size: Size): Promise<string[]> {
    return this.layouts.ready(texts, size);
  }

  /** A new frame starts: the next text drawn counts it as a frame with text. */
  beginFrame(): void {
    this.counted = false;
  }

  /**
   * Since the last call: CPU milliseconds of each text layer drawn, the glyphs they drew (each
   * glyph once, however many strokes, shadows and glows it has) and the frames that drew text.
   */
  takeStats(): TextDrawStats {
    const out = { times: this.times, glyphs: this.glyphs, frames: this.frames };
    this.times = [];
    this.glyphs = 0;
    this.frames = 0;
    return out;
  }

  /**
   * Draws a text clip at clip time `time`, placed by `transform`, into a picture of `size`;
   * the picture (premultiplied), or null when the text draws nothing (empty, or its fonts are
   * still loading: `onReady` says when to draw again).
   *
   * `bounded` (S7.1): only the part of the picture the text's ink reaches is cleared and drawn
   * (`region` says which), so a small text costs what it covers rather than the whole frame. The
   * rest of the picture keeps whatever was there, so only a caller that reads nothing outside
   * `region` may ask for it (a text drawn straight over the composite; not one whose effects or
   * mask read the whole picture).
   */
  draw(
    text: GraphText,
    time: number,
    transform: Transform,
    size: Size,
    bounded = false,
  ): THREE.WebGLRenderTarget | null {
    const t0 = performance.now();
    this.region = null;
    this.atlases.beginFrame();
    const scene = this.layouts.scene(text, time, transform, size, this.atlases);
    if (!scene || typeof scene === "string") return null;
    const picture = this.target(size);
    if (!picture) return null;
    const r = this.renderer;
    // Per pass, in its own pixels: its ink; `reach`, where the blurred ink can be (ink plus the
    // radius, and two to spare). The pass down writes `reach` and reads `radius` above and below
    // it, so the pass across writes that much more; it reads `radius` beside what it writes, so
    // the clear covers that much more again. The picture reads the pass's pixels bilinearly when
    // the pass is drawn smaller.
    const plans = scene.passes.map((pass) => {
      const radius = pass.sigma > 0 ? gaussianWeights(pass.sigma).length - 1 : 0;
      const ink = bounded ? inkRect(pass.quads) : null;
      const sx = size.width / pass.size.width;
      const sy = size.height / pass.size.height;
      return {
        pass,
        radius,
        clear: ink && growRect(ink, 3 * radius + 4),
        across: ink && growRect(ink, 2 * radius + 3),
        reach: ink && growRect(ink, radius + 2),
        out: ink && growRect(scaleRect(growRect(ink, radius + 2), sx, sy), 2),
      };
    });
    const region = bounded
      ? plans.reduce<PixelRect | null>((all, plan) => unionRect(all, plan.out), null)
      : null;
    if (bounded && !region) return null;
    this.region = region;
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    withinRect(r, picture, region, () => {
      r.setRenderTarget(picture);
      r.clear(true, false, false);
    });
    this.uploadRamps(scene);
    for (const atlas of scene.atlases) this.pageTexture(atlas).sync();
    for (const { pass, radius, clear, across, reach, out } of plans) {
      if (bounded && !clear) continue;
      const pair = this.scratchPair(pass.size);
      if (!pair) continue;
      const [a, b] = pair;
      withinRect(r, a, clear, () => {
        r.setRenderTarget(a);
        r.clear(true, false, false);
        this.drawQuads(pass.quads, scene, a);
      });
      if (pass.sigma > 0) {
        const weights = gaussianWeights(pass.sigma);
        const u = this.blur.uniforms;
        const list = u["uWeights"]?.value as number[];
        list.fill(0);
        weights.forEach((w, i) => (list[i] = w));
        (u["uRadius"] as THREE.IUniform).value = radius;
        (u["tImage"] as THREE.IUniform).value = a.texture;
        (u["uStep"]?.value as THREE.Vector2).set(1, 0);
        // Across first, over enough rows for the pass down to read; then down.
        withinRect(r, b, across, () => this.blur.run(r, b));
        (u["tImage"] as THREE.IUniform).value = b.texture;
        (u["uStep"]?.value as THREE.Vector2).set(0, 1);
        withinRect(r, a, reach, () => this.blur.run(r, a));
      }
      (this.over.uniforms["tImage"] as THREE.IUniform).value = a.texture;
      withinRect(r, picture, out, () => this.over.run(r, picture));
    }
    this.times.push(performance.now() - t0);
    this.glyphs += sceneGlyphs(scene);
    if (!this.counted) this.frames++;
    this.counted = true;
    return picture;
  }

  /** The part of the picture the last bounded `draw` wrote (null: the whole picture). */
  lastRegion(): PixelRect | null {
    return this.region;
  }

  private region: PixelRect | null = null;

  private drawQuads(quads: readonly TextQuad[], scene: TextScene, target: THREE.WebGLRenderTarget) {
    // One draw per atlas (boxes go with the first).
    const groups = new Map<number, TextQuad[]>();
    for (const q of quads) {
      const key = q.shape === 1 ? -1 : q.atlas;
      let list = groups.get(key);
      if (!list) groups.set(key, (list = []));
      list.push(q);
    }
    const u = this.material.uniforms;
    (u["u_target"]?.value as THREE.Vector2).set(target.width, target.height);
    for (const [atlas, list] of groups) {
      const field = scene.atlases[atlas];
      const pages = field ? this.pageTexture(field) : null;
      (u["u_field"] as THREE.IUniform).value = pages && !pages.colour ? pages.texture : this.empty;
      (u["u_colour"] as THREE.IUniform).value = pages?.colour ? pages.texture : this.emptyColour;
      this.upload(list);
      this.renderer.setRenderTarget(target);
      this.renderer.render(this.scene, this.camera);
    }
  }

  private upload(quads: readonly TextQuad[]): void {
    if (quads.length > this.capacity || !this.buffer) {
      let capacity = Math.max(64, this.capacity);
      while (capacity < quads.length) capacity *= 2;
      this.buffer = new THREE.InstancedInterleavedBuffer(
        new Float32Array(capacity * FLOATS),
        FLOATS,
      );
      this.buffer.setUsage(THREE.DynamicDrawUsage);
      const b = this.buffer;
      const names = [
        "a_rect",
        "a_uv",
        "a_m",
        "a_t",
        "a_edge",
        "a_color",
        "a_grad",
        "a_misc",
        "a_mix",
      ];
      names.forEach((name, i) =>
        this.geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(b, 4, i * 4)),
      );
      this.capacity = capacity;
    }
    const data = this.buffer.array as Float32Array;
    quads.forEach((q, i) => {
      const o = i * FLOATS;
      data.set(q.rect, o);
      data.set(q.uv, o + 4);
      data.set([q.matrix[0], q.matrix[1], q.matrix[2], q.matrix[3]], o + 8);
      data.set([q.matrix[4], q.matrix[5], q.page, q.shape], o + 12);
      data.set([q.outer, q.inner, q.soft, q.scale], o + 16);
      data.set(q.color, o + 20);
      data.set(q.gradient, o + 24);
      data.set([q.row, q.opacity, q.radius, 0], o + 28);
      data.set(q.mix, o + 32);
    });
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, quads.length * FLOATS);
    this.buffer.needsUpdate = true;
    this.geometry.instanceCount = quads.length;
  }

  private uploadRamps(scene: TextScene): void {
    const texture = this.ramps;
    if (texture && texture.image.height === scene.rows) {
      (texture.image.data as Float32Array).set(scene.ramps);
      texture.needsUpdate = true;
    } else {
      texture?.dispose();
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
    (this.material.uniforms["u_ramps"] as THREE.IUniform).value = this.ramps;
  }

  private pageTexture(atlas: GlyphAtlas): PageTexture {
    let texture = this.pages.get(atlas);
    if (!texture) {
      // The colour atlas (emoji) is the only bitmap one: its pages are RGBA colour pages.
      texture = new PageTexture(atlas, atlas.mode === "bitmap");
      this.pages.set(atlas, texture);
    }
    return texture;
  }

  /** The text picture (output size), made on first use; null past the memory ceiling. */
  private target(size: Size): THREE.WebGLRenderTarget | null {
    if (this.picture && this.picture.width === size.width && this.picture.height === size.height)
      return this.picture;
    this.releasePicture();
    if (
      !this.budget.reserve(
        `${this.name}text picture`,
        halfFloatTargetBytes(size.width, size.height),
      )
    )
      return null;
    this.picture = makeTarget(size.width, size.height);
    return this.picture;
  }

  /** Two scratch pictures of a pass's size (the pass, and the blur's other half). */
  private scratchPair(size: Size): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null {
    const key = `${size.width}x${size.height}`;
    const kept = this.scratch.get(key);
    if (kept) return kept;
    if (
      !this.budget.reserve(
        `${this.name}text scratch ${key}`,
        2 * halfFloatTargetBytes(size.width, size.height),
      )
    )
      return null;
    const pair: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] = [
      makeTarget(size.width, size.height),
      makeTarget(size.width, size.height),
    ];
    this.scratch.set(key, pair);
    return pair;
  }

  private releasePicture(): void {
    this.picture?.dispose();
    this.picture = null;
    this.budget.release(`${this.name}text picture`);
  }

  /** Drops the pictures (a new output size); the atlases and layouts stay. */
  releaseTargets(): void {
    this.releasePicture();
    for (const [key, pair] of this.scratch) {
      for (const target of pair) target.dispose();
      this.budget.release(`${this.name}text scratch ${key}`);
    }
    this.scratch.clear();
  }

  dispose(): void {
    this.releaseTargets();
    for (const texture of this.pages.values()) texture.dispose();
    this.pages.clear();
    this.atlases.dispose();
    this.ramps?.dispose();
    this.empty.dispose();
    this.emptyColour.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.blur.dispose();
    this.over.dispose();
  }
}

/** Where `quads` draw, in their target's pixels (y down), or null for none. */
function inkRect(quads: readonly TextQuad[]): PixelRect | null {
  let rect: PixelRect | null = null;
  for (const q of quads) {
    const m = q.matrix;
    const [x0, y0, x1, y1] = q.rect;
    const corners = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ] as const;
    const xs = corners.map(([x, y]) => m[0] * x + m[2] * y + m[4]);
    const ys = corners.map(([x, y]) => m[1] * x + m[3] * y + m[5]);
    rect = unionRect(rect, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
  }
  return rect;
}
