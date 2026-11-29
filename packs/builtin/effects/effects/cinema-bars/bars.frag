// Cinema bars: opaque bars above and below, leaving a band of the chosen width-to-height ratio.
// Whole rows of pixels are inside or outside, so the edge is sharp at any size.

void main() {
  float bar = max(0.0, (1.0 - rl_aspect() / u_ratio) * 0.5);
  float rows = floor(bar * u_resolution.y + 0.5);
  float y = gl_FragCoord.y;
  bool inBar = y < rows || y > u_resolution.y - rows;
  o_color = inBar ? vec4(p_color.rgb, 1.0) : texture(u_source, v_uv);
}
