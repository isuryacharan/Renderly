#!/usr/bin/env node
// renderly-pack: the pack tooling (packages/cli). Runs the TypeScript sources directly through
// Node's own type stripping (ts-hooks.mjs), so there is no build step. See `renderly-pack help`.

import { register } from "node:module";

register("./ts-hooks.mjs", import.meta.url);
const { run } = await import("../src/main.ts");
process.exitCode = await run(process.argv.slice(2));
