// Ghost trails (a test pack that breaks determinism): dark pixels are discarded, so they keep
// whatever the output picture held before this frame. A cold render and a render after playing
// differ, which the registry's determinism check must catch.
void main() {
  vec4 src = texture(u_source, v_uv);
  if (rl_luma(rl_unpremultiply(src).rgb) < p_threshold) discard;
  o_color = src;
}
