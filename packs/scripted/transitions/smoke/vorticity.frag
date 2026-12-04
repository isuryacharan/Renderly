uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform float curl;
uniform float dt;
void main(){
  float L = texture(uCurl, v_uv - vec2(texelSize.x, 0.0)).x;
  float R = texture(uCurl, v_uv + vec2(texelSize.x, 0.0)).x;
  float T = texture(uCurl, v_uv + vec2(0.0, texelSize.y)).x;
  float B = texture(uCurl, v_uv - vec2(0.0, texelSize.y)).x;
  float C = texture(uCurl, v_uv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= curl * C;
  force.y *= -1.0;
  vec2 vel = texture(uVelocity, v_uv).xy + force * dt;
  o_color = vec4(clamp(vel, -1000.0, 1000.0), 0.0, 1.0);
}
