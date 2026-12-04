// The pack catalogue (owner's request of 2026-11-30): the app's own packs (packs/builtin) and the
// example packs (docs/packs/examples) are served as static files instead of being bundled into
// the page. At `packs/` the app finds:
//
// - `index.json`: every pack (id, version, content hash, archive) and item (kind, name, category,
//   still and animated preview), and `search.json`, made by `publishCatalogue` (@renderly/packs),
//   the same code the pack registry's publish job runs (S3.7), so there is one way to make an
//   index. Small: names only. Not signed: it comes from the app's own server, like its code.
// - `<id>@<version>.zip`: each pack's files, fetched when the pack is first used.
// - `previews/<id>@<version>/<item>.webp|.webm`: stills and looping previews made by
//   `scripts/make-pack-previews.mjs` (kept in packs/previews/items/, outside the packs, so a
//   shipped pack never changes).
//
// The dev server builds them on request (a pack edited while it runs is picked up on the next
// index request); production builds write them into the output. The service worker precaches the
// index only; archives and previews are kept once fetched (pwa/sw.js).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Connect, Plugin } from "vite";
import type { CatalogueSource } from "../../../packages/packs/src/catalogue";
import {
  INDEX_FILE,
  publishCatalogue,
  type PublishOutput,
} from "../../../packages/packs/src/publish";

const REPO = join(import.meta.dirname, "../../..");
const PREVIEWS = join(REPO, "packs/previews/items");

function readFolder(root: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(root, path).replace(/\\/g, "/")] = new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  return out;
}

const folders = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => statSync(join(dir, name)).isDirectory())
        .sort()
        .map((name) => join(dir, name))
    : [];

/** The packs the app offers: its own first, then the examples. */
export function catalogueSources(): CatalogueSource[] {
  return [
    ...folders(join(REPO, "packs/builtin")).map((dir) => ({
      files: readFolder(dir),
      builtin: true,
    })),
    ...folders(join(REPO, "docs/packs/examples")).map((dir) => ({
      files: readFolder(dir),
      builtin: false,
    })),
  ];
}

/** The preview files made for an item, as URLs relative to the index. */
function media(pack: string, version: string, item: string) {
  const out: { thumbnail?: string; preview?: string } = {};
  const base = `${pack}@${version}/${item}`;
  if (existsSync(join(PREVIEWS, `${base}.webp`))) out.thumbnail = `previews/${base}.webp`;
  if (existsSync(join(PREVIEWS, `${base}.webm`))) out.preview = `previews/${base}.webm`;
  return out;
}

export async function buildPackCatalogue(): Promise<PublishOutput> {
  const build = await publishCatalogue({ sources: catalogueSources(), media });
  if (build.problems.length > 0)
    throw new Error(`A pack the app ships does not validate:\n${build.problems.join("\n")}`);
  return build;
}

const TYPES: Record<string, string> = {
  json: "application/json",
  zip: "application/zip",
  webp: "image/webp",
  webm: "video/webm",
};

export function packCatalogue(): Plugin {
  let latest: Promise<PublishOutput> | null = null;
  const serve: Connect.NextHandleFunction = (req, res, next) => {
    const path = decodeURIComponent((req.url ?? "").split("?")[0] ?? "");
    const send = (body: Uint8Array | string, name: string) => {
      res.setHeader(
        "Content-Type",
        TYPES[name.split(".").pop() ?? ""] ?? "application/octet-stream",
      );
      res.setHeader("Cache-Control", "no-cache");
      res.end(body);
    };
    void (async () => {
      // A new index request builds again (a pack edited while the server runs is picked up).
      if (path === `/${INDEX_FILE}`) latest = buildPackCatalogue();
      // The index, the search index and the archives.
      const file = /^\/([^/]+\.(?:json|zip))$/.exec(path)?.[1];
      if (file) {
        latest ??= buildPackCatalogue();
        const bytes = (await latest).files.get(file);
        if (bytes) return send(bytes, file);
      }
      const preview = /^\/previews\/([^/]+@[^/]+\/[^/]+\.(?:webp|webm))$/.exec(path)?.[1];
      if (preview && !preview.includes("..") && existsSync(join(PREVIEWS, preview)))
        return send(new Uint8Array(readFileSync(join(PREVIEWS, preview))), preview);
      next();
    })().catch((error: unknown) => {
      res.statusCode = 500;
      res.end(error instanceof Error ? error.message : String(error));
    });
  };
  return {
    name: "renderly-pack-catalogue",
    configureServer(server) {
      server.middlewares.use("/packs", serve);
    },
    async generateBundle() {
      const { index, files } = await buildPackCatalogue();
      for (const [name, bytes] of files)
        this.emitFile({ type: "asset", fileName: `packs/${name}`, source: bytes });
      for (const item of index.items)
        for (const file of [item.thumbnail, item.preview])
          if (file)
            this.emitFile({
              type: "asset",
              fileName: `packs/${file}`,
              source: new Uint8Array(readFileSync(join(PREVIEWS, file.slice("previews/".length)))),
            });
    },
  };
}
