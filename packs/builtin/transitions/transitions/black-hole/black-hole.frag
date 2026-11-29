// Black Hole: gravitational lensing by a point mass. Each pixel looks up the picture at its lensed
// source position (the lens equation beta = theta - thetaE^2 / theta), which gives the Einstein
// ring and the flipped image inside it. Frame dragging adds a swirl that falls off with distance,
// and the whole picture is pulled inward while the mass grows. The accretion disk is drawn at the
// lensed position too, so its far side bends over the shadow; its near side is drawn in front.
// The side turning toward the viewer is brighter. The mass is 0 at both ends.

const float TILT = -0.18; // the disk's roll
const float SQUASH = 0.2; // the disk seen nearly edge on

float fbm3(vec3 p) {
  float sum = 0.0, weight = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += weight * (rl_noise(p) * 2.0 - 1.0);
    p *= 2.02;
    weight *= 0.5;
  }
  return sum * 1.9;
}

vec2 rotate(vec2 v, float a) {
  float s = sin(a), c = cos(a);
  return mat2(c, -s, s, c) * v;
}
vec2 mirrored(vec2 uv) {
  return 1.0 - abs(1.0 - mod(uv, 2.0));
}

// Light of the accretion disk at offset q from the hole.
vec3 disk(vec2 q, float rs, float t) {
  vec2 k = rotate(q, TILT);
  k.y /= SQUASH;
  float r = length(k);
  float inner = rs * 1.5, outer = rs * 4.2;
  if (r < inner * 0.8 || r > outer * 1.2) return vec3(0.0);
  float a = atan(k.y, k.x);
  float x = (r - inner) / (outer - inner);
  float spin = t * 3.0 / (0.25 + x); // inner gas orbits faster
  float bands = fbm3(vec3(r / rs * 3.0, a * 2.0 + spin, t * 0.2)) * 0.5 + 0.5;
  float streak = rl_noise(vec3(r / rs * 14.0, a * 1.5 + spin * 1.3, 1.0));
  float density = smoothstep(-0.05, 0.15, x) * (1.0 - smoothstep(0.55, 1.1, x));
  density *= 0.55 + 0.6 * bands + 0.35 * streak;
  vec3 hot = mix(vec3(1.0, 0.97, 0.9), vec3(1.0, 0.62, 0.25), smoothstep(0.0, 0.5, x));
  hot = mix(hot, vec3(0.8, 0.22, 0.05), smoothstep(0.45, 1.0, x));
  return hot * density * (0.7 + 0.6 * cos(a));
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float p = u_progress;
  float aspect = rl_aspect();
  float m = pow(sin(rl_PI * p), 0.75);
  float pull = p < 0.5 ? smoothstep(0.05, 0.5, p) : 1.0 - smoothstep(0.5, 0.95, p);

  vec2 c = vec2(0.5 * aspect + sin(p * 2.5) * 0.03, 0.5 + cos(p * 2.0) * 0.015);
  vec2 d = vec2(v_uv.x * aspect, v_uv.y) - c;
  float r = max(length(d), 1e-4);
  float rs = max(0.2 * m * p_size, 1e-4); // the shadow's radius
  float thetaE = rs * 1.3; // the Einstein radius

  float beta = r - thetaE * thetaE / r;
  float swirl = 1.6 * m * rs / (r + 0.03);
  vec2 dir = rotate(d / r, swirl);
  vec2 src = c + dir * beta * (1.0 + pull * 0.9);
  vec2 uv = mirrored(src / vec2(aspect, 1.0));
  float spread = m * 0.012 * rs / (r + 0.05);
  vec2 off = dir * spread / vec2(aspect, 1.0);
  float toB = smoothstep(0.44, 0.56, p);
  vec4 ga = texture(u_from, uv);
  vec4 gb = texture(u_to, uv);
  vec4 ia = rl_unpremultiply(vec4(texture(u_from, mirrored(uv + off)).r, ga.g, texture(u_from, mirrored(uv - off)).b, ga.a));
  vec4 ib = rl_unpremultiply(vec4(texture(u_to, mirrored(uv + off)).r, gb.g, texture(u_to, mirrored(uv - off)).b, gb.a));
  vec3 col = mix(ia.rgb, ib.rgb, toB);
  float alpha = mix(ia.a, ib.a, toB);

  // Dimming toward the horizon, then the shadow itself.
  col *= mix(1.0, smoothstep(rs * 0.9, rs * 3.0, r), m * 0.85);
  float horizon = 1.0 - smoothstep(rs * 0.97, rs * 1.03, r);
  col *= 1.0 - horizon;
  alpha = max(alpha, horizon * m);

  vec3 far = disk(src - c, rs, u_time) * (1.0 - horizon);
  vec3 near = rotate(d, TILT).y < 0.0 ? disk(d, rs, u_time) : vec3(0.0);
  float ring = exp(-pow((r - rs * 1.06) / (rs * 0.035), 2.0));
  vec3 light = (far * 0.5 + near * 0.7 + vec3(1.0, 0.85, 0.65) * ring * 0.9) * m;
  col += light;
  alpha = max(alpha, min(1.0, max(light.r, max(light.g, light.b))));
  o_color = rl_premultiply(vec4(clamp(col, 0.0, 1.0), alpha));
}
