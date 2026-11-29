// Fire Burn: a noise-shaped "burn field" (the distance to two ignition points, roughened by
// fractal noise) is compared with a threshold that rises with progress, from below the field's
// lowest value to above its highest. Around the boundary: a scorch tint, a charred band, a glowing
// ember line, smouldering specks, flame tongues licking upward and heat haze. Where it has burned
// through, the incoming clip shows with soot along the rim. (The flying ember particles of the
// original study are left out: a pack item has fragment passes only.)

float fbm3(vec3 p) {
  float sum = 0.0, weight = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += weight * (rl_noise(p) * 2.0 - 1.0);
    p *= 2.02;
    weight *= 0.5;
  }
  return sum * 1.9;
}
float noise3(vec3 p) {
  return rl_noise(p) * 2.0 - 1.0;
}

float burnField(vec2 p) {
  float aspect = rl_aspect();
  vec2 c1 = vec2(0.32 * aspect, 0.38);
  vec2 c2 = vec2(0.78 * aspect, 0.70);
  float d = min(length(p - c1), length(p - c2) * 1.15 + 0.12);
  float n = fbm3(vec3(p * 2.4, 3.1)) + noise3(vec3(p * 9.0, 1.3)) * 0.1;
  return d * 0.8 + n * 0.22;
}

vec3 fireRamp(float t) {
  vec3 c = mix(vec3(0.45, 0.02, 0.0), vec3(1.0, 0.32, 0.02), smoothstep(0.0, 0.4, t));
  c = mix(c, vec3(1.0, 0.72, 0.22), smoothstep(0.4, 0.75, t));
  return mix(c, vec3(1.0, 0.96, 0.85), smoothstep(0.75, 1.0, t));
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  vec2 p = vec2(v_uv.x * rl_aspect(), v_uv.y);
  float threshold = -0.35 + 1.6 * u_progress;
  float flicker = noise3(vec3(p * 14.0, u_time * 2.5)) * 0.012;
  float d = burnField(p) - threshold + flicker; // below 0: burned through

  // Heat haze: a wobble and a rise near the front.
  float heat = exp(-abs(d) * 12.0);
  vec2 haze = vec2(noise3(vec3(p * 10.0, u_time * 3.0)), noise3(vec3(p * 10.0 + 11.0, u_time * 3.0))) * 0.007 * heat;
  haze.y -= 0.004 * heat;
  vec4 a = rl_unpremultiply(texture(u_from, v_uv + haze));
  vec4 b = rl_unpremultiply(texture(u_to, v_uv + haze * 0.5));

  // The paper: a scorch tint, then the charred band.
  float scorch = smoothstep(0.22, 0.0, d);
  vec3 paper = a.rgb * mix(vec3(1.0), vec3(1.0, 0.7, 0.42), scorch * 0.75);
  float charred = smoothstep(0.075, 0.005, d);
  paper = mix(paper, vec3(0.035, 0.02, 0.015), charred);
  float paperAlpha = max(a.a, charred);

  // The hole: the incoming clip, with soot along the rim.
  vec3 hole = b.rgb * mix(0.3, 1.0, smoothstep(0.0, -0.1, d));
  float burned = smoothstep(0.002, -0.002, d);
  vec3 col = mix(paper, hole, burned);
  float alpha = mix(paperAlpha, b.a, burned);

  // The glowing ember line on the front, specks in the char, and flame tongues.
  float line = exp(-abs(d - 0.006) * 130.0) * p_glow;
  col += fireRamp(line) * line * 1.7;
  float speck = rl_noise(vec3(p * 40.0, u_time * 1.5));
  col += vec3(1.0, 0.3, 0.03) * exp(-max(d, 0.0) * 28.0) * charred * (1.0 - burned) * (0.3 + speck) * 0.55 * p_glow;
  float tongue = fbm3(vec3(p.x * 7.0, p.y * 3.0 - u_time * 3.5, u_time * 0.6)) * 0.5 + 0.5;
  float flame = smoothstep(0.5, 1.0, tongue * exp(-abs(d) * 26.0) * 1.5) * p_glow;
  col += fireRamp(flame) * flame * 1.1;
  alpha = max(alpha, min(1.0, line + flame));

  o_color = rl_premultiply(vec4(clamp(col, 0.0, 1.0), alpha));
}
