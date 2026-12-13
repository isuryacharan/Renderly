// Light rays: noise read along the direction from a point, so it is the same all along a beam.
// The result is light on nothing: see-through where there is no beam.

void main() {
  vec2 d = (v_uv - p_center) * vec2(rl_aspect(), 1.0);
  float r = length(d);
  vec2 dir = d / max(r, 1e-4);
  // Two layers of beams that move past each other. Reading the direction as a point on a circle
  // leaves no seam.
  float beams = 0.6 * rl_noise(vec3(dir * p_density + 40.0, u_drift))
              + 0.4 * rl_noise(vec3(dir * p_density * 2.3 + 80.0, u_drift * 1.7 + 9.0));
  beams = smoothstep(0.55 - u_edge, 0.55 + u_edge, beams);
  float fall = clamp(1.0 - r / p_length, 0.0, 1.0);
  float alpha = p_color.a * p_intensity * beams * fall * sqrt(fall);
  o_color = vec4(p_color.rgb * alpha, alpha);
}
