void main() {
  vec4 c = texture(u_source, v_uv);
  float k = clamp(p_intensity, 0.0, 1.0) * p_amount;
  o_color = vec4(mix(c.rgb, vec3(c.a, 0.5 * c.a, 0.0), k), c.a);
}
