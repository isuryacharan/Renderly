// A small client for Renderly's automation interface (docs/automation/README.md), for Node 22.
// It needs nothing but the folder the person picked. Copy it, or write the same in any language.
//
//   import { connect } from "./client.mjs";
//   const renderly = await connect("C:/work/scripting");
//   const { result, revision } = await renderly.call("summary");

import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads a JSON file that may not be there, or not be whole, yet. */
async function readJson(path, timeout) {
  for (const end = Date.now() + timeout; ; await wait(50)) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      if (Date.now() > end) throw new Error(`No ${path} after ${timeout} ms`, { cause: error });
    }
  }
}

/** Connects to the folder the person picked when turning automation on. */
export async function connect(picked, { timeout = 60_000 } = {}) {
  const folder = join(picked, "renderly-automation");
  const session = await readJson(join(folder, "session.json"), timeout);
  return {
    folder,
    session,
    /** Sends one request and gives its reply; `id` makes a retry safe. */
    async call(method, params = {}, id = randomUUID()) {
      const request = join(folder, "requests", `${id}.json`);
      // Written under another name first, so the app never sees half a request.
      await writeFile(
        `${request}.part`,
        JSON.stringify({ session: session.session, method, params }),
      );
      await rename(`${request}.part`, request);
      const path = join(folder, "replies", `${id}.json`);
      const reply = await readJson(path, timeout);
      await rm(path, { force: true });
      return reply;
    },
  };
}

/** An id for something new: 16 random characters, as `capabilities` describes. */
export function createId() {
  const letters = "0123456789abcdefghjkmnpqrstvwxyz";
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => letters[b & 31]).join("");
}
