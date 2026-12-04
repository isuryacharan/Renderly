// A shard of the outgoing clip: lit as it turns, with a glassy tint in flight, a crack line about
// 1.5 px wide whatever the shard's size, a faint bevel and specular glints.
in vec2 vUv;
in float vBary;
in float vCrack;
in float vFly;
in vec3 vNormal;

void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec3 L = normalize(vec3(-0.4, 0.6, 1.0));
  float lit = mix(1.0, 0.55 + 0.45 * max(dot(n, L), 0.0), smoothstep(0.0, 0.15, vFly));
  float spec = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 30.0) * smoothstep(0.0, 0.2, vFly);
  vec4 source = texture(u_from, vUv);
  vec3 col = source.rgb * lit;
  col = mix(col, col * vec3(0.85, 0.95, 1.08), vFly);
  float edge = 1.0 - smoothstep(0.0, fwidth(vBary) * 1.6, vBary);
  col += vec3(0.8, 0.9, 1.0) * edge * vCrack * (0.9 + 1.4 * spec);
  col += vec3(0.6, 0.75, 0.9) * (1.0 - smoothstep(0.0, 0.08, vBary)) * vCrack * 0.12;
  col += vec3(1.0) * spec * 1.0;
  o_color = vec4(col, source.a);
}
