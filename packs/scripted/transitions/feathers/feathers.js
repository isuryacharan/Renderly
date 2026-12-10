// Feathers (scripted pack, instanced geometry). Ported from the owner's transitions proof of
// concept. The outgoing clip is cut into a grid of tiles, each one instance of a thin quad bent
// along its length (12 segments). A noisy gust from the left releases them in turn: each tile
// stretches into a feather (shaft, uneven vane, barbs, split notches) still showing its own piece
// of the clip, then flutters, tumbles and curls away on the wind. The incoming clip shows under
// each tile once it has lifted, in a short shadow. Every position is a function of the progress
// and the timeline time, so any frame renders the same however it was reached.

var FOV = 35;
var COLS = 48;

function mulberry32(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function grid(ctx) {
  return { cols: COLS, rows: Math.max(12, Math.round(COLS / ctx.aspect)) };
}

function setup(ctx) {
  var g = grid(ctx);
  var count = g.cols * g.rows;
  // One quad, 1 wide and 12 segments long; aUv runs 0 to 1 across and along it.
  var segments = 12;
  var uvs = [];
  for (var r = 0; r <= segments; r++) uvs.push(0, 1 - r / segments, 1, 1 - r / segments);
  var index = [];
  for (var s = 0; s < segments; s++) {
    var a = s * 2;
    index.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
  }
  var cells = new Float32Array(count * 2);
  var rands = new Float32Array(count * 4);
  var rand = mulberry32(1234);
  for (var y = 0, i = 0; y < g.rows; y++) {
    for (var x = 0; x < g.cols; x++, i++) {
      cells[i * 2] = (x + 0.5) / g.cols;
      cells[i * 2 + 1] = (y + 0.5) / g.rows;
      for (var k = 0; k < 4; k++) rands[i * 4 + k] = rand();
    }
  }
  return {
    geometries: {
      feather: {
        attributes: { aUv: { data: new Float32Array(uvs), size: 2 } },
        instanced: {
          aCell: { data: cells, size: 2 },
          aRand: { data: rands, size: 4 },
        },
        index: new Uint16Array(index),
      },
    },
    programs: {
      background: { fragment: ["noise.glsl", "schedule.glsl", "background.frag"] },
      feathers: {
        vertex: ["noise.glsl", "schedule.glsl", "feather.vert"],
        fragment: ["noise.glsl", "feather.frag"],
        depth: true,
        cull: "none",
      },
    },
  };
}

function frame(ctx) {
  var g = grid(ctx);
  var camDist = 0.5 / Math.tan((FOV / 2) * (Math.PI / 180));
  var camera = { type: "perspective", fov: FOV, near: 0.01, far: 50, position: [0, 0, camDist] };
  return {
    passes: [
      {
        target: "out",
        clear: [0, 0, 0, 0],
        draws: [
          {
            program: "background",
            uniforms: { uAspect: ctx.aspect, uGrid: [g.cols, g.rows] },
          },
          {
            program: "feathers",
            geometry: "feather",
            camera: camera,
            uniforms: {
              uAspect: ctx.aspect,
              uCellSize: [ctx.aspect / g.cols, 1 / g.rows],
              uCellUv: [1 / g.cols, 1 / g.rows],
            },
          },
        ],
      },
    ],
  };
}
