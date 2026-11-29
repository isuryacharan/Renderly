// A straight edge crosses the frame along p_angle (radians here; degrees in the inspector).
// At progress 0 the result is exactly the outgoing clip and at 1 exactly the incoming one.
void main() {
  vec2 dir = vec2(cos(p_angle), -sin(p_angle));
  vec2 p = (v_uv - 0.5) * vec2(rl_aspect(), 1.0);
  float extent = 0.5 * (abs(dir.x) * rl_aspect() + abs(dir.y));
  float d = dot(p, dir) / extent;                       // -1 to 1 across the frame
  float edge = mix(-1.0 - 2.0 * u_soft, 1.0 + 2.0 * u_soft, u_progress);
  float w = 1.0 - smoothstep(edge - u_soft, edge + u_soft, d);
  if (u_progress <= 0.0) w = 0.0;
  if (u_progress >= 1.0) w = 1.0;
  o_color = mix(texture(u_from, v_uv), texture(u_to, v_uv), w);
}
