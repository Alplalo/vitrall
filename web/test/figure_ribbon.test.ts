// How solid the ribbon of a figure is (session/figure_ribbon.ts): the bands about the ligand, what is in the way, and the last
// lines, of the residues there and of the steps beside them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { selectAtoms } from "../src/core/select.ts";
import { bandLines, faintOf, lastLines, ribbonText } from "../src/session/figure_ribbon.ts";
import { type Residue, sceneOf } from "./small_scene.ts";

/** Twelve residues of a protein, 1 to 8 in chain A and 9 to 12 in chain B, 4 Å from one another. */
const scene = sceneOf(Array.from({ length: 12 }, (_, k): Residue => ["GLY", k + 1, "protein", ["CA", "C", k * 4, 0]]), [], [],
  Array.from({ length: 12 }, (_, k) => (k < 8 ? "A" : "B")));
const every = new Uint8Array(12).fill(1), none = new Uint8Array(12);
/** Those of these numbers, 1 each. */
const of = (...numbers: number[]): Uint8Array => none.map((_, r) => (numbers.includes(r + 1) ? 1 : 0));

/** The last lines, with these residues there, these in the way, and what each covers, all by their numbers. */
const last = (there: number[], faint: number[], covers: [number, number][] = [], ribbons: Uint8Array = every) =>
  lastLines(scene, { there: new Set(there.map((k) => k - 1)), ribbons, faint: of(...faint), covers: new Map(covers.map(([k, share]) => [k - 1, share])) });

test("the bands: 80 % within 6 Å of the ligand, 65 within 10, 45 within 14, 25 beyond, by whole residues", () => {
  const lines = bandLines("resi 1 and chain A");
  assert.deepEqual(lines, ["opacity 25, protein or nucleic, cartoon",
    "opacity 45, (protein or nucleic) and byres within 14 of (resi 1 and chain A), cartoon",
    "opacity 65, (protein or nucleic) and byres within 10 of (resi 1 and chain A), cartoon",
    "opacity 80, (protein or nucleic) and byres within 6 of (resi 1 and chain A), cartoon"]);
  const solid = new Array<number>(12).fill(0); // the last line of a residue is the one that counts
  for (const line of lines) {
    const [, percent, text] = /^opacity (\d+), (.*), cartoon$/.exec(line)!;
    selectAtoms(scene, text).forEach((v, i) => { if (v) solid[i] = Number(percent); });
  }
  assert.deepEqual(solid, [80, 80, 65, 45, 25, 25, 25, 25, 25, 25, 25, 25]);
});

test("in the way: what covers and two residues each side in its chain, by words that name those alone", () => {
  const faint = faintOf(scene, [{ what: 6, share: 0.2 }, { what: -1, share: 0.1 }], every, none)!;
  assert.deepEqual(faint, of(5, 6, 7, 8));
  assert.equal(ribbonText(scene, faint), "chain A and resi 5-8");
  assert.equal(faintOf(scene, [{ what: 6, share: 0.2 }], every, faint), null);
  const more = faintOf(scene, [{ what: 11, share: 0.1 }], every, faint)!;
  assert.equal(ribbonText(scene, more), "(chain A and resi 5-8) or (chain B and resi 10-12)");
  assert.equal(faintOf(scene, [{ what: 6, share: 1 }], none, none), null); // no ribbon there
});

test("a residue there is solid, covering less than 2 % of what is to be seen; 2 % or more, it is not", () => {
  assert.deepEqual(last([3], []), ["opacity 95, chain A and resi 3, cartoon"]);
  assert.deepEqual(last([3], [], [[3, 0.0199]]), ["opacity 95, chain A and resi 3, cartoon"]);
  assert.deepEqual(last([3], [], [[3, 0.02]]), ["opacity 40, chain A and resi 3, cartoon"]);
  assert.deepEqual(last([3, 6], [3, 6], [[6, 0.1]]), ["opacity 40, chain A and resi 6, cartoon", "opacity 95, chain A and resi 3, cartoon"]);
  assert.deepEqual(last([3, 6], [], [], of(6)), ["opacity 95, chain A and resi 6, cartoon"]); // 3 has no ribbon
  assert.deepEqual(last([], []), []);
});

test("in the way: 12, but covering little next to a residue there 60, and two away 35", () => {
  const held = "opacity 95, chain A and resi 3, cartoon";
  assert.deepEqual(last([3], [4, 5, 6]), ["opacity 12, chain A and resi 6, cartoon", "opacity 35, chain A and resi 5, cartoon",
    "opacity 60, chain A and resi 4, cartoon", held]);
  assert.deepEqual(last([3], [1, 2], [[1, 0.019], [2, 0.019]]), ["opacity 35, chain A and resi 1, cartoon", "opacity 60, chain A and resi 2, cartoon", held]);
  assert.deepEqual(last([3], [1, 2], [[1, 0.02], [2, 0.02]]), ["opacity 12, chain A and resi 1-2, cartoon", held]);
  // Between two of them, by the nearer; one that is not in the way keeps its band.
  assert.deepEqual(last([3, 6], [4]).slice(0, 1), ["opacity 60, chain A and resi 4, cartoon"]);
  assert.deepEqual(last([3], [6]), ["opacity 12, chain A and resi 6, cartoon", held]);
});

test("the steps end with the chain: the first of the next is beside none of this one", () => {
  assert.deepEqual(last([8], [7, 9, 10]), ["opacity 12, chain B and resi 9-10, cartoon", "opacity 60, chain A and resi 7, cartoon",
    "opacity 95, chain A and resi 8, cartoon"]);
  assert.deepEqual(last([1], [2]), ["opacity 60, chain A and resi 2, cartoon", "opacity 95, chain A and resi 1, cartoon"]);
});
