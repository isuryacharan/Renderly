// The outgoing clip where its tile has not lifted yet; the incoming clip where it has, in a
// shadow that fades as the feather flies off.
uniform vec2 uGrid;

void main() {
  vec2 cell = (floor(v_uv * uGrid) + 0.5) / uGrid;
  float age = (u_progress - releaseAt(cell)) / FLIGHT;
  vec4 a = texture(u_from, v_uv);
  vec4 b = texture(u_to, v_uv);
  b.rgb *= mix(0.6, 1.0, smoothstep(0.0, 0.3, age));
  o_color = age <= 0.0 ? a : b;
}
