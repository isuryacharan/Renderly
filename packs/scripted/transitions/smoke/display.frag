// The picture: the outgoing clip read through the simulated offset map, melting into the incoming
// clip where its opacity has gone, under smoke made of its own colours.
uniform sampler2D tField;
void main(){
  vec4 f = texture(tField, v_uv);
  vec4 a = texture(u_from, clamp(v_uv + f.xy, 0.0, 1.0));
  vec4 b = texture(u_to, v_uv);
  float endFade = 1.0 - smoothstep(0.8, 1.0, u_progress);
  float opacity = clamp(f.z, 0.0, 1.0) * endFade;
  float smoke = clamp(f.w, 0.0, 1.5) * (1.0 - smoothstep(0.82, 1.0, u_progress));
  vec4 col = mix(b, a, opacity);
  // Smoke is made of the outgoing clip's own colours, lifted toward a soft white.
  vec4 smokeCol = vec4(mix(a.rgb, vec3(0.93, 0.95, 1.0) * a.a, 0.4), a.a);
  o_color = mix(col, smokeCol, clamp(smoke * 0.6, 0.0, 0.85));
}
