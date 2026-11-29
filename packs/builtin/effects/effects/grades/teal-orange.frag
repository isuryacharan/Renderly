// Teal and orange: a look on display values, mixed with the picture by its intensity. The engine's CPU
// reference (golden frames) has a copy of this formula.

vec3 saturate(vec3 c, float s) { return mix(vec3(rl_luma(c)), c, s); }

vec3 look(vec3 c) {
  float l = rl_luma(c);
  vec3 shadows = vec3(0.0, 0.08, 0.1) * (1.0 - smoothstep(0.0, 0.5, l));
  vec3 highlights = vec3(0.1, 0.03, -0.06) * smoothstep(0.35, 1.0, l);
  c = saturate(c + shadows + highlights, 1.2);
  c = (c - 0.5) * 1.08 + 0.5;
  return c;
}

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 rgb = mix(s.rgb, look(max(s.rgb, 0.0)), p_intensity);
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
