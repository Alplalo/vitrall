// The residues near some atoms (core/near.ts): against every pair measured, at the limit, with hydrogens and without, and
// which of several pairs as near.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Near, type NearOptions, nearResidues } from "../src/core/near.ts";
import type { Scene } from "../src/core/scene.ts";

/** An atom: its residue, its element and where it is. */
type Atom = [residue: number, element: number, x: number, y?: number, z?: number];

/** A scene of these atoms, those given points that are no atom, of radius 0. */
const sceneOf = (atoms: readonly Atom[], points: readonly number[] = []) => ({
  header: { atoms: atoms.length, residues: Math.max(...atoms.map(([r]) => r)) + 1 } as Scene["header"],
  radii: Float32Array.from(atoms, (_, i) => (points.includes(i) ? 0 : 1.7)),
  positions: Float32Array.from(atoms.flatMap(([, , x, y = 0, z = 0]) => [x, y, z])),
  elements: Uint8Array.from(atoms, ([, element]) => element), residueIndex: Uint32Array.from(atoms, ([r]) => r),
});

/** The residues near those of residue 0, as [residue, its atom, the one of residue 0]. */
function near(atoms: readonly Atom[], limit: number, options: NearOptions = {}, points: readonly number[] = []): number[][] {
  const found = nearResidues(sceneOf(atoms, points), Uint8Array.from(atoms, ([r]) => (r === 0 ? 1 : 0)), limit, options);
  return found.map(({ residue, atom, own }) => [residue, atom, own]);
}

test("the limit itself counts, also where single precision puts the two a hair past it; what is farther does not", () => {
  assert.deepEqual(near([[0, 6, 0], [1, 6, 4], [2, 6, -4.01]], 4), [[1, 1, 0]]);
  // Atoms of a file's three decimals, 3.6 Å apart: most of these pairs are not so in single precision.
  for (let k = 0; k < 200; k++) {
    const x = Number((k * 7.123 - 600).toFixed(3));
    assert.deepEqual(near([[0, 6, x], [1, 6, Number((x + 3.6).toFixed(3))]], 3.6), [[1, 1, 0]], `at ${x}`);
    assert.deepEqual(near([[0, 6, x], [1, 6, Number((x + 3.601).toFixed(3))]], 3.6), [], `past it, at ${x}`);
  }
});

test("heavy atoms alone on both sides, unless hydrogens are asked for", () => {
  const atoms: Atom[] = [[0, 7, 0], [0, 1, 1], [1, 1, 2.5], [1, 8, 3.5], [2, 1, -2], [3, 6, 4.5]];
  assert.deepEqual(near(atoms, 4), [[1, 3, 0]]);
  assert.deepEqual(near(atoms, 4, { hydrogens: true }), [[1, 2, 1], [2, 4, 0], [3, 5, 1]]);
  assert.deepEqual(near([[0, 1, 0], [1, 6, 1]], 4), []); // no heavy atom to be near of
});

test("a point of radius 0 is left out on both sides, with hydrogens too; an atom of no element with a radius counts", () => {
  const beside: Atom[] = [[0, 6, 0], [1, 8, 4.1], [1, 0, 3.95]], asked: Atom[] = [[0, 8, 0], [0, 0, 0.15], [1, 6, 4.1]];
  for (const hydrogens of [false, true]) {
    assert.deepEqual(near(beside, 4, { hydrogens }, [2]), []);
    assert.deepEqual(near(beside, 4.1, { hydrogens }, [2]), [[1, 1, 0]]);
    assert.deepEqual(near(beside, 4, { hydrogens }), [[1, 2, 0]]);
    assert.deepEqual(near(asked, 4, { hydrogens }, [1]), []);
    assert.deepEqual(near(asked, 4.1, { hydrogens }, [1]), [[1, 2, 0]]);
    assert.deepEqual(near(asked, 4, { hydrogens }), [[1, 2, 1]]);
  }
});

test("as near: the residues in the scene's order, and of a residue its first atom, with the first of those asked about", () => {
  assert.deepEqual(near([[2, 6, 3], [1, 6, 0, -3], [1, 6, 0, 3], [0, 6, 0]], 4), [[1, 1, 3], [2, 0, 3]]);
  assert.deepEqual(near([[0, 6, 1], [0, 6, -1], [1, 6, 0, 2], [1, 6, 0, -2]], 4), [[1, 2, 0]]);
  // Among many asked about, in more than one part: the first of them, wherever it was put.
  const ring = Array.from({ length: 40 }, (_, k): Atom => [0, 6, k % 2 ? 2 : -2, 0, 0]);
  assert.deepEqual(near([...ring, [1, 6, 0]], 4), [[1, 40, 0]]);
});

test("those asked about are aside, the rest of their residue is not; hidden atoms and atoms nowhere are left out", () => {
  const atoms: Atom[] = [[0, 6, 0], [0, 6, 1.5], [1, 6, 3], [2, 6, -3], [3, 6, NaN]], scene = sceneOf(atoms);
  const found = (mask: number[], hidden: number[] | null = null) =>
    nearResidues(scene, mask, 4, { hidden }).map(({ residue, atom, own }) => [residue, atom, own]);
  assert.deepEqual(found([1, 0, 0, 0, 0]), [[0, 1, 0], [1, 2, 0], [2, 3, 0]]);
  assert.deepEqual(found([1, 1, 0, 0, 0]), [[1, 2, 1], [2, 3, 0]]);
  assert.deepEqual(found([1, 1, 0, 0, 0], [0, 1, 0, 1, 0]), [[1, 2, 0]]);
  assert.deepEqual(found([1, 1, 0, 0, 0], [1, 1, 0, 0, 0]), []);
  assert.deepEqual(found([1, 1, 1, 1, 1]), []);
  assert.deepEqual(found([0, 0, 0, 0, 1]), []);
});

test("the same as every pair measured, for a few atoms and for many, near and far", () => {
  let state = 11;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (const [own, limit] of [[9, 4], [9, 20], [600, 3], [600, 0.5]]) {
    const atoms = Array.from({ length: 1500 }, (_, i): Atom =>
      [Math.floor(i / 6), next() < 0.4 ? 1 : 6, 24 * next(), 24 * next(), 24 * next()]);
    const scene = sceneOf(atoms), mask = Uint8Array.from(atoms, (_, i) => (i < own ? 1 : 0));
    const p = scene.positions, best = new Map<number, Near>();
    for (let i = own; i < atoms.length; i++) {
      for (let j = 0; atoms[i][1] !== 1 && j < own; j++) {
        if (atoms[j][1] === 1) continue;
        const distance = Math.sqrt((p[i * 3] - p[j * 3]) ** 2 + (p[i * 3 + 1] - p[j * 3 + 1]) ** 2 + (p[i * 3 + 2] - p[j * 3 + 2]) ** 2);
        const residue = atoms[i][0], known = best.get(residue);
        if (distance <= limit && (!known || distance < known.distance)) best.set(residue, { residue, atom: i, own: j, distance });
      }
    }
    assert.ok(best.size > 3, `${own}, ${limit}`);
    assert.deepEqual(nearResidues(scene, mask, limit), [...best.values()].sort((a, b) => a.distance - b.distance));
  }
});
