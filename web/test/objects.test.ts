import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { Camera } from "../src/core/camera.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import type { Playback } from "../src/session/playback.ts";
import type { Poses } from "../src/session/pose_browser.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";
import { ADDED_COLORS, addedColor, composeScenes, nameObject, objectAtoms, objectOf, objectResidues, renameObject,
  subScene } from "../src/core/objects.ts";
import { residueLabels } from "../src/core/labels.ts";
import { build, DEFAULT_STYLE, type RuleSetting } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";

// The view's objects import the renderer's shader texts, which the bundle inlines: read here as text too.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

type Vec = [number, number, number];

interface Spec {
  title: string;
  /** Per atom: its name, its residue, its category and its element. */
  atoms: [string, number, string, number][];
  /** Per residue: its name, number and chain. */
  residues: [string, number, string][];
  bonds: [number, number][];
  categories: string[];
  bounds: [Vec, Vec];
  /** The first atom's x; the atoms are 1 Å apart along x. */
  x: number;
}

/** A scene of these atoms; each name table holds the distinct names in order of first appearance. */
function sceneOf(spec: Spec): Scene {
  const n = spec.atoms.length, m = spec.residues.length;
  const table = (values: string[]) => [...new Set(values)];
  const atomTable = table(spec.atoms.map((a) => a[0]));
  const residueTable = table(spec.residues.map((r) => r[0]));
  const chainTable = table(spec.residues.map((r) => r[2]));
  return {
    header: {
      format: "vitrall-scene", version: 2, title: spec.title, atoms: n, bonds: spec.bonds.length, residues: m,
      bounds: spec.bounds, box: null, categories: spec.categories,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(spec.atoms.flatMap((_, i) => [spec.x + i, i, -i])),
    elements: new Uint8Array(spec.atoms.map((a) => a[3])),
    categories: new Uint8Array(spec.atoms.map((a) => spec.categories.indexOf(a[2]))),
    radii: new Float32Array(spec.atoms.map((a) => a[3] / 10)),
    residueIndex: new Uint32Array(spec.atoms.map((a) => a[1])),
    bonds: new Uint32Array(spec.bonds.flat()),
    atomNames: new Uint16Array(spec.atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(spec.residues.map((r) => residueTable.indexOf(r[0]))),
    residueChains: new Uint16Array(spec.residues.map((r) => chainTable.indexOf(r[2]))),
    residueNumbers: new Int32Array(spec.residues.map((r) => r[1])),
  };
}

/** 4 atoms, 2 residues (ALA 1, GLY 2 of chain A), 3 bonds. */
const receptor = () => sceneOf({
  title: "receptor",
  atoms: [["N", 0, "protein", 7], ["CA", 0, "protein", 6], ["C", 1, "protein", 6], ["O", 1, "protein", 8]],
  residues: [["ALA", 1, "A"], ["GLY", 2, "A"]],
  bonds: [[0, 1], [1, 2], [2, 3]],
  categories: ["protein", "water"],
  bounds: [[0, 0, -3], [3, 3, 0]],
  x: 0,
});

/** 3 atoms, 1 residue (LIG 1, no chain), 2 bonds; its categories table differs from the receptor's. */
const ligand = () => sceneOf({
  title: "ligand",
  atoms: [["C1", 0, "ligand", 6], ["O", 0, "ligand", 8], ["N", 0, "ligand", 7]],
  residues: [["LIG", 1, ""]],
  bonds: [[0, 1], [1, 2]],
  categories: ["ligand", "protein"],
  bounds: [[-1, 2, 0], [1, 5, 0.5]],
  x: 10,
});

/** 3 atoms, 2 residues (WAT 1, WAT 2 of chain W), 1 bond. */
const water = () => sceneOf({
  title: "water",
  atoms: [["O", 0, "water", 8], ["H1", 0, "water", 1], ["O", 1, "water", 8]],
  residues: [["WAT", 1, "W"], ["WAT", 2, "W"]],
  bonds: [[0, 1]],
  categories: ["water"],
  bounds: [[10, -3, 1], [12, 0, 2]],
  x: 20,
});

/** A scene's objects, blocks and owners, as plain arrays (the owners undefined when it has none). */
function ownership(scene: Scene) {
  const { objects, blocks } = scene.header;
  const atomOwners = scene.atomOwners && Array.from(scene.atomOwners);
  const residueOwners = scene.residueOwners && Array.from(scene.residueOwners);
  return { objects, blocks, atomOwners, residueOwners };
}

test("one part: the scene's own arrays, a copy of its header with the one object, its block and owners", () => {
  const scene = nameObject(receptor(), "old");
  const composed = composeScenes([{ name: "rec", scene }]);
  assert.notEqual(composed, scene);
  assert.notEqual(composed.header, scene.header);
  for (const key of ["positions", "elements", "categories", "radii", "residueIndex", "bonds", "atomNames",
    "residueNames", "residueChains", "residueNumbers"] as const) {
    assert.equal(composed[key], scene[key], key);
  }
  const whole = [{ start: 0, atoms: 4, residueStart: 0, residues: 2 }];
  assert.deepEqual(ownership(composed), { objects: ["rec"], blocks: whole, atomOwners: [0, 0, 0, 0], residueOwners: [0, 0] });
  // Owners of its own, not the part's.
  assert.notEqual(composed.atomOwners, scene.atomOwners);
  assert.notEqual(composed.residueOwners, scene.residueOwners);
  const without = (h: Scene["header"]) => ({ ...h, objects: undefined, blocks: undefined });
  assert.deepEqual(without(composed.header), without(scene.header));
  // The part is not modified.
  assert.deepEqual(ownership(scene), { objects: ["old"], blocks: whole, atomOwners: [0, 0, 0, 0], residueOwners: [0, 0] });
});

test("two parts: atoms, residues and bonds follow the first part's, and the name tables are merged", () => {
  const rec = receptor(), lig = ligand();
  const composed = composeScenes([{ name: "rec", scene: rec }, { name: "lig", scene: lig }]);
  const h = composed.header;
  assert.equal(h.atoms, 7);
  assert.equal(h.residues, 3);
  assert.equal(h.bonds, 5);
  assert.equal(h.title, "receptor");
  assert.deepEqual(ownership(composed), {
    objects: ["rec", "lig"],
    blocks: [
      { start: 0, atoms: 4, residueStart: 0, residues: 2 },
      { start: 4, atoms: 3, residueStart: 2, residues: 1 },
    ],
    atomOwners: [0, 0, 0, 0, 1, 1, 1], residueOwners: [0, 0, 1],
  });
  assert.deepEqual(Array.from(composed.positions), [...rec.positions, ...lig.positions]);
  assert.deepEqual(Array.from(composed.elements), [7, 6, 6, 8, 6, 8, 7]);
  assert.deepEqual(Array.from(composed.radii), [...rec.radii, ...lig.radii]);
  assert.deepEqual(Array.from(composed.residueIndex), [0, 0, 1, 1, 2, 2, 2]);
  assert.deepEqual(Array.from(composed.bonds), [0, 1, 1, 2, 2, 3, 4, 5, 5, 6]);
  assert.deepEqual(Array.from(composed.residueNumbers), [1, 2, 1]);
  assert.deepEqual(h.names, { atoms: ["N", "CA", "C", "O", "C1"], residues: ["ALA", "GLY", "LIG"], chains: ["A", ""] });
  assert.deepEqual(Array.from(composed.atomNames), [0, 1, 2, 3, 4, 3, 0]);
  assert.deepEqual(Array.from(composed.residueNames), [0, 1, 2]);
  assert.deepEqual(Array.from(composed.residueChains), [0, 0, 1]);
  // The categories: the receptor's table then 'ligand'; the ligand's atoms point into it.
  assert.deepEqual(h.categories, ["protein", "water", "ligand"]);
  assert.deepEqual(Array.from(composed.categories), [0, 0, 0, 0, 2, 2, 2]);
  assert.deepEqual(h.bounds, [[-1, 0, -3], [3, 5, 0.5]]);
  assert.ok(composed.atomNames instanceof Uint16Array);
  // Neither part is modified.
  assert.deepEqual(rec, receptor());
  assert.deepEqual(lig, ligand());
});

test("three parts: each part offset by the ones before it, a part's own objects ignored", () => {
  const rec = receptor(), lig = nameObject(ligand(), "inner"), wat = water();
  const composed = composeScenes([{ name: "rec", scene: rec }, { name: "dock_1", scene: lig }, { name: "w", scene: wat }]);
  const h = composed.header;
  assert.equal(h.atoms, 10);
  assert.equal(h.residues, 5);
  assert.equal(h.bonds, 6);
  // Block k is object k: where its atoms and residues were placed, each owned by it.
  assert.deepEqual(ownership(composed), {
    objects: ["rec", "dock_1", "w"],
    blocks: [
      { start: 0, atoms: 4, residueStart: 0, residues: 2 },
      { start: 4, atoms: 3, residueStart: 2, residues: 1 },
      { start: 7, atoms: 3, residueStart: 3, residues: 2 },
    ],
    atomOwners: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2], residueOwners: [0, 0, 1, 2, 2],
  });
  assert.deepEqual([0, 1, 2].map((k) => Array.from(objectAtoms(composed, k))),
    [[1, 1, 1, 1, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 1, 1, 1, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 1, 1, 1]]);
  assert.deepEqual([0, 1, 2].map((k) => Array.from(objectResidues(composed, k))),
    [[1, 1, 0, 0, 0], [0, 0, 1, 0, 0], [0, 0, 0, 1, 1]]);
  assert.deepEqual(Array.from(objectAtoms(composed, 3)), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  // A scene without objects: none.
  assert.deepEqual(Array.from(objectAtoms(receptor(), 0)), [0, 0, 0, 0]);
  assert.deepEqual(Array.from(objectResidues(receptor(), 0)), [0, 0]);
  assert.deepEqual(Array.from(composed.positions), [...rec.positions, ...lig.positions, ...wat.positions]);
  assert.deepEqual(Array.from(composed.residueIndex), [0, 0, 1, 1, 2, 2, 2, 3, 3, 4]);
  assert.deepEqual(Array.from(composed.bonds), [0, 1, 1, 2, 2, 3, 4, 5, 5, 6, 7, 8]);
  assert.deepEqual(Array.from(composed.residueNumbers), [1, 2, 1, 1, 2]);
  assert.deepEqual(h.names, {
    atoms: ["N", "CA", "C", "O", "C1", "H1"], residues: ["ALA", "GLY", "LIG", "WAT"], chains: ["A", "", "W"],
  });
  assert.deepEqual(Array.from(composed.atomNames), [0, 1, 2, 3, 4, 3, 0, 3, 5, 3]);
  assert.deepEqual(Array.from(composed.residueNames), [0, 1, 2, 3, 3]);
  assert.deepEqual(Array.from(composed.residueChains), [0, 0, 1, 2, 2]);
  // The water's category is the receptor's second entry.
  assert.deepEqual(h.categories, ["protein", "water", "ligand"]);
  assert.deepEqual(Array.from(composed.categories), [0, 0, 0, 0, 2, 2, 2, 1, 1, 1]);
  assert.deepEqual(h.bounds, [[-1, -3, -3], [12, 5, 2]]);
});

test("a composition with firstIn: each atom where it was first, whoever holds it; owners and blocks from the layout", () => {
  // The receptor's GLY given to object 3, its ALA kept by 1, the ligand between them: the arrays of the receptor and
  // the ligand composed, as they were before the GLY was given.
  const ala = subScene(receptor(), new Uint8Array([1, 1, 0, 0]));
  const gly = subScene(receptor(), new Uint8Array([0, 0, 1, 1]));
  const composed = composeScenes([
    { name: "rec", scene: ala, id: 1, firstIn: { ids: [1, 1], indices: [0, 1], residues: { ids: [1], indices: [0] } } },
    { name: "lig", scene: ligand(), id: 2 },
    { name: "gly", scene: gly, id: 3, firstIn: { ids: [1, 1], indices: [2, 3], residues: { ids: [1], indices: [1] } } },
  ]);
  const plain = composeScenes([{ name: "rec", scene: receptor() }, { name: "lig", scene: ligand() }]);
  const h = composed.header;
  assert.deepEqual([h.atoms, h.residues, h.bonds], [7, 3, 4]);
  assert.deepEqual(ownership(composed), {
    objects: ["rec", "lig", "gly"],
    blocks: [
      { start: 0, atoms: 4, residueStart: 0, residues: 2, id: 1 },
      { start: 4, atoms: 3, residueStart: 2, residues: 1, id: 2 },
    ],
    atomOwners: [0, 0, 2, 2, 1, 1, 1], residueOwners: [0, 2, 1],
  });
  for (const key of ["positions", "elements", "categories", "radii", "residueIndex", "atomNames", "residueNames",
    "residueChains", "residueNumbers"] as const) {
    assert.deepEqual(Array.from(composed[key]), Array.from(plain[key]), key);
  }
  assert.deepEqual([h.names, h.categories], [plain.header.names, plain.header.categories]);
  // Each part's bonds after the previous part's, at the atoms' places.
  assert.deepEqual(Array.from(composed.bonds), [0, 1, 4, 5, 5, 6, 2, 3]);
  assert.deepEqual([0, 1, 2].map((k) => Array.from(objectAtoms(composed, k))),
    [[1, 1, 0, 0, 0, 0, 0], [0, 0, 0, 0, 1, 1, 1], [0, 0, 1, 1, 0, 0, 0]]);

  // One part laid out as itself shares its arrays; one whose atoms were first in another order is laid out anew.
  const own = composeScenes([{ name: "gly", scene: gly, id: 3, firstIn: { ids: [1, 1], indices: [2, 3], residues: { ids: [1], indices: [1] } } }]);
  assert.equal(own.positions, gly.positions);
  assert.deepEqual(own.header.blocks, [{ start: 0, atoms: 2, residueStart: 0, residues: 1, id: 1 }]);
  const turned = composeScenes([{ name: "gly", scene: gly, id: 3,
    firstIn: { ids: [1, 1], indices: [3, 2], residues: { ids: [1], indices: [1] } } }]);
  assert.deepEqual(Array.from(turned.positions), [3, 3, -3, 2, 2, -2]);
  assert.deepEqual(Array.from(turned.bonds), [1, 0]);
  assert.deepEqual(Array.from(turned.atomNames), [3, 2]);
});

test("a composition with firstIn keeps the residue order of a copy untouched beside the move", () => {
  // A receptor whose residues' atoms are not in order (as Open Babel gives them): ALA 0, 1, 4, 5; GLY 2, 3, 6. Its
  // copy keeps both residues, its own residue indices [1, 1, 0, 0, 1]. The receptor's GLY given to object 3.
  const rec = sceneOf({
    title: "receptor",
    atoms: [["N", 0, "protein", 7], ["CA", 0, "protein", 6], ["N", 1, "protein", 7], ["CA", 1, "protein", 6],
      ["C", 0, "protein", 6], ["O", 0, "protein", 8], ["C", 1, "protein", 6]],
    residues: [["ALA", 1, "A"], ["GLY", 2, "A"]],
    bonds: [[0, 1], [2, 3], [1, 4], [3, 6]],
    categories: ["protein"],
    bounds: [[0, 0, -6], [6, 6, 0]],
    x: 0,
  });
  const copy = subScene(rec, new Uint8Array([0, 0, 1, 1, 1, 1, 1]));
  assert.deepEqual(Array.from(copy.residueIndex), [1, 1, 0, 0, 1]);
  const plain = composeScenes([{ name: "rec", scene: rec, id: 1 }, { name: "copy", scene: copy, id: 2 }]);
  const composed = composeScenes([
    { name: "rec", scene: subScene(rec, new Uint8Array([1, 1, 0, 0, 1, 1, 0])), id: 1,
      firstIn: { ids: [1, 1, 1, 1], indices: [0, 1, 4, 5], residues: { ids: [1], indices: [0] } } },
    { name: "copy", scene: copy, id: 2 },
    { name: "gly", scene: subScene(rec, new Uint8Array([0, 0, 1, 1, 0, 0, 1])), id: 3,
      firstIn: { ids: [1, 1, 1], indices: [2, 3, 6], residues: { ids: [1], indices: [1] } } },
  ]);
  assert.deepEqual(Array.from(composed.residueOwners!), [0, 2, 1, 1]);
  for (const key of ["positions", "residueIndex", "atomNames", "residueNames", "residueChains", "residueNumbers"] as const) {
    assert.deepEqual(Array.from(composed[key]), Array.from(plain[key]), key);
  }
  const rainbow = { ...DEFAULT_STYLE, color: "rainbow" as const };
  assert.deepEqual(Array.from(build(composed, rainbow).colors), Array.from(build(plain, rainbow).colors));
  const all = new Uint8Array(12).fill(1);
  assert.deepEqual(residueLabels(composed, all).map((l) => l.text), residueLabels(plain, all).map((l) => l.text));
  assert.deepEqual(residueLabels(composed, all).map((l) => l.text), ["Ala 1", "Gly 2", "Ala 1", "Gly 2"]);
});

test("a partial copy giving a whole residue away keeps its residues where they were first, not where their atoms are", () => {
  // The Open Babel ordering, residue indices [0, 0, 1, 1, 0, 0, 1]: ALA 0, 1, 4, 5; GLY 2, 3, 6. Object 2, a copy of
  // all but the first two atoms (its own residue indices [1, 1, 0, 0, 1]), gives its whole ALA (its atoms 2 and 3) to
  // object 3: its GLY, met first, keeps its place after the ALA.
  const rec = sceneOf({
    title: "receptor",
    atoms: [["N", 0, "protein", 7], ["CA", 0, "protein", 6], ["N", 1, "protein", 7], ["CA", 1, "protein", 6],
      ["C", 0, "protein", 6], ["O", 0, "protein", 8], ["C", 1, "protein", 6]],
    residues: [["ALA", 1, "A"], ["GLY", 2, "A"]],
    bonds: [[0, 1], [2, 3], [1, 4], [3, 6]],
    categories: ["protein"],
    bounds: [[0, 0, -6], [6, 6, 0]],
    x: 0,
  });
  const copy = subScene(rec, new Uint8Array([0, 0, 1, 1, 1, 1, 1]));
  assert.deepEqual(Array.from(copy.residueIndex), [1, 1, 0, 0, 1]);
  const before = composeScenes([{ name: "rec", scene: rec, id: 1 }, { name: "copy", scene: copy, id: 2 }]);
  const kept = subScene(copy, new Uint8Array([1, 1, 0, 0, 1])), ala = subScene(copy, new Uint8Array([0, 0, 1, 1, 0]));
  assert.deepEqual([kept.header.residues, ala.header.residues], [1, 1]);
  const after = composeScenes([
    { name: "rec", scene: rec, id: 1 },
    { name: "copy", scene: kept, id: 2, firstIn: { ids: [2, 2, 2], indices: [0, 1, 4],
      residues: { ids: [2], indices: [1] } } },
    { name: "ala", scene: ala, id: 3, firstIn: { ids: [2, 2], indices: [2, 3], residues: { ids: [2], indices: [0] } } },
  ]);
  // The copy's composed residue indices, before as after: [3, 3, 2, 2, 3]; its residues' numbers and names in order.
  assert.deepEqual(Array.from(before.residueIndex.subarray(7)), [3, 3, 2, 2, 3]);
  for (const key of ["positions", "residueIndex", "atomNames", "residueNames", "residueChains", "residueNumbers"] as const) {
    assert.deepEqual(Array.from(after[key]), Array.from(before[key]), key);
  }
  assert.deepEqual(Array.from(after.residueNumbers.subarray(2)), [1, 2]);
  assert.deepEqual(after.header.blocks, before.header.blocks);
  assert.deepEqual(Array.from(after.atomOwners!), [0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 1]);
  assert.deepEqual(Array.from(after.residueOwners!), [0, 0, 2, 1]);
  // The rainbow, the GLY carbon the copy keeps among the rest, and the labels, as before the move.
  const rainbow = { ...DEFAULT_STYLE, color: "rainbow" as const };
  assert.deepEqual(Array.from(build(after, rainbow).colors), Array.from(build(before, rainbow).colors));
  const all = new Uint8Array(12).fill(1);
  assert.deepEqual(residueLabels(after, all).map((l) => l.text), residueLabels(before, all).map((l) => l.text));
  assert.deepEqual(residueLabels(after, all).map((l) => l.text), ["Ala 1", "Gly 2", "Ala 1", "Gly 2"]);
});

test("the index arrays grow to u4 when a merged table passes 65535 entries", () => {
  const big = receptor();
  big.header.names.atoms = Array.from({ length: 65535 }, (_, k) => `A${k}`);
  big.atomNames = new Uint16Array([0, 1, 2, 65534]);
  const composed = composeScenes([{ name: "big", scene: big }, { name: "lig", scene: ligand() }]);
  assert.equal(composed.header.names.atoms.length, 65538);
  assert.ok(composed.atomNames instanceof Uint32Array);
  assert.deepEqual(Array.from(composed.atomNames), [0, 1, 2, 65534, 65535, 65536, 65537]);
  assert.ok(composed.residueNames instanceof Uint16Array);
});

test("composeScenes throws for no parts and for a bad or repeated name", () => {
  assert.throws(() => composeScenes([]), Error);
  for (const name of ["", "a b", "a\tb", "a\nb", "lig(1)", "(", ")"]) {
    assert.throws(() => composeScenes([{ name, scene: receptor() }]), Error, JSON.stringify(name));
    assert.throws(() => composeScenes([{ name: "rec", scene: receptor() }, { name, scene: ligand() }]), Error,
      JSON.stringify(name));
  }
  assert.throws(() => composeScenes([{ name: "x", scene: receptor() }, { name: "x", scene: ligand() }]), Error);
  assert.throws(() => composeScenes([{ name: "x", scene: receptor() }, { name: "y", scene: ligand() },
    { name: "x", scene: water() }]), Error);
  // Names are compared exactly: these are three.
  assert.doesNotThrow(() => composeScenes([{ name: "x", scene: receptor() }, { name: "X", scene: ligand() },
    { name: "x*", scene: water() }]));
});

test("nameObject makes the scene, in place, one object of all its atoms and residues", () => {
  const scene = receptor();
  const { positions, header } = scene;
  assert.equal(nameObject(scene, "rec"), scene);
  assert.equal(scene.header, header);
  assert.equal(scene.positions, positions);
  assert.deepEqual(ownership(scene), { objects: ["rec"], blocks: [{ start: 0, atoms: 4, residueStart: 0, residues: 2 }],
    atomOwners: [0, 0, 0, 0], residueOwners: [0, 0] });
  assert.equal(objectOf(scene, 0), 0);
  assert.equal(objectOf(scene, 3), 0);
  // A scene's objects are replaced: a composition named becomes one object, of one block.
  const composed = composeScenes([{ name: "rec", scene: receptor() }, { name: "lig", scene: ligand() }]);
  assert.equal(nameObject(composed, "dock"), composed);
  assert.deepEqual(ownership(composed), { objects: ["dock"], blocks: [{ start: 0, atoms: 7, residueStart: 0, residues: 3 }],
    atomOwners: [0, 0, 0, 0, 0, 0, 0], residueOwners: [0, 0, 0] });
  // The names composeScenes takes, compared exactly.
  for (const name of ["x", "X", "x*", "1abc.pdb", "lig-1_a"]) {
    assert.deepEqual(nameObject(receptor(), name).header.objects, [name]);
  }
});

test("nameObject throws for a name composeScenes refuses, leaving the scene as it was", () => {
  for (const name of ["", " ", "a b", "a\tb", "a\nb", "lig(1)", "(", ")"]) {
    const scene = receptor();
    assert.throws(() => nameObject(scene, name), Error, JSON.stringify(name));
    assert.deepEqual(ownership(scene), { objects: undefined, blocks: undefined, atomOwners: undefined,
      residueOwners: undefined }, JSON.stringify(name));
  }
});

test("renameObject changes the name alone: the blocks and owners stay the very ones", () => {
  const composed = composeScenes([{ name: "rec", scene: receptor() }, { name: "lig", scene: ligand() },
    { name: "w", scene: water() }]);
  const { objects, blocks } = composed.header, { atomOwners, residueOwners } = composed;
  renameObject(composed, "lig", "dock");
  assert.notEqual(composed.header.objects, objects);
  assert.deepEqual(composed.header.objects, ["rec", "dock", "w"]);
  assert.deepEqual(objects, ["rec", "lig", "w"]); // the array before is left as it was
  assert.equal(composed.header.blocks, blocks);
  assert.equal(composed.atomOwners, atomOwners);
  assert.equal(composed.residueOwners, residueOwners);
  assert.equal(objectOf(composed, 5), 1);
  // No object of that name: nothing changes.
  const now = composed.header.objects;
  renameObject(composed, "lig", "x");
  assert.equal(composed.header.objects, now);
  // One named: the same.
  const one = nameObject(receptor(), "rec");
  renameObject(one, "rec", "r");
  assert.deepEqual(ownership(one), { objects: ["r"], blocks: [{ start: 0, atoms: 4, residueStart: 0, residues: 2 }],
    atomOwners: [0, 0, 0, 0], residueOwners: [0, 0] });
});

test("what is added takes the first of ADDED_COLORS that no colour rule in force sets, else the one the fewest set", () => {
  const rule = (k: number): RuleSetting & { off?: true } =>
    ({ kind: "color", value: [1, 3, 5].map((i) => parseInt(ADDED_COLORS[k].slice(i, i + 2), 16)) as Vec });
  const next = (...rules: Parameters<typeof addedColor>[0]) => ADDED_COLORS.indexOf(addedColor(rules));
  assert.deepEqual([next(), next(rule(0)), next(rule(0), rule(1)), next(rule(1), rule(0), rule(2))], [0, 1, 2, 3]);
  // One closed, its rule gone with it: its colour is free, whatever the others'.
  assert.equal(next(rule(1), rule(2)), 0);
  // An off rule sets none; one on a part does; other settings and other colours count for nothing.
  assert.equal(next({ ...rule(0), off: true }), 0);
  assert.equal(next({ ...rule(0), part: "cartoon" } as RuleSetting), 1);
  assert.equal(next({ kind: "show", value: true }, { kind: "color", value: [9, 9, 9] }), 0);
  const all = [0, 1, 2, 3, 4].map(rule);
  assert.deepEqual([next(...all), next(...all, rule(0)), next(...all, rule(0), rule(1), rule(3))], [0, 1, 2]);
});

test("objectOf finds the object holding an atom", () => {
  const composed = composeScenes([{ name: "rec", scene: receptor() }, { name: "lig", scene: ligand() },
    { name: "w", scene: water() }]);
  const cases: [number, number][] = [[0, 0], [3, 0], [4, 1], [6, 1], [7, 2], [9, 2]];
  for (const [i, k] of cases) assert.equal(objectOf(composed, i), k, `atom ${i}`);
  assert.equal(objectOf(composed, -1), -1);
  assert.equal(objectOf(composed, 10), -1);
  assert.equal(objectOf(composed, 1000), -1);
  assert.equal(objectOf(receptor(), 0), -1);
  const one = composeScenes([{ name: "rec", scene: receptor() }]);
  assert.equal(objectOf(one, 0), 0);
  assert.equal(objectOf(one, 3), 0);
  assert.equal(objectOf(one, 4), -1);
});

test("subScene takes the mask's atoms, their residues renumbered, and the bonds with both ends kept", () => {
  const composed = composeScenes([{ name: "rec", scene: receptor() }, { name: "lig", scene: ligand() },
    { name: "w", scene: water() }]);
  // The second atom of ALA 1 (a residue in part), the whole ligand, the last water: GLY 2 and WAT 1 are left out.
  const sub = subScene(composed, new Uint8Array([0, 1, 0, 0, 1, 1, 1, 0, 0, 1]));
  const h = sub.header;
  assert.deepEqual([h.atoms, h.residues, h.bonds], [5, 3, 2]);
  assert.deepEqual(Array.from(sub.positions), [1, 1, -1, 10, 0, -0, 11, 1, -1, 12, 2, -2, 22, 2, -2]);
  assert.deepEqual(Array.from(sub.elements), [6, 6, 8, 7, 8]);
  assert.deepEqual(Array.from(sub.radii), [1, 4, 5, 6, 9].map((i) => composed.radii[i]));
  assert.deepEqual(Array.from(sub.residueIndex), [0, 1, 1, 1, 2]);
  assert.deepEqual(Array.from(sub.residueNumbers), [1, 1, 2]);
  // CA's bonds to N and to C, each with an end left out, are dropped; the ligand's two are kept.
  assert.deepEqual(Array.from(sub.bonds), [1, 2, 2, 3]);
  // The tables whole, so the indices into them are the scene's.
  assert.deepEqual(h.names, composed.header.names);
  assert.deepEqual(h.categories, composed.header.categories);
  assert.deepEqual(Array.from(sub.atomNames), [1, 4, 3, 0, 3]);
  assert.deepEqual(Array.from(sub.residueNames), [0, 2, 3]);
  assert.deepEqual(Array.from(sub.residueChains), [0, 1, 2]);
  assert.deepEqual(Array.from(sub.categories), [0, 2, 2, 2, 1]);
  assert.ok(sub.atomNames instanceof Uint16Array);
  // The bounds are the kept positions'.
  assert.deepEqual(h.bounds, [[1, 0, -2], [22, 2, -0]]);
});

test("subScene's header leaves out the trajectory, the poses and the objects, and its arrays are all new", () => {
  const scene = receptor();
  Object.assign(scene.header, { box: [10, 10, 10, 90, 90, 90], trajectory: { frames: 2, time: 0 },
    poses: { count: 3, receptor: true }, pose: { index: 0, title: "p", score: null, properties: {} } });
  nameObject(scene, "rec");
  const before = structuredClone(scene);
  const sub = subScene(scene, new Uint8Array([1, 1, 1, 1]));
  for (const key of ["trajectory", "poses", "pose", "objects", "blocks"]) assert.equal(key in sub.header, false, key);
  // No objects, so no blocks nor owners: the copy is named (nameObject) to have them.
  assert.equal(sub.atomOwners, undefined);
  assert.equal(sub.residueOwners, undefined);
  assert.equal(objectOf(sub, 0), -1);
  // Of a composition of three parts, the same.
  const composed = composeScenes([{ name: "rec", scene: receptor() }, { name: "lig", scene: ligand() },
    { name: "w", scene: water() }]);
  const part = subScene(composed, new Uint8Array([0, 1, 0, 0, 1, 1, 1, 0, 0, 1]));
  assert.deepEqual(ownership(part), { objects: undefined, blocks: undefined, atomOwners: undefined,
    residueOwners: undefined });
  assert.deepEqual(ownership(nameObject(part, "d")), { objects: ["d"],
    blocks: [{ start: 0, atoms: 5, residueStart: 0, residues: 3 }], atomOwners: [0, 0, 0, 0, 0], residueOwners: [0, 0, 0] });
  assert.equal(sub.header.box, null);
  assert.equal(sub.header.title, "receptor");
  assert.equal(sub.header.format, "vitrall-scene");
  for (const key of ["positions", "elements", "categories", "radii", "residueIndex", "bonds", "atomNames",
    "residueNames", "residueChains", "residueNumbers"] as const) {
    assert.deepEqual(sub[key], scene[key], key);
    assert.notEqual(sub[key].buffer, scene[key].buffer, key);
  }
  assert.notEqual(sub.header.names.atoms, scene.header.names.atoms);
  assert.notEqual(sub.header.categories, scene.header.categories);
  // A frame moving the scene later leaves the copy, and the scene was not changed.
  assert.deepEqual(scene, before);
  scene.positions[0] = 99;
  assert.equal(sub.positions[0], 0);
});

/** The scene with these pairs as the bonds of its metals. */
const held = (scene: Scene, ...pairs: number[]): Scene => ({ ...scene, coordination: new Uint32Array(pairs) });

test("the bonds of the metals go with their atoms into a composition, apart from the bonds", () => {
  const rec = held(receptor(), 0, 3), w = held(water(), 0, 2, 1, 2);
  const composed = composeScenes([{ name: "rec", scene: rec }, { name: "lig", scene: ligand() }, { name: "w", scene: w }]);
  assert.deepEqual(Array.from(composed.coordination!), [0, 3, 7, 9, 8, 9]);
  const without = composeScenes([{ name: "rec", scene: receptor() }, { name: "lig", scene: ligand() },
    { name: "w", scene: water() }]);
  assert.equal("coordination" in without, false);
  assert.deepEqual(composed.bonds, without.bonds);
  assert.equal(composed.header.bonds, without.header.bonds);
  // One part: its very array.
  assert.equal(composeScenes([{ name: "rec", scene: rec }]).coordination, rec.coordination);
});

test("in a composition with firstIn the bonds of the metals are at their atoms' places", () => {
  const gly = held(subScene(receptor(), new Uint8Array([0, 0, 1, 1])), 0, 1);
  const composed = composeScenes([
    { name: "rec", scene: subScene(receptor(), new Uint8Array([1, 1, 0, 0])), id: 1,
      firstIn: { ids: [1, 1], indices: [0, 1], residues: { ids: [1], indices: [0] } } },
    { name: "lig", scene: held(ligand(), 0, 2), id: 2 },
    { name: "gly", scene: gly, id: 3, firstIn: { ids: [1, 1], indices: [2, 3], residues: { ids: [1], indices: [1] } } },
  ]);
  assert.deepEqual(Array.from(composed.coordination!), [4, 6, 2, 3]);
});

test("subScene keeps the bonds of the metals with both atoms kept, renumbered; none, no field", () => {
  const scene = held(receptor(), 0, 3, 1, 3, 1, 2);
  assert.deepEqual(Array.from(subScene(scene, new Uint8Array([0, 1, 1, 1])).coordination!), [0, 2, 0, 1]);
  assert.equal("coordination" in subScene(scene, new Uint8Array([1, 1, 0, 0])), false);
  assert.deepEqual(Array.from(scene.coordination!), [0, 3, 1, 3, 1, 2]);
});

test("subScene sizes its index arrays by the tables", () => {
  const big = receptor();
  big.header.names.atoms = Array.from({ length: 65536 }, (_, k) => `A${k}`);
  big.atomNames = new Uint32Array([0, 1, 2, 65535]);
  const sub = subScene(big, new Uint8Array([0, 0, 0, 1]));
  assert.ok(sub.atomNames instanceof Uint32Array);
  assert.deepEqual(Array.from(sub.atomNames), [65535]);
  assert.ok(sub.residueNames instanceof Uint16Array);
});

test("the view installs no scene until the frame shown has its water, and none when that does not come", async () => {
  const { createObjectsView } = await import("../src/app/objects.ts");
  const none = () => undefined, session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = nameObject(receptor(), "rec");
  session.install(scene, [], [{ name: "rec", kind: "structure", scene }]);
  for (const name of ["w1", "w2"]) session.add({ name, kind: "structure", scene: nameObject(water(), name) });
  let settle: { come: () => void; fail: (e: Error) => void } | null = null;
  const playback = { trajectory: {}, hold: () => new Promise<void>((come, fail) => { settle = { come, fail }; }) };
  const view = createObjectsView({ renderer: { setAtoms: none } as unknown as Renderer, camera: new Camera(), session,
    stage: new Stage({ redraw: none }), playback: playback as unknown as Playback, poses: { browser: null } as unknown as Poses,
    scenes: [], resetDrawn: none, restyle: none, status: { textContent: "" } as unknown as HTMLElement });
  const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
  const names = () => session.objects.map((o) => o.name);
  const closing = view.close("w1");
  await turn();
  assert.deepEqual(names(), ["rec", "w1", "w2"]);
  settle!.come();
  await closing;
  assert.deepEqual(names(), ["rec", "w2"]);
  const failing = assert.rejects(view.close("w2"), /no water/);
  await turn();
  settle!.fail(new Error("no water"));
  await failing;
  assert.deepEqual(names(), ["rec", "w2"]);
});

/** Four atoms of this element from x on, 1 Å apart along each axis. */
const four = (x: number, element = 6): Scene => sceneOf({ title: "four",
  atoms: [0, 1, 2, 3].map((k) => [`C${k}`, 0, "ligand", element]), residues: [["LIG", 1, "A"]], bonds: [],
  categories: ["ligand"], bounds: [[x, 0, -3], [x + 3, 3, 0]], x });

/** The scene as the server sends it. */
function encoded(scene: Scene): ArrayBuffer {
  const { positions, elements, categories, radii, bonds, residueIndex: residue_index, atomNames: atom_names } = scene;
  const arrays = { positions, elements, categories, radii, residue_index, bonds, atom_names,
    residue_names: scene.residueNames, residue_chains: scene.residueChains, residue_numbers: scene.residueNumbers };
  const header = { ...scene.header, arrays: {} as Scene["header"]["arrays"] };
  const buffer = new ArrayBuffer(8192), bytes = new Uint8Array(buffer), words = new DataView(buffer);
  let offset = 4096; // past the header
  for (const [name, array] of Object.entries(arrays)) {
    const dtype = `${array instanceof Float32Array ? "f" : array instanceof Int32Array ? "i" : "u"}${array.BYTES_PER_ELEMENT}`;
    bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
    header.arrays[name] = { offset, dtype, shape: [array.length] };
    offset += Math.ceil(array.byteLength / 8) * 8;
  }
  const text = new TextEncoder().encode(JSON.stringify(header));
  bytes.set(new TextEncoder().encode("VTRL"));
  words.setUint32(4, 2, true);
  words.setUint32(8, text.length, true);
  bytes.set(text, 12);
  return buffer;
}

/** A view of `first`, four carbons from x = 0, all of it in a square picture and turned; beside it can be added `same`,
 * four in its place (`OR` and `OR_ref` too), `near`, just out of the picture, `far`, 100 Å away, and `dry`, `same` without
 * carbons. */
async function framedView(t: TestContext) {
  const library: Record<string, Scene> = { same: four(0), near: four(6), far: four(100), dry: four(0, 8),
    OR: four(0), OR_ref: four(0) };
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "location"); });
  t.mock.method(globalThis, "fetch", async (path: string) => new Response(encoded(library[path.split("/").at(-1)!])));
  const { createObjectsView } = await import("../src/app/objects.ts");
  const none = () => undefined, session = new Session({ ...DEFAULT_STYLE, representation: "spacefill" }, "studio");
  const first = nameObject(four(0), "first"), camera = new Camera();
  session.install(first, [], [{ name: "first", kind: "structure", scene: first }]);
  camera.orbit(40, 25, 300);
  const drawn = () => build(session.installed!, session.style, session.drawRules);
  const frame = () => { camera.frame(...drawn().bounds, 1); };
  frame();
  const view = createObjectsView({ renderer: { setAtoms: none } as unknown as Renderer, camera, session,
    stage: new Stage({ redraw: none }), playback: {} as Playback, poses: { browser: null } as unknown as Poses, scenes: [],
    resetDrawn: none, restyle: none, status: { textContent: "" } as unknown as HTMLElement,
    picture: { aspect: () => 1, radii: () => drawn().atoms, frame } });
  return { session, camera, view, frame, sees: () => camera.sees(session.installed!.positions, drawn().atoms, 1),
    at: () => [...camera.target, camera.distance, ...camera.rotation],
    rules: () => session.rules.map((r) => [r.kind === "color" ? r.value.map((v) => v.toString(16)).join("") : r.kind,
      r.text, [...r.mask].join("")]) };
}

test("the camera stays for an object added that is in the picture, or about the part looked at", async (t) => {
  const { camera, view, at, sees } = await framedView(t);
  const framed = at();
  await view.add("same");
  assert.deepEqual(at(), framed);
  camera.target = [0, 0, 0];
  camera.distance = 5; // on the first atom: a part of what is shown
  const close = at();
  await view.add("same", undefined, "again");
  await view.add("near"); // out of the picture, its centre within 5 Å of what was shown
  assert.deepEqual([sees(), at()], [false, close]);
});

test("else the camera moves back, without turning, until everything drawn is in the picture, as zoom does", async (t) => {
  for (const [name, part] of [["near", false], ["far", false], ["far", true]] as const) {
    const { camera, view, frame, at, sees } = await framedView(t);
    if (part) camera.distance = 5;
    const turn = [...camera.rotation], { distance } = camera;
    await view.add(name);
    const moved = at();
    assert.deepEqual([sees(), camera.rotation, camera.distance > distance], [true, turn, true], name);
    frame();
    assert.deepEqual(at(), moved);
  }
});

test("an object added gets one rule, its carbons in a colour of their own; one without carbons, none", async (t) => {
  const { session, view, rules } = await framedView(t);
  await view.add("same", undefined, "ref");
  await view.add("dry");
  await view.add("far");
  const [ref, far] = [["238c8c", "object ref and elem C"], ["604dbf", "object far and elem C"]];
  assert.deepEqual(rules(), [[...ref, "0000111100000000"], [...far, "0000000000001111"]]);
  session.remove("ref");
  await view.add("same");
  // The colour of the one closed is free again.
  assert.deepEqual(rules().map(([colour, text]) => [colour, text]), [far, [ref[0], "object same and elem C"]]);
});

test("a scene called OR, a word that names no object, is added as OR-1, of its entry still, and coloured alone", async (t) => {
  const { session, view, rules } = await framedView(t);
  await view.add("OR_ref");
  await view.add("OR");
  await view.add("same");
  assert.deepEqual(rules(), [["238c8c", "object OR_ref and elem C", "0000111100000000"],
    ["604dbf", "object OR-1 and elem C", "0000000011110000"], ["8c8c38", "object same and elem C", "0000000000001111"]]);
  assert.deepEqual([session.objects[2].name, session.objects[2].origin], ["OR-1", { kind: "entry", entry: "OR" }]);
  await assert.rejects(view.add("OR"), { message: "'OR-1' is already open" });
  await assert.rejects(view.add("OR", undefined, "Or"), { message: "'Or' cannot name an object" });
});

test("a session's line adds bare: no rule, and the camera stays; so does every add of a host without a picture", async (t) => {
  const { session, view, at } = await framedView(t), framed = at();
  assert.equal(await view.add("far", undefined, undefined, true), true);
  assert.deepEqual([session.objects.map((o) => o.name), session.rules, at()], [["first", "far"], [], framed]);
});

test("subScene throws for a mask of another size, or of no atom", () => {
  assert.throws(() => subScene(receptor(), new Uint8Array(3)), /3 atoms/);
  assert.throws(() => subScene(receptor(), new Uint8Array([1, 1, 1, 1, 1])), /5 atoms/);
  assert.throws(() => subScene(receptor(), new Uint8Array(4)), { message: "no atoms to copy" });
});
