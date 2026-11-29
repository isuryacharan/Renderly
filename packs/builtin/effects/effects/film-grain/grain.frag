// Film grain: value noise at the grain's size plus a finer random part, both new every frame,
// weighted towards the mid-tones (film grain shows least in deep shadow and bright highlights).

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec2 pixel = gl_FragCoord.xy;
  vec2 drift = vec2(float(u_frame % 97) * 17.3, float(u_frame % 89) * 9.1);
  float n = rl_noise(pixel * 0.55 / p_size + drift) - 0.5;
  n += (rl_random(ivec2(floor(pixel / p_size))) - 0.5) * 0.6;
  float l = rl_luma(s.rgb);
  vec3 rgb = s.rgb + n * p_grain * 0.22 * (0.4 + 4.0 * l * (1.0 - l));
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
