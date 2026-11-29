// Wipe: an edge moves across the frame in p_direction (0 left, 1 right, 2 up, 3 down), with the
// incoming clip behind it. The edge starts and ends past the frame by its softness.
vec2 directionOf(int i) {
  return i == 0 ? vec2(-1.0, 0.0) : i == 1 ? vec2(1.0, 0.0) : i == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0);
}

void main() {
  vec4 a = texture(u_from, v_uv);
  vec4 b = texture(u_to, v_uv);
  if (u_progress <= 0.0) { o_color = a; return; }
  if (u_progress >= 1.0) { o_color = b; return; }
  vec2 dir = directionOf(p_direction);
  float d = dot(v_uv - 0.5, dir) + 0.5;       // 0 where the edge starts, 1 where it ends
  float s = max(p_softness * 0.25, 0.001);
  float edge = mix(-s, 1.0 + s, u_progress);
  float w = 1.0 - smoothstep(edge - s, edge + s, d);
  o_color = mix(a, b, w);
}
