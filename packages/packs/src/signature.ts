// Signed pack indexes (S3.7, docs/decisions/0010-registry.md). The registry's publish job signs
// the exact bytes of `index.json` with an Ed25519 key and writes the signature next to it as
// `index.json.sig`; the app checks it against the public keys it trusts before it reads a single
// field of the index. The index names every pack's content hash, and every copy of a pack is
// checked against that hash (resolve.ts), so one signature covers every archive the index lists.
//
// Ed25519 through WebCrypto: deterministic signatures, 32-byte keys, no parameters to get wrong,
// and supported by current Chrome and Edge, Firefox 129+, Safari 17+ and Node 22. A browser that
// cannot check Ed25519 refuses the index (it fails closed), it never skips the check.
//
// Keys travel as base64: the public key as its 32 raw bytes, the private key as PKCS #8. No DOM,
// no network here; the app and the CLI both use it.

import { parseCatalogue, type PackCatalogue } from "./catalogue";

export const SIGNATURE_FORMAT = "renderly-index-signature";
export const SIGNATURE_FORMAT_VERSION = 1;
export const SIGNATURE_ALGORITHM = "Ed25519";
/** The signature's file name, next to the index. */
export const SIGNATURE_FILE = "index.json.sig";

/** The contents of `index.json.sig`. */
export interface IndexSignature {
  format: typeof SIGNATURE_FORMAT;
  formatVersion: typeof SIGNATURE_FORMAT_VERSION;
  algorithm: typeof SIGNATURE_ALGORITHM;
  /** Which key signed (`keyIdOf` its public key), so keys can be rotated. */
  keyId: string;
  /** The Ed25519 signature of the index's bytes, base64. */
  signature: string;
}

export interface SigningKeys {
  /** The public key: 32 raw bytes, base64. Goes into the app and the registry's settings. */
  publicKey: string;
  /** The private key: PKCS #8, base64. A secret of the publish job only. */
  privateKey: string;
}

export type SignatureCheck = { ok: true; keyId: string } | { ok: false; reason: string };

export type IndexCheck =
  { ok: true; index: PackCatalogue; keyId: string } | { ok: false; reason: string };

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text.trim()), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** A copy WebCrypto accepts as a BufferSource whatever the array's backing buffer. */
const buffer = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;

/** A public key's id: "ed25519:" and the first 16 hex digits of the SHA-256 of its raw bytes. */
export async function keyIdOf(publicKey: string): Promise<string> {
  const raw = fromBase64(publicKey);
  if (!raw || raw.byteLength !== 32)
    throw new Error("not an Ed25519 public key (32 bytes, base64)");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(raw)));
  const hex = [...digest.subarray(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `ed25519:${hex}`;
}

/** A new key pair. The registry's real key is made once by the owner (docs/decisions/0010). */
export async function generateSigningKeys(): Promise<SigningKeys> {
  const pair = (await crypto.subtle.generateKey({ name: SIGNATURE_ALGORITHM }, true, [
    "sign",
    "verify",
  ])) as unknown as { publicKey: CryptoKey; privateKey: CryptoKey };
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return { publicKey: toBase64(publicKey), privateKey: toBase64(privateKey) };
}

/** The public key of a private key (so the publish job can say which key it signs with). */
export async function publicKeyOf(privateKey: string): Promise<string> {
  const raw = fromBase64(privateKey);
  if (!raw) throw new Error("the private key is not base64");
  // WebCrypto cannot derive a public key from a PKCS #8 Ed25519 key directly; its JWK form has
  // both halves ("x" is the public key).
  const key = await crypto.subtle.importKey("pkcs8", buffer(raw), SIGNATURE_ALGORITHM, true, [
    "sign",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  if (!jwk.x) throw new Error("the private key has no public half");
  const b64 = jwk.x.replace(/-/g, "+").replace(/_/g, "/");
  return b64 + "=".repeat((4 - (b64.length % 4)) % 4);
}

/** Signs an index's exact bytes; the contents of `index.json.sig`. */
export async function signIndex(indexBytes: Uint8Array, privateKey: string): Promise<Uint8Array> {
  const raw = fromBase64(privateKey);
  if (!raw) throw new Error("the private key is not base64");
  const key = await crypto.subtle.importKey("pkcs8", buffer(raw), SIGNATURE_ALGORITHM, false, [
    "sign",
  ]);
  const signature = new Uint8Array(
    await crypto.subtle.sign(SIGNATURE_ALGORITHM, key, buffer(indexBytes)),
  );
  const file: IndexSignature = {
    format: SIGNATURE_FORMAT,
    formatVersion: SIGNATURE_FORMAT_VERSION,
    algorithm: SIGNATURE_ALGORITHM,
    keyId: await keyIdOf(await publicKeyOf(privateKey)),
    signature: toBase64(signature),
  };
  return new TextEncoder().encode(`${JSON.stringify(file, null, 2)}\n`);
}

function parseSignature(bytes: Uint8Array): IndexSignature | null {
  try {
    const json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    if (typeof json !== "object" || json === null) return null;
    const s = json as Partial<IndexSignature>;
    if (
      s.format !== SIGNATURE_FORMAT ||
      s.formatVersion !== SIGNATURE_FORMAT_VERSION ||
      s.algorithm !== SIGNATURE_ALGORITHM ||
      typeof s.keyId !== "string" ||
      typeof s.signature !== "string"
    )
      return null;
    return s as IndexSignature;
  } catch {
    return null;
  }
}

/**
 * Checks that `signature` (the bytes of `index.json.sig`, or null when there is none) is a
 * signature of exactly `indexBytes` by one of `trustedKeys` (public keys, base64). Never throws.
 */
export async function verifyIndexSignature(
  indexBytes: Uint8Array,
  signature: Uint8Array | null,
  trustedKeys: readonly string[],
): Promise<SignatureCheck> {
  if (!signature) return { ok: false, reason: "the index is not signed" };
  if (trustedKeys.length === 0) return { ok: false, reason: "no signing key is trusted" };
  const parsed = parseSignature(signature);
  if (!parsed) return { ok: false, reason: "the signature file is not one" };
  const bytes = fromBase64(parsed.signature);
  if (!bytes || bytes.byteLength !== 64) return { ok: false, reason: "the signature is malformed" };
  let known = false;
  for (const publicKey of trustedKeys) {
    let keyId: string;
    try {
      keyId = await keyIdOf(publicKey);
    } catch {
      continue; // a malformed setting is skipped, not trusted
    }
    if (keyId !== parsed.keyId) continue;
    known = true;
    try {
      const key = await crypto.subtle.importKey(
        "raw",
        buffer(fromBase64(publicKey) as Uint8Array),
        SIGNATURE_ALGORITHM,
        false,
        ["verify"],
      );
      if (await crypto.subtle.verify(SIGNATURE_ALGORITHM, key, buffer(bytes), buffer(indexBytes)))
        return { ok: true, keyId };
    } catch (error) {
      return {
        ok: false,
        reason: `this browser cannot check Ed25519 signatures (${error instanceof Error ? error.message : String(error)})`,
      };
    }
  }
  return {
    ok: false,
    reason: known
      ? "the signature does not match the index (it was changed after signing)"
      : `the index was signed by a key that is not trusted (${parsed.keyId})`,
  };
}

/**
 * The one check before a store index is used: the signature over the exact bytes, then the
 * index's format. What the store (S3.8) and the catalogue call. Never throws.
 */
export async function verifyIndex(
  indexBytes: Uint8Array,
  signature: Uint8Array | null,
  trustedKeys: readonly string[],
): Promise<IndexCheck> {
  const signed = await verifyIndexSignature(indexBytes, signature, trustedKeys);
  if (!signed.ok) return signed;
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(indexBytes));
  } catch {
    return { ok: false, reason: "the index is not JSON" };
  }
  const index = parseCatalogue(json);
  if (!index) return { ok: false, reason: "it is not a pack index" };
  return { ok: true, index, keyId: signed.keyId };
}
