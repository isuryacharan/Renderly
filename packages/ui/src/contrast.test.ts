// Colour contrast of the tokens (S2.11's accessibility pass), in both themes: text against the
// surfaces it sits on (WCAG 2.1 AA: 4.5:1), and the focus ring and the accent against theirs
// (non-text, 3:1). Disabled text is exempt, as WCAG allows.

import { describe, expect, it } from "vitest";
import { colors, themeIds, type ColorToken } from "./tokens";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES: ColorToken[] = ["bg", "surface", "surfaceRaised", "field"];
const TEXT: ColorToken[] = ["text", "textSecondary", "textTertiary", "accentText", "danger"];
/** Non-text marks and the surfaces their usage notes promise 3:1 on. */
const MARKS: [ColorToken, ColorToken[]][] = [
  ["focus", SURFACES],
  ["accent", SURFACES],
  ["borderStrong", ["surface", "surfaceRaised", "field"]],
];

describe.each(themeIds)("token contrast, %s theme", (theme) => {
  const c = colors[theme];
  it.each(TEXT.flatMap((fg) => SURFACES.map((bg) => [fg, bg] as const)))(
    "%s on %s is at least 4.5:1",
    (fg, bg) => {
      expect(contrast(c[fg], c[bg])).toBeGreaterThanOrEqual(4.5);
    },
  );
  it("text on the accent is at least 4.5:1", () => {
    expect(contrast(c.onAccent, c.accent)).toBeGreaterThanOrEqual(4.5);
  });
  it.each(MARKS.flatMap(([fg, on]) => on.map((bg) => [fg, bg] as const)))(
    "%s on %s is at least 3:1",
    (fg, bg) => {
      expect(contrast(c[fg], c[bg])).toBeGreaterThanOrEqual(3);
    },
  );
});
