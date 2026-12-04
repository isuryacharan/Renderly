uniform sampler2D uTexture;
uniform float value;
void main(){ o_color = value * texture(uTexture, v_uv); }
