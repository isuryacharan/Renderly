// FPS lag, its picture half. The holds are the app's: while a clip has this effect the engine
// shows the source frame at the start of each hold (engine `fps-lag.ts`), with the same hold
// numbers as here. Each new hold lands with a small jolt: an offset, a zoom and a turn from the
// seeded random of the hold's number.

void main() {
  uint hold = uint(floor(u_time * p_fps + 0.0001));
  // A double hold shows the hold before it again.
  if (hold > 0u && rl_random01(u_seed, hold * 13u + 5u) < p_stutter) hold -= 1u;
  float j = p_jolt;
  vec4 h = vec4(
    rl_random01(u_seed, hold * 4u + 1001u),
    rl_random01(u_seed, hold * 4u + 1002u),
    rl_random01(u_seed, hold * 4u + 1003u),
    rl_random01(u_seed, hold * 4u + 1004u));
  vec2 offset = (h.xy - 0.5) * 0.02 * j;
  float zoom = 1.0 + j * (0.015 + 0.04 * h.z);
  float turn = (h.w - 0.5) * 0.02 * j;
  vec2 aspect = vec2(rl_aspect(), 1.0);
  vec2 p = (v_uv - 0.5) * aspect;
  float c = cos(turn);
  float s = sin(turn);
  p = mat2(c, -s, s, c) * p / zoom;
  vec2 uv = clamp(p / aspect + 0.5 + offset, vec2(0.001), vec2(0.999));
  o_color = texture(u_source, uv);
}
