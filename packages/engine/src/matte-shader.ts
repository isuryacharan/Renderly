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

import * as THREE from "three";
import { MASK_SHAPES, type KeyValues, type MaskValues } from "@renderly/core";
import { hexColor } from "./blend";

/** The shader's number for a mask shape (1 rectangle, 2 ellipse, 3 linear, 4 mirror, 5 circle). */
export const maskShapeIndex = (shape: MaskValues["shape"]) => MASK_SHAPES.indexOf(shape);

export const MATTE_GLSL = /* glsl */ `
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
}`;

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
  };
}

/** Sets a pass's key and mask uniforms (off where `key` or `mask` is null). */
export function applyMatte(
  u: Record<string, THREE.IUniform>,
  key: KeyValues | null,
  mask: MaskValues | null,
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
  }
}
