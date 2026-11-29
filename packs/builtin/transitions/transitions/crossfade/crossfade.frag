// Crossfade: a straight mix of the two pictures (premultiplied, so letterboxed edges fade too).
void main() {
  vec4 a = texture(u_from, v_uv);
  vec4 b = texture(u_to, v_uv);
  if (u_progress <= 0.0) { o_color = a; return; }
  if (u_progress >= 1.0) { o_color = b; return; }
  o_color = mix(a, b, u_progress);
}
