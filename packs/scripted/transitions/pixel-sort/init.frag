// Reads the clip into the sort picture; alpha marks where a span starts (1) or continues (0).
uniform float uSource; // 0 the outgoing clip, 1 the incoming
uniform float uLo;
uniform float uRows;

vec3 source(vec2 uv) { return uSource < 0.5 ? texture(u_from, uv).rgb : texture(u_to, uv).rgb; }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 uv = vec2(gl_FragCoord.x / u_resolution.x, gl_FragCoord.y / uRows);
  vec3 c = source(uv);
  vec3 prev = source(uv - vec2(0.0, 1.0 / uRows));
  bool start = p.y == 0 || lum(c) < uLo || lum(prev) < uLo;
  o_color = vec4(c, start ? 1.0 : 0.0);
}
