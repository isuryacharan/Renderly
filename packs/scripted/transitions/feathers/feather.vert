// One feather per tile. Off screen until its tile lifts and after it has flown.
in vec2 aUv;
in vec2 aCell;   // the tile's centre in frame uv
in vec4 aRand;
uniform vec2 uCellSize; // a tile's size in world units
uniform vec2 uCellUv;   // and in uv
out vec2 vLocal;
out vec2 vTexUv;
out float vMorph;
out float vShade;
out float vSeed;

mat3 rotX(float a) { float s = sin(a), c = cos(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 rotY(float a) { float s = sin(a), c = cos(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 rotZ(float a) { float s = sin(a), c = cos(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }

void main() {
  vLocal = aUv;
  vSeed = aRand.w;
  float age = clamp((u_progress - releaseAt(aCell)) / FLIGHT, 0.0, 1.0);
  float morph = smoothstep(0.0, 0.14, age);
  vMorph = morph;
  vShade = 1.0;
  vTexUv = aCell;
  if (age <= 0.0 || age >= 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // Tile to feather: it stretches along its length and shrinks away at the very end.
  vec2 scale = mix(vec2(1.0), vec2(1.15, 2.3), morph) * (1.0 - smoothstep(0.82, 1.0, age));
  vec2 size = uCellSize * scale;
  vTexUv = clamp(aCell + (aUv - 0.5) * uCellUv * scale, 0.0, 1.0);

  vec3 lp = vec3((aUv.x - 0.5) * size.x, (aUv.y - 0.5) * size.y, 0.0);
  // The vane curls and waves along its length.
  float bend = (0.5 + aRand.x) * morph * (0.6 + 0.4 * sin(u_time * 3.0 + aRand.y * 6.2831));
  lp.z += bend * (aUv.y - 0.5) * (aUv.y - 0.5) * size.y * 1.6;
  lp.z += sin(aUv.y * 6.0 + u_time * 5.0 + aRand.z * 10.0) * 0.08 * size.x * morph;

  // Flutter and tumble.
  float rz = (aRand.z - 0.5) * 3.5 * morph + sin(u_time * 2.0 + aRand.w * 10.0) * 0.5 * morph + morph * age * (aRand.x - 0.5) * 4.0;
  float rx = sin(u_time * 4.0 + aRand.y * 20.0) * 0.9 * morph + morph * age * 2.5;
  float ry = cos(u_time * 3.0 + aRand.x * 20.0) * 0.7 * morph;
  mat3 R = rotZ(rz) * rotY(ry) * rotX(rx);
  vec3 rp = R * lp;
  vec3 nrm = R * vec3(0.0, 0.0, 1.0);
  vShade = 0.6 + 0.4 * abs(dot(nrm, normalize(vec3(0.3, 0.5, 1.0))));

  // The gust: away right and up, toward the viewer, swaying.
  float e = age * age;
  vec3 drift = vec3(1.9 + aRand.x * 1.0, 0.3 + aRand.y * 0.5, 0.15 + aRand.z * 0.4) * e;
  drift.x += sin(age * 6.0 + aRand.w * 6.2831) * 0.05 * age;
  drift.y += cos(age * 5.0 + aRand.x * 6.2831) * 0.07 * age;
  drift += vec3(snoise(vec3(aCell * 2.0, age * 1.5)), snoise(vec3(aCell * 2.0 + 5.0, age * 1.5)), 0.0) * 0.12 * age;

  vec3 start = vec3((aCell.x - 0.5) * uAspect, aCell.y - 0.5, 0.0);
  gl_Position = u_projection * u_view * vec4(start + rp + drift, 1.0);
}
