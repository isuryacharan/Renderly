// One step of a Hillis-Steele prefix sum down each column, on alpha: after every step for
// offsets 1, 2, 4, ... alpha is the number of span starts at or above the pixel, its span's index.
uniform sampler2D uSrc;
uniform float uOffset;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int offset = int(uOffset + 0.5);
  vec4 v = texelFetch(uSrc, p, 0);
  if (p.y >= offset) v.a += texelFetch(uSrc, ivec2(p.x, p.y - offset), 0).a;
  o_color = v;
}
