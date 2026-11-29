// Licences a pack (or one of its items) may declare, as SPDX identifiers (spec §8.3).

/** Allowed for every item type. */
export const ALLOWED_LICENCES = [
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "CC-BY-4.0",
] as const;

/** Allowed only for fonts. Font items arrive with M4, so for now every pack that names it is refused. */
export const FONT_ONLY_LICENCES = ["OFL-1.1"] as const;

/** Licences whose items must carry an `attribution` line (shown in the Attributions panel). */
export const ATTRIBUTION_LICENCES = ["CC-BY-4.0"] as const;

export type Licence = (typeof ALLOWED_LICENCES)[number] | (typeof FONT_ONLY_LICENCES)[number];

export const LICENCES: readonly Licence[] = [...ALLOWED_LICENCES, ...FONT_ONLY_LICENCES];

export function requiresAttribution(licence: string): boolean {
  return (ATTRIBUTION_LICENCES as readonly string[]).includes(licence);
}
