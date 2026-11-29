// VHS tape: lines wobble and a tracking band rolls up the frame; colour bleeds sideways while
// brightness stays sharp; line noise and a faint line pattern on top.

void main() {
  vec2 uv = v_uv;
  float band = smoothstep(0.06, 0.0, abs(fract(uv.y * 0.7 + u_time * 0.13) - 0.5));
  uint tick = uint(floor(u_time * 30.0));
  uint row = uint(floor(uv.y * u_resolution.y));
  float jitter = rl_unit(rl_hash(uvec3(tick, row, u_seed))) - 0.3;
  uv.x += ((rl_noise(vec2(uv.y * 120.0, u_time * 25.0)) - 0.5) * 0.004 + band * 0.012 * jitter) *
    p_wobble * 2.0;

  vec4 s = rl_unpremultiply(texture(u_source, uv));
  vec3 c = s.rgb;
  vec3 cr = rl_unpremultiply(texture(u_source, uv + vec2(0.006, 0.0))).rgb;
  vec3 cb = rl_unpremultiply(texture(u_source, uv - vec2(0.004, 0.0))).rgb;
  vec3 mean = (c + cr + cb) / 3.0;
  vec3 chroma = mean - vec3(rl_luma(mean));
  vec3 tape = vec3(rl_luma(c)) + chroma * 1.25;
  tape = mix(tape, tape * vec3(1.05, 0.95, 1.08), 0.5);
  tape += (rl_random(ivec2(gl_FragCoord.xy)) - 0.5) * 0.06;
  tape *= 0.9 + 0.1 * sin(uv.y * u_resolution.y * 1.5);
  vec3 rgb = mix(c, tape, p_intensity);
  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
