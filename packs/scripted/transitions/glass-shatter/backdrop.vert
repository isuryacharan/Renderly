in vec3 position;
in vec2 uv;
out vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = u_projection * u_view * vec4(position, 1.0);
}
