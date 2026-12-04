// Grain as on http://cdn.example.net/grain-demo (a test pack: external URLs are refused).
void main() {
  vec4 src = texture(u_source, v_uv);
  float n = rl_random(ivec2(gl_FragCoord.xy)) - 0.5;
  o_color = vec4(src.rgb + n * 0.1 * p_intensity * src.a, src.a);
}
