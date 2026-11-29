// Pass 1: a sideways blur of the picture into the half-size "blur" target.
// u_bleed (from the uniforms) is how many pixels apart the blur's taps are.
void main() {
  vec2 dir = vec2(u_bleed / u_resolution.x, 0.0);
  o_color = rl_blur9(u_source, v_uv, dir);
}
