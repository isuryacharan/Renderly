// A tile turning into a feather: a vane with an uneven, ragged outline, barbs sweeping toward the
// tip, a few split notches, downy see-through base and a pale shaft, over its piece of the clip.
in vec2 vLocal;
in vec2 vTexUv;
in float vMorph;
in float vShade;
in float vSeed;

void main() {
  float x = (vLocal.x - 0.5) * 2.0; // -1 to 1 across the vane
  float y = vLocal.y;               // 0 the quill, 1 the tip
  float ax = abs(x);

  // The vane: rounded tip, narrow base, one side a little narrower.
  float yy = clamp((y - 0.14) / 0.86, 0.0, 1.0);
  float width = pow(sin(3.14159265 * pow(yy, 0.8)), 0.65) * (x > 0.0 ? 0.95 : 0.78);
  float ragged = snoise(vec3(y * 26.0, x * 1.5, vSeed * 40.0)) * 0.07;
  float vane = smoothstep(width + 0.02, width - 0.05, ax + ragged * ax);

  // Barbs toward the tip; a few split notches near the edge.
  float barb = fract(y * 24.0 - ax * 3.0 + vSeed * 3.0);
  float split = step(0.93, fract(y * 3.3 + vSeed * 5.0)) * smoothstep(0.35, 0.6, ax);
  vane *= 1.0 - split * smoothstep(0.85, 0.95, barb);
  vane *= mix(0.55, 1.0, smoothstep(0.12, 0.35, y));

  float shaft = smoothstep(0.07, 0.025, ax) * step(y, 0.97);
  float shape = max(vane, shaft);
  float alpha = mix(1.0, shape, vMorph);
  if (alpha < 0.45) discard;

  vec3 col = texture(u_from, vTexUv).rgb;
  float lines = 0.86 + 0.14 * sin(barb * 6.2831);
  col *= mix(1.0, lines * vShade, vMorph);
  col = mix(col, vec3(1.0, 0.98, 0.94), shaft * vMorph * 0.65);
  // A soft sheen along the edges.
  col += vec3(1.0, 0.97, 0.9) * smoothstep(0.6, 1.0, ax / max(width, 0.01)) * 0.12 * vMorph;
  o_color = vec4(col, 1.0);
}
