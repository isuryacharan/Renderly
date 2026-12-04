uniform sampler2D uPressure;
uniform sampler2D uDivergence;
void main(){
  float L = texture(uPressure, v_uv - vec2(texelSize.x, 0.0)).x;
  float R = texture(uPressure, v_uv + vec2(texelSize.x, 0.0)).x;
  float T = texture(uPressure, v_uv + vec2(0.0, texelSize.y)).x;
  float B = texture(uPressure, v_uv - vec2(0.0, texelSize.y)).x;
  float div = texture(uDivergence, v_uv).x;
  o_color = vec4((L + R + B + T - div) * 0.25, 0.0, 0.0, 1.0);
}
