// The shader prelude: GLSL ES 3.00 helpers the host places above every pack shader, and CPU
// mirrors of the parts that are cheap to mirror (for tests, the CPU reference renderer and
// tooling). Everything here is a pure function of its arguments and the host inputs: no state.
//
// Seeded random. `rl_hash` is the "lowbias32" integer finaliser (Chris Wellons, public domain):
//   x ^= x >> 16; x *= 0x7feb352d; x ^= x >> 15; x *= 0x846ca68b; x ^= x >> 16   (mod 2^32)
// Vectors are folded right to left: hash(a, b) = hash(a ^ hash(b)), and so on. `rl_unit` keeps
// the top 24 bits and divides by 2^24, which is exact in a 32-bit float, so the GPU and the CPU
// mirror return the same number bit for bit, always in [0, 1).
//   rl_random(pixel)  = unit(hash(pixel.x, pixel.y, frame, seed))   new each frame
//   u_random          = rl_random01(seed, frame) = unit(hash(frame, seed))
// The seed is fixed per use of an item, so every render of a frame is the same.

export const PRELUDE = /* glsl */ `// ---- Renderly shader prelude (format version 1) ----
const float rl_PI = 3.14159265358979;
const float rl_TAU = 6.28318530717959;

// Seeded random: integer hashes, exact on every GPU.
uint rl_hash(uint x) {
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return x;
}
uint rl_hash(uvec2 v) { return rl_hash(v.x ^ rl_hash(v.y)); }
uint rl_hash(uvec3 v) { return rl_hash(v.x ^ rl_hash(v.y ^ rl_hash(v.z))); }
uint rl_hash(uvec4 v) { return rl_hash(v.x ^ rl_hash(v.y ^ rl_hash(v.z ^ rl_hash(v.w)))); }
float rl_unit(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
float rl_random01(uint seed, uint n) { return rl_unit(rl_hash(uvec2(n, seed))); }
// Random in [0, 1) for a pixel on this frame; 'stream' gives further independent values.
float rl_random(ivec2 pixel) { return rl_unit(rl_hash(uvec4(uvec2(pixel), uint(u_frame), u_seed))); }
float rl_random(ivec2 pixel, uint stream) {
  return rl_unit(rl_hash(uvec4(uvec2(pixel), uint(u_frame), u_seed ^ rl_hash(stream + 1u))));
}

// Value noise in [0, 1): random values on the integer lattice, quintic fade between them. Seeded
// by u_seed, not by the frame: animate it by moving p with u_time.
float rl_fade(float t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }
float rl_lattice(ivec2 c) { return rl_unit(rl_hash(uvec3(uvec2(c), u_seed))); }
float rl_lattice(ivec3 c) { return rl_unit(rl_hash(uvec4(uvec3(c), u_seed))); }
float rl_noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  ivec2 c = ivec2(i);
  float a = rl_lattice(c), b = rl_lattice(c + ivec2(1, 0));
  float d = rl_lattice(c + ivec2(0, 1)), e = rl_lattice(c + ivec2(1, 1));
  float u = rl_fade(f.x), v = rl_fade(f.y);
  return mix(mix(a, b, u), mix(d, e, u), v);
}
float rl_noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = p - i;
  ivec3 c = ivec3(i);
  float u = rl_fade(f.x), v = rl_fade(f.y), w = rl_fade(f.z);
  float z0 = mix(mix(rl_lattice(c), rl_lattice(c + ivec3(1, 0, 0)), u),
                 mix(rl_lattice(c + ivec3(0, 1, 0)), rl_lattice(c + ivec3(1, 1, 0)), u), v);
  float z1 = mix(mix(rl_lattice(c + ivec3(0, 0, 1)), rl_lattice(c + ivec3(1, 0, 1)), u),
                 mix(rl_lattice(c + ivec3(0, 1, 1)), rl_lattice(c + ivec3(1, 1, 1)), u), v);
  return mix(z0, z1, w);
}
// Fractal sum of 1 to 8 octaves (each twice the frequency, half the weight), scaled back to [0, 1).
float rl_fbm(vec2 p, int octaves) {
  float sum = 0.0, weight = 0.5, total = 0.0;
  for (int k = 0; k < 8; k++) {
    if (k >= octaves) break;
    sum += weight * rl_noise(p + float(k) * 17.0);
    total += weight;
    p *= 2.0;
    weight *= 0.5;
  }
  return sum / max(total, 1e-6);
}

// Blur taps. 'dir' is one step in texture coordinates: vec2(1.0 / width, 0.0) for a horizontal
// pass. Binomial kernels, read with linear filtering so each fetch covers two texels.
vec4 rl_blur5(sampler2D tex, vec2 uv, vec2 dir) {  // 1 4 6 4 1 / 16, 3 fetches
  return texture(tex, uv) * 0.375
       + (texture(tex, uv + dir * 1.2) + texture(tex, uv - dir * 1.2)) * 0.3125;
}
vec4 rl_blur9(sampler2D tex, vec2 uv, vec2 dir) {  // 1 8 28 56 70 56 28 8 1 / 256, 5 fetches
  return texture(tex, uv) * 0.2734375
       + (texture(tex, uv + dir * 1.3333333) + texture(tex, uv - dir * 1.3333333)) * 0.328125
       + (texture(tex, uv + dir * 3.1111111) + texture(tex, uv - dir * 3.1111111)) * 0.03515625;
}
// The mean of the 4×4 texels around uv (4 fetches), for halving a picture's size: 'texel' is one
// texel of the source.
vec4 rl_box4(sampler2D tex, vec2 uv, vec2 texel) {
  return 0.25 * (texture(tex, uv + texel * vec2(-1.0, -1.0)) + texture(tex, uv + texel * vec2(1.0, -1.0))
               + texture(tex, uv + texel * vec2(-1.0, 1.0)) + texture(tex, uv + texel * vec2(1.0, 1.0)));
}

// Colour. Pictures are premultiplied and display-referred (sRGB-encoded) unless said otherwise.
vec4 rl_unpremultiply(vec4 c) { return c.a > 0.0 ? vec4(c.rgb / c.a, c.a) : vec4(0.0); }
vec4 rl_premultiply(vec4 c) { return vec4(c.rgb * c.a, c.a); }
float rl_srgbToLinear(float c) { return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
float rl_linearToSrgb(float c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
vec3 rl_srgbToLinear(vec3 c) { return vec3(rl_srgbToLinear(c.r), rl_srgbToLinear(c.g), rl_srgbToLinear(c.b)); }
vec3 rl_linearToSrgb(vec3 c) { return vec3(rl_linearToSrgb(c.r), rl_linearToSrgb(c.g), rl_linearToSrgb(c.b)); }
// Rec. 709 luma of display values.
float rl_luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// Hue, saturation, lightness, each in [0, 1].
vec3 rl_rgbToHsl(vec3 c) {
  float hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b));
  float l = 0.5 * (hi + lo), d = hi - lo;
  if (d <= 0.0) return vec3(0.0, 0.0, l);
  float s = d / (1.0 - abs(2.0 * l - 1.0));
  float h = hi == c.r ? mod((c.g - c.b) / d, 6.0) : hi == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  return vec3(h / 6.0, s, l);
}
vec3 rl_hslToRgb(vec3 hsl) {
  vec3 k = mod(vec3(0.0, 8.0, 4.0) + hsl.x * 12.0, 12.0);
  float a = hsl.y * min(hsl.z, 1.0 - hsl.z);
  return hsl.z - a * clamp(min(k - 3.0, 9.0 - k), -1.0, 1.0);
}
// Rec. 709 Y'CbCr, full range: Y in [0, 1], Cb and Cr in [-0.5, 0.5].
vec3 rl_rgbToYcbcr(vec3 c) {
  float y = rl_luma(c);
  return vec3(y, (c.b - y) / 1.8556, (c.r - y) / 1.5748);
}
vec3 rl_ycbcrToRgb(vec3 v) {
  float r = v.x + 1.5748 * v.z;
  float b = v.x + 1.8556 * v.y;
  float g = (v.x - 0.2126 * r - 0.0722 * b) / 0.7152;
  return vec3(r, g, b);
}
float rl_aspect() { return u_resolution.x / u_resolution.y; }
// ---- end of prelude ----
`;

/** Every name the prelude defines (functions and constants). Pack shaders may not define them. */
export const PRELUDE_NAMES: readonly string[] = [
  ...new Set([...PRELUDE.matchAll(/\b(rl_[A-Za-z0-9_]+)\s*(?:\(|=)/g)].map((m) => m[1] ?? "")),
];

// ---- CPU mirrors ----

/** `rl_hash` on one 32-bit word. */
export function hash32(x: number): number {
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

/** `rl_hash` on a vector: words are folded right to left. Words are taken as 32-bit (negatives wrap). */
export function hashWords(...words: number[]): number {
  let h = hash32((words[words.length - 1] ?? 0) >>> 0);
  for (let i = words.length - 2; i >= 0; i--) h = hash32(((words[i] ?? 0) >>> 0) ^ h);
  return h;
}

/** `rl_unit`: the top 24 bits of a hash as a number in [0, 1). */
export function unit(h: number): number {
  return (h >>> 8) / 16777216;
}

/** `rl_random01(seed, n)`, and so `u_random` for frame n. */
export function random01(seed: number, n: number): number {
  return unit(hashWords(n, seed));
}

/** `rl_random(ivec2(x, y))` on frame `frame` with seed `seed`. */
export function randomAt(
  x: number,
  y: number,
  frame: number,
  seed: number,
  stream?: number,
): number {
  const s = stream === undefined ? seed >>> 0 : ((seed >>> 0) ^ hash32((stream + 1) >>> 0)) >>> 0;
  return unit(hashWords(x, y, frame, s));
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}
function mix(a: number, b: number, t: number): number {
  return a * (1 - t) + b * t;
}

/** `rl_noise(vec2(x, y))` with seed `seed` (computed in doubles; the GPU agrees to float precision). */
export function noise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const l = (dx: number, dy: number) => unit(hashWords(ix + dx, iy + dy, seed));
  const u = fade(x - ix);
  const v = fade(y - iy);
  return mix(mix(l(0, 0), l(1, 0), u), mix(l(0, 1), l(1, 1), u), v);
}

/** `rl_noise(vec3(x, y, z))` with seed `seed`. */
export function noise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const l = (dx: number, dy: number, dz: number) =>
    unit(hashWords(ix + dx, iy + dy, iz + dz, seed));
  const u = fade(x - ix);
  const v = fade(y - iy);
  const w = fade(z - iz);
  const z0 = mix(mix(l(0, 0, 0), l(1, 0, 0), u), mix(l(0, 1, 0), l(1, 1, 0), u), v);
  const z1 = mix(mix(l(0, 0, 1), l(1, 0, 1), u), mix(l(0, 1, 1), l(1, 1, 1), u), v);
  return mix(z0, z1, w);
}

/** `rl_fbm(vec2(x, y), octaves)` with seed `seed`. */
export function fbm2(x: number, y: number, octaves: number, seed: number): number {
  let sum = 0;
  let weight = 0.5;
  let total = 0;
  for (let k = 0; k < Math.min(octaves, 8); k++) {
    sum += weight * noise2(x + k * 17, y + k * 17, seed);
    total += weight;
    x *= 2;
    y *= 2;
    weight *= 0.5;
  }
  return sum / Math.max(total, 1e-6);
}

/** The taps of `rl_blur5` and `rl_blur9`: offsets in steps and weights (each offset is used ±). */
export const BLUR5_TAPS = [
  { offset: 0, weight: 0.375 },
  { offset: 1.2, weight: 0.3125 },
] as const;
export const BLUR9_TAPS = [
  { offset: 0, weight: 0.2734375 },
  { offset: 1.3333333, weight: 0.328125 },
  { offset: 3.1111111, weight: 0.03515625 },
] as const;

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

export type Rgb = [number, number, number];

export function luma([r, g, b]: Rgb): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function rgbToHsl([r, g, b]: Rgb): Rgb {
  const hi = Math.max(r, g, b);
  const lo = Math.min(r, g, b);
  const l = 0.5 * (hi + lo);
  const d = hi - lo;
  if (d <= 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const mod6 = (x: number) => x - 6 * Math.floor(x / 6);
  const h = hi === r ? mod6((g - b) / d) : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb([h, s, l]: Rgb): Rgb {
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h * 12) % 12;
    return l - a * Math.min(Math.max(Math.min(k - 3, 9 - k), -1), 1);
  };
  return [channel(0), channel(8), channel(4)];
}

export function rgbToYcbcr(c: Rgb): Rgb {
  const y = luma(c);
  return [y, (c[2] - y) / 1.8556, (c[0] - y) / 1.5748];
}

export function ycbcrToRgb([y, cb, cr]: Rgb): Rgb {
  const r = y + 1.5748 * cr;
  const b = y + 1.8556 * cb;
  return [r, (y - 0.2126 * r - 0.0722 * b) / 0.7152, b];
}
