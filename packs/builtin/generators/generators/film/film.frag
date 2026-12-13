// Film: marks on clear film, changing 24 times a second whatever the sequence's frame rate.
// Every mark is drawn over the ones before it, premultiplied: black or white at some opacity.

// Independent random numbers in [0, 1): 'what' names the mark, 'tick' the film frame.
float pick(uint what, uint tick) { return rl_unit(rl_hash(uvec3(what, tick, u_seed))); }

vec4 over(vec4 below, float white, float alpha) {
  return vec4(vec3(white * alpha), alpha) + below * (1.0 - alpha);
}

void main() {
  uint tick = uint(u_tick);
  float aspect = rl_aspect();
  vec2 p = v_uv * vec2(aspect, 1.0);  // frame heights, from the bottom left

  // Flicker: the whole frame a little lighter or darker.
  float f = pick(1u, tick) - 0.5;
  vec4 c = over(vec4(0.0), step(0.0, f), abs(f) * 0.3 * p_flicker);

  // Grain: cells of a 540th of the frame's height, more or less.
  ivec2 cell = ivec2(floor(p * (540.0 / p_size)));
  float g = rl_unit(rl_hash(uvec4(uvec2(cell), tick, u_seed ^ 0x9e3779b9u))) - 0.5;
  c = over(c, step(0.0, g), abs(g) * 0.7 * p_grain);

  // Scratches: up to four thin upright lines, each kept for half a second.
  for (uint k = 0u; k < 4u; k++) {
    uint life = (tick + k * 3u) / 12u;
    if (pick(20u + k, life) >= p_scratches) continue;
    float x = pick(30u + k, life) * aspect + (pick(40u + k, tick) - 0.5) * 0.004;
    float line = 1.0 - smoothstep(0.0006, 0.0026, abs(p.x - x));
    c = over(c, step(0.4, pick(50u + k, life)), line * 0.5);
  }

  // Dust: up to ten specks, new on every film frame.
  for (uint k = 0u; k < 10u; k++) {
    if (pick(100u + k, tick) >= p_dust * 0.6) continue;
    vec2 at = vec2(pick(120u + k, tick) * aspect, pick(140u + k, tick));
    float radius = mix(0.002, 0.009, pow(pick(160u + k, tick), 3.0));
    float edge = length((p - at) * vec2(1.0, 1.0 + pick(180u + k, tick)));
    float speck = 1.0 - smoothstep(radius * 0.5, radius + 0.002, edge);
    c = over(c, step(0.5, pick(200u + k, tick)), speck * 0.85);
  }
  o_color = c;
}
