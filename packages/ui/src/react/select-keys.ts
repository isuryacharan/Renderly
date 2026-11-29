// The keyboard logic of the select (select.tsx), kept free of the DOM so it can be unit tested.
// Options are given as labels with a disabled flag; disabled options are never highlighted.

export interface KeyOption {
  label: string;
  disabled?: boolean | undefined;
}

/** How long typed letters keep adding to one search, in milliseconds. */
export const TYPEAHEAD_MS = 500;

const enabled = (options: readonly KeyOption[]) =>
  options.flatMap((o, i) => (o.disabled ? [] : [i]));

/**
 * Where a navigation key moves the highlight from `current` (-1: none): ArrowDown and ArrowUp
 * one enabled option (stopping at the ends, as a system list does), Home and End to the first
 * and last, PageDown and PageUp ten options. Null for any other key.
 */
export function moveHighlight(
  options: readonly KeyOption[],
  current: number,
  key: string,
): number | null {
  const indices = enabled(options);
  const first = indices[0];
  const last = indices[indices.length - 1];
  if (first === undefined || last === undefined) return null;
  const at = indices.indexOf(current);
  switch (key) {
    case "Home":
      return first;
    case "End":
      return last;
    case "ArrowDown":
      return at < 0 ? first : (indices[Math.min(indices.length - 1, at + 1)] ?? last);
    case "ArrowUp":
      return at < 0 ? last : (indices[Math.max(0, at - 1)] ?? first);
    case "PageDown":
      return at < 0 ? first : (indices[Math.min(indices.length - 1, at + 10)] ?? last);
    case "PageUp":
      return at < 0 ? last : (indices[Math.max(0, at - 10)] ?? first);
    default:
      return null;
  }
}

/**
 * The option typed letters find: the first enabled option whose label starts with `search`
 * (case and accents aside), looking from the one after `current` and wrapping round. A search
 * of one letter repeated ("bbb") cycles through the options starting with that letter, as a
 * system list does. Null when nothing matches.
 */
export function typeahead(
  options: readonly KeyOption[],
  current: number,
  search: string,
): number | null {
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();
  const typed = fold(search);
  if (!typed) return null;
  const repeated = [...typed].every((c) => c === typed[0]);
  const n = options.length;
  // A longer search stays on the current option while it still matches.
  const start = repeated ? current + 1 : Math.max(0, current);
  const wanted = repeated ? typed[0] : typed;
  for (let step = 0; step < n; step++) {
    const i = (((start + step) % n) + n) % n;
    const option = options[i];
    if (option && !option.disabled && fold(option.label).startsWith(wanted ?? "")) return i;
  }
  return null;
}
