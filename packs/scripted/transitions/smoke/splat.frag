uniform sampler2D uTarget;
uniform vec2 uPoint;
uniform vec4 uValue;
uniform float uRadius;
uniform float uAspect;
void main(){
  vec2 d = v_uv - uPoint;
  d.x *= uAspect;
  o_color = texture(uTarget, v_uv) + uValue * exp(-dot(d, d) / uRadius);
}
