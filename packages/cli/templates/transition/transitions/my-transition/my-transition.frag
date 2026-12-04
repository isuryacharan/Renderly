// My transition: the incoming clip appears through soft blotches of noise.
//
// The host writes every declaration above this file (docs/packs/format.md, "Shaders"). What it
// can read here:
//   u_from, u_to   the outgoing and incoming pictures (premultiplied, display values)
//   u_progress     0 at the start, 1 at the end, after the easing in transition.json
//   v_uv, o_color  texture coordinates (origin bottom-left) and the result
//   p_softness, p_scale   the parameters; u_soft the shaped uniform from transition.json
//   u_time, u_frame, u_resolution, u_seed, and the rl_ helpers of the prelude
//
// Two rules a transition must keep (the registry checks both):
// - at progress 0 the result is exactly the outgoing picture, at 1 exactly the incoming one;
// - it is a pure function of the pictures, the parameters and time: no state between frames.

void main() {
  // Noise in [0, 1), the same pattern on every frame (seeded by the clip, not by the clock).
  vec2 p = v_uv * vec2(rl_aspect(), 1.0) * p_scale;
  float n = rl_noise(p);

  // A threshold that sweeps past every noise value, with room for the soft edge at both ends.
  float edge = mix(-u_soft, 1.0 + u_soft, u_progress);
  float w = 1.0 - smoothstep(edge - u_soft, edge + u_soft, n);

  // Make the ends exact, whatever the arithmetic above does.
  if (u_progress <= 0.0) w = 0.0;
  if (u_progress >= 1.0) w = 1.0;

  o_color = mix(texture(u_from, v_uv), texture(u_to, v_uv), w);
}
