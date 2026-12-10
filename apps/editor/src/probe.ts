// What the app needs from the browser, checked at start-up. A missing feature stops the app
// with a plain message instead of failing later in the middle of an edit. WebGL 2 is not among
// them: without it projects can still be managed on the home screen, and the editor says what
// is wrong and how to fix it (decision record 0021; gpu/webgl.ts). Nor are the features the app
// can do without (the save and folder pickers, the video encoder, …): they are gated one by one
// with what happens instead (capabilities/features.ts, decision record 0026).

import { t } from "./i18n";

export interface Missing {
  /** A stable name for the checks. */
  id: string;
  feature: string;
  why: string;
}

export function probe(scope: object = globalThis): Missing[] {
  const missing: Missing[] = [];
  const g = scope as Record<string, unknown>;
  const nav = (g["navigator"] ?? {}) as Navigator;
  const need = (ok: boolean, id: string, feature: string, why: string) =>
    ok || missing.push({ id, feature, why });
  need("VideoDecoder" in g, "webcodecs", t("app.need.webcodecs"), t("app.need.webcodecs.why"));
  need(
    "AudioWorkletNode" in g,
    "audioWorklet",
    t("app.need.audioWorklet"),
    t("app.need.audioWorklet.why"),
  );
  need(
    g["crossOriginIsolated"] === true && "SharedArrayBuffer" in g,
    "sharedMemory",
    t("app.need.sharedMemory"),
    t("app.need.sharedMemory.why"),
  );
  // The preview and export draw in workers, on a canvas handed to them.
  need(
    "OffscreenCanvas" in g,
    "offscreenCanvas",
    t("app.need.offscreenCanvas"),
    t("app.need.offscreenCanvas.why"),
  );
  need(
    typeof nav.storage?.getDirectory === "function",
    "opfs",
    t("app.need.opfs"),
    t("app.need.opfs.why"),
  );
  const FileHandle = g["FileSystemFileHandle"] as { prototype: object } | undefined;
  need(
    FileHandle !== undefined && "createWritable" in FileHandle.prototype,
    "writableFiles",
    t("app.need.writableFiles"),
    t("app.need.writableFiles.why"),
  );
  need("locks" in nav, "locks", t("app.need.locks"), t("app.need.locks.why"));
  need(
    "BroadcastChannel" in g,
    "broadcastChannel",
    t("app.need.broadcastChannel"),
    t("app.need.broadcastChannel.why"),
  );
  return missing;
}
