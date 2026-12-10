// When each tile lifts off: a noisy gust from the left. FLIGHT is the share of the transition one
// feather spends in the air, so the last one leaves the frame by the end.
uniform float uAspect;
const float FLIGHT = 0.5;
float releaseAt(vec2 cell) {
  float n = snoise(vec3(cell * vec2(uAspect, 1.0) * 3.0, 4.2)) * 0.5 + 0.5;
  return clamp(cell.x * 0.6 + n * 0.4, 0.0, 1.0) * (1.0 - FLIGHT);
}
