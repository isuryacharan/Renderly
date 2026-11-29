// Liquid Ink: five drops land one after another and spread. Their distance fields are merged with
// a smooth minimum and warped by fractal noise, which gives organic blobs that merge and grow fine
// tendrils. The field's gradient acts as the liquid's surface normal: refraction and a colour
// fringe at the edge, a dark meniscus line, an iridescent sheen and a highlight. The incoming
// clip ripples into place inside the ink.

// Fractal value noise in 3D from the prelude's noise, centred on 0 (about -1 to 1).
float fbm3(vec3 p) {
  float sum = 0.0, weight = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += weight * (rl_noise(p) * 2.0 - 1.0);
    p *= 2.02;
    weight *= 0.5;
  }
  return sum * 1.9;
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// The drops: centre (x as a fraction of the width, y of the height) and when each lands.
const vec3 DROPS[5] = vec3[5](
  vec3(0.30, 0.60, 0.00),
  vec3(0.72, 0.35, 0.08),
  vec3(0.55, 0.82, 0.20),
  vec3(0.12, 0.20, 0.30),
  vec3(0.90, 0.85, 0.35)
);

// Negative inside the ink.
float inkField(vec2 p) {
  vec2 w = vec2(fbm3(vec3(p * 1.6, u_time * 0.12)), fbm3(vec3(p * 1.6 + 7.3, u_time * 0.12 + 3.1)));
  vec2 q = p + w * 0.22;
  float f = 10.0;
  for (int i = 0; i < 5; i++) {
    vec3 drop = DROPS[i];
    float t = clamp((u_progress - drop.z) / (1.0 - drop.z), 0.0, 1.0);
    float r = pow(t, 2.0) * 2.4 - 0.06;
    f = smin(f, length(q - vec2(drop.x * rl_aspect(), drop.y)) - r, 0.18);
  }
  return f + (rl_noise(vec3(q * 9.0, u_time * 0.25)) * 2.0 - 1.0) * 0.012;
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  vec2 p = vec2(v_uv.x * rl_aspect(), v_uv.y);
  float f = inkField(p);
  float e = 0.003;
  vec2 g = vec2(inkField(p + vec2(e, 0.0)) - f, inkField(p + vec2(0.0, e)) - f) / e;
  vec2 n = g / (length(g) + 1e-4); // out of the ink

  float inside = smoothstep(0.003, -0.003, f);
  float lens = exp(-abs(f) * 16.0);
  float rim = exp(-abs(f + 0.004) * 120.0);
  float act = sin(rl_PI * u_progress);

  // The outgoing clip is dragged by the current and refracted by the bulging edge.
  vec2 flow = vec2(fbm3(vec3(p * 2.5, u_time * 0.4)), fbm3(vec3(p * 2.5 + 3.0, u_time * 0.4))) * 0.025 * act;
  vec2 refraction = -n * lens * 0.045;
  vec2 uvA = v_uv + flow + refraction;
  float fringe = lens * 0.012;
  vec4 ga = texture(u_from, uvA);
  vec4 a = rl_unpremultiply(vec4(texture(u_from, uvA + n * fringe).r, ga.g, texture(u_from, uvA - n * fringe).b, ga.a));

  // The incoming clip ripples outward from the edge and settles.
  float ripple = sin(f * 90.0 + u_time * 8.0) * exp(f * 10.0) * inside;
  vec4 b = rl_unpremultiply(texture(u_to, v_uv + n * ripple * 0.004 + refraction * 0.5));

  vec3 col = mix(a.rgb, b.rgb, inside);
  float alpha = mix(a.a, b.a, inside);

  // Ink bleeding into the outgoing clip just outside the edge, and the meniscus line.
  float bleed = smoothstep(0.06, 0.0, f) * (1.0 - inside);
  col = mix(col, p_color.rgb, clamp(bleed * 0.55 + rim * 0.85, 0.0, 1.0));

  // Iridescent sheen and a highlight on the steep edge.
  vec3 sheen = 0.5 + 0.5 * cos(rl_TAU * (f * 12.0 + vec3(0.0, 0.33, 0.67)) + u_time);
  col += sheen * rim * 0.55 * act;
  float slope = exp(-abs(f) * 45.0);
  vec3 normal = normalize(vec3(-n * slope * 2.0, 1.0));
  vec3 light = normalize(vec3(-0.4, 0.6, 0.7));
  float highlight = pow(max(dot(reflect(-light, normal), vec3(0.0, 0.0, 1.0)), 0.0), 40.0) * slope;
  col += highlight * 1.6 * act;

  o_color = rl_premultiply(vec4(clamp(col, 0.0, 1.0), alpha));
}
