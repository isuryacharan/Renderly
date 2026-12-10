// The capability questions only a worker can answer (decision record 0026): the render and
// export workers draw with WebGL 2 on an OffscreenCanvas and decode with WebCodecs, and OPFS
// sync access handles exist only in workers. Answers once and is terminated.

import { halfFloatTarget } from "./measure";

export interface WorkerCapabilities {
  offscreenWebgl2: boolean | null;
  halfFloatTarget: boolean | null;
  VideoDecoder: boolean;
  VideoEncoder: boolean;
  AudioDecoder: boolean;
  syncAccessHandle: boolean | null;
}

async function syncAccess(): Promise<boolean | null> {
  if (typeof navigator.storage?.getDirectory !== "function") return null;
  try {
    const root = await navigator.storage.getDirectory();
    const file = await root.getFileHandle(".capability-sync", { create: true });
    const create = (
      file as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<{ close(): void }>;
      }
    ).createSyncAccessHandle;
    if (typeof create !== "function") return false;
    (await create.call(file)).close();
    await root.removeEntry(".capability-sync");
    return true;
  } catch {
    return null;
  }
}

async function answer(): Promise<WorkerCapabilities> {
  const scope = globalThis as unknown as Record<string, unknown>;
  let offscreenWebgl2: boolean | null = false;
  let halfFloat: boolean | null = null;
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      const gl = new OffscreenCanvas(4, 4).getContext("webgl2");
      offscreenWebgl2 = gl !== null;
      if (gl) {
        halfFloat = halfFloatTarget(gl);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    }
  } catch {
    offscreenWebgl2 = null;
  }
  return {
    offscreenWebgl2,
    halfFloatTarget: halfFloat,
    VideoDecoder: "VideoDecoder" in scope,
    VideoEncoder: "VideoEncoder" in scope,
    AudioDecoder: "AudioDecoder" in scope,
    syncAccessHandle: await syncAccess(),
  };
}

void answer().then((result) => postMessage(result));
