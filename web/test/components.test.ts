// The records of the ligands' hydrogens (header.components) in the scenes made of others: componentsOf, and where it is used.
import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScenes, subScene } from "../src/core/objects.ts";
import { combineScenes } from "../src/core/poses.ts";
import { componentsOf, type Scene } from "../src/core/scene.ts";

/** One residue of that name, of one oxygen, with those records in its header. */
function one(name: string, x: number, components?: Scene["header"]["components"]): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: name, atoms: 1, bonds: 0, residues: 1, bounds: [[x, 0, 0], [x, 0, 0]],
      box: null, categories: ["ligand"], names: { atoms: ["O"], residues: [name], chains: ["A"] }, arrays: {},
      ...(components && { components }) },
    positions: Float32Array.of(x, 0, 0), elements: Uint8Array.of(8), categories: Uint8Array.of(0), radii: Float32Array.of(1.5),
    residueIndex: Uint32Array.of(0), bonds: new Uint32Array(0), atomNames: new Uint16Array(1), residueNames: new Uint16Array(1),
    residueChains: new Uint16Array(1), residueNumbers: Int32Array.of(1),
  };
}

const GOL = { GOL: { C1: 2, O1: 1 } }, BEN = { BEN: { C: 0, N1: 2 } };

test("the records of every part; none without any; a name whose records differ is left out, whatever comes after", () => {
  assert.deepEqual(componentsOf([one("GOL", 0), one("BEN", 3)]), {});
  assert.deepEqual(componentsOf([one("GOL", 0, GOL), one("ALA", 3), one("BEN", 6, BEN)]), { components: { ...GOL, ...BEN } });
  // The same record, its atoms in another order, is one.
  assert.deepEqual(componentsOf([one("GOL", 0, GOL), one("GOL", 3, { GOL: { O1: 1, C1: 2 } })]), { components: GOL });
  const other = { GOL: { C1: 3, O1: 1 } };
  assert.deepEqual(componentsOf([one("GOL", 0, { ...GOL, ...BEN }), one("GOL", 3, other), one("GOL", 6, GOL)]), { components: BEN });
  assert.deepEqual(componentsOf([one("GOL", 0, GOL), one("GOL", 3, { GOL: { C1: 2 } })]), { components: {} });
});

test("objects shown together, a pose with its receptor and a copy keep them", () => {
  const gol = one("GOL", 0, GOL), ben = one("BEN", 3, BEN);
  const both = composeScenes([{ name: "a", scene: gol }, { name: "b", scene: ben }]);
  assert.deepEqual(both.header.components, { ...GOL, ...BEN });
  const unlike = composeScenes([{ name: "a", scene: gol }, { name: "b", scene: one("GOL", 3, { GOL: { C1: 2, O1: 0 } }) }]);
  assert.deepEqual(unlike.header.components, {}, "not the first's");
  assert.deepEqual(composeScenes([{ name: "a", scene: gol }]).header.components, GOL);
  assert.deepEqual(combineScenes(one("ALA", 0), ben).header.components, BEN);
  assert.equal("components" in combineScenes(one("ALA", 0), one("LIG", 3)).header, false);
  assert.deepEqual(subScene(both, Uint8Array.of(0, 1)).header.components, both.header.components);
});
