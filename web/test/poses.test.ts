import assert from "node:assert/strict";
import { test } from "node:test";
import { alikeUntil, combineScenes, poseBox, poseLabel, poseOrder } from "../src/core/poses.ts";
import { atomLabel, type Scene } from "../src/core/scene.ts";

type V3 = [number, number, number];

/** Names as a scene holds them: tables, and per atom and per residue indices into them. */
interface Names {
  tables: { atoms: string[]; residues: string[]; chains: string[] };
  atoms: number[];
  residues: number[];
  chains: number[];
  numbers: number[];
}

function scene(title: string, positions: V3[], bonds: number[], residues: number[], names: Names,
               extra: Partial<Scene["header"]> = {}): Scene {
  const n = positions.length;
  // Reduced rather than spread: a scene may have tens of thousands of atoms.
  const lo: V3 = [0, 1, 2].map((k) => positions.reduce((v, p) => Math.min(v, p[k]), Infinity)) as V3;
  const hi: V3 = [0, 1, 2].map((k) => positions.reduce((v, p) => Math.max(v, p[k]), -Infinity)) as V3;
  return {
    header: { format: "vitrall-scene", version: 2, title, atoms: n, bonds: bonds.length / 2,
      residues: residues.reduce((v, r) => Math.max(v, r), -1) + 1, bounds: [lo, hi], box: null,
      categories: ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"], names: names.tables, arrays: {},
      ...extra },
    positions: new Float32Array(positions.flat()),
    elements: new Uint8Array(positions.map((_, i) => [6, 7, 8][i % 3])),
    categories: new Uint8Array(positions.map(() => (title === "receptor" ? 1 : 6))),
    radii: new Float32Array(positions.map((_, i) => 1.5 + i * 0.1)),
    residueIndex: new Uint32Array(residues),
    bonds: new Uint32Array(bonds),
    atomNames: new Uint16Array(names.atoms),
    residueNames: new Uint16Array(names.residues),
    residueChains: new Uint16Array(names.chains),
    residueNumbers: new Int32Array(names.numbers),
  };
}

// A receptor of two residues in chain A (N CA / N CA C), and a one-residue pose without a chain whose atom names
// partly repeat the receptor's (C N1 CA).
const receptor = () => scene("receptor", [[0, 0, 0], [1, 0, 0], [2, 1, 0], [3, 1, -1]], [0, 1, 1, 2, 2, 3], [0, 0, 1, 1],
  { tables: { atoms: ["N", "CA", "C"], residues: ["SER", "GLY"], chains: ["A"] },
    atoms: [0, 1, 0, 2], residues: [0, 1], chains: [0, 0], numbers: [195, 196] },
  { poses: { count: 2, receptor: true } });
const pose = () => scene("pose", [[5, -2, 4], [6, -2, 4], [6, -1, 5]], [0, 1, 1, 2], [0, 0, 0],
  { tables: { atoms: ["C", "N1", "CA"], residues: ["UNL"], chains: [""] },
    atoms: [0, 1, 2], residues: [0], chains: [0], numbers: [1] },
  { pose: { index: 1, title: "pose", score: -5.5, properties: {} } });

test("a receptor and a pose combine into one scene, the receptor's atoms first", () => {
  const r = receptor(), p = pose();
  const before = JSON.stringify([r.header, p.header, Array.from(r.bonds), Array.from(p.bonds),
    Array.from(r.residueIndex), Array.from(p.residueIndex), Array.from(r.positions), Array.from(p.positions)]);
  const c = combineScenes(r, p);
  assert.deepEqual(Array.from(c.positions), [...r.positions, ...p.positions]);
  assert.deepEqual(Array.from(c.elements), [...r.elements, ...p.elements]);
  assert.deepEqual(Array.from(c.categories), [1, 1, 1, 1, 6, 6, 6]);
  assert.deepEqual(Array.from(c.radii), [...r.radii, ...p.radii]);
  assert.deepEqual(Array.from(c.residueIndex), [0, 0, 1, 1, 2, 2, 2]);
  assert.deepEqual(Array.from(c.bonds), [0, 1, 1, 2, 2, 3, 4, 5, 5, 6]);
  assert.equal(c.header.title, "receptor");
  assert.equal(c.header.atoms, 7);
  assert.equal(c.header.bonds, 5);
  assert.equal(c.header.residues, 3);
  assert.deepEqual(c.header.bounds, [[0, -2, -1], [6, 1, 5]]);
  assert.deepEqual(c.header.poses, { count: 2, receptor: true });
  assert.ok(c.positions instanceof Float32Array && c.residueIndex instanceof Uint32Array && c.bonds instanceof Uint32Array);
  // Neither input is modified.
  assert.equal(JSON.stringify([r.header, p.header, Array.from(r.bonds), Array.from(p.bonds),
    Array.from(r.residueIndex), Array.from(p.residueIndex), Array.from(r.positions), Array.from(p.positions)]), before);
});

test("a receptor's metals keep their bonds beside its pose, and a pose's follow", () => {
  const r = { ...receptor(), coordination: new Uint32Array([0, 3]) };
  const c = combineScenes(r, pose());
  assert.deepEqual(Array.from(c.coordination!), [0, 3]);
  assert.deepEqual(Array.from(c.bonds), [0, 1, 1, 2, 2, 3, 4, 5, 5, 6]);
  const both = combineScenes(r, { ...pose(), coordination: new Uint32Array([0, 2]) });
  assert.deepEqual(Array.from(both.coordination!), [0, 3, 4, 6]);
  assert.equal("coordination" in combineScenes(receptor(), pose()), false);
});

test("combining merges the names:the receptor's tables, then the pose's new entries, the pose's indices remapped", () => {
  const r = receptor(), p = pose();
  const before = JSON.stringify([r.header, p.header, [r.atomNames, r.residueNames, r.residueChains, r.residueNumbers,
    p.atomNames, p.residueNames, p.residueChains, p.residueNumbers].map((a) => Array.from(a))]);
  const c = combineScenes(r, p);
  assert.deepEqual(c.header.names, { atoms: ["N", "CA", "C", "N1"], residues: ["SER", "GLY", "UNL"], chains: ["A", ""] });
  assert.deepEqual(Array.from(c.atomNames), [0, 1, 0, 2, 2, 3, 1]);
  assert.deepEqual(Array.from(c.residueNames), [0, 1, 2]);
  assert.deepEqual(Array.from(c.residueChains), [0, 0, 1]);
  assert.deepEqual(Array.from(c.residueNumbers), [195, 196, 1]);
  assert.ok(c.atomNames instanceof Uint16Array && c.residueNames instanceof Uint16Array
    && c.residueChains instanceof Uint16Array && c.residueNumbers instanceof Int32Array);
  assert.deepEqual([0, 3, 4, 5, 6].map((i) => atomLabel(c, i)),
    ["A:SER 195 · N", "A:GLY 196 · C", "UNL 1 · C", "UNL 1 · N1", "UNL 1 · CA"]);
  // Neither input is modified.
  assert.equal(JSON.stringify([r.header, p.header, [r.atomNames, r.residueNames, r.residueChains, r.residueNumbers,
    p.atomNames, p.residueNames, p.residueChains, p.residueNumbers].map((a) => Array.from(a))]), before);
});

test("merged index arrays are u4 once a merged table has more than 65535 entries", () => {
  // 65535 distinct atom names in the receptor (u2), and a pose bringing one more: 65536 entries, u4.
  const count = 65535;
  const many = Array.from({ length: count }, (_, k) => `X${k}`);
  const positions = Array.from({ length: count }, (_, k) => [k, 0, 0] as V3);
  const r = scene("receptor", positions, [], new Array<number>(count).fill(0),
    { tables: { atoms: many, residues: ["BIG"], chains: ["A"] }, atoms: many.map((_, k) => k), residues: [0],
      chains: [0], numbers: [1] });
  const p = scene("pose", [[0, 1, 0], [0, 2, 0]], [], [0, 0],
    { tables: { atoms: ["X7", "NEW"], residues: ["BIG"], chains: ["A"] }, atoms: [0, 1], residues: [0], chains: [0],
      numbers: [2] });
  const c = combineScenes(r, p);
  assert.equal(c.header.names.atoms.length, count + 1);
  assert.equal(c.header.names.atoms[count], "NEW");
  assert.ok(c.atomNames instanceof Uint32Array);
  assert.deepEqual(Array.from(c.atomNames.subarray(count - 2)), [count - 2, count - 1, 7, count]);
  assert.ok(c.residueNames instanceof Uint16Array && c.residueChains instanceof Uint16Array);
  assert.deepEqual(c.header.names.residues, ["BIG"]);
  assert.deepEqual(Array.from(c.residueNames), [0, 0]);
  assert.equal(atomLabel(c, count + 1), "A:BIG 2 · NEW");
  assert.ok(r.atomNames instanceof Uint16Array && r.header.names.atoms.length === count);
  // Without the new name the merged table keeps 65535 entries, and u2.
  const q = scene("pose", [[0, 1, 0]], [], [0], { tables: { atoms: ["X9"], residues: ["BIG"], chains: ["A"] },
    atoms: [0], residues: [0], chains: [0], numbers: [2] });
  assert.ok(combineScenes(r, q).atomNames instanceof Uint16Array);
});

test("poses are listed in file order or by ascending score, unscored last and ties in file order", () => {
  const poses = [{ score: -4 }, { score: null }, { score: -6.1 }, { score: -4 }, { score: null }, { score: -7 }];
  assert.deepEqual(poseOrder(poses, "file"), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(poseOrder(poses, "score"), [5, 2, 0, 3, 1, 4]);
  assert.deepEqual(poseOrder([], "score"), []);
  assert.deepEqual(poses.map((p) => p.score), [-4, null, -6.1, -4, null, -7]); // the list itself is left as it was
});

test("the titles are alike up to the end of a word, and where only a number differs up to the word before it", () => {
  /** Each title in its two parts. */
  const parted = (...titles: string[]) => titles.map((title) => [title.slice(0, alikeUntil(titles)), title.slice(alikeUntil(titles))]);
  // The end of a word, whatever parts it from the next, and never within one.
  for (const part of [" ", "_", ".", "-"]) {
    assert.deepEqual(parted(`lig${part}ortho`, `lig${part}orange${part}2`), [["lig", `${part}ortho`], ["lig", `${part}orange${part}2`]]);
  }
  assert.deepEqual(parted("lig_run3", "lig_run4"), [["lig", "_run3"], ["lig", "_run4"]]);
  assert.deepEqual(parted("lig - a", "lig - b"), [["lig", " - a"], ["lig", " - b"]]);
  assert.deepEqual(parted("lig", "lig_2"), [["lig", ""], ["lig", "_2"]]);
  // Only a number: with the word before it, and what follows it alike.
  const vina = Array.from({ length: 12 }, (_, k) => `benzamidine_vina_out model ${k + 1}`);
  assert.deepEqual(parted(...vina)[2], ["benzamidine_vina_out", " model 3"]);
  assert.deepEqual(parted("lib_2026_run3_0001", "lib_2026_run3_0012")[0], ["lib_2026", "_run3_0001"]);
  assert.deepEqual(parted("lig pose 1 of 2", "lig pose 2 of 2")[1], ["lig", " pose 2 of 2"]);
  assert.deepEqual(parted("pose 1", "pose 2"), [["", "pose 1"], ["", "pose 2"]]);
  // A number and more, or not a number in every one: up to the end of the last word alike.
  assert.deepEqual(parted("lig pose 1 a", "lig pose 2 b")[0], ["lig pose", " 1 a"]);
  assert.deepEqual(parted("lig pose 1", "lig pose 2a")[0], ["lig pose", " 1"]);
  // None: one title alone, none alike, all the same, no titles.
  for (const titles of [["lig model 1"], ["aspirin", "caffeine"], ["aspirin", "aspartame"], ["lig a", "lig a"], ["", ""], ["", "lig"], []]) {
    assert.equal(alikeUntil(titles), 0, titles.join());
  }
});

test("a pose's label counts from 1 and leaves out an empty title and a missing score", () => {
  assert.equal(poseLabel(0, 9, { title: "benzamidine_vina_out model 1", score: -6.1 }),
    "pose 1 / 9 · benzamidine_vina_out model 1 · -6.10");
  assert.equal(poseLabel(8, 9, { title: "", score: -3.597 }), "pose 9 / 9 · -3.60");
  assert.equal(poseLabel(2, 3, { title: "ligand", score: null }), "pose 3 / 3 · ligand");
  assert.equal(poseLabel(2, 3, { title: "", score: null }), "pose 3 / 3");
});

test("a pose's box holds all its atoms, grown by the padding on each side", () => {
  const p = pose();
  assert.deepEqual(poseBox(p, 0), [[5, -2, 4], [6, -1, 5]]);
  assert.deepEqual(poseBox(p, 8), [[-3, -10, -4], [14, 7, 13]]);
});
