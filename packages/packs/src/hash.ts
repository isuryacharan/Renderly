// A pack's content hash: what a project pins next to `id@version` (AGENTS rule 7), so a project
// can tell the copy of a pack it was made with from any other. SHA-256 over every file of the
// pack in path order, each as its path, a zero byte, its length in decimal, a zero byte and its
// bytes, written "sha256-" then base64. Files are read one at a time, never all at once.

import type { PackSource } from "./source";

const encoder = new TextEncoder();

/** The SHA-256 of some bytes as "sha256-" and base64 (a pack archive's own hash in the index). */
export async function sha256Of(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer),
  );
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `sha256-${btoa(binary)}`;
}

export async function packContentHash(source: PackSource): Promise<string> {
  const files = await source.files();
  const paths = [...files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const path of paths) {
    const data = await source.read(path);
    const head = encoder.encode(`${path}\0${data.byteLength}\0`);
    parts.push(head, data);
    total += head.byteLength + data.byteLength;
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", all));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `sha256-${btoa(binary)}`;
}
