// Cube: the clips are two faces of a box as wide and deep as the frame. It turns a quarter about
// its vertical axis (eased in and out) while the camera pulls back so the leading edge never
// leaves the frame. Each pixel casts a ray from a 35° perspective camera and meets the box's two
// faces (the outgoing clip on the front, the incoming one on the side), each lit by its angle to
// the viewer with a highlight running along their shared edge. Below the box a dark floor holds a
// faint reflection (the same ray mirrored through the floor), over a dim, blurred mix of the clips.
// At rest the front face exactly fills the frame, so the ends are the plain clips.

const float FOV_HALF = 0.30543; // 17.5° in radians
const float FLOOR = -0.51;

vec3 turnY(vec3 v, float a) {
  float s = sin(a), c = cos(a);
  return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

// Mirrors u for the right-hand turn, which is the left-hand one seen in a mirror.
vec2 faceUv(vec2 uv) { return p_direction == 0 ? uv : vec2(1.0 - uv.x, uv.y); }

// Ray (o, d) in world space against the box turned by theta. Returns the hit's distance (or -1),
// which face (0 front, 1 side) and its uv.
float hitBox(vec3 o, vec3 d, float theta, float aspect, out int face, out vec2 uv) {
  vec3 pivot = vec3(0.0, 0.0, -aspect * 0.5);
  // Into the box's own frame (it is turned by -theta about y).
  vec3 lo = turnY(o - pivot, theta);
  vec3 ld = turnY(d, theta);
  float h = aspect * 0.5;
  float best = -1.0;
  face = -1;
  if (ld.z < 0.0) {
    float t = (h - lo.z) / ld.z;
    vec3 q = lo + ld * t;
    if (t > 0.0 && abs(q.x) <= h && abs(q.y) <= 0.5) {
      best = t;
      face = 0;
      uv = vec2((q.x + h) / aspect, q.y + 0.5);
    }
  }
  if (ld.x < 0.0) {
    float t = (h - lo.x) / ld.x;
    vec3 q = lo + ld * t;
    if (t > 0.0 && abs(q.z) <= h && abs(q.y) <= 0.5 && (best < 0.0 || t < best)) {
      best = t;
      face = 1;
      uv = vec2((h - q.z) / aspect, q.y + 0.5);
    }
  }
  return best;
}

vec3 shadeFace(int face, vec2 uv, float theta, float p) {
  float shade = face == 0 ? cos(theta) : sin(theta);
  vec3 col = face == 0 ? texture(u_from, faceUv(uv)).rgb : texture(u_to, faceUv(uv)).rgb;
  col *= mix(0.25, 1.0, shade);
  // A highlight rides the shared edge: the right of the front face, the left of the side.
  float sheenAt = face == 0 ? 1.0 - 0.15 * (1.0 - p) : 0.15 * p;
  float sheen = sin(rl_PI * p);
  col += vec3(1.0) * sheen * exp(-pow((uv.x - sheenAt) * 11.0, 2.0)) * 0.2;
  return col;
}

vec3 blurred(sampler2D t, vec2 uv) {
  vec3 acc = vec3(0.0);
  for (int x = -2; x <= 2; x++)
    for (int y = -2; y <= 2; y++)
      acc += texture(t, faceUv(uv + vec2(float(x), float(y)) * 0.035)).rgb;
  return acc / 25.0;
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float p = u_progress;
  float aspect = rl_aspect();
  float eased = p < 0.5 ? 4.0 * p * p * p : 1.0 - pow(-2.0 * p + 2.0, 3.0) / 2.0;
  float theta = eased * rl_PI * 0.5;
  float lift = sin(rl_PI * p);

  // The camera: where the frame exactly fills the view at rest, pulled back mid-turn.
  float baseZ = 0.5 / tan(FOV_HALF);
  vec3 eye = vec3(0.0, 0.06 * lift, baseZ + lift * 0.75 * aspect);
  vec3 target = vec3(0.0, 0.0, -0.1 * lift);
  vec3 f = normalize(target - eye);
  vec3 r = normalize(cross(f, vec3(0.0, 1.0, 0.0)));
  vec3 u = cross(r, f);
  vec2 uv = faceUv(v_uv);
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 d = normalize(f + ndc.x * tan(FOV_HALF) * aspect * r + ndc.y * tan(FOV_HALF) * u);

  int face;
  vec2 fuv;
  if (hitBox(eye, d, theta, aspect, face, fuv) > 0.0) {
    o_color = vec4(shadeFace(face, fuv, theta, p), 1.0);
    return;
  }

  // The backdrop: a far plane showing the clips blurred and dimmed, with a vignette.
  vec3 col = vec3(0.0);
  if (d.z < 0.0) {
    float t = (-4.0 - eye.z) / d.z;
    vec3 q = eye + d * t;
    vec2 bv = vec2(q.x / (5.0 * aspect) + 0.5, q.y / 5.0 + 0.5);
    vec2 buv = clamp((bv - 0.5) * 0.6 + 0.5, 0.0, 1.0);
    col = mix(blurred(u_from, buv), blurred(u_to, buv), p) * 0.28;
    col *= 1.0 - 0.6 * length(bv - 0.5);
  }
  // The reflection: the box seen through the floor, fading with distance below it.
  vec3 mo = vec3(eye.x, 2.0 * FLOOR - eye.y, eye.z);
  vec3 md = vec3(d.x, -d.y, d.z);
  if (hitBox(mo, md, theta, aspect, face, fuv) > 0.0) {
    float alpha = smoothstep(0.45, 0.0, fuv.y) * 0.3;
    col = mix(col, shadeFace(face, fuv, theta, p), alpha);
  }
  o_color = vec4(col, 1.0);
}
