// My generator: soft stripes of two colours that move across the frame.
//
// A generator has no source picture: it makes one. The host writes every declaration above this
// file (docs/packs/format.md, "Shaders"), so this file holds only functions, constants and
// main(). What it can read here:
//   v_uv                  texture coordinates, origin bottom-left
//   o_color               the result; set it in main(), premultiplied (it may be see-through)
//   p_color, p_secondaryColor, p_count, p_speed   the parameters
//   u_shift               the shaped uniform from generator.json: time * speed
//   u_time, u_frame, u_resolution, u_seed, u_random, and the rl_ helpers of the prelude
//
// The seek rule: the result may depend only on the parameters, u_time / u_frame and u_seed. No
// state between frames, no wall-clock time; for randomness use rl_random or rl_noise.

void main() {
  float wave = 0.5 + 0.5 * sin((v_uv.x * p_count - u_shift) * rl_TAU);
  float w = smoothstep(0.3, 0.7, wave);
  o_color = mix(rl_premultiply(p_color), rl_premultiply(p_secondaryColor), w);
}
