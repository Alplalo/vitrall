import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { Commands } from "../src/session/commands.ts";
import { levelExpression, type PickHost, registerPickCommands } from "../src/session/pick_commands.ts";
import { registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: ALA 1 (A), 2-3: GLY 2 (A), 4: SER 3 (B), protein; 5-6: UNL 4 (B, ligand); 7: WAT 5 (B, water). Bonds 0-1-2-3
 * and 5-6, then a spare pair (3-4) past the header's count. */
function sample(): Scene {
  const atoms: [string, string, number, number, string][] = [
    ["N", "ALA", 1, 0, "protein"], ["CA", "ALA", 1, 0, "protein"], ["N", "GLY", 2, 0, "protein"],
    ["CA", "GLY", 2, 0, "protein"], ["N", "SER", 3, 1, "protein"], ["C1", "UNL", 4, 1, "ligand"],
    ["O1", "UNL", 4, 1, "ligand"], ["O", "WAT", 5, 1, "water"],
  ];
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const residues: number[] = [], chains: number[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) {
      residues.push(a[2]);
      chains.push(a[3]);
    }
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 4, residues: residues.length,
      bounds: [[0, 0, 0], [7, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: ["A", "B"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((_, i) => [i, 0, 0])),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array([0, 1, 1, 2, 2, 3, 5, 6, 3, 4]),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((_, r) => residueTable.indexOf(atoms[residueIndex.indexOf(r)][1]))),
    residueChains: new Uint16Array(chains),
    residueNumbers: new Int32Array(residues),
  };
}

/** The pick and selection commands on a session with the sample installed (or nothing). */
function setUp(scene: Scene | null = sample()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  if (scene) session.install(scene);
  const host: PickHost = { session, level: "auto" };
  const commands = new Commands();
  const none = () => undefined;
  registerSelectionCommands(commands, { session, addRule: none, removeRule: none, resetRules: none, zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerPickCommands(commands, host);
  const run = (line: string) => commands.dispatch(line, "console");
  /** The atoms selected now, and the text saved. */
  const selected = () => {
    const s = session.selection;
    return s ? { atoms: [...s.mask.keys()].filter((i) => s.mask[i]), text: s.text } : null;
  };
  return { session, host, run, selected };
}

/** The sample composed of two objects: prot (atoms 0-4, residues 0-2) and lig (atoms 5-7, residues 3-4). */
function composed(): Scene {
  const base = sample();
  return { ...base, header: { ...base.header, objects: ["prot", "lig"], blocks: [
    { start: 0, atoms: 5, residueStart: 0, residues: 3 },
    { start: 5, atoms: 3, residueStart: 3, residues: 2 },
  ] }, atomOwners: new Uint16Array([0, 0, 0, 0, 0, 1, 1, 1]), residueOwners: new Uint16Array([0, 0, 0, 1, 1]) };
}

test("each level's expression, legible; auto is residue on protein and nucleic atoms, molecule on others", () => {
  const scene = sample();
  assert.equal(levelExpression(scene, 3, "atom"), "chain A and resn GLY and resi 2 and name CA");
  assert.equal(levelExpression(scene, 3, "residue"), "chain A and resn GLY and resi 2");
  assert.equal(levelExpression(scene, 3, "chain"), "chain A");
  // GLY 2 is bonded to ALA 1: its molecule is more than the residue.
  assert.equal(levelExpression(scene, 3, "molecule"), "bymol (chain A and resn GLY and resi 2)");
  // The ligand's molecule is the ligand residue.
  assert.equal(levelExpression(scene, 5, "molecule"), "chain B and resn UNL and resi 4");
  // No objects: the index form.
  assert.equal(levelExpression(scene, 3, "object"), "byobject index 3");
  assert.equal(levelExpression(scene, 3, "auto"), "chain A and resn GLY and resi 2");
  assert.equal(levelExpression(scene, 5, "auto"), "chain B and resn UNL and resi 4");
  assert.equal(levelExpression(scene, 7, "auto"), "chain B and resn WAT and resi 5");
  // A nucleic atom: auto picks its residue.
  const nucleic = sample();
  nucleic.categories.fill(CATEGORIES.indexOf("nucleic"), 5, 7);
  assert.equal(levelExpression(nucleic, 5, "auto"), "chain B and resn UNL and resi 4");
  const { run, selected } = setUp(nucleic);
  assert.equal(run("pick 6")?.ok, true);
  assert.deepEqual(selected(), { atoms: [5, 6], text: "chain B and resn UNL and resi 4" });
});

test("a blank chain ID leaves the chain term out; a chain pick on it keeps the index form", () => {
  const base = sample();
  const scene: Scene = { ...base, header: { ...base.header, names: { ...base.header.names, chains: ["A", ""] } } };
  assert.equal(levelExpression(scene, 5, "residue"), "resn UNL and resi 4");
  assert.equal(levelExpression(scene, 6, "atom"), "resn UNL and resi 4 and name O1");
  assert.equal(levelExpression(scene, 4, "molecule"), "resn SER and resi 3");
  assert.equal(levelExpression(scene, 5, "chain"), "bychain index 5");
  assert.equal(levelExpression(scene, 0, "chain"), "chain A");
  const blank: Scene = { ...base, header: { ...base.header, names: { ...base.header.names, chains: ["A", " "] } } };
  assert.equal(levelExpression(blank, 7, "auto"), "resn WAT and resi 5");
});

test("in a scene of two or more objects, every expression but the object's starts with its object", () => {
  const scene = composed();
  assert.equal(levelExpression(scene, 1, "residue"), "object prot and chain A and resn ALA and resi 1");
  assert.equal(levelExpression(scene, 1, "atom"), "object prot and chain A and resn ALA and resi 1 and name CA");
  assert.equal(levelExpression(scene, 1, "chain"), "object prot and chain A");
  assert.equal(levelExpression(scene, 3, "molecule"), "object prot and bymol (chain A and resn GLY and resi 2)");
  assert.equal(levelExpression(scene, 6, "auto"), "object lig and chain B and resn UNL and resi 4");
  assert.equal(levelExpression(scene, 6, "object"), "object lig");
  assert.equal(levelExpression(scene, 0, "object"), "object prot");
  // Chain B runs over both objects: 'object prot and chain B' would select fewer atoms than 'bychain index 4'.
  assert.equal(levelExpression(scene, 4, "chain"), "bychain index 4");
  // One object: no prefix.
  const one: Scene = { ...scene, header: { ...scene.header, objects: ["all"],
    blocks: [{ start: 0, atoms: 8, residueStart: 0, residues: 5 }] },
  atomOwners: new Uint16Array(8), residueOwners: new Uint16Array(5) };
  assert.equal(levelExpression(one, 1, "residue"), "chain A and resn ALA and resi 1");
  assert.equal(levelExpression(one, 1, "object"), "object all");
});

test("the legible expression is used only when it selects exactly the index form's atoms", () => {
  // GLY 2 renamed and renumbered ALA 1: two residues 'chain A and resn ALA and resi 1'.
  const scene = sample();
  scene.residueNames[1] = scene.residueNames[0];
  scene.residueNumbers[1] = 1;
  assert.equal(levelExpression(scene, 0, "residue"), "byres index 0");
  assert.equal(levelExpression(scene, 2, "auto"), "byres index 2");
  assert.equal(levelExpression(scene, 1, "atom"), "index 1");
  // Both residues make one molecule: its legible text selects it exactly.
  assert.equal(levelExpression(scene, 0, "molecule"), "bymol (chain A and resn ALA and resi 1)");
  // Chain B's residues are untouched.
  assert.equal(levelExpression(scene, 4, "residue"), "chain B and resn SER and resi 3");
  const { run, selected } = setUp(scene);
  run("pick 1");
  assert.deepEqual(selected(), { atoms: [0, 1], text: "byres index 1" });
  run("pick 4 toggle");
  assert.deepEqual(selected(), { atoms: [0, 1, 4], text: "(byres index 1) or chain B and resn SER and resi 3" });
});

test("selection answers the saved selection's text and counts, changes nothing, and refuses other words", () => {
  const { session, run } = setUp();
  assert.deepEqual(run("selection"), { ok: true, text: "selection · none" });
  run("pick 1");
  assert.deepEqual(run("selection"),
    { ok: true, text: "selection · chain A and resn ALA and resi 1 · 2 atoms · 1 residues" });
  run("pick 5 toggle");
  const before = session.selection, history = session.history;
  assert.deepEqual(run(" SELECTION "),
    { ok: true, text: "selection · (chain A and resn ALA and resi 1) or chain B and resn UNL and resi 4 · 4 atoms · 2 residues" });
  assert.equal(session.selection, before);
  assert.equal(session.history, history);
  run("select protein");
  assert.deepEqual(run("selection"), { ok: true, text: "selection · protein · 5 atoms · 3 residues" });
  run("select none");
  assert.deepEqual(run("selection"), { ok: true, text: "selection · none · 0 atoms · 0 residues" });
  const message = "'selection' takes nothing after it";
  assert.deepEqual(run("selection x"), { ok: false, position: 10, message });
  assert.deepEqual(run("  selection  all"), { ok: false, position: 13, message });
  run("pick none");
  assert.deepEqual(run("selection"), { ok: true, text: "selection · none" });
  assert.deepEqual(setUp(null).run("selection"), { ok: true, text: "selection · none" });
});

test("the auto and molecule picks of a ligand bonded to a protein atom take the ligand only", () => {
  // The sample with SER 3's N (4) bonded to the ligand's C1 (5), counted in the header.
  const base = sample(), bonds = new Uint32Array([0, 1, 1, 2, 2, 3, 5, 6, 4, 5]);
  const scene: Scene = { ...base, header: { ...base.header, bonds: 5 }, bonds };
  const { run, selected } = setUp(scene);
  assert.deepEqual(run("pick 5"), { ok: true, text: "picked B:UNL 4 · C1 · select · 2 atoms · 1 residues" });
  assert.deepEqual(selected(), { atoms: [5, 6], text: "chain B and resn UNL and resi 4" });
  assert.equal(run("pick 6")?.ok, true);
  assert.deepEqual(selected()?.atoms, [5, 6]);
  run("level molecule");
  assert.equal(run("pick 5")?.ok, true);
  assert.deepEqual(selected()?.atoms, [5, 6]);
  assert.equal(run("pick 4")?.ok, true);
  assert.deepEqual(selected()?.atoms, [4]);
});

test("level answers the level, sets one, and refuses anything else", () => {
  const { host, run } = setUp();
  assert.deepEqual(run("level"), { ok: true, text: "level auto" });
  assert.deepEqual(run("level Chain"), { ok: true, text: "level chain" });
  assert.equal(host.level, "chain");
  const message = "'level' takes auto, atom, residue, chain, molecule or object";
  assert.deepEqual(run("level foo"), { ok: false, position: 6, message });
  assert.deepEqual(run("level atom x"), { ok: false, position: 11, message });
  assert.deepEqual(run("level"), { ok: true, text: "level chain" });
});

test("pick N picks the atom and replaces the selection at the level", () => {
  const { session, run, selected } = setUp();
  assert.deepEqual(run("pick 1"), { ok: true, text: "picked A:ALA 1 · CA · select · 2 atoms · 1 residues" });
  assert.equal(session.picked, 1);
  assert.deepEqual(selected(), { atoms: [0, 1], text: "chain A and resn ALA and resi 1" });
  assert.deepEqual(run("pick 5"), { ok: true, text: "picked B:UNL 4 · C1 · select · 2 atoms · 1 residues" });
  assert.deepEqual(selected(), { atoms: [5, 6], text: "chain B and resn UNL and resi 4" });
  const cases: [string, number, number[]][] = [["chain", 2, [0, 1, 2, 3]], ["atom", 7, [7]],
    ["molecule", 3, [0, 1, 2, 3]], ["residue", 5, [5, 6]], ["object", 0, [0, 1, 2, 3, 4, 5, 6, 7]]];
  for (const [level, n, atoms] of cases) {
    run(`level ${level}`);
    assert.equal(run(`pick ${n}`)?.ok, true);
    assert.deepEqual(selected()?.atoms, atoms, `${level} ${n}`);
  }
});

test("pick N toggle adds the level's atoms, or removes them when atom N is selected", () => {
  const { session, run, selected } = setUp();
  assert.deepEqual(run("pick 0 toggle"), { ok: true, text: "picked A:ALA 1 · N · select · 2 atoms · 1 residues" });
  // Nothing selected: the level's atoms.
  assert.deepEqual(selected(), { atoms: [0, 1], text: "chain A and resn ALA and resi 1" });
  run("pick 5 toggle");
  const both = "(chain A and resn ALA and resi 1) or chain B and resn UNL and resi 4";
  assert.deepEqual(selected(), { atoms: [0, 1, 5, 6], text: both });
  assert.deepEqual(run("pick 1 TOGGLE"), { ok: true, text: "picked A:ALA 1 · CA · select · 2 atoms · 1 residues" });
  // 'not' takes one term: the legible expression goes in parentheses after it.
  assert.deepEqual(selected(), { atoms: [5, 6], text: `(${both}) and not (chain A and resn ALA and resi 1)` });
  assert.equal(session.picked, 1);
  // The saved text is evaluated as `selected` is.
  assert.deepEqual(run("select selected or index 7"), { ok: true, text: "select · 3 atoms · 2 residues" });
  run("pick 5 toggle");
  assert.deepEqual(selected()?.atoms, [7]);
  // Every text saved selects the atoms of its mask again.
  const { session: again, run: redo, selected: now } = setUp();
  for (const line of ["level atom", "pick 0", "pick 3 toggle", "pick 0 toggle", "level molecule", "pick 2 toggle",
    "pick 4 toggle", "level chain", "pick 7 toggle", "pick 1 toggle"]) {
    redo(line);
    const saved = again.selection;
    if (!saved) continue;
    assert.equal(redo(`select ${saved.text}`)?.ok, true, line);
    assert.deepEqual(now()?.atoms, [...saved.mask.keys()].filter((i) => saved.mask[i]), line);
  }
});

test("pick none clears the pick and the selection", () => {
  const { session, run } = setUp();
  run("pick 2");
  assert.deepEqual(run("pick none"), { ok: true, text: "pick cleared" });
  assert.equal(session.picked, null);
  assert.equal(session.selection, null);
  assert.deepEqual(setUp(null).run("pick none"), { ok: true, text: "pick cleared" });
});

test("pick refuses an atom out of range, no scene, and other words", () => {
  const { session, run } = setUp();
  assert.deepEqual(run("pick 8"), { ok: false, position: 5, message: "there is no atom 8: the scene has 8 atoms" });
  assert.deepEqual(setUp(null).run("pick 0"), { ok: false, position: 5, message: "no scene is shown" });
  const message = "'pick' takes an atom index (from 0), then toggle, or none";
  assert.deepEqual(run("pick"), { ok: false, position: 4, message });
  assert.deepEqual(run("pick -1"), { ok: false, position: 5, message });
  assert.deepEqual(run("pick 1 flip"), { ok: false, position: 7, message });
  assert.deepEqual(run("pick 1 toggle x"), { ok: false, position: 14, message });
  assert.deepEqual(run("pick none 1"), { ok: false, position: 5, message });
  assert.equal(session.picked, null);
  assert.equal(session.selection, null);
});

test("widen tries byres, bymol, bychain, then byobject of the selection, until one selects more atoms", () => {
  const { session, run, selected } = setUp();
  run("level atom");
  run("pick 0");
  assert.deepEqual(run("widen"), { ok: true, text: "select · 2 atoms · 1 residues" });
  const n0 = "chain A and resn ALA and resi 1 and name N";
  assert.deepEqual(selected(), { atoms: [0, 1], text: `byres (${n0})` });
  // The residues of chain A make one molecule (bonds 0-1-2-3).
  assert.deepEqual(run("WIDEN"), { ok: true, text: "select · 4 atoms · 2 residues" });
  assert.deepEqual(selected(), { atoms: [0, 1, 2, 3], text: `bymol (byres (${n0}))` });
  // Chain A is that molecule: the object is next.
  assert.deepEqual(run("widen"), { ok: true, text: "select · 8 atoms · 5 residues" });
  assert.deepEqual(selected(), { atoms: [0, 1, 2, 3, 4, 5, 6, 7], text: `byobject (bymol (byres (${n0})))` });
  const before = session.selection, history = session.history;
  assert.deepEqual(run("widen"), { ok: true, text: "widen: nothing larger" });
  assert.equal(session.selection, before);
  assert.equal(session.history, history);
  // SER 3 is a residue and a molecule of its own: its chain (B) is next.
  run("pick 4");
  assert.deepEqual(run("widen"), { ok: true, text: "select · 4 atoms · 3 residues" });
  const n4 = "chain B and resn SER and resi 3 and name N";
  assert.deepEqual(selected(), { atoms: [4, 5, 6, 7], text: `bychain (${n4})` });
  // The text saved is evaluated as `selected` is.
  assert.deepEqual(run("select selected and not index 7"), { ok: true, text: "select · 3 atoms · 2 residues" });
  assert.deepEqual(selected()?.text, `(bychain (${n4})) and not index 7`);
});

test("select back restores the selection each change replaced, and is not itself kept", () => {
  const { session, run, selected } = setUp();
  run("select index 0");
  run("widen");
  run("pick 5");
  run("pick 2 toggle");
  run("pick none");
  assert.equal(session.history.length, 5);
  assert.deepEqual(run("select back"), { ok: true, text: "select · 4 atoms · 2 residues" });
  assert.deepEqual(selected(),
    { atoms: [2, 3, 5, 6], text: "(chain B and resn UNL and resi 4) or chain A and resn GLY and resi 2" });
  assert.equal(session.history.length, 4);
  assert.deepEqual(run("Select  BACK "), { ok: true, text: "select · 2 atoms · 1 residues" });
  assert.deepEqual(selected(), { atoms: [5, 6], text: "chain B and resn UNL and resi 4" });
  assert.deepEqual(run("select back"), { ok: true, text: "select · 2 atoms · 1 residues" });
  assert.deepEqual(selected(), { atoms: [0, 1], text: "byres (index 0)" });
  assert.deepEqual(run("select back"), { ok: true, text: "select · 1 atoms · 1 residues" });
  assert.deepEqual(selected(), { atoms: [0], text: "index 0" });
  // Before the first selection there was none.
  assert.deepEqual(run("select back"), { ok: true, text: "select cleared" });
  assert.equal(session.selection, null);
  assert.deepEqual(run("select back"), { ok: false, position: 7, message: "no earlier selection" });
  assert.equal(session.selection, null);
  // A change after going back is kept as any other.
  run("select index 3");
  run("select index 4");
  assert.deepEqual(run("select back"), { ok: true, text: "select · 1 atoms · 1 residues" });
  assert.deepEqual(selected()?.text, "index 3");
});

test("a change to the very same selection is not kept: back restores the last different one", () => {
  const { session, run, selected } = setUp();
  run("level atom");
  run("pick 0");
  run("pick 2");
  assert.equal(session.history.length, 2);
  assert.deepEqual(run("pick 2"), { ok: true, text: "picked A:GLY 2 · N · select · 1 atoms · 1 residues" });
  assert.deepEqual(selected(), { atoms: [2], text: "chain A and resn GLY and resi 2 and name N" });
  assert.equal(session.history.length, 2);
  assert.deepEqual(run("select back"), { ok: true, text: "select · 1 atoms · 1 residues" });
  assert.deepEqual(selected(), { atoms: [0], text: "chain A and resn ALA and resi 1 and name N" });
  assert.equal(session.history.length, 1);
  // The same atoms with another text are another selection.
  run("select index 0 or index 0");
  assert.equal(session.history.length, 2);
});

test("the history keeps the last 20 selections replaced, and is emptied when a scene is installed", () => {
  const { session, run, selected } = setUp();
  for (let k = 0; k < 25; k++) run(`select index ${k % 8}`);
  assert.equal(session.history.length, 20);
  // Replaced: nothing, then the selections 0 to 23; kept: 4 to 23, the last first.
  for (let k = 23; k >= 4; k--) {
    assert.equal(run("select back")?.ok, true);
    assert.deepEqual(selected()?.text, `index ${k % 8}`);
  }
  assert.deepEqual(run("select back"), { ok: false, position: 7, message: "no earlier selection" });
  run("select index 1");
  run("select index 2");
  session.install(sample());
  assert.deepEqual(session.history, []);
  assert.deepEqual(run("select back"), { ok: false, position: 7, message: "no earlier selection" });
});

test("widen and select back refuse no selection, no history, and other words", () => {
  const { run } = setUp();
  assert.deepEqual(run("widen"), { ok: false, position: 0, message: "there is no selection" });
  assert.deepEqual(run("  widen"), { ok: false, position: 2, message: "there is no selection" });
  assert.deepEqual(setUp(null).run("widen"), { ok: false, position: 0, message: "there is no selection" });
  assert.deepEqual(run("widen more"), { ok: false, position: 6, message: "'widen' takes nothing after it" });
  assert.deepEqual(run("select back"), { ok: false, position: 7, message: "no earlier selection" });
  assert.deepEqual(setUp(null).run("select back"), { ok: false, position: 7, message: "no earlier selection" });
  assert.equal(run("select back 2")?.ok, false);
});
