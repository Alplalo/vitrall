import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { composeScenes, nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import { atomInfo, atomLabel, decodeScene } from "../src/core/scene.ts";

// Written by the Python tests (tests/test_scene.py): a water, a sodium ion and a two-atom ligand.
function tiny(): ArrayBuffer {
  const bytes = readFileSync(new URL("../../tests/data/tiny.vtrl", import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

test("the view decodes what the Python core encodes", () => {
  const scene = decodeScene(tiny());
  assert.equal(scene.header.title, "test system");
  assert.equal(scene.header.atoms, 6);
  assert.deepEqual(Array.from(scene.elements), [8, 1, 1, 11, 6, 17]);
  assert.deepEqual(Array.from(scene.bonds), [0, 1, 0, 2, 4, 5]);
  assert.ok(Math.abs(scene.positions[4] - 0.7572) < 1e-6);
  const names = scene.header.categories;
  assert.deepEqual(Array.from(scene.categories).map((c) => names[c]), ["water", "water", "water", "ion", "ligand", "ligand"]);
});

test("a buffer that is not a scene is refused", () => {
  const bytes = new Uint8Array(tiny());
  bytes[0] = 0;
  assert.throws(() => decodeScene(bytes.buffer), /not a vitrall scene/);
});

test("a scene of another version is refused", () => {
  const buffer = tiny();
  new DataView(buffer).setUint32(4, 1, true);
  assert.throws(() => decodeScene(buffer), /scene version 1, expected 2/);
});

/** tiny.vtrl with one array's dtype in the header replaced by another of the same length. */
function withDtype(name: string, dtype: string): ArrayBuffer {
  const buffer = tiny();
  const bytes = new Uint8Array(buffer);
  const size = new DataView(buffer).getUint32(8, true);
  const text = new TextDecoder().decode(bytes.subarray(12, 12 + size));
  const pattern = new RegExp(`("${name}": \\{"offset": \\d+, "dtype": ")u2"`);
  assert.match(text, pattern);
  bytes.set(new TextEncoder().encode(text.replace(pattern, `$1${dtype}"`)), 12);
  return buffer;
}

/** tiny.vtrl with the array `coordination` after the others, as src/vitrall/scene.py writes it. */
function withCoordination(pairs: number[]): ArrayBuffer {
  const old = new Uint8Array(tiny()), more = 256; // the header's room for the new array's place
  const size = new DataView(old.buffer).getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(old.subarray(12, 12 + size)));
  for (const spec of Object.values(header.arrays) as { offset: number }[]) spec.offset += more;
  const at = Math.ceil(old.length / 16) * 16 + more;
  header.arrays.coordination = { offset: at, dtype: "u4", shape: [pairs.length / 2, 2] };
  const out = new Uint8Array(at + pairs.length * 4);
  out.set(old.subarray(0, 12));
  new DataView(out.buffer).setUint32(8, size + more, true);
  out.fill(32, 12, 12 + size + more);
  out.set(new TextEncoder().encode(JSON.stringify(header)), 12);
  out.set(old.subarray(12 + size), 12 + size + more);
  new Uint32Array(out.buffer, at).set(pairs);
  return out.buffer;
}

test("the bonds of the metals are read apart from the bonds, and absent from a scene without them", () => {
  assert.equal("coordination" in decodeScene(tiny()), false);
  const scene = decodeScene(withCoordination([0, 3, 3, 5]));
  assert.ok(scene.coordination instanceof Uint32Array);
  assert.deepEqual(Array.from(scene.coordination), [0, 3, 3, 5]);
  assert.deepEqual(Array.from(scene.bonds), [0, 1, 0, 2, 4, 5]);
  assert.equal(scene.header.bonds, 3);
  assert.equal(scene.coordination.buffer, scene.positions.buffer); // a view on the buffer, like the others
});

test("the view decodes the names of atoms, residues and chains", () => {
  const scene = decodeScene(tiny());
  assert.equal(scene.header.version, 2);
  assert.deepEqual(scene.header.names, { atoms: ["O", "H1", "H2", "Na+", "C1", "CL1"], residues: ["WAT", "Na+", "LIG"],
    chains: [""] });
  assert.ok(scene.atomNames instanceof Uint16Array);
  assert.ok(scene.residueNames instanceof Uint16Array);
  assert.ok(scene.residueChains instanceof Uint16Array);
  assert.ok(scene.residueNumbers instanceof Int32Array);
  assert.deepEqual(Array.from(scene.atomNames), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(Array.from(scene.residueNames), [0, 1, 2]);
  assert.deepEqual(Array.from(scene.residueChains), [0, 0, 0]);
  assert.deepEqual(Array.from(scene.residueNumbers), [1, 2, 3]);
  // Views on the buffer, like the other arrays.
  assert.equal(scene.atomNames.buffer, scene.positions.buffer);
  assert.equal(scene.residueNumbers.buffer, scene.positions.buffer);
});

test("index arrays are read as u2 or u4, by their dtype, and any other dtype is refused", () => {
  // tiny's chain indices are three u2 zeros followed by zero padding: read as u4 they are still zeros.
  const wide = decodeScene(withDtype("residue_chains", "u4"));
  assert.ok(wide.residueChains instanceof Uint32Array);
  assert.deepEqual(Array.from(wide.residueChains), [0, 0, 0]);
  assert.equal(atomInfo(wide, 0).chain, "");
  assert.throws(() => decodeScene(withDtype("atom_names", "i2")), /scene array atom_names is i2, expected u2 or u4/);
  assert.throws(() => decodeScene(withDtype("residue_names", "u1")), /scene array residue_names is u1, expected u2 or u4/);
});

test("an atom's names and label: [chain:]residue number · atom", () => {
  const scene = decodeScene(tiny());
  assert.deepEqual(atomInfo(scene, 0), { atom: "O", residue: "WAT", number: 1, chain: "" });
  assert.deepEqual(atomInfo(scene, 3), { atom: "Na+", residue: "Na+", number: 2, chain: "" });
  assert.deepEqual(atomInfo(scene, 5), { atom: "CL1", residue: "LIG", number: 3, chain: "" });
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => atomLabel(scene, i)),
    ["WAT 1 · O", "WAT 1 · H1", "WAT 1 · H2", "Na+ 2 · Na+", "LIG 3 · C1", "LIG 3 · CL1"]);
  assert.equal(atomLabel(scene, 2), "WAT 1 · H2");
  // With a chain, the label starts with it.
  scene.header.names.chains = ["A"];
  scene.header.names.residues[2] = "CYS";
  scene.header.names.atoms[5] = "SG";
  scene.residueNumbers[2] = 145;
  assert.deepEqual(atomInfo(scene, 5), { atom: "SG", residue: "CYS", number: 145, chain: "A" });
  assert.equal(atomLabel(scene, 5), "A:CYS 145 · SG");
  assert.equal(atomLabel(scene, 0), "A:WAT 1 · O");
});

/** tiny.vtrl with its one chain named. */
function chained(chain: string) {
  const scene = decodeScene(tiny());
  scene.header.names.chains = [chain];
  return scene;
}

test("with no objects or one, an atom's label has no object name", () => {
  const none = decodeScene(tiny());
  assert.equal(none.header.objects, undefined);
  assert.deepEqual([0, 3, 5].map((i) => atomLabel(none, i)), ["WAT 1 · O", "Na+ 2 · Na+", "LIG 3 · CL1"]);
  none.header.objects = [];
  assert.deepEqual([0, 3, 5].map((i) => atomLabel(none, i)), ["WAT 1 · O", "Na+ 2 · Na+", "LIG 3 · CL1"]);
  const one = nameObject(chained("A"), "cage");
  assert.deepEqual([0, 3, 5].map((i) => atomLabel(one, i)), ["A:WAT 1 · O", "A:Na+ 2 · Na+", "A:LIG 3 · CL1"]);
  const composed = composeScenes([{ name: "cage", scene: decodeScene(tiny()) }]);
  assert.deepEqual([0, 5].map((i) => atomLabel(composed, i)), ["WAT 1 · O", "LIG 3 · CL1"]);
});

test("with two objects, an atom's label starts with its object's name and a slash", () => {
  const scene = composeScenes([{ name: "cage", scene: decodeScene(tiny()) }, { name: "membrane", scene: chained("A") }]);
  assert.equal(scene.header.objects?.length, 2);
  // The first and last atoms of each object; the cage's atoms have no chain.
  assert.deepEqual([0, 5, 6, 11].map((i) => atomLabel(scene, i)),
    ["cage/WAT 1 · O", "cage/LIG 3 · CL1", "membrane/A:WAT 1 · O", "membrane/A:LIG 3 · CL1"]);
  assert.equal(atomLabel(scene, 3), "cage/Na+ 2 · Na+");
  assert.equal(atomLabel(scene, 9), "membrane/A:Na+ 2 · Na+");
});

test("with three objects, each atom's label names its own object", () => {
  const scene = composeScenes([{ name: "a", scene: chained("A") }, { name: "b", scene: decodeScene(tiny()) },
    { name: "c", scene: chained("C") }]);
  assert.deepEqual([0, 5, 6, 11, 12, 17].map((i) => atomLabel(scene, i)),
    ["a/A:WAT 1 · O", "a/A:LIG 3 · CL1", "b/WAT 1 · O", "b/LIG 3 · CL1", "c/C:WAT 1 · O", "c/C:LIG 3 · CL1"]);
  assert.equal(atomLabel(scene, 8), "b/WAT 1 · H2");
});

test("styles hide water and ions by default and frame what is left", () => {
  const scene = decodeScene(tiny());
  const built = build(scene, { ...DEFAULT_STYLE, representation: "spacefill" });
  const radius = (i: number) => built.atoms[i * 4 + 3];
  assert.deepEqual([0, 1, 2, 3].map(radius), [0, 0, 0, 0]);
  assert.ok(radius(4) > 1.5 && radius(5) > 1.5); // space-filling C and Cl
  // Bounds cover the visible atoms as drawn: the ligand along x, with its radii.
  assert.ok(Math.abs(built.bounds[0][0] - (-4.77 - radius(5))) < 1e-5);
  assert.ok(Math.abs(built.bounds[1][0] - (-3 + radius(4))) < 1e-5);

  const all = build(scene, { ...DEFAULT_STYLE, showWater: true, showIons: true, representation: "ballstick" });
  assert.ok([0, 1, 2, 3].every((i) => all.atoms[i * 4 + 3] > 0 && all.atoms[i * 4 + 3] < 0.7)); // balls are 0.28 of the vdW radius (Na: 0.64);
  assert.equal(all.bondRadius, 0.16);
  // Carbon takes its molecule's colour; other elements keep theirs.
  const byCategory = build(scene, { ...DEFAULT_STYLE, color: "category" });
  assert.equal(byCategory.colors[4], byCategory.colors[5]);
  assert.notEqual(built.colors[4], built.colors[5]);
});
