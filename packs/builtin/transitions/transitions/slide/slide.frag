// Slide: both pictures move in p_direction (0 left, 1 right, 2 up, 3 down). The incoming clip
// enters from the opposite edge; with p_mode 0 (push) the outgoing clip moves out ahead of it,
// with 1 (cover) it stays put underneath.
vec2 directionOf(int i) {
  return i == 0 ? vec2(-1.0, 0.0) : i == 1 ? vec2(1.0, 0.0) : i == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0);
}

bool inside(vec2 q) {
  return all(greaterThanEqual(q, vec2(0.0))) && all(lessThanEqual(q, vec2(1.0)));
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  vec2 dir = directionOf(p_direction);
  vec2 qa = p_mode == 0 ? v_uv - dir * u_progress : v_uv;
  vec2 qb = v_uv + dir * (1.0 - u_progress);
  vec4 a = inside(qa) ? texture(u_from, qa) : vec4(0.0);
  vec4 b = inside(qb) ? texture(u_to, qb) : vec4(0.0);
  o_color = b + a * (1.0 - b.a);
}
