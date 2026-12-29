// The ligands of a scene one by one (session/ligands.ts): how each is said, and that its selection takes it alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import { ligandsOf, residueSaid, writableName } from "../src/session/ligands.ts";

const TABLE = ["protein", "ligand", "water"];

/** A residue: its name, its chain, its number, its category, how many atoms it has, and its object. */
type Residue = [name: string, chain: string, number: number, category: string, atoms: number, object?: number];

/** A scene of these residues, of these objects, if any. */
function scene(residues: Residue[], objects?: string[]): Scene {
  const tables = [0, 1].map((k) => [...new Set(residues.map((r) => String(r[k])))]);
  const atoms = residues.flatMap((r, k) => Array.from({ length: r[4] }, () => k)), n = atoms.length;
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [1, 1, 1]], box: null, categories: TABLE, arrays: {},
      names: { atoms: ["X"], residues: tables[0], chains: tables[1] }, ...(objects ? { objects } : {}) },
    ...(objects ? { atomOwners: Uint16Array.from(atoms, (r) => residues[r][5] ?? 0) } : {}),
    positions: new Float32Array(3 * n), elements: new Uint8Array(n).fill(6), radii: new Float32Array(n).fill(1.7),
    categories: Uint8Array.from(atoms, (r) => TABLE.indexOf(residues[r][3])), residueIndex: Uint32Array.from(atoms),
    bonds: new Uint32Array(0), atomNames: new Uint16Array(n), residueNames: Uint16Array.from(residues, (r) => tables[0].indexOf(r[0])),
    residueChains: Uint16Array.from(residues, (r) => tables[1].indexOf(r[1])), residueNumbers: Int32Array.from(residues, (r) => r[2]),
  } as unknown as Scene;
}

/** Each ligand's name, atoms and selection, once its selection is seen to take the atoms of its residue and no other. */
function found(s: Scene, ...residues: number[]): [string, number, string][] {
  const ligands = ligandsOf(s);
  assert.equal(ligands.length, residues.length);
  ligands.forEach(({ selection, atoms }, k) => {
    const taken = [...selectAtoms(s, selection)].flatMap((on, i) => (on ? [i] : []));
    assert.deepEqual(taken, [...s.residueIndex].flatMap((r, i) => (r === residues[k] ? [i] : [])), selection);
    assert.equal(atoms, taken.length);
  });
  return ligands.map(({ name, atoms, selection }) => [name, atoms, selection]);
}

test("each residue of a ligand, by its name, chain and number, with its atoms; nothing else is one", () => {
  const s = scene([["ALA", "A", 1, "protein", 5], ["FAD", "A", 501, "ligand", 53], ["FAD", "B", 501, "ligand", 53],
    ["HOH", "A", 601, "water", 1], ["PO4", "B", -2, "ligand", 1]]);
  assert.deepEqual(found(s, 1, 2, 4), [["FAD A 501", 53, "resn FAD and chain A and resi 501"],
    ["FAD B 501", 53, "resn FAD and chain B and resi 501"], ["PO4 B -2", 1, "resn PO4 and chain B and resi -2"]]);
  assert.deepEqual(ligandsOf(scene([["ALA", "A", 1, "protein", 5]])), []);
  assert.deepEqual(ligandsOf({ ...s, header: { ...s.header, categories: ["protein", "other", "water"] } }), []);
});

test("two of one name, chain and number are told apart by an atom of each, one that is no ligand counting too", () => {
  const two = scene([["LIG", "A", 1, "ligand", 3], ["LIG", "A", 1, "ligand", 2], ["LIG", "A", 2, "ligand", 1]]);
  assert.deepEqual(found(two, 0, 1, 2), [["LIG A 1", 3, "byres index 0"], ["LIG A 1", 2, "byres index 3"],
    ["LIG A 2", 1, "resn LIG and chain A and resi 2"]]);
  const other = scene([["LIG", "A", 1, "ligand", 3], ["LIG", "A", 1, "protein", 2]]);
  assert.deepEqual(found(other, 0), [["LIG A 1", 3, "byres index 0"]]);
});

test("a name that cannot be written, or a chain without a letter, is selected through an atom", () => {
  const s = scene([["AND", "A", 1, "ligand", 2], ["A*", "A", 2, "ligand", 2], ["BEN", "", 3, "ligand", 2], ["BEN", " ", 4, "ligand", 1]]);
  assert.deepEqual(found(s, 0, 1, 2, 3), [["AND A 1", 2, "byres index 0"], ["A* A 2", 2, "byres index 2"],
    ["BEN 3", 2, "byres index 4"], ["BEN 4", 1, "byres index 6"]]);
});

test("with several objects each says its own, and one in both is selected in its own alone", () => {
  const residues: Residue[] = [["BEN", "A", 1, "ligand", 9, 0], ["BEN", "A", 1, "ligand", 9, 1]];
  assert.deepEqual(found(scene(residues, ["trypsin", "mio"]), 0, 1), [
    ["BEN A 1 · trypsin", 9, "resn BEN and chain A and resi 1 and object trypsin"],
    ["BEN A 1 · mio", 9, "resn BEN and chain A and resi 1 and object mio"]]);
  assert.deepEqual(found(scene(residues, ["trypsin", "OR"]), 0, 1).map(([, , selection]) => selection),
    ["resn BEN and chain A and resi 1 and object trypsin", "byres index 9"]);
  assert.equal(residueSaid(scene(residues.slice(0, 1), ["trypsin"]), 0), "BEN A 1");
});

test("a name is written as one value only without whitespace, parentheses, commas, a final '*', or being and/or", () => {
  for (const name of ["A", "dock_1", "1abc", "B'"]) assert.equal(writableName(name), true, name);
  for (const name of ["", "my obj", "a(b", "b)", "a,b", "A*", "and", "OR"]) assert.equal(writableName(name), false, name);
});
