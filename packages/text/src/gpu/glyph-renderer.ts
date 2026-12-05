// The GPU glyph renderer: draws GlyphInstances with three.js in one instanced draw call. Atlas
// pages are layers of two texture arrays (mask pages R8, colour pages RGBA8); each glyph is a
// quad with its own transform, opacity and colour. Output is premultiplied alpha blended over
// the target, as the compositor's layers are, so a text layer can be drawn into a half-float
// layer target and composited like any other picture.
//
// Coordinates: `view` maps layout pixels (y down) to target pixels (y down from the top); the
// picture's top is at the top of the target as the compositor draws it (readPixels rows come
// bottom first).

import * as THREE from "three";
import type { AtlasPage, GlyphAtlas } from "../atlas";
import { DYNAMIC_FLOATS, STATIC_FLOATS, type GlyphInstances } from "../instances";

const VERTEX = /* glsl */ `
precision highp float;
in vec2 corner;
in vec4 a_rect;
in vec4 a_uv;
in vec4 a_meta;
in vec4 a_m;
in vec4 a_t;
in vec4 a_color;
uniform mat3 u_view;
uniform vec2 u_target;
out vec2 v_uv;
flat out float v_page;
flat out float v_kind;
out vec4 v_color;
void main() {
  vec2 p = mix(a_rect.xy, a_rect.zw, corner);
  vec2 pivot = a_meta.zw;
  vec2 d = p - pivot;
  vec2 q = pivot + vec2(a_m.x * d.x + a_m.y * d.y, a_m.z * d.x + a_m.w * d.y) + a_t.xy;
  vec2 px = (u_view * vec3(q, 1.0)).xy;
  gl_Position = vec4(px.x / u_target.x * 2.0 - 1.0, 1.0 - px.y / u_target.y * 2.0, 0.0, 1.0);
  v_uv = mix(a_uv.xy, a_uv.zw, corner);
  v_page = a_meta.x;
  v_kind = a_meta.y;
  v_color = vec4(a_color.rgb, a_color.a * a_t.z);
}`;

const FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_mask;
uniform sampler2DArray u_colour;
in vec2 v_uv;
flat in float v_page;
flat in float v_kind;
in vec4 v_color;
out vec4 o_color;
void main() {
  float s = texture(u_mask, vec3(v_uv, v_page)).r;
  // Distance fields: the edge is at 0.5; one screen pixel of distance is |grad s|.
  float w = length(vec2(dFdx(s), dFdy(s)));
  if (v_kind > 1.5) {
    o_color = texture(u_colour, vec3(v_uv, v_page)) * v_color.a;
    return;
  }
  float cov = v_kind > 0.5 ? clamp((s - 0.5) / max(w, 1e-5) + 0.5, 0.0, 1.0) : s;
  float a = cov * v_color.a;
  o_color = vec4(v_color.rgb * a, a);
}`;

class PageArray {
  texture: THREE.DataArrayTexture;
  private capacity: number;
  private readonly versions: number[] = [];

  constructor(
    private readonly size: number,
    private readonly channels: 1 | 4,
  ) {
    this.capacity = 1;
    this.texture = this.make(1);
  }

  private make(capacity: number): THREE.DataArrayTexture {
    const data = new Uint8Array(this.size * this.size * this.channels * capacity);
    const t = new THREE.DataArrayTexture(data, this.size, this.size, capacity);
    t.format = this.channels === 1 ? THREE.RedFormat : THREE.RGBAFormat;
    t.type = THREE.UnsignedByteType;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    t.colorSpace = THREE.NoColorSpace;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
  }

  /** Uploads pages whose version changed; grows the array when there are more pages. */
  sync(pages: readonly AtlasPage[]): void {
    if (pages.length > this.capacity) {
      let capacity = this.capacity;
      while (capacity < pages.length) capacity *= 2;
      this.texture.dispose();
      this.texture = this.make(capacity);
      this.capacity = capacity;
      this.versions.length = 0;
    }
    const layer = this.size * this.size * this.channels;
    const data = this.texture.image.data as Uint8Array;
    const all = this.versions.length === 0;
    for (const page of pages) {
      if (this.versions[page.index] === page.version) continue;
      data.set(page.data, page.index * layer);
      this.versions[page.index] = page.version;
      if (!all) this.texture.addLayerUpdate(page.index);
      this.texture.needsUpdate = true;
    }
    if (all) this.texture.clearLayerUpdates();
  }

  /** Bytes on the GPU. */
  get bytes(): number {
    return this.size * this.size * this.channels * this.capacity;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

export interface DrawOptions {
  /** Layout pixels → target pixels (y down), as a 3 × 3 affine matrix. Default: identity. */
  view?: THREE.Matrix3;
}

export class GlyphRenderer {
  private readonly material: THREE.RawShaderMaterial;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly mesh: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly masks: PageArray;
  private readonly colours: PageArray;
  private statics: THREE.InstancedInterleavedBuffer | null = null;
  private dynamics: THREE.InstancedInterleavedBuffer | null = null;
  private capacity = 0;
  private drawn: GlyphInstances | null = null;
  private drawnVersion = -1;
  private readonly uniforms: {
    u_view: { value: THREE.Matrix3 };
    u_target: { value: THREE.Vector2 };
    u_mask: { value: THREE.DataArrayTexture };
    u_colour: { value: THREE.DataArrayTexture };
  };

  constructor(readonly atlas: GlyphAtlas) {
    this.masks = new PageArray(atlas.pageSize, 1);
    this.colours = new PageArray(atlas.pageSize, 4);
    this.uniforms = {
      u_view: { value: new THREE.Matrix3() },
      u_target: { value: new THREE.Vector2(1, 1) },
      u_mask: { value: this.masks.texture },
      u_colour: { value: this.colours.texture },
    };
    this.geometry.setAttribute(
      "corner",
      new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2),
    );
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: this.uniforms,
      depthTest: false,
      depthWrite: false,
      // Mirroring transforms (a negative scale) turn quads over: draw both sides.
      side: THREE.DoubleSide,
      transparent: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  /** GPU bytes of the atlas textures (the atlas's pages are accounted by the atlas itself). */
  get textureBytes(): number {
    return this.masks.bytes + this.colours.bytes;
  }

  private ensureCapacity(n: number) {
    if (n <= this.capacity && this.statics) return;
    let capacity = Math.max(64, this.capacity);
    while (capacity < n) capacity *= 2;
    this.statics = new THREE.InstancedInterleavedBuffer(
      new Float32Array(capacity * STATIC_FLOATS),
      STATIC_FLOATS,
    );
    this.dynamics = new THREE.InstancedInterleavedBuffer(
      new Float32Array(capacity * DYNAMIC_FLOATS),
      DYNAMIC_FLOATS,
    );
    this.dynamics.setUsage(THREE.DynamicDrawUsage);
    const s = this.statics;
    const d = this.dynamics;
    this.geometry.setAttribute("a_rect", new THREE.InterleavedBufferAttribute(s, 4, 0));
    this.geometry.setAttribute("a_uv", new THREE.InterleavedBufferAttribute(s, 4, 4));
    this.geometry.setAttribute("a_meta", new THREE.InterleavedBufferAttribute(s, 4, 8));
    this.geometry.setAttribute("a_m", new THREE.InterleavedBufferAttribute(d, 4, 0));
    this.geometry.setAttribute("a_t", new THREE.InterleavedBufferAttribute(d, 4, 4));
    this.geometry.setAttribute("a_color", new THREE.InterleavedBufferAttribute(d, 4, 8));
    this.capacity = capacity;
    this.drawn = null;
  }

  /**
   * Draws `instances` over `target` (premultiplied alpha). Rebuilds the instances' static data
   * first if a page they used was evicted; uploads changed atlas pages; uploads the dynamic data
   * every call (animation writes it between frames).
   */
  draw(
    renderer: THREE.WebGLRenderer,
    target: THREE.WebGLRenderTarget | null,
    instances: GlyphInstances,
    options: DrawOptions = {},
  ): void {
    if (!instances.valid()) instances.build();
    instances.touch();
    this.ensureCapacity(instances.count);
    const statics = this.statics as THREE.InstancedInterleavedBuffer;
    const dynamics = this.dynamics as THREE.InstancedInterleavedBuffer;
    if (this.drawn !== instances || this.drawnVersion !== instances.version) {
      (statics.array as Float32Array).set(
        instances.statics.subarray(0, instances.count * STATIC_FLOATS),
      );
      statics.clearUpdateRanges();
      statics.addUpdateRange(0, instances.count * STATIC_FLOATS);
      statics.needsUpdate = true;
      this.drawn = instances;
      this.drawnVersion = instances.version;
    }
    (dynamics.array as Float32Array).set(
      instances.dynamics.subarray(0, instances.count * DYNAMIC_FLOATS),
    );
    dynamics.clearUpdateRanges();
    dynamics.addUpdateRange(0, instances.count * DYNAMIC_FLOATS);
    dynamics.needsUpdate = true;
    this.geometry.instanceCount = instances.count;

    this.masks.sync(this.atlas.pages);
    this.colours.sync(this.atlas.colourPages);
    const u = this.uniforms;
    u.u_mask.value = this.masks.texture;
    u.u_colour.value = this.colours.texture;
    u.u_view.value.copy(options.view ?? new THREE.Matrix3());
    if (target) u.u_target.value.set(target.width, target.height);
    else renderer.getDrawingBufferSize(u.u_target.value);
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.masks.dispose();
    this.colours.dispose();
  }
}
