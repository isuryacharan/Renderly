// Noise: a fractal sum of value noise that moves through a third dimension with time, so the
// clouds change shape rather than slide. It blends two colours.

void main() {
  vec2 p = (v_uv - 0.5) * vec2(rl_aspect(), 1.0) * p_scale;
  int octaves = int(p_detail + 0.5);
  float sum = 0.0, weight = 0.5, total = 0.0, z = u_drift;
  for (int k = 0; k < 6; k++) {
    if (k >= octaves) break;
    sum += weight * rl_noise(vec3(p + float(k) * 17.0, z + float(k) * 5.0));
    total += weight;
    p *= 2.0;
    z *= 1.5;
    weight *= 0.5;
  }
  float n = clamp((sum / total - 0.5) * u_gain + 0.5, 0.0, 1.0);
  // Both colours premultiplied, so a see-through end does not darken the blend.
  o_color = mix(rl_premultiply(p_color), rl_premultiply(p_secondaryColor), n);
}
