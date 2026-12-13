// Night sky: one star in each cell of a grid, at a random place in it, that twinkles.

void main() {
  vec2 grid = v_uv * vec2(rl_aspect(), 1.0) * p_density;
  uvec2 cell = uvec2(floor(grid));
  // Three random numbers for this cell, the same on every frame.
  float x = rl_unit(rl_hash(uvec4(cell, 1u, u_seed)));
  float y = rl_unit(rl_hash(uvec4(cell, 2u, u_seed)));
  float size = rl_unit(rl_hash(uvec4(cell, 3u, u_seed)));

  // Kept away from the cell's edges, so no star is cut off.
  vec2 place = mix(vec2(0.2), vec2(0.8), vec2(x, y));
  float radius = mix(0.02, 0.12, size * size * size);
  float star = 1.0 - smoothstep(0.0, radius, length(fract(grid) - place));

  // Each star has its own phase; speed 0 stops the twinkling.
  star *= 0.7 + 0.3 * sin(u_beat * 3.0 + x * rl_TAU);

  // White stars over the sky's colour, premultiplied.
  vec4 sky = rl_premultiply(p_color);
  o_color = vec4(vec3(star), star) + sky * (1.0 - star);
}
