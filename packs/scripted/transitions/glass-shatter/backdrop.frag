// The incoming clip settles from a slight zoom and brightens as the glass clears. The plane is 6%
// larger than the frame, so the camera shake never shows an edge.
in vec2 vUv;

void main() {
  float z = 1.0 + 0.08 * (1.0 - smoothstep(0.15, 1.0, u_progress));
  vec4 b = texture(u_to, (vUv - 0.5) * 1.06 / z + 0.5);
  o_color = vec4(b.rgb * mix(0.35, 1.0, smoothstep(0.15, 0.75, u_progress)), b.a);
}
