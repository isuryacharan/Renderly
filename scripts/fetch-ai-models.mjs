// Fetches models of the catalogue (packages/ai/models.json) into test-media/models/, so the
// browser scenarios and the benchmark serve them from this machine (the dev server is their model
// source) instead of the network.
// Each file is checked against the size and SHA-256 the catalogue pins.
//
//   node scripts/fetch-ai-models.mjs                     whisper-base
//   node scripts/fetch-ai-models.mjs whisper-small ...   other models
//   node scripts/fetch-ai-models.mjs modnet              the person model (S11.1)
//   node scripts/fetch-ai-models.mjs --pin <ids>         write sizes and hashes into the catalogue
//
// The source is the catalogue's default (a pinned revision on Hugging Face) unless
// RENDERLY_MODEL_SOURCE names another base URL.

import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const root = join(import.meta.dirname, "..");
const cataloguePath = join(root, "packages", "ai", "models.json");
const catalogue = JSON.parse(readFileSync(cataloguePath, "utf8"));
const pin = process.argv.includes("--pin");
const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const source = process.env.RENDERLY_MODEL_SOURCE ?? catalogue.source;

/** Laid out as the source is (<repo>/resolve/<revision>/<file>), so the folder can be the source. */
export const modelDir = (model) =>
  join(root, "test-media", "models", ...model.repo.split("/"), "resolve", model.revision);

async function hashFile(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

async function fetchModel(model) {
  const dir = modelDir(model);
  for (const file of model.files) {
    const target = join(dir, file.path);
    if (!existsSync(target) || (file.size && statSync(target).size !== file.size)) {
      mkdirSync(dirname(target), { recursive: true });
      const url = `${source}${model.repo}/resolve/${model.revision}/${file.path}`;
      console.log(`fetching ${url}`);
      const response = await fetch(url);
      if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
      await pipeline(Readable.fromWeb(response.body), createWriteStream(`${target}.part`));
      renameSync(`${target}.part`, target);
    }
    const size = statSync(target).size;
    const sha256 = await hashFile(target);
    if (pin) Object.assign(file, { size, sha256 });
    else if (file.sha256 !== sha256 || file.size !== size)
      throw new Error(
        `${model.id} ${file.path}: size ${size} sha256 ${sha256} is not the pinned copy`,
      );
    console.log(`${model.id} ${file.path} ${size} ${sha256}`);
  }
}

for (const model of [...catalogue.speech, ...catalogue.person].filter((m) =>
  (ids.length ? ids : ["whisper-base"]).includes(m.id),
))
  await fetchModel(model);
if (pin) writeFileSync(cataloguePath, `${JSON.stringify(catalogue, null, 2)}\n`);
