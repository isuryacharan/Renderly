// The release schedule both the background and the particles read. FLIGHT is the share of the
// transition one particle spends in the air.
uniform float uAspect;
const float FLIGHT = 0.42;
float releaseAt(vec2 cell) {
  float n = snoise(vec3(cell * vec2(uAspect, 1.0) * 2.5, 1.7)) * 0.5 + 0.5;
  return clamp(cell.x * 0.55 + n * 0.45, 0.0, 1.0) * (1.0 - FLIGHT);
}
