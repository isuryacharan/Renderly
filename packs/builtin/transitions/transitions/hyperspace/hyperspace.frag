// Hyperspace: a rectangular perspective tunnel. A point outside the receding frame lies on a wall
// at depth z = 1 / m, where m is 1 at the frame's edge and 0 at the vanishing point; the wall takes
// the colour of the frame's own border pixel in that direction, so the picture's edges stream past
// as light. On top: star streaks whose dashes stretch with the speed, depth fog, rings and a
// white-hot vanishing point. Frame sizes follow perspective (size = 1 / z): the outgoing clip
// accelerates away and the incoming one decelerates into place.

float chance(int a, int b) {
  return rl_unit(rl_hash(uvec3(uint(a), uint(b), u_seed)));
}

bool inFrame(vec2 d, float s) {
  vec2 q = abs(d) / vec2(rl_aspect() * 0.5, 0.5);
  return max(q.x, q.y) <= s;
}

vec4 borderColor(vec2 d, float toB) {
  vec2 q = d / vec2(rl_aspect(), 1.0);
  float m = max(abs(q.x), abs(q.y)) * 2.0;
  vec2 e = q / max(m, 1e-4) * 0.985 + 0.5;
  vec4 a = texture(u_from, e) + texture(u_from, mix(e, vec2(0.5), 0.04));
  vec4 b = texture(u_to, e) + texture(u_to, mix(e, vec2(0.5), 0.04));
  return mix(a, b, toB) * 0.5;
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float p = u_progress;
  float aspect = rl_aspect();
  vec2 d = (v_uv - 0.5) * vec2(aspect, 1.0);
  float speed = pow(sin(rl_PI * p), 2.0);
  float travel = 6.0 * (p - sin(rl_TAU * p) / rl_TAU);

  float xa = clamp(p / 0.45, 0.0, 1.0);
  float xb = clamp((p - 0.55) / 0.45, 0.0, 1.0);
  float sizeA = p < 0.45 ? 1.0 / (1.0 + 30.0 * pow(xa, 3.0)) : 0.0;
  float sizeB = p > 0.55 ? 1.0 / (1.0 + 30.0 * pow(1.0 - xb, 3.0)) : 0.0;

  // The tunnel.
  vec2 q = d / vec2(aspect, 1.0);
  float m = max(abs(q.x), abs(q.y)) * 2.0;
  float z = 1.0 / max(m, 1e-3);
  vec4 wall = rl_unpremultiply(borderColor(d, smoothstep(0.4, 0.6, p)));
  float fog = smoothstep(0.0, 0.6, m);
  float rings = 0.8 + 0.2 * sin(z * 1.4 - travel * 30.0);
  vec3 col = wall.rgb * fog * rings * (0.7 + speed * 0.8);
  float alpha = 1.0;

  // Star streaks: thin radial lanes with dashes that stretch with the speed.
  float angle = atan(d.y, d.x);
  int lane = int(floor(angle * 160.0));
  float on = step(0.9, chance(lane, 0));
  float dash = fract(z * 0.06 - travel * (1.0 + chance(lane, 3)) + chance(lane, 7));
  float len = 0.04 + speed * 0.6;
  float streak = on * smoothstep(0.0, 0.02, dash) * (1.0 - smoothstep(len * 0.5, len, dash));
  streak *= smoothstep(0.02, 0.25, m) * (1.0 - abs(fract(angle * 160.0) - 0.5) * 2.0);
  col += mix(p_color.rgb, vec3(1.0), speed) * streak * (0.6 + speed * 2.5);
  col += vec3(0.85, 0.9, 1.0) * exp(-length(d) * 7.0) * speed * 2.2;

  // The two frames.
  if (sizeA > 0.0 && inFrame(d, sizeA)) {
    vec4 a = rl_unpremultiply(texture(u_from, d / (sizeA * vec2(aspect, 1.0)) + 0.5));
    float k = smoothstep(0.75, 1.0, xa);
    col = mix(a.rgb, col, k);
    alpha = mix(a.a, 1.0, k);
  }
  if (sizeB > 0.0 && inFrame(d, sizeB)) {
    vec4 b = rl_unpremultiply(texture(u_to, d / (sizeB * vec2(aspect, 1.0)) + 0.5));
    float k = 1.0 - smoothstep(0.0, 0.25, xb);
    col = mix(b.rgb, col, k);
    alpha = mix(b.a, 1.0, k);
  }
  o_color = rl_premultiply(vec4(clamp(col, 0.0, 1.0), alpha));
}
