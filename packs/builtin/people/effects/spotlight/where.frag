// Where the people are, in one texel: the middle of the mask (x, y), how far it spreads (z, in
// frame heights) and whether there is anybody (w). It depends on this frame's mask only, and the
// mean of a whole mask moves smoothly, so the light needs no memory of earlier frames.

void main() {
  o_color = vec4(0.0);
  if (gl_FragCoord.x > 1.0 || gl_FragCoord.y > 1.0) return;
  float sum = 0.0;
  vec2 mean = vec2(0.0);
  vec2 square = vec2(0.0);
  for (int y = 0; y < 36; y++)
    for (int x = 0; x < 64; x++) {
      vec2 uv = (vec2(float(x), float(y)) + 0.5) / vec2(64.0, 36.0);
      float m = texture(u_personMask, uv).r;
      sum += m;
      mean += m * uv;
      square += m * uv * uv;
    }
  if (sum < 1e-3) return;
  mean /= sum;
  vec2 deviation = sqrt(max(square / sum - mean * mean, 0.0)) * vec2(rl_aspect(), 1.0);
  o_color = vec4(mean, max(deviation.x, deviation.y), smoothstep(0.001, 0.01, sum / 2304.0));
}
