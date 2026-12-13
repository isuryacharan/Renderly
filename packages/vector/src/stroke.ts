// The stroker: the outline of a line of some width along a polyline, with caps, joins and dashes.
// Every outline winds the same way around what it covers, however the path runs, so outlines
// that overlap only add to each other and a non-zero fill of them all is the stroke.

import { length, type Polyline } from "./flatten";

export const CAPS = ["butt", "round", "square"] as const;
export const JOINS = ["miter", "round", "bevel"] as const;
export type Cap = (typeof CAPS)[number];
export type Join = (typeof JOINS)[number];

export interface StrokeStyle {
  width: number;
  cap: Cap;
  join: Join;
  /** The longest miter, in stroke widths, before the corner is bevelled. */
  miterLimit: number;
}

/** Corners turning less than this (10°) are curves cut into lines: always mitred. */
const SMOOTH = Math.cos((10 * Math.PI) / 180);
/** The most dashes one line is cut into; a pattern finer than that draws as a solid line. */
const MAX_DASHES = 20_000;

/** The angle between the points of an arc of radius `r` kept within `tolerance`. */
export const arcStep = (r: number, tolerance: number) =>
  r <= tolerance ? Math.PI / 2 : Math.min(Math.PI / 2, 2 * Math.acos(1 - tolerance / r));

/** The segments of the line being stroked, reused from one to the next. */
let lengths = new Float64Array(256);
let directions = new Float64Array(512);

/** Points without those that repeat the one before (and, closed, the first). */
function distinct({ closed, points }: Polyline): number[] {
  const last = points.length - 2;
  let repeats = closed && last > 0 && points[0] === points[last] && points[1] === points[last + 1];
  for (let i = 2; i <= last && !repeats; i += 2)
    repeats = points[i] === points[i - 2] && points[i + 1] === points[i - 1];
  // Nearly always; only read by its callers.
  if (!repeats) return points;
  const out: number[] = [];
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i] as number;
    const y = points[i + 1] as number;
    const n = out.length;
    if (n > 0 && out[n - 2] === x && out[n - 1] === y) continue;
    out.push(x, y);
  }
  while (closed && out.length > 2 && out[0] === out[out.length - 2] && out[1] === out.at(-1))
    out.length -= 2;
  return out;
}

/** An arc about (x, y) from direction `a0` turning by `sweep`, without its end points. */
function arc(
  out: number[],
  x: number,
  y: number,
  r: number,
  a0: number,
  sweep: number,
  step: number,
): void {
  const n = Math.ceil(Math.abs(sweep) / step);
  for (let i = 1; i < n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push(x + r * Math.cos(a), y + r * Math.sin(a));
  }
}

/**
 * The outlines of a stroke along `line`, as closed polylines. `tolerance` is how far the arcs of
 * round caps and joins may be from true circles.
 */
export function strokeOutline(line: Polyline, style: StrokeStyle, tolerance: number): Polyline[] {
  const h = style.width / 2;
  if (!(h > 0)) return [];
  const p = distinct(line);
  const n = p.length / 2;
  if (n === 0) return [];
  const step = arcStep(h, tolerance);
  if (n === 1) {
    // A line of no length shows only its caps: a dot or a square.
    const [x, y] = p as [number, number];
    if (style.cap === "butt") return [];
    if (style.cap === "square")
      return [{ closed: true, points: [x - h, y - h, x + h, y - h, x + h, y + h, x - h, y + h] }];
    const points = [x + h, y];
    arc(points, x, y, h, 0, 2 * Math.PI, step);
    return [{ closed: true, points }];
  }
  const closed = line.closed && n > 2;
  const segments = closed ? n : n - 1;
  // Each segment's direction and length.
  if (segments > lengths.length) {
    lengths = new Float64Array(segments * 2);
    directions = new Float64Array(segments * 4);
  }
  const dir = directions;
  const len = lengths;
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % n;
    const dx = (p[2 * j] as number) - (p[2 * i] as number);
    const dy = (p[2 * j + 1] as number) - (p[2 * i + 1] as number);
    const l = length(dx, dy);
    len[i] = l;
    dir[2 * i] = dx / l;
    dir[2 * i + 1] = dy / l;
  }

  /** The corner at point `i` from segment `a` to `b`, on the side the walk keeps on its left. */
  const corner = (out: number[], i: number, a: number, b: number, back: boolean) => {
    const x = p[2 * i] as number;
    const y = p[2 * i + 1] as number;
    const s = back ? -1 : 1;
    const ax = s * (dir[2 * a] as number);
    const ay = s * (dir[2 * a + 1] as number);
    const bx = s * (dir[2 * b] as number);
    const by = s * (dir[2 * b + 1] as number);
    // The side walked on is at (dy, -dx): with y down, the left of the way walked.
    const n1x = h * ay;
    const n1y = -h * ax;
    const n2x = h * by;
    const n2y = -h * bx;
    const cross = ax * by - ay * bx;
    const dot = ax * bx + ay * by;
    if (Math.abs(cross) < 1e-12 && dot > 0) {
      out.push(x + n1x, y + n1y);
      return;
    }
    // Both corners of a U turn are outer ones on one side only: the one walked forwards.
    const outer = Math.abs(cross) < 1e-12 ? !back : cross > 0;
    const reach = h * Math.sqrt(Math.max(0, (1 - dot) / (1 + dot)));
    const k = 1 / (1 + dot);
    const mx = x + (n1x + n2x) * k;
    const my = y + (n1y + n2y) * k;
    if (!outer) {
      // Where the two sides cross, when neither line gives up more than half of itself to this
      // corner (its other corner may take the rest); else round the point itself. Either way no
      // part of the outline winds backwards, so nothing it covers cancels out.
      if (dot > -0.999 && reach <= Math.min(len[a] as number, len[b] as number) / 2)
        out.push(mx, my);
      else out.push(x + n1x, y + n1y, x, y, x + n2x, y + n2y);
      return;
    }
    if (
      dot > SMOOTH ||
      (style.join === "miter" && dot > -0.999999 && 2 / (1 + dot) <= style.miterLimit ** 2)
    ) {
      out.push(mx, my);
      return;
    }
    out.push(x + n1x, y + n1y);
    if (style.join === "round") {
      const sweep = Math.abs(Math.atan2(cross, dot));
      arc(out, x, y, h, Math.atan2(n1y, n1x), sweep, step);
    }
    out.push(x + n2x, y + n2y);
  };

  if (closed) {
    const there: number[] = [];
    const back: number[] = [];
    for (let i = 0; i < n; i++) corner(there, i, (i + n - 1) % n, i, false);
    for (let i = n - 1; i >= 0; i--) corner(back, i, i, (i + n - 1) % n, true);
    return [
      { closed: true, points: there },
      { closed: true, points: back },
    ];
  }

  const out: number[] = [];
  /** The end at point `i`, walked out along (dx, dy): from the left side round to the right. */
  const cap = (i: number, dx: number, dy: number) => {
    const [x, y] = [p[2 * i] as number, p[2 * i + 1] as number];
    const [nx, ny] = [h * dy, -h * dx];
    const e = style.cap === "square" ? h : 0;
    out.push(x + nx + dx * e, y + ny + dy * e);
    if (style.cap === "round") arc(out, x, y, h, Math.atan2(ny, nx), Math.PI, step);
    out.push(x - nx + dx * e, y - ny + dy * e);
  };
  for (let i = 1; i < n - 1; i++) corner(out, i, i - 1, i, false);
  cap(n - 1, dir[2 * (segments - 1)] as number, dir[2 * (segments - 1) + 1] as number);
  for (let i = n - 2; i > 0; i--) corner(out, i, i, i - 1, true);
  cap(0, -(dir[0] as number), -(dir[1] as number));
  return [{ closed: true, points: out }];
}

/**
 * A line cut into dashes: `pattern` is lengths on and off in turn (an odd list is gone through
 * twice), starting `offset` into it. A closed line whose dash runs over its start keeps it whole.
 */
export function dashes(line: Polyline, pattern: readonly number[], offset = 0): Polyline[] {
  const list = (pattern.length % 2 ? [...pattern, ...pattern] : [...pattern]).map((v) =>
    Math.max(0, v),
  );
  const total = list.reduce((a, b) => a + b, 0);
  let p = distinct(line);
  const n = p.length / 2;
  if (!(total > 0) || !Number.isFinite(total) || n < 2) return [line];
  const segments = line.closed ? n : n - 1;
  // A closed line's first point again, so each segment's end is the next pair.
  if (line.closed) p = [...p, p[0] as number, p[1] as number];
  const spans = new Float64Array(segments);
  let all = 0;
  for (let i = 0; i < segments; i++) {
    const dx = (p[2 * i + 2] as number) - (p[2 * i] as number);
    const dy = (p[2 * i + 3] as number) - (p[2 * i + 1] as number);
    all += spans[i] = length(dx, dy);
  }
  if ((all / total) * (list.length / 2) > MAX_DASHES) return [line];
  let index = 0;
  let left = ((offset % total) + total) % total;
  // A dash of no length right at the start is kept: it is a dot.
  while (left > 0 && left >= (list[index] as number)) {
    left -= list[index] as number;
    index = (index + 1) % list.length;
  }
  left = (list[index] as number) - left;
  const startsOn = index % 2 === 0;
  const out: Polyline[] = [];
  let open: number[] | null = startsOn ? [p[0] as number, p[1] as number] : null;
  const end = () => {
    if (open) out.push({ closed: false, points: open });
    open = null;
  };
  for (let i = 0; i < segments; i++) {
    const x0 = p[2 * i] as number;
    const y0 = p[2 * i + 1] as number;
    const x1 = p[2 * i + 2] as number;
    const y1 = p[2 * i + 3] as number;
    const l = spans[i] as number;
    let done = 0;
    while (l - done > left) {
      done += left;
      const t = done / l;
      const point = [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
      if (index % 2 === 0) {
        open?.push(...point);
        end();
      } else open = point;
      index = (index + 1) % list.length;
      left = list[index] as number;
      // A dash of no length is still a dot with round or square caps.
      while (left === 0) {
        if (index % 2 === 0) {
          out.push({ closed: false, points: [...point] });
          open = null;
        } else open = [...point];
        index = (index + 1) % list.length;
        left = list[index] as number;
      }
      if (index % 2 === 0 && !open) open = [...point];
      if (index % 2 === 1) open = null;
    }
    left -= l - done;
    open?.push(x1, y1);
  }
  if (line.closed && startsOn && open) {
    if (out.length === 0) return [line];
    const first = out[0] as Polyline;
    // The dash over the start: the last piece runs on into the first.
    first.points = [...open, ...first.points.slice(2)];
    return out;
  }
  end();
  return out;
}
