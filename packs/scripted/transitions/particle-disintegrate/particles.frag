// Square while it sits in its cell, a round glowing dot in flight.
in vec3 vColor;
in float vShape;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = mix(max(abs(c.x), abs(c.y)), length(c), vShape);
  float a = 1.0 - smoothstep(0.42, 0.5, d);
  a *= mix(1.0, smoothstep(0.5, 0.05, length(c)), vShape * 0.6);
  if (a < 0.02) discard;
  o_color = vec4(vColor, a);
}
