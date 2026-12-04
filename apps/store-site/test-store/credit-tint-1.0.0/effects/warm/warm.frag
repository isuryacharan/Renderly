void main() {
  vec4 c = texture(u_source, v_uv);
  o_color = vec4(mix(c.rgb, vec3(c.a, 0.0, 0.0), p_intensity * 0.5), c.a);
}
