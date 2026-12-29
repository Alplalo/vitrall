// A text kept with its atoms (session/kept_text.ts): written as it is while it selects them, else by their indices.
import assert from "node:assert/strict";
import { test } from "node:test";
import { carryBetween } from "../src/core/carry.ts";
import { composeScenes, nameObject, subScene } from "../src/core/objects.ts";
import type { Scene } from "../src/core/scene.ts";
import { parseSelection, selectAtoms } from "../src/core/select.ts";
import { dependsOnPositions, indexText, keptText, usesWithin } from "../src/session/kept_text.ts";

const bits = (...mask: number[]) => Uint8Array.from(mask);

/** A scene of these residues, one protein carbon each, 1 Å apart along x, as an object of that name. */
function sceneOf(name: string, ...residues: string[]): Scene {
  const n = residues.length, table = [...new Set(residues)];
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: n,
      bounds: [[0, 0, 0], [n - 1, 0, 0]], box: null, categories: ["protein"],
      names: { atoms: ["CA"], residues: table, chains: ["A"] }, arrays: {} },
    positions: Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 0 ? i / 3 : 0)),
    elements: new Uint8Array(n).fill(6), categories: new Uint8Array(n), radii: new Float32Array(n).fill(1.7),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => i), bonds: new Uint32Array(0),
    atomNames: new Uint16Array(n), residueNames: Uint16Array.from(residues, (r) => table.indexOf(r)),
    residueChains: new Uint16Array(n), residueNumbers: Int32Array.from({ length: n }, (_, i) => i + 1),
  }, name);
}

test("indexText writes a mask's atoms as index ranges, 'none' for no atom", () => {
  assert.equal(indexText(bits(1, 1, 1, 0, 0, 1, 0, 1, 1)), "index 0-2 5 7-8");
  assert.equal(indexText(bits(0, 0)), "none");
});

test("usesWithin and dependsOnPositions: a `within` anywhere; a secondary structure and a name too for the second", () => {
  const depends = (text: string) => dependsOnPositions(parseSelection(text));
  for (const text of ["within 5 of resn BEN", "protein and not (byres within 5 of index 0)"]) {
    assert.ok(usesWithin(text) && depends(text), text);
  }
  for (const text of ["helix", "not sheet", "resn BEN or bychain coil", "selected", "byres pocket"]) {
    assert.ok(!usesWithin(text) && depends(text), text);
  }
  for (const text of ["all", "resn BEN and not name CA", "byobject index 3"]) {
    assert.ok(!usesWithin(text) && !depends(text), text);
  }
  assert.equal(usesWithin("within of"), false); // it does not parse
});

test("keptText: the very text while it selects exactly the atoms, else their index ranges", () => {
  const scene = sceneOf("tryp", "ALA", "BEN", "BEN", "SER");
  assert.equal(keptText(scene, " resn  BEN", bits(0, 1, 1, 0)), " resn  BEN");
  assert.equal(keptText(scene, "resn BEN", bits(0, 255, 1, 0)), "resn BEN"); // any mark but 0 is one
  // Fewer, more and other atoms than the text's, and none.
  assert.equal(keptText(scene, "resn BEN", bits(0, 1, 0, 0)), "index 1");
  assert.equal(keptText(scene, "resn BEN", bits(1, 1, 1, 0)), "index 0-2");
  assert.equal(keptText(scene, "resn BEN", bits(1, 0, 0, 1)), "index 0 3");
  assert.equal(keptText(scene, "resn BEN", bits(0, 0, 0, 0)), "none");
  assert.equal(keptText(scene, "resn XYZ", bits(0, 0, 0, 0)), "resn XYZ");
  // A text that does not evaluate: it does not parse, or names what is not there.
  for (const text of ["resn", "(", "", "selected", "pocket and resn BEN"]) {
    assert.equal(keptText(scene, text, bits(0, 1, 1, 0)), "index 1-2", text);
  }
  // A mask of another size, shorter or longer, whatever it starts with.
  assert.equal(keptText(scene, "all", bits(1, 1, 1)), "index 0-2");
  assert.equal(keptText(scene, "all", bits(1, 1, 1, 1, 0)), "index 0-3");
});

test("keptText for a line read at other positions: a text whose atoms depend on them gives the ranges as well", () => {
  const scene = sceneOf("tryp", "ALA", "BEN", "BEN", "SER"), ends = bits(1, 1, 0, 0);
  for (const text of ["within 1.5 of index 0", "index 0-1 and within 9 of all"]) {
    assert.equal(keptText(scene, text, ends), text);
    assert.equal(keptText(scene, text, ends, { otherPositions: false }), text);
    assert.equal(keptText(scene, text, ends, { otherPositions: true }), "index 0-1");
  }
  // No residue has a whole backbone, so none is a helix.
  assert.equal(keptText(scene, "not helix", bits(1, 1, 1, 1)), "not helix");
  assert.equal(keptText(scene, "not helix", bits(1, 1, 1, 1), { otherPositions: true }), "index 0-3");
  assert.equal(keptText(scene, "index 0-1", ends, { otherPositions: true }), "index 0-1");
  assert.equal(keptText(scene, "resn ALA", ends, { otherPositions: true }), "index 0-1");
});

test("an object closed before the atoms: `index` numbers that would now name others give way to the atoms' own", () => {
  const first = { id: 1, scene: sceneOf("first", "ALA", "GLY") };
  const second = { id: 2, scene: sceneOf("second", "BEN", "ALA", "GLY", "SER") };
  const both = composeScenes([{ name: "first", scene: first.scene }, { name: "second", scene: second.scene }]);
  const mask = selectAtoms(both, "index 2-3");
  assert.equal(keptText(both, "index 2-3", mask), "index 2-3");
  const carried = carryBetween([first, second], [second], "place").mask(mask);
  const written = keptText(second.scene, "index 2-3", carried);
  assert.equal(written, "index 0-1");
  assert.deepEqual(selectAtoms(second.scene, written), carried);
  assert.equal(keptText(second.scene, "resn BEN or resi 2", carried), "resn BEN or resi 2");
});

test("atoms held by a copy too: a text that selects only those copied gives way to the index ranges of both", () => {
  const tryp = sceneOf("tryp", "ALA", "BEN", "BEN");
  const lig = nameObject(subScene(tryp, bits(0, 1, 1)), "lig");
  const both = composeScenes([{ name: "tryp", scene: tryp }, { name: "lig", scene: lig }]);
  assert.equal(keptText(both, "object tryp and resn BEN", bits(0, 1, 1, 1, 1)), "index 1-4");
  assert.equal(keptText(both, "resn BEN", bits(0, 1, 1, 1, 1)), "resn BEN");
});

test("a `within` fixed at a frame: its text at the positions it was chosen at, its atoms at others", () => {
  const scene = sceneOf("md", "ALA", "GLY", "SER"), text = "within 1.5 of index 0", mask = selectAtoms(scene, text);
  assert.equal(keptText(scene, text, mask), text);
  scene.positions.set([2, 0, 0, 1, 0, 0], 3); // a frame moves the same scene's atoms: 1 and 2 change places
  assert.equal(keptText(scene, text, mask), "index 0-1");
  scene.positions.set([1, 0, 0, 2, 0, 0], 3);
  assert.equal(keptText(scene, text, mask), text);
});
