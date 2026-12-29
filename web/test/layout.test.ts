import assert from "node:assert/strict";
import { test } from "node:test";
import { type FirstIn, type LaidObject, layoutOf, NONE, ownBlock, placeFrame } from "../src/core/layout.ts";
import { composeScenes } from "../src/core/objects.ts";
import type { Scene } from "../src/core/scene.ts";

type Row = [atom: string, residue: string, number: number, chain: string];

/** A scene of these atoms, atom i at (x0 + i, 0, 0); a residue is a run of atoms with one name, number and chain. */
function sceneOf(rows: Row[], x0 = 0): Scene {
  const n = rows.length;
  const atomTable = [...new Set(rows.map((a) => a[0]))];
  const residueTable = [...new Set(rows.map((a) => a[1]))];
  const chainTable = [...new Set(rows.map((a) => a[3]))];
  const residues: Row[] = [];
  const residueIndex = new Uint32Array(n);
  rows.forEach((a, i) => {
    const last = residues[residues.length - 1];
    if (!last || last[1] !== a[1] || last[2] !== a[2] || last[3] !== a[3]) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [1, 1, 1]], box: null, categories: ["other"],
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(rows.flatMap((_, i) => [x0 + i, 0, 0])),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(n),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(rows.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r[1]))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r[3]))),
    residueNumbers: new Int32Array(residues.map((r) => r[2])),
  };
}

const ALA: Row[] = [["N", "ALA", 1, "A"], ["CA", "ALA", 1, "A"]];
const GLY: Row[] = [["C", "GLY", 2, "A"], ["O", "GLY", 2, "A"]];
const SER: Row[] = [["N", "SER", 3, "A"]];
const LIG: Row[] = [["C1", "LIG", 1, ""], ["O", "LIG", 1, ""], ["N", "LIG", 1, ""]];

/** These [id, index] pairs, in order, as two arrays. */
const pairsOf = (pairs: [number, number][]) =>
  ({ ids: Uint32Array.from(pairs, (p) => p[0]), indices: Uint32Array.from(pairs, (p) => p[1]) });

/** Where atoms were first, and where residues were first: [id, index] pairs, in order. */
const firstIn = (atoms: [number, number][], residues: [number, number][]): FirstIn =>
  ({ ...pairsOf(atoms), residues: pairsOf(residues) });

/** The protein of object 1 (ALA, GLY, SER) with its GLY given to object 3: ALA and SER kept by 1, GLY held by 3; the
 * ligand, object 2, between them. */
function given(): LaidObject[] {
  return [
    { id: 1, scene: sceneOf([...ALA, ...SER]), firstIn: firstIn([[1, 0], [1, 1], [1, 4]], [[1, 0], [1, 2]]) },
    { id: 2, scene: sceneOf(LIG) },
    { id: 3, scene: sceneOf(GLY), firstIn: firstIn([[1, 2], [1, 3]], [[1, 1]]) },
  ];
}

/** Each object's composed atoms and residues, in its own order. */
const placesOf = (objects: readonly LaidObject[]) => {
  const layout = layoutOf(objects);
  return objects.map((o, k) => ({
    atoms: Array.from({ length: o.scene.header.atoms }, (_, i) => layout.atomOf(k, i)),
    residues: Array.from({ length: o.scene.header.residues }, (_, r) => layout.residueOf(k, r)),
  }));
};

test("objects that hold their own atoms: concatenated, block k object k's, saying its id", () => {
  const objects = [{ id: 4, scene: sceneOf([...ALA, ...GLY]) }, { id: 7, scene: sceneOf(LIG) }];
  const layout = layoutOf(objects);
  assert.deepEqual([layout.atoms, layout.residues], [7, 3]);
  assert.deepEqual(layout.blocks, [
    { start: 0, atoms: 4, residueStart: 0, residues: 2, id: 4 },
    { start: 4, atoms: 3, residueStart: 2, residues: 1, id: 7 },
  ]);
  assert.deepEqual(layout.places, [
    { atomStart: 0, atomAt: null, residueStart: 0, residueAt: null },
    { atomStart: 4, atomAt: null, residueStart: 2, residueAt: null },
  ]);
  assert.deepEqual([...layout.atomOwners], [0, 0, 0, 0, 1, 1, 1]);
  assert.deepEqual([...layout.residueOwners], [0, 0, 1]);
  assert.deepEqual([layout.at(4, 3), layout.at(7, 0), layout.at(7, 3), layout.at(5, 0), layout.at(4, -1)],
    [3, 4, null, null, null]);
  assert.deepEqual([layout.holder(5), layout.holder(0), layout.holder(7), layout.holder(-1)],
    [{ object: 1, atom: 1 }, { object: 0, atom: 0 }, null, null]);
  // In the order listed, whatever the ids; none, no atoms; an object of none has its block.
  assert.deepEqual(layoutOf([objects[1], objects[0]]).blocks.map((b) => [b.id, b.start]), [[7, 0], [4, 3]]);
  assert.deepEqual([layoutOf([]).atoms, layoutOf([]).blocks], [0, []]);
  const empty = layoutOf([{ id: 1, scene: sceneOf([]) }, objects[1]]);
  assert.deepEqual(empty.blocks.map((b) => [b.id, b.start, b.atoms]), [[1, 0, 0], [7, 0, 3]]);
});

test("atoms of one first object shared by two owners, interleaved: each in its first place, residues kept whole", () => {
  const objects = given(), layout = layoutOf(objects);
  assert.deepEqual([layout.atoms, layout.residues], [8, 4]);
  // Object 1's atoms in their first order, whoever holds them (ALA, GLY, SER), then the ligand's; none first in 3.
  assert.deepEqual(layout.blocks, [
    { start: 0, atoms: 5, residueStart: 0, residues: 3, id: 1 },
    { start: 5, atoms: 3, residueStart: 3, residues: 1, id: 2 },
  ]);
  assert.deepEqual(placesOf(objects), [
    { atoms: [0, 1, 4], residues: [0, 2] },
    { atoms: [5, 6, 7], residues: [3] },
    { atoms: [2, 3], residues: [1] },
  ]);
  assert.deepEqual(layout.places[0].atomStart, -1);
  assert.deepEqual([layout.places[2].atomStart, layout.places[2].atomAt], [2, null]); // a run, its own order
  assert.deepEqual([...layout.atomOwners], [0, 0, 2, 2, 0, 1, 1, 1]);
  assert.deepEqual([...layout.residueOwners], [0, 2, 0, 1]);
  assert.deepEqual([layout.at(1, 2), layout.at(1, 4), layout.at(2, 1), layout.at(3, 0), layout.at(1, 5)],
    [2, 4, 6, null, null]);
  assert.deepEqual([layout.holder(3), layout.holder(4), layout.holder(6)],
    [{ object: 2, atom: 1 }, { object: 0, atom: 2 }, { object: 1, atom: 1 }]);
});

test("the ids in order: an open object's where it is listed, a closed one's before the next greater id", () => {
  // Object 1 closed, its GLY kept by 3: its block first, where its atoms were first placed, its places kept apart.
  const [, lig, gly] = given(), layout = layoutOf([lig, gly]);
  assert.deepEqual(layout.blocks, [
    { start: 0, atoms: 2, residueStart: 0, residues: 1, id: 1 },
    { start: 2, atoms: 3, residueStart: 1, residues: 1, id: 2 },
  ]);
  assert.deepEqual(placesOf([lig, gly]), [{ atoms: [2, 3, 4], residues: [1] }, { atoms: [0, 1], residues: [0] }]);
  assert.deepEqual([layout.at(1, 2), layout.at(1, 3), layout.at(1, 0), layout.at(1, 4)], [0, 1, null, null]);
  // Past every object listed: last.
  const late = { id: 5, scene: sceneOf(SER), firstIn: firstIn([[4, 0]], [[4, 0]]) };
  assert.deepEqual(layoutOf([lig, gly, late]).blocks.map((b) => b.id), [1, 2, 4]);
  assert.deepEqual(layoutOf([lig, late, { id: 6, scene: sceneOf(ALA) }]).blocks.map((b) => b.id), [2, 4, 6]);
});

test("an object holding atoms first in two objects, and one with no atoms of its own in its block", () => {
  const objects: LaidObject[] = [
    { id: 1, scene: sceneOf(ALA), firstIn: firstIn([[1, 0], [1, 1]], [[1, 0]]) },
    { id: 2, scene: sceneOf(LIG), firstIn: firstIn([[2, 0], [2, 1], [2, 2]], [[2, 0]]) },
    { id: 3, scene: sceneOf([...GLY, ...SER]), firstIn: firstIn([[1, 2], [1, 3], [2, 3]], [[1, 1], [2, 1]]) },
  ];
  const layout = layoutOf(objects);
  assert.deepEqual(layout.blocks, [
    { start: 0, atoms: 4, residueStart: 0, residues: 2, id: 1 },
    { start: 4, atoms: 4, residueStart: 2, residues: 2, id: 2 },
  ]);
  assert.deepEqual(placesOf(objects)[2], { atoms: [2, 3, 7], residues: [1, 3] });
  assert.deepEqual([...layout.residueOwners], [0, 2, 1, 2]);
});

test("residues whose atoms are not in order: placed by where they were first, beside atoms given away", () => {
  // Residue indices [1, 1, 0, 0, 1] (as Open Babel writes hydrogens after their residues): residue 0 first met after
  // residue 1, and still placed before it.
  const scene = sceneOf([...ALA, ...GLY, ...SER]);
  const copy = { ...scene, header: { ...scene.header, residues: 2 }, residueIndex: Uint32Array.of(1, 1, 0, 0, 1) };
  const alone = placesOf([{ id: 2, scene: copy }])[0];
  const objects: LaidObject[] = [...given(), { id: 4, scene: copy }];
  assert.deepEqual(placesOf(objects)[3], { atoms: [8, 9, 10, 11, 12], residues: [4, 5] });
  assert.deepEqual(alone, { atoms: [0, 1, 2, 3, 4], residues: [0, 1] });
  assert.deepEqual(layoutOf(objects).places[3], { atomStart: 8, atomAt: null, residueStart: 4, residueAt: null });
  // Laid out with firstIn too: its residues where they were first.
  const own = firstIn([[2, 0], [2, 1], [2, 2], [2, 3], [2, 4]], [[2, 0], [2, 1]]);
  assert.deepEqual(placesOf([{ id: 2, scene: copy, firstIn: own }])[0].residues, [0, 1]);
  // The copy gives its whole residue 0 (atoms 2 and 3) to object 3, keeping residue 1 (atoms 0, 1 and 4): residue 0 is
  // met after residue 1, and still placed first, where it was, whichever is listed first.
  const keeper = { id: 2, scene: sceneOf([...GLY, GLY[0]]), firstIn: firstIn([[2, 0], [2, 1], [2, 4]], [[2, 1]]) };
  const taker = { id: 3, scene: sceneOf(ALA), firstIn: firstIn([[2, 2], [2, 3]], [[2, 0]]) };
  assert.deepEqual(placesOf([keeper, taker]),
    [{ atoms: [0, 1, 4], residues: [1] }, { atoms: [2, 3], residues: [0] }]);
  assert.deepEqual(placesOf([taker, keeper]),
    [{ atoms: [2, 3], residues: [0] }, { atoms: [0, 1, 4], residues: [1] }]);
  assert.deepEqual([...layoutOf([keeper, taker]).residueOwners], [1, 0]);
  // Beside the object it was copied from, which holds its own: the copy's residues where they were, in its block.
  const placed = placesOf([{ id: 1, scene: sceneOf(LIG) }, keeper, taker]);
  assert.deepEqual(placed.slice(1), [{ atoms: [3, 4, 7], residues: [2] }, { atoms: [5, 6], residues: [1] }]);
});

test("a residue of no atom is placed nowhere", () => {
  const scene = sceneOf(ALA);
  const two = { ...scene, header: { ...scene.header, residues: 2 }, residueNumbers: new Int32Array([1, 2]) };
  const layout = layoutOf([{ id: 1, scene: two, firstIn: firstIn([[1, 0], [1, 1]], [[1, 0], [1, 1]]) }]);
  assert.equal(layout.residues, 1);
  assert.deepEqual(placesOf([{ id: 1, scene: two, firstIn: firstIn([[1, 0], [1, 1]], [[1, 0], [1, 1]]) }])[0].residues,
    [0, NONE]);
});

test("layoutOf throws for an id given twice, a firstIn of another size, and two atoms first at one place", () => {
  assert.throws(() => layoutOf([{ id: 1, scene: sceneOf(ALA) }, { id: 1, scene: sceneOf(LIG) }]), /id 1 .*twice/);
  assert.throws(() => layoutOf([{ id: 1, scene: sceneOf(ALA), firstIn: firstIn([[1, 0]], [[1, 0]]) }]),
    /1 atoms .* 2/);
  assert.throws(() => layoutOf([{ id: 1, scene: sceneOf(ALA), firstIn: firstIn([[1, 0], [1, 1]], []) }]),
    /0 residues .* 1/);
  assert.throws(() => layoutOf([{ id: 1, scene: sceneOf(ALA), firstIn: firstIn([[1, 0], [1, 1]], [[1, 0], [1, 1]]) }]),
    /2 residues .* 1/);
  const twice = [{ id: 1, scene: sceneOf(ALA) }, { id: 2, scene: sceneOf(SER), firstIn: firstIn([[1, 1]], [[1, 0]]) }];
  assert.throws(() => layoutOf(twice), /first at 1 of object 1/);
  const residues = { ids: [1], indices: [0] };
  assert.throws(() => layoutOf([{ id: 1, scene: sceneOf(ALA), firstIn: { ids: [1, 1], indices: [-1, 0], residues } }]),
    /first at -1/);
  const nowhere = { ids: [1, 1], indices: [0, 1], residues: { ids: [1], indices: [-1] } };
  assert.throws(() => layoutOf([{ id: 1, scene: sceneOf(ALA), firstIn: nowhere }]), /residue 0 of object 1 .* -1/);
});

test("placeFrame: a trajectory between two static objects, every coordinate placed, the others unchanged", () => {
  const before = sceneOf([...ALA, ...GLY], 0), traj = sceneOf(LIG, 10), after = sceneOf(SER, 20);
  const scene = composeScenes([{ name: "a", scene: before, id: 1 }, { name: "md", scene: traj, id: 2 },
    { name: "b", scene: after, id: 3 }]);
  assert.deepEqual(ownBlock(scene, 2), { start: 4, atoms: 3, residueStart: 2, residues: 1, id: 2 });
  const old = [...scene.positions];
  const frame = new Float32Array([100, 101, 102, 103, 104, 105, 106, 107, 108]);
  placeFrame(scene, 2, frame);
  assert.deepEqual([...scene.positions], [...old.slice(0, 12), ...frame, ...old.slice(21)]);
  assert.deepEqual([...scene.positions.subarray(0, 12)], [...before.positions]);
  assert.deepEqual([...scene.positions.subarray(21)], [...after.positions]);
  assert.deepEqual([...traj.positions], [10, 0, 0, 11, 0, 0, 12, 0, 0]); // its own scene left as it was
  // Positions past its atoms are not read; too few, or no block of that id, are refused, changing nothing.
  placeFrame(scene, 2, new Float32Array(12).fill(7));
  assert.deepEqual([...scene.positions.subarray(12, 21)], new Array(9).fill(7));
  assert.throws(() => placeFrame(scene, 2, new Float32Array(6)), /2 atoms, object 2 3/);
  assert.throws(() => placeFrame(scene, 9, frame), /object 9/);
  assert.deepEqual([...scene.positions.subarray(12, 21)], new Array(9).fill(7));
  // A scene composed of parts of no id says none: no block is found.
  assert.equal(ownBlock(composeScenes([{ name: "a", scene: before }, { name: "md", scene: traj }]), 0), null);
});

test("placeFrame finds the trajectory's own block beside atoms given to another object", () => {
  const traj = sceneOf(LIG, 10);
  const objects: LaidObject[] = [...given(), { id: 4, scene: traj }];
  const scene = composeScenes(objects.map((o, k) => ({ name: `o${k}`, ...o })));
  assert.deepEqual(ownBlock(scene, 4), { start: 8, atoms: 3, residueStart: 4, residues: 1, id: 4 });
  const old = [...scene.positions];
  placeFrame(scene, 4, new Float32Array(9).fill(-1));
  assert.deepEqual([...scene.positions], [...old.slice(0, 24), ...new Array(9).fill(-1)]);
});
