import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCEPTORS, findOverlaps, HBOND_OVERLAP, METALS, MIN_OVERLAP, type OverlapAtoms, POLAR_OVERLAP,
  SEVERE_OVERLAP } from "../src/core/overlaps.ts";

/** The van der Waals radii the server sends (src/vitrall/elements.py), for the elements used here. */
const RADII: Record<number, number> = { 1: 1.10, 6: 1.70, 7: 1.55, 8: 1.52, 11: 2.27, 17: 1.75, 30: 1.39 };

/** The categories the atoms are of: 0 other, 1 ion. */
const CATEGORIES = ["other", "ion"];

type Atom = [element: number, residue: number, position: [number, number, number], category?: number];

/** The atoms the finder reads: these atoms (each of the residue given, and of the category given, else other) and
 * these bonds. */
function atomsOf(rows: Atom[], bonds: [number, number][] = []): OverlapAtoms {
  return {
    positions: new Float32Array(rows.flatMap((a) => a[2])),
    radii: new Float32Array(rows.map((a) => RADII[a[0]])),
    elements: new Uint8Array(rows.map((a) => a[0])),
    residueIndex: new Uint32Array(rows.map((a) => a[1])),
    bonds: new Uint32Array(bonds.flat()),
    categories: new Uint8Array(rows.map((a) => a[3] ?? 0)),
    header: { categories: CATEGORIES },
  };
}

const close = (a: number, b: number) => Math.abs(a - b) < 1e-4;

test("the thresholds: 0.4 Å, 1.2 Å for a hydrogen-bond pair, 1.0 Å for N or O with N or O, severe from 1.0 Å; the "
  + "metals as bonds.py names them", () => {
  assert.equal(MIN_OVERLAP, 0.4);
  assert.equal(HBOND_OVERLAP, 1.2);
  assert.equal(POLAR_OVERLAP, 1.0);
  assert.equal(SEVERE_OVERLAP, 1.0);
  assert.deepEqual([...ACCEPTORS].sort((a, b) => a - b), [7, 8, 9, 17, 35]);
  for (const z of [3, 11, 12, 19, 20, 13, 25, 26, 29, 30, 48, 80, 82]) assert.ok(METALS.has(z), String(z));
  for (const z of [1, 6, 7, 8, 9, 15, 16, 17, 34, 35, 53]) assert.ok(!METALS.has(z), String(z));
});

test("two atoms at the opposite corners of a large scene cost little of what all of it does", () => {
  // 120,004 carbons, each its own residue: two pairs too close, the others on a grid 3.6 Å wide, none too close.
  const n = 120_004, side = 50, positions = new Float32Array(3 * n);
  positions.set([0, 0, 0, 1.9, 0, 0, 0, 6, 0, 1.9, 6, 0]);
  for (let k = 0; k < n - 4; k++) {
    positions.set([30 + 3.6 * Math.floor(k / side ** 2), 3.6 * (Math.floor(k / side) % side), 3.6 * (k % side)], 3 * (k + 4));
  }
  const scene: OverlapAtoms = { positions, radii: new Float32Array(n).fill(1.7), elements: new Uint8Array(n).fill(6),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => i), bonds: new Uint32Array(0) };
  const timed = (mask: Uint8Array | null) => {
    const from = performance.now(), found = findOverlaps(scene, mask).map((p) => [p.a, p.b]);
    return { found, time: performance.now() - from };
  };
  const corners = new Uint8Array(n);
  corners[0] = corners[n - 1] = 1;
  const all = [timed(null), timed(null)], few = Array.from({ length: 5 }, () => timed(corners));
  assert.deepEqual([all[0].found, few[0].found], [[[0, 1], [2, 3]], [[0, 1]]]);
  const least = (runs: { time: number }[]) => Math.min(...runs.map((r) => r.time));
  assert.ok(least(few) < least(all) / 4, `${least(few)} ms of ${least(all)} ms`);
});

test("two residues' carbons at 2.6 Å overlap by 0.8 Å; at 3.1 Å they do not", () => {
  const found = findOverlaps(atomsOf([[6, 0, [0, 0, 0]], [6, 1, [2.6, 0, 0]]]));
  assert.equal(found.length, 1);
  assert.equal(found[0].a, 0);
  assert.equal(found[0].b, 1);
  assert.ok(close(found[0].distance, 2.6));
  assert.ok(close(found[0].overlap, 0.8));
  assert.equal(found[0].severe, false);
  assert.deepEqual(findOverlaps(atomsOf([[6, 0, [0, 0, 0]], [6, 1, [3.1, 0, 0]]])), []);
  // Two atoms of one residue never.
  assert.deepEqual(findOverlaps(atomsOf([[6, 0, [0, 0, 0]], [6, 0, [2.0, 0, 0]]])), []);
});

test("bonded, 1-3 and 1-4 pairs are left out; a 1-5 pair is not", () => {
  // Atom 0, of residue 0, bonded to 1, which leads on through 2, 3 and 4 of residue 1: each of 1 to 4 2.5 Å from 0.
  const at = (angle: number): [number, number, number] => [2.5 * Math.cos(angle), 2.5 * Math.sin(angle), 0];
  const rows: Atom[] = [[6, 0, [0, 0, 0]], [6, 1, at(0)], [6, 1, at(Math.PI / 2)], [6, 1, at(Math.PI)],
    [6, 1, at(3 * Math.PI / 2)]];
  const found = findOverlaps(atomsOf(rows, [[0, 1], [1, 2], [2, 3], [3, 4]]));
  assert.deepEqual(found.map((p) => [p.a, p.b]), [[0, 4]]);
  // The bonds' order in the list, and their direction, do not matter.
  const reversed = findOverlaps(atomsOf(rows, [[4, 3], [2, 1], [3, 2], [1, 0]]));
  assert.deepEqual(reversed.map((p) => [p.a, p.b]), [[0, 4]]);
  // Without the bonds, every pair across the residues is found.
  assert.equal(findOverlaps(atomsOf(rows)).length, 4);
});

test("a polar hydrogen 1.9 Å or 1.59 Å from another residue's O is a hydrogen bond, not an overlap; at 1.2 Å it is, "
  + "severe", () => {
  // N–H of residue 0 along x; O of residue 1 further along it.
  const pair = (o: number) => atomsOf([[7, 0, [0, 0, 0]], [1, 0, [1, 0, 0]], [8, 1, [1 + o, 0, 0]]], [[0, 1]]);
  assert.deepEqual(findOverlaps(pair(1.9)), []);
  assert.deepEqual(findOverlaps(pair(1.59)), []); // overlap 1.03 Å: under 1.2 Å
  const found = findOverlaps(pair(1.2));
  assert.equal(found.length, 1); // H–O only: N–O (2.2 Å, overlap 0.87) is an N or O with an O under 1.0 Å
  assert.deepEqual([found[0].a, found[0].b], [1, 2]);
  assert.ok(close(found[0].overlap, 1.42));
  assert.equal(found[0].severe, true);
  // A water's O 1.59 Å from another water's H (the O–O pair 2.55 Å apart, overlap 0.49, under 1.0 Å): none.
  const waters = atomsOf([[8, 0, [0, 0, 0]], [1, 0, [0.96, 0, 0]], [8, 1, [2.55, 0, 0]]], [[0, 1]]);
  assert.deepEqual(findOverlaps(waters), []);
  // A hydrogen on a carbon 1.9 Å from the O is an overlap (0.72 Å).
  const apolar = findOverlaps(atomsOf([[6, 0, [0, 0, 0]], [1, 0, [1, 0, 0]], [8, 1, [2.9, 0, 0]]], [[0, 1]]));
  assert.deepEqual(apolar.map((p) => [p.a, p.b]), [[1, 2]]);
  assert.ok(close(apolar[0].overlap, 0.72));
});

test("O–O at 2.6 Å is a hydrogen-bond pair, not an overlap; at 2.0 Å it is", () => {
  assert.deepEqual(findOverlaps(atomsOf([[8, 0, [0, 0, 0]], [8, 1, [2.6, 0, 0]]])), []);
  assert.deepEqual(findOverlaps(atomsOf([[7, 0, [0, 0, 0]], [8, 1, [2.6, 0, 0]]])), []);
  const found = findOverlaps(atomsOf([[8, 0, [0, 0, 0]], [8, 1, [2.0, 0, 0]]]));
  assert.equal(found.length, 1);
  assert.ok(close(found[0].overlap, 1.04) && found[0].severe);
});

test("a metal overlaps nothing: a sodium 2.4 Å from an O, a zinc 1.9 Å from a carbon", () => {
  assert.deepEqual(findOverlaps(atomsOf([[11, 0, [0, 0, 0]], [8, 1, [2.4, 0, 0]]])), []);
  assert.deepEqual(findOverlaps(atomsOf([[30, 0, [0, 0, 0]], [6, 1, [1.9, 0, 0]]])), []);
});

test("an ion overlaps nothing: a chloride 2.6 Å from a carbon, 1.59 Å from a water's H", () => {
  // Cl of the category ion; the same Cl of the category other overlaps the carbon (0.85 Å).
  assert.deepEqual(findOverlaps(atomsOf([[17, 0, [0, 0, 0], 1], [6, 1, [2.6, 0, 0]]])), []);
  const other = findOverlaps(atomsOf([[17, 0, [0, 0, 0]], [6, 1, [2.6, 0, 0]]]));
  assert.deepEqual(other.map((p) => [p.a, p.b]), [[0, 1]]);
  assert.ok(close(other[0].overlap, 0.85));
  // Cl- with a water's H (O–H along x, the H 1.59 Å from the Cl, overlap 1.26 Å): an ion, not found.
  const water = (category: number) => atomsOf([[8, 1, [0, 0, 0]], [1, 1, [0.96, 0, 0]], [17, 0, [2.55, 0, 0],
    category]], [[0, 1]]);
  assert.deepEqual(findOverlaps(water(1)), []);
  // A Cl of a ligand (not an ion) there: with the H a hydrogen-bond pair, found from 1.2 Å of overlap (1.26 Å), and
  // with the O (2.55 Å, overlap 0.72 Å) an overlap.
  assert.deepEqual(findOverlaps(water(0)).map((p) => [p.a, p.b]), [[1, 2], [0, 2]]);
  // Without the categories, the ions are not known.
  const all = atomsOf([[17, 0, [0, 0, 0], 1], [6, 1, [2.6, 0, 0]]]);
  const bare: OverlapAtoms = { positions: all.positions, radii: all.radii, elements: all.elements,
    residueIndex: all.residueIndex, bonds: all.bonds };
  assert.equal(findOverlaps(bare).length, 1);
});

test("with a selection, only the pairs with at least one atom in it", () => {
  // Pair 0–1 at 2.6 Å, pair 2–3 at 2.4 Å, far apart.
  const atoms = atomsOf([[6, 0, [0, 0, 0]], [6, 1, [2.6, 0, 0]], [6, 2, [20, 0, 0]], [6, 3, [22.4, 0, 0]]]);
  assert.equal(findOverlaps(atoms).length, 2);
  assert.deepEqual(findOverlaps(atoms, new Uint8Array([0, 1, 0, 0])).map((p) => [p.a, p.b]), [[0, 1]]);
  assert.deepEqual(findOverlaps(atoms, new Uint8Array([0, 0, 1, 0])).map((p) => [p.a, p.b]), [[2, 3]]);
  assert.deepEqual(findOverlaps(atoms, new Uint8Array(4)), []);
});

test("sorted worst first", () => {
  const atoms = atomsOf([[6, 0, [0, 0, 0]], [6, 1, [2.9, 0, 0]], [6, 2, [20, 0, 0]], [6, 3, [22.0, 0, 0]],
    [6, 4, [0, 20, 0]], [6, 5, [0, 22.5, 0]]]);
  const found = findOverlaps(atoms);
  assert.deepEqual(found.map((p) => [p.a, p.b]), [[2, 3], [4, 5], [0, 1]]);
  assert.deepEqual(found.map((p) => p.severe), [true, false, false]);
  for (let k = 1; k < found.length; k++) assert.ok(found[k - 1].overlap >= found[k].overlap);
});

test("61 000 atoms in well under a second, each pair moved close found", () => {
  // A cubic lattice of carbons 3.5 Å apart (no overlap), each its own residue, but every 97th moved 1 Å along x
  // towards the next one.
  const side = 40, n = side * side * 39;
  const rows: Atom[] = [];
  for (let i = 0; i < n; i++) {
    const x = i % side, y = Math.floor(i / side) % side, z = Math.floor(i / (side * side));
    rows.push([6, i, [x * 3.5 + (i % 97 === 0 && x + 1 < side ? 1 : 0), y * 3.5, z * 3.5]]);
  }
  const atoms = atomsOf(rows);
  const start = performance.now();
  const found = findOverlaps(atoms);
  const took = performance.now() - start;
  assert.ok(took < 1000, `${took} ms`);
  const moved = rows.filter((_, i) => i % 97 === 0 && i % side + 1 < side).length;
  assert.equal(found.length, moved);
  assert.ok(found.every((p) => p.b === p.a + 1 && close(p.overlap, 0.9)));
});

test("empty space costs nothing: 61 000 atoms and a chain far from them, in well under a second", () => {
  // Waters' oxygens on a lattice 3.1 Å apart (O–O, no overlap), and a ten-carbon chain 1.5 Å a bond, 1000 Å away on
  // each axis (bonded and 1-3 pairs, left out; no overlap); then that chain 100 000 Å away.
  const side = 40, n = side * side * 38;
  for (const far of [1000, 100000]) {
    const rows: Atom[] = [];
    for (let i = 0; i < n; i++) {
      rows.push([8, i, [(i % side) * 3.1, (Math.floor(i / side) % side) * 3.1, Math.floor(i / (side * side)) * 3.1]]);
    }
    const bonds: [number, number][] = [];
    for (let k = 0; k < 10; k++) {
      rows.push([6, n + Math.floor(k / 2), [far + 1.5 * k, far, far]]);
      if (k > 0) bonds.push([n + k - 1, n + k]);
    }
    const start = performance.now();
    const found = findOverlaps(atomsOf(rows, bonds));
    const took = performance.now() - start;
    assert.ok(took < 1000, `${far} Å away: ${took} ms`);
    assert.deepEqual(found, []);
  }
});
