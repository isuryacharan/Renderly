// Iris: a circle around p_center grows until it covers the frame. Distances are measured in
// frame heights, so the circle stays round on any frame shape.
void main() {
  vec2 scale = vec2(rl_aspect(), 1.0);
  float d = length((v_uv - p_center) * scale);
  // The farthest corner from the centre: the radius the circle must reach to cover the frame.
  vec2 far = max(p_center, 1.0 - p_center) * scale;
  float reach = length(far) + u_soft;
  float radius = u_progress * reach;
  float w = 1.0 - smoothstep(radius - u_soft, radius, d);
  // Exact ends: the outgoing picture at 0, the incoming one at 1.
  if (u_progress <= 0.0) w = 0.0;
  if (u_progress >= 1.0) w = 1.0;
  o_color = mix(texture(u_from, v_uv), texture(u_to, v_uv), w);
}
