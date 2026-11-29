// Light leaks: two soft blobs that drift along the edges, screen-blended over the picture.

vec3 screen(vec3 a, vec3 b) { return 1.0 - (1.0 - a) * (1.0 - b); }

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  float t = u_time * 0.25 * p_speed;
  float ts = u_time * p_speed;
  vec2 aspect = vec2(rl_aspect(), 1.0);
  vec2 p1 = vec2(-0.1 + 0.25 * sin(t * 0.7), 0.8 + 0.2 * sin(t));
  vec2 p2 = vec2(1.1 + 0.15 * sin(t * 1.3 + 2.0), 0.2 + 0.3 * cos(t * 0.8));
  float b1 = exp(-length((v_uv - p1) * aspect) * 2.4);
  float b2 = exp(-length((v_uv - p2) * aspect) * 2.8);
  float pulse = 0.6 + 0.4 * sin(ts * 0.9) * sin(ts * 0.37 + 1.0);
  vec3 leak = p_color.rgb * b1 + p_secondaryColor.rgb * b2;
  vec3 rgb = screen(s.rgb, clamp(leak * p_intensity * pulse, 0.0, 1.0));
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
