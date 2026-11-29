// RGB glitch. Time is cut into windows of 1 / rate seconds; each window has a 65% chance of one
// burst of a random length. During a burst, bands of lines tear sideways, blocks break up
// (inverted, posterised or with their channels swapped) and the colour channels split further.
// The pattern changes 20 times a second. Every random choice is the prelude's seeded random of a
// window or a tick, so a frame is the same however it is reached.

float chance(uint stream, uint n) { return rl_unit(rl_hash(uvec3(n, stream, u_seed))); }

void main() {
  float t = u_time;
  float window = floor(t * p_rate);
  uint w = uint(window);
  float local = t * p_rate - window;
  bool inBurstWindow = chance(1u, w) < 0.65;
  float len = 0.15 + 0.45 * chance(2u, w);
  float start = chance(3u, w) * (1.0 - len);
  uint tick = uint(floor(t * 20.0));
  float burst = inBurstWindow && local >= start && local < start + len
    ? p_intensity * (0.5 + 0.5 * chance(4u, tick))
    : 0.0;

  // Shake and zoom.
  vec2 offset = (vec2(chance(5u, tick), chance(6u, tick)) - 0.5) * 0.03 * p_shake * (0.3 + burst * 2.0);
  float zoom = 1.0 + p_shake * (0.02 + 0.1 * burst);
  vec2 uv = (v_uv - 0.5) / zoom + 0.5 + offset;

  // Torn bands of lines.
  float bands = mix(6.0, 48.0, chance(7u, tick));
  uint band = uint(floor(clamp(uv.y, 0.0, 1.0) * bands));
  float torn = step(1.0 - 0.45 * burst, rl_unit(rl_hash(uvec4(band, tick, 8u, u_seed))));
  uv.x += (rl_unit(rl_hash(uvec4(band, tick, 9u, u_seed))) - 0.5) * 0.18 * burst * torn;

  // Broken blocks.
  vec2 grid = vec2(floor(mix(8.0, 24.0, chance(10u, tick))), floor(mix(5.0, 14.0, chance(11u, tick))));
  uvec2 block = uvec2(floor(clamp(uv, 0.0, 1.0) * grid));
  uint h = rl_hash(uvec4(block, tick, u_seed));
  bool broken = rl_unit(h) < 0.07 * burst;
  if (broken) uv += (vec2(rl_unit(rl_hash(h + 1u)), rl_unit(rl_hash(h + 2u))) - 0.5) * 0.15;
  uv = clamp(uv, vec2(0.001), vec2(0.999));

  // Channel split.
  float amount = p_split * (0.004 + 0.022 * burst);
  vec2 dir = vec2(amount, 0.0);
  if (p_direction == 1) dir = (v_uv - 0.5) * vec2(1.0, 1.0 / rl_aspect()) * amount * 3.0;
  else if (p_direction == 2) dir = (vec2(chance(12u, tick), chance(13u, tick)) - 0.5) * 2.0 * amount;
  vec4 a = texture(u_source, uv + dir);
  vec4 b = texture(u_source, uv);
  vec4 c = texture(u_source, uv - dir);
  float alpha = max(b.a, max(a.a, c.a));
  vec3 rgb = alpha > 0.0 ? vec3(a.r, b.g, c.b) / alpha : vec3(0.0);

  if (broken) {
    float k = rl_unit(rl_hash(h + 3u));
    if (k < 0.33) rgb = 1.0 - rgb;
    else if (k < 0.66) rgb = floor(rgb * 3.0) / 3.0;
    else rgb = rgb.gbr;
  }

  // Scanlines and a rolling bright line.
  float line = 0.5 + 0.5 * sin(v_uv.y * u_resolution.y * 0.5 * rl_PI);
  rgb *= 1.0 - p_scanlines * 0.35 * line;
  rgb += p_scanlines * 0.12 * smoothstep(0.02, 0.0, abs(fract(v_uv.y - t * 0.35) - 0.5));

  // Digital noise, stronger during bursts.
  rgb += (rl_random(ivec2(gl_FragCoord.xy)) - 0.5) * p_noise * (0.12 + 0.35 * burst);

  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), alpha));
}
