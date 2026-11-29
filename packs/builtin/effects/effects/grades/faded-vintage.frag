// Faded vintage: a look on display values, mixed with the picture by its intensity. The engine's CPU
// reference (golden frames) has a copy of this formula.

vec3 saturate(vec3 c, float s) { return mix(vec3(rl_luma(c)), c, s); }

vec3 look(vec3 c) {
  c = saturate(c, 0.7) * vec3(1.05, 0.98, 0.85);
  c = mix(vec3(0.1, 0.08, 0.1), vec3(0.95, 0.92, 0.85), c);
  return c;
}

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 rgb = mix(s.rgb, look(max(s.rgb, 0.0)), p_intensity);
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
