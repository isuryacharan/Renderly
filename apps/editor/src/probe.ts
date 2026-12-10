// What the app needs from the browser, checked at start-up. A missing feature stops the app
// with a plain message instead of failing later in the middle of an edit. WebGL 2 is not among
// them: without it projects can still be managed on the home screen, and the editor says what
// is wrong and how to fix it (decision record 0021; gpu/webgl.ts). Nor are the features the app
// can do without (the save and folder pickers, the video encoder, …): they are gated one by one
// with what happens instead (capabilities/features.ts, decision record 0026).

export interface Missing {
  feature: string;
  why: string;
}

export function probe(): Missing[] {
  const missing: Missing[] = [];
  const need = (ok: boolean, feature: string, why: string) => ok || missing.push({ feature, why });
  const g = globalThis as Record<string, unknown>;
  need("VideoDecoder" in g, "WebCodecs", "to decode video");
  need("AudioWorkletNode" in g, "Audio worklets", "to play sound in time with the picture");
  need(
    g["crossOriginIsolated"] === true && "SharedArrayBuffer" in g,
    "Shared memory",
    "to keep sound and picture in sync",
  );
  need(
    typeof navigator.storage?.getDirectory === "function",
    "Browser file storage",
    "to keep projects",
  );
  need(
    typeof FileSystemFileHandle !== "undefined" &&
      "createWritable" in FileSystemFileHandle.prototype,
    "Writable files",
    "to save projects safely",
  );
  need("locks" in navigator, "Web Locks", "so two tabs never edit one project at once");
  need("BroadcastChannel" in g, "Tab messaging", "so other tabs see your changes");
  return missing;
}
