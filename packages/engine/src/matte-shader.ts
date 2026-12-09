// Chroma key and mask in GLSL (S2.7), and their uniforms. The compositor runs them as it samples
// a layer (compositor.ts `layerAt`); the CPU reference (reference.ts) writes both out again.
//
// Where they sit in a clip's stack (spec §7.2 slots): source → chroma key → [grade: sharpen, LUT,
// adjust] → mask → opacity → blend.
//
// - The chroma key reads the source picture as decoded (premultiplied in the layer target). Each
//   colour goes to BT.709 Y'CbCr; the distance to the key colour is measured in the CbCr plane.
//   A key with little chroma (grey, white, black screens) has no hue to go by, so the luma
//   difference is mixed in as its saturation falls (`keyWeight`: 1 at 0.12 and above, 0 at 0.04
//   and below). The matte is 0 up to `tolerance` × 0.5 from the key and rises linearly to 1 over
//   a further `softness` × 0.5 (plus a hair, so the edge is never a step). `smoothing` averages
//   the matte over a 3 × 3 grid of samples `smoothing` × 4 texels apart. Spill suppression
//   removes `spill` of the colour's chroma along the key's chroma direction (only where it
//   points that way), keeping luma. The key colour itself never comes back: what is kept is the
//   clip's alpha times the matte.
// - The mask works in the clip's fitted picture, in its pixels, so a turned mask does not shear
//   on a picture that is not square. Each shape is a signed distance (negative inside): a
//   rectangle with rounded corners, an ellipse (the usual first-order distance estimate), a line
//   (inside below it), a band along a line, or a circle (exact, its diameter a share of the
//   shorter side, so it is round on a picture of any shape). `expand` moves the edge out by a share of the
//   picture's shorter side; `feather` is the width of the edge in the same unit, at least one
//   pixel (so a hard mask is still smooth across a pixel), shaped by smoothstep. `invert` keeps
//   the outside.
// - Version 18 shapes. A star, a heart and a polygon are measured in the unit box (the shape's
//   box squeezed to -1..1 each way) and the distance scaled back by the box's shorter half side:
//   exact in a square box, an estimate in a long one, as the ellipse is. A star folds the point
//   into one wedge between an outer corner (radius 1, one corner straight up) and the next inner
//   corner (radius `inner`) and measures to that edge; a polygon is the star whose inner corners
//   sit on its edges. The heart is two quarter circles over a point, as wide as its box.
// - A text mask's coverage is a picture of the words drawn by the text engine (text-runtime.ts)
//   into the frame where the mask sits, read at the frame point: it takes no feather, expand,
//   stroke or shadow.
// - The stroke is a band `strokeWidth` wide centred on the edge (at the expanded shape), over the
//   clip; the shadow is what the mask keeps of the picture (inside its crop) moved by its offset,
//   with an edge as wide as the larger of the feather and `shadowBlur`, under the clip. Both stop
//   at the picture's (cropped) edges and are drawn where the clip is not, so a mask may outline a
//   shape and cast its shadow on the clips below.

import * as THREE from "three";
import { MASK_SHAPES, type KeyValues, type MaskValues } from "@renderly/core";
import { hexColor } from "./blend";

/**
 * The shader's number for a mask shape (1 rectangle, 2 ellipse, 3 linear, 4 mirror, 5 circle,
 * 6 star, 7 heart, 8 polygon, 9 text).
 */
export const maskShapeIndex = (shape: MaskValues["shape"]) => MASK_SHAPES.indexOf(shape);

/** The heart's half width in its own units (the lobes' centre plus their radius). */
export const HEART_HALF = 0.25 + Math.SQRT2 / 4;
/** The heart's middle height in its own units, so it sits centred in its box. */
export const HEART_MIDDLE = (0.75 + Math.SQRT2 / 4) / 2;

/** The key and the parts of the mask every clip's program has. */
const MATTE_COMMON = /* glsl */ `
uniform int uKeyOn;
uniform vec3 uKeyColor;    // straight sRGB
uniform vec4 uKeyParams;   // tolerance, softness, spill, smoothing
uniform int uMaskOn;
uniform int uMaskShape;
uniform vec2 uMaskPos;     // centre, fraction of the picture from its centre (y down)
uniform vec2 uMaskSize;    // fraction of the picture
uniform float uMaskRotation; // radians, clockwise
uniform vec4 uMaskParams;  // feather, expand, radius, invert

vec3 toYCbCr(vec3 c) {
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return vec3(y, (c.b - y) / 1.8556, (c.r - y) / 1.5748);
}
vec3 fromYCbCr(vec3 v) {
  float r = v.x + 1.5748 * v.z;
  float b = v.x + 1.8556 * v.y;
  float g = (v.x - 0.2126 * r - 0.0722 * b) / 0.7152;
  return vec3(r, g, b);
}
float keyWeight(vec3 k) { return smoothstep(0.04, 0.12, length(k.yz)); }

/** The key's matte for one premultiplied sample: 0 keyed out, 1 kept. */
float keyMatte(vec4 sample_) {
  vec3 c = sample_.a > 0.0 ? clamp(sample_.rgb / sample_.a, 0.0, 1.0) : vec3(0.0);
  vec3 v = toYCbCr(c);
  vec3 k = toYCbCr(uKeyColor);
  float w = keyWeight(k);
  vec2 dc = v.yz - k.yz;
  float dy = v.x - k.x;
  float d = sqrt(dot(dc, dc) + (1.0 - w) * dy * dy);
  float lo = uKeyParams.x * 0.5;
  float hi = lo + uKeyParams.y * 0.5 + 0.001;
  return clamp((d - lo) / (hi - lo), 0.0, 1.0);
}

/** A premultiplied colour with the key applied: matte from the source around uv, spill taken out. */
vec4 keyed(sampler2D image, vec2 uv, vec4 color) {
  float m;
  if (uKeyParams.w > 0.0) {
    vec2 t = uKeyParams.w * 4.0 / vec2(textureSize(image, 0));
    m = 0.0;
    for (int j = -1; j <= 1; j++)
      for (int i = -1; i <= 1; i++) m += keyMatte(texture(image, uv + vec2(float(i), float(j)) * t));
    m /= 9.0;
  } else {
    m = keyMatte(texture(image, uv));
  }
  if (color.a <= 0.0) return vec4(0.0);
  vec3 c = clamp(color.rgb / color.a, 0.0, 1.0);
  vec3 k = toYCbCr(uKeyColor);
  float strength = uKeyParams.z * keyWeight(k);
  if (strength > 0.0) {
    vec2 dir = k.yz / length(k.yz);
    vec3 v = toYCbCr(c);
    float along = dot(v.yz, dir);
    if (along > 0.0) v.yz -= dir * along * strength;
    c = clamp(fromYCbCr(v), 0.0, 1.0);
  }
  float a = color.a * m;
  return vec4(c * a, a);
}

`;

/** The mask before version 18: the five first shapes, no stroke or shadow (see `matteGlsl`). */
const PLAIN_MASK = /* glsl */ `
/** The mask's coverage (0..1) at pos in the picture (0..1, y down) of picture pixels px. */
float maskAt(vec2 pos, vec2 px) {
  vec2 q = (pos - 0.5 - uMaskPos) * px;
  float c = cos(uMaskRotation);
  float s = sin(uMaskRotation);
  q = vec2(c * q.x + s * q.y, -s * q.x + c * q.y);
  float shorter = min(px.x, px.y);
  vec2 half_ = max(uMaskSize * px * 0.5, vec2(0.001));
  float d;
  if (uMaskShape == 1) {
    float r = uMaskParams.z * min(half_.x, half_.y);
    vec2 e = abs(q) - (half_ - r);
    d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - r;
  } else if (uMaskShape == 2) {
    float k0 = length(q / half_);
    float k1 = length(q / (half_ * half_));
    d = k1 > 0.0 ? k0 * (k0 - 1.0) / k1 : -min(half_.x, half_.y);
  } else if (uMaskShape == 3) {
    d = -q.y;
  } else if (uMaskShape == 5) {
    d = length(q) - max(uMaskSize.x * shorter * 0.5, 0.001);
  } else {
    d = abs(q.y) - half_.y;
  }
  d -= uMaskParams.y * shorter;
  float width = max(uMaskParams.x * shorter, 1.0);
  float m = smoothstep(0.0, 1.0, 0.5 - d / width);
  return uMaskParams.w > 0.5 ? 1.0 - m : m;
}
`;

/** Every shape, the text mask, the stroke and the shadow (version 18). */
const FULL_MASK = /* glsl */ `
/**
 * Signed distance (negative inside) to a star of n points in the unit box: outer corners at
 * radius 1 (one straight up), inner corners at radius k.
 */
float starDistance(vec2 p, float n, float k) {
  float an = 3.14159265358979 / n;
  float len = length(p);
  vec2 q = vec2(0.0);
  if (len > 0.0) {
    float bn = mod(atan(p.x, -p.y), 2.0 * an) - an;
    q = len * vec2(cos(bn), abs(sin(bn)));
  }
  vec2 i = vec2(k, 0.0);
  vec2 e = vec2(cos(an), sin(an)) - i;
  vec2 w = q - i;
  float h = clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
  float d = length(w - e * h);
  return e.x * w.y - e.y * w.x > 0.0 ? -d : d;
}

/** Signed distance to the heart filling the unit box (y down), in unit-box units. */
float heartDistance(vec2 p) {
  const float W = ${HEART_HALF};
  vec2 h = vec2(abs(p.x) * W, ${HEART_MIDDLE} - p.y * W);
  float d;
  if (h.y + h.x > 1.0) {
    d = length(h - vec2(0.25, 0.75)) - ${Math.SQRT2 / 4};
  } else {
    vec2 a = h - vec2(0.0, 1.0);
    vec2 b = h - vec2(0.5 * max(h.x + h.y, 0.0));
    d = sqrt(min(dot(a, a), dot(b, b))) * sign(h.x - h.y);
  }
  return d / W;
}

uniform vec4 uMaskShape2;  // points, inner, stroke width, shadow blur
uniform vec3 uMaskStroke;  // straight sRGB
uniform vec4 uMaskShadow;  // straight sRGB, opacity
uniform vec2 uMaskShadowOffset; // shares of the shorter side, y down
uniform sampler2D tMaskText; // a text mask's words, placed in the frame

/** The signed distance (picture pixels, negative inside) to the expanded mask at pos. */
float maskDistance(vec2 pos, vec2 px) {
  vec2 q = (pos - 0.5 - uMaskPos) * px;
  float c = cos(uMaskRotation);
  float s = sin(uMaskRotation);
  q = vec2(c * q.x + s * q.y, -s * q.x + c * q.y);
  float shorter = min(px.x, px.y);
  vec2 half_ = max(uMaskSize * px * 0.5, vec2(0.001));
  float d;
  if (uMaskShape == 1) {
    float r = uMaskParams.z * min(half_.x, half_.y);
    vec2 e = abs(q) - (half_ - r);
    d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - r;
  } else if (uMaskShape == 2) {
    float k0 = length(q / half_);
    float k1 = length(q / (half_ * half_));
    d = k1 > 0.0 ? k0 * (k0 - 1.0) / k1 : -min(half_.x, half_.y);
  } else if (uMaskShape == 3) {
    d = -q.y;
  } else if (uMaskShape == 5) {
    d = length(q) - max(uMaskSize.x * shorter * 0.5, 0.001);
  } else if (uMaskShape == 6 || uMaskShape == 8) {
    // A polygon is the star whose inner corners sit on its edges.
    float n = uMaskShape2.x;
    float k = uMaskShape == 8 ? cos(3.14159265358979 / n) : uMaskShape2.y;
    d = starDistance(q / half_, n, k) * min(half_.x, half_.y);
  } else if (uMaskShape == 7) {
    d = heartDistance(q / half_) * min(half_.x, half_.y);
  } else {
    d = abs(q.y) - half_.y;
  }
  return d - uMaskParams.y * shorter;
}

/** How far pos is outside the picture's cropped rectangle (picture pixels; negative inside). */
float cropDistance(vec2 pos, vec2 px, vec4 crop) {
  vec2 lo = crop.xy;
  vec2 hi = 1.0 - crop.zw;
  vec2 e = abs((pos - (lo + hi) * 0.5) * px) - (hi - lo) * 0.5 * px;
  return length(max(e, 0.0)) + min(max(e.x, e.y), 0.0);
}

/**
 * A premultiplied colour with the mask applied, its shadow under it and its stroke over it. pos
 * is the point in the picture (0..1, y down), px the picture's pixels, crop its cropped edges
 * (left, top, right, bottom), uv the frame point (unused since a text mask reads its words by pixel).
 *
 * Written so the shapes' distance appears once in the program (a loop whose length comes from a
 * uniform, so it is not unrolled, measures at pos and at the shadow's point) and the program
 * calls this once: drivers inline every call, and each copy of the shapes adds to the time the
 * shader takes to compile, which holds up the browser's graphics process for every page.
 */
vec4 masked(vec4 color, vec2 pos, vec2 px, vec4 crop, vec2 uv) {
  float shorter = min(px.x, px.y);
  vec2 at = pos - uMaskShadowOffset * shorter / px;
  float d = 0.0;
  float ds = 0.0;
  int count = uMaskShape == 9 ? 0 : uMaskShadow.a > 0.0 ? 2 : 1;
  for (int i = 0; i < count; i++) {
    float di = maskDistance(i == 0 ? pos : at, px);
    if (i == 0) d = di;
    else ds = di;
  }
  float m;
  if (uMaskShape == 9) {
    // The words' picture is the output's size, so its texel is this pixel's. Read without a
    // sampler: sampled with textureLod, about one preview read in seven on Direct3D 11 (Edge)
    // drew the clip as nothing although every input was right (0 in 30 this way).
    m = texelFetch(tMaskText, ivec2(gl_FragCoord.xy), 0).a;
  } else {
    m = smoothstep(0.0, 1.0, 0.5 - d / max(uMaskParams.x * shorter, 1.0));
  }
  if (uMaskParams.w > 0.5) m = 1.0 - m;
  vec4 out_ = color * m;
  if (uMaskShape == 9) return out_;
  if (uMaskShadow.a > 0.0) {
    float width = max(max(uMaskParams.x, uMaskShape2.w) * shorter, 1.0);
    float n = smoothstep(0.0, 1.0, 0.5 - ds / width);
    if (uMaskParams.w > 0.5) n = 1.0 - n;
    n *= smoothstep(0.0, 1.0, 0.5 - cropDistance(at, px, crop) / width);
    float a = n * uMaskShadow.a;
    out_ += vec4(uMaskShadow.rgb * a, a) * (1.0 - out_.a);
  }
  if (uMaskShape2.z > 0.0) {
    float s = smoothstep(0.0, 1.0, 0.5 - (abs(d) - uMaskShape2.z * shorter * 0.5));
    s *= smoothstep(0.0, 1.0, 0.5 - cropDistance(pos, px, crop));
    out_ = vec4(uMaskStroke, 1.0) * s + out_ * (1.0 - s);
  }
  return out_;
}`;

/**
 * The key and mask functions of a clip's program. `full` has what version 18 added (`masked`:
 * the star, heart, polygon and text shapes, the stroke and the shadow); without it, the mask is
 * the plain `maskAt` of the shapes before. The compositor draws with the plain program unless a
 * clip's mask uses one of those (`needsFullMask`), so clips without them run the same program
 * as before: the full one costs more on every pixel and to compile, and drawing every clip with
 * it was seen to drop clips on Direct3D 11 (Edge). A text mask read through a sampler did the
 * same now and then; it is now read with texelFetch (MEMORY.md, 2026-12-10).
 */
export function matteGlsl(full: boolean): string {
  return MATTE_COMMON + (full ? FULL_MASK : PLAIN_MASK);
}

/** Whether `mask` needs the full mask program (a version 18 shape, a stroke or a shadow). */
export function needsFullMask(mask: MaskValues | null | undefined): boolean {
  if (!mask) return false;
  const plain = ["rectangle", "ellipse", "linear", "mirror", "circle"];
  return !plain.includes(mask.shape) || mask.strokeWidth > 0 || mask.shadowOpacity > 0;
}

export function matteUniforms(): Record<string, THREE.IUniform> {
  return {
    uKeyOn: { value: 0 },
    uKeyColor: { value: new THREE.Vector3() },
    uKeyParams: { value: new THREE.Vector4() },
    uMaskOn: { value: 0 },
    uMaskShape: { value: 1 },
    uMaskPos: { value: new THREE.Vector2() },
    uMaskSize: { value: new THREE.Vector2(0.5, 0.5) },
    uMaskRotation: { value: 0 },
    uMaskParams: { value: new THREE.Vector4() },
    uMaskShape2: { value: new THREE.Vector4(5, 0.5, 0, 0) },
    uMaskStroke: { value: new THREE.Vector3(1, 1, 1) },
    uMaskShadow: { value: new THREE.Vector4() },
    uMaskShadowOffset: { value: new THREE.Vector2() },
    tMaskText: { value: null },
  };
}

/** Sets a pass's key and mask uniforms (off where `key` or `mask` is null). */
export function applyMatte(
  u: Record<string, THREE.IUniform>,
  key: KeyValues | null,
  mask: MaskValues | null,
  /** A text mask's words placed in the frame (a picture of the output size), else null. */
  maskText: THREE.Texture | null = null,
): void {
  (u["uKeyOn"] as THREE.IUniform).value = key ? 1 : 0;
  if (key) {
    const [r, g, b] = hexColor(key.color);
    (u["uKeyColor"]?.value as THREE.Vector3).set(r, g, b);
    (u["uKeyParams"]?.value as THREE.Vector4).set(
      key.tolerance,
      key.softness,
      key.spill,
      key.smoothing,
    );
  }
  (u["uMaskOn"] as THREE.IUniform).value = mask ? 1 : 0;
  if (mask) {
    (u["uMaskShape"] as THREE.IUniform).value = maskShapeIndex(mask.shape);
    (u["uMaskPos"]?.value as THREE.Vector2).set(mask.x, mask.y);
    (u["uMaskSize"]?.value as THREE.Vector2).set(mask.width, mask.height);
    (u["uMaskRotation"] as THREE.IUniform).value = (mask.rotation * Math.PI) / 180;
    (u["uMaskParams"]?.value as THREE.Vector4).set(
      mask.feather,
      mask.expand,
      mask.radius,
      mask.invert ? 1 : 0,
    );
    (u["uMaskShape2"]?.value as THREE.Vector4).set(
      mask.points,
      mask.inner,
      mask.strokeWidth,
      mask.shadowBlur,
    );
    const [sr, sg, sb] = hexColor(mask.strokeColor);
    (u["uMaskStroke"]?.value as THREE.Vector3).set(sr, sg, sb);
    const [hr, hg, hb] = hexColor(mask.shadowColor);
    (u["uMaskShadow"]?.value as THREE.Vector4).set(hr, hg, hb, mask.shadowOpacity);
    (u["uMaskShadowOffset"]?.value as THREE.Vector2).set(mask.shadowX, mask.shadowY);
  }
  (u["tMaskText"] as THREE.IUniform).value = maskText;
}
