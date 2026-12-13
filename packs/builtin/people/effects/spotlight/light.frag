// A soft pool of light on the upper half of the people, with a beam coming down to it. With
// nobody in the frame the scene is only dark.

void main() {
  vec4 s = rl_unpremultiply(texture(u_source, v_uv));
  vec3 c = clamp(s.rgb, 0.0, 1.0);
  float person = texture(u_personMask, v_uv).r;
  vec4 where = texelFetch(t_where, ivec2(0), 0);
  vec2 aspect = vec2(rl_aspect(), 1.0);
  vec2 aim = (where.xy + vec2(0.0, 0.8 * where.z)) * aspect;
  float radius = max(0.12, 1.9 * where.z) * p_size;
  vec2 p = v_uv * aspect;

  float pool = 1.0 - smoothstep(1.0 - p_softness, 1.0 + 0.25 * p_softness, distance(p, aim) / radius);
  pool *= where.w;
  vec3 lit = c * mix(vec3(1.0), p_color.rgb, 0.35) * (1.0 + p_lift * person);
  vec3 rgb = mix(c * (1.0 - p_darkness), lit, pool);

  // The beam: a cone from above the frame, hazy, behind the people.
  vec2 from = vec2(mix(0.5, where.x, 0.35) * aspect.x, 1.25);
  vec2 axis = normalize(aim - from);
  float reach = distance(aim, from);
  float along = dot(p - from, axis);
  float across = abs(dot(p - from, vec2(-axis.y, axis.x)));
  float half_width = mix(0.02, radius, clamp(along / reach, 0.0, 1.2));
  float cone = (1.0 - smoothstep(0.5 * half_width, half_width, across)) *
    smoothstep(0.0, 0.15, along) * (1.0 - smoothstep(reach, 1.35 * reach, along));
  float haze = 0.55 + 0.45 * rl_fbm(vec2(p.x * 3.0 + u_time * 0.15, p.y * 2.0 - u_time * 0.25), 4);
  float core = 1.0 - smoothstep(0.0, half_width, across);
  rgb += p_color.rgb * cone * haze * (0.12 + 0.18 * core) * p_beam * where.w * (1.0 - 0.6 * person);

  o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), s.a));
}
