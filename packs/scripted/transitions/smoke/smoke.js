// Smoke (scripted pack, `temporal: simulated`). Ported from the owner's transitions proof of
// concept. A stable-fluids solver (semi-Lagrangian advection, vorticity confinement, divergence,
// 20 Jacobi pressure iterations, gradient subtraction) carries the outgoing clip away. It advects
// a texture-coordinate offset map rather than colour, so the clip keeps playing while it swirls;
// the same field carries the clip's opacity (melting where smoke is thick) and smoke density.
//
// The simulation takes a fixed 140 steps over the transition, whatever its length (the item's
// `temporal.steps`). The host runs `step(n)` for n = 0, 1, ... and keeps the state targets between
// steps and in checkpoints, so any frame is the same however it was reached.

var STEPS = 140;
var SIM_SECONDS = 2.2;
var DT = SIM_SECONDS / STEPS;
var PRESSURE_ITERATIONS = 20;
var SIM_HEIGHT = 160;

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

function smoothstep(a, b, x) {
  var t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** A fixed schedule of smoke jets that sweep across the frame. */
var EMITTERS = (function () {
  var rand = mulberry32(2024);
  var list = [];
  for (var i = 0; i < 10; i++) {
    var start = 0.0 + i * 0.05 + rand() * 0.03;
    var dur = 0.16 + rand() * 0.12;
    var x = 0.08 + ((i * 0.37 + rand() * 0.2) % 0.84);
    var y = 0.12 + rand() * 0.76;
    var angle = -0.6 + rand() * 1.7; // mostly rightward and upward
    var turn = (rand() - 0.5) * 6;
    var force = 130 + rand() * 120;
    list.push({ start: start, dur: dur, x: x, y: y, angle: angle, turn: turn, force: force });
  }
  return list;
})();

function texel(ctx) {
  var w = Math.round((SIM_HEIGHT * ctx.width) / ctx.height);
  return [1 / w, 1 / SIM_HEIGHT];
}

function setup() {
  var state = function (initial) {
    return { height: SIM_HEIGHT, pingPong: true, state: true, initial: initial };
  };
  var pass = function (fragment) {
    return { vertex: "quad.vert", fragment: ["header.glsl", fragment] };
  };
  return {
    geometries: {
      // Two triangles over the target, laid out as the proof of concept's plane was.
      quad: {
        attributes: {
          position: { data: new Float32Array([-1, 1, 0, 1, 1, 0, -1, -1, 0, 1, -1, 0]), size: 3 },
          uv: { data: new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), size: 2 },
        },
        index: new Uint16Array([0, 2, 1, 2, 3, 1]),
      },
    },
    targets: {
      velocity: state([0, 0, 0, 1]),
      pressure: state([0, 0, 0, 1]),
      field: state([0, 0, 1, 0]),
      divergence: { height: SIM_HEIGHT, filter: "nearest" },
      curl: { height: SIM_HEIGHT, filter: "nearest" },
    },
    programs: {
      advectVelocity: pass("advect-velocity.frag"),
      advectField: pass("advect-field.frag"),
      splat: pass("splat.frag"),
      curl: pass("curl.frag"),
      vorticity: pass("vorticity.frag"),
      divergence: pass("divergence.frag"),
      scale: pass("scale.frag"),
      pressure: pass("pressure.frag"),
      gradient: pass("gradient.frag"),
      display: { vertex: "quad.vert", fragment: ["header.glsl", "display.frag"] },
    },
  };
}

function run(target, program, uniforms) {
  return { target: target, draws: [{ program: program, geometry: "quad", uniforms: uniforms }] };
}

/** One step of the simulation: step n of STEPS. */
function step(ctx, n) {
  var prog = n / STEPS;
  var t = texel(ctx);
  var passes = [];
  // Forces.
  for (var i = 0; i < EMITTERS.length; i++) {
    var e = EMITTERS[i];
    var life = (prog - e.start) / e.dur;
    if (life < 0 || life > 1) continue;
    var a = e.angle + e.turn * life;
    var env = Math.sin(Math.PI * life);
    var ex = e.x + Math.cos(e.angle) * life * 0.12;
    var ey = e.y + Math.sin(e.angle) * life * 0.12;
    passes.push(
      run("velocity", "splat", {
        texelSize: t,
        uTarget: { texture: "velocity" },
        uPoint: [ex, ey],
        uValue: [Math.cos(a) * e.force * env, Math.sin(a) * e.force * env, 0, 0],
        uRadius: 0.0025,
        uAspect: ctx.aspect,
      }),
    );
    passes.push(
      run("field", "splat", {
        texelSize: t,
        uTarget: { texture: "field" },
        uPoint: [ex, ey],
        uValue: [0, 0, 0, 0.09 * env],
        uRadius: 0.004,
        uAspect: ctx.aspect,
      }),
    );
  }
  // Vorticity confinement.
  passes.push(run("curl", "curl", { texelSize: t, uVelocity: { texture: "velocity" } }));
  passes.push(
    run("velocity", "vorticity", {
      texelSize: t,
      uVelocity: { texture: "velocity" },
      uCurl: { texture: "curl" },
      curl: 28,
      dt: DT,
    }),
  );
  // Projection: make the velocity free of divergence.
  passes.push(
    run("divergence", "divergence", { texelSize: t, uVelocity: { texture: "velocity" } }),
  );
  passes.push(
    run("pressure", "scale", { texelSize: t, uTexture: { texture: "pressure" }, value: 0.8 }),
  );
  for (var k = 0; k < PRESSURE_ITERATIONS; k++)
    passes.push(
      run("pressure", "pressure", {
        texelSize: t,
        uPressure: { texture: "pressure" },
        uDivergence: { texture: "divergence" },
      }),
    );
  passes.push(
    run("velocity", "gradient", {
      texelSize: t,
      uPressure: { texture: "pressure" },
      uVelocity: { texture: "velocity" },
    }),
  );
  // Advection.
  passes.push(
    run("field", "advectField", {
      texelSize: t,
      uVelocity: { texture: "velocity" },
      uField: { texture: "field" },
      dt: DT,
      uFade: 0.15 + 2.2 * smoothstep(0.25, 0.85, prog),
    }),
  );
  passes.push(
    run("velocity", "advectVelocity", {
      texelSize: t,
      uVelocity: { texture: "velocity" },
      dt: DT,
      dissipation: 0.25,
    }),
  );
  return { passes: passes };
}

function frame() {
  return {
    passes: [
      {
        target: "out",
        clear: [0, 0, 0, 0],
        draws: [
          { program: "display", geometry: "quad", uniforms: { tField: { texture: "field" } } },
        ],
      },
    ],
  };
}
