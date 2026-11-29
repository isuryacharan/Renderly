// Colour isolation (hue mode): a soft window around the kept colour's hue, open only for colours
// saturated and bright enough. Inside it the colour stays (boosted); outside it the picture goes
// to black and white with its own contrast and brightness. The engine's CPU reference (golden
// frames) has a copy of this formula.

// Hue, saturation and value, each 0 to 1.
vec3 hsv(vec3 c) {
  float hi = max(c.r, max(c.g, c.b));
  float lo = min(c.r, min(c.g, c.b));
  float d = hi - lo;
  float h = 0.0;
  if (d > 0.0) {
    if (hi == c.r) h = mod((c.g - c.b) / d, 6.0);
    else if (hi == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
  }
  return vec3(h / 6.0, hi > 0.0 ? d / hi : 0.0, hi);
}

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 c = clamp(s.rgb, 0.0, 1.0);
  vec3 p = hsv(c);
  float hue = hsv(p_color.rgb).x;
  float dh = abs(fract(p.x - hue + 0.5) - 0.5) * 360.0;
  float keep = (1.0 - smoothstep(p_hueRange, p_hueRange + p_softness + 0.001, dh)) *
    smoothstep(p_minSaturation * 0.6, p_minSaturation + 0.001, p.y) *
    smoothstep(0.04, 0.12, p.z);
  float g = clamp((rl_luma(c) - 0.5) * p_contrast + 0.5, 0.0, 1.0) * p_brightness;
  vec3 rest = mix(vec3(g), c * p_brightness, p_backgroundColour);
  vec3 kept = max(mix(vec3(rl_luma(c)), c, p_boost), 0.0);
  vec3 rgb = mix(rest, kept, keep);
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
