// Whether the browser gives this page WebGL 2 now (decision record 0021). The context made to ask
// is released at once: browsers allow a page only so many live contexts, and one kept by a
// question would count against the ones that draw.

import { useEffect, useState } from "react";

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

/**
 * `webgl2Available`, asked again while the answer is no: after a crash of the graphics process
 * there is no WebGL until it has started again (0.3 s in Chrome, 1.5 s in Edge, measured), which
 * looks the same as graphics turned off for good.
 */
export function useWebgl2(): boolean {
  const [available, setAvailable] = useState(webgl2Available);
  useEffect(() => {
    if (available) return;
    const id = setInterval(() => setAvailable(webgl2Available()), 500);
    return () => clearInterval(id);
  }, [available]);
  return available;
}
