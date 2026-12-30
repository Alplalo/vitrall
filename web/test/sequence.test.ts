// The table of the sequence (core/sequence.ts) and the lines it sends (session/sequence_lines.ts), on residues made here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chainsOf } from "../src/core/matching.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import { between, cellAt, EMPTY, MISSING, placeOf, ruled, type Sequence, sequenceOf } from "../src/core/sequence.ts";
import { pressedLine, residuesText } from "../src/session/sequence_lines.ts";
import { type Made, run, sceneOf } from "./made_residues.ts";

/** The rows as text: a letter for each residue, `.` for one missing, a space for nothing. */
const written = (s: Sequence) => s.rows.map(({ name, cells }) => `${name}:${Array.from(cells, (r) => (r === EMPTY ? " "
  : r === MISSING ? "." : s.letters[r])).join("")}`);

test("a row for each chain, the same number in the same column; one without a letter of its own is an X", () => {
  const s = sequenceOf(sceneOf([...run("A", 3, 8), ...run("B", 1, 6, { name: "ALA" }), { name: "MSE", letter: "B", number: 7, follows: true },
    { name: "NME", letter: "B", number: 8, follows: true }]));
  assert.deepEqual(written(s), ["A:  GGGGGG", "B:AAAAAAMX"]);
  assert.deepEqual([...s.bands[0]], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(s.width, 8);
});

test("a chain of residues without a letter of their own is one still, beside a single other, which keeps its name", () => {
  const unknown = { name: "UNK" };
  assert.deepEqual(written(sequenceOf(sceneOf([...run("A", 1, 5), ...run("B", 6, 10, unknown)]))), ["A:GGGGG", "B:XXXXX"]);
  // The other's pieces are told apart, and called, as they are without it.
  const pieces = [...run("A", 1, 3), ...run("A", 1, 3)];
  assert.deepEqual(written(sequenceOf(sceneOf(pieces))), ["1:GGG", "2:GGG"]);
  assert.deepEqual(written(sequenceOf(sceneOf([...pieces, ...run("B", 1, 3, unknown)]))), ["1:GGG", "2:GGG", "B:XXX"]);
});

/** The chains that superpose tells apart, as `written` writes them. */
const superposed = (scene: Scene) => chainsOf(scene, new Uint8Array(scene.header.atoms).fill(1)).map((c) => `${c.name}:${c.letters}`);

test("the chains are superpose's, a cap in the one it is bonded to, or beside", () => {
  /** ACE, four glycines and NME, numbered from there on. */
  const capped = (letter: string, from: number, away = 0): Made[] => run(letter, from, from + 5)
    .map((r, k) => ({ ...r, away, name: k === 0 ? "ACE" : k === 5 ? "NME" : r.name }));
  for (const letter of ["", "Q"]) {
    const apart = sceneOf([...capped(letter, 1), ...capped(letter, 7, 60)]);
    assert.deepEqual(superposed(apart), ["1:GGGG", "2:GGGG"]);
    assert.deepEqual(written(sequenceOf(apart)), ["1:XGGGGX", "2:XGGGGX"]);
    // The caps without their bonds: each still with the glycines it is beside.
    const loose = [...capped(letter, 1), ...capped(letter, 7, 60)].map((r) => (r.name === "NME" ? { ...r, follows: false } : r));
    for (const k of [1, 7]) loose[k].follows = false;
    assert.deepEqual(written(sequenceOf(sceneOf(loose))), ["1:XGGGGX", "2:XGGGGX"]);
  }
  // Near, superpose has them as one chain, and so is the row.
  const near = sceneOf([...capped("", 1), ...capped("", 7)]);
  assert.deepEqual([superposed(near), written(sequenceOf(near))], [["1:GGGGGGGG"], ["1:XGGGGXXGGGGX"]]);
});

test("residues without a letter neither join nor rename superpose's chains", () => {
  const unknown = { name: "UNK" };
  // A bridge of them, bonded at both ends, over more than the 25 Å at which superpose parts the chains.
  const bridge = [...run("", 1, 3), ...run("", 4, 12, { ...unknown, follows: true }), ...run("", 13, 15, { follows: true })];
  assert.deepEqual(superposed(sceneOf(bridge)), ["1:GGG", "2:GGG"]);
  assert.deepEqual(written(sequenceOf(sceneOf(bridge))), ["1:GGGXXXXXXXXX", "2:GGG"]);
  // A chain of them between two, far from both: the two are called 1 and 2 as there, it after them.
  const among = [...run("", 1, 3), ...run("", 4, 6, { ...unknown, away: 100 }), ...run("", 7, 9, { away: 200 })];
  assert.deepEqual(superposed(sceneOf(among)), ["1:GGG", "2:GGG"]);
  assert.deepEqual(written(sequenceOf(sceneOf(among))), ["1:GGG", "3:XXX", "2:GGG"]);
});

test("a residue is missing where the chain is broken and the numbers jump, not where they only jump", () => {
  assert.deepEqual(written(sequenceOf(sceneOf([...run("A", 1, 4), ...run("A", 8, 10)]))), ["A:GGGG...GGG"]);
  const joined = [...run("A", 1, 4), ...run("A", 8, 10)];
  joined[4].follows = true;
  assert.deepEqual(written(sequenceOf(sceneOf(joined))), ["A:GGGGGGG"]);
});

test("a long run that no row has is cut to 12 columns; one that another chain fills is whole", () => {
  const [row] = written(sequenceOf(sceneOf([...run("A", 1, 4), ...run("A", 40, 43)])));
  assert.equal(row, `A:GGGG${".".repeat(12)}GGGG`);
  const two = written(sequenceOf(sceneOf([...run("A", 1, 4), ...run("A", 40, 43), ...run("B", 1, 43)])));
  assert.equal(two[0], `A:GGGG${".".repeat(35)}GGGG`);
});

test("a number that goes on with letters has a column for each, in the file's order", () => {
  const scene = sceneOf([...run("A", 183, 183), { name: "ALA", letter: "A", number: 184, code: "A", follows: true },
    { name: "SER", letter: "A", number: 184, follows: true }, ...run("A", 185, 186, { follows: true })]);
  const s = sequenceOf(scene);
  assert.deepEqual(written(s), ["A:GASGG"]);
  assert.deepEqual([...s.bands[0]], [183, 184, 184, 185, 186]);
  assert.equal(residuesText(scene, [1]), "chain A and resi 184A");
});

test("chains whose numbers go on from one to the next are in bands of their own, each from the left", () => {
  const s = sequenceOf(sceneOf([...run("A", 1, 10), ...run("B", 11, 20), ...run("C", 2, 9)]));
  assert.deepEqual(s.rows.map((r) => [r.name, r.band]), [["A", 0], ["C", 0], ["B", 1]]);
  assert.deepEqual(s.bands.map((b) => b[0]), [1, 11]);
});

test("the ligands go after their chain's residues, and those of no chain in a row at the end", () => {
  const s = sequenceOf(sceneOf([...run("A", 1, 5), { name: "HEM", letter: "A", number: 142 }, { name: "BEN", letter: "A", number: 143 },
    { name: "BEN", letter: "Z", number: 1 }]));
  const [a, z] = s.rows;
  assert.deepEqual(a.ligands.map((l) => l.words), ["HEM 142", "BEN 143"]);
  assert.ok(a.ligands[0].column > 4 && a.ligands[1].column >= a.ligands[0].column + a.ligands[0].width);
  assert.deepEqual([z.kind, z.name, z.ligands.map((l) => l.residue)], [null, "Z", [7]]);
  assert.equal(cellAt(a, a.ligands[1].column + 1), 6);
  assert.deepEqual([cellAt(a, -1), cellAt(a, 5), cellAt(a, 900)], [EMPTY, EMPTY, EMPTY]);
});

test("objects have rows of their own, in the order they are, but those not shown", () => {
  const scene = sceneOf([...run("A", 1, 5), ...run("A", 1, 5, { object: 1 })], ["one", "two"]);
  assert.deepEqual(sequenceOf(scene).rows.map((r) => r.object), [0, 1]);
  assert.deepEqual(sequenceOf(scene, (k) => k === 1).rows.map((r) => r.object), [1]);
  assert.equal(residuesText(scene, [6, 7]), "object two and chain A and resi 2-3");
});

test("between two places: in a row what lies from one to the other, in two the same columns of every row", () => {
  const s = sequenceOf(sceneOf([...run("A", 1, 5), ...run("B", 1, 5), ...run("C", 1, 5)]));
  assert.deepEqual(between(s, { row: 0, column: 3 }, { row: 0, column: 1 }), [1, 2, 3]);
  assert.deepEqual(between(s, { row: 2, column: 1 }, { row: 1, column: 2 }), [6, 7, 11, 12]);
  assert.deepEqual(placeOf(s, 12), { row: 2, column: 2 });
  assert.equal(placeOf(s, 99), null);
});

test("no residue is in no place, where a row has nothing or lacks one either", () => {
  const s = sequenceOf(sceneOf([...run("A", 1, 2), ...run("A", 4, 5), ...run("B", 0, 5)]));
  assert.deepEqual(written(s), ["A: GG.GG", "B:GGGGGG"]);
  assert.deepEqual([placeOf(s, EMPTY), placeOf(s, MISSING)], [null, null]);
});

test("the ruler says every tenth number, none too near the one before", () => {
  assert.deepEqual(ruled([8, 9, 10, 11, 20, 21, 22, 23, 30]), [2, 8]);
});

test("the text of a selection takes its residues and no other, by index when words cannot", () => {
  const scene = sceneOf([...run("A", 1, 9), ...run("B", 1, 9), { name: "HEM", letter: "A", number: 5 }, ...run("", 1, 4), ...run("", 1, 4)]);
  for (const [residues, text] of [[[2, 3, 4], "chain A and resi 3-5 and protein"], [[9, 10], "chain B and resi 1-2"],
    [[0, 1, 9, 10], "chain A B and resi 1-2"], [[18], "chain A and resi 5 and ligand"], [[20, 21], null], [[0, 2], null]] as const) {
    const got = residuesText(scene, residues);
    if (text) assert.equal(got, text);
    else assert.match(got, /^index /);
    const mask = selectAtoms(scene, got);
    assert.deepEqual([...new Set(Array.from(mask, (v, i) => (v ? Math.floor(i / 3) : -1)).filter((r) => r >= 0))], [...residues]);
  }
});

test("a chain with its ligands is said in words, though an ion of it is numbered between", () => {
  const scene = sceneOf([...run("A", 1, 5), { name: "ZN", letter: "A", number: 6 }, { name: "BEN", letter: "A", number: 7 }]);
  const text = residuesText(scene, [0, 1, 2, 3, 4, 6]);
  assert.equal(text, "chain A and resi 1-7 and (protein or ligand)");
  assert.deepEqual([...selectAtoms(scene, text)], [...Array(15).fill(1), 0, 0, 0, 1, 1, 1]);
});

test("a press selects, adds or takes away", () => {
  assert.equal(pressedLine("chain A", "select"), "select chain A");
  assert.equal(pressedLine("chain A", "add"), "select selected or (chain A)");
  assert.equal(pressedLine("chain A", "take"), "select selected and not (chain A)");
});
