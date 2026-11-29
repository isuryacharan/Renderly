// Dip to colour: the first half fades the outgoing clip to the colour, the second fades the
// incoming clip up from it. It sits on the cut: before the cut it only reads the outgoing clip,
// after it only the incoming one, so it needs no handles.
void main() {
  vec4 a = texture(u_from, v_uv);
  vec4 b = texture(u_to, v_uv);
  if (u_progress <= 0.0) { o_color = a; return; }
  if (u_progress >= 1.0) { o_color = b; return; }
  vec4 c = vec4(p_color.rgb, 1.0);
  o_color = u_progress < 0.5 ? mix(a, c, u_progress * 2.0) : mix(c, b, u_progress * 2.0 - 1.0);
}
