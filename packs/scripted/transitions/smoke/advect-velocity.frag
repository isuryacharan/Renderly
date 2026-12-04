uniform sampler2D uVelocity;
uniform float dt;
uniform float dissipation;
void main(){
  vec2 coord = v_uv - dt * texture(uVelocity, v_uv).xy * texelSize;
  o_color = texture(uVelocity, coord) / (1.0 + dissipation * dt);
}
