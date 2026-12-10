// Which verify steps a change needs (`pnpm verify --changed`). Pure, so it is unit-tested
// (verify-select.test.mjs) without running anything.
//
// Each changed path is matched against RULES, first match wins, and adds the suites it names.
// A path no rule knows runs everything: a new kind of file is never skipped by accident. The
// static checks, unit tests and the build always run. The full `pnpm verify` stays the rule
// before merging a batch and for engine or playback changes (AGENTS.md).

/** Every suite `--changed` can choose. The static checks and build are not in it: they always run. */
export const SUITES = [
  "storage",
  "editor",
  "media",
  "timeline",
  "golden",
  "export",
  "app",
  "text",
  "gpu",
  "ai",
  "m4",
  // The production build under its own headers: the content security policy, updates, problem reports.
  "release",
  // The timeline suite again as on a slow machine: races in playback and the engine.
  "slow",
  // CI's software-GPU and software-video runs.
  "golden-sw",
  "export-sw",
  "a11y-sw",
  "text-sw",
];

const ALL = SUITES;
/** What any change to the editor's interface can break. */
const UI = ["editor", "timeline", "app", "a11y-sw"];
/** What a change to drawing can break: the frame is compared with the CPU reference and export. */
const PICTURE = ["golden", "golden-sw", "timeline", "export", "export-sw", "app"];

/** [pattern, suites], first match wins. Paths are repo-relative with forward slashes. */
export const RULES = [
  // Words only: nothing runs but the static checks.
  [/^(docs\/(?!schema\/)|registry\/).*\.md$/, []],
  [/^[^/]+\.md$/, []],
  [/^docs\/design-system\//, []],
  [/^docs\/decisions\//, []],
  // Generated JSON Schema: the unit tests check it is current.
  [/^docs\/(schema|packs\/schema)\//, []],
  [/^docs\/packs\//, ["golden", "timeline"]],

  // The engine, media and sound: playback timing, so everything, the slow pass included.
  [/^packages\/(engine|media|audio)\//, ALL],
  // The core feeds every view of the project.
  [/^packages\/core\//, ALL],
  [/^packages\/(text|fonts)\//, ["text", "text-sw", ...PICTURE, "ai", "m4"]],
  [/^packages\/(packs|cli)\//, [...PICTURE, "timeline"]],
  [/^packs\//, [...PICTURE]],
  [/^packages\/storage\//, ["storage", "editor", "media", "timeline", "app"]],
  [/^packages\/ai\//, ["ai", "m4"]],
  // The design system: every screen.
  [/^packages\/ui\//, [...UI, "gpu"]],

  // The editor, by area.
  [/^apps\/editor\/src\/(viewer|engine)\//, [...UI, "slow", "gpu", "export"]],
  [/^apps\/editor\/src\/timeline\//, [...UI, "slow", "gpu"]],
  [/^apps\/editor\/src\/export\//, [...UI, "export", "export-sw"]],
  [/^apps\/editor\/src\/gpu\//, [...UI, "gpu"]],
  [/^apps\/editor\/src\/(captions|speech|ai)\//, [...UI, "ai", "m4"]],
  [/^apps\/editor\/src\/(text|fonts)\//, [...UI, "text", "ai"]],
  [/^apps\/editor\/src\/(effects|items|luts|colour|studio|store)\//, [...UI, ...PICTURE]],
  [/^apps\/editor\/src\/(media|bin)\//, [...UI, "media"]],
  [/^apps\/editor\/(packs|pwa)\//, [...UI, ...PICTURE, "release"]],
  [/^apps\/editor\/src\/(update|diagnostics)\//, [...UI, "release"]],
  [/^apps\/editor\/src\//, [...UI, "media", "gpu"]],
  [/^apps\/editor\/[^/]+\.html$/, [...UI, "media", "storage"]],
  // The spike holds the golden-frame page and the storage lab.
  [/^apps\/spike\/src\/golden/, ["golden", "golden-sw"]],
  [/^apps\/spike\//, ["golden", "golden-sw", "storage"]],
  [/^apps\/store-site\//, ["timeline"]],

  // A suite's own script runs that suite (and its software-GPU run).
  [/^scripts\/storage-e2e\.mjs$/, ["storage"]],
  [/^scripts\/editor-e2e\.mjs$/, ["editor"]],
  [/^scripts\/media-e2e\.mjs$/, ["media"]],
  [/^scripts\/timeline-e2e\.mjs$/, ["timeline", "slow"]],
  [/^scripts\/text-editing-scenario\.mjs$/, ["timeline"]],
  [/^scripts\/registry-flow\.mjs$/, ["timeline"]],
  [/^scripts\/golden-e2e\.mjs$/, ["golden", "golden-sw"]],
  [/^scripts\/export-e2e\.mjs$/, ["export", "export-sw"]],
  [/^scripts\/app-e2e\.mjs$/, ["app", "a11y-sw"]],
  [/^scripts\/text-e2e\.mjs$/, ["text", "text-sw"]],
  [/^scripts\/gpu-e2e\.mjs$/, ["gpu"]],
  [/^scripts\/ai-e2e\.mjs$/, ["ai", "m4"]],
  [/^scripts\/release(-e2e)?(\.test)?\.mjs$/, ["release"]],
  // Helpers shared by several suites: the suites that import them.
  [/^scripts\/tabs\.mjs$/, ["timeline", "app", "ai"]],
  [/^scripts\/fetch-fonts\.mjs$/, ["text", "text-sw"]],
  // Verify itself: its unit test covers the selection; the static checks cover the rest.
  [/^scripts\/verify(-select)?(\.test)?\.mjs$/, []],
  // Suites verify does not run, benchmarks and asset makers: nothing here to check.
  [/^scripts\/(lowspec-e2e|scripted-e2e|bench|bench-speech|make-[\w-]+|fetch-ai-models)\.mjs$/, []],
  // The filters' colour math (its unit test runs with the unit tests; what it writes is under
  // packs/, which has a rule of its own) and the launch-content review, a tool run by hand.
  [/^scripts\/(filter-luts(\.test)?|review-builtin-items)\.mjs$/, []],
  // The unit tests' own configuration: the unit tests always run.
  [/^vitest\.config\.ts$/, []],
  [/^\.github\//, []],
  [/^\.claude\//, []],
  [/^\.(gitignore|gitattributes|prettierignore|editorconfig)$/, []],
];

/**
 * The suites a set of changed files needs, and why: `suites` in SUITES order, `reasons` mapping
 * each chosen suite to the first file that chose it, `unknown` the files no rule knew (they chose
 * everything).
 */
export function selectSuites(files) {
  const chosen = new Map();
  const unknown = [];
  for (const raw of files) {
    const file = raw.replaceAll("\\", "/");
    const rule = RULES.find(([pattern]) => pattern.test(file));
    const suites = rule ? rule[1] : ALL;
    if (!rule) unknown.push(file);
    for (const suite of suites) if (!chosen.has(suite)) chosen.set(suite, file);
  }
  return {
    suites: SUITES.filter((s) => chosen.has(s)),
    reasons: Object.fromEntries(SUITES.filter((s) => chosen.has(s)).map((s) => [s, chosen.get(s)])),
    unknown,
  };
}
