// Dust and scratches: dark specks on a grid of cells and, on some film frames, a thin bright
// vertical scratch. The pattern changes once per film frame (filmRate a second).

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  uint film = uint(floor(u_time * p_filmRate));
  vec2 g = v_uv * vec2(rl_aspect(), 1.0) * 40.0;
  uvec2 cell = uvec2(floor(g));
  float speck = step(0.995 - p_amount * 0.006, rl_unit(rl_hash(uvec4(cell, film, u_seed)))) *
    smoothstep(0.35, 0.0, length(fract(g) - 0.5));
  float x = rl_random01(u_seed, film * 3u + 1u);
  float on = step(0.55, rl_random01(u_seed, film * 3u + 2u));
  float scratch = on * smoothstep(0.0012, 0.0, abs(v_uv.x - x)) *
    (0.5 + 0.5 * rl_noise(vec2(v_uv.y * 30.0, float(film))));
  vec3 rgb = mix(s.rgb, vec3(0.05), speck * 0.85 * p_amount);
  rgb += vec3(0.9, 0.85, 0.75) * scratch * 0.35 * p_amount;
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
