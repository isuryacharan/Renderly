// Pixel Sort (scripted pack, many passes). Ported from the owner's transitions proof of concept.
// In every column, each run of pixels whose brightness is above a threshold is a span, and each
// span is sorted by brightness, on the GPU in every frame:
//  1. mark where spans start (a pixel below the threshold is a span of its own);
//  2. a Hillis-Steele prefix sum of the start marks gives every pixel its span's index;
//  3. a bitonic sort of every column by (span index, brightness) keeps the spans in place and
//     sorts inside them.
// The span index rides in alpha, where a half-float target holds whole numbers exactly up to
// 2048; brightness is worked out again from the colour in each compare, so no key loses precision.
// The sort runs on a smaller picture: half the output's width (drawn back with linear filtering)
// and, since the streaks run down the columns, the largest power of two of rows no more than a
// quarter of the height (256 at 1080p, 512 at 2160p), which the bitonic network needs. At 1080p that
// keeps a frame within the 4 ms budget on a mid-range GPU even while both clips are sorted.
//
// The threshold falls for the outgoing clip until each column is one sorted gradient, the two
// sorted pictures cross-fade, and it rises again so the incoming clip un-sorts. Near an untouched
// threshold the full-size clip shows, so the first and last frames are the plain clips.

function size(ctx) {
  var rows = 2;
  while (rows * 2 <= ctx.height / 4) rows *= 2;
  return { width: Math.max(1, Math.round(ctx.width / 2)), height: rows };
}

function setup(ctx) {
  var s = size(ctx);
  var target = { width: s.width, height: s.height, pingPong: true, filter: "linear" };
  return {
    geometries: {},
    targets: { sortA: target, sortB: target },
    programs: {
      init: { fragment: ["common.glsl", "init.frag"] },
      scan: { fragment: "scan.frag" },
      bitonic: { fragment: ["common.glsl", "bitonic.frag"] },
      display: { fragment: "display.frag" },
    },
  };
}

function pass(target, program, uniforms) {
  return {
    target: target,
    draws: [{ program: program, geometry: null, uniforms: uniforms }],
  };
}

/** The passes that sort the clip `source` ("from" or "to") into `target` at threshold `lo`. */
function sortPasses(s, target, source, lo) {
  var passes = [
    pass(target, "init", { uSource: source === "from" ? 0 : 1, uLo: lo, uRows: s.height }),
  ];
  for (var off = 1; off < s.height; off *= 2)
    passes.push(pass(target, "scan", { uSrc: { texture: target }, uOffset: off }));
  for (var k = 2; k <= s.height; k *= 2)
    for (var j = k / 2; j >= 1; j /= 2)
      passes.push(pass(target, "bitonic", { uSrc: { texture: target }, uK: k, uJ: j, uLo: lo }));
  return passes;
}

function smooth(x) {
  return x * x * (3 - 2 * x);
}

function frame(ctx, t) {
  var p = t.progress;
  // Threshold: 1 sorts nothing, 0 makes each column one span.
  var loA = 1 - smooth(Math.min(1, p / 0.5));
  var loB = smooth(Math.max(0, (p - 0.5) / 0.5));
  var s = size(ctx);
  var passes = [];
  // Only what is on screen is sorted; both during the cross-fade.
  if (p < 0.56) passes = passes.concat(sortPasses(s, "sortA", "from", loA));
  if (p > 0.44) passes = passes.concat(sortPasses(s, "sortB", "to", loB));
  passes.push({
    target: "out",
    clear: [0, 0, 0, 0],
    draws: [
      {
        program: "display",
        geometry: null,
        uniforms: {
          tSortA: { texture: "sortA" },
          tSortB: { texture: "sortB" },
          uMix: Math.min(1, Math.max(0, (p - 0.44) / 0.12)),
          // Near the untouched threshold, the full-size clip (the sort is smaller).
          uSortA: Math.min(1, (1 - loA) / 0.08),
          uSortB: Math.min(1, (1 - loB) / 0.08),
        },
      },
    ],
  });
  return { passes: passes };
}
