// Cyberpunk: a look on display values, mixed with the picture by its intensity. The engine's CPU
// reference (golden frames) has a copy of this formula.

vec3 saturate(vec3 c, float s) { return mix(vec3(rl_luma(c)), c, s); }

vec3 look(vec3 c) {
  float l = rl_luma(c);
  c = mix(c * vec3(0.4, 0.9, 1.2), c * vec3(1.3, 0.6, 1.25), smoothstep(0.2, 0.8, l));
  c = saturate(c, 1.35);
  return c;
}

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 rgb = mix(s.rgb, look(max(s.rgb, 0.0)), p_intensity);
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
