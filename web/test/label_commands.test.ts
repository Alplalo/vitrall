import assert from "node:assert/strict";
import { test } from "node:test";
import { residueLabels, withChain } from "../src/core/labels.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { labelSessionLines, registerLabelCommands } from "../src/session/label_commands.ts";
import { Session } from "../src/session/session.ts";

type Row = [name: string, residue: string, number: number, chain: string];

/** A scene of these atoms, along x one ångström apart; a residue is a run of atoms with one name, number and chain. */
function sceneOf(rows: Row[]): Scene {
  const n = rows.length;
  const atomTable = [...new Set(rows.map((a) => a[0]))];
  const residueTable = [...new Set(rows.map((a) => a[1]))];
  const chainTable = [...new Set(rows.map((a) => a[3]))];
  const residues: Row[] = [];
  const residueIndex = new Uint32Array(n);
  rows.forEach((a, i) => {
    const last = residues[residues.length - 1];
    if (!last || last[1] !== a[1] || last[2] !== a[2] || last[3] !== a[3]) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [Math.max(1, n - 1), 0, 0]], box: null, categories: ["other", "protein"],
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(rows.flatMap((_, i) => [i, 0, 0])),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(n).fill(1),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(rows.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r[1]))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r[3]))),
    residueNumbers: new Int32Array(residues.map((r) => r[2])),
  };
}

/** Chain A only: HIS 57 (N, CA), SER 195 (CA, OG), HIS 40 (CA); `atoms` of them (a pose of fewer). */
function sample(atoms = 5): Scene {
  const rows: Row[] = [["N", "HIS", 57, "A"], ["CA", "HIS", 57, "A"], ["CA", "SER", 195, "A"], ["OG", "SER", 195, "A"],
    ["CA", "HIS", 40, "A"]];
  return sceneOf(rows.slice(0, atoms));
}

/** A ligand of `atoms` atoms, no CA, in one residue of this name and number, on chain A. */
function ligand(name: string, number: number, atoms: number): Scene {
  return sceneOf(Array.from({ length: atoms }, (_, i): Row => [`C${i + 1}`, name, number, "A"]));
}

/** The label commands over a Session with this scene installed, every line through a history holding the labels. */
function setUp(scene: Scene = sample()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(scene);
  const commands = new Commands();
  const shown = registerLabelCommands(commands, { session });
  const history = new History({
    read: () => ({ style: session.style, look: session.look, rules: session.rules, labels: shown.labels, front: null }),
    apply: (state) => { if (state.labels) shown.set(state.labels); },
  });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  return { session, scene, shown, history, run: (line: string) => commands.dispatch(line, "console") };
}

test("label alone answers how many labels are shown, or none", () => {
  const { run, shown } = setUp();
  assert.deepEqual(run("label"), { ok: true, text: "label · none" });
  run("label resn SER");
  assert.deepEqual(run("label"), { ok: true, text: "label · 1 label" });
  run("label resn HIS");
  assert.deepEqual(run("label"), { ok: true, text: "label · 3 labels" });
  assert.deepEqual(shown.labels.map((l) => l.text), ["Ser 195", "His 57", "His 40"]);
});

test("label SEL adds its residues' labels, each residue once, answering how many residues", () => {
  const { run, shown, session, scene } = setUp();
  assert.deepEqual(run("label resn HIS"), { ok: true, text: "label · 2 residues" });
  assert.deepEqual(shown.labels, [{ anchor: 1, text: "His 57" }, { anchor: 4, text: "His 40" }]);
  // Labelled again: the same answer, nothing added, the very same labels.
  const before = shown.labels;
  assert.deepEqual(run("label resn HIS"), { ok: true, text: "label · 2 residues" });
  assert.equal(shown.labels, before);
  // `selected` names the saved selection.
  assert.deepEqual(run("label selected"), { ok: false, position: 6, message: "there is no selection" });
  session.setSelection({ scene, mask: new Uint8Array([0, 0, 0, 1, 0]), atoms: 1, residues: 1, text: "name OG" });
  assert.deepEqual(run("label selected"), { ok: true, text: "label · 1 residue" });
  assert.deepEqual(shown.labels.at(-1), { anchor: 2, text: "Ser 195" });
  assert.deepEqual(run("label"), { ok: true, text: "label · 3 labels" });
  // A selection that does not parse is refused.
  const refused = run("label resn");
  assert.equal(refused?.ok, false);
});

test("session lines: 'label index I' per residue label, a `selected` operand written as its atom, given again alike", () => {
  const { run, shown, session, scene } = setUp();
  assert.deepEqual(shown.sessionLines(), []);
  run("label resn HIS");
  // A label made from `selected` is written by its anchor atom: the line never depends on the selection of the moment.
  session.setSelection({ scene, mask: new Uint8Array([0, 0, 0, 1, 0]), atoms: 1, residues: 1, text: "name OG" });
  run("label selected");
  const lines = shown.sessionLines();
  assert.deepEqual(lines, ["label index 1", "label index 4", "label index 2"]);
  session.setSelection({ scene, mask: new Uint8Array([1, 0, 0, 0, 0]), atoms: 1, residues: 1, text: "name N" });
  assert.deepEqual(shown.sessionLines(), lines);
  // The lines given again, on the same scene, make the same labels.
  const again = setUp();
  for (const line of lines) assert.deepEqual(again.run(line), { ok: true, text: "label · 1 residue" });
  assert.deepEqual(again.shown.labels, shown.labels);
  assert.deepEqual(again.shown.sessionLines(), lines);
  // A midpoint label (two atoms) has no line; label off leaves none.
  shown.set([...shown.labels, { anchor: [0, 3], text: "3.00 Å" }]);
  assert.equal(shown.labels.length, 4);
  assert.deepEqual(shown.sessionLines(), lines);
  assert.deepEqual(labelSessionLines([{ anchor: [0, 3], text: "x" }, { anchor: 7, text: "y" }]), ["label index 7"]);
  run("label off");
  assert.deepEqual(shown.sessionLines(), []);
});

test("label off removes them all, answering 'label · off'", () => {
  const { run, shown } = setUp();
  run("label resn HIS");
  assert.deepEqual(run("label off"), { ok: true, text: "label · off" });
  assert.deepEqual(shown.labels, []);
  assert.deepEqual(run("label"), { ok: true, text: "label · none" });
  assert.deepEqual(run("LABEL OFF"), { ok: true, text: "label · off" });
});

test("label SEL and label off are undo steps; label alone is not", () => {
  const { run, shown } = setUp();
  run("label resn HIS");
  run("label");
  run("label off");
  assert.deepEqual(run("undo"), { ok: true, text: "undo · label off" });
  assert.equal(shown.labels.length, 2);
  assert.deepEqual(run("undo"), { ok: true, text: "undo · label resn HIS" });
  assert.equal(shown.labels.length, 0);
  assert.deepEqual(run("undo"), { ok: false, position: 0, message: "nothing to undo" });
  assert.deepEqual(run("redo"), { ok: true, text: "redo · label resn HIS" });
  assert.equal(shown.labels.length, 2);
  // `label off` with none shown changes nothing: no step.
  run("label off");
  run("label off");
  assert.deepEqual(run("undo"), { ok: true, text: "undo · label off" });
  assert.equal(shown.labels.length, 2);
});

test("the labels follow the installed scene: those whose atoms are gone drop; clear removes them all", () => {
  const { run, shown, session } = setUp();
  run("label all");
  assert.equal(shown.labels.length, 3);
  // A pose of three atoms takes the place of the scene: HIS 40's CA (atom 4) no longer exists.
  session.replace(session.objects[0].name, sample(3), () => []);
  assert.deepEqual(shown.labels.map((l) => l.text), ["His 57", "Ser 195"]);
  shown.set([{ anchor: 0, text: "His 57" }, { anchor: [1, 7], text: "far" }]);
  assert.deepEqual(shown.labels.map((l) => l.text), ["His 57"]);
  shown.clear();
  assert.deepEqual(run("label"), { ok: true, text: "label · none" });
});

test("the labels are carried object by object: closing an earlier object moves the later one's, drops its own", () => {
  const { run, shown, session } = setUp();
  run("label resn SER"); // SER 195's CA, atom 2 of 'scene'
  session.add({ name: "lig", kind: "structure", scene: sample(3) }); // atoms 5..7
  assert.deepEqual(shown.labels, [{ anchor: 2, text: "Ser 195" }]);
  shown.set([...shown.labels, { anchor: 7, text: "Ser 195" }, { anchor: [5, 7], text: "lig mid" }]);
  session.remove("scene");
  // 'scene' closed: its label goes (atom 2 is now another object's); lig's atoms are now 0..2.
  assert.deepEqual(shown.labels, [{ anchor: 2, text: "Ser 195" }, { anchor: [0, 2], text: "lig mid" }]);
});

test("the same structure twice: closing one drops its labels, and an object opened with its name gets none", () => {
  const { run, shown, session } = setUp();
  session.add({ name: "twin", kind: "structure", scene: sample() }); // atoms 5..9
  run("label object scene and resn SER");
  run("label object twin and resi 40");
  assert.deepEqual(shown.labels, [{ anchor: 2, text: "Ser 195" }, { anchor: 9, text: "His 40" }]);
  session.remove("scene");
  assert.deepEqual(shown.labels, [{ anchor: 4, text: "His 40" }]);
  session.add({ name: "scene", kind: "structure", scene: sample() });
  assert.deepEqual(shown.labels, [{ anchor: 4, text: "His 40" }]);
});

test("a residue label carried to a pose of other residues says the new residue", () => {
  // A nine-atom BEN 1 labelled; a ten-atom INH 2 pose takes its place.
  const { run, shown, session } = setUp(ligand("BEN", 1, 9));
  run("label all");
  assert.deepEqual(shown.labels, [{ anchor: 4, text: "BEN 1" }]);
  session.replace(session.objects[0].name, ligand("INH", 2, 10), () => []);
  assert.deepEqual(shown.labels, [{ anchor: 4, text: "INH 2" }]);
  const installed = session.installed;
  assert.ok(installed);
  assert.equal(shown.labels[0].text, residueLabels(installed, new Uint8Array(10).fill(1))[0].text);
  // A pose of the same residue changes nothing: the very same labels.
  const before = shown.labels;
  session.replace(session.objects[0].name, ligand("INH", 2, 10), () => []);
  assert.equal(shown.labels, before);
});

test("a second chain added changes no label's text: the picture says the chains, of those it lacks too", () => {
  const { run, shown, session } = setUp();
  run("label resn SER");
  shown.set([...shown.labels, { anchor: [0, 1], text: "mid" }]);
  session.add({ name: "chainB", kind: "structure", scene: sceneOf([["CA", "ALA", 1, "B"]]) });
  assert.deepEqual(shown.labels, [{ anchor: 2, text: "Ser 195" }, { anchor: [0, 1], text: "mid" }]);
  run("label name CA and chain B");
  assert.deepEqual(shown.labels.at(-1), { anchor: 5, text: "Ala 1" });
  // A picture whose names say their chains says those of the ones it lacks too.
  const figure = shown.figure(), [ser, , ala] = shown.labels;
  figure.lacks({ room: [withChain(session.installed!, ser)], view: [withChain(session.installed!, ala)], chains: true });
  assert.equal(figure.text(), "labels not drawn: 1 without room (Ser 195 (A)), 1 out of the view (Ala 1 (B))");
  session.remove("chainB");
  assert.deepEqual(shown.labels, [{ anchor: 2, text: "Ser 195" }, { anchor: [0, 1], text: "mid" }]);
});

/** The labels over a scene whose atoms drawn (one radius each, 0 hidden) and ribbons (one byte per residue) are given. */
function drawnAs(...radii: number[]) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
  session.install(sample());
  const atomsOf = (of: number[]) => new Float32Array(of.flatMap((r) => [0, 0, 0, r]));
  const now = { atoms: atomsOf(radii), ribbons: null as Uint8Array | null };
  const shown = registerLabelCommands(commands, { session, drawnAtoms: () => now.atoms, drawnRibbons: () => now.ribbons });
  const texts = () => {
    const { seen, hidden } = shown.drawn();
    return [seen, hidden].map((list) => list.map((l) => l.text));
  };
  return { shown, now, atomsOf, texts, run: (line: string) => commands.dispatch(line, "console") };
}

test("a residue's label is drawn while an atom of it or its ribbon is; else it is kept, and comes back with it", () => {
  const { shown, now, atomsOf, texts, run } = drawnAs(0, 0, 0, 1, 0); // SER 195's OG alone, not its anchor
  run("label all");
  assert.deepEqual(texts(), [["Ser 195"], ["His 57", "His 40"]]);
  assert.deepEqual(run("label"), { ok: true, text: "label · 3 labels" });
  assert.equal(shown.sessionLines().length, 3);
  now.ribbons = new Uint8Array([0, 0, 1]);
  assert.deepEqual(texts(), [["Ser 195", "His 40"], ["His 57"]]);
  now.atoms = atomsOf([1, 1, 1, 1, 1]);
  assert.deepEqual(texts(), [["His 57", "Ser 195", "His 40"], []]);
  assert.equal(shown.drawn().seen, shown.labels);
  // A label between two atoms is of no residue.
  now.atoms = atomsOf([0, 0, 0, 0, 0]);
  now.ribbons = null;
  shown.set([...shown.labels, { anchor: [0, 3], text: "mid" }]);
  assert.deepEqual(texts(), [["mid"], ["His 57", "Ser 195", "His 40"]]);
});

test("which labels are drawn is found once for each change of the labels or of what is drawn", () => {
  const { shown, now, atomsOf, run } = drawnAs(1, 1, 0, 0, 0);
  run("label all");
  let last = shown.drawn();
  const again = (change: () => void) => {
    change();
    const next = shown.drawn(), found = next !== last;
    last = next;
    return found && shown.drawn() === next;
  };
  assert.equal(shown.drawn(), last);
  assert.equal(again(() => { now.atoms = atomsOf([1, 1, 0, 0, 1]); }), true);
  assert.equal(again(() => { now.ribbons = new Uint8Array(3); }), true);
  assert.equal(again(() => { shown.set(shown.labels.slice(1)); }), true);
  assert.equal(again(() => undefined), false);
});

test("a figure says the labels it lacks, those there were as its render started", () => {
  const { shown, now, atomsOf, run } = drawnAs(1, 1, 1, 1, 0);
  run("label all");
  const figure = shown.figure(), [his, ser] = shown.labels;
  assert.equal(figure.text(), "labels not drawn: 1 of hidden atoms (His 40)");
  now.atoms = atomsOf([1, 1, 1, 1, 1]);
  run("label off");
  figure.lacks({ room: [ser], view: [his] });
  assert.equal(figure.text(),
    "labels not drawn: 1 without room (Ser 195), 1 out of the view (His 57), 1 of hidden atoms (His 40)");
  assert.equal(shown.figure().text(), null);
});

test("a residue already labelled, at any of its atoms, is not labelled again", () => {
  const { run, shown } = setUp();
  // SER 195 labelled at its OG (as a residue whose nearest atom moved would be).
  shown.set([{ anchor: 3, text: "Ser 195" }]);
  const before = shown.labels;
  assert.deepEqual(run("label resn SER"), { ok: true, text: "label · 1 residue" });
  assert.equal(shown.labels, before);
  assert.deepEqual(run("label"), { ok: true, text: "label · 1 label" });
});
