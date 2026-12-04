// The outgoing clip where cells have not left, the incoming one where they have landed, a dim mix
// in between.
uniform vec2 uGrid;

void main() {
  vec2 cell = (floor(v_uv * uGrid) + 0.5) / uGrid;
  float lt = (u_progress - releaseAt(cell)) / FLIGHT;
  vec4 a = texture(u_from, v_uv);
  vec4 b = texture(u_to, v_uv);
  vec3 col = lt <= 0.0 ? a.rgb : (lt >= 1.0 ? b.rgb : mix(a.rgb, b.rgb, lt) * 0.12);
  float alpha = lt <= 0.0 ? a.a : (lt >= 1.0 ? b.a : mix(a.a, b.a, lt));
  o_color = vec4(col, alpha);
}
