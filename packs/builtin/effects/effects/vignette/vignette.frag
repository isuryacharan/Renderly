// Vignette: d is 0 at the centre of the frame and 1 in its corners (measured with square pixels);
// the colour takes over from `inner` outwards, by `amount`. The engine's CPU reference has a copy.

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec2 aspect = vec2(rl_aspect(), 1.0);
  float d = length((v_uv - 0.5) * aspect) / length(0.5 * aspect);
  float inner = mix(0.75, 0.05, p_softness);
  float w = p_amount * smoothstep(inner, 1.0, d);
  vec3 rgb = mix(s.rgb, p_color.rgb, w);
  o_color = rl_premultiply(vec4(rgb, s.a));
}
