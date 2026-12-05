// Which tabs fit a tab row, in order, with the rest behind a "More" menu. Pure, so it is tested
// without a browser.

export interface TabsFitInput {
  /** Width of each tab, in order. */
  widths: number[];
  /** Space between two tabs. */
  gap: number;
  /** Width the row has. */
  available: number;
  /** Width of the "More" button (with its gap before it), needed only when some tabs do not fit. */
  more: number;
  /** Index of the current tab, which always shows. */
  current: number;
}

/**
 * Indexes of the tabs shown, in order. All of them when they fit; otherwise the first ones that
 * fit beside the "More" button, with the current tab always among them (it takes the place of
 * the last ones when it lies further on). At least the current tab shows, however narrow the row.
 */
export function fitTabs({ widths, gap, available, more, current }: TabsFitInput): number[] {
  const all = widths.map((_, i) => i);
  const span = (indexes: number[]) =>
    indexes.reduce((sum, i) => sum + (widths[i] ?? 0), 0) + gap * Math.max(0, indexes.length - 1);
  if (span(all) <= available) return all;
  const room = available - more;
  const shown: number[] = [];
  for (const i of all) {
    if (span([...shown, i]) > room) break;
    shown.push(i);
  }
  if (current < 0 || current >= widths.length || shown.includes(current)) return shown;
  // The current tab lies past the ones that fit: drop from the end until it fits too.
  while (shown.length > 0 && span([...shown, current]) > room) shown.pop();
  return [...shown, current];
}
