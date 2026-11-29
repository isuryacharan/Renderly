// Regenerates docs/packs/schema/*.schema.json by running their test in write mode.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..", "..");
const result = spawnSync("pnpm vitest run packages/packs/src/json-schema.test.ts", {
  cwd: root,
  shell: true,
  stdio: "inherit",
  env: { ...process.env, UPDATE_SCHEMA: "1" },
});
process.exit(result.status ?? 1);
