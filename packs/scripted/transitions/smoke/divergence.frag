uniform sampler2D uVelocity;
void main(){
  vec2 C = texture(uVelocity, v_uv).xy;
  float L = texture(uVelocity, v_uv - vec2(texelSize.x, 0.0)).x;
  float R = texture(uVelocity, v_uv + vec2(texelSize.x, 0.0)).x;
  float T = texture(uVelocity, v_uv + vec2(0.0, texelSize.y)).y;
  float B = texture(uVelocity, v_uv - vec2(0.0, texelSize.y)).y;
  // solid walls: reflect velocity at the borders
  if (v_uv.x - texelSize.x < 0.0) L = -C.x;
  if (v_uv.x + texelSize.x > 1.0) R = -C.x;
  if (v_uv.y + texelSize.y > 1.0) T = -C.y;
  if (v_uv.y - texelSize.y < 0.0) B = -C.y;
  o_color = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}
