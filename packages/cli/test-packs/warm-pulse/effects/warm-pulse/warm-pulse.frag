// Warm pulse: a warm tint whose strength follows u_time (a pure function of the clip's time).
void main() {
  vec4 src = rl_unpremultiply(texture(u_source, v_uv));
  float pulse = 0.6 + 0.4 * sin(u_time * rl_TAU);
  float luma = rl_luma(src.rgb);
  vec3 tinted = p_color.rgb * (luma / max(rl_luma(p_color.rgb), 1e-3));
  vec3 rgb = mix(src.rgb, clamp(tinted, 0.0, 1.0), p_intensity * pulse);
  o_color = rl_premultiply(vec4(rgb, src.a));
}
