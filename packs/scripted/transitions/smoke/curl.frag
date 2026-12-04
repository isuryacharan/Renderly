uniform sampler2D uVelocity;
void main(){
  float L = texture(uVelocity, v_uv - vec2(texelSize.x, 0.0)).y;
  float R = texture(uVelocity, v_uv + vec2(texelSize.x, 0.0)).y;
  float T = texture(uVelocity, v_uv + vec2(0.0, texelSize.y)).x;
  float B = texture(uVelocity, v_uv - vec2(0.0, texelSize.y)).x;
  o_color = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}
