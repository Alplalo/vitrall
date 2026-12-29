import assert from "node:assert/strict";
import { test } from "node:test";
import { angleText, type CellShape, isOctahedron, nearestShape, shapeDrawn } from "../src/core/cell_shape.ts";
import { type Cell, cellVectors, type Point } from "../src/core/wrap.ts";

const T = 109.4712206;
const OCTAHEDRON: Cell = [60, 60, 60, T, T, T];
const MIDDLE: Point = [37, -21, 44];

const minus = (p: Point, q: Point): Point => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const dot = (p: Point, q: Point) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p: Point, q: Point): Point =>
  [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const length = (p: Point) => Math.hypot(...p);
const mean = (points: readonly Point[]): Point =>
  [0, 1, 2].map((d) => points.reduce((sum, p) => sum + p[d] / points.length, 0)) as Point;

function volumeOf(cell: Cell): number {
  const [a, b, c] = cellVectors(cell);
  return Math.abs(dot(a, cross(b, c)));
}

/** The images of the origin, up to 6 cells away along each edge. */
function imagesOf(cell: Cell): Point[] {
  const [a, b, c] = cellVectors(cell), out: Point[] = [];
  for (let i = -6; i <= 6; i++) {
    for (let j = -6; j <= 6; j++) {
      for (let k = -6; k <= 6; k++) {
        if (i || j || k) out.push([0, 1, 2].map((d) => i * a[d] + j * b[d] + k * c[d]) as Point);
      }
    }
  }
  return out;
}

/** The shape is that of the points nearer to the middle than to any image: every corner is as near to three images, or
 * more, as to the middle, and nearer to none; its faces, each halfway to an image, are closed by its edges and hold the
 * volume of the cell; no corner or edge is there twice, and no edge is but between two faces. */
function assertNearest({ corners, edges }: CellShape, cell: Cell, middle: Point): void {
  const what = cell.join(" "), images = imagesOf(cell), at = corners.map((p) => minus(p, middle));
  /** How much nearer the middle is than an image, along the way to it. */
  const inside = (p: Point, image: Point) => (dot(image, image) / 2 - dot(p, image)) / length(image);
  for (const p of at) {
    const off = images.map((image) => inside(p, image));
    assert.ok(Math.min(...off) > -1e-6, `${what}: a corner is nearer to an image, by ${-Math.min(...off)}`);
    assert.ok(off.filter((v) => v < 1e-6).length >= 3, `${what}: a corner is not where three faces meet`);
  }
  at.forEach((p, m) => at.slice(0, m).forEach((q) => assert.ok(length(minus(p, q)) > 1e-5,`${what}: a corner twice`)));
  assert.equal(new Set(edges.map(([a, b]) => `${Math.min(a, b)} ${Math.max(a, b)}`)).size, edges.length, `${what}: an edge twice`);

  const faces = images.map((image) => ({ image, on: new Set([...at.keys()].filter((n) => inside(at[n], image) < 1e-6)) }))
    .filter(({ on }) => on.size > 2);
  let volume = 0;
  for (const { image, on } of faces) {
    const around = edges.filter(([a, b]) => on.has(a) && on.has(b));
    assert.equal(around.length, on.size, `${what}: a face of ${on.size} corners has ${around.length} edges`);
    const centre = mean([...on].map((n) => at[n]));
    for (const [a, b] of around) {
      volume += length(cross(minus(at[a], centre), minus(at[b], centre))) / 2 * length(image) / 2 / 3;
    }
  }
  for (const [a, b] of edges) {
    assert.equal(faces.filter(({ on }) => on.has(a) && on.has(b)).length, 2, `${what}: an edge is not between two faces`);
  }
  assert.equal(corners.length - edges.length + faces.length, 2, `${what}: ${faces.length} faces`);
  assert.ok(Math.abs(volume / volumeOf(cell) - 1) < 1e-6, `${what}: a volume of ${volume}, not ${volumeOf(cell)}`);
}

const SHAPES: [string, Cell, number, number][] = [
  ["a truncated octahedron", OCTAHEDRON, 24, 36],
  ["one as Amber writes its angle", [100.4, 100.4, 100.4, 109.471219, 109.471219, 109.471219], 24, 36],
  ["one by other edges of the same lattice", [60, 60, 60, 180 - T, T, 180 - T], 24, 36],
  ["a hexagonal prism", [52, 52, 66, 90, 90, 120], 12, 18],
  ["one by its edges at 60 degrees", [52, 52, 66, 90, 90, 60], 12, 18],
  ["a box", [56, 62, 68, 90, 90, 90], 8, 12],
  ["three angles of 60, a rhombic dodecahedron", [70, 70, 70, 60, 60, 60], 14, 24],
  ["one with a square base", [70, 70, 70, 60, 60, 90], 14, 24],
  ["a monoclinic cell", [50, 60, 70, 90, 105, 90], 12, 18],
  ["a slanted cell", [54, 60, 66, 82, 97, 104], 24, 36],
  ["a very slanted one", [40, 50, 60, 35, 40, 50], 24, 36],
  ["one slanted the other way", [30, 80, 90, 150, 100, 105], 24, 36],
  ["a thin one", [12, 40, 150, 80, 95, 100], 24, 36],
  // A little off a shape of fewer corners: short edges, but edges.
  ["a box, one angle a little off", [60, 60, 60, 90, 90, 90.04], 12, 18],
  ["a box, two angles a little off", [56, 62, 68, 90.04, 90, 89.97], 18, 28],
  ["a box, all three a little off", [56, 62, 68, 90.01, 90.02, 89.97], 24, 36],
  ["a long prism, a little off", [50, 60, 150, 90, 90.01, 110], 18, 28],
  ["a hexagonal prism, its edges a little unlike", [52.001, 52, 66, 90, 90, 120], 12, 18],
  ["a hexagonal prism, a little off", [52, 52, 66, 90.02, 89.99, 120.01], 24, 36],
  ["one whose a + b is still square to c", [52, 52, 66, 90.01, 89.99, 120.01], 18, 28],
  ["a rhombic dodecahedron, its edges a little unlike", [70.123, 70.124, 70.123, 60, 60, 60], 24, 36],
];

test("the points nearest to a middle: checked against what they are, in cells of any angles", () => {
  for (const [what, cell, corners, edges] of SHAPES) {
    const shape = nearestShape(cell, MIDDLE);
    assert.deepEqual([shape.corners.length, shape.edges.length], [corners, edges], what);
    assertNearest(shape, cell, MIDDLE);
    // The same edges in the same order wherever the middle is, and the shape around it.
    const other = nearestShape(cell, [0, 0, 0]);
    assert.deepEqual(other.edges, shape.edges);
    shape.corners.forEach((p, n) => assert.ok(length(minus(minus(p, MIDDLE), other.corners[n])) < 1e-9, what));
  }
});

test("a truncated octahedron's edges are all alike", () => {
  const { corners, edges } = nearestShape(OCTAHEDRON, MIDDLE);
  // The cube it is cut from has edges of 2a / √3, and its own are those over 2 √2.
  for (const [a, b] of edges) {
    assert.ok(Math.abs(length(minus(corners[a], corners[b])) - 60 * 2 / Math.sqrt(3) / Math.sqrt(8)) < 1e-4);
  }
});

test("corners parted by single precision alone are one", () => {
  const off = 2.5e-6; // degrees: 90 as some programs write it
  for (const [cell, corners, edges] of [
    [[56, 62, 68, 90 + off, 90 + off, 90 + off], 8, 12],
    [[52, 52, 66, 90 + off, 90 - off, 120], 12, 18],
    [[70, 70, 70, 60 + off, 60, 60 - off], 14, 24],
  ] as [Cell, number, number][]) {
    const shape = nearestShape(cell, MIDDLE), exact = nearestShape(cell.map((v) => Math.round(v)), MIDDLE);
    assert.deepEqual([shape.corners.length, shape.edges.length], [corners, edges], `${cell}`);
    // Each is a corner of the cell without that error, to what single precision tells at such a distance.
    for (const p of shape.corners) assert.ok(exact.corners.some((q) => length(minus(p, q)) < 2e-5), `${cell}`);
  }
});

test("a box a little off right angles: from the origin as its edges are, around a centre the shape of its own angles", () => {
  const cell: Cell = [60, 60, 60, 90, 90, 90.04];
  assert.equal(angleText(cell), "");
  assert.equal(shapeDrawn(cell, null).corners.length, 8);
  assertNearest(shapeDrawn(cell, MIDDLE), cell, MIDDLE);
});

test("a cell without a volume is drawn as its edges, and nothing hangs", () => {
  const { corners, edges } = nearestShape([10, 20, 30, 60, 60, 120], [0, 0, 0]);
  assert.deepEqual([corners.length, edges.length], [8, 12]);
});

test("what is a truncated octahedron: three edges alike to 0.1 %, three angles within 0.05 of 109.47", () => {
  for (const cell of [OCTAHEDRON, [60, 60.05, 60, 109.47, 109.43, 109.51]]) assert.ok(isOctahedron(cell), `${cell}`);
  for (const cell of [[60, 60.07, 60, T, T, T], [60, 60, 60, T, T, 109.53], [60, 60, 60, 109.41, T, T],
    [60, 60, 60, 90, 90, 90], [60, 60, 60, 180 - T, T, 180 - T]]) assert.ok(!isOctahedron(cell), `${cell}`);
});

test("the shape drawn: a truncated octahedron where Amber leaves it, any other cell from the origin as its edges are", () => {
  assert.deepEqual(shapeDrawn(OCTAHEDRON, null), nearestShape(OCTAHEDRON, [30, 30, 30]));
  for (const cell of [[56, 62, 68, 90, 90, 90], [52, 52, 66, 90, 90, 120], [54, 60, 66, 82, 97, 104]] as Cell[]) {
    const { corners, edges } = shapeDrawn(cell, null), [a, b, c] = cellVectors(cell);
    assert.deepEqual(corners[0], [0, 0, 0]);
    assert.deepEqual([corners[1], corners[2], corners[4]], [a, b, c]);
    assert.deepEqual(corners[7], [0, 1, 2].map((d) => a[d] + b[d] + c[d]));
    // The 4 edges along a, then those along b, then along c.
    assert.equal(edges.length, 12);
    edges.forEach(([from, to], n) =>
      assert.ok(length(minus(minus(corners[to], corners[from]), [a, b, c][Math.floor(n / 4)])) < 1e-9));
  }
});

test("around a centre, the nearest shape of any cell; a right-angled one line for line as from the origin", () => {
  for (const [, cell] of SHAPES) assert.deepEqual(shapeDrawn(cell, MIDDLE), nearestShape(cell, MIDDLE));
  const box: Cell = [56, 62, 68, 90, 90, 90], plain = shapeDrawn(box, null), around = shapeDrawn(box, MIDDLE);
  assert.deepEqual(around.edges, plain.edges);
  around.corners.forEach((p, n) =>
    assert.ok(length(minus(minus(p, plain.corners[n]), minus(MIDDLE, [28, 31, 34]))) < 1e-9));
});

test("what is said of the angles", () => {
  assert.equal(angleText(OCTAHEDRON), " · truncated octahedron");
  assert.equal(angleText([56, 62, 68, 90, 90, 90]), "");
  assert.equal(angleText([60, 60, 60, 90.04, 89.96, 90]), "");
  assert.equal(angleText([52, 52, 66, 90, 90, 120]), " · 90.0 × 90.0 × 120.0°");
  assert.equal(angleText([50, 60, 70, 90, 90.06, 90]), " · 90.0 × 90.1 × 90.0°");
  assert.equal(angleText([50, 60, 70, T, T, T]), " · 109.5 × 109.5 × 109.5°");
});
