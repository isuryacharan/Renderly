// Copies of the people either side of them, the furthest drawn first, then the people themselves.
// Each copy is the same frame moved and scaled about the bottom edge, so feet stay on the ground.

void main() {
  vec4 s = texture(u_source, v_uv);
  vec4 picture = s;
  int count = int(p_count + 0.5);
  for (int i = 8; i >= 1; i--) {
    if (i > count) continue;
    float row = float((i + 1) / 2);
    float side = i % 2 == 1 ? 1.0 : -1.0;
    float size = pow(p_scale, row);
    vec2 uv = vec2((v_uv.x - 0.5 - side * row * p_spread) / size + 0.5, v_uv.y / size);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y > 1.0) continue;
    vec4 copy = textureLod(u_source, uv, 0.0);
    copy.rgb = mix(copy.rgb, p_color.rgb * rl_luma(copy.rgb) * 1.4, p_tintAmount);
    float there = textureLod(u_personMask, uv, 0.0).r * pow(1.0 - 0.8 * p_fade, row - 1.0) *
      (1.0 - 0.3 * p_fade);
    picture = mix(picture, copy, there);
  }
  o_color = clamp(mix(picture, s, texture(u_personMask, v_uv).r), 0.0, 1.0);
}
