// The left panel's Select (ui/quick_panel.ts): the parts of a scene, its chains, the menu of its ligands and the lines, pure;
// then its buttons on a stand-in for the page.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import { formatCount } from "../src/core/format.ts";
import { Session } from "../src/session/session.ts";
import { chainsOf, ligandRows, mountQuickPanel, partLine, partsOf } from "../src/ui/quick_panel.ts";
import { fakePage } from "./fake_page.ts";

/** The scene's category table, in another order than the parts, which are found by name. */
const TABLE = ["other", "ligand", "water", "protein", "lipid", "ion", "nucleic"];

/** [residue, number, chain, category] of each atom; consecutive atoms of one residue number make one residue. */
type Atom = [string, number, string, string];
const ATOMS: Atom[] = [["ALA", 1, "A", "protein"], ["ALA", 1, "A", "protein"], ["GLY", 2, "A", "protein"], ["GLY", 2, "A", "protein"],
  ["WAT", 3, "W", "water"], ["WAT", 4, "W", "water"], ["UNL", 5, "B", "ligand"], ["UNL", 5, "B", "ligand"],
  ["XXX", 6, "B", "other"], ["NA", 7, "Z", "ion"]];
/** The chain table: Q has no atoms. */
const CHAINS = ["A", "Q", "W", "B", "Z"];

/** A scene of these atoms. */
function sample(atoms = ATOMS): Scene {
  const n = atoms.length, names = [...new Set(atoms.map((a) => a[0]))], residues = atoms.filter((a, i) => a[1] !== atoms[i - 1]?.[1]);
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [1, 1, 1]], box: null, categories: TABLE, names: { atoms: ["X"], residues: names, chains: CHAINS }, arrays: {} },
    positions: new Float32Array(n * 3), elements: new Uint8Array(n).fill(6), radii: new Float32Array(n).fill(1.5),
    categories: Uint8Array.from(atoms, (a) => TABLE.indexOf(a[3])),
    residueIndex: Uint32Array.from(atoms, (a) => residues.findIndex((r) => r[1] === a[1])),
    bonds: new Uint32Array(0), atomNames: new Uint16Array(n), residueNames: Uint16Array.from(residues, (r) => names.indexOf(r[0])),
    residueChains: Uint16Array.from(residues, (r) => CHAINS.indexOf(r[2])), residueNumbers: Int32Array.from(residues, (r) => r[1]),
  };
}

const count = (mask: Uint8Array) => mask.reduce((sum, v) => sum + v, 0);

test("the protein, the ligand, the water and the ions, always; those there are not say why as the actions do", () => {
  const scene = sample(), said = (s: Scene | null) => partsOf(s).map(({ words, count: n, why }) => [words, why ?? n]);
  assert.deepEqual(said(scene), [["Protein", 4], ["Ligand", 2], ["Water", 2], ["Ions", 1]]);
  for (const part of partsOf(scene)) assert.equal(count(selectAtoms(scene, part.selection)), part.count, part.words);
  assert.deepEqual(said(sample(ATOMS.slice(4, 6))),
    [["Protein", "no protein here"], ["Ligand", "no ligand here"], ["Water", 2], ["Ions", "no ions here"]]);
  assert.deepEqual(said(null), ["Protein", "Ligand", "Water", "Ions"].map((words) => [words, "nothing is open"]));
});

test("lipids and nucleic acid come after them, where there are some", () => {
  const scene = sample([["DA", 1, "A", "nucleic"], ["POPC", 2, "B", "lipid"], ["POPC", 2, "B", "lipid"]]);
  assert.deepEqual(partsOf(scene).slice(4).map(({ words, count: n, selection }) => [words, n, selection]),
    [["Lipids", 2, "lipid"], ["Nucleic acid", 1, "nucleic"]]);
});

test("the chains with atoms, each with the selection that names it, through an atom when its name cannot be written", () => {
  const scene = sample();
  assert.deepEqual(chainsOf(scene).map(({ name, count: n }) => [name, n]), [["A", 4], ["W", 2], ["B", 3], ["Z", 1]]);
  scene.header.names.chains = ["A", "Q", " ", "OR", "Z"];
  assert.deepEqual(chainsOf(scene), [{ name: "A", count: 4, selection: "chain A" }, { name: " ", count: 2, selection: "bychain index 4" },
    { name: "OR", count: 3, selection: "bychain index 6" }, { name: "Z", count: 1, selection: "chain Z" }]);
  for (const chain of chainsOf(scene)) assert.equal(count(selectAtoms(scene, chain.selection)), chain.count, chain.name);
});

test("a count is written in plain digits, with no thousands separator", () => {
  assert.deepEqual([7, 34240, 1234567].map(formatCount), ["7", "34240", "1234567"]);
});

test("a press selects; with Shift it adds to what is selected, and with nothing selected it selects", () => {
  assert.equal(partLine("lipid", false, true), "select lipid");
  assert.equal(partLine("water", true, true), "select selected or water");
  assert.equal(partLine("water", true, false), "select water");
  assert.equal(partLine("bychain index 4", true, true), "select selected or bychain index 4");
});

test("the menu of the ligands: all of them, then each with its atoms", () => {
  const chosen: string[] = [], rows = ligandRows([{ name: "FAD A 501", atoms: 53, selection: "resn FAD and chain A and resi 501" },
    { name: "PO4 B 2", atoms: 1, selection: "byres index 80" }], (selection, shift) => { chosen.push(`${selection} ${shift}`); });
  assert.deepEqual(rows.map(({ words, end }) => [words, end]), [["All of them", "54 atoms"], ["FAD A 501", "53 atoms"], ["PO4 B 2", "1 atom"]]);
  rows.forEach(({ run }, k) => run(k === 2));
  assert.deepEqual(chosen, ["ligand false", "resn FAD and chain A and resi 501 false", "byres index 80 true"]);
});

/** The section on a page, with a scene of these atoms open, if any, and the lines sent. */
function mounted(t: TestContext, atoms?: Atom[]) {
  const page = fakePage(t, ["quick-chips", "quick-chains"]), session = new Session({ ...DEFAULT_STYLE }, "studio"), lines: string[] = [];
  if (atoms) session.install(sample(atoms));
  mountQuickPanel({ session, dispatch: (line) => { lines.push(line); } });
  const parts = () => page.element("quick-chips").children;
  /** The chains' buttons, after the word Chain. */
  const chains = () => {
    const [word, ...letters] = page.element("quick-chains").children;
    assert.deepEqual([word.className, word.textContent], ["chain-word", "Chain"]);
    return letters;
  };
  return { ...page, session, lines, parts, chains, part: (words: string) => parts().find((b) => b.children[0].textContent === words)! };
}

test("mounted: each button sends its line, titled with what it does, its atoms and the line; the greyed say why", (t) => {
  const { session, lines, parts, chains, part, click } = mounted(t, ATOMS.slice(0, 8));
  assert.deepEqual(parts().map((b) => [b.disabled, b.title]), [[false, "Select the protein · 4 atoms · select protein"],
    [false, "Select the ligand · 2 atoms · select ligand"], [false, "Select the water · 2 atoms · select water"],
    [true, "Select the ions · no ions here"]]);
  assert.deepEqual(chains().map((b) => [b.textContent, b.title]), [["A", "Select chain A · 4 atoms · select chain A"],
    ["W", "Select chain W · 2 atoms · select chain W"], ["B", "Select chain B · 2 atoms · select chain B"]]);
  click(part("Protein"));
  click(part("Ligand")); // one alone: no menu
  click(part("Water"), { shiftKey: true });
  session.setSelection({ scene: session.installed!, mask: new Uint8Array(8).fill(1), atoms: 8, residues: 5, text: "all" });
  click(part("Water"), { shiftKey: true });
  click(chains()[2]);
  assert.deepEqual(lines, ["select protein", "select ligand", "select water", "select selected or water", "select chain B"]);
});

test("mounted: with several ligands Ligand opens their menu; Shift, as one is chosen, adds it", (t) => {
  const { session, lines, part, click, rows, row, menu } = mounted(t, [...ATOMS, ["FAD", 8, "B", "ligand"]]);
  assert.equal(part("Ligand").title, "Select the ligand · 3 atoms · choose among 2 ligands");
  click(part("Ligand"));
  assert.deepEqual(rows(), [["All of them", "3 atoms"], ["UNL B 5", "2 atoms"], ["FAD B 8", "1 atom"]]);
  click(row("FAD B 8"));
  session.setSelection({ scene: session.installed!, mask: new Uint8Array(11).fill(1), atoms: 11, residues: 7, text: "all" });
  click(part("Ligand"));
  click(row("All of them"), { shiftKey: true });
  assert.deepEqual(lines, ["select resn FAD and chain B and resi 8", "select selected or ligand"]);
  // Another scene: its menu goes, and so do the ligands.
  click(part("Ligand"));
  session.install(sample(ATOMS));
  assert.deepEqual([menu(), part("Ligand").title], [null, "Select the ligand · 2 atoms · select ligand"]);
});

test("mounted: nothing open, the parts are greyed and there are no chains; a chain without a letter has no button", (t) => {
  const { session, parts, chains, element } = mounted(t);
  assert.deepEqual([parts().every((b) => b.disabled), element("quick-chains").hidden, chains()], [true, true, []]);
  const scene = sample();
  scene.header.names.chains = ["A", "Q", " ", "B", "Z"];
  session.install(scene);
  assert.deepEqual([element("quick-chains").hidden, chains().map((b) => b.textContent)], [false, ["A", "B", "Z"]]);
});
