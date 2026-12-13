// People keep their colour (boosted); the rest goes to black and white with its own contrast and
// brightness. Inverted, the people are the part without colour.

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 c = clamp(s.rgb, 0.0, 1.0);
  float keep = texture(u_personMask, v_uv).r;
  if (p_invert) keep = 1.0 - keep;
  float g = clamp((rl_luma(c) - 0.5) * p_contrast + 0.5, 0.0, 1.0) * p_brightness;
  vec3 rest = mix(vec3(g), c * p_brightness, p_backgroundColour);
  vec3 kept = max(mix(vec3(rl_luma(c)), c, p_boost), 0.0);
  o_color = rl_premultiply(vec4(clamp(mix(rest, kept, keep), 0.0, 1.0), s.a));
}
