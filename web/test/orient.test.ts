import assert from "node:assert/strict";
import { test } from "node:test";
import { linesAmong, linesRead, MOST_STICKS, widthSeen } from "../src/core/lines_seen.ts";
import { cross, dot, normalize, quatAxisAngle, quatMatrix, type Quat, type Vec3 } from "../src/core/math.ts";
import { fibonacciSphere, keptUp, lookRotation, occludedFrom, orient, ORIENT_DIRECTIONS, planeNormal, screenAxes,
  sphereScores, symmetricEigen } from "../src/core/orient.ts";

/** A ligand of four points around the origin (a regular tetrahedron: it spreads alike every way, so has no plane). */
const TETRAHEDRON = [1, 1, 1, -1, -1, 1, -1, 1, -1, 1, -1, -1].map((v) => v * 0.8);

/** Points on a sphere of the radius around the origin, but those within `opening` radians of the direction. */
function shellWithOpening(radius: number, points: number, opening: Vec3, angle: number): number[] {
  const sphere = fibonacciSphere(points), o = normalize(opening), out: number[] = [];
  for (let i = 0; i < points; i++) {
    const p: Vec3 = [sphere[i * 3], sphere[i * 3 + 1], sphere[i * 3 + 2]];
    if (dot(p, o) > Math.cos(angle)) continue;
    out.push(p[0] * radius, p[1] * radius, p[2] * radius);
  }
  return out;
}

/** A flat ring of six points, radius 1.4 Å, around the origin in the plane of this normal. */
function ring(normal: Vec3): number[] {
  const n = normalize(normal);
  const a = normalize(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const b = cross(n, a);
  const out: number[] = [];
  for (let k = 0; k < 6; k++) {
    const t = (k * Math.PI) / 3;
    for (let i = 0; i < 3; i++) out.push(1.4 * (Math.cos(t) * a[i] + Math.sin(t) * b[i]) + [5, -2, 3][i]);
  }
  return out;
}

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

test("the candidates spread evenly on the sphere: unit vectors, no two alike, centred", () => {
  const s = fibonacciSphere(ORIENT_DIRECTIONS);
  assert.equal(s.length, ORIENT_DIRECTIONS * 3);
  const sum: Vec3 = [0, 0, 0];
  let closest = 1;
  for (let i = 0; i < ORIENT_DIRECTIONS; i++) {
    const p: Vec3 = [s[i * 3], s[i * 3 + 1], s[i * 3 + 2]];
    assert.ok(near(Math.hypot(...p), 1, 1e-9));
    for (let k = 0; k < 3; k++) sum[k] += p[k];
    for (let j = 0; j < i; j++) closest = Math.min(closest, 1 - dot(p, [s[j * 3], s[j * 3 + 1], s[j * 3 + 2]]));
  }
  assert.ok(Math.hypot(...sum) / ORIENT_DIRECTIONS < 0.01);
  assert.ok(closest > 1 - Math.cos((5 * Math.PI) / 180), `two candidates ${Math.acos(1 - closest)} rad apart`);
});

test("the symmetric eigen solver: values in increasing order, vectors orthonormal, A v = λ v", () => {
  const m = [4, 1, -2, 1, 3, 0.5, -2, 0.5, 6];
  const { values, vectors } = symmetricEigen(m);
  assert.ok(values[0] <= values[1] && values[1] <= values[2]);
  for (let k = 0; k < 3; k++) {
    const v = vectors[k];
    const av: Vec3 = [0, 1, 2].map((r) => m[r * 3] * v[0] + m[r * 3 + 1] * v[1] + m[r * 3 + 2] * v[2]) as Vec3;
    for (let i = 0; i < 3; i++) assert.ok(near(av[i], values[k] * v[i], 1e-9), `${av} vs ${values[k]} ${v}`);
    for (let j = 0; j < k; j++) assert.ok(near(dot(v, vectors[j]), 0, 1e-9));
  }
  assert.ok(near(values[0] + values[1] + values[2], 13, 1e-9));
  // A diagonal matrix: its axes.
  const d = symmetricEigen([2, 0, 0, 0, 1, 0, 0, 0, 3]);
  assert.deepEqual(d.values, [1, 2, 3]);
  assert.ok(near(Math.abs(d.vectors[0][1]), 1));
});

test("the plane's normal: a ring's axis; none for a line or a tetrahedron", () => {
  const n = normalize([1, 2, -0.5]);
  const found = planeNormal(ring(n));
  assert.ok(found && near(Math.abs(dot(found, n)), 1, 1e-6));
  assert.equal(planeNormal([0, 0, 0, 1, 0, 0, 2, 0, 0]), null);
  assert.equal(planeNormal(TETRAHEDRON), null);
  assert.equal(planeNormal([0, 0, 0, 1, 1, 1]), null);
});

test("the camera's rotation looking along −back has rows right, up and back", () => {
  const back = normalize([0.3, -0.8, 0.5]), up = keptUp(back, [0, 1, 0], [0, 0, 1]);
  const q = lookRotation(back, up);
  const axes = screenAxes(q);
  for (let i = 0; i < 3; i++) {
    assert.ok(near(axes.back[i], back[i]));
    assert.ok(near(axes.up[i], up[i]));
  }
  const m = quatMatrix(q);
  const right: Vec3 = [m[0], m[4], m[8]];
  assert.ok(near(dot(cross(right, axes.up), back), 1));
});

test("a ligand inside a shell of points with one opening is looked at through the opening", () => {
  const opening = normalize([1, 2, -0.5]), angle = (40 * Math.PI) / 180;
  const shell = shellWithOpening(10, 3000, opening, angle);
  const identity: Quat = [0, 0, 0, 1];
  const chosen = orient(TETRAHEDRON, shell, identity);
  assert.ok(dot(chosen.direction, opening) > Math.cos(angle),
    `looks along ${chosen.direction}, ${Math.acos(dot(chosen.direction, opening))} rad off the opening`);
  assert.ok(chosen.score <= 3, `score ${chosen.score}`);
  assert.equal(chosen.score, occludedFrom(TETRAHEDRON, shell, chosen.direction));
  // From the current direction (the back axis, +z), the shell is in front.
  assert.ok(occludedFrom(TETRAHEDRON, shell, [0, 0, 1]) > 20);
  // The camera's back axis is the direction chosen: the eye at c + d·distance, looking at c.
  const { back } = screenAxes(chosen.rotation);
  for (let i = 0; i < 3; i++) assert.ok(near(back[i], chosen.direction[i]));
});

test("the score counts the occluders in front, within the ligand's radius plus 2 Å of the ray", () => {
  const ligand = [0, 0, 0, 1, 0, 0]; // centre (0.5, 0, 0), radius 0.5: the tube's radius 2.5
  // In front along +z: on the axis, 2.4 Å off it, and 2 Å off it just past the centre; not 2.6 Å off it, nor behind.
  const occluders = [0.5, 0, 5, 0.5, 2.4, 9, 0.5, 2.6, 9, 0.5, 0, -5, 2.5, 0, 0.1];
  assert.equal(occludedFrom(ligand, occluders, [0, 0, 1]), 3);
  assert.equal(occludedFrom(ligand, occluders, [0, 0, -1]), 1);
});

test("a flat set of points with no occluders ends face-on", () => {
  for (const normal of [[1, 1, 1], [0.2, -1, 0.4], [1, 0, 0]] as Vec3[]) {
    const n = normalize(normal);
    const chosen = orient(ring(n), [], quatAxisAngle([0.4, 1, 0.2], 0.7));
    assert.ok(Math.abs(dot(chosen.direction, n)) > Math.cos((12 * Math.PI) / 180),
      `${chosen.direction} is ${Math.acos(Math.abs(dot(chosen.direction, n)))} rad off the normal ${n}`);
    assert.equal(chosen.score, 0);
  }
});

test("a selection with no plane and nothing in front keeps the current direction", () => {
  const rotation = quatAxisAngle([0.4, 1, 0.2], 0.7);
  const chosen = orient(TETRAHEDRON, [], rotation);
  const { back } = screenAxes(rotation);
  for (let i = 0; i < 3; i++) assert.ok(near(chosen.direction[i], back[i]));
});

test("the up vector is kept: the current up with its part along the new direction taken off, so no roll", () => {
  const opening = normalize([1, 2, -0.5]);
  const shell = shellWithOpening(10, 3000, opening, (40 * Math.PI) / 180);
  for (const rotation of [[0, 0, 0, 1], quatAxisAngle([1, 0.3, 0], 1.1), quatAxisAngle([0, 0, 1], 2.5)] as Quat[]) {
    const before = screenAxes(rotation);
    const chosen = orient(TETRAHEDRON, shell, rotation);
    const after = screenAxes(chosen.rotation);
    const d = chosen.direction, along = dot(before.up, d);
    const expected = normalize([before.up[0] - along * d[0], before.up[1] - along * d[1],
      before.up[2] - along * d[2]]);
    for (let i = 0; i < 3; i++) assert.ok(near(after.up[i], expected[i]), `${after.up} vs ${expected}`);
    // As close to the current up as a screen up looking along −d can be.
    assert.ok(near(dot(after.up, before.up), Math.sqrt(1 - along * along)));
  }
  // Turning to look along the current up: the current back goes to the screen's bottom.
  const up = keptUp([0, 1, 0], [0, 1, 0], [0, 0, 1]);
  assert.deepEqual(up.map((v) => Math.round(v * 1e9) / 1e9 + 0), [0, 0, -1]);
});

test("the same input gives the same direction", () => {
  const shell = shellWithOpening(9, 2000, [0, -1, 0.3], (45 * Math.PI) / 180);
  const flat = ring([0.3, 0.1, 1]);
  const rotation = quatAxisAngle([1, 1, 0], 0.4);
  for (const ligand of [TETRAHEDRON, flat]) {
    const a = orient(ligand, shell, rotation);
    const b = orient([...ligand], [...shell], [...rotation] as Quat);
    assert.deepEqual(a, b);
    assert.deepEqual(orient(ligand, shell, rotation), a);
  }
});

test("a camera that looks so already keeps its rotation to the last bit, whichever its sign", () => {
  for (let k = 0; k < 24; k++) {
    const shell = shellWithOpening(9, 2000, [Math.sin(k), Math.cos(2 * k), 0.3], (45 * Math.PI) / 180);
    const first = orient(TETRAHEDRON, shell, quatAxisAngle([1, k, 0.5], 0.3 * k)).rotation;
    assert.deepEqual(orient(TETRAHEDRON, shell, first).rotation, first, `${k}`);
    const other = first.map((v) => -v) as Quat;
    assert.deepEqual(orient(TETRAHEDRON, shell, other).rotation, other, `${k}`);
  }
});

test("the scores spread over the grid are those of the plain count, direction by direction", () => {
  let seed = 11;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 30 - 15;
  const points = Array.from({ length: 6000 }, random);
  const sphere = fibonacciSphere(ORIENT_DIRECTIONS);
  for (const ligand of [TETRAHEDRON, ring([0.3, 0.1, 1]), [2, 1, -3]]) {
    const scores = sphereScores(ligand, points);
    for (let k = 0; k < ORIENT_DIRECTIONS; k++) {
      const d: Vec3 = [sphere[k * 3], sphere[k * 3 + 1], sphere[k * 3 + 2]];
      assert.equal(scores[k], occludedFrom(ligand, points, d), `direction ${k}`);
    }
  }
});

test("a ring among near-ties is seen face-on, not through atoms by the smallest turn", () => {
  // The ring's normal is the last candidate on the sphere; three occluders lie in front of it along the current
  // direction, +z (within the tie of 3 of the lowest score, 0), and none along the normal.
  const sphere = fibonacciSphere(ORIENT_DIRECTIONS), last = ORIENT_DIRECTIONS - 1;
  const normal: Vec3 = [sphere[last * 3], sphere[last * 3 + 1], sphere[last * 3 + 2]];
  const flat = ring(normal), c = [5, -2, 3];
  const occluders = [3.8, 7.6, 11.4].flatMap((z) => [c[0], c[1], c[2] + z]);
  assert.equal(occludedFrom(flat, occluders, [0, 0, 1]), 3);
  const chosen = orient(flat, occluders, [0, 0, 0, 1]);
  assert.equal(chosen.score, 0);
  for (let i = 0; i < 3; i++) assert.ok(near(chosen.direction[i], normal[i]), `${chosen.direction} vs ${normal}`);
});

test("with lines that end on it, a selection is looked at from where most are read, seen nearly as wide as it can be", () => {
  const rotation: Quat = [0, 0, 0, 1], today = orient(TETRAHEDRON, [], rotation);
  // One line along the view, end-on, and one across it behind a stick along it: none is read from there.
  const lines = [0, 0, 0, 0, 0, 3, 0, 0, 0, 3, 0, 0], sticks = [-1, 0, 4, 4, 0, 4], among = { lines, sticks };
  assert.equal(linesRead(among, today.direction).read, 0);
  const chosen = orient(TETRAHEDRON, [], rotation, among);
  assert.equal(linesRead(among, chosen.direction).read, 2);
  // Points along x, seen end-on now, from where their line is read: not from there, for they would be one.
  const row = [-4, 0, 0, 0, 0, 0, 4, 0, 0], alone = { lines: [4, 0, 0, 4, 3, 0], sticks: [] }, width = widthSeen(row);
  const along = lookRotation([1, 0, 0], [0, 1, 0]), { direction } = orient(row, [], along, alone);
  assert.ok(near(orient(row, [], along).direction[0], 1));
  assert.ok(width(direction) >= 0.88 * width([0, 0, 1]) - 0.01, `${direction}`);
  assert.equal(linesRead(alone, direction).read, 1);
});

test("lines are read past more points than without them, 35% or 8 more than the fewest, and no farther", () => {
  // Two lines of 0.91 Å, along x and y: both are read from +z, with that many points in front, and from about −z, with none.
  const wall = (n: number) => Array.from({ length: n }, (_, k) => [0, 0, 6 + k]).flat(), rotation = lookRotation([0, 0, 1], [0, 1, 0]);
  const among = { lines: [0, 0, 0, 0.91, 0, 0, 0, 0, 0, 0, 0.91, 0], sticks: [] as number[] };
  assert.equal(orient(TETRAHEDRON, wall(8), rotation, among).score, 8);
  assert.ok(orient(TETRAHEDRON, wall(8), rotation).score <= 3);
  assert.equal(orient(TETRAHEDRON, wall(9), rotation, among).score, 0);
});

test("without a line, or with too many sticks, it looks as it did, to the last bit", () => {
  const shell = shellWithOpening(9, 2000, [0, -1, 0.3], (45 * Math.PI) / 180), rotation = quatAxisAngle([1, 1, 0], 0.4);
  const line = { a: [0, 0, 0] as Vec3, b: [0, 0, 3] as Vec3 }, atoms = () => [0, 0, 0, 1, 0, 0, 0, 1];
  const many = Array.from({ length: (MOST_STICKS + 1) * 2 }, (_, k) => k % 2), positions = [0, 0, 0, 1, 0, 0];
  for (const ligand of [TETRAHEDRON, ring([0.3, 0.1, 1])]) {
    const today = orient(ligand, shell, rotation);
    assert.deepEqual(orient(ligand, shell, rotation, linesAmong([], positions, [0, 1], atoms)), today);
    assert.deepEqual(orient(ligand, shell, rotation, linesAmong([line], positions, many, atoms)), today);
  }
});

test("100000 occluders are scored over every candidate in under 150 ms", () => {
  const points = new Float32Array(300000);
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 80 - 40;
  for (let i = 0; i < points.length; i++) points[i] = random();
  // The best of five runs, so a pause of the machine's alone does not fail it.
  let best = Infinity;
  for (let run = 0; run < 5; run++) {
    const start = performance.now();
    const chosen = orient(TETRAHEDRON, points, [0, 0, 0, 1]);
    best = Math.min(best, performance.now() - start);
    assert.ok(chosen.score >= 0);
  }
  assert.ok(best < 150, `${best} ms`);
});
