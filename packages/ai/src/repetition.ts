// Whisper's known failure: on hard audio (noise, music, a language it knows less well) it can fall
// into a loop and write the same word or phrase until its token limit. The loop is caught while
// decoding (the tokens so far end in the same n-gram repeated), decoding is ended there, and the
// window is tried again with repeats discouraged. Whatever repeats remain are collapsed. Pure.

/** How many times an n-gram must repeat back to back to count as a loop. */
function loopRepeats(n: number): number {
  return n <= 2 ? 8 : n <= 4 ? 4 : 3;
}

/** Whether `tokens` end in one n-gram (n from 1 to 16) repeated back to back as a loop does. */
export function endsInLoop(tokens: readonly number[]): boolean {
  for (let n = 1; n <= 16; n++) {
    const times = loopRepeats(n);
    if (tokens.length < n * times) continue;
    const end = tokens.length;
    let loop = true;
    for (let r = 1; r < times && loop; r++)
      for (let i = 0; i < n; i++)
        if (tokens[end - 1 - i] !== tokens[end - 1 - i - r * n]) {
          loop = false;
          break;
        }
    if (loop) return true;
  }
  return false;
}

/**
 * Collapses runs of the same n-gram of words (n from 1 to 8) repeated more than three times back
 * to back into one. People say "no, no, no"; they do not say it ten times.
 */
export function collapseRepeats<W extends { text: string }>(words: readonly W[]): W[] {
  const out = [...words];
  const key = (w: W) => w.text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  for (let n = 1; n <= 8; n++) {
    for (let at = 0; at + n <= out.length; at++) {
      let repeats = 1;
      for (;;) {
        const next = at + repeats * n;
        if (next + n > out.length) break;
        let same = true;
        for (let i = 0; i < n && same; i++)
          same = key(out[at + i] as W) === key(out[next + i] as W);
        if (!same) break;
        repeats++;
      }
      if (repeats > 3) out.splice(at + n, (repeats - 1) * n);
    }
  }
  return out;
}
