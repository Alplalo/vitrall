import assert from "node:assert/strict";
import { test } from "node:test";
import type { Scene } from "../src/core/scene.ts";
import { type Cell, cellVectors, homeOf, isPeriodic, moleculesOf, type Point, wrapped } from "../src/core/wrap.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8, P: 15 };

/** A molecule: its category, and its atoms' names and places, each bonded to the one before it. */
interface Made { kind: string; atoms: [string, Point][] }

/** A scene of these molecules; an atom's element is its name's first letter's, or `elements`' for that name. */
function sceneOf(made: readonly Made[], extra: { coordination?: number[]; elements?: Record<string, number> } = {}): Scene {
  const atoms = made.flatMap((m) => m.atoms.map(([name, at]) => ({ name, at, kind: m.kind })));
  const names = [...new Set(atoms.map((a) => a.name))], bonds: number[] = [];
  let at = 0;
  for (const m of made) {
    for (let k = 1; k < m.atoms.length; k++) bonds.push(at + k - 1, at + k);
    at += m.atoms.length;
  }
  return {
    header: { atoms: atoms.length, categories: CATEGORIES, names: { atoms: names, residues: ["X"], chains: [""] } },
    positions: new Float32Array(atoms.flatMap((a) => a.at)),
    elements: Uint8Array.from(atoms, (a) => extra.elements?.[a.name] ?? ELEMENTS[a.name[0]]),
    categories: Uint8Array.from(atoms, (a) => CATEGORIES.indexOf(a.kind)),
    bonds: new Uint32Array(bonds),
    ...(extra.coordination ? { coordination: new Uint32Array(extra.coordination) } : {}),
    atomNames: Uint16Array.from(atoms, (a) => names.indexOf(a.name)),
  } as unknown as Scene;
}

const line = (n: number, start: Point, step: Point, name = "CA"): [string, Point][] =>
  Array.from({ length: n }, (_, k) => [name, [0, 1, 2].map((d) => start[d] + k * step[d]) as Point]);
const chain = (n: number, start: Point, step: Point): Made => ({ kind: "protein", atoms: line(n, start, step) });
const water = (at: Point): Made => ({ kind: "water",
  atoms: [["O", at], ["H1", [at[0] + 0.96, at[1], at[2]]], ["H2", [at[0] - 0.24, at[1] + 0.93, at[2]]]] });

/** Numbers from 0 to 1, always the same. */
function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** i, j and k times the cell's edges. */
function steps(cell: Cell, i: number, j: number, k: number): Point {
  const e = cellVectors(cell);
  return [0, 1, 2].map((d) => i * e[0][d] + j * e[1][d] + k * e[2][d]) as Point;
}

/** The scene's positions with each molecule moved by some of the cell's edges, `by` saying how many. */
function apart(scene: Scene, cell: Cell, by: (m: number) => Point): Float32Array {
  const { atoms, starts, count } = moleculesOf(scene), out = scene.positions.slice();
  for (let m = 0; m < count; m++) {
    const shift = steps(cell, ...by(m));
    for (let k = starts[m]; k < starts[m + 1]; k++) for (let d = 0; d < 3; d++) out[3 * atoms[k] + d] += shift[d];
  }
  return out;
}

function assertNear(a: ArrayLike<number>, b: ArrayLike<number>, what: string, tolerance = 2e-3): void {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < tolerance, `${what}: ${i}: ${a[i]}, not ${b[i]}`);
}

const BOX: Cell = [86, 88, 90, 90, 90, 90];
const CELLS: Record<string, Cell> = { box: [40, 45, 50, 90, 90, 90], hexagonal: [40, 40, 60, 90, 90, 120],
  octahedron: [50, 50, 50, 109.471219, 109.471219, 109.471219], triclinic: [30, 40, 50, 60, 50, 70],
  sheared: [20, 60, 60, 90, 90, 25] };

test("the molecules: what bonds and coordination join, each by its kind, the largest first", () => {
  const scene = sceneOf([water([0, 0, 0]), chain(3, [0, 0, 0], [3, 0, 0]), { kind: "ligand", atoms: [["C1", [0, 0, 0]]] },
    chain(5, [0, 9, 0], [3, 0, 0]), { kind: "lipid", atoms: line(4, [0, 0, 9], [1, 0, 0], "C2") },
    { kind: "ion", atoms: [["Na", [1, 1, 1]]] }, { kind: "other", atoms: line(2, [5, 5, 5], [1, 0, 0], "C3") }]);
  const m = moleculesOf(scene);
  assert.equal(m.count, 7);
  assert.deepEqual([m.chains, m.bound, m.solvent], [[3, 1], [6, 2, 5], [0, 4]]);
  assert.deepEqual([...m.atoms.subarray(m.starts[3], m.starts[4])], [7, 8, 9, 10, 11]);
  // The ion holds the small chain and the ligand: all three are one chain.
  const held = moleculesOf({ ...scene, coordination: new Uint32Array([16, 6, 3, 16]) });
  assert.deepEqual([held.count, held.chains, held.bound], [5, [1, 2], [4]]);
});

test("a molecule goes by its guide atoms: CA and P of a chain, a water's oxygen, else the heavy ones, else all", () => {
  const scene = sceneOf([
    { kind: "protein", atoms: [["N", [0, 0, 0]], ["CA", [1, 0, 0]], ["C", [2, 0, 0]]] },
    { kind: "nucleic", atoms: [["P", [0, 0, 0]], ["O", [1, 0, 0]]] },
    { kind: "protein", atoms: [["N", [0, 0, 0]], ["H", [1, 0, 0]]] },
    water([0, 0, 0]),
    { kind: "ligand", atoms: [["C1", [0, 0, 0]], ["H", [1, 0, 0]], ["O", [1, 0, 0]]] },
    { kind: "ligand", atoms: [["H1", [0, 0, 0]], ["H2", [1, 0, 0]]] }]);
  const { guides, guideStarts, count } = moleculesOf(scene);
  const of = Array.from({ length: count }, (_, m) => [...guides.subarray(guideStarts[m], guideStarts[m + 1])]);
  assert.deepEqual(of, [[1], [3], [5], [7], [10, 12], [13, 14]]);
  // A calcium is named CA too, and guides no chain.
  const calcium = moleculesOf(sceneOf([{ kind: "protein", atoms: [["N", [0, 0, 0]], ["CA", [2, 0, 0]]] }],
    { elements: { CA: 20 } }));
  assert.deepEqual([...calcium.guides], [0, 1]);
});

test("each water goes to the nearest of all its images, whole, by the cell's edges, in cells of any angles", () => {
  for (const [name, cell] of Object.entries(CELLS)) {
    const next = random(7), at = (): Point => [600 * next() - 300, 600 * next() - 300, 600 * next() - 300];
    const scene = sceneOf([chain(3, [1, 2, 3], [3, 0, 0]), ...Array.from({ length: 300 }, () => water(at()))]);
    const got = wrapped(scene.positions, cell, moleculesOf(scene), null)!;
    assertNear(got.centre, [4, 2, 3], `${name}: the centre`);
    const e = cellVectors(cell), out = got.positions;
    for (let i = 3; i < scene.elements.length; i += 3) {
      const moved = [0, 1, 2].map((d) => out[3 * i + d] - scene.positions[3 * i + d]);
      for (const h of [i + 1, i + 2]) {
        assertNear([0, 1, 2].map((d) => out[3 * h + d] - scene.positions[3 * h + d]), moved, `${name}: a water is whole`);
      }
      // Along c, then b, then a, as the edges lie: each a whole number of them.
      const k = Math.round(moved[2] / e[2][2]), j = Math.round((moved[1] - k * e[2][1]) / e[1][1]);
      const a = Math.round((moved[0] - k * e[2][0] - j * e[1][0]) / e[0][0]);
      assertNear(moved, steps(cell, a, j, k), `${name}: by the cell's edges`);
      const far = [0, 1, 2].map((d) => out[3 * i + d] - got.centre[d]), here = Math.hypot(...far);
      for (let p = -4; p <= 4; p++) for (let q = -3; q <= 3; q++) for (let r = -3; r <= 3; r++) {
        const s = steps(cell, p, q, r);
        assert.ok(Math.hypot(far[0] + s[0], far[1] + s[1], far[2] + s[2]) > here - 2e-3, `${name}: a nearer image`);
      }
    }
  }
});

/** The system middles alone get wrong: a chain that goes away from the end of another, a ligand and an ion at its end. */
function dimer(): Scene {
  const end: Point = [60, 32, 12.6];
  return sceneOf([chain(21, [-26, 0, 0], [2.6, 0, 0]), chain(17, [32, 4, 3], [1.75, 1.75, 0.6]),
    { kind: "ligand", atoms: line(8, [end[0] + 5, end[1] + 2, end[2]], [0, 0.5, 1.2], "C1") },
    { kind: "ion", atoms: [["Mg", [end[0] + 1.5, end[1] - 4, end[2] + 2]]] }, water([10, 20, 5])],
  { elements: { Mg: 12 } });
}

test("a dimer of long chains, and what is bound at its far end, come back by their contacts, not by their middles", () => {
  const scene = dimer(), molecules = moleculesOf(scene);
  for (const cell of [BOX, [100, 100, 100, 109.471219, 109.471219, 109.471219], [92, 92, 96, 90, 90, 60]]) {
    const next = random(11), some = () => Math.round(6 * next()) - 3;
    for (let round = 0; round < 10; round++) {
      const read = apart(scene, cell, (m) => (m === 0 ? [0, 0, 0] : [some(), some(), some()]));
      const got = wrapped(read, cell, molecules, null)!;
      // Chains, ligand and ion: the water has an image as near to the centre of its own.
      assertNear(got.positions.subarray(0, 3 * 47), scene.positions.subarray(0, 3 * 47), `the complex, ${cell}`, 5e-3);
    }
  }
  // The ligand is nearer to the middle of the chains at another image.
  const centre = wrapped(scene.positions, BOX, molecules, null)!.centre;
  assert.ok(65 - centre[0] > BOX[0] / 2, `the centre at ${centre}`);
});

test("contacts are counted over the images: across a face, and in a cell narrower than their reach", () => {
  // Two residues 4 Å apart through the face at x = 0: they are brought side by side, whatever the way round.
  const scene = sceneOf([chain(3, [2, 5, 5], [0, 3, 0]), chain(2, [-2, 5, 5], [0, 3, 0])]);
  const read = apart(scene, [60, 60, 60, 90, 90, 90], (m) => [m, 0, 0]);
  assert.equal(read[9], 58);
  assertNear(wrapped(read, [60, 60, 60, 90, 90, 90], moleculesOf(scene), null)!.positions, scene.positions, "a face");
  // 8 Å across: atoms touch at several images, and the nearest pairs weigh the most.
  const narrow: Cell = [8, 60, 60, 90, 90, 90];
  const thin = apart(scene, narrow, (m) => [5 * m, 0, 0]);
  const x = wrapped(thin, narrow, moleculesOf(scene), null)!.positions[9];
  assert.ok(Math.abs(x + 2) < 1e-3 || Math.abs(x - 6) < 1e-3, `at ${x}`); // 4 Å away on either side
});

test("what touches nothing goes to the image nearest to the centre: a chain far apart, a free ion", () => {
  const cell: Cell = [100, 100, 100, 90, 90, 90];
  const scene = sceneOf([chain(5, [0, 0, 0], [3, 0, 0]), chain(3, [0, 40, 0], [3, 0, 0]),
    { kind: "ion", atoms: [["Na", [-30, 0, 30]]] }]);
  const read = apart(scene, cell, (m) => [-2 * m, 3 * m, m]);
  const got = wrapped(read, cell, moleculesOf(scene), null)!;
  assertNear(got.positions, scene.positions, "far apart");
  assertNear(got.centre, [(5 * 6 + 3 * 3) / 8, 15, 0], "the middle of the guide atoms of both chains");
});

test("a ligand away from the protein is among what the next ones touch: its ion stays by it across a face", () => {
  const cell: Cell = [60, 60, 60, 90, 90, 90];
  const scene = sceneOf([chain(3, [-3, 0, 0], [3, 0, 0]), { kind: "ion", atoms: [["Na", [31.4, 0, 0]]] },
    { kind: "ligand", atoms: [["C1", [26.4, 0, 0]], ["C2", [27.7, 0, 0]], ["O", [29, 0, 0]]] }]);
  // The ion, alone, would be nearer to the centre at x = -28.6.
  for (const by of [-1, 0, 2]) {
    const read = apart(scene, cell, (m) => (m === 1 ? [by, 0, 0] : [0, m, -m]));
    assertNear(wrapped(read, cell, moleculesOf(scene), null)!.positions, scene.positions, `the ion ${by} cells away`);
  }
  // Two free ions touching across the face stay together too; a water beside them goes to the centre's side.
  const ions = sceneOf([chain(3, [-3, 0, 0], [3, 0, 0]), { kind: "ion", atoms: [["Na", [29, 0, 0]]] },
    { kind: "ion", atoms: [["Cl", [32, 0, 0]]] }, water([-29, 0, 0])]);
  const read = apart(ions, cell, (m) => [m === 0 ? 0 : -m, 0, 0]);
  assertNear(wrapped(read, cell, moleculesOf(ions), null)!.positions, ions.positions, "two ions and a water");
});

test("the largest chain stays without a home, and goes to its image nearest to one", () => {
  const cell: Cell = [50, 50, 50, 90, 90, 90], scene = sceneOf([chain(4, [10, 10, 10], [2, 0, 0]), water([12, 14, 10])]);
  const molecules = moleculesOf(scene), home = homeOf(scene.positions, molecules)!;
  assertNear(home, [13, 10, 10], "the home");
  const read = apart(scene, cell, (m) => [1, -1, m]);
  assertNear(wrapped(read, cell, molecules, null)!.centre, [63, -40, 10], "without a home");
  const got = wrapped(read, cell, molecules, home)!;
  assertNear(got.centre, home, "with one");
  assertNear(got.positions, scene.positions, "all around it");
  assert.equal(read[0], 60); // the frame given is not written
});

test("without chains the largest molecule that is no water or lipid is the one; with none, the cell's middle", () => {
  const cell: Cell = [30, 30, 30, 90, 90, 90];
  const drug = sceneOf([water([4, 4, 4]), { kind: "ion", atoms: [["Na", [0, 0, 0]]] },
    { kind: "ligand", atoms: line(6, [0, 0, 0], [1, 0, 0], "C1") }, { kind: "lipid", atoms: line(9, [0, 5, 0], [1, 0, 0], "C2") }]);
  const m = moleculesOf(drug);
  assert.deepEqual([m.chains, m.bound], [[2], [1]]);
  assertNear(wrapped(apart(drug, cell, (k) => (k === 2 ? [0, 0, 0] : [k + 1, 2, -k])), cell, m, null)!.positions,
    drug.positions, "around the ligand");
  const bath = sceneOf([water([4, 4, 4]), water([20, 28, 2])]), none = moleculesOf(bath);
  assert.deepEqual([none.chains, homeOf(bath.positions, none)], [[], null]);
  const got = wrapped(apart(bath, cell, (k) => [k + 1, -2, 0]), cell, none, null)!;
  assertNear(got.centre, [15, 15, 15], "the middle of the cell");
  assertNear(got.positions, bath.positions, "in the cell from the origin");
});

test("a molecule in place keeps its very numbers", () => {
  const scene = dimer(), read = scene.positions.map((v) => v + 0.1234567);
  const got = wrapped(read, BOX, moleculesOf(scene), homeOf(read, moleculesOf(scene)))!;
  assert.deepEqual(got.positions, read);
  assert.notEqual(got.positions, read);
});

test("a frame without a cell is not wrapped: none, a value that is no number, a length of 0, a flat one", () => {
  const scene = dimer(), molecules = moleculesOf(scene);
  for (const cell of [null, [80, NaN, 80, 90, 90, 90], [0, 0, 0, 90, 90, 90], [80, 80, 80, 90, 90, 0],
    [80, 80, 80, 30, 30, 90], [80, 80]]) {
    assert.equal(wrapped(scene.positions, cell, molecules, null), null);
    assert.equal(isPeriodic(cell), false);
  }
  assert.equal(isPeriodic(BOX), true);
});
