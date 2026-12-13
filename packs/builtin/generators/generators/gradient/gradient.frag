// Gradient: where each pixel sits along the colours, 0 to 1, for three shapes.
//
// Lengths are in frame heights, so the round shape is round on a frame of any shape.

void main() {
  float aspect = rl_aspect();
  vec2 d = (v_uv - p_center) * vec2(aspect, 1.0);
  vec2 dir = vec2(cos(p_angle), -sin(p_angle));  // angles turn clockwise
  float t;
  if (p_mode == 0) {
    // Straight: from one edge of the frame to the other, measured along the direction.
    float span = abs(dir.x) * aspect + abs(dir.y);
    t = dot(d, dir) / (span * p_scale) + 0.5;
  } else if (p_mode == 1) {
    // Round: 1 reaches the corners of the frame when the centre is in the middle.
    t = length(d) / (0.5 * length(vec2(aspect, 1.0)) * p_scale);
  } else {
    // Angular: once round the centre, clockwise, starting at the angle.
    vec2 turned = vec2(dot(d, dir), dot(d, vec2(dir.y, -dir.x)));
    t = fract(atan(turned.y, turned.x) / rl_TAU + 1.0) / p_scale;
  }
  // The ramp is 256 texels wide: its ends are at the centres of the first and last.
  float x = clamp(t + p_offset, 0.0, 1.0);
  o_color = texture(p_gradient, vec2((x * 255.0 + 0.5) / 256.0, 0.5));
}
