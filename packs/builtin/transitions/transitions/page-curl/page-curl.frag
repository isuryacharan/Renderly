// Page Curl: the outgoing clip is a sheet rolled up around a cylinder of radius R whose axis lies
// over a line sweeping across the frame from the chosen corner. Seen from in front, a point within
// R of the line may show the roll: the sheet passes over it at the turn angles a where
// R sin(a) is the point's distance past the line, and the sheet point there is a * R past the line
// on the flat page. The candidates are tried from the top of the roll down (the outer turn's back
// over the top, then its side facing the line, then the next turn); the first that lies on the
// sheet is drawn, its front or its paper back by the angle. Behind the roll the incoming clip
// shows in the roll's soft shadow; before it, the flat sheet.

const float R = 0.09;

// The sheet's colour at page point `page` (frame units, centred) seen at turn angle `a`.
vec4 sheetAt(vec2 page, float a, vec2 n) {
  vec2 uv = page / vec2(rl_aspect(), 1.0) + 0.5;
  vec4 c = rl_unpremultiply(texture(u_from, uv));
  // The rolled sheet's normal turns from facing the viewer toward -n.
  vec3 normal = vec3(-n * sin(a), cos(a));
  bool front = normal.z >= 0.0;
  if (!front) normal = -normal;
  vec3 light = normalize(vec3(-0.3, 0.45, 1.0));
  // Normalised so a flat sheet keeps exactly its brightness.
  float flatDiff = 0.45 + 0.55 * light.z;
  float diff = (0.45 + 0.55 * max(dot(normal, light), 0.0)) / flatDiff;
  float flatSpec = pow(light.z, 24.0);
  float spec = max(pow(max(dot(reflect(-light, normal), vec3(0.0, 0.0, 1.0)), 0.0), 24.0) - flatSpec, 0.0) * 0.45;
  vec3 col = front ? c.rgb : mix(vec3(0.94, 0.92, 0.88), c.rgb, 0.16);
  return rl_premultiply(vec4(clamp(col * diff + spec, 0.0, 1.0), front ? c.a : 1.0));
}

bool onSheet(vec2 page) {
  vec2 hs = vec2(rl_aspect(), 1.0) * 0.5;
  return abs(page.x) <= hs.x && abs(page.y) <= hs.y;
}

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float aspect = rl_aspect();
  // The roll travels against n, which points to the corner it starts from (texture y is up).
  vec2 corner = p_direction == 0 ? vec2(1.0, -1.0)
              : p_direction == 1 ? vec2(-1.0, -1.0)
              : p_direction == 2 ? vec2(1.0, 1.0)
              : vec2(-1.0, 1.0);
  vec2 n = normalize(vec2(corner.x, corner.y * 0.55));
  vec2 hs = vec2(aspect, 1.0) * 0.5;
  float far = max(abs(dot(hs, n)), abs(dot(vec2(-hs.x, hs.y), n)));
  float p = u_progress;
  float e = p * p * (3.0 - 2.0 * p);
  float line = mix(far + 0.01, -far - R - 0.12, e);

  vec2 s = (v_uv - 0.5) * vec2(aspect, 1.0);
  float ds = dot(s, n) - line;
  vec2 along = s - n * dot(s, n);

  if (ds > -R && ds < R) {
    float a1 = asin(clamp(ds / R, -1.0, 1.0));
    float cand[4];
    cand[0] = rl_PI - a1;
    cand[1] = a1;
    cand[2] = rl_PI - a1 + rl_TAU;
    cand[3] = a1 + rl_TAU;
    for (int i = 0; i < 4; i++) {
      float a = cand[i];
      if (a <= 0.0) continue;
      vec2 page = along + n * (line + a * R);
      if (onSheet(page)) {
        o_color = sheetAt(page, a, n);
        return;
      }
    }
  }
  if (ds <= 0.0) {
    o_color = texture(u_from, v_uv);
    return;
  }
  // The incoming clip in the roll's shadow, which fades as the roll leaves the frame.
  vec4 b = texture(u_to, v_uv);
  float shadow = 0.6 * exp(-max(ds - R * 0.6, 0.0) * 9.0) * (1.0 - smoothstep(0.8, 1.0, p));
  o_color = vec4(b.rgb * (1.0 - shadow), b.a);
}
