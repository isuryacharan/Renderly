// Brightness and the column bands the init and bitonic passes share.

float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

// Columns are grouped into bands of random width that sort in opposite directions, which tears
// smooth gradients into streaks instead of leaving them in order (a sine hash, as the proof of
// concept had it).
bool flipped(int column) {
  float x = float(column);
  float group = floor(x / 36.0);
  float band = floor(x / (6.0 + 30.0 * fract(sin(group * 12.9898) * 43758.5)));
  return fract(sin(band * 78.233 + float(column / 36) * 3.1) * 43758.5) > 0.5;
}
