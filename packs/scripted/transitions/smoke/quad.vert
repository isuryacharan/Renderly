// Every pass draws the same two-triangle quad over its target, with its texture coordinate as an
// attribute: the simulation is chaotic, and this keeps its arithmetic the proof of concept's to the
// last bit (a full-screen triangle interpolates v_uv slightly differently on some GPUs).
in vec3 position;
in vec2 uv;
out vec2 v_uv;

void main() {
  v_uv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
