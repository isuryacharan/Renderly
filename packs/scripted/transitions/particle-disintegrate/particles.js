// Particle Disintegrate (scripted pack, point sprites). Ported from the owner's transitions proof
// of concept. The frame becomes a grid of point sprites, one per 5 × 5 pixel cell (about 83,000
// at 1080p). A noisy sweep releases each cell: it lifts off coloured from the outgoing clip,
// swirls through a vortex with turbulence and depth, takes the incoming clip's colour in flight
// and lands back in its own cell. The background shows the outgoing clip where cells have not left
// yet, the incoming one where they have landed, and darkness between, so the picture is exact
// before and after each particle flies.

var FOV = 35;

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
  var cols = Math.max(64, Math.round(ctx.width / 5));
  var rows = Math.max(36, Math.round(cols / ctx.aspect));
  return { cols: cols, rows: rows };
}

function setup(ctx) {
  var g = grid(ctx);
  var count = g.cols * g.rows;
  var cells = new Float32Array(count * 2);
  var rands = new Float32Array(count * 4);
  var rand = mulberry32(42);
  for (var y = 0, i = 0; y < g.rows; y++) {
    for (var x = 0; x < g.cols; x++, i++) {
      cells[i * 2] = (x + 0.5) / g.cols;
      cells[i * 2 + 1] = (y + 0.5) / g.rows;
      for (var k = 0; k < 4; k++) rands[i * 4 + k] = rand();
    }
  }
  return {
    geometries: {
      particles: {
        mode: "points",
        attributes: {
          aCell: { data: cells, size: 2 },
          aRand: { data: rands, size: 4 },
        },
      },
    },
    programs: {
      background: { fragment: ["noise.glsl", "schedule.glsl", "background.frag"] },
      particles: {
        vertex: ["noise.glsl", "schedule.glsl", "particles.vert"],
        fragment: "particles.frag",
        blend: "normal",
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
            program: "particles",
            geometry: "particles",
            camera: camera,
            uniforms: { uAspect: ctx.aspect, uCellPx: ctx.height / g.rows, uCamDist: camDist },
          },
        ],
      },
    ],
  };
}
