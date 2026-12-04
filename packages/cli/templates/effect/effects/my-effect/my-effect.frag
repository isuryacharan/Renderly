// My effect: tints the picture towards a colour, keeping its brightness.
//
// The host writes every declaration above this file (docs/packs/format.md, "Shaders"), so this
// file holds only functions, constants and main(). What it can read here:
//   u_source      the clip's picture: premultiplied, display (sRGB-encoded) values
//   v_uv          texture coordinates, origin bottom-left
//   o_color       the result; set it in main()
//   p_intensity   the "intensity" parameter (a float, 0 to 1)
//   p_color       the "color" parameter (a vec4, straight RGBA, alpha 1)
//   u_amount      the shaped uniform from effect.json: smoothstep(0, 1, intensity)
//   u_time, u_frame, u_resolution, u_seed, and the rl_ helpers of the prelude
//
// The seek rule: the result may depend only on the picture, the parameters and u_time / u_frame.
// No state between frames, no wall-clock time; for randomness use rl_random or rl_noise.
// To animate, move things with u_time (seconds since the clip started), for example:
//   float pulse = 0.5 + 0.5 * sin(u_time * rl_TAU);

void main() {
  // Colour maths works on straight colour: undo the premultiplication first.
  vec4 src = rl_unpremultiply(texture(u_source, v_uv));

  // Keep each pixel's brightness, take the hue from the chosen colour.
  float luma = rl_luma(src.rgb);
  vec3 tinted = p_color.rgb * (luma / max(rl_luma(p_color.rgb), 1e-3));
  vec3 rgb = mix(src.rgb, clamp(tinted, 0.0, 1.0), u_amount);

  // Premultiply again on the way out (transparent pixels stay transparent).
  o_color = rl_premultiply(vec4(rgb, src.a));
}
