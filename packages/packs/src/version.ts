// Pack versions and the `requires.renderly` range.
//
// A pack version is exactly MAJOR.MINOR.PATCH (no pre-release or build part): a published
// version never changes, and projects pin it next to a content hash (core's `PackRef`).
// A range is one or more comparators separated by spaces, all of which must hold:
// `>=1.0`, `>1.2.3`, `<2`, `<=1.4`, `=1.0.0` (or a bare version), `^1.2` (same major) and
// `~1.2` (same minor). Missing minor or patch parts count as 0.

export type Version = readonly [major: number, minor: number, patch: number];

const PART = "(0|[1-9]\\d{0,8})";
export const VERSION_PATTERN = new RegExp(`^${PART}\\.${PART}\\.${PART}$`);
const PARTIAL = new RegExp(`^${PART}(?:\\.${PART}(?:\\.${PART})?)?$`);

export function parseVersion(text: string): Version | null {
  const m = VERSION_PATTERN.exec(text);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

type Operator = ">=" | ">" | "<=" | "<" | "=" | "^" | "~";
interface Comparator {
  op: Operator;
  version: Version;
}

/** Parses a range, or returns the reason it is not one. */
export function parseRange(
  text: string,
): { ok: true; range: Comparator[] } | { ok: false; reason: string } {
  const parts = text.trim().split(/\s+/);
  if (parts.length === 0 || parts[0] === "") return { ok: false, reason: "is empty" };
  const range: Comparator[] = [];
  for (const part of parts) {
    const m = /^(>=|<=|>|<|=|\^|~)?(.*)$/.exec(part);
    const op = (m?.[1] ?? "=") as Operator;
    const v = PARTIAL.exec(m?.[2] ?? "");
    if (!v) return { ok: false, reason: `"${part}" is not a version comparator such as ">=1.0"` };
    range.push({ op, version: [Number(v[1]), Number(v[2] ?? 0), Number(v[3] ?? 0)] });
  }
  return { ok: true, range };
}

export function satisfies(version: Version, range: readonly Comparator[]): boolean {
  return range.every(({ op, version: v }) => {
    const c = compareVersions(version, v);
    switch (op) {
      case ">=":
        return c >= 0;
      case ">":
        return c > 0;
      case "<=":
        return c <= 0;
      case "<":
        return c < 0;
      case "=":
        return c === 0;
      case "^":
        return c >= 0 && version[0] === v[0];
      case "~":
        return c >= 0 && version[0] === v[0] && version[1] === v[1];
    }
  });
}
