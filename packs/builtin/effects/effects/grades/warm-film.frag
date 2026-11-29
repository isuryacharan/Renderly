// Warm film: a look on display values, mixed with the picture by its intensity. The engine's CPU
// reference (golden frames) has a copy of this formula.

vec3 look(vec3 c) {
  c = pow(c, vec3(0.95, 1.0, 1.08)) * vec3(1.06, 1.0, 0.9);
  c = c / (1.0 + c * 0.12) * 1.1 + vec3(0.03, 0.02, 0.0);
  return c;
}

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 rgb = mix(s.rgb, look(max(s.rgb, 0.0)), p_intensity);
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
