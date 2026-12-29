import assert from "node:assert/strict";
import { test } from "node:test";
import type { Loaded } from "../src/app/content.ts";
import { Camera } from "../src/core/camera.ts";
import { build, DEFAULT_STYLE, type RuleSetting, surfaceChainColors } from "../src/core/palette.ts";
import { registerClipCommands } from "../src/session/clip_commands.ts";
import type { Scene } from "../src/core/scene.ts";
import { nameObject } from "../src/core/objects.ts";
import { parseSelection, selectAtoms, SelectionError } from "../src/core/select.ts";
import { type CommandOrigin, Commands } from "../src/session/commands.ts";
import { FOCUS_MAX_ATOMS, ionsOf, pocketOf, registerFocusCommands, ruleLines, viewLines } from "../src/session/focus_commands.ts";
import { CommandError, parseCommand } from "../src/session/grammar.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { Poses } from "../src/session/pose_browser.ts";
import { registerOrientCommand, registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** An atom: its name, its residue's name and number, its element, its category and where it is. */
type Atom = [name: string, residue: string, number: number, element: number, category: string, at: [number, number, number]];

/**
 * 0-1: ALA 1 and 2-3: GLY 2, protein next to the ligand; 4: LEU 3, protein far from it; 5: WAT 4, far water; 6: NA 5,
 * an ion next to the ligand; 7-8: UNL 6, the ligand (a carbon and an oxygen). With `sideChain`, ALA 1 has a CB too,
 * after its CA (every later atom one further on): a pocket carbon that is not a CA.
 */
function sample(sideChain = false): Scene {
  return sceneOf([
    ["N", "ALA", 1, 7, "protein", [0, 0, 0]],
    ["CA", "ALA", 1, 6, "protein", [1, 0, 0]],
    ...(sideChain ? [["CB", "ALA", 1, 6, "protein", [1, 1, 0]] as Atom] : []),
    ["N", "GLY", 2, 7, "protein", [2, 0, 0]],
    ["CA", "GLY", 2, 6, "protein", [3, 0, 0]],
    ["CA", "LEU", 3, 6, "protein", [30, 0, 0]],
    ["O", "WAT", 4, 8, "water", [10, 0, 0]],
    ["NA", "NA", 5, 11, "ion", [0, 7, 0]],
    ["C1", "UNL", 6, 6, "ligand", [0, 3, 0]],
    ["O1", "UNL", 6, 8, "ligand", [0, 4, 0]],
  ]);
}

/** What the answer to a focus on the sample's ligand says of the ion next to it: 3 Å from its oxygen. */
const WITH_ION = " · with A:NA 5 · NA (3.00 Å)";

/** A scene of these atoms, all in chain A, those of a residue together. */
function sceneOf(atoms: Atom[]): Scene {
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
      bounds: [[0, 0, 0], [30, 7, 0]], box: null, categories: CATEGORIES,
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

/** The lines `focus resn BEN` must run on trypsin, as the focus gate types them by hand; the two colour lines name
 * the part atoms, so that the cartoon and a surface keep their colourings. */
const BEN = [
  "style cartoon",
  "draw licorice, byres within 5 of (resn BEN) and (protein or nucleic) and not (resn BEN)",
  "color #8d99a8, byres within 5 of (resn BEN) and (protein or nucleic) and not (resn BEN) and elem C, atoms",
  "draw licorice, resn BEN",
  "color #12b5a5, (resn BEN) and elem C, atoms",
  "hide (water or ion) and not within 5 of (resn BEN)",
  "orient resn BEN",
  "zoom byres within 5 of (resn BEN)",
  "clip byres within 5 of (resn BEN)",
  "select resn BEN",
];

/** The lines `focus s` dispatches where nothing of s nor of its pocket is hidden; with `ions` beside, the one that shows them. */
const focusLines = (s: string, ions = false): string[] =>
  [...ruleLines(s), ...(ions ? [`show ${ionsOf(s)}`] : []), ...viewLines(s)];

/** The commands focus dispatches, as fakes answering 'ok' (or the error given for a line), and focus on a Session
 * with the sample installed; every line dispatched is recorded with its origin. */
function fakeFocus(fail: Record<string, CommandError> = {}) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sample();
  session.install(scene);
  const commands = new Commands();
  for (const name of ["style", "draw", "color", "hide", "show", "orient", "zoom", "clip", "select"]) {
    commands.register<string>({ name, usage: name, summary: name, parse: (line) => line, run: (line) => {
      if (Object.hasOwn(fail, line)) throw fail[line];
      return "ok";
    } });
  }
  registerFocusCommands(commands, { session, drawnAtoms: (s) => new Float32Array(s.header.atoms * 4).fill(1) }); // all drawn
  const told: [string, CommandOrigin][] = [];
  commands.onDispatch((line, origin) => told.push([line, origin]));
  return { session, scene, commands, told };
}

test("the ten lines, for any SEL: those the gate types by hand for resn BEN", () => {
  assert.deepEqual(focusLines("resn BEN"), BEN);
  assert.equal(focusLines("resn UNL").length, 10);
  // Every line but the style's, the orient's and the clip's reads as a selection command; the orient's comes just
  // before the zoom, the clip's between zoom and select.
  const lines = focusLines("resn UNL or selected");
  assert.deepEqual(lines.slice(5, 10), ["hide (water or ion) and not within 5 of (resn UNL or selected)",
    "orient resn UNL or selected", "zoom byres within 5 of (resn UNL or selected)",
    "clip byres within 5 of (resn UNL or selected)", "select resn UNL or selected"]);
  for (const line of lines.filter((l, k) => k > 0 && !l.startsWith("clip ") && !l.startsWith("orient "))) {
    assert.doesNotThrow(() => parseCommand(line), line);
  }
});

test("with an ion beside SEL, one line more: it is drawn, after the far ones are hidden", () => {
  const lines = focusLines("resn BEN", true);
  assert.equal(lines[6], "show ion and byres within 5 of (resn BEN) and not (resn BEN)");
  assert.deepEqual(lines.filter((_, k) => k !== 6), BEN);
});

test("focus SEL dispatches its lines, in order, with the origin focus, then answers its counts", () => {
  const { commands, told } = fakeFocus();
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"),
    { ok: true, text: `focus · 2 atoms · 2 residues within 5 Å${WITH_ION}` });
  assert.deepEqual(told, [...focusLines("resn UNL", true).map((line) => [line, "focus"]), ["focus resn UNL", "console"]]);
  // The selection's text is SEL trimmed, as written.
  told.length = 0;
  assert.deepEqual(commands.dispatch("  FOCUS   resn UNL and elem C  ", "panel"),
    { ok: true, text: "focus · 1 atoms · 2 residues within 5 Å · with A:NA 5 · NA (4.00 Å)" });
  assert.deepEqual(told.slice(0, -1).map(([line]) => line), focusLines("resn UNL and elem C", true));
});

test("a line failing stops focus there, and focus answers its error", () => {
  const lines = focusLines("resn UNL");
  const { commands, told } = fakeFocus({ [lines[5]]: new CommandError("nope", 3) });
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"), { ok: false, position: 3, message: "nope" });
  assert.deepEqual(told, [...lines.slice(0, 6).map((line) => [line, "focus"]), ["focus resn UNL", "console"]]);
  // An unknown command stops it too: a registry without the style command.
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(sample());
  const bare = new Commands();
  registerFocusCommands(bare, { session });
  assert.deepEqual(bare.dispatch("focus resn UNL", "console"),
    { ok: false, position: 0, message: "unknown command 'style': `help` lists them" });
});

test("focus without a selection, with one that does not parse or selects nothing: an error, nothing dispatched", () => {
  const { commands, told } = fakeFocus();
  const error = (() => {
    try {
      parseSelection("(");
    } catch (e) {
      if (e instanceof SelectionError) return e;
    }
    throw new Error("'(' parses");
  })();
  for (const [line, position, message] of [
    ["focus", 0, "'focus' needs a selection"],
    ["  focus   ", 2, "'focus' needs a selection"],
    ["focus (", 6 + error.position, error.message],
    ["focus resn XYZ", 6, "'resn XYZ' selects no atoms"],
    ["focus  resn XYZ and protein ", 7, "'resn XYZ and protein' selects no atoms"],
    ["focus selected", 6, "there is no selection"],
    ["focus protein or selected", 17, "there is no selection"],
  ] as [string, number, string][]) {
    told.length = 0;
    assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position, message }, line);
    assert.deepEqual(told, [[line, "console"]], line);
  }
  // No scene shown.
  const empty = new Commands();
  registerFocusCommands(empty, { session: new Session({ ...DEFAULT_STYLE }, "studio") });
  assert.deepEqual(empty.dispatch("focus resn UNL", "console"), { ok: false, position: 0, message: "no scene is shown" });
  assert.deepEqual(empty.dispatch("focus selected", "console"),
    { ok: false, position: 6, message: "there is no selection" });
});

/** A ligand UNL 1 of n carbons in a row 1 Å apart, and a protein ALA 2 of one atom far from it. */
function ligandOf(n: number): Scene {
  const atoms = n + 1;
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "ligand", atoms, bonds: 0, residues: 2,
      bounds: [[0, 0, 0], [1000, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: ["C1", "CA"], residues: ["UNL", "ALA"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(Array.from({ length: atoms }, (_, i) => [i < n ? i : 1000, 0, 0]).flat()),
    elements: new Uint8Array(atoms).fill(6),
    categories: new Uint8Array(atoms).fill(CATEGORIES.indexOf("ligand")).fill(CATEGORIES.indexOf("protein"), n),
    radii: new Float32Array(atoms).fill(1.5),
    residueIndex: new Uint32Array(atoms).fill(1, n),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms).fill(1, n),
    residueNames: new Uint16Array([0, 1]),
    residueChains: new Uint16Array(2),
    residueNumbers: new Int32Array([1, 2]),
  };
}

test("focus takes at most FOCUS_MAX_ATOMS (300) atoms: at 301 it is refused, dispatching nothing", () => {
  assert.equal(FOCUS_MAX_ATOMS, 300);
  const { session, commands, told } = fakeFocus();
  session.install(ligandOf(300));
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"),
    { ok: true, text: "focus · 300 atoms · 0 residues within 5 Å" });
  assert.deepEqual(told, [...focusLines("resn UNL").map((line) => [line, "focus"]), ["focus resn UNL", "console"]]);
  session.install(ligandOf(301));
  for (const [line, origin, position, text] of [
    ["focus resn UNL", "console", 6, "resn UNL"],
    ["focus  all ", "panel", 7, "all"],
  ] as [string, CommandOrigin, number, string][]) {
    told.length = 0;
    const atoms = text === "all" ? 302 : 301;
    assert.deepEqual(commands.dispatch(line, origin), { ok: false, position,
      message: `focus is for a ligand or a few residues: ${text} selects ${atoms} atoms (at most 300); use zoom` });
    assert.deepEqual(told, [[line, origin]], line);
  }
});

test("focus selected, as the Focus button and the f key send it, is refused past 300 atoms, changing nothing", () => {
  const { session, commands, told } = realFocus();
  const scene = ligandOf(301);
  session.install(scene);
  assert.equal(commands.dispatch("select resn UNL", "console")?.ok, true);
  assert.equal(commands.dispatch("color red, resn ALA", "console")?.ok, true);
  const rules = session.rules, style = session.style, selection = session.selection;
  told.length = 0;
  for (const origin of ["panel", "key"] as CommandOrigin[]) {
    assert.deepEqual(commands.dispatch("focus selected", origin), { ok: false, position: 6,
      message: "focus is for a ligand or a few residues: selected selects 301 atoms (at most 300); use zoom" });
  }
  assert.deepEqual(told, [["focus selected", "panel", false], ["focus selected", "key", false]]);
  assert.equal(session.rules, rules);
  assert.equal(session.style, style);
  assert.equal(session.selection, selection);
});

/** focus over the real selection and view commands, on a Session with this scene installed. */
function realFocus(scene: Scene = sample(), drawn?: (scene: Scene, session: Session) => Float32Array) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(scene);
  const commands = new Commands();
  const zooms: number[][] = [];
  const styles: unknown[] = [];
  registerSelectionCommands(commands, { session,
    addRule: (setting, text, mask) => session.addRule(setting, text, mask),
    removeRule: (k) => session.removeRule(k), resetRules: () => session.resetRules(),
    zoomTo: (_, mask) => zooms.push(Array.from(mask)),
    drawnAtoms: (s) => new Float32Array(s.header.atoms * 4),
    describeSetting: (setting: RuleSetting) => setting.kind });
  registerViewCommands(commands, { session, changeStyle: (style) => styles.push(style), changeLook: () => undefined,
    looks: ["studio"] });
  const camera = new Camera();
  camera.target = [0, 3.5, 0];
  // orient looks past every atom not in SEL.
  registerOrientCommand(commands, { session, camera, occluders: (s, mask) => Float32Array.from(
    Array.from({ length: s.header.atoms }, (_, i) => i).filter((i) => !mask[i])
      .flatMap((i) => [s.positions[i * 3], s.positions[i * 3 + 1], s.positions[i * 3 + 2]])) });
  registerClipCommands(commands, { session, camera, drawnAtoms: (s) => build(s, session.style, session.rules).atoms });
  registerFocusCommands(commands, { session, ...(drawn ? { drawnAtoms: (s: Scene) => drawn(s, session) } : {}) });
  const told: [string, CommandOrigin, boolean][] = [];
  commands.onDispatch((line, origin, result) => told.push([line, origin, result?.ok === true]));
  return { session, scene, commands, zooms, styles, told, camera };
}

test("on the real commands: the rules, the frame and the selection, and the counts of a small scene", () => {
  const { session, commands, zooms, styles, told, camera } = realFocus();
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"),
    { ok: true, text: `focus · 2 atoms · 2 residues within 5 Å${WITH_ION}` });
  assert.ok(told.every(([, , ok]) => ok));
  // The plane in front of the pocket whole: the farthest of its atoms from the target (the fake zoom leaves it at the
  // ligand's middle), GLY 2's CA, as drawn, plus 1.5 Å.
  const radii = build(session.installed!, session.style, session.rules).atoms;
  assert.ok(Math.abs((camera.front ?? 0) - (Math.hypot(3, 3.5) + radii[3 * 4 + 3] + 1.5)) < 1e-6, `front ${camera.front}`);
  assert.equal(styles.length, 1);
  const pocket = "byres within 5 of (resn UNL) and (protein or nucleic) and not (resn UNL)";
  assert.deepEqual(session.rules.map((r) => [r.kind, r.value, r.text]), [
    ["representation", "licorice", pocket],
    ["color", [141, 153, 168], `${pocket} and elem C`],
    ["representation", "licorice", "resn UNL"],
    ["color", [18, 181, 165], "(resn UNL) and elem C"],
    ["show", false, "(water or ion) and not within 5 of (resn UNL)"],
    ["show", true, "ion and byres within 5 of (resn UNL) and not (resn UNL)"],
  ]);
  // The pocket's atoms; its carbons; the ligand; its carbon; the far water, not the near ion; that ion, which is drawn.
  assert.ok(radii[6 * 4 + 3] > 0);
  assert.deepEqual(session.rules.map((r) => Array.from(r.mask)), [
    [1, 1, 1, 1, 0, 0, 0, 0, 0],
    [0, 1, 0, 1, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 1, 1],
    [0, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0, 1, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 1, 0, 0],
  ]);
  // Framed: the residues within 5 Å, the ligand and the ion among them.
  assert.deepEqual(zooms, [[1, 1, 1, 1, 0, 0, 1, 1, 1]]);
  assert.equal(session.selection?.text, "resn UNL");
  assert.equal(session.selection?.atoms, 2);
  assert.equal(session.selection?.residues, 1);
});

test("focus's two colour lines name the part atoms: the cartoon's and the surface's colourings are untouched", () => {
  for (const s of ["resn BEN", "resn UNL or selected"]) {
    const lines = focusLines(s).filter((line) => line.startsWith("color "));
    assert.deepEqual(lines, [`color #8d99a8, ${pocketOf(s)} and elem C, atoms`,
      `color #12b5a5, (${s}) and elem C, atoms`]);
    for (const line of lines) {
      assert.ok(line.endsWith(", atoms"), line);
      const parsed = parseCommand(line);
      assert.equal(parsed?.kind === "color" && "part" in parsed ? parsed.part : null, "atoms", line);
    }
  }
  // With a pocket carbon that is not a CA (ALA 1's CB, atom 2): both colour rules added, each on the part atoms.
  const { session, commands } = realFocus();
  const scene = sample(true);
  session.install(scene);
  assert.equal(commands.dispatch("focus resn UNL", "console")?.ok, true);
  const colours = session.rules.filter((r) => r.kind === "color");
  assert.deepEqual(colours.map((r) => [r.kind === "color" ? r.part : null, r.text, Array.from(r.mask)]), [
    ["atoms", `${pocketOf("resn UNL")} and elem C`, [0, 1, 1, 0, 1, 0, 0, 0, 0, 0]],
    ["atoms", "(resn UNL) and elem C", [0, 0, 0, 0, 0, 0, 0, 0, 1, 0]],
  ]);
  // The cartoon's and the surface's colourings are those without focus's colour rules; the atoms' differ at the
  // pocket's carbons and the ligand's only.
  const others = session.rules.filter((r) => r.kind !== "color");
  const focused = build(scene, session.style, session.rules), plain = build(scene, session.style, others);
  assert.deepEqual(focused.cartoonColors, plain.cartoonColors);
  assert.deepEqual(focused.surfaceColors, plain.surfaceColors);
  assert.deepEqual(surfaceChainColors(scene, session.rules), surfaceChainColors(scene, others));
  assert.deepEqual(Array.from(focused.colors, (c, i) => c === plain.colors[i] ? -1 : i).filter((i) => i >= 0), [1, 2, 4, 8]);
  // The same rules without a part would stain the surface's chain colouring.
  const unparted = session.rules.map((r) => {
    if (r.kind !== "color") return r;
    const copy = { ...r };
    delete copy.part;
    return copy;
  });
  assert.notDeepEqual(surfaceChainColors(scene, unparted), surfaceChainColors(scene, others));
});

test("focus again on the same atoms leaves the rules its last run added, and shows and looks again: the same rules", () => {
  const { session, commands, told } = realFocus();
  const answer = { ok: true, text: `focus · 2 atoms · 2 residues within 5 Å${WITH_ION}` };
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"), answer);
  const rules = () => session.rules.map((r) => [r.kind, r.value, r.text, Array.from(r.mask)]);
  const first = rules();
  assert.equal(first.length, 6);
  told.length = 0;
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"), answer);
  assert.deepEqual(rules(), first);
  assert.deepEqual(told, [
    ...["remove 6", "style cartoon", `show ${ionsOf("resn UNL")}`, ...viewLines("resn UNL")].map((line) => [line, "focus", true]),
    ["focus resn UNL", "console", true],
  ]);
  // A third time, the same again.
  assert.deepEqual(commands.dispatch("focus resn UNL", "panel"), answer);
  assert.deepEqual(rules(), first);
});

test("focus again keeps the rules a person added in between, and those focus added that a person removed stay gone", () => {
  const { session, commands, told } = realFocus();
  commands.dispatch("focus resn UNL", "console");
  assert.deepEqual(commands.dispatch("hide name NA", "console"), { ok: true, text: "show · 1 atoms" });
  told.length = 0;
  commands.dispatch("focus resn UNL", "console");
  assert.deepEqual(told.slice(0, 2).map(([line]) => line), ["remove 6", "style cartoon"]);
  const pocket = pocketOf("resn UNL");
  assert.deepEqual(session.rules.map((r) => r.text), [pocket, `${pocket} and elem C`, "resn UNL", "(resn UNL) and elem C",
    "(water or ion) and not within 5 of (resn UNL)", "name NA", ionsOf("resn UNL")]);
  // A person removes one of focus's rules; focus on another selection removes only the others.
  assert.equal(commands.dispatch("remove 2", "console")?.ok, true);
  told.length = 0;
  assert.deepEqual(commands.dispatch("focus resn UNL and elem C", "console"),
    { ok: true, text: "focus · 1 atoms · 2 residues within 5 Å · with A:NA 5 · NA (4.00 Å)" });
  assert.deepEqual(told.slice(0, 5).map(([line]) => line), ["remove 6", "remove 4", "remove 3", "remove 2", "remove 1"]);
  assert.equal(told[5][0], "style cartoon");
  const s = "resn UNL and elem C";
  assert.deepEqual(session.rules.map((r) => r.text), ["name NA", pocketOf(s), `${pocketOf(s)} and elem C`, s, `(${s}) and elem C`,
    `(water or ion) and not within 5 of (${s})`, ionsOf(s)]);
  // A focus whose SEL does not parse or selects nothing removes nothing.
  const before = session.rules;
  told.length = 0;
  assert.equal(commands.dispatch("focus resn XYZ", "console")?.ok, false);
  assert.equal(commands.dispatch("focus (", "console")?.ok, false);
  assert.deepEqual(told.map(([line]) => line), ["focus resn XYZ", "focus ("]);
  assert.equal(session.rules, before);
  // After a reset, nothing of the last focus is left to remove.
  commands.dispatch("reset", "console");
  told.length = 0;
  commands.dispatch("focus resn UNL", "console");
  assert.equal(told[0][0], "style cartoon");
  assert.deepEqual(rules(session), [pocket, `${pocket} and elem C`, "resn UNL", "(resn UNL) and elem C",
    "(water or ion) and not within 5 of (resn UNL)", ionsOf("resn UNL")]);
});

test("after an undo gives back an earlier focus's rules, focus again removes those, and keeps the person's", () => {
  const { session, commands, camera } = realFocus();
  const history = new History({
    read: () => ({ style: session.style, look: session.look, rules: session.rules, front: camera.front }),
    apply: (state) => {
      if (state.rules !== session.rules) session.setRules(state.rules);
      if (state.front !== camera.front) camera.setFront(state.front);
    },
  });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  commands.dispatch("focus resn UNL", "console");
  assert.equal(session.rules.length, 6);
  commands.dispatch("hide name NA", "console");
  const person = session.rules[6];
  assert.equal(session.rules.length, 7);
  commands.dispatch("focus resn UNL and elem C", "console");
  assert.equal(session.rules.length, 7);
  assert.equal(commands.dispatch("undo", "console")?.ok, true);
  assert.equal(session.rules.length, 7);
  assert.deepEqual(commands.dispatch("focus resn UNL and elem C", "console"),
    { ok: true, text: "focus · 1 atoms · 2 residues within 5 Å · with A:NA 5 · NA (4.00 Å)" });
  assert.equal(session.rules.length, 7);
  assert.equal(session.rules[0], person);
  const s = "resn UNL and elem C";
  assert.deepEqual(rules(session), ["name NA", pocketOf(s), `${pocketOf(s)} and elem C`, s, `(${s}) and elem C`,
    `(water or ion) and not within 5 of (${s})`, ionsOf(s)]);
  // And again after a redo of the focus undone: its rules are focus's too.
  assert.equal(commands.dispatch("undo", "console")?.ok, true);
  assert.equal(commands.dispatch("redo", "console")?.ok, true);
  commands.dispatch("focus resn UNL", "console");
  assert.equal(session.rules.length, 7);
  assert.equal(session.rules[0], person);
});

/** The texts of the session's rules. */
function rules(session: Session): string[] {
  return session.rules.map((r) => r.text);
}

test("focus selected works through the `selected` term, with the saved selection", () => {
  const { session, commands, zooms, told } = realFocus();
  assert.equal(commands.dispatch("select resn UNL", "console")?.ok, true);
  const saved = session.selection;
  told.length = 0;
  assert.deepEqual(commands.dispatch("focus selected", "key"),
    { ok: true, text: `focus · 2 atoms · 2 residues within 5 Å${WITH_ION}` });
  assert.deepEqual(told.map(([line, origin]) => [line, origin]),
    [...focusLines("selected", true).map((line) => [line, "focus"]), ["focus selected", "key"]]);
  assert.ok(told.every(([, , ok]) => ok));
  assert.deepEqual(session.rules.map((r) => r.text), [
    "byres within 5 of ((resn UNL)) and (protein or nucleic) and not ((resn UNL))",
    "byres within 5 of ((resn UNL)) and (protein or nucleic) and not ((resn UNL)) and elem C",
    "resn UNL",
    "((resn UNL)) and elem C",
    "(water or ion) and not within 5 of ((resn UNL))",
    "ion and byres within 5 of ((resn UNL)) and not ((resn UNL))",
  ]);
  assert.deepEqual(zooms, [[1, 1, 1, 1, 0, 0, 1, 1, 1]]);
  assert.equal(session.selection?.mask, saved?.mask);
  assert.equal(session.selection?.text, "resn UNL");
  // A selection of no atoms is refused at the word, nothing dispatched.
  assert.equal(commands.dispatch("select resn XYZ", "console")?.ok, true);
  told.length = 0;
  assert.deepEqual(commands.dispatch("focus selected", "panel"),
    { ok: false, position: 6, message: "'selected' selects no atoms" });
  assert.deepEqual(told.map(([line]) => line), ["focus selected"]);
});

/** A ligand of one atom among ions and waters, and a residue far from all. */
const AMONG: Atom[] = [["C1", "UNL", 6, 6, "ligand", [0, 0, 0]], ["CA", "LEU", 30, 6, "protein", [40, 0, 0]],
  ["MG", "MG", 10, 12, "ion", [4, 0, 0]], ["ZN", "ZN", 11, 30, "ion", [0, 2, 0]], ["NA", "NA", 12, 11, "ion", [0, 0, 3]],
  ["CA", "CA", 13, 20, "ion", [0, -4.5, 0]], ["CL", "CL", 15, 17, "ion", [9, 0, 0]],
  ["O", "WAT", 20, 8, "water", [4, 1, 0]], ["H1", "WAT", 20, 1, "water", [3.2, 0.8, 0]], // a hydrogen alone within 3.5 Å: not counted
  ["O", "WAT", 21, 8, "water", [0, 3.4, 0]], ["O", "WAT", 22, 8, "water", [0, 0, -3.4]]];

test("the ions beside are named, the nearest first, three at most; their rule comes once, and goes with the next focus", () => {
  const { session, commands } = realFocus(sceneOf(AMONG.slice(0, 7)));
  const shows = () => session.rules.filter((r) => r.kind === "show" && r.value).map((r) => [r.text, Array.from(r.mask).join("")]);
  const answer = { ok: true, text: "focus · 1 atoms · 0 residues within 5 Å · with A:ZN 11 · ZN (2.00 Å), A:NA 12 · NA (3.00 Å), "
    + "A:MG 10 · MG (4.00 Å) and 1 more" };
  for (let k = 0; k < 2; k++) {
    assert.deepEqual(commands.dispatch("focus resn UNL", "console"), answer);
    assert.deepEqual(shows(), [[ionsOf("resn UNL"), "0011110"]]);
  }
  assert.deepEqual(commands.dispatch("focus resi 30", "console"), { ok: true, text: "focus · 1 atoms · 0 residues within 5 Å" });
  assert.deepEqual(shows(), []);
  // An ion focused on is not beside itself.
  assert.match((commands.dispatch("focus resn CL", "console") as { text: string }).text, /5 Å · with A:MG 10 · MG \(5\.00 Å\)$/);
  const six = realFocus(sceneOf([...AMONG.slice(0, 7), ["K", "K", 14, 19, "ion", [0, 0, -4.9]]]));
  assert.match((six.commands.dispatch("focus resn UNL", "console") as { text: string }).text, / and 2 more$/);
});

test("a nucleotide beside is of the pocket; a ligand, a lipid and what is of no kind are named with the ions, as they are", () => {
  const { session, commands } = realFocus(sceneOf([...AMONG.slice(0, 2), ["C4'", "DA", 31, 6, "nucleic", [0, 4, 0]],
    ["C5'", "DA", 31, 6, "nucleic", [0, 8, 0]], ["ZN", "ZN", 11, 30, "ion", [0, 0, 2]],
    ["C9", "NAP", 40, 6, "ligand", [3, 0, 0]], ["O9", "NAP", 40, 8, "ligand", [6, 0, 0]], ["C2", "POPC", 41, 6, "lipid", [-4, 0, 0]],
    ["C3", "XYZ", 42, 6, "other", [0, -4.5, 0]], ["CB", "ALA", 43, 6, "protein", [0, 0, -4]], ...AMONG.slice(9, 10)]));
  const styleOf = (text: string) => session.rules.filter((r) => r.kind === "representation" && r.text === text);
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"), { ok: true,
    text: "focus · 1 atoms · 2 residues within 5 Å · with A:ZN 11 · ZN (2.00 Å), A:NAP 40 · C9 (3.00 Å), A:POPC 41 · C2 (4.00 Å) "
      + "and 1 more · 1 water within 3.5 Å not drawn" });
  assert.deepEqual(styleOf(pocketOf("resn UNL")).map((r) => Array.from(r.mask).join("")), ["001100000" + "10"]);
  // Not itself, though only a part of it is focused on: another one beside, whose ligand is then named.
  assert.match((commands.dispatch("focus name C9", "console") as { text: string }).text, /5 Å · with A:UNL 6 · C1 \(3\.00 Å\), A:ZN 11/);
});

test("what is beside has one distance, to its nearest atom, a hydrogen not drawn too; with no atom drawn, it is not named", () => {
  const { session, commands } = realFocus(sceneOf([...AMONG.slice(0, 2), ["C9", "NAP", 40, 6, "ligand", [0, 4.75, 0]],
    ["C1", "EDO", 41, 6, "ligand", [5.5, 0, 0]], ["H1", "EDO", 41, 1, "ligand", [4.5, 0, 0]],
    ["H1", "HHH", 42, 1, "ligand", [0, 0, 4]], ["C2", "FAR", 43, 6, "ligand", [0, 0, -5.5]]]));
  const answer = { ok: true, text: "focus · 1 atoms · 0 residues within 5 Å · with A:EDO 41 · H1 (4.50 Å), A:NAP 40 · C9 (4.75 Å)" };
  session.setStyle({ ...session.style, showHydrogens: false });
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"), answer);
  session.setStyle({ ...session.style, showHydrogens: true });
  assert.deepEqual(commands.dispatch("focus resn UNL", "console"),
    { ok: true, text: answer.text.replace("with ", "with A:HHH 42 · H1 (4.00 Å), ") });
});

test("the ions of a hidden object, which stay hidden, are not named", () => {
  const { session, commands } = realFocus(sceneOf(AMONG.slice(0, 2)));
  session.add({ name: "ions", kind: "structure", scene: sceneOf(AMONG.slice(3, 4)) });
  const said = () => (commands.dispatch("focus resn UNL", "console") as { text: string }).text;
  assert.equal(said(), "focus · 1 atoms · 0 residues within 5 Å · with ions/A:ZN 11 · ZN (2.00 Å)");
  session.setVisible("ions", false);
  assert.equal(said(), "focus · 1 atoms · 0 residues within 5 Å");
});

test("an ion of a hidden object is not named among the interactions' partners either: it is not drawn", () => {
  let partners = "none";
  const { session, commands } = realFocus(sceneOf(AMONG.slice(0, 2)),
    (s, { style, drawRules }) => build(s, style, drawRules, selectAtoms(s, partners)).atoms);
  session.add({ name: "ions", kind: "structure", scene: sceneOf(AMONG.slice(2, 4)) });
  session.setVisible("ions", false);
  const said = () => (commands.dispatch("focus resn UNL", "console") as { text: string }).text;
  assert.equal(said(), "focus · 1 atoms · 0 residues within 5 Å");
  partners = "resn ZN";
  assert.equal(said(), "focus · 1 atoms · 0 residues within 5 Å");
});

test("focus on what a hide took whole shows the ions in it too, though a show gives back what was there before", () => {
  const { session, commands } = realFocus(sceneOf(AMONG.slice(0, 4))), both = "resn UNL or resn ZN";
  session.setStyle({ ...session.style, showIons: false });
  for (const line of [`hide ${both}`, `focus ${both}`]) assert.equal(commands.dispatch(line, "console")?.ok, true);
  const { atoms } = build(session.installed!, session.style, session.drawRules), taken = selectAtoms(session.installed!, both);
  assert.ok(taken.includes(1) && taken.every((v, i) => !v || atoms[i * 4 + 3] > 0));
  assert.ok(rules(session).includes(`(${both}) and (water or ion)`));
});

test("a pose shown between two focus: the rules of the first stay, and a person's, a trajectory's frame shown or not", async () => {
  for (const frame of [null, 3]) {
    const { session, commands, camera } = realFocus();
    const poseOf = (atoms: number) => sceneOf([0, 1].slice(0, atoms).map((x): Atom => ["C1", "LIG", 1, 6, "ligand", [100 + x, 0, 0]]));
    const first = poseOf(1), stage = new Stage({ redraw: () => undefined });
    session.install(nameObject(first, "dock"), [], [{ name: "dock", kind: "poses", scene: first,
      origin: { kind: "entry", entry: "dock" } }]);
    session.add({ name: "tryp", kind: "structure", scene: sceneOf(AMONG.slice(0, 7)) });
    session.followFrames(() => frame);
    const poses = new Poses({ stage, session, camera, aspect: () => 1, fetchPose: async (_, k) => poseOf(k + 1),
      drawAtoms: build, keepDrawn: () => undefined, frame: () => undefined, status: () => undefined,
      error: (e) => assert.fail(String(e)) });
    poses.open({ name: "dock", list: { name: "dock", count: 2, receptor: false, poses: [] }, receptor: null,
      scenes: new Map([[0, first]]), requested: 0, shown: 0, loaded: { scene: session.installed! } as Loaded });
    const s = "object tryp and resn UNL", focus = () => assert.equal(commands.dispatch(`focus ${s}`, "console")?.ok, true);
    focus();
    const own = rules(session);
    assert.equal(own.filter((text) => text === ionsOf(s)).length, 1);
    const person = `within 5 of (${s}) and elem Zn`;
    assert.equal(commands.dispatch(`color red, ${person}`, "console")?.ok, true);
    for (const k of [1, 0]) { // twice: a copy of a copy
      const shown = poses.select(k);
      for (let i = 0; i < 1000 && !stage.present(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(await shown, k);
      assert.deepEqual(rules(session), [...own, person]);
    }
    focus();
    assert.equal(own.at(-1), ionsOf(s)); // shown again, last
    assert.deepEqual(rules(session), [...own.slice(0, -1), person, ionsOf(s)]);
  }
});

test("the waters within 3.5 Å that are not drawn are counted last, each once, and stay as they are", () => {
  const { session, commands } = realFocus(sceneOf([...AMONG.slice(0, 2), ...AMONG.slice(7)]));
  const said = () => (commands.dispatch("focus resn UNL", "console") as { text: string }).text;
  const plain = "focus · 1 atoms · 0 residues within 5 Å";
  assert.equal(said(), `${plain} · 2 waters within 3.5 Å not drawn`);
  // One that is selected too is drawn: the other alone is counted.
  assert.deepEqual(commands.dispatch("focus resn UNL or resi 21", "console"),
    { ok: true, text: "focus · 2 atoms · 0 residues within 5 Å · 1 water within 3.5 Å not drawn" });
  assert.equal(commands.dispatch("show resi 21", "console")?.ok, true);
  assert.equal(said(), `${plain} · 1 water within 3.5 Å not drawn`);
  session.setStyle({ ...session.style, showWater: true });
  assert.equal(said(), plain);
  // As drawn, when the view tells it: the partners of the interactions are drawn by no rule.
  const { session: other } = realFocus(sceneOf([...AMONG.slice(0, 4), ...AMONG.slice(7)]));
  const drawn = new Commands();
  for (const name of ["style", "draw", "color", "hide", "show", "orient", "zoom", "clip", "select"]) {
    drawn.register({ name, usage: name, summary: name, parse: () => null, run: () => "ok" });
  }
  registerFocusCommands(drawn, { session: other, drawnAtoms: (s) => new Float32Array(s.header.atoms * 4).fill(1, 0, 7 * 4) });
  assert.deepEqual(drawn.dispatch("focus resn UNL", "console"), { ok: true, text: `${plain} · with A:ZN 11 · ZN (2.00 Å), `
    + "A:MG 10 · MG (4.00 Å) · 1 water within 3.5 Å not drawn" }); // 21 drawn, 22 not
});

test("focus keeps its own rules by their identity through a move and a close: a person's rule added between stays", () => {
  const { session, commands } = realFocus();
  const scene = nameObject(sample(), "s");
  session.install(scene, [], [{ name: "s", kind: "structure", scene }]);
  session.move("lig", selectAtoms(scene, "resn UNL"), { text: "resn UNL",
    before: session.objects.map(({ id, name }) => ({ id, name })), context: [] });
  assert.deepEqual(session.objects.map((o) => o.name), ["s", "lig"]);
  assert.equal(commands.dispatch("focus object lig", "console")?.ok, true);
  const focused = session.rules.length;
  assert.ok(focused > 1);
  assert.equal(commands.dispatch("color #ff0000, resn LEU", "console")?.ok, true);
  const leu = session.rules[focused];
  assert.equal(leu.text, "resn LEU");
  // Closing lig drops focus's rules on its atoms and carries the others, before and after the person's: none of focus's
  // is told by its place, so the person's never becomes focus's.
  session.remove("lig");
  assert.ok(session.rules.some((r) => r.text === "resn LEU"));
  assert.equal(commands.dispatch("focus resn ALA", "console")?.ok, true);
  const texts = session.rules.map((r) => r.text);
  assert.equal(texts[0], "resn LEU", texts.join(" | "));
  assert.deepEqual([...session.rules[0].mask], [...selectAtoms(session.installed!, "resn LEU")]);
  // Focus's rules from before the close, carried as copies, are all taken back: only the LEU rule and ALA's are left.
  assert.ok(texts.slice(1).length > 0 && texts.slice(1).every((t) => t.includes("resn ALA")), texts.join(" | "));
});
