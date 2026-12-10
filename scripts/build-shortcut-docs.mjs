// Regenerates docs/guide/shortcuts.md from the actions registry by running its test in write mode.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const result = spawnSync("pnpm vitest run apps/editor/src/actions/shortcut-docs.test.ts", {
  cwd: root,
  shell: true,
  stdio: "inherit",
  env: { ...process.env, UPDATE_DOCS: "1" },
});
process.exit(result.status ?? 1);
