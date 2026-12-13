// Decoded frame → working-size texture, on the GPU. Ported from the effects POC.
//
// The decoder's frame (3840×2160 for 4K) is uploaded once into a texture (the browser imports it
// directly), a mipmap chain is built, and one pass samples it trilinearly into the working target
// while applying the clip rotation and its fit (contain, cover or stretch). The result is premultiplied: opaque inside
// the picture, transparent outside it. Scaling large frames through a 2D canvas
// instead was measured in the POC to load the GPU far more for the same quality.

import * as THREE from "three";
import { Pass } from "./gpu";
import { fitUvScale, pictureBox, rotatedSize, type Fit } from "./layout";

const FRAGMENT = /* glsl */ `
uniform sampler2D tFrame;
uniform int uRotation;   // clockwise quarter turns
uniform vec2 uScale;     // the fit, about the centre
in vec2 vUv;
out vec4 fragColor;

void main() {
  // Output pixel → upright display coordinates (x right, y down), then the contain fit.
  vec2 d = 0.5 + (vec2(vUv.x, 1.0 - vUv.y) - 0.5) * uScale;
  if (any(lessThan(d, vec2(0.0))) || any(greaterThan(d, vec2(1.0)))) {
    fragColor = vec4(0.0); // outside the picture: transparent, so lower layers show
    return;
  }
  // Display coordinates → coded-frame coordinates (undo the clockwise rotation).
  vec2 r = d;
  if (uRotation == 1) r = vec2(d.y, 1.0 - d.x);
  else if (uRotation == 2) r = vec2(1.0 - d.x, 1.0 - d.y);
  else if (uRotation == 3) r = vec2(1.0 - d.y, d.x);
  fragColor = vec4(texture(tFrame, vec2(r.x, 1.0 - r.y)).rgb, 1.0);
}`;

/** How often the GPU is asked whether it has read the pictures it was given, in ms. */
const READ_CHECK_MS = 1;

export class FrameUploader {
  /**
   * Pictures the GPU may still be reading. Drawing only queues the read, and a hardware decoder
   * writes its next picture over one that was let go without waiting for other queues: 4K HEVC
   * exports wrote a later picture into 5% of their frames. A copy of the frame's handle keeps the
   * picture from the decoder until a fence says it has been read; the pixels are not copied.
   */
  private reading: { frame: VideoFrame; fence: WebGLSync | null }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  private readonly texture = new THREE.VideoFrameTexture();
  private readonly pass: Pass;

  /**
   * `mipmaps` false skips the mipmap chain: cheaper, but large downscales alias. Used for the
   * reduced-size pictures shown while dragging the playhead.
   */
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    mipmaps = true,
  ) {
    const t = this.texture;
    t.colorSpace = THREE.NoColorSpace;
    t.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = mipmaps;
    this.pass = new Pass(FRAGMENT, {
      tFrame: { value: t },
      uRotation: { value: 0 },
      uScale: { value: new THREE.Vector2(1, 1) },
    });
  }

  /**
   * Draws `frame` into `target`, upright and fitted. The caller may close the frame at once: it
   * is kept here until the GPU has read it. Returns the share of the target the picture covers
   * per axis (the compositor crops within it).
   */
  upload(
    frame: VideoFrame,
    rotation: number,
    target: THREE.WebGLRenderTarget,
    fit: Fit = "fit",
  ): [number, number] {
    const display = rotatedSize(
      { width: frame.displayWidth, height: frame.displayHeight },
      rotation,
    );
    const scale = fitUvScale(display, { width: target.width, height: target.height }, fit);
    const [sx, sy] = scale;
    const u = this.pass.uniforms;
    (u["uScale"]?.value as THREE.Vector2).set(sx, sy);
    (u["uRotation"] as THREE.IUniform).value = Math.round(rotation / 90) % 4;
    this.texture.setFrame(frame);
    this.pass.run(this.renderer, target);
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    this.reading.push({
      frame: frame.clone(),
      fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0),
    });
    gl.flush();
    this.timer ??= setTimeout(this.letGo, READ_CHECK_MS);
    return pictureBox(scale);
  }

  /** Closes the pictures the GPU has read, oldest first, and looks again while any are left. */
  private readonly letGo = () => {
    this.timer = null;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    while (this.reading[0]) {
      const { frame, fence } = this.reading[0];
      // No fence, or no status: the context is lost and nothing will read the picture. The status
      // is asked for rather than waited on, which would hold this thread for the GPU process.
      if (fence) {
        if (gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.UNSIGNALED) break;
        gl.deleteSync(fence);
      }
      frame.close();
      this.reading.shift();
    }
    if (this.reading.length > 0) this.timer = setTimeout(this.letGo, READ_CHECK_MS);
  };

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.reading.length > 0) this.renderer.getContext().finish();
    for (const { frame } of this.reading.splice(0)) frame.close();
    this.texture.dispose();
    this.pass.dispose();
  }
}
