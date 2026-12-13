// Paper: a height field of fibres and pulp, lit from the top left. It does not move.

// How high the paper stands at p (frame heights).
float height(vec2 p) {
  float h = 0.5 * rl_fbm(p * 60.0, 3);
  // Fibres: noise stretched along three directions.
  for (int k = 0; k < 3; k++) {
    float a = 0.4 + float(k) * 1.1;
    vec2 along = vec2(cos(a), sin(a));
    vec2 q = vec2(dot(p, along), dot(p, vec2(-along.y, along.x)));
    h += 0.25 * rl_noise(q * vec2(9.0, 110.0) + float(k) * 31.0);
  }
  return h;
}

void main() {
  vec2 p = (v_uv - 0.5) * vec2(rl_aspect(), 1.0) / p_scale;
  float slope = height(p) - height(p + vec2(-0.003, 0.003));
  float pulp = rl_fbm(p * 3.0 + 50.0, 4) - 0.5;
  float light = 1.0 + p_amount * (0.45 * slope + 0.18 * pulp);
  o_color = vec4(clamp(p_color.rgb * light, 0.0, 1.0), 1.0);
}
