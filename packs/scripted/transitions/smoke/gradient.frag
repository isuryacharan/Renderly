uniform sampler2D uPressure;
uniform sampler2D uVelocity;
void main(){
  float L = texture(uPressure, v_uv - vec2(texelSize.x, 0.0)).x;
  float R = texture(uPressure, v_uv + vec2(texelSize.x, 0.0)).x;
  float T = texture(uPressure, v_uv + vec2(0.0, texelSize.y)).x;
  float B = texture(uPressure, v_uv - vec2(0.0, texelSize.y)).x;
  vec2 vel = texture(uVelocity, v_uv).xy - vec2(R - L, T - B);
  o_color = vec4(vel, 0.0, 1.0);
}
