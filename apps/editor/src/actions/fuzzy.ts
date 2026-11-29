// Fuzzy matching for the command palette: every character of the query must appear in the text in
// order, ignoring case. Matches score higher at the start of words and in unbroken runs, so
// "split" finds "Split at the playhead" before "Select all in the playlist".

/** The score of a match, higher is better, or null when the text does not match. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (q.length === 0) return 0;
  const t = text.toLowerCase();
  // Try each place the first character appears ("pl" in "Split at the playhead" is best at
  // "playhead", not in "Split"), then match the rest from there, leftmost first.
  let best: number | null = null;
  for (let first = t.indexOf(q[0] ?? ""); first >= 0; first = t.indexOf(q[0] ?? "", first + 1)) {
    const score = scoreFrom(q, t, first);
    if (score !== null && (best === null || score > best)) best = score;
  }
  return best;
}

function scoreFrom(q: string, t: string, first: number): number | null {
  let score = 0;
  let from = 0;
  let previous = -2;
  for (let i = 0; i < q.length; i++) {
    const at = i === 0 ? first : t.indexOf(q[i] ?? "", from);
    if (at < 0) return null;
    const wordStart = at === 0 || /[\s\-./(]/.test(t[at - 1] ?? "");
    score += 1;
    if (wordStart) score += 4;
    if (at === previous + 1) score += 3;
    if (at === 0) score += 2;
    // Characters skipped cost a little, so tighter matches win.
    score -= Math.min(3, (at - from) * 0.1);
    previous = at;
    from = at + 1;
  }
  return score;
}

/** The query's words each matched against the text: a word may match anywhere, in any order. */
export function wordsScore(query: string, text: string): number | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const whole = fuzzyScore(query, text);
  let total = 0;
  for (const word of words) {
    const score = fuzzyScore(word, text);
    if (score === null) return whole;
    total += score;
  }
  return Math.max(total, whole ?? -Infinity);
}
