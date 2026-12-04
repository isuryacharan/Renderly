uniform sampler2D uVelocity;
uniform sampler2D uField;
uniform float dt;
uniform float uFade;
void main(){
  vec2 back = dt * texture(uVelocity, v_uv).xy * texelSize;
  vec4 f = texture(uField, v_uv - back);
  f.xy -= back;                                  // uv map stored as an offset from identity
  f.z *= exp(-dt * (uFade + 3.0 * f.w));         // A's opacity melts where smoke is thick
  f.w *= exp(-dt * 0.5);                         // smoke thins out
  o_color = f;
}
