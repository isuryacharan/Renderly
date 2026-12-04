// Glass Shatter (scripted pack, CPU geometry). Ported from the owner's transitions proof of
// concept. An impact cracks the outgoing clip into shards laid out like impact glass: jittered
// spokes from the impact crossed by jittered rings that grow geometrically, so pieces are slivers
// near the impact and plates far away. setup() builds the shards once; frame() only moves the
// camera (a short shake on impact) and lets the vertex shader fly the shards away.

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

/** Keeps the part of a convex polygon where a·p <= c. */
function clip(poly, ax, ay, c) {
  var out = [];
  for (var i = 0; i < poly.length; i++) {
    var p = poly[i];
    var q = poly[(i + 1) % poly.length];
    var dp = ax * p[0] + ay * p[1] - c;
    var dq = ax * q[0] + ay * q[1] - c;
    if (dp <= 0) out.push(p);
    if (dp * dq < 0) {
      var t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/** The spiderweb of pieces over a w × h frame centred on 0, clipped to the frame. */
function spiderweb(impact, w, h, rand) {
  var spokes = 15;
  var angles = [];
  for (var j = 0; j < spokes; j++) angles.push(((j + (rand() - 0.5) * 0.7) / spokes) * Math.PI * 2);
  var radii = [0];
  for (var r = 0.03; r < 2.2; r *= 1.5 + rand() * 0.25) radii.push(r);
  var grid = radii.map(function (rad, i) {
    return angles.map(function (a) {
      var rr = i === 0 ? 0 : rad * (0.85 + rand() * 0.3);
      var aa = a + (i === 0 ? 0 : (rand() - 0.5) * 0.12);
      return [impact[0] + Math.cos(aa) * rr, impact[1] + Math.sin(aa) * rr];
    });
  });
  var pieces = [];
  for (var i = 0; i < radii.length - 1; i++) {
    for (var k = 0; k < spokes; k++) {
      var n = (k + 1) % spokes;
      var a = grid[i][k],
        b = grid[i][n],
        c = grid[i + 1][n],
        d = grid[i + 1][k];
      if (i === 0) pieces.push([a, c, d]);
      else if (rand() < 0.45) pieces.push([a, b, c], [a, c, d]);
      else pieces.push([a, b, c, d]);
    }
  }
  return pieces
    .map(function (poly) {
      var p = clip(poly, 1, 0, w / 2);
      p = clip(p, -1, 0, w / 2);
      p = clip(p, 0, 1, h / 2);
      return clip(p, 0, -1, h / 2);
    })
    .filter(function (p) {
      return p.length >= 3;
    });
}

function setup(ctx) {
  var A = ctx.aspect;
  var rand = mulberry32(99);
  var impact = [(0.58 - 0.5) * A, 0.46 - 0.5];
  var cells = spiderweb(impact, A, 1, rand);
  var pos = [],
    uvs = [],
    centers = [],
    rands = [],
    bary = [];
  for (var c = 0; c < cells.length; c++) {
    var cell = cells[c];
    var cx = 0,
      cy = 0;
    for (var m = 0; m < cell.length; m++) {
      cx += cell[m][0];
      cy += cell[m][1];
    }
    cx /= cell.length;
    cy /= cell.length;
    var rnd = [rand(), rand(), rand(), rand()];
    for (var i = 0; i < cell.length; i++) {
      var p = cell[i];
      var q = cell[(i + 1) % cell.length];
      var corners = [
        [cx, cy, 1],
        [p[0], p[1], 0],
        [q[0], q[1], 0],
      ];
      for (var v = 0; v < 3; v++) {
        var x = corners[v][0],
          y = corners[v][1];
        pos.push(x, y, 0);
        uvs.push(x / A + 0.5, y + 0.5);
        centers.push(cx, cy);
        rands.push(rnd[0], rnd[1], rnd[2], rnd[3]);
        bary.push(corners[v][2]);
      }
    }
  }
  // The background: clip B on a plane 6% larger than the frame, so the shake never shows an edge.
  var w = A * 1.06,
    h = 1.06,
    z = -0.01;
  return {
    geometries: {
      shards: {
        attributes: {
          position: { data: new Float32Array(pos), size: 3 },
          uv: { data: new Float32Array(uvs), size: 2 },
          aCenter: { data: new Float32Array(centers), size: 2 },
          aRand: { data: new Float32Array(rands), size: 4 },
          aBary: { data: new Float32Array(bary), size: 1 },
        },
      },
      backdrop: {
        attributes: {
          position: {
            data: new Float32Array([
              -w / 2,
              h / 2,
              z,
              w / 2,
              h / 2,
              z,
              -w / 2,
              -h / 2,
              z,
              w / 2,
              -h / 2,
              z,
            ]),
            size: 3,
          },
          uv: { data: new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), size: 2 },
        },
        index: new Uint16Array([0, 2, 1, 2, 3, 1]),
      },
    },
    programs: {
      shard: { vertex: "shard.vert", fragment: "shard.frag", depth: true },
      backdrop: { vertex: "backdrop.vert", fragment: "backdrop.frag", depth: true },
    },
  };
}

function frame(ctx, t) {
  var progress = t.progress;
  var A = ctx.aspect;
  var baseZ = 0.5 / Math.tan((FOV / 2) * (Math.PI / 180));
  // A short, decaying camera shake on impact.
  var s = progress > 0.02 ? Math.exp(-(progress - 0.02) * 16) * 0.012 : 0;
  var camera = {
    type: "perspective",
    fov: FOV,
    near: 0.01,
    far: 50,
    position: [Math.sin(progress * 420) * s, Math.cos(progress * 330) * s, baseZ],
  };
  return {
    passes: [
      {
        target: "out",
        clear: [0, 0, 0, 0],
        draws: [
          { program: "backdrop", geometry: "backdrop", camera: camera },
          {
            program: "shard",
            geometry: "shards",
            camera: camera,
            uniforms: { uImpact: [(0.58 - 0.5) * A, 0.46 - 0.5] },
          },
        ],
      },
    ],
  };
}
