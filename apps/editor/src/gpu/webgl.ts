// Whether the browser gives this page WebGL 2 now (decision record 0021). The context made to ask
// is released at once: browsers allow a page only so many live contexts, and one kept by a
// question would count against the ones that draw.

export function webgl2Available(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
