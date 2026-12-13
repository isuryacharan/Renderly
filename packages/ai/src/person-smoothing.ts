// Temporal smoothing of person masks: a fixed window of one source frame either side, so the
// result for a frame depends only on the file (AGENTS.md rule 4), never on what was played before.
//
// Two published ideas, both per texel:
//   - one-frame repair (MODNet, Ke et al. 2022, "one-frame delay"): where the frames before and
//     after agree and this one differs from both, it is a flicker and takes their mean;
//   - elsewhere the mask leans on each neighbour by how well they agree, and not at all where
//     they differ (the person moved): shimmer goes, nothing trails.

const AGREE = 26; // 0.1 of 255
const LEAN = 0.25;
const NEAR = 15; // 0.06
const FAR = 77; // 0.3

/** How much a neighbour `difference` away counts: LEAN when close, 0 from FAR on. */
const WEIGHTS = Float32Array.from({ length: 256 }, (_, d) => {
  const x = Math.min(1, Math.max(0, (d - NEAR) / (FAR - NEAR)));
  return LEAN * (1 - x * x * (3 - 2 * x));
});

/** The mask of a frame from its own and its neighbours' raw masks (null at the file's ends). */
export function smoothMask(
  before: Uint8Array | null,
  now: Uint8Array,
  after: Uint8Array | null,
): Uint8Array {
  const out = new Uint8Array(now.length);
  for (let i = 0; i < now.length; i++) {
    const n = now[i] as number;
    const p = before ? (before[i] as number) : n;
    const q = after ? (after[i] as number) : n;
    if (before && after) {
      if (p === n && q === n) {
        out[i] = n;
        continue;
      }
      if (Math.abs(p - q) < AGREE && Math.abs(n - p) > AGREE && Math.abs(n - q) > AGREE) {
        out[i] = Math.round((p + q) / 2);
        continue;
      }
    }
    const wp = WEIGHTS[Math.abs(n - p)] as number;
    const wq = WEIGHTS[Math.abs(n - q)] as number;
    out[i] = Math.round((n + p * wp + q * wq) / (1 + wp + wq));
  }
  return out;
}
