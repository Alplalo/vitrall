// The clearest side of a selection: the direction to look at it from with the fewest drawn points between the eye and
// it (`orient SEL`). Pure functions, no DOM.
//
// - The occluders are the points drawn now that are not in SEL (the host gives them: the atoms of radius above 0 and
//   the CA of every residue drawn as cartoon).
// - The candidates are ORIENT_DIRECTIONS directions spread evenly on the sphere (a Fibonacci sphere), plus the current
//   one (the camera's back axis, from the target towards the eye).
// - The score of a direction d is the number of occluders p with (p − c)·d > 0 lying closer than r to the ray
//   c + t·d (t ≥ 0): c is the centre of SEL's atoms, r their largest distance from c plus ORIENT_MARGIN (2 Å).
// - The choice: the lowest score; among the directions within 10% (or 3 points) of it, the one most aligned with the
//   normal of SEL's best-fit plane (its covariance's axis of least spread), so a flat ligand is seen face-on (only when
//   that plane is defined; ALIGN_SLACK is a rounding tolerance, no wider); then the smallest turn from the current
//   direction. The screen's
//   up is the current up projected off the new direction, so the view does not roll.
// - With lines drawn that end on SEL (the measures', among up to 2000 sticks: lines_seen.ts), those directions are others:
//   of those within 35% (or 8 points) of the lowest score, from which SEL is at least LINES_WIDE as wide as from the widest
//   of them, those from which most lines are read; of these, those with LINES_FREE of the most that is free of the lines.
import { type LinesAmong, linesRead, widthSeen } from "./lines_seen.ts";
import { cross, dot, normalize, type Quat, quatMatrix, quatNormalize, type Vec3 } from "./math.ts";

/** How many directions spread on the sphere are tried, besides the current one. */
export const ORIENT_DIRECTIONS = 256;
/** Added to SEL's largest distance from its centre: the radius of the tube an occluder must lie in to count. */
export const ORIENT_MARGIN = 2;
/** Near-ties: within this share of the lowest score, or within ORIENT_TIE_ATOMS of it, whichever is larger. */
export const ORIENT_TIE_SHARE = 0.1;
export const ORIENT_TIE_ATOMS = 3;
/** The same with lines to read; how wide SEL is seen, of the widest; and how much of the lines is free, of the most. */
const LINES_TIE_SHARE = 0.35, LINES_TIE_ATOMS = 8, LINES_WIDE = 0.88, LINES_FREE = 0.95;
/** Alignments with the plane's normal (|cos|) this close to the best one count as equally aligned: rounding only. */
export const ALIGN_SLACK = 1e-9;
/** Two rotations this close in each number are one: quatMatrix's are 32-bit, and do not give a rotation back exactly. */
const SAME_ROTATION = 1e-7;

/** What `orient` chose: the direction from SEL's centre towards the eye, the camera's rotation, and its score. */
export interface Orientation {
  direction: Vec3;
  rotation: Quat;
  score: number;
}

/** n unit directions spread evenly on the sphere (a Fibonacci sphere), x, y, z each. */
export function fibonacciSphere(n: number): Float64Array {
  const out = new Float64Array(n * 3), golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * i + 1) / n, rho = Math.sqrt(Math.max(0, 1 - z * z)), phi = i * golden;
    out[i * 3] = rho * Math.cos(phi);
    out[i * 3 + 1] = rho * Math.sin(phi);
    out[i * 3 + 2] = z;
  }
  return out;
}

/**
 * The eigenvalues of a 3×3 symmetric matrix (row-major, nine numbers), in increasing order, with their unit
 * eigenvectors: cyclic Jacobi rotations.
 */
export function symmetricEigen(m: ArrayLike<number>): { values: Vec3; vectors: [Vec3, Vec3, Vec3] } {
  const a = [[m[0], m[1], m[2]], [m[3], m[4], m[5]], [m[6], m[7], m[8]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const pairs: [number, number][] = [[0, 1], [0, 2], [1, 2]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
    const diagonal = a[0][0] ** 2 + a[1][1] ** 2 + a[2][2] ** 2;
    if (off === 0 || off <= 1e-30 * diagonal) break;
    for (const [p, q] of pairs) {
      if (a[p][q] === 0) continue;
      // The rotation in the plane (p, q) that zeroes a[p][q]: t = tan φ, the root of t² + 2θt − 1 = 0 nearer 0.
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { // a J
        const kp = a[k][p], kq = a[k][q];
        a[k][p] = c * kp - s * kq;
        a[k][q] = s * kp + c * kq;
      }
      for (let k = 0; k < 3; k++) { // Jᵀ a
        const pk = a[p][k], qk = a[q][k];
        a[p][k] = c * pk - s * qk;
        a[q][k] = s * pk + c * qk;
      }
      for (let k = 0; k < 3; k++) { // v J: the eigenvectors are its columns
        const kp = v[k][p], kq = v[k][q];
        v[k][p] = c * kp - s * kq;
        v[k][q] = s * kp + c * kq;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  const column = (j: number): Vec3 => normalize([v[0][j], v[1][j], v[2][j]]);
  return {
    values: [a[order[0]][order[0]], a[order[1]][order[1]], a[order[2]][order[2]]],
    vectors: [column(order[0]), column(order[1]), column(order[2])],
  };
}

/** The centre of the points (x, y, z each; at least one) and their largest distance from it. */
export function centreOf(points: ArrayLike<number>): { centre: Vec3; radius: number } {
  const n = Math.floor(points.length / 3);
  const centre: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) centre[k] += points[i * 3 + k] / n;
  let radius = 0;
  for (let i = 0; i < n; i++) {
    radius = Math.max(radius, Math.hypot(points[i * 3] - centre[0], points[i * 3 + 1] - centre[1],
      points[i * 3 + 2] - centre[2]));
  }
  return { centre, radius };
}

/**
 * The normal of the points' best-fit plane: the axis of least spread of their covariance. Null when that plane is not
 * defined (fewer than three points, or the two least spreads equal: points on a line, or spread alike every way).
 */
export function planeNormal(points: ArrayLike<number>): Vec3 | null {
  const n = Math.floor(points.length / 3);
  if (n < 3) return null;
  const { centre } = centreOf(points);
  const m = new Array<number>(9).fill(0);
  for (let i = 0; i < n; i++) {
    const d = [points[i * 3] - centre[0], points[i * 3 + 1] - centre[1], points[i * 3 + 2] - centre[2]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[r * 3 + c] += d[r] * d[c] / n;
  }
  const { values, vectors } = symmetricEigen(m);
  if (!(values[1] - values[0] > 1e-6 * Math.max(values[2], 1e-12))) return null;
  return vectors[0];
}

/** The occluders around a centre, ready for scoring: their offsets from it and their squared lengths. */
interface Offsets {
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  l2: Float64Array;
}

function offsets(occluders: ArrayLike<number>, centre: Vec3): Offsets {
  const n = Math.floor(occluders.length / 3);
  const x = new Float64Array(n), y = new Float64Array(n), z = new Float64Array(n), l2 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = occluders[i * 3] - centre[0];
    y[i] = occluders[i * 3 + 1] - centre[1];
    z[i] = occluders[i * 3 + 2] - centre[2];
    l2[i] = x[i] * x[i] + y[i] * y[i] + z[i] * z[i];
  }
  return { x, y, z, l2 };
}

/** How many occluders lie in front along d (a unit direction): (p − c)·d > 0 and closer than r to the ray. */
function scoreOf(o: Offsets, d: Vec3, r2: number): number {
  const { x, y, z, l2 } = o, n = l2.length, [dx, dy, dz] = d;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const t = x[i] * dx + y[i] * dy + z[i] * dz;
    if (t > 0 && l2[i] - t * t < r2) count++;
  }
  return count;
}

/** Cells per axis of the grid over [−1, 1]³ the candidate directions are binned in, once. */
const GRID = 8;
/** An occluder whose cone of directions reaches farther than this chord is tried against every candidate. */
const WIDE_CONE = 0.75;

/** A coordinate's cell in the grid (−1 to 1 over GRID cells, clamped). */
const cellOf = (v: number): number => Math.min(GRID - 1, Math.max(0, Math.floor(((v + 1) / 2) * GRID)));

/**
 * The scores of n unit directions (x, y, z each), as scoreOf gives them, with the work spread: the directions are
 * binned once in a grid, and each occluder farther than r is tried only against those in the cells its cone of
 * directions reaches (the chord 2 sin(θ/2) around its own direction, sin θ = r / its distance), with the same test.
 */
function scoresOf(o: Offsets, dirs: Float64Array, n: number, r2: number): Int32Array {
  const cells = GRID * GRID * GRID, start = new Int32Array(cells + 1), items = new Int32Array(n);
  const cellOfDir = (k: number) =>
    (cellOf(dirs[k * 3]) * GRID + cellOf(dirs[k * 3 + 1])) * GRID + cellOf(dirs[k * 3 + 2]);
  for (let k = 0; k < n; k++) start[cellOfDir(k) + 1]++;
  for (let c = 0; c < cells; c++) start[c + 1] += start[c];
  const fill = start.slice(0, cells);
  for (let k = 0; k < n; k++) items[fill[cellOfDir(k)]++] = k;
  const scores = new Int32Array(n), r = Math.sqrt(r2);
  const { x, y, z, l2 } = o;
  for (let i = 0; i < l2.length; i++) {
    const px = x[i], py = y[i], pz = z[i], li = l2[i];
    const len = Math.sqrt(li);
    const chord = li > r2 ? 2 * Math.sin(Math.asin(Math.min(1, r / len)) / 2) + 1e-6 : Infinity;
    if (chord > WIDE_CONE) {
      for (let k = 0; k < n; k++) {
        const t = px * dirs[k * 3] + py * dirs[k * 3 + 1] + pz * dirs[k * 3 + 2];
        if (t > 0 && li - t * t < r2) scores[k]++;
      }
      continue;
    }
    const ux = px / len, uy = py / len, uz = pz / len;
    const x0 = cellOf(ux - chord), x1 = cellOf(ux + chord), y0 = cellOf(uy - chord), y1 = cellOf(uy + chord);
    const z0 = cellOf(uz - chord), z1 = cellOf(uz + chord);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const row = (cx * GRID + cy) * GRID;
        for (let c = row + z0; c <= row + z1; c++) {
          for (let j = start[c]; j < start[c + 1]; j++) {
            const k = items[j];
            const t = px * dirs[k * 3] + py * dirs[k * 3 + 1] + pz * dirs[k * 3 + 2];
            if (t > 0 && li - t * t < r2) scores[k]++;
          }
        }
      }
    }
  }
  return scores;
}

/** The scores of the ORIENT_DIRECTIONS directions of fibonacciSphere, in its order, for the selection's points. */
export function sphereScores(selection: ArrayLike<number>, occluders: ArrayLike<number>): Int32Array {
  const { centre, radius } = centreOf(selection);
  const r = radius + ORIENT_MARGIN;
  return scoresOf(offsets(occluders, centre), fibonacciSphere(ORIENT_DIRECTIONS), ORIENT_DIRECTIONS, r * r);
}

/**
 * The number of occluders (x, y, z each) in front of the selection's points (x, y, z each, at least one) seen along d
 * (from the selection's centre towards the eye, a unit direction).
 */
export function occludedFrom(selection: ArrayLike<number>, occluders: ArrayLike<number>, d: Vec3): number {
  const { centre, radius } = centreOf(selection);
  const r = radius + ORIENT_MARGIN;
  return scoreOf(offsets(occluders, centre), d, r * r);
}

/** The camera's rotation that looks along −back (back: from the target towards the eye) with this screen up. */
export function lookRotation(back: Vec3, up: Vec3): Quat {
  const b = normalize(back);
  const right = normalize(cross(up, b));
  const u = cross(b, right);
  // The rotation's rows are the screen's axes in the world: right, up, back.
  const m = [right, u, b];
  const trace = m[0][0] + m[1][1] + m[2][2];
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = s / 4;
    x = (m[2][1] - m[1][2]) / s;
    y = (m[0][2] - m[2][0]) / s;
    z = (m[1][0] - m[0][1]) / s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
    w = (m[2][1] - m[1][2]) / s;
    x = s / 4;
    y = (m[0][1] + m[1][0]) / s;
    z = (m[0][2] + m[2][0]) / s;
  } else if (m[1][1] > m[2][2]) {
    const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
    w = (m[0][2] - m[2][0]) / s;
    x = (m[0][1] + m[1][0]) / s;
    y = s / 4;
    z = (m[1][2] + m[2][1]) / s;
  } else {
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
    w = (m[1][0] - m[0][1]) / s;
    x = (m[0][2] + m[2][0]) / s;
    y = (m[1][2] + m[2][1]) / s;
    z = s / 4;
  }
  return quatNormalize([x, y, z, w]);
}

/** The screen axes of a camera's rotation, in the world: its up and its back (from the target towards the eye). */
export function screenAxes(rotation: Quat): { up: Vec3; back: Vec3 } {
  const m = quatMatrix(rotation);
  return { up: [m[1], m[5], m[9]], back: [m[2], m[6], m[10]] };
}

/** The screen's up looking along −d: the current up with its part along d taken off (the current back's, when the
 * current up is along d), so the view does not roll. */
export function keptUp(d: Vec3, up: Vec3, back: Vec3): Vec3 {
  const along = dot(up, d);
  const u: Vec3 = [up[0] - along * d[0], up[1] - along * d[1], up[2] - along * d[2]];
  if (Math.hypot(u[0], u[1], u[2]) > 1e-6) return normalize(u);
  // Turning to look along the old up: the old back comes to the screen's bottom (or top), as a turn about right does.
  const sign = along > 0 ? -1 : 1;
  const w = dot(back, d);
  return normalize([sign * (back[0] - w * d[0]), sign * (back[1] - w * d[1]), sign * (back[2] - w * d[2])]);
}

/**
 * Where to look at the selection's points (x, y, z each, at least one) from, past the occluders (x, y, z each), for a
 * camera turned by `rotation` now: the direction from the selection's centre towards the eye, the camera's new
 * rotation (its up kept), and how many occluders lie in front along it. With `lines` (linesAmong), from where they are read.
 */
export function orient(selection: ArrayLike<number>, occluders: ArrayLike<number>, rotation: Quat,
                       lines: LinesAmong | null = null): Orientation {
  const { centre, radius } = centreOf(selection);
  const r = radius + ORIENT_MARGIN;
  const o = offsets(occluders, centre);
  const { up, back } = screenAxes(rotation);
  const current = normalize(back);
  const sphere = fibonacciSphere(ORIENT_DIRECTIONS);
  const candidates: Vec3[] = [current];
  for (let i = 0; i < ORIENT_DIRECTIONS; i++) candidates.push([sphere[i * 3], sphere[i * 3 + 1], sphere[i * 3 + 2]]);
  const spread = scoresOf(o, sphere, ORIENT_DIRECTIONS, r * r);
  const scores = [scoreOf(o, current, r * r), ...spread];
  const lowest = Math.min(...scores);
  const within = (share: number, atoms: number): number[] => {
    const tie = lowest + Math.max(lowest * share, atoms);
    return candidates.map((_, k) => k).filter((k) => scores[k] <= tie);
  };
  let near = within(ORIENT_TIE_SHARE, ORIENT_TIE_ATOMS);
  if (lines) {
    const width = widthSeen(selection), clear = within(LINES_TIE_SHARE, LINES_TIE_ATOMS).map((k) => ({ k, wide: width(candidates[k]) }));
    const least = LINES_WIDE * Math.max(...clear.map(({ wide }) => wide));
    const seen = clear.filter(({ wide }) => wide >= least).map(({ k }) => ({ k, ...linesRead(lines, candidates[k]) }));
    const most = Math.max(...seen.map(({ read }) => read)), best = seen.filter(({ read }) => read === most);
    const free = LINES_FREE * Math.max(...best.map((side) => side.free));
    near = best.filter((side) => side.free >= free).map(({ k }) => k);
  }
  // A flat selection is seen face-on: the near-ties most aligned with its plane's normal.
  const normal = planeNormal(selection);
  if (normal) {
    const align = (k: number) => Math.abs(dot(candidates[k], normal));
    const best = Math.max(...near.map(align));
    near = near.filter((k) => align(k) >= best - ALIGN_SLACK);
  }
  // Then the smallest turn, then the lower score, then the first.
  let chosen = near[0];
  for (const k of near) {
    const turn = dot(candidates[k], current) - dot(candidates[chosen], current);
    if (turn > 1e-12 || (Math.abs(turn) <= 1e-12 && scores[k] < scores[chosen])) chosen = k;
  }
  const direction = candidates[chosen], turned = lookRotation(direction, keptUp(direction, up, current));
  // A camera that looks so already keeps its rotation to the last bit, so that what is framed then is the same again.
  const same = [1, -1].some((sign) => turned.every((v, k) => Math.abs(v - sign * rotation[k]) < SAME_ROTATION));
  return { direction, rotation: same ? rotation : turned, score: scores[chosen] };
}
