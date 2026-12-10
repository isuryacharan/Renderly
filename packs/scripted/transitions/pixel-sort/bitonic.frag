// One compare-and-swap step (k, j) of a bitonic sorting network down each column, ordering
// pixels by (span index in alpha, brightness key): spans stay where they are and sort inside.
uniform sampler2D uSrc;
uniform float uK;
uniform float uJ;
uniform float uLo;

float keyOf(vec4 c, bool flip) {
  float l = clamp(lum(c.rgb), 0.0, 1.0);
  return l < uLo ? 0.0 : (flip ? 1.0 - l : l);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int k = int(uK + 0.5);
  int j = int(uJ + 0.5);
  int i = p.y;
  int l = i ^ j;
  vec4 a = texelFetch(uSrc, p, 0);
  vec4 b = texelFetch(uSrc, ivec2(p.x, l), 0);
  bool ascending = (i & k) == 0;
  bool keepMin = (i < l) == ascending;
  bool flip = flipped(p.x);
  float ka = keyOf(a, flip), kb = keyOf(b, flip);
  // Ties keep the lower row's pixel at the lower row, so the pair is always a permutation.
  bool aLe = a.a != b.a ? a.a < b.a : ka <= kb;
  bool bLe = a.a != b.a ? b.a < a.a : kb <= ka;
  bool aFirst = i < l ? aLe : !bLe;
  o_color = keepMin == aFirst ? a : b;
}
