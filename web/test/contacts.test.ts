// Which pairs of a residue are its contacts (session/contacts.ts), by cases made by hand: each clause of the rule, each limit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { neighbours } from "../src/core/overlaps.ts";
import { AMINO_LETTERS, parentAminoAcid } from "../src/core/residues.ts";
import type { Scene } from "../src/core/scene.ts";
import { contactRule } from "../src/session/contacts.ts";
import { aroundOf } from "../src/session/figure_view.ts";
import { type Atom, type Pair, type Residue, sceneOf } from "./small_scene.ts";

/** Which of these pairs, each the residue's atom and the ligand's, are kept, in order; `holds`, the metals of each atom. */
function kept(scene: Scene, pairs: readonly Pair[], holds: readonly [number, number[]][] = []): Pair[] {
  const { residueNames, positions: p, header } = scene, names = header.names.residues;
  const rule = contactRule(scene, neighbours(scene.bonds, header.atoms), (r) => AMINO_LETTERS.has(parentAminoAcid(names[residueNames[r]])),
    new Map(holds.map(([atom, metals]) => [atom, new Set(metals)])));
  return rule(pairs.map(([atom, own]) => ({ atom, own, distance: Math.hypot(...[0, 1, 2].map((k) => p[atom * 3 + k] - p[own * 3 + k])) })))
    .map(({ atom, own }) => [atom, own]);
}

/** A point at so many degrees from the way +x, `r` from (x, 0). */
const turned = (x: number, degrees: number, r: number): [number, number] =>
  [x + r * Math.cos(degrees * Math.PI / 180), r * Math.sin(degrees * Math.PI / 180)];

/** Whether an atom of a residue, bonded to those after it as `bonds` say, is in contact with an oxygen of a glutamate's. */
function beside(atoms: readonly Atom[], bonds: readonly Pair[] = [], { name = "LIG", distance = 3 } = {}): boolean {
  const glu: Residue = ["GLU", 1, "protein", ["OE1", "O", distance, 0]];
  return kept(sceneOf([glu, [name, 2, "ligand", ...atoms]], bonds.map(([a, b]) => [a + 1, b + 1])), [[0, 1]]).length === 1;
}

test("two sure acceptors are a contact at 2.7 Å or less, and no farther", () => {
  const carbonyl: Atom[] = [["O1", "O", 0, 0], ["C1", "C", -1.22, 0]];
  assert.equal(beside(carbonyl, [[0, 1]], { distance: 2.7 }), true);
  assert.equal(beside(carbonyl, [[0, 1]], { distance: 2.71 }), false);
});

test("a sure acceptor of another molecule: by its neighbours; in doubt, none", () => {
  const O: Atom = ["O1", "O", 0, 0], on = (element: string, length: number): Atom => ["X1", element, -length, 0];
  const away: Atom = ["O2", "O", -2, 1.1], one: Pair[] = [[0, 1]], acid: Pair[] = [[0, 1], [1, 2]];
  // Two neighbours, an ether; a carbon at 1.3 Å; a phosphorus and a sulphur, however far; a carbon with another oxygen alone.
  assert.equal(beside([O, on("C", 1.43), ["C2", "C", 0, -1.43]], [[0, 1], [0, 2]]), false);
  assert.equal(beside([O, on("C", 1.3)], one), false);
  assert.equal(beside([O, on("P", 1.6)], one), false);
  assert.equal(beside([O, on("S", 1.6)], one), false);
  assert.equal(beside([O, on("C", 1.36), away], acid), false);
  // Farther, it is a hydroxyl's as well; so it is when the other oxygen has a neighbour more, or there is another atom there.
  assert.equal(beside([O, on("C", 1.31)], one), true);
  assert.equal(beside([O, on("C", 1.36), away, ["H", "H", -3, 1.1]], [...acid, [2, 3]]), true);
  assert.equal(beside([O, on("C", 1.36), ["N2", "N", -2, 1.1]], acid), true);
  assert.equal(beside([O, on("N", 1.25)], one), true);
  assert.equal(beside([O]), true);
  // One with a hydrogen has it to give; a metal is no neighbour; a nitrogen and a sulphur are none.
  assert.equal(beside([O, on("C", 1.25), ["H", "H", 0, -0.96]], [[0, 1], [0, 2]]), true);
  assert.equal(beside([O, on("C", 1.43), ["FE", "Fe", 0, -2]], [[0, 1], [0, 2]]), true);
  assert.equal(beside([["N1", "N", 0, 0], on("C", 1.25)], one), true);
  assert.equal(beside([["S1", "S", 0, 0], on("C", 1.7), ["C2", "C", 0, -1.7]], [[0, 1], [0, 2]]), true);
});

test("a sure acceptor of an amino acid: any oxygen without hydrogen but the hydroxyl of Ser, Thr and Tyr", () => {
  const of = (name: string, atom: string, ...more: Atom[]) => beside([[atom, "O", 0, 0], ...more], more.length > 0 ? [[0, 1]] : [], { name });
  for (const [name, atom] of [["SER", "O"], ["GLY", "OXT"], ["GLU", "OE1"], ["ASN", "OD1"]]) assert.equal(of(name, atom), false, `${name} ${atom}`);
  for (const [name, atom] of [["SER", "OG"], ["THR", "OG1"], ["TYR", "OH"]]) assert.equal(of(name, atom), true, `${name} ${atom}`);
  assert.equal(of("GLU", "OE2", ["HE2", "H", -0.96, 0]), true);
  // The hydroxyl is that of its own residue, by Amber's names of a chain's end too, and with one neighbour at most.
  for (const [name, atom] of [["NSER", "OG"], ["CTHR", "OG1"]]) assert.equal(of(name, atom), true, `${name} ${atom}`);
  for (const [name, atom] of [["GLU", "OG"], ["SER", "OH"], ["SEP", "OG"]]) assert.equal(of(name, atom), false, `${name} ${atom}`);
  const two = (name: string, atom: string, on: string) => beside([[atom, "O", 0, 0], ["CB", "C", -1.43, 0], ["X", on, 0, -1.6]], [[0, 1], [0, 2]], { name });
  for (const [name, atom] of [["SEP", "OG"], ["TPO", "OG1"], ["PTR", "OH"], ["SER", "OG"]]) assert.equal(two(name, atom, "P"), false, `${name} ${atom}`);
  assert.deepEqual([two("SER", "OG", "C"), two("SER", "OG", "Fe"), two("SER", "OG", "H")], [false, true, true]);
});

test("the phosphate's oxygen of a phosphoserine is no contact of a carbonyl, nor in the way of its next one; a serine's is", () => {
  // A ligand's carbonyl 3 Å from the OG and an amine of it 3.3 Å from the O; as `figure` finds them.
  const around = (name: string, ...more: Atom[]) => {
    const scene = sceneOf([["LIG", 1, "ligand", ["O1", "O", 0, 0], ["C1", "C", -1.22, 0], ["N1", "N", 20, 0]],
      [name, 2, "protein", ["OG", "O", 3, 0], ["CB", "C", 3.7, 1.2], ["CA", "C", 5.2, 1.2], ["N", "N", 6, 2.4], ["C", "C", 20, 4.5], ["O", "O", 20, 3.3], ...more]],
    [[0, 1], [3, 4], [4, 5], [5, 6], [5, 7], [7, 8], ...(more.length > 0 ? [[3, 9] as Pair] : [])]);
    return aroundOf(scene, Uint8Array.from({ length: scene.header.atoms }, (_, i) => (i < 3 ? 1 : 0))).contacts.map(({ own, atom }) => [own, atom]);
  };
  assert.deepEqual(around("SEP", ["P", "P", 3.7, -1.4]), [[2, 8]]);
  assert.deepEqual(around("SER"), [[0, 3], [2, 8]]);
});

test("two atoms that hold one same metal are no contact, however near; of two metals, they are", () => {
  const scene = sceneOf([["HIS", 1, "protein", ["NE2", "N", 0, 0]], ["LIG", 2, "ligand", ["N1", "N", 2.8, 0]]]);
  assert.deepEqual(kept(scene, [[0, 1]], [[0, [7]], [1, [8, 7]]]), []);
  assert.deepEqual(kept(scene, [[0, 1]], [[0, [7]], [1, [8]]]), [[0, 1]]);
  assert.deepEqual(kept(scene, [[0, 1]], [[0, [7]]]), [[0, 1]]);
});

test("the first is the nearest left, whatever its angle, and they are given the nearest first", () => {
  // The ligand's nitrogen 1 has a neighbour at 60° of the residue's 0.
  const sharp = sceneOf([["LYS", 1, "protein", ["NZ", "N", 2.8, 0]], ["LIG", 2, "ligand", ["N1", "N", 0, 0], ["C1", "C", ...turned(0, 60, 1.4)]]], [[1, 2]]);
  assert.deepEqual(kept(sharp, [[0, 1]]), [[0, 1]]);
  // The nearest pair is out, two sure acceptors: the next is the first.
  const next = sceneOf([["GLU", 1, "protein", ["OE1", "O", 0, 2.8], ["OE2", "O", 20, 3.1]],
    ["ASP", 2, "ligand", ["O", "O", 0, 0], ["N", "N", 20, 0], ["CA", "C", 20.5, 1.2]]], [[3, 4]]);
  assert.deepEqual(kept(next, [[1, 3], [0, 2]]), [[1, 3]]);
  const two = sceneOf([["ARG", 1, "protein", ["NH1", "N", 0, 3], ["NH2", "N", 20, 2.8]], ["LIG", 2, "ligand", ["O1", "O", 0, 0], ["O2", "O", 20, 0]]]);
  assert.deepEqual(kept(two, [[0, 2], [1, 3]]), [[1, 3], [0, 2]]);
});

/** Whether a second pair, of an atom not used yet, 3.4 Å long, is kept with this atom bonded at so many degrees of it, at the
 * ligand's end or at the residue's. */
function second(degrees: number, end: "ligand" | "residue", element = "C"): boolean {
  const [x, y] = turned(20, degrees, 1.4), there: Atom = ["X", element, end === "ligand" ? x : 43.4 - x, y];
  const lys: Atom[] = [["N", "N", 0, 2.8], ["NZ", "N", 23.4, 0]], lig: Atom[] = [["O1", "O", 0, 0], ["O2", "O", 20, 0]];
  const scene = end === "ligand" ? sceneOf([["LYS", 1, "protein", ...lys], ["LIG", 2, "ligand", ...lig, there]], [[3, 4]])
    : sceneOf([["LYS", 1, "protein", ...lys, there], ["LIG", 2, "ligand", ...lig]], [[1, 2]]);
  const pairs: Pair[] = end === "ligand" ? [[0, 2], [1, 3]] : [[0, 3], [1, 4]];
  return kept(scene, pairs).length === 2;
}

test("another, of an atom not used yet: every angle at both ends of 90° or more, hydrogens and metals apart", () => {
  for (const end of ["ligand", "residue"] as const) {
    assert.deepEqual([90, 89, 120, 60].map((degrees) => second(degrees, end)), [true, false, true, false], end);
    assert.deepEqual(["H", "Fe"].map((element) => second(60, end, element)), [true, true], end);
  }
});

test("another, of an atom used already: within 3.2 Å alone, and of 100° or more", () => {
  /** The residue's one nitrogen, 2.8 Å from an oxygen and `distance` from another, whose carbon is at so many degrees of it. */
  const again = (distance: number, degrees: number): boolean => {
    const [x, y] = turned(0, 180 - degrees, 1.4);
    const scene = sceneOf([["LYS", 1, "protein", ["NZ", "N", 0, 0]], ["LIG", 2, "ligand", ["O1", "O", 0, 0, 2.8], ["O2", "O", distance, 0], ["C2", "C", distance + x, y]]], [[2, 3]]);
    return kept(scene, [[0, 1], [0, 2]]).length === 2;
  };
  assert.deepEqual([again(3.2, 120), again(3.21, 120)], [true, false]);
  assert.deepEqual([again(3, 100), again(3, 99)], [true, false]);
});
