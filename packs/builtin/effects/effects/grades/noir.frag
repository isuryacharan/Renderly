// Noir: a look on display values, mixed with the picture by its intensity. The engine's CPU
// reference (golden frames) has a copy of this formula.

vec3 look(vec3 c) {
  float l = smoothstep(0.05, 0.95, rl_luma(c));
  c = vec3(pow(l, 1.15));
  return c;
}

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 rgb = mix(s.rgb, look(max(s.rgb, 0.0)), p_intensity);
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
