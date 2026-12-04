// Each shard cracks free (the crack front races out from the impact), then spins about its own
// axis and flies toward the viewer with gravity. Every shard finishes at progress 1.
in vec3 position;
in vec2 uv;
in vec2 aCenter;
in vec4 aRand;
in float aBary; // 1 at the shard's centre, 0 on its outline
uniform vec2 uImpact;
out vec2 vUv;
out float vBary;
out float vCrack;
out float vFly;
out vec3 vNormal;

vec3 rotateAxis(vec3 v, vec3 k, float a) {
  return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a));
}

void main() {
  vUv = uv;
  vBary = aBary;
  float dist = length(aCenter - uImpact);
  float crackAt = 0.02 + dist * 0.11;
  float crack = smoothstep(crackAt, crackAt + 0.04, u_progress);
  // Shards near the impact leave first.
  float delay = 0.2 + dist * 0.28 + aRand.x * 0.08;
  float t = clamp((u_progress - delay) / (1.0 - delay), 0.0, 1.0);
  vCrack = crack;
  vFly = t;

  vec3 axis = normalize(aRand.yzw - 0.5 + 1e-3);
  float ang = t * t * (3.0 + aRand.x * 6.0);
  vec3 local = vec3(position.xy - aCenter, 0.0);
  // Hairline gaps, then shrinking away at the end.
  local *= (1.0 - 0.015 * crack) * (1.0 - smoothstep(0.7, 1.0, t));
  local = rotateAxis(local, axis, ang);
  vNormal = rotateAxis(vec3(0.0, 0.0, 1.0), axis, ang);

  vec2 dir = normalize(aCenter - uImpact + 1e-4);
  vec3 pos = vec3(aCenter, 0.0) + local;
  pos.xy += dir * (0.004 * crack + t * (0.5 + aRand.y * 0.9));
  pos.z += crack * 0.004 * (aRand.z - 0.5) + t * (0.5 + aRand.z * 0.7);
  pos.y -= 0.9 * t * t;
  gl_Position = u_projection * u_view * vec4(pos, 1.0);
}
