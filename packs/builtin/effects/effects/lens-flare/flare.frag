// Lens flare: a procedural flare around a light at `position` (or sweeping across the top of the
// frame): a core glow, rays from the aperture's blades, an anamorphic streak, a halo ring with
// its colours spread apart, ghosts reflected through the centre of the lens, a haze that lifts
// the shadows near the light, and dirt on the lens that shows only where the flare lights it.

vec3 spectrum(float x) {
  return clamp(abs(fract(x + vec3(0.0, 0.333, 0.667)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
}

float hexagon(vec2 p, float r) {
  p = abs(p);
  float d = max(dot(p, normalize(vec2(1.0, 1.732))), p.x);
  return 1.0 - smoothstep(r * 0.9, r, d);
}

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 tint = vec3(1.0, 0.72, 0.42);
  vec3 streakTint = vec3(1.0, 0.55, 0.25);
  float streak = p_streak;
  if (p_lens == 1) {
    tint = vec3(0.85, 0.92, 1.0);
    streakTint = vec3(0.7, 0.85, 1.0);
  } else if (p_lens == 2) {
    tint = vec3(0.75, 0.85, 1.0);
    streakTint = vec3(0.25, 0.55, 1.0);
    streak *= 1.6;
  } else if (p_lens == 3) {
    tint = vec3(1.0, 0.95, 0.9);
    streakTint = vec3(0.9, 0.7, 1.0);
  }

  vec2 light = p_position;
  if (p_mode == 1)
    light = vec2(0.5 + 0.6 * sin(u_time * 0.45), 1.0 - (0.16 + 0.05 * cos(u_time * 0.7)));

  vec2 aspect = vec2(rl_aspect(), 1.0);
  vec2 p = (v_uv - 0.5) * aspect;
  vec2 l = (light - 0.5) * aspect;
  vec2 dv = p - l;
  float d = length(dv);
  vec3 f = vec3(0.0);

  // Core and glow.
  f += tint * (0.0018 / (d * d + 0.0009));
  f += tint * exp(-d * 9.0) * 0.6;
  // Rays from the aperture's blades.
  float angle = atan(dv.y, dv.x);
  float spikes = pow(abs(cos(angle * 3.0)), 60.0) + pow(abs(cos(angle * 3.0 + 1.0472)), 60.0) * 0.6;
  float fine = 0.5 + 0.5 * rl_noise(vec2(angle * 18.0 + 64.0, u_time * 0.6));
  f += tint * (spikes * 0.9 + fine * 0.25) * exp(-d * 5.0) * p_rays * 0.6;
  // Anamorphic streak.
  f += streakTint * exp(-abs(dv.y) * 220.0) * exp(-abs(dv.x) * 1.4) * streak * 1.2;
  f += streakTint * exp(-abs(dv.y) * 40.0) * exp(-abs(dv.x) * 3.0) * streak * 0.15;
  // Halo ring, its colours spread apart.
  float r = 0.42;
  vec3 ring = vec3(
    smoothstep(0.03, 0.0, abs(d - r)),
    smoothstep(0.03, 0.0, abs(d - r * 0.97)),
    smoothstep(0.03, 0.0, abs(d - r * 0.94)));
  f += ring * 0.22 * p_halo * (0.6 + 0.4 * rl_noise(vec2(angle * 6.0 + 64.0, 1.0)));
  // Ghosts reflected through the centre.
  for (int i = 0; i < 7; i++) {
    float fi = float(i);
    float k = -0.35 - fi * 0.28 + 0.12 * sin(fi * 2.3);
    vec2 gp = l * k;
    float size = 0.02 + 0.06 * rl_random01(7u, uint(i));
    vec3 gc = p_lens == 3
      ? spectrum(fi * 0.17 + 0.1)
      : mix(tint, vec3(0.4, 0.8, 1.0), rl_random01(11u, uint(i)));
    float dist = length(p - gp);
    float shape = i < 3 ? hexagon(p - gp, size) : smoothstep(size, size * 0.4, dist);
    float rim = i >= 3
      ? smoothstep(size, size * 0.85, dist) - smoothstep(size * 0.85, size * 0.7, dist)
      : 0.0;
    f += gc * (shape * 0.09 + rim * 0.12) * p_ghosts;
  }
  f += tint * 0.05 * p_ghosts * smoothstep(0.35, 0.0, length(p + l * 0.9));

  float strength = p_intensity * u_flicker;
  vec3 c = s.rgb;
  // Haze lifts the shadows around the light.
  c += (1.0 - c) * tint * exp(-d * 2.2) * 0.35 * p_haze * strength;
  // Dirt on the lens, seen only where the flare lights it.
  vec2 q = v_uv * aspect;
  float dirt = smoothstep(0.55, 0.95, rl_fbm(q * 5.0 + 3.0, 5));
  dirt += smoothstep(0.7, 1.0, rl_noise(q * 26.0)) * 0.5;
  f += tint * dirt * exp(-d * 2.5) * 0.5 * p_dirt;

  vec3 rgb = c + f * strength;
  // The flare is light in the lens: it covers the frame, including where the clip is not.
  float alpha = max(s.a, clamp(rl_luma(f * strength), 0.0, 1.0));
  o_color = vec4(clamp(rgb, 0.0, 1.0) * s.a + clamp(f * strength, 0.0, 1.0) * (alpha - s.a), alpha);
}
