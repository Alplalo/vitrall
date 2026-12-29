// The shape a periodic cell is drawn as: that of the space its molecules fill.
//
// A cell's edges make a parallelepiped, but molecules brought to their image nearest to a point fill another shape of the
// same volume: the points nearer to it than to any of its images (nearestShape), each face a plane halfway to an image.
// Of a box it is the box; of the cell of three edges alike at 109.47 degrees, a truncated octahedron.
//
// It is found from four vectors of the lattice that add up to nothing, no two of them less than 90 degrees apart
// (superbase; Selling's reduction). Its faces are then halfway to the 14 sums of one, two or three of them, whatever the
// cell's angles, and each order of the four gives a corner: where the faces of its first, of its first two and of its
// first three meet. Orders with two neighbours swapped share two faces, so an edge joins their corners. That makes 24
// corners and 36 edges. An edge is the longer the further the two vectors swapped are from square to each other: where
// they are square it has no length, more than three faces meet, and its two corners are one. Pure: no DOM.
import type { Point } from "./interaction_lines.ts";
import { type Cell, cellVectors, isPeriodic } from "./wrap.ts";

/** A shape: its corners (Å), and its edges, each the two corners it joins, as indices. */
export interface CellShape {
  readonly corners: readonly Point[];
  readonly edges: readonly (readonly [number, number])[];
}

/** The angle of a truncated octahedron's cell (degrees): that whose cosine is -1/3. */
const OCTAHEDRON = 109.4712206;

/** How far an angle may be from the one it is said to be (degrees). Of what is said alone: a cell a little off right
 * angles has the shape of its own angles. */
const ANGLE_OFF = 0.05;

/** Two vectors are square to each other when the cosine between them is within this of 0: what rounding to single
 * precision leaves, in which runs have their cells (90.0000025 degrees) and corners are drawn. */
const ROUNDING = 1e-7;

const dot = (p: Point, q: Point): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const plus = (p: Point, q: Point): Point => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
const cross = (p: Point, q: Point): Point =>
  [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];

/** Whether the cell's three angles are this one. */
const angled = (cell: Cell, angle: number): boolean =>
  cell.slice(3, 6).every((v) => Math.abs(v - angle) <= ANGLE_OFF);

/** Whether the cell's edges are square to each other, but for rounding. */
const squared = (cell: Cell): boolean => cell.slice(3, 6).every((v) => Math.abs(Math.cos(v * Math.PI / 180)) <= ROUNDING);

/** The cosine of the angle between two vectors. */
const cosine = (p: Point, q: Point): number => dot(p, q) / Math.sqrt(dot(p, p) * dot(q, q));

/** Whether the cell is a truncated octahedron's: its edges alike to 0.1 %, its angles all 109.47 degrees. */
export function isOctahedron(cell: Cell): boolean {
  const longest = Math.max(cell[0], cell[1], cell[2]), least = Math.min(cell[0], cell[1], cell[2]);
  return longest - least <= 0.001 * longest && angled(cell, OCTAHEDRON);
}

/** The cell's edges as they are, from the origin or with its middle at `middle`: corner i + 2j + 4k at i a + j b + k c,
 * the 4 edges along a, then those along b, then along c. */
function parallelepiped(cell: Cell, middle: Point | null): CellShape {
  const [a, b, c] = cellVectors(cell);
  const corners: Point[] = [], edges: [number, number][] = [];
  for (let n = 0; n < 8; n++) {
    const i = n & 1, j = (n >> 1) & 1, k = (n >> 2) & 1;
    const at = (d: number) => (middle ? middle[d] - (a[d] + b[d] + c[d]) / 2 : 0) + i * a[d] + j * b[d] + k * c[d];
    corners.push([at(0), at(1), at(2)]);
  }
  for (const bit of [1, 2, 4]) {
    for (let n = 0; n < 8; n++) if (!(n & bit)) edges.push([n, n | bit]);
  }
  return { corners, edges };
}

/** Four vectors that add up to nothing, any three of them edges of the cell's lattice, no two less than 90 degrees apart.
 * While two are, one is turned round and added to the other two: the sum of their squares gets smaller each time. */
function superbase(cell: Cell): Point[] {
  const [a, b, c] = cellVectors(cell), sum = plus(plus(a, b), c);
  let v: Point[] = [a, b, c, [-sum[0], -sum[1], -sum[2]]];
  for (;;) {
    let turned = -1, other = -1, most = ROUNDING;
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        const cos = cosine(v[i], v[j]);
        if (cos > most) [turned, other, most] = [i, j, cos];
      }
    }
    if (turned < 0) return v;
    const t = v[turned];
    v = v.map((p, k): Point => (k === turned ? [-t[0], -t[1], -t[2]] : k === other ? p : plus(p, t)));
  }
}

/** The 24 orders of four things. */
const ORDERS: readonly (readonly number[])[] = [0, 1, 2, 3].flatMap((i) => [0, 1, 2, 3].filter((j) => j !== i)
  .flatMap((j) => [0, 1, 2, 3].filter((k) => k !== i && k !== j).map((k) => [i, j, k, 6 - i - j - k])));

/** The 36 pairs of orders that differ by two neighbours swapped. */
const SWAPS: readonly (readonly [number, number])[] = ORDERS.flatMap((order, m) => [0, 1, 2].map((s): [number, number] => {
  const swapped = [...order];
  [swapped[s], swapped[s + 1]] = [order[s + 1], order[s]];
  return [m, ORDERS.findIndex((o) => o.every((v, k) => v === swapped[k]))];
}).filter(([m, n]) => m < n));

/** The point as near to the origin as to each of p, q and r. */
function between(p: Point, q: Point, r: Point): Point {
  const qr = cross(q, r), rp = cross(r, p), pq = cross(p, q), twice = 2 * dot(p, qr);
  const pp = dot(p, p) / twice, qq = dot(q, q) / twice, rr = dot(r, r) / twice;
  const at = (d: number) => pp * qr[d] + qq * rp[d] + rr * pq[d];
  return [at(0), at(1), at(2)];
}

/** The points nearer to `middle` than to any of its images, in a cell of any angles. Of a cell of right angles they are
 * the cell itself, given as its edges; so is a cell without a volume, which has no such points. */
export function nearestShape(cell: Cell, middle: Point): CellShape {
  if (squared(cell) || !isPeriodic(cell)) return parallelepiped(cell, middle);
  const v = superbase(cell);
  // Each order's corner, as the first order that has the same one: those an edge without a length joins do.
  let first = ORDERS.map((_, m) => m);
  for (const [m, n] of SWAPS) {
    const [i, j] = ORDERS[m].filter((of, k) => of !== ORDERS[n][k]); // the two swapped
    if (cosine(v[i], v[j]) < -ROUNDING) continue;
    const a = Math.min(first[m], first[n]), b = Math.max(first[m], first[n]);
    first = first.map((of) => (of === b ? a : of));
  }
  const kept = [...new Set(first)], at = first.map((of) => kept.indexOf(of));
  const corners = kept.map((m) => {
    const [i, j, k] = ORDERS[m], two = plus(v[i], v[j]);
    return plus(between(v[i], two, plus(two, v[k])), middle);
  });
  const edges = new Map<number, [number, number]>();
  for (const [m, n] of SWAPS) {
    const a = Math.min(at[m], at[n]), b = Math.max(at[m], at[n]);
    if (a !== b) edges.set(a * ORDERS.length + b, [a, b]);
  }
  return { corners, edges: [...edges.values()] };
}

/** The shape a cell is drawn as. Around a centre, which its molecules were brought nearest to (`wrap on`), the points
 * nearest to it; without one, a truncated octahedron where Amber leaves its molecules, around the middle of the cube of
 * its edge, and any other cell as its edges make it, from the origin. */
export function shapeDrawn(cell: Cell, centre: Point | null): CellShape {
  if (centre) return nearestShape(cell, centre);
  const half = cell[0] / 2;
  return isOctahedron(cell) ? nearestShape(cell, [half, half, half]) : parallelepiped(cell, null);
}

/** What is said of a cell after its lengths: that it is a truncated octahedron, else its angles unless all are right. */
export function angleText(cell: Cell): string {
  if (isOctahedron(cell)) return " · truncated octahedron";
  return angled(cell, 90) ? "" : ` · ${cell.slice(3, 6).map((v) => v.toFixed(1)).join(" × ")}°`;
}
