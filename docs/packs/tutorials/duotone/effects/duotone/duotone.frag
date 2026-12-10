// Duotone: the picture's brightness picks a colour between p_color (dark) and
// p_secondaryColor (bright). u_amount mixes the result over the original picture.
void main() {
  vec4 src = rl_unpremultiply(texture(u_source, v_uv));
  float luma = rl_luma(src.rgb);
  vec3 toned = mix(p_color.rgb, p_secondaryColor.rgb, luma);
  o_color = rl_premultiply(vec4(mix(src.rgb, toned, u_amount), src.a));
}
