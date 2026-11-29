// Digital Glitch: every 1/20 s of timeline time picks a new corruption. Thick rows shift sideways,
// thin lines jitter, the picture jumps vertically, blocks show the other clip or turn posterised
// or inverted, the channels split, a colour cast flickers, and scanlines and grain sit on top. The
// strength follows sin(progress), so both ends are clean; the cut happens at the middle, with a
// flicker between the clips around it. All randomness is the prelude's seeded hash.

// A random value in [0, 1) for three whole numbers (and this use's seed).
float chance(int a, int b, int c) {
  return rl_unit(rl_hash(uvec4(uint(a), uint(b), uint(c), u_seed)));
}

vec4 splitSample(sampler2D tex, vec2 uv, float s) {
  vec4 g = texture(tex, uv);
  return vec4(texture(tex, fract(uv + vec2(s, 0.0))).r, g.g, texture(tex, fract(uv - vec2(s, 0.0))).b, g.a);
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float p = u_progress;
  float k = pow(sin(rl_PI * p), 0.6) * p_intensity; // 0 at both ends
  int frame = int(floor(u_time * 20.0));

  // The cut: the outgoing clip before the middle, the incoming after, flickering near it.
  float useB = step(0.5, p);
  if (abs(p - 0.5) < 0.22 && chance(frame, 7, 0) < 0.35) useB = 1.0 - useB;

  // Thick slices shifted sideways, and thin jitter lines.
  float rows = 6.0 + floor(chance(frame, 1, 0) * 18.0);
  int row = int(floor(v_uv.y * rows));
  float shift = (chance(row, frame, 1) - 0.5) * 0.3 * k * step(1.0 - k * 0.7, chance(row, frame, 3));
  shift += (chance(int(floor(v_uv.y * 240.0)), frame, 2) - 0.5) * 0.012 * k;
  vec2 uv = vec2(v_uv.x + shift, v_uv.y);
  // A whole-frame vertical jump on some frames.
  uv.y += (chance(frame, 9, 0) - 0.5) * 0.08 * k * step(0.7, chance(frame, 4, 0));
  uv = fract(uv);

  // Blocks that show the other clip.
  float cells = 1.0 + floor(chance(frame, 2, 0) * 3.0);
  ivec2 block = ivec2(floor(v_uv * vec2(16.0, 9.0) * cells));
  float swap = step(1.0 - k * 0.14, chance(block.x, block.y, frame));
  float other = abs(useB - swap);

  float split = 0.035 * k * (0.4 + chance(frame, 5, 0));
  vec4 a = rl_unpremultiply(splitSample(u_from, uv, split));
  vec4 b = rl_unpremultiply(splitSample(u_to, uv, split));
  vec3 col = mix(a.rgb, b.rgb, other);
  float alpha = mix(a.a, b.a, other);

  // Posterised and inverted blocks, and a colour cast on some frames.
  col = mix(col, floor(col * 3.0) / 3.0, step(1.0 - k * 0.1, chance(block.x, block.y, frame + 11000)));
  col = mix(col, 1.0 - col, step(1.0 - k * 0.035, chance(block.x, block.y, frame + 22000)));
  vec3 colourCast = chance(frame, 13, 0) > 0.5 ? vec3(1.15, 0.8, 1.15) : vec3(0.8, 1.1, 1.15);
  col *= mix(vec3(1.0), colourCast, k * step(0.6, chance(frame, 12, 0)));

  // Scanlines every second output row, and grain.
  col *= 1.0 - k * 0.12 * step(1.0, mod(gl_FragCoord.y, 2.0));
  col += (rl_random(ivec2(gl_FragCoord.xy)) - 0.5) * 0.08 * k;
  o_color = rl_premultiply(vec4(clamp(col, 0.0, 1.0), alpha));
}
