// Residues with an insertion code (221A beside 221): decoded, kept by every scene made of others, told apart by the
// selection language, and written with their letter wherever a residue is.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { carryBetween } from "../src/core/carry.ts";
import { onlyInserted } from "../src/core/inserted.ts";
import { residueLabels } from "../src/core/labels.ts";
import { chainsOf } from "../src/core/matching.ts";
import { composeScenes, subScene } from "../src/core/objects.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { combineScenes } from "../src/core/poses.ts";
import { atomLabel, decodeScene, residueNumber, type Scene } from "../src/core/scene.ts";
import { parseSelection, selectAtoms, SelectionError } from "../src/core/select.ts";
import type { EngineEvent } from "../src/net/api.ts";
import { Commands } from "../src/session/commands.ts";
import { eventLine } from "../src/session/interaction_texts.ts";
import { keptText } from "../src/session/kept_text.ts";
import { ligandsOf, residueSaid } from "../src/session/ligands.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import { residueRefusal } from "../src/session/moving.ts";
import { registerOverlapCommands } from "../src/session/overlap_commands.ts";
import { levelExpression, type PickHost, registerPickCommands } from "../src/session/pick_commands.ts";
import { registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { rowText, selectLine } from "../src/ui/interactions_panel.ts";

const CATEGORIES = ["protein", "ligand", "water"];

/** A residue: its name, its number as a file writes it, its chain and its category (protein). */
type Residue = [name: string, number: string, chain?: string, category?: string];

/** A scene of these residues, two atoms each, N and CA, 5 Å apart along x, no bonds. */
function scene(residues: Residue[]): Scene {
  const n = residues.length * 2, table = (k: 0 | 2) => [...new Set(residues.map((r) => r[k] ?? "A"))];
  const names = { atoms: ["N", "CA"], residues: table(0), chains: table(2) };
  const codes = Uint8Array.from(residues, (r) => (/\D$/.test(r[1]) ? r[1].charCodeAt(r[1].length - 1) : 0));
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [5 * n, 0, 0]], box: null, categories: CATEGORIES, names, arrays: {} },
    positions: Float32Array.from({ length: n * 3 }, (_, k) => (k % 3 === 0 ? 5 * (k / 3) : 0)),
    elements: Uint8Array.from({ length: n }, (_, i) => 7 - (i % 2)), radii: new Float32Array(n).fill(1.7),
    categories: Uint8Array.from({ length: n }, (_, i) => CATEGORIES.indexOf(residues[i >> 1][3] ?? "protein")),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => i >> 1), bonds: new Uint32Array(0),
    atomNames: Uint16Array.from({ length: n }, (_, i) => i % 2),
    residueNames: Uint16Array.from(residues, (r) => names.residues.indexOf(r[0])),
    residueChains: Uint16Array.from(residues, (r) => names.chains.indexOf(r[2] ?? "A")),
    residueNumbers: Int32Array.from(residues, (r) => parseInt(r[1], 10)),
    ...(codes.some((code) => code !== 0) ? { insertions: codes } : {}),
  };
}

/** As trypsin's: 221A before 221. Residues 0 to 4, their atoms 0-1, 2-3, 4-5, 6-7, 8-9. */
const tryp = () => scene([["CYS", "220"], ["ALA", "221A"], ["GLN", "221"], ["LYS", "222"], ["BEN", "1B", "A", "ligand"]]);
/** Without any code. */
const plain = () => scene([["GLY", "221", "B"], ["SER", "222", "B"]]);

/** Every residue's number, as written. */
const numbers = (s: Scene) => Array.from({ length: s.header.residues }, (_, r) => residueNumber(s, r));
const picks = (s: Scene, text: string) => Array.from(selectAtoms(s, text)).flatMap((v, i) => (v ? [i] : []));
const bits = (n: number, ...on: number[]) => Uint8Array.from({ length: n }, (_, i) => (on.includes(i) ? 1 : 0));

/** The commands on a session with this scene installed. */
function setUp(s: Scene) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), none = () => undefined;
  session.install(s);
  const host: PickHost = { session, level: "auto" };
  registerSelectionCommands(commands, { session, addRule: none, removeRule: none, resetRules: none, zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerPickCommands(commands, host);
  registerMeasureCommands(commands, { session, draw: none });
  registerOverlapCommands(commands, { session, draw: none, drawnAtoms: (of) => new Float32Array(of.header.atoms * 4).fill(1) });
  const run = (line: string): string => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    return result.text;
  };
  return { session, run };
}

// ---- the scene, and those made of others ----------------------------------------------------------------------------

/** tests/data/tiny.vtrl, of three residues, with the array `insertions` after the others, as scene.py writes it. */
function tiny(codes: number[] | null): ArrayBuffer {
  const old = new Uint8Array(readFileSync(new URL("../../tests/data/tiny.vtrl", import.meta.url)));
  if (!codes) return old.buffer;
  const more = 256, size = new DataView(old.buffer).getUint32(8, true); // the header's room for the new array's place
  const header = JSON.parse(new TextDecoder().decode(old.subarray(12, 12 + size)));
  for (const spec of Object.values(header.arrays) as { offset: number }[]) spec.offset += more;
  const at = Math.ceil(old.length / 16) * 16 + more, out = new Uint8Array(at + codes.length);
  header.arrays.insertions = { offset: at, dtype: "u1", shape: [codes.length] };
  out.set(old.subarray(0, 12));
  new DataView(out.buffer).setUint32(8, size + more, true);
  out.fill(32, 12, 12 + size + more);
  out.set(new TextEncoder().encode(JSON.stringify(header)), 12);
  out.set(old.subarray(12 + size), 12 + size + more);
  out.set(codes, at);
  return out.buffer;
}

test("the codes are read when the scene has them, and written after the number", () => {
  assert.equal("insertions" in decodeScene(tiny(null)), false);
  assert.deepEqual(numbers(decodeScene(tiny(null))), ["1", "2", "3"]);
  const read = decodeScene(tiny([0, 65, 97]));
  assert.ok(read.insertions instanceof Uint8Array);
  assert.deepEqual(numbers(read), ["1", "2A", "3a"]);
  assert.equal(atomLabel(read, 3), "Na+ 2A · Na+");
});

test("a docking's receptor and pose, whichever has codes", () => {
  assert.deepEqual(numbers(combineScenes(tryp(), plain())), ["220", "221A", "221", "222", "1B", "221", "222"]);
  assert.deepEqual(numbers(combineScenes(plain(), tryp())), ["221", "222", "220", "221A", "221", "222", "1B"]);
  assert.equal("insertions" in combineScenes(plain(), plain()), false);
});

test("objects composed, one alone and several, and a part of a scene", () => {
  assert.deepEqual(numbers(composeScenes([{ name: "t", scene: tryp() }])), ["220", "221A", "221", "222", "1B"]);
  const two = composeScenes([{ name: "p", scene: plain() }, { name: "t", scene: tryp() }]);
  assert.deepEqual(numbers(two), ["221", "222", "220", "221A", "221", "222", "1B"]);
  assert.deepEqual(picks(two, "object t and resi 221"), [8, 9]);
  assert.equal("insertions" in composeScenes([{ name: "p", scene: plain() }, { name: "q", scene: plain() }]), false);
  assert.deepEqual(numbers(subScene(tryp(), bits(10, 2, 4, 5))), ["221A", "221"]);
  assert.equal("insertions" in subScene(tryp(), bits(10, 0, 4)), false); // none left with one
});

test("atoms moved to an object of their own keep theirs, there and in what is left", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const parts = [{ name: "t", kind: "structure", scene: tryp() }, { name: "p", kind: "structure", scene: plain() }];
  session.install(composeScenes(parts), [], parts);
  const before = numbers(session.installed!), text = "resi 221A 222 and object t";
  session.move("w", selectAtoms(session.installed!, text),
    { text, before: session.objects.map(({ id, name }) => ({ id, name })), context: [] });
  assert.deepEqual(numbers(session.installed!), before);
  assert.deepEqual(session.objects.map((o) => numbers(o.scene)), [["220", "221", "1B"], ["221", "222"], ["221A", "222"]]);
  assert.deepEqual(picks(session.installed!, "object w and resi 221A"), [2, 3]);
  assert.deepEqual(picks(session.installed!, "object w and resi 221"), []);
});

// ---- the selection --------------------------------------------------------------------------------------------------

test("resi N is the residue without a letter, resi NA the one with it, in its case; a range has all of its numbers", () => {
  const s = scene([["CYS", "220"], ["ALA", "221A"], ["GLN", "221"], ["GLY", "221a"], ["LYS", "222"], ["SER", "-5C"]]);
  assert.deepEqual(picks(s, "resi 221"), [4, 5]);
  assert.deepEqual(picks(s, "resi 221A"), [2, 3]);
  assert.deepEqual(picks(s, "resi 221a"), [6, 7]);
  assert.deepEqual(picks(s, "resi 221B"), []);
  assert.deepEqual(picks(s, "resi 221-221"), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(picks(s, "resi 220-221"), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(picks(s, "resi 221A 222"), [2, 3, 8, 9]);
  assert.deepEqual(picks(s, "resi -5"), []);
  assert.deepEqual(picks(s, "resi -5C"), [10, 11]);
  assert.deepEqual(picks(plain(), "resi 221A"), []); // in a scene without any
  assert.deepEqual(parseSelection("resi 7 7B 7-7"), { kind: "resi", ranges: [[7, 7, 0], [7, 7, 66], [7, 7]] });
});

test("a range with a letter is refused, saying what to write; two letters, and a letter for an index, are no numbers", () => {
  const refused = (text: string, position: number, message: RegExp) => assert.throws(() => parseSelection(text),
    (e: unknown) => e instanceof SelectionError && e.position === position && message.test(e.message), text);
  refused("resi 184A-221", 5, /^the range '184A-221' has a letter: write 184-221, which takes every residue of those numbers/);
  refused("resi 3 184-221A", 7, /^the range '184-221A' has a letter: write 184-221, /);
  refused("resi 60A-60B", 5, /write 60-60, /);
  // One that goes back too: what to write goes forward.
  refused("resi 60B-50", 5, /^the range '60B-50' has a letter: write 50-60, which takes every residue of those numbers/);
  refused("resi 221-184A", 5, /^the range '221-184A' has a letter: write 184-221, which takes every residue of those numbers/);
  refused("resi 221-184", 5, /^the range '221-184' ends before it starts$/);
  refused("resi 221AB", 5, /'221AB' is not a number or a range N-M/);
  refused("index 5A", 6, /'5A' is not a number or a range N-M/);
  refused("index 1-5A", 6, /'1-5A' is not a number or a range N-M/);
});

test("select says the residues there are when a letter alone is missing", () => {
  const s = scene([["TYR", "60A"], ["PRO", "60B"], ["SER", "61"], ["GLY", "97A"], ["LYS", "60", "B"], ["HIS", "60C", "B"],
    ["HOH", "60", "C", "water"]]);
  const { run, session } = setUp(s), none = "select · 0 atoms · 0 residues";
  assert.equal(run("select chain A and resi 60"), `${none} · resi 60: here only 60A, 60B`);
  assert.equal(session.selection?.text, "chain A and resi 60");
  assert.equal(run("select resi 97"), `${none} · resi 97: here only 97A`);
  assert.equal(run("select chain A and resi 97 60"), `${none} · resi 97: here only 97A · resi 60: here only 60A, 60B`);
  assert.equal(run("select byres (resi 97 and name CA)"), `${none} · resi 97: here only 97A`);
  assert.equal(run("select chain B and within 6 of resi 97"), `${none} · resi 97: here only 97A`);
  // Not for this: nothing of that number; another letter asked for; what else is asked is in none; the residue is there.
  assert.equal(run("select resi 98"), none);
  assert.equal(run("select resi 60D"), none);
  assert.equal(run("select resi 97 and water"), none);
  assert.equal(run("select chain B and resi 60 and resn HIS"), none);
  assert.equal(run("select resi 60"), "select · 4 atoms · 2 residues");
  assert.deepEqual(onlyInserted(parseSelection("resi 9"), plain()), []);
});

test("the residues said are those the whole selection would take, or take others through, and no more", () => {
  const first = scene([["ALA", "221A"], ["SER", "50"]]), second = scene([["GLY", "184A"], ["GLY", "221B"], ["HOH", "9", "W", "water"]]);
  const both = composeScenes([{ name: "first", scene: first }, { name: "second", scene: second }]);
  const said = (text: string) => onlyInserted(parseSelection(text), both);
  assert.deepEqual(said("object first and resi 221 184"), ["resi 221: here only 221A"]);
  assert.deepEqual(said("object second and resi 221 184"), ["resi 221: here only 221B", "resi 184: here only 184A"]);
  assert.deepEqual(said("resn ALA and resi 184 221"), ["resi 221: here only 221A"]);
  // Through others: each object is 5 Å an atom from 0, so the first's 221A is by the second's 184A, and far from its water.
  assert.deepEqual(said("water and within 6 of (object second and resi 221 184)"), ["resi 221: here only 221B"]);
  assert.deepEqual(said("water and within 6 of (object first and resi 221 184)"), []);
  assert.deepEqual(said("resn SER and within 6 of (object first and resi 221 184)"), ["resi 221: here only 221A"]);
  assert.deepEqual(said("bychain (object second and resi 184) and water"), []);
  // Both are missing, each for what the other takes.
  assert.deepEqual(said("resn GLY and within 1 of resi 184 and within 21 of (object second and resi 221)"),
    ["resi 184: here only 184A", "resi 221: here only 221B"]);
});

// ---- the texts ------------------------------------------------------------------------------------------------------

test("a click on each of the two names it and selects it by name, at every level", () => {
  const { run, session } = setUp(tryp());
  assert.equal(run("pick 3"), "picked A:ALA 221A · CA · select · 2 atoms · 1 residues");
  assert.equal(session.selection?.text, "chain A and resn ALA and resi 221A");
  run("pick 5");
  assert.equal(session.selection?.text, "chain A and resn GLN and resi 221");
  assert.equal(levelExpression(tryp(), 3, "atom"), "chain A and resn ALA and resi 221A and name CA");
  assert.equal(levelExpression(tryp(), 3, "molecule"), "chain A and resn ALA and resi 221A");
  // Two of one name are told apart by the letter alone.
  const alike = scene([["GLY", "60"], ["GLY", "60A"]]);
  assert.deepEqual([0, 2].map((i) => levelExpression(alike, i, "residue")),
    ["chain A and resn GLY and resi 60", "chain A and resn GLY and resi 60A"]);
  // A code that `resi` does not read: by its index.
  const odd = scene([["GLY", "60?"]]);
  assert.equal(levelExpression(odd, 0, "residue"), "byres index 0");
});

test("labels, the target's name, the ligands and part of a residue say the letter", () => {
  const s = tryp();
  assert.deepEqual(residueLabels(s, bits(10, 2, 4)).map((l) => l.text), ["Ala 221A", "Gln 221"]);
  assert.equal(residueSaid(s, 2), "ALA A 221A");
  assert.deepEqual(ligandsOf(s), [{ name: "BEN A 1B", atoms: 2, selection: "resn BEN and chain A and resi 1B" }]);
  assert.deepEqual(picks(s, ligandsOf(s)[0].selection), [8, 9]);
  assert.equal(ligandsOf(scene([["BEN", "1?", "A", "ligand"]]))[0].selection, "byres index 0");
  assert.equal(residueRefusal(s, bits(10, 2), "x"), "'x' takes part of A:ALA 221A: move whole residues (byres x)");
});

test("interactions, their rows and the line a row sends, overlaps and measures say the letter", () => {
  const s = tryp();
  const e: EngineEvent = { type: "hbond", sense: "", cumple: 1, d: 2.9, d2: null, ang: null, ang2: null, at_a: 2, at_b: 4,
    agua: null, agua2: null, atoms_a: [], atoms_b: [], ra: 1, rb: 2 };
  assert.equal(eventLine(s, e), "hbond · A:ALA 221A N → A:GLN 221 N · 2.90 Å");
  assert.equal(rowText(s, e), "H-bond · ALA 221A N → GLN 221 N · 2.9 Å");
  assert.equal(selectLine(s, e), "select (chain A and resn ALA and resi 221A) or (chain A and resn GLN and resi 221)");
  s.positions[3 * 3] = s.positions[4 * 3] - 2; // ALA's CA by GLN's N
  const { run } = setUp(s);
  assert.match(run("overlaps"), /worst A:ALA 221A CA – A:GLN 221 N 2\.00 Å/);
  assert.equal(run("distance resi 221A and name CA, resi 221 and name N"), "distance · 2.00 Å");
  assert.match(run("measures"), /resi 221A and name CA/);
});

test("superpose: two residues of one number do not part a chain, whichever is first", () => {
  for (const residues of [["220", "221A", "221", "222"], ["220", "221", "221A", "222"]]) {
    const s = scene(residues.map((number): Residue => ["ALA", number, ""]));
    const chains = chainsOf(s, new Uint8Array(8).fill(1)); // no bond joins them
    assert.deepEqual(chains.map((c) => [c.name, c.letters, c.numbers]), [["1", "AAAA", [220, 221, 221, 222]]]);
  }
});

// ---- found again ----------------------------------------------------------------------------------------------------

test("after another pose, 221A is not 221", () => {
  const before = scene([["GLY", "221A"], ["GLY", "221"]]), after = scene([["GLY", "221"], ["SER", "222"], ["GLY", "221A"]]);
  const carry = carryBetween([{ id: 1, scene: before }], [{ id: 1, scene: after }], "atom");
  assert.deepEqual([0, 1, 2, 3].map((i) => carry.atom(i)), [4, 5, 0, 1]);
  const without = carryBetween([{ id: 1, scene: before }], [{ id: 1, scene: scene([["GLY", "221"]]) }], "atom");
  assert.deepEqual([0, 1, 2, 3].map((i) => without.atom(i)), [null, null, 0, 1]);
});

test("a text kept with its atoms is written as it is while the letter is in it", () => {
  const s = tryp();
  assert.equal(keptText(s, "resi 221A", selectAtoms(s, "resi 221A")), "resi 221A");
  assert.equal(keptText(s, "resi 221", selectAtoms(s, "resi 221-221")), "index 2-5");
});
