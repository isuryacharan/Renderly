// Module hooks that let plain Node run the workspace's TypeScript sources without a build step.
// - resolve: the sources import each other without file extensions (they are written for a
//   bundler), so a relative import that does not resolve is tried again with ".ts" and "/index.ts".
// - load: a .ts file is turned into JavaScript by Node's own `stripTypeScriptTypes` in "transform"
//   mode (Node's default type stripping refuses parameter properties, which the sources use).
// Nothing is bundled or written to disk; no dependency is needed.

import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

// Node marks `stripTypeScriptTypes` experimental and says so on every run; that line is noise for
// people using the CLI (and for tools reading its output), so only that warning is dropped.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = (warning, ...rest) => {
  if (String(warning).includes("stripTypeScriptTypes")) return;
  emitWarning(warning, ...rest);
};

export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    const relative = specifier.startsWith("./") || specifier.startsWith("../");
    const missing = ["ERR_MODULE_NOT_FOUND", "ERR_UNSUPPORTED_DIR_IMPORT"].includes(error?.code);
    if (!relative || !missing) throw error;
    for (const suffix of [".ts", "/index.ts"]) {
      try {
        return await next(specifier + suffix, context);
      } catch {
        // try the next form
      }
    }
    throw error;
  }
}

export async function load(url, context, next) {
  if (!url.startsWith("file:") || !url.endsWith(".ts")) return next(url, context);
  const source = await readFile(new URL(url), "utf8");
  return {
    format: "module",
    source: stripTypeScriptTypes(source, { mode: "transform", sourceUrl: url }),
    shortCircuit: true,
  };
}
