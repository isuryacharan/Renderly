// Signed indexes: a signature made with a key the app trusts passes; a changed index, a changed
// signature, an unknown key, a missing signature and an unreadable one are each refused.
// Keys here are made for the test run only (TEST keys, never used anywhere else).

import { describe, expect, it } from "vitest";
import { CATALOGUE_FORMAT, CATALOGUE_VERSION } from "./catalogue";
import {
  fromBase64,
  generateSigningKeys,
  keyIdOf,
  publicKeyOf,
  signIndex,
  toBase64,
  verifyIndexSignature,
} from "./signature";
import { readStoreIndex as verifyIndex, verifyIndex as storeVerify } from "./store";

const encoder = new TextEncoder();
const index = encoder.encode(
  JSON.stringify({
    format: CATALOGUE_FORMAT,
    formatVersion: CATALOGUE_VERSION,
    packs: [],
    items: [],
  }),
);

describe("index signatures", () => {
  it("passes an index signed by a trusted key, and names the key", async () => {
    const TEST = await generateSigningKeys();
    const signature = await signIndex(index, TEST.privateKey);
    const check = await verifyIndexSignature(index, signature, [TEST.publicKey]);
    expect(check).toEqual({ ok: true, keyId: await keyIdOf(TEST.publicKey) });
    const read = await verifyIndex(index, signature, [TEST.publicKey]);
    expect(read.ok && read.index.packs).toEqual([]);
    expect(await publicKeyOf(TEST.privateKey)).toBe(TEST.publicKey);
    // Keys rotate: the signing key may be any of several trusted ones.
    const other = await generateSigningKeys();
    expect(
      (await verifyIndexSignature(index, signature, [other.publicKey, TEST.publicKey])).ok,
    ).toBe(true);
  });

  it("refuses an index changed after signing, by one byte", async () => {
    const TEST = await generateSigningKeys();
    const signature = await signIndex(index, TEST.privateKey);
    const changed = index.slice();
    changed[changed.length - 2] = (changed[changed.length - 2] as number) ^ 1;
    const check = await verifyIndexSignature(changed, signature, [TEST.publicKey]);
    expect(check).toEqual({
      ok: false,
      reason: "the signature does not match the index (it was changed after signing)",
    });
    expect((await verifyIndex(changed, signature, [TEST.publicKey])).ok).toBe(false);
  });

  it("refuses a changed signature, an untrusted key, no signature and a broken file", async () => {
    const TEST = await generateSigningKeys();
    const signature = await signIndex(index, TEST.privateKey);
    const file = JSON.parse(new TextDecoder().decode(signature)) as { signature: string };
    const bytes = fromBase64(file.signature) as Uint8Array;
    bytes[0] = (bytes[0] as number) ^ 0x80;
    const forged = encoder.encode(JSON.stringify({ ...file, signature: toBase64(bytes) }));
    expect(await verifyIndexSignature(index, forged, [TEST.publicKey])).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/does not match/),
    });
    const stranger = await generateSigningKeys();
    const theirs = await signIndex(index, stranger.privateKey);
    expect(await verifyIndexSignature(index, theirs, [TEST.publicKey])).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/not trusted/),
    });
    expect(await verifyIndexSignature(index, null, [TEST.publicKey])).toEqual({
      ok: false,
      reason: "the index is not signed",
    });
    expect(await verifyIndexSignature(index, signature, [])).toEqual({
      ok: false,
      reason: "no signing key is trusted",
    });
    expect(await verifyIndexSignature(index, encoder.encode("{}"), [TEST.publicKey])).toEqual({
      ok: false,
      reason: "the signature file is not one",
    });
    expect((await verifyIndexSignature(index, signature, ["not a key"])).ok).toBe(false);
  });

  it("refuses a signed file that is not a pack index", async () => {
    const TEST = await generateSigningKeys();
    const other = encoder.encode('{"hello":1}');
    const read = await verifyIndex(other, await signIndex(other, TEST.privateKey), [
      TEST.publicKey,
    ]);
    expect(read).toEqual({ ok: false, reason: "it is not a pack index" });
  });

  it("the store's hook: with a key configured, unsigned and badly signed are refused", async () => {
    const TEST = await generateSigningKeys();
    const signature = await signIndex(index, TEST.privateKey);
    expect(await storeVerify(index, signature, [TEST.publicKey])).toEqual({ ok: true });
    expect(await storeVerify(index, null, [TEST.publicKey])).toEqual({
      ok: false,
      reason: "the index is not signed",
    });
    const changed = encoder.encode(new TextDecoder().decode(index).replace("[]", "[ ]"));
    expect((await storeVerify(changed, signature, [TEST.publicKey])).ok).toBe(false);
    // No key configured (a build without one): the archive hashes are the only check.
    expect(await storeVerify(index, null)).toEqual({ ok: true });
  });
});
