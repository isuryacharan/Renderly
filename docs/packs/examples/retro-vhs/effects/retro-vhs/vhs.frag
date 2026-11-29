// Pass 2: sharp brightness from the source, blurred colour from pass 1, then wobble, line noise
// and a tint. Everything moves with u_time and u_frame, so any frame renders the same every time.
void main() {
  // A slow band rolls up the picture; inside it, and a little everywhere, lines shift sideways.
  float band = smoothstep(0.08, 0.0, abs(fract(v_uv.y * 0.5 + u_time * 0.1) - 0.5));
  float shift = (rl_noise(vec2(v_uv.y * 90.0, u_time * 20.0)) - 0.5) * u_wobble + band * 2.0 * u_wobble;
  vec2 uv = v_uv + vec2(shift, 0.0);

  vec4 sharp = rl_unpremultiply(texture(u_source, uv));
  vec4 soft = rl_unpremultiply(texture(t_blur, uv));
  vec3 luma = rl_rgbToYcbcr(sharp.rgb);
  vec3 chroma = rl_rgbToYcbcr(soft.rgb);
  vec3 ycc = vec3(luma.x, mix(luma.yz, chroma.yz * 1.2, p_intensity));
  vec3 rgb = rl_ycbcrToRgb(ycc);

  // Fresh noise each frame, the same on every render of that frame.
  rgb += (rl_random(ivec2(gl_FragCoord.xy)) - 0.5) * 0.08 * p_intensity;
  rgb *= 1.0 - 0.06 * p_intensity * (0.5 + 0.5 * sin(gl_FragCoord.y * 1.5));
  rgb *= mix(vec3(1.0), p_tint.rgb, p_intensity);

  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), sharp.a));
}
