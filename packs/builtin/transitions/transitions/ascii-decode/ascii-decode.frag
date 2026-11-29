// ASCII Decode: the outgoing clip becomes a grid of text characters, each picked by the brightness
// of the picture at its cell and tinted with its colour. Mid-way the characters scramble into
// random glyphs with falling "rain" heads while the picture under them changes to the incoming
// clip, then the text resolves into the incoming clip. A diagonal sweep with a little jitter
// decides when each cell turns, so both ends are exact pictures.
//
// The glyphs are 5 x 6 bitmaps written as 30 bits (row by row from the top, the left pixel first),
// sorted by how much ink they have: a brightness ramp. Rain glyphs are random bit patterns.

const int RAMP = 15;
const uint GLYPHS[15] = uint[15](
  0x0u, 0x18cu, 0xf8000u, 0xc6018cu, 0x84f9080u, 0x22a22a20u, 0x1f07c00u, 0xe8c5c0u,
  0x33a22e60u, 0x1926cacdu, 0x15f57d40u, 0x23bad631u, 0x2aefbaa0u, 0x1d1bde0fu, 0x3fbaefffu
);

float chance(ivec2 cell, int n) {
  return rl_unit(rl_hash(uvec4(uvec2(cell), uint(n), u_seed)));
}

// 1 where the glyph has ink at `at` (0..1 across its cell, y up), 0 elsewhere.
float glyphAt(uint bits, vec2 at) {
  vec2 inner = (at - 0.5) / 0.84 + 0.5; // a margin between neighbours
  if (any(lessThan(inner, vec2(0.0))) || any(greaterThanEqual(inner, vec2(1.0)))) return 0.0;
  int col = int(inner.x * 5.0);
  int row = int((1.0 - inner.y) * 6.0);
  return float((bits >> uint(29 - (row * 5 + col))) & 1u);
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float p = u_progress;
  // Rows of characters: about 54 at the default size; characters are 0.6 as wide as tall.
  float rows = floor(54.0 / p_size);
  vec2 grid = vec2(floor(rows * rl_aspect() / 0.6), rows);
  ivec2 cell = ivec2(floor(v_uv * grid));
  vec2 inCell = fract(v_uv * grid);
  vec2 centre = (vec2(cell) + 0.5) / grid;
  float n = chance(cell, 0);

  // The diagonal sweep: picture to text, later text to picture.
  float delay = centre.x * 0.22 + (1.0 - centre.y) * 0.08 + n * 0.1;
  float s1 = smoothstep(0.0, 1.0, clamp((p - delay) / 0.12, 0.0, 1.0));
  float s2 = smoothstep(0.0, 1.0, clamp((p - 0.48 - delay) / 0.12, 0.0, 1.0));

  // What the text shows changes from one clip to the other in the middle.
  vec4 a = rl_unpremultiply(texture(u_from, centre));
  vec4 b = rl_unpremultiply(texture(u_to, centre));
  float change = smoothstep(0.3, 0.7, p + (n - 0.5) * 0.25);
  vec3 source = mix(a.rgb, b.rgb, change);
  float luma = rl_luma(source);

  int frame = int(floor(u_time * 20.0));
  float scramble = sin(rl_PI * p);
  uint bits = GLYPHS[min(RAMP - 1, int(clamp(luma * 1.15, 0.0, 0.999) * float(RAMP)))];
  if (chance(cell, frame * 2 + 1) < scramble * 0.4)
    bits = rl_hash(uvec3(uvec2(cell), uint(frame) ^ u_seed)) & 0x3fffffffu;
  float ink = glyphAt(bits, inCell);

  // Falling rain heads, one per column, each with its own speed and phase.
  float speed = 0.5 + chance(ivec2(cell.x, 0), 3) * 1.1;
  float head = fract(chance(ivec2(cell.x, 0), 7) - u_time * speed * 0.4);
  float dy = centre.y - head;
  float rain = dy >= 0.0 ? exp(-dy * 12.0) : 0.0;
  float headCell = 1.0 - step(1.0 / grid.y, abs(dy));

  vec3 tint = source * 2.4 + 0.06;
  tint = mix(tint, p_color.rgb * (luma * 2.0 + 0.2), scramble * 0.35);
  tint += p_color.rgb * rain * scramble * 0.9;
  tint += mix(p_color.rgb, vec3(1.0), 0.6) * headCell * scramble * 1.3;
  vec3 text = tint * ink;

  vec4 here = rl_unpremultiply(texture(u_from, v_uv));
  vec4 there = rl_unpremultiply(texture(u_to, v_uv));
  vec3 col = mix(here.rgb, text, s1);
  col = mix(col, there.rgb, s2);
  col += source * (s1 * (1.0 - s1) + s2 * (1.0 - s2)) * 1.2; // a flash as each cell turns
  float alpha = mix(mix(here.a, 1.0, s1), there.a, s2);
  o_color = rl_premultiply(vec4(clamp(col, 0.0, 1.0), alpha));
}
