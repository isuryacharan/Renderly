// The picture: each clip, or its sorted picture, and a cross-fade between the two in the middle.
uniform sampler2D tSortA;
uniform sampler2D tSortB;
uniform float uMix;
uniform float uSortA;
uniform float uSortB;

void main() {
  vec4 a = mix(texture(u_from, v_uv), vec4(texture(tSortA, v_uv).rgb, 1.0), uSortA);
  vec4 b = mix(texture(u_to, v_uv), vec4(texture(tSortB, v_uv).rgb, 1.0), uSortB);
  o_color = mix(a, b, uMix);
}
