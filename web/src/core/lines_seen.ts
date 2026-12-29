// What is seen of the measures' lines: the longest free run of a row of dots, by which label_place.ts puts a short number;
// how many lines are read from a direction, and how wide points are seen from it, by which orient.ts chooses a side. Pure:
// no DOM.
import type { InteractionSegment } from "./interaction_lines.ts";
import { cross, normalize, type Vec3 } from "./math.ts";

/** The most sticks drawn that `orient` looks for the lines among. */
export const MOST_STICKS = 2000;
/** How much of a line is free of the sticks for it to be read, and how far from a stick's axis it is free (Å, as seen). */
const READ = 0.9, CLEAR = 0.35;

/** Lines, and the sticks they are among: the two ends of each, x, y, z. */
export interface LinesAmong {
  readonly lines: ArrayLike<number>;
  readonly sticks: ArrayLike<number>;
}

/** The longest run of a row that is free, from 0 at its start to 1 at its end, looked at in the middles of that many equal
 * steps; the first of those as long, null when none is free. */
export function longestFree(steps: number, free: (t: number) => boolean): [number, number] | null {
  let most = 0, end = 0, run = 0;
  for (let k = 0; k < steps; k++) {
    run = free((k + 0.5) / steps) ? run + 1 : 0;
    if (run > most) {
      most = run;
      end = k + 1;
    }
  }
  return most > 0 ? [(end - most) / steps, end / steps] : null;
}

/** These lines among the sticks drawn: `pairs` the two atoms of each (sticksOf), drawn between two of a radius above 0
 * (`atoms`, four numbers each, the fourth the radius; asked for only when there are lines). Null without a line, or with
 * more than MOST_STICKS sticks. */
export function linesAmong(segments: readonly Pick<InteractionSegment, "a" | "b">[], positions: ArrayLike<number>,
                           pairs: ArrayLike<number>, atoms: () => ArrayLike<number>): LinesAmong | null {
  if (segments.length === 0) return null;
  const radii = atoms(), sticks: number[] = [];
  for (let k = 0; k + 1 < pairs.length; k += 2) {
    const i = pairs[k], j = pairs[k + 1];
    if (!(radii[i * 4 + 3] > 0 && radii[j * 4 + 3] > 0)) continue;
    if (sticks.length === MOST_STICKS * 6) return null;
    for (const atom of [i, j]) sticks.push(positions[atom * 3], positions[atom * 3 + 1], positions[atom * 3 + 2]);
  }
  return { lines: segments.flatMap(({ a, b }) => [...a, ...b]), sticks };
}

/** Where x + s · by is between two values, or at one: from which s to which, the first above the second where it never is. */
function between(x: number, by: number, low: number, high: number): [number, number] {
  if (by === 0) return x >= low && x <= high ? [-Infinity, Infinity] : [Infinity, -Infinity];
  const s = (low - x) / by, t = (high - x) / by;
  return s < t ? [s, t] : [t, s];
}

/** The part within CLEAR of the stick from a to b of the line that goes on from p along the unit vector u, from its start:
 * all that is so near a stick has no corners nor hollows, so it is one part. The first above the second where none is. */
function nearStick(px: number, py: number, ux: number, uy: number, ax: number, ay: number, bx: number, by: number): [number, number] {
  let from = Infinity, to = -Infinity;
  for (const [x, y] of [[ax - px, ay - py], [bx - px, by - py]]) { // about each end
    const along = x * ux + y * uy, off = x * uy - y * ux, half = Math.sqrt(Math.max(CLEAR * CLEAR - off * off, 0));
    if (half === 0) continue;
    from = Math.min(from, along - half);
    to = Math.max(to, along + half);
  }
  const long = Math.hypot(bx - ax, by - ay);
  if (long > 0) { // beside it
    const vx = (bx - ax) / long, vy = (by - ay) / long, x = px - ax, y = py - ay;
    const across = between(vx * y - vy * x, vx * uy - vy * ux, -CLEAR, CLEAR), along = between(vx * x + vy * y, vx * ux + vy * uy, 0, long);
    const first = Math.max(across[0], along[0]), last = Math.min(across[1], along[1]);
    if (first < last) {
      from = Math.min(from, first);
      to = Math.max(to, last);
    }
  }
  return [from, to];
}

/** Looking against d (a unit vector, towards the eye): how many lines are read, READ of each farther than CLEAR from every
 * stick, before it or behind; and how much is free of all of them, READ at most of each (Å). */
export function linesRead({ lines, sticks }: LinesAmong, d: Vec3): { read: number; free: number } {
  const u = normalize(cross(d, Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), v = cross(d, u);
  const flat = (points: ArrayLike<number>): Float64Array => Float64Array.from({ length: Math.floor(points.length / 3) * 2 }, (_, k) => {
    const axis = k % 2 ? v : u, i = (k >> 1) * 3;
    return points[i] * axis[0] + points[i + 1] * axis[1] + points[i + 2] * axis[2];
  });
  const ends = flat(lines), bars = flat(sticks);
  let read = 0, free = 0;
  for (let k = 0; k + 3 < ends.length; k += 4) {
    const x0 = ends[k], y0 = ends[k + 1], x1 = ends[k + 2], y1 = ends[k + 3], long = Math.hypot(x1 - x0, y1 - y0);
    if (long === 0) continue;
    const left = Math.min(x0, x1) - CLEAR, right = Math.max(x0, x1) + CLEAR, low = Math.min(y0, y1) - CLEAR, high = Math.max(y0, y1) + CLEAR;
    const parts: [number, number][] = [];
    for (let s = 0; s + 3 < bars.length; s += 4) {
      const ax = bars[s], ay = bars[s + 1], bx = bars[s + 2], by = bars[s + 3];
      if ((ax < left && bx < left) || (ax > right && bx > right) || (ay < low && by < low) || (ay > high && by > high)) continue;
      const part = nearStick(x0, y0, (x1 - x0) / long, (y1 - y0) / long, ax, ay, bx, by);
      if (part[0] < part[1]) parts.push(part);
    }
    let seen = 0, at = 0; // what is free up to `at`
    for (const [from, to] of parts.sort((a, b) => a[0] - b[0])) {
      if (from > at) seen += Math.min(from, long) - Math.min(at, long);
      at = Math.max(at, to);
    }
    seen += Math.max(long - at, 0);
    if (seen >= READ) read++;
    free += Math.min(seen, READ);
  }
  return { read, free };
}

/** How wide the points (x, y, z each, at least one) are seen, by the direction d (a unit vector) they are looked at along: the
 * root of their spread across it (Å). */
export function widthSeen(points: ArrayLike<number>): (d: Vec3) => number {
  const n = Math.floor(points.length / 3), centre = [0, 0, 0], m = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) centre[k] += points[i * 3 + k] / n;
  for (let i = 0; i < n; i++) {
    const x = points[i * 3] - centre[0], y = points[i * 3 + 1] - centre[1], z = points[i * 3 + 2] - centre[2];
    [x * x, y * y, z * z, x * y, x * z, y * z].forEach((v, k) => { m[k] += v / n; });
  }
  return ([x, y, z]) => Math.sqrt(Math.max(m[0] + m[1] + m[2]
    - (x * x * m[0] + y * y * m[1] + z * z * m[2] + 2 * (x * y * m[3] + x * z * m[4] + y * z * m[5])), 0));
}
