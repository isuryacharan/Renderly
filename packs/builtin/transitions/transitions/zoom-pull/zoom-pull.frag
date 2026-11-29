// Zoom Pull: the outgoing clip accelerates into a zoom with a 32-tap radial blur (red and blue
// pulled by slightly different amounts, a colour fringe), a flash and a centre glow hide the cut
// at the middle, and the incoming clip decelerates out of the same zoom. It sits on the cut: the
// first half reads only the outgoing clip, the second only the incoming one.

vec4 zoomBlur(sampler2D tex, vec2 uv, float strength) {
  vec2 d = uv - 0.5;
  vec4 acc = vec4(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float t = float(i) / 31.0;
    float w = 1.0 - t * 0.5;
    float r = texture(tex, 0.5 + d * (1.0 - strength * t * 1.06)).r;
    vec4 g = texture(tex, 0.5 + d * (1.0 - strength * t));
    float b = texture(tex, 0.5 + d * (1.0 - strength * t * 0.94)).b;
    acc += vec4(r, g.g, b, g.a) * w;
    total += w;
  }
  return acc / total;
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float p = u_progress;
  bool second = p >= 0.5;
  // 0 → 1 → 0: into the cut, then out of it.
  float k = second ? pow(1.0 - (p - 0.5) * 2.0, 3.0) : pow(p * 2.0, 3.0);
  float scale = 1.0 + k * 1.6 * p_intensity;
  vec2 uv = (v_uv - 0.5) / scale + 0.5;
  float blur = k * 0.55 * p_intensity;
  vec4 col = second ? zoomBlur(u_to, uv, blur) : zoomBlur(u_from, uv, blur);

  vec4 c = rl_unpremultiply(col);
  float flash = pow(k, 5.0) * p_intensity;
  float glow = exp(-length((v_uv - 0.5) * vec2(1.6, 1.0)) * 3.0);
  c.rgb = mix(c.rgb, vec3(1.0), flash * 0.4);
  c.rgb += vec3(1.0, 0.95, 0.9) * glow * flash * 0.8;
  o_color = rl_premultiply(vec4(clamp(c.rgb, 0.0, 1.0), c.a));
}
