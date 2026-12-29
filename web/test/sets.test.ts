// The named sets' commands: define NAME = SEL, undefine NAME and sets (session/selection_commands.ts), and a set's
// name in the other commands' selections, focus among them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { build, DEFAULT_STYLE, type RuleSetting } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { Commands } from "../src/session/commands.ts";
import { registerClipCommands } from "../src/session/clip_commands.ts";
import { registerFocusCommands } from "../src/session/focus_commands.ts";
import { CommandError } from "../src/session/grammar.ts";
import { chosen, registerOrientCommand, registerSelectionCommands, registerSetCommands }
  from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { badSetName } from "../src/session/set_names.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";
import { fieldSelection } from "../src/ui/select_panel.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: ALA 1 (protein), 2-3: GLY 2 (protein), 4: WAT 3 (water), 5-6: UNL 4 (ligand). */
function sample(): Scene {
  const atoms: [string, string, number, number, string, [number, number, number]][] = [
    ["N", "ALA", 1, 7, "protein", [0, 0, 0]],
    ["CA", "ALA", 1, 6, "protein", [1, 0, 0]],
    ["N", "GLY", 2, 7, "protein", [2, 0, 0]],
    ["CA", "GLY", 2, 6, "protein", [3, 0, 0]],
    ["O", "WAT", 3, 8, "water", [10, 0, 0]],
    ["C1", "UNL", 4, 6, "ligand", [0, 3, 0]],
    ["O1", "UNL", 4, 8, "ligand", [0, 4, 0]],
  ];
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const residues: number[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) residues.push(a[2]);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [10, 4, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a[5])),
    elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((_, r) => residueTable.indexOf(atoms[residueIndex.indexOf(r)][1]))),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues),
  };
}

/** The selection, set, view, orient, clip and focus commands over a Session with the sample installed. */
function fixture() {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sample();
  session.install(scene);
  const commands = new Commands();
  registerSelectionCommands(commands, { session,
    addRule: (setting, text, mask) => session.addRule(setting, text, mask),
    removeRule: (k) => session.removeRule(k), resetRules: () => session.resetRules(),
    zoomTo: () => undefined,
    drawnAtoms: (s) => build(s, session.style, session.rules).atoms,
    describeSetting: (setting: RuleSetting) => setting.kind });
  registerSetCommands(commands, { session });
  registerViewCommands(commands, { session, changeStyle: () => undefined, changeLook: () => undefined,
    looks: ["studio"] });
  const camera = new Camera();
  registerOrientCommand(commands, { session, camera, occluders: () => new Float32Array(0) });
  registerClipCommands(commands, { session, camera, drawnAtoms: (s) => build(s, session.style, session.rules).atoms });
  registerFocusCommands(commands, { session });
  const run = (line: string) => commands.dispatch(line, "console");
  return { session, scene, commands, run };
}

test("define names the atoms SEL selects now, in its place when the name is taken (in any case, the new spelling)", () => {
  const { session, run } = fixture();
  assert.deepEqual(run("sets"), { ok: true, text: "sets · none" });
  assert.deepEqual(run("define lig = resn UNL"), { ok: true, text: "define lig · 2 atoms · 1 residues" });
  assert.deepEqual(run("define  near=within 1.5 of index 0"), { ok: true, text: "define near · 2 atoms · 1 residues" });
  assert.deepEqual(run("sets"), { ok: true, text: "sets · lig 2 · near 2" });
  assert.deepEqual(run("define LIG = resn UNL and elem C"), { ok: true, text: "define LIG · 1 atoms · 1 residues" });
  assert.deepEqual(run("sets"), { ok: true, text: "sets · LIG 1 · near 2" });
  assert.deepEqual(session.sets.map((s) => [s.name, s.text, Array.from(s.mask)]), [
    ["LIG", "resn UNL and elem C", [0, 0, 0, 0, 0, 1, 0]],
    ["near", "within 1.5 of index 0", [1, 1, 0, 0, 0, 0, 0]],
  ]);
});

test("a set's name works wherever a selection does; the text kept holds the set's text, never its name", () => {
  const { session, run } = fixture();
  run("define lig = resn UNL");
  assert.deepEqual(run("select lig"), run("select resn UNL"));
  run("select LIG");
  assert.equal(session.selection?.text, "resn UNL");
  run("select lig or resn WAT");
  assert.equal(session.selection?.text, "(resn UNL) or resn WAT");
  assert.deepEqual(Array.from(session.selection!.mask), [0, 0, 0, 0, 1, 1, 1]);
  assert.equal(run("color red, byres within 4 of lig")?.ok, true);
  assert.equal(session.rules.at(-1)?.text, "byres within 4 of (resn UNL)");
  // `selected` and the sets together, the set being defined among them as it was before.
  run("select resn WAT");
  assert.deepEqual(run("define lig = lig or selected"), { ok: true, text: "define lig · 3 atoms · 2 residues" });
  assert.equal(session.setNamed("lig")?.text, "(resn UNL) or (resn WAT)");
  // `selected` alone keeps the saved text; a name alone keeps the set's.
  assert.deepEqual(run("define w = selected"), { ok: true, text: "define w · 1 atoms · 1 residues" });
  assert.equal(session.setNamed("w")?.text, "resn WAT");
});

test("a set is its atoms, not its words: redefining or removing one leaves what was made through it", () => {
  const { session, run } = fixture();
  run("define lig = resn UNL");
  run("define site = lig or resn ALA");
  run("color blue, lig");
  run("select lig");
  run("define lig = resn WAT");
  assert.deepEqual(run("undefine Lig"), { ok: true, text: "undefine lig" });
  assert.equal(session.setNamed("site")?.text, "(resn UNL) or resn ALA");
  assert.deepEqual(Array.from(session.setNamed("site")!.mask), [1, 1, 0, 0, 0, 1, 1]);
  assert.equal(session.rules.at(-1)?.text, "resn UNL");
  assert.equal(session.selection?.text, "resn UNL");
  assert.deepEqual(run("sets"), { ok: true, text: "sets · site 4" });
});

test("bad names, a set of no atoms, a missing '=' or SEL, unknown names and extra words are refused", () => {
  const { session, run } = fixture();
  for (const [line, position, words] of [
    ["define and = protein", 7, "'and' cannot name a set: it is a word of the selection language"],
    ["define RESN = protein", 7, "'RESN' cannot name a set: it is a word of the selection language"],
    ["define protein = protein", 7, "'protein' cannot name a set: it is a word of the selection language"],
    ["define 3x = protein", 7, "'3x' cannot name a set: a name starts with a letter"],
    ["define a-b = protein", 7, "'a-b' cannot name a set: a name holds only letters, digits and '_'"],
    [`define ${"a".repeat(33)} = protein`, 7, "cannot name a set: a name has at most 32 characters"],
    ["define", 6, "'define' needs NAME = SEL"],
    ["define lig", 10, "'define' needs NAME = SEL"],
    ["define lig resn UNL", 11, "'define' needs NAME = SEL"],
    ["define lig =", 12, "'define' needs NAME = SEL"],
    ["define lig = resn ZZZ", 13, "'resn ZZZ' selects no atoms"],
    ["define lig = nowhere", 13, "unknown word 'nowhere' where a selection starts"],
    ["select protein and nowhere", 19, "unknown word 'nowhere' where a selection starts"],
    ["undefine nowhere", 9, "there is no set 'nowhere'"],
    ["undefine", 8, "'undefine' needs NAME"],
    ["sets all", 5, "'sets' takes nothing after it"],
  ] as [string, number, string][]) {
    const result = run(line);
    assert.equal(result?.ok, false, line);
    if (result && !result.ok) {
      assert.equal(result.position, position, line);
      assert.ok(result.message.includes(words), `${line}: ${result.message}`);
    }
  }
  assert.deepEqual(session.sets, []);
});

test("focus on a set adds the rules focus on its text adds", () => {
  const named = fixture();
  named.run("define lig = resn UNL");
  const plain = fixture();
  const a = named.run("focus lig"), b = plain.run("focus resn UNL");
  assert.equal(a?.ok, true);
  assert.deepEqual(a, b);
  assert.deepEqual(named.session.rules.map((r) => [r.kind, r.text]), plain.session.rules.map((r) => [r.kind, r.text]));
  assert.ok(named.session.rules.every((r) => !/\blig\b/.test(r.text)));
});

test("badSetName says why a word cannot name a set, or null", () => {
  assert.equal(badSetName("pocket_2"), null);
  assert.equal(badSetName("Site"), null);
  assert.equal(badSetName("within"), "it is a word of the selection language");
  assert.equal(badSetName("_x"), "a name starts with a letter");
  assert.equal(badSetName("Back"), "a command reads it in place of a selection");
  assert.equal(badSetName("CARTOON"), "a command reads it in place of a selection");
});

test("focus on a set uses the set's atoms in every line, even when its text would now select others", () => {
  const { session, scene, run } = fixture();
  assert.deepEqual(run("define near = within 1.5 of index 5"), { ok: true, text: "define near · 2 atoms · 1 residues" });
  // The ligand's oxygen moves away: `within 1.5 of index 5` now selects the carbon alone; the set keeps both.
  scene.positions.set([0, 9, 0], 6 * 3);
  assert.deepEqual(run("focus near"), { ok: true, text: "focus · 2 atoms · 2 residues within 5 Å" });
  const ligand = session.rules.filter((r) => r.kind === "representation" && r.value === "licorice").at(-1);
  assert.ok(ligand);
  assert.equal(ligand.text, "within 1.5 of index 5");
  assert.deepEqual(Array.from(ligand.mask), Array.from(session.setNamed("near")!.mask));
  // Each line's text holds the set's text, never its name, and never in a second pair of parentheses.
  assert.ok(session.rules.every((r) => !/\bnear\b/.test(r.text) && !r.text.includes("((")), String(session.rules.map((r) => r.text)));
});

test("the words a command reads in place of a selection name no set, so a command line keeps its meaning", () => {
  const { session, run } = fixture();
  for (const word of ["back", "Off", "on", "color", "Cartoon", "partners", "DISTANCES", "atoms", "Surface", "only", "Possible"]) {
    assert.deepEqual(run(`define ${word} = resn UNL`), { ok: false, position: 7,
      message: `'${word}' cannot name a set: a command reads it in place of a selection` }, word);
  }
  assert.deepEqual(session.sets, []);
  // `select back` still goes back, `clip off` still removes the plane, `hide cartoon` still hides the ribbon.
  assert.deepEqual(run("select back"), { ok: false, position: 7, message: "no earlier selection" });
  assert.deepEqual(run("clip off"), { ok: true, text: "clip · off" });
  const hidden = run("hide cartoon");
  assert.equal(hidden?.ok, true, JSON.stringify(hidden));
  assert.deepEqual(session.rules.map((r) => [r.kind, r.text]), [["cartoon", "all"]]);
});

test("the selection field reads `selected` alone at its word, spaces aside, and any other text whole", () => {
  assert.deepEqual(fieldSelection("  Selected "), { text: "Selected", position: 2, current: true, parsed: null });
  const pocket = fieldSelection(" pocket and protein");
  assert.equal(pocket.position, 0);
  assert.equal(pocket.current, false);
  assert.equal(pocket.parsed?.kind, "and");
  // With no selection, the error stands at the word.
  const { session } = fixture();
  assert.throws(() => chosen({ session }, fieldSelection("  selected")),
    (e: unknown) => e instanceof CommandError && e.position === 2 && e.message === "there is no selection");
});

test("a set's name alone in parentheses, spaces aside, takes its text without a second pair", () => {
  const { session, run } = fixture();
  run("define pocket = resn ALA");
  run("select protein and ( pocket )");
  assert.equal(session.selection?.text, "protein and ( resn ALA )");
  run("select protein and (pocket)");
  assert.equal(session.selection?.text, "protein and (resn ALA)");
  run("select (pocket or resn GLY)");
  assert.equal(session.selection?.text, "((resn ALA) or resn GLY)");
});
