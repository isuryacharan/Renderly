// Spin: the frame makes one full turn, eased in and out. A 40-tap rotational blur follows the
// angular velocity (the easing's derivative), so it peaks at the cut and vanishes at both ends.
// The picture is mirrored past its edges to fill the corners as it turns, and zooms in a little.
// It sits on the cut: the first half turns the outgoing clip, the second the incoming one.

float easeInOutCubic(float x) {
  return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) / 2.0;
}
float easeVelocity(float x) {
  return x < 0.5 ? 12.0 * x * x : 3.0 * pow(-2.0 * x + 2.0, 2.0);
}
vec2 mirrored(vec2 uv) {
  return 1.0 - abs(1.0 - mod(uv, 2.0));
}
vec2 turned(vec2 uv, float a) {
  vec2 q = (uv - 0.5) * vec2(rl_aspect(), 1.0);
  float s = sin(a), c = cos(a);
  q = mat2(c, -s, s, c) * q;
  return q / vec2(rl_aspect(), 1.0) + 0.5;
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float p = u_progress;
  float sense = p_direction == 0 ? 1.0 : -1.0;
  float angle = easeInOutCubic(p) * rl_TAU * sense;
  float arc = easeVelocity(p) * 0.22 * p_blur;
  float zoom = 1.0 + sin(rl_PI * p) * 0.3;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 40; i++) {
    float t = float(i) / 39.0 - 0.5;
    vec2 uv = turned(v_uv, -(angle + t * arc * sense));
    uv = mirrored((uv - 0.5) / zoom + 0.5);
    acc += p < 0.5 ? texture(u_from, uv) : texture(u_to, uv);
  }
  o_color = acc / 40.0;
}
