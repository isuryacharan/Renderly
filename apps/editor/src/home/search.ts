// Finding projects on the home screen by name (R.1): every word typed must appear in the name,
// in any order, ignoring case and accents ("cafe" finds "Café trip").

/** A name or query folded for comparing: lower case, accents taken off, spaces collapsed. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** The entries whose name holds every word of `query`, in their order; all of them for "". */
export function matchProjects<T>(
  entries: readonly T[],
  query: string,
  name: (entry: T) => string,
): T[] {
  const words = fold(query).split(" ").filter(Boolean);
  if (words.length === 0) return [...entries];
  return entries.filter((entry) => {
    const folded = fold(name(entry));
    return words.every((word) => folded.includes(word));
  });
}
