// Mosaic Flip: the frame is a wall of square tiles, 16 rows high, each a thin box with the outgoing
// clip on its front and the incoming clip on its back. A wave spreads from a point left of centre:
// each tile lifts toward the viewer and flips over (with a springy overshoot) about an in-plane
// axis across the wave's direction, snapped to 45°, so a flipped tile lands flush on its own
// square; its back shows the incoming clip mirrored across the same axis, so it reads the right
// way round. The wall tilts and the view dollies back while tiles move. Tiles are lit only while
// they move, so the wall at rest is the plain picture.
//
// Ray cast per pixel: the ray, in the wall's frame, meets the tile plane near some tile; the 5×5
// tiles around it are each tested as a turned box (slab test in the tile's own frame) and the
// nearest hit is drawn. Moving tiles never stray more than two tiles from their square in view.

const float ROWS = 16.0;
const float FOV_HALF = 0.30543; // 17.5°

vec3 rotAxis(vec3 v, vec3 k, float a) {
  return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a));
}
vec3 rotX(vec3 v, float a) { float s = sin(a), c = cos(a); return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z); }
vec3 rotY(vec3 v, float a) { float s = sin(a), c = cos(a); return vec3(c * v.x + s * v.z, v.y, -s * v.x + c * v.z); }
vec3 rotZ(vec3 v, float a) { float s = sin(a), c = cos(a); return vec3(c * v.x - s * v.y, s * v.x + c * v.y, v.z); }

float easeOutBack(float x) {
  const float c1 = 1.9;
  return 1.0 + (c1 + 1.0) * pow(x - 1.0, 3.0) + c1 * pow(x - 1.0, 2.0);
}
float rand(int x, int y, uint k) { return rl_unit(rl_hash(uvec3(uint(x), uint(y), k))); }

struct Hit {
  float t;
  vec3 normal; // in the wall's frame
  int face;    // 1 front, -1 back, 0 edge
  vec2 uv;     // the picture's uv on the face
  vec2 local;  // where on the face, -0.5 to 0.5 across
  float act;
};

void main() {
  if (u_progress <= 0.0) { o_color = texture(u_from, v_uv); return; }
  if (u_progress >= 1.0) { o_color = texture(u_to, v_uv); return; }
  float p = u_progress;
  float aspect = rl_aspect();
  float cell = 1.0 / ROWS;
  float cols = ceil(aspect * ROWS);
  float depth = cell * 0.3;
  vec2 origin = vec2(-0.32 * aspect, 0.08);
  // The farthest tile centre from the wave's origin.
  vec2 hx = vec2((cols - 1.0) * 0.5 * cell, 0.5 - cell * 0.5);
  float maxDist = max(max(length(vec2(hx.x, hx.y) - origin), length(vec2(-hx.x, hx.y) - origin)),
                      max(length(vec2(hx.x, -hx.y) - origin), length(vec2(-hx.x, -hx.y) - origin)));

  // Camera and wall: the wall tilts and the camera dollies while the tiles move.
  float e = pow(sin(rl_PI * p), 1.5);
  vec3 eye = vec3(0.05 * e, 0.0, 0.5 / tan(FOV_HALF) + 0.3 * e);
  vec2 ndc = v_uv * 2.0 - 1.0;
  vec3 d = normalize(vec3(ndc.x * tan(FOV_HALF) * aspect, ndc.y * tan(FOV_HALF), -1.0));
  vec3 rig = vec3(-0.3, 0.24, 0.03) * e;
  // Into the wall's frame (its turn is X, then Y, then Z, applied as Rx Ry Rz).
  vec3 o = rotZ(rotY(rotX(eye, -rig.x), -rig.y), -rig.z);
  vec3 dir = rotZ(rotY(rotX(d, -rig.x), -rig.y), -rig.z);

  // The tile the ray passes near, where lifted tiles are.
  vec2 near = (o + dir * ((0.05 - o.z) / dir.z)).xy;
  int ix = int(floor((near.x + cols * cell * 0.5) / cell));
  int iy = int(floor((near.y + 0.5) / cell));

  Hit best;
  best.t = 1e9;
  best.face = 2;
  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      int x = ix + i, y = iy + j;
      if (x < 0 || y < 0 || float(x) >= cols || float(y) >= ROWS) continue;
      vec2 centre = vec2((float(x) + 0.5) * cell - cols * cell * 0.5, (float(y) + 0.5) * cell - 0.5);
      vec2 rel = centre - origin;
      float start = length(rel) / maxDist * 0.5 + rand(x, y, 1u) * 0.06;
      float t = clamp((p - start) / 0.42, 0.0, 1.0);
      float act = sin(rl_PI * t);
      float gap = mix(1.0, 0.9, act);
      vec3 ext = vec3(cell * gap * 0.5, cell * gap * 0.5, depth * 0.5);
      vec3 pos = vec3(centre, -depth * 0.5 + act * (0.07 + rand(x, y, 2u) * 0.06));
      // A ray that misses the tile's bounding sphere (the same however it turns) misses the tile:
      // skip the turn and the box test for it.
      vec3 oc = o - pos;
      float along = dot(oc, dir);
      if (dot(oc, oc) - along * along > dot(ext, ext)) continue;
      float axAng = floor((atan(rel.y, rel.x) + rl_PI * 0.5) / 0.785398 + 0.5) * 0.785398;
      vec3 axis = vec3(cos(axAng), sin(axAng), 0.0);
      float ang = rl_PI * easeOutBack(t);
      // The ray in the tile's own frame.
      vec3 to = rotAxis(o - pos, axis, -ang);
      vec3 td = rotAxis(dir, axis, -ang);
      vec3 inv = 1.0 / td;
      vec3 t0 = (-ext - to) * inv;
      vec3 t1 = (ext - to) * inv;
      vec3 tmin = min(t0, t1);
      vec3 tmax = max(t0, t1);
      float tn = max(max(tmin.x, tmin.y), tmin.z);
      float tf = min(min(tmax.x, tmax.y), tmax.z);
      if (tn > tf || tn <= 0.0 || tn >= best.t) continue;
      vec3 n = tn == tmin.z ? vec3(0.0, 0.0, -sign(td.z)) : tn == tmin.x ? vec3(-sign(td.x), 0.0, 0.0) : vec3(0.0, -sign(td.y), 0.0);
      vec3 q = to + td * tn;
      best.t = tn;
      best.normal = rotAxis(n, axis, ang);
      best.face = n.z > 0.5 ? 1 : (n.z < -0.5 ? -1 : 0);
      best.act = act;
      // The face's picture: the front its own square of the outgoing clip, the back the
      // incoming clip mirrored across the flip axis.
      vec2 local = q.xy / (cell * gap);
      vec2 v = local * cell;
      vec2 m = 2.0 * dot(axis.xy, v) * axis.xy - v;
      vec2 w = best.face >= 0 ? centre + v : centre + m;
      best.uv = vec2(w.x / aspect + 0.5, w.y + 0.5);
      best.local = local;
    }
  }

  if (best.face == 2) {
    // The backdrop far behind the wall: a dark gradient.
    float t = (-3.0 - eye.z) / d.z;
    vec3 q = eye + d * t;
    vec2 bv = vec2(q.x / (6.0 * aspect) + 0.5, q.y / 6.0 + 0.5);
    float v = 1.0 - length(bv - 0.5) * 1.2;
    o_color = vec4(vec3(0.015, 0.02, 0.035) + vec3(0.03, 0.035, 0.06) * v, 1.0);
    return;
  }
  vec3 n = normalize(best.normal);
  vec3 L = normalize(vec3(-0.45, 0.6, 0.75));
  vec3 V = vec3(0.0, 0.0, 1.0);
  float diff = max(dot(n, L), 0.0);
  float spec = pow(max(dot(n, normalize(L + V)), 0.0), 140.0);
  float fres = pow(1.0 - max(dot(n, V), 0.0), 3.0);
  if (best.face == 0) {
    // Tile edges: dark polished glass.
    o_color = vec4(vec3(0.03, 0.035, 0.05) * (0.4 + diff) + spec * 0.6 + fres * 0.08, 1.0);
    return;
  }
  vec3 base = best.face > 0 ? texture(u_from, best.uv).rgb : texture(u_to, best.uv).rgb;
  float bevel = smoothstep(0.5, 0.42, max(abs(best.local.x), abs(best.local.y)));
  vec3 lit = base * (0.4 + 0.75 * diff) * (0.65 + 0.35 * bevel) + spec * 0.9 + fres * 0.12;
  o_color = vec4(mix(base, lit, clamp(best.act * 1.6, 0.0, 1.0)), 1.0);
}
