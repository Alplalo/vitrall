import assert from "node:assert/strict";
import { test } from "node:test";
import { carryBetween, type CarriedObject, type CarryMatch } from "../src/core/carry.ts";
import type { FirstIn } from "../src/core/layout.ts";
import type { Scene } from "../src/core/scene.ts";

type Row = [atom: string, residue: string, number: number, chain: string];

/** A scene of these atoms; a residue is a run of atoms with one name, number and chain. */
function sceneOf(rows: Row[]): Scene {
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
    positions: new Float32Array(n * 3),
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

/** N and CA of ALA 1, C and O of GLY 2, chain A. */
const receptor = () => sceneOf([["N", "ALA", 1, "A"], ["CA", "ALA", 1, "A"], ["C", "GLY", 2, "A"], ["O", "GLY", 2, "A"]]);
/** C1, O and N of LIG 1, or these of its atoms in this order. */
const ligand = (...atoms: string[]) =>
  sceneOf((atoms.length > 0 ? atoms : ["C1", "O", "N"]).map((name): Row => [name, "LIG", 1, ""]));
/** O and H1 of WAT 1, O of WAT 2, chain W. */
const water = () => sceneOf([["O", "WAT", 1, "W"], ["H1", "WAT", 1, "W"], ["O", "WAT", 2, "W"]]);

const object = (id: number, scene: Scene): CarriedObject => ({ id, scene });
const bits = (...values: number[]) => new Uint8Array(values);

const BOTH: CarryMatch[] = ["atom", "place"];

/** The mask carried, as a list. */
const carried = (from: CarriedObject[], to: CarriedObject[], match: CarryMatch, mask: Uint8Array) =>
  [...carryBetween(from, to, match).mask(mask)];
/** Where each atom of `from` goes. */
const atoms = (from: CarriedObject[], to: CarriedObject[], match: CarryMatch) => {
  const carry = carryBetween(from, to, match);
  return Array.from({ length: from.reduce((sum, o) => sum + o.scene.header.atoms, 0) }, (_, i) => carry.atom(i));
};

/** The scene, counting how many times the names of its atoms are read. */
function counted(scene: Scene): { scene: Scene; reads: () => number } {
  let reads = 0;
  const names = scene.atomNames;
  return { reads: () => reads, scene: { ...scene, get atomNames() {
    reads++;
    return names;
  } } };
}

/** These [id, index] pairs, in order, as two arrays. */
const pairsOf = (pairs: [number, number][]) =>
  ({ ids: Uint32Array.from(pairs, (p) => p[0]), indices: Uint32Array.from(pairs, (p) => p[1]) });

/** Where atoms were first, and where residues were first: [id, index] pairs, in order. */
const firstIn = (atoms: [number, number][], residues: [number, number][]): FirstIn =>
  ({ ...pairsOf(atoms), residues: pairsOf(residues) });

/** ALA 1 (N, CA), GLY 2 (C, O) and SER 3 (N), chain A: the protein of object 1. */
const PROTEIN: Row[] = [["N", "ALA", 1, "A"], ["CA", "ALA", 1, "A"], ["C", "GLY", 2, "A"], ["O", "GLY", 2, "A"],
  ["N", "SER", 3, "A"]];
/** The protein with its GLY given to object 3: ALA and SER kept by object 1, GLY held by 3. */
const kept = (): CarriedObject =>
  ({ id: 1, scene: sceneOf([...PROTEIN.slice(0, 2), PROTEIN[4]]),
    firstIn: firstIn([[1, 0], [1, 1], [1, 4]], [[1, 0], [1, 2]]) });
const taken = (): CarriedObject =>
  ({ id: 3, scene: sceneOf(PROTEIN.slice(2, 4)), firstIn: firstIn([[1, 2], [1, 3]], [[1, 1]]) });

test("carrying between two lists where atoms changed owner keeps every index, both ways", () => {
  const protein = object(1, sceneOf(PROTEIN)), lig = object(2, ligand());
  const before = [protein, lig], after = [kept(), lig, taken()];
  const mask = bits(1, 0, 1, 1, 0, 0, 1, 0);
  for (const match of BOTH) {
    assert.deepEqual(atoms(before, after, match), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(atoms(after, before, match), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(carried(before, after, match, mask), [...mask]);
    assert.deepEqual(carried(after, before, match, mask), [...mask]);
    assert.equal(carryBetween(before, after, match).closed(mask), false);
  }
});

test("a list kept from before atoms changed owner: carried onto a later one, its atoms found by where they were first", () => {
  const protein = object(1, sceneOf(PROTEIN)), lig = object(2, ligand());
  const before = [protein, lig]; // as a measure keeps the objects it was made on
  const mask = bits(1, 0, 1, 0, 0, 1, 0, 0); // N of ALA, C of GLY, C1 of the ligand
  for (const match of BOTH) {
    // The ligand closed since: its atoms go nowhere, the protein's wherever they are held.
    assert.deepEqual(atoms(before, [kept(), taken()], match), [0, 1, 2, 3, 4, null, null, null]);
    assert.deepEqual(carried(before, [kept(), taken()], match, mask), [1, 0, 1, 0, 0]);
    assert.equal(carryBetween(before, [kept(), taken()], match).closed(mask), true);
    // Object 1 closed too: the GLY its atoms gave, held by 3, first; none of object 1 is closed in it but those gone.
    assert.deepEqual(atoms(before, [lig, taken()], match), [null, null, 0, 1, null, 2, 3, 4]);
    assert.equal(carryBetween(before, [lig, taken()], match).closed(bits(0, 0, 1, 1, 0, 1, 1, 1)), false);
    assert.equal(carryBetween(before, [lig, taken()], match).closed(bits(0, 1, 0, 0, 0, 0, 0, 0)), true);
  }
});

test("a last residue given away, its giver keeping the rest in order (its firstIn set): found where it was first", () => {
  const protein = object(1, sceneOf(PROTEIN)), lig = object(2, ligand());
  // ALA and GLY, first where they are: the move says it all the same.
  const giver: CarriedObject = { id: 1, scene: sceneOf(PROTEIN.slice(0, 4)),
    firstIn: firstIn([[1, 0], [1, 1], [1, 2], [1, 3]], [[1, 0], [1, 1]]) };
  const ser: CarriedObject = { id: 3, scene: sceneOf(PROTEIN.slice(4)), firstIn: firstIn([[1, 4]], [[1, 2]]) };
  const before = [protein, lig], after = [giver, lig, ser];
  const mask = bits(1, 0, 0, 1, 1, 0, 1, 0); // N of ALA, O of GLY, N of SER, O of the ligand
  for (const match of BOTH) {
    assert.deepEqual(atoms(before, after, match), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(atoms(after, before, match), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(carried(before, after, match, mask), [...mask]);
    assert.deepEqual(carried(after, before, match, mask), [...mask]);
    assert.equal(carryBetween(before, after, match).closed(mask), false);
    // SER's holder closed since: N of SER is held by none, closed; ALA and GLY are not.
    assert.equal(carryBetween(before, [giver, lig], match).closed(bits(1, 0, 0, 0, 1, 0, 0, 0)), true);
    assert.equal(carryBetween(before, [giver, lig], match).closed(bits(1, 0, 0, 1, 0, 0, 0, 0)), false);
  }
});

test("a smaller scene of an object saying nothing of where its atoms were first is a pose shown, never a move", () => {
  const protein = object(1, sceneOf(PROTEIN)), lig = object(2, ligand());
  const smaller = object(1, sceneOf(PROTEIN.slice(0, 4))); // no firstIn: its own atoms, another scene
  const before = [protein, lig], after = [smaller, lig];
  for (const match of BOTH) {
    // SER has no counterpart in the new scene: dropped, not closed; the ligand follows.
    assert.deepEqual(atoms(before, after, match), [0, 1, 2, 3, null, 4, 5, 6]);
    assert.equal(carryBetween(before, after, match).closed(bits(0, 0, 0, 0, 1, 0, 0, 0)), false);
  }
});

/** ALA 1 (N, CA), GLY 2 (C, O), SER 3 (N) and THR 4 (OG1, CB), chain A: four residues of object 1. */
const FOUR: Row[] = [...PROTEIN, ["OG1", "THR", 4, "A"], ["CB", "THR", 4, "A"]];

test("residues given to two objects, one closed since: closed for a mask on its atoms, each atom where the layouts say", () => {
  const whole = object(1, sceneOf(FOUR));
  // Residue 4 given to object 2, residue 3 to object 3; object 1 keeps residues 1 and 2, in order.
  const giver: CarriedObject = { id: 1, scene: sceneOf(FOUR.slice(0, 4)),
    firstIn: firstIn([[1, 0], [1, 1], [1, 2], [1, 3]], [[1, 0], [1, 1]]) };
  const thr: CarriedObject = { id: 2, scene: sceneOf(FOUR.slice(5)), firstIn: firstIn([[1, 5], [1, 6]], [[1, 3]]) };
  const ser: CarriedObject = { id: 3, scene: sceneOf(FOUR.slice(4, 5)), firstIn: firstIn([[1, 4]], [[1, 2]]) };
  const given = [giver, thr, ser], closed = [giver, ser]; // object 2 closed
  const ends = bits(1, 1, 0, 0, 0, 1, 1); // residues 1 and 4
  const firstTwo = bits(1, 1, 1, 1, 0, 0, 0); // residues 1 and 2
  for (const match of BOTH) {
    // From the whole object (a measure kept from before the move), and from the list where the residues were given.
    for (const from of [[whole], given]) {
      assert.deepEqual(atoms(from, closed, match), [0, 1, 2, 3, 4, null, null]);
      assert.equal(carryBetween(from, closed, match).closed(ends), true);
      assert.equal(carryBetween(from, closed, match).closed(firstTwo), false);
      assert.deepEqual(carried(from, closed, match, ends), [1, 1, 0, 0, 0]);
    }
    // Given, nothing moved: every index kept, nothing closed.
    assert.deepEqual(atoms([whole], given, match), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(carryBetween([whole], given, match).closed(ends), false);
  }
});

test("atoms given to an object closed since: closed, for a list kept from before they were given", () => {
  const protein = object(1, sceneOf(PROTEIN)), lig = object(2, ligand());
  const before = [protein, lig], after = [kept(), lig]; // GLY given to object 3, which closed
  for (const match of BOTH) {
    assert.deepEqual(atoms(before, after, match), [0, 1, null, null, 2, 3, 4, 5]);
    const carry = carryBetween(before, after, match);
    assert.equal(carry.closed(bits(1, 0, 1, 0, 1, 0, 0, 0)), true); // C of GLY, held by none
    assert.equal(carry.closed(bits(1, 0, 0, 0, 1, 1, 0, 0)), false); // ALA, SER and the ligand, all held
    assert.deepEqual([...carry.mask(bits(1, 0, 1, 0, 1, 1, 0, 0))], [1, 0, 1, 1, 0, 0]);
  }
});

test("a pose replaced beside atoms that changed owner: its atoms matched in its new scene, the others by first place", () => {
  const protein = object(1, sceneOf(PROTEIN)), lig = object(2, ligand());
  const before = [protein, lig], after = [kept(), object(2, ligand("N", "C1", "O")), taken()];
  const mask = bits(0, 1, 0, 1, 0, 1, 1, 0); // CA of ALA, O of GLY, C1 and O of the ligand
  assert.deepEqual(atoms(before, after, "atom"), [0, 1, 2, 3, 4, 6, 7, 5]);
  assert.deepEqual(atoms(before, after, "place"), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(carried(before, after, "atom", mask), [0, 1, 0, 1, 0, 0, 1, 1]);
  assert.deepEqual(carried(before, after, "place", mask), [...mask]);
});

test("objects that keep their scene carry their atoms as blocks: kept, added, closed, reordered", () => {
  const rec = object(1, receptor()), lig = object(2, ligand()), wat = object(3, water());
  const from = [rec, lig], mask = bits(1, 0, 1, 0, 0, 1, 1);
  for (const match of BOTH) {
    const carry = (...to: CarriedObject[]) => carried(from, to, match, mask);
    assert.deepEqual(carry(rec, lig), [1, 0, 1, 0, 0, 1, 1]);
    // A new object holds none, wherever it is.
    assert.deepEqual(carry(rec, lig, wat), [1, 0, 1, 0, 0, 1, 1, 0, 0, 0]);
    assert.deepEqual(carry(rec, wat, lig), [1, 0, 1, 0, 0, 0, 0, 0, 1, 1]);
    // An object closed.
    assert.deepEqual(carry(rec), [1, 0, 1, 0]);
    assert.deepEqual(carry(lig), [0, 1, 1]);
    // Reordered.
    assert.deepEqual(carry(lig, rec), [0, 1, 1, 1, 0, 1, 0]);
    assert.deepEqual(atoms(from, [lig, rec], match), [3, 4, 5, 6, 0, 1, 2]);
    assert.deepEqual(atoms(from, [lig], match), [null, null, null, null, 0, 1, 2]);
  }
  assert.deepEqual([...mask], [1, 0, 1, 0, 0, 1, 1]); // the mask given is never changed
});

test("a mask is always carried into a new array, the same objects or not", () => {
  const rec = object(1, receptor()), mask = bits(1, 0, 0, 1);
  const out = carryBetween([rec], [rec], "atom").mask(mask);
  assert.notEqual(out, mask);
  assert.deepEqual(out, mask);
});

test("the same structure twice: closing one never moves its atoms to the other", () => {
  const first = object(1, ligand()), second = object(2, ligand());
  for (const match of BOTH) {
    assert.deepEqual(carried([first, second], [second], match, bits(1, 1, 0, 0, 0, 1)), [0, 0, 1]);
    assert.deepEqual(carried([first, second], [first], match, bits(1, 1, 0, 0, 0, 1)), [1, 1, 0]);
    assert.deepEqual(atoms([first, second], [second], match), [null, null, null, 0, 1, 2]);
    // The one that stays is given another scene as the other closes: its own atoms only.
    assert.deepEqual(carried([first, second], [object(2, ligand())], match, bits(1, 1, 0, 0, 0, 1)), [0, 0, 1]);
  }
  // Both open on the very same scene object.
  const scene = ligand();
  assert.deepEqual(carried([object(1, scene), object(2, scene)], [object(2, scene)], "atom", bits(1, 1, 0, 0, 0, 1)),
    [0, 0, 1]);
});

test("a scene replaced by one in another order: `atom` follows the identity, `place` the index", () => {
  const from = [object(1, receptor()), object(2, ligand())];
  const to = [from[0], object(2, ligand("N", "C1", "O"))];
  const mask = bits(0, 1, 0, 0, 1, 0, 0); // CA of the receptor, C1 of the ligand
  assert.deepEqual(carried(from, to, "atom", mask), [0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(carried(from, to, "place", mask), [0, 1, 0, 0, 1, 0, 0]);
  assert.deepEqual(atoms(from, to, "atom"), [0, 1, 2, 3, 5, 6, 4]);
  assert.deepEqual(atoms(from, to, "place"), [0, 1, 2, 3, 4, 5, 6]);
});

test("a scene of the same size and other atoms: `place` keeps the indices, `atom` drops what has no counterpart", () => {
  const from = [object(1, receptor()), object(2, ligand())], to = [from[0], object(2, water())];
  const mask = bits(1, 0, 1, 0, 0, 1, 1);
  assert.deepEqual(carried(from, to, "place", mask), [1, 0, 1, 0, 0, 1, 1]);
  // The water's O is not the ligand's: its residue is another.
  assert.deepEqual(carried(from, to, "atom", mask), [1, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual(atoms(from, to, "atom"), [0, 1, 2, 3, null, null, null]);
});

test("a scene replaced by a smaller one: what it lacks is dropped, and the objects after it follow", () => {
  const wat = object(3, water());
  const from = [object(1, ligand()), wat], to = [object(1, ligand("C1", "N")), wat];
  const mask = bits(0, 1, 1, 1, 0, 1); // O and N of the ligand, two of the water's
  assert.deepEqual(carried(from, to, "atom", mask), [0, 1, 1, 0, 1]);
  assert.deepEqual(atoms(from, to, "atom"), [0, null, 1, 2, 3, 4]);
  assert.deepEqual(carried(from, to, "place", mask), [0, 1, 1, 0, 1]);
  assert.deepEqual(atoms(from, to, "place"), [0, 1, null, 2, 3, 4]);
  // Dropped, but not for want of its object.
  assert.equal(carryBetween(from, to, "atom").closed(mask), false);
});

test("a scene replaced by a larger one: its new atoms are in nothing", () => {
  const wat = object(3, water());
  const from = [object(1, ligand()), wat], to = [object(1, ligand("H", "C1", "O", "N", "F")), wat];
  const mask = bits(1, 0, 1, 1, 0, 0);
  assert.deepEqual(carried(from, to, "atom", mask), [0, 1, 0, 1, 0, 1, 0, 0]);
  assert.deepEqual(atoms(from, to, "atom"), [1, 2, 3, 5, 6, 7]);
  assert.deepEqual(carried(from, to, "place", mask), [1, 0, 1, 0, 0, 1, 0, 0]);
  assert.deepEqual(atoms(from, to, "place"), [0, 1, 2, 5, 6, 7]);
});

test("repeated atom names are told apart by their order in the object", () => {
  // As pdbqt's polar hydrogens, all named H; SER 5 after the ligand.
  const pose = (hydrogens: number) => sceneOf([["C1", "UNL", 3, ""],
    ...Array.from({ length: hydrogens }, (): Row => ["H", "UNL", 3, ""]), ["OG", "SER", 5, "B"]]);
  const two = [object(1, pose(2))], three = [object(1, pose(3))];
  // The second H and OG, onto a pose with a third H.
  assert.deepEqual(carried(two, three, "atom", bits(0, 0, 1, 1)), [0, 0, 1, 0, 1]);
  // Back: the third H has no counterpart and drops.
  assert.deepEqual(carried(three, two, "atom", bits(1, 0, 0, 1, 0)), [1, 0, 0, 0]);
  assert.deepEqual(atoms(three, two, "atom"), [0, 1, 2, null, 3]);
  // Another scene of the same atoms.
  assert.deepEqual(carried(two, [object(1, pose(2))], "atom", bits(0, 0, 1, 1)), [0, 0, 1, 1]);
  // The occurrences are counted in the object: an equal one before it changes none.
  const before = object(2, pose(2));
  assert.deepEqual(carried([before, ...two], three, "atom", bits(0, 1, 0, 0, 0, 0, 1, 0)), [0, 0, 1, 0, 0]);
});

test("the identity is the chain, the residue's number and name, and the atom's name", () => {
  const from = [object(1, sceneOf([["CA", "ALA", 1, "A"]]))];
  const onto = (row: Row) => carryBetween(from, [object(1, sceneOf([["X", "X", 9, "X"], row]))], "atom").atom(0);
  assert.equal(onto(["CA", "ALA", 1, "A"]), 1);
  assert.equal(onto(["CB", "ALA", 1, "A"]), null);
  assert.equal(onto(["CA", "GLY", 1, "A"]), null);
  assert.equal(onto(["CA", "ALA", 2, "A"]), null);
  assert.equal(onto(["CA", "ALA", 1, "B"]), null);
});

test("closed: whether a mask holds an atom of an object no longer open", () => {
  const rec = object(1, receptor()), lig = object(2, ligand());
  const carry = carryBetween([rec, lig], [lig], "atom");
  assert.equal(carry.closed(bits(0, 0, 0, 1, 0, 0, 0)), true);
  assert.equal(carry.closed(bits(0, 0, 0, 1, 1, 0, 0)), true);
  assert.equal(carry.closed(bits(0, 0, 0, 0, 1, 0, 1)), false);
  assert.equal(carry.closed(new Uint8Array(7)), false);
  assert.equal(carryBetween([rec], [], "place").closed(bits(1, 0, 0, 0)), true);
});

test("an object closed and another opened with its name are two: the id says it, whatever the name and the scene", () => {
  const scene = ligand();
  const closed = { id: 1, name: "lig", scene }, opened = { id: 2, name: "lig", scene };
  const renamed = { id: 1, name: "other", scene };
  for (const match of BOTH) {
    const carry = carryBetween([closed], [opened], match);
    assert.deepEqual([...carry.mask(bits(1, 1, 1))], [0, 0, 0]);
    assert.equal(carry.atom(0), null);
    assert.equal(carry.closed(bits(1, 0, 0)), true);
  }
  // Renamed, it is the same one.
  assert.deepEqual([...carryBetween([closed], [renamed], "atom").mask(bits(0, 1, 0))], [0, 1, 0]);
});

test("a mask of another length than the objects it is on is refused", () => {
  const rec = object(1, receptor()), lig = object(2, ligand());
  for (const match of BOTH) {
    const carry = carryBetween([rec, lig], [rec], match);
    for (const length of [0, 4, 6, 8]) {
      assert.throws(() => carry.mask(new Uint8Array(length)), new RegExp(`${length} atoms, .* 7$`));
      assert.throws(() => carry.closed(new Uint8Array(length)), Error);
    }
    assert.deepEqual([...carry.mask(new Uint8Array(7))], [0, 0, 0, 0]);
    // With no objects there are no atoms: none to carry, or nowhere to carry them.
    assert.deepEqual([...carryBetween([], [rec], match).mask(new Uint8Array(0))], [0, 0, 0, 0]);
    assert.throws(() => carryBetween([], [rec], match).mask(new Uint8Array(4)), Error);
    assert.deepEqual([...carryBetween([rec], [], match).mask(new Uint8Array(4))], []);
  }
});

test("an index that is no atom of the objects goes nowhere", () => {
  const rec = object(1, receptor());
  for (const match of BOTH) {
    const carry = carryBetween([rec], [rec, object(2, ligand())], match);
    for (const i of [-1, 4, 5, NaN]) assert.equal(carry.atom(i), null);
  }
});

test("identities are read only for an atom of an object whose scene was replaced, matched by `atom`, and once", () => {
  const rec = counted(receptor()), before = counted(ligand()), after = counted(ligand("N", "C1", "O"));
  const from = [object(1, rec.scene), object(2, before.scene)], to = [object(1, rec.scene), object(2, after.scene)];
  const reads = () => [rec.reads(), before.reads(), after.reads()];
  const start = reads();
  // By place, and by atom with no atom of the ligand: none.
  carryBetween(from, to, "place").mask(bits(1, 1, 1, 1, 1, 1, 1));
  carryBetween(from, to, "atom").mask(bits(1, 1, 1, 1, 0, 0, 0));
  carryBetween(from, to, "atom").atom(2);
  assert.deepEqual(reads(), start);
  // One of the ligand's: both its scenes, each atom once; never the receptor, which keeps its scene.
  assert.deepEqual(carried(from, to, "atom", bits(1, 0, 0, 0, 1, 0, 0)), [1, 0, 0, 0, 0, 1, 0]);
  assert.deepEqual(reads(), [start[0], start[1] + 3, start[2] + 3]);
  // Again, and back: known already.
  carryBetween(from, to, "atom").mask(bits(1, 1, 1, 1, 1, 1, 1));
  carryBetween(to, from, "atom").atom(5);
  assert.deepEqual(reads(), [start[0], start[1] + 3, start[2] + 3]);
});
