import assert from "node:assert/strict";
import { test } from "node:test";
import { type ModifiableLook, type Modifiers, NO_MODIFIERS } from "../src/core/figure.ts";
import { DEFAULT_STYLE, type Style } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { Commands } from "../src/session/commands.ts";
import { registerSelectionCommands, type SelectionHost } from "../src/session/selection_commands.ts";
import { Session, type SessionEvent } from "../src/session/session.ts";
import { drawsCartoon, registerMarksCommand, registerModifierCommands, registerThicknessCommand, registerViewCommands,
  thicknessText, type ViewHost } from "../src/session/view_commands.ts";

const LOOKS = ["studio", "illustration", "swift"];

/** A host that records each call to its actions, on a Session (with no scene) that logs its events. */
function fakeHost() {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const calls: unknown[][] = [];
  const events: SessionEvent[] = [];
  for (const event of ["scene", "style", "look", "rules", "selection", "pick"] as SessionEvent[]) {
    session.on(event, () => events.push(event));
  }
  const host: ViewHost = {
    session,
    changeStyle: (next) => {
      calls.push(["changeStyle", { ...next }]);
      session.setStyle(next);
    },
    changeLook: (name) => {
      calls.push(["changeLook", name]);
      session.setLook(name);
    },
    looks: LOOKS,
  };
  const commands = new Commands();
  registerViewCommands(commands, host);
  return { commands, session, calls, events };
}

test("the view commands are registered in order, after the selection commands", () => {
  assert.deepEqual(fakeHost().commands.names(), ["style", "scheme", "look", "water", "ions", "hydrogens"]);
  const commands = new Commands();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const none = () => undefined;
  const selection: SelectionHost = { session, addRule: none, removeRule: none, resetRules: none, zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" };
  registerSelectionCommands(commands, selection);
  registerViewCommands(commands, { session, changeStyle: none, changeLook: none, looks: LOOKS });
  assert.deepEqual(commands.names(), ["show", "hide", "select", "selection", "zoom", "color", "draw", "opacity", "remove",
    "rules",
    "rule", "reset", "style", "scheme", "look", "water", "ions", "hydrogens"]);
});

/** The modifier commands on a Session that logs its events, over two looks: studio (outline and shadows), swift (none). */
function modifiersHost() {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const events: SessionEvent[] = [];
  for (const event of ["style", "look", "rules"] as SessionEvent[]) session.on(event, () => events.push(event));
  const looks: Record<string, ModifiableLook> = {
    studio: { background: [1, 1, 1], ao: { radius: 6, intensity: 1.7, bias: 0.25 },
      outline: { width: 1.2, strength: 0.75, step: 0.012 } },
    swift: { background: [1, 1, 1], ao: { radius: 0, intensity: 0, bias: 0 },
      outline: { width: 1, strength: 0, step: 0.01 } },
  };
  const changes: Modifiers[] = [];
  const commands = new Commands();
  registerModifierCommands(commands, { session, look: (name) => looks[name], changeModifiers: (next) => {
    changes.push(next);
    session.setModifiers(next);
  } });
  const run = (line: string) => commands.dispatch(line, "console");
  return { commands, session, events, changes, run };
}

test("background sets the background by name, as #RRGGBB or the look's own, and answers it; alone, its value", () => {
  const { commands, session, events, changes, run } = modifiersHost();
  assert.deepEqual(commands.names(), ["background", "outline", "shadows"]);
  assert.deepEqual(run("background"), { ok: true, text: "background · look" });
  assert.equal(session.modifiers, NO_MODIFIERS);
  assert.deepEqual(run("background BLACK"), { ok: true, text: "background · black" });
  assert.deepEqual(session.modifiers, { background: [0, 0, 0], outline: null, shadows: null });
  assert.deepEqual(run("background"), { ok: true, text: "background · black" });
  assert.deepEqual(run("background grey"), { ok: true, text: "background · grey" });
  assert.deepEqual(session.modifiers.background, [128 / 255, 128 / 255, 128 / 255]);
  assert.deepEqual(run("background #3366AA"), { ok: true, text: "background · #3366aa" });
  assert.deepEqual(session.modifiers.background, [0x33 / 255, 0x66 / 255, 0xaa / 255]);
  assert.deepEqual(run("background"), { ok: true, text: "background · #3366aa" });
  // A hex that is a named colour answers as given.
  assert.deepEqual(run("background #FFFFFF"), { ok: true, text: "background · #ffffff" });
  assert.deepEqual(run("background"), { ok: true, text: "background · #ffffff" });
  assert.deepEqual(run("background white"), { ok: true, text: "background · white" });
  // The spelling given stays when the outline or the shadows change.
  run("background #000000");
  run("outline off");
  run("shadows on");
  assert.deepEqual(run("background"), { ok: true, text: "background · #000000" });
  run("outline on");
  run("background grey");
  run("shadows off");
  assert.deepEqual(run("background"), { ok: true, text: "background · grey" });
  run("outline off");
  run("shadows on");
  assert.deepEqual(run("  background   look "), { ok: true, text: "background · look" });
  assert.equal(session.modifiers.background, null);
  // Each change is a new object, emitting 'look' alone.
  assert.equal(new Set(changes).size, changes.length);
  assert.equal(changes.length, 14);
  assert.deepEqual(events, Array(14).fill("look"));
});

test("outline and shadows set their modifier and answer it; alone, their effective state", () => {
  const { session, run } = modifiersHost();
  assert.deepEqual(run("outline"), { ok: true, text: "outline · on" });
  assert.deepEqual(run("shadows"), { ok: true, text: "shadows · on" });
  assert.deepEqual(run("outline OFF"), { ok: true, text: "outline · off" });
  assert.deepEqual(session.modifiers, { background: null, outline: false, shadows: null });
  assert.deepEqual(run("outline"), { ok: true, text: "outline · off" });
  assert.deepEqual(run("shadows off"), { ok: true, text: "shadows · off" });
  assert.deepEqual(session.modifiers, { background: null, outline: false, shadows: false });
  assert.deepEqual(run("background black"), { ok: true, text: "background · black" });
  assert.deepEqual(session.modifiers, { background: [0, 0, 0], outline: false, shadows: false });
  // A look with neither: alone they say off; the modifiers stay across the look's change.
  assert.deepEqual(run("outline on"), { ok: true, text: "outline · on" });
  session.setLook("swift");
  assert.deepEqual(session.modifiers, { background: [0, 0, 0], outline: true, shadows: false });
  assert.deepEqual(run("outline"), { ok: true, text: "outline · on" });
  assert.deepEqual(run("shadows"), { ok: true, text: "shadows · off" });
  session.setModifiers(NO_MODIFIERS);
  assert.deepEqual(run("outline"), { ok: true, text: "outline · off" });
  assert.deepEqual(run("shadows"), { ok: true, text: "shadows · off" });
  assert.deepEqual(run("shadows on"), { ok: true, text: "shadows · on" });
  assert.deepEqual(run("shadows"), { ok: true, text: "shadows · on" });
});

test("the modifier commands refuse anything else, at the value, naming what each takes", () => {
  const { session, events, run } = modifiersHost();
  const background = "'background' takes white, black, grey, #RRGGBB or look";
  assert.deepEqual(run("background mauve-ish"), { ok: false, position: 11, message: background });
  assert.deepEqual(run("background #12345"), { ok: false, position: 11, message: background });
  assert.deepEqual(run("background #1234567"), { ok: false, position: 11, message: background });
  assert.deepEqual(run("background 336699"), { ok: false, position: 11, message: background });
  assert.deepEqual(run("background constructor"), { ok: false, position: 11, message: background });
  assert.deepEqual(run("background  black white"), { ok: false, position: 12, message: background });
  assert.deepEqual(run("outline maybe"), { ok: false, position: 8, message: "'outline' takes on or off" });
  assert.deepEqual(run("outline on off"), { ok: false, position: 8, message: "'outline' takes on or off" });
  assert.deepEqual(run("shadows 1"), { ok: false, position: 8, message: "'shadows' takes on or off" });
  assert.equal(session.modifiers, NO_MODIFIERS);
  assert.deepEqual(events, []);
});

test("thickness F sets the stick thickness and answers it; alone it answers the value", () => {
  const { session, calls, events } = fakeHost();
  const commands = new Commands();
  registerThicknessCommand(commands, { session, changeStyle: (next) => {
    calls.push(["changeStyle", { ...next }]);
    session.setStyle(next);
  } });
  assert.deepEqual(commands.names(), ["thickness"]);
  assert.deepEqual(commands.dispatch("thickness", "console"), { ok: true, text: "thickness · 1" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
  assert.deepEqual(commands.dispatch("thickness 2", "console"), { ok: true, text: "thickness · 2" });
  assert.deepEqual(commands.dispatch("  THICKNESS  1.50 ", "panel"), { ok: true, text: "thickness · 1.5" });
  assert.deepEqual(commands.dispatch("thickness 0.5", "console"), { ok: true, text: "thickness · 0.5" });
  assert.deepEqual(commands.dispatch("thickness 2.5", "console"), { ok: true, text: "thickness · 2.5" });
  assert.deepEqual(commands.dispatch("thickness .7", "console"), { ok: true, text: "thickness · 0.7" });
  assert.deepEqual(calls, [
    ["changeStyle", { ...DEFAULT_STYLE, thickness: 2 }],
    ["changeStyle", { ...DEFAULT_STYLE, thickness: 1.5 }],
    ["changeStyle", { ...DEFAULT_STYLE, thickness: 0.5 }],
    ["changeStyle", { ...DEFAULT_STYLE, thickness: 2.5 }],
    ["changeStyle", { ...DEFAULT_STYLE, thickness: 0.7 }],
  ]);
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, thickness: 0.7 });
  assert.deepEqual(commands.dispatch("thickness", "console"), { ok: true, text: "thickness · 0.7" });
  assert.equal(calls.length, 5);
  assert.equal(thicknessText(2), "thickness · 2");
  assert.equal(thicknessText(1.5), "thickness · 1.5");
});

test("thickness refuses a value out of range or not a number, at the value, changing nothing", () => {
  const { session, calls } = fakeHost();
  const commands = new Commands();
  registerThicknessCommand(commands, { session, changeStyle: (next) => {
    calls.push(["changeStyle", { ...next }]);
    session.setStyle(next);
  } });
  const message = "'thickness' takes a number from 0.5 to 2.5";
  for (const [line, position] of [["thickness 3", 10], ["thickness 0.4", 10], ["thickness 0", 10],
    ["thickness -1", 10], ["thickness 2.51", 10], ["thickness thick", 10], ["thickness 1e0", 10],
    ["thickness 1,5", 10], ["  thickness   2 2", 14], ["thickness NaN", 10], ["thickness Infinity", 10]] as const) {
    assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position, message }, line);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(session.style, DEFAULT_STYLE);
});

test("style sets the base representation only, in any case", () => {
  const { commands, session, calls, events } = fakeHost();
  const before = session.style;
  assert.deepEqual(commands.dispatch("style licorice", "panel"), { ok: true, text: "style · licorice" });
  assert.deepEqual(commands.dispatch("  STYLE  BallStick ", "console"), { ok: true, text: "style · ballstick" });
  const want: Style = { ...DEFAULT_STYLE, representation: "ballstick" };
  assert.deepEqual(calls, [
    ["changeStyle", { ...DEFAULT_STYLE, representation: "licorice" }],
    ["changeStyle", want],
  ]);
  assert.deepEqual(session.style, want);
  assert.notEqual(session.style, before);
  assert.deepEqual(events, ["style", "style"]);
  assert.equal(session.look, "studio");
  assert.deepEqual(commands.dispatch("style Cartoon", "console"), { ok: true, text: "style · cartoon" });
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, representation: "cartoon" });
});

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];
const ELEMENTS: Record<string, number> = { C: 6, N: 7, O: 8, P: 15 };

/** A scene of one residue of this category, its atoms named as given, 1.4 Å apart along x. */
function residueScene(category: string, names: string[]): Scene {
  const n = names.length;
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: 1,
      bounds: [[-100, -100, -100], [100, 100, 100]], box: null, categories: CATEGORIES,
      names: { atoms: names, residues: ["RES"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(names.flatMap((_, k) => [k * 1.4, k % 2, 0])),
    elements: new Uint8Array(names.map((name) => ELEMENTS[name[0]] ?? 0)),
    categories: new Uint8Array(n).fill(CATEGORIES.indexOf(category)),
    radii: new Float32Array(n).fill(1.5),
    residueIndex: new Uint32Array(n),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(names.map((_, k) => k)),
    residueNames: new Uint16Array(1),
    residueChains: new Uint16Array(1),
    residueNumbers: new Int32Array([1]),
  };
}

test("style cartoon on a scene with no residue the cartoon draws sets the style and says it draws sticks", () => {
  const { commands, session, calls } = fakeHost();
  const ligand = residueScene("ligand", ["C1", "C2", "N1", "O1"]);
  assert.equal(drawsCartoon(ligand), false);
  // A nucleic residue with neither P nor C4' has no guide atom: not drawn either.
  assert.equal(drawsCartoon(residueScene("nucleic", ["OP1", "C1'", "N9"])), false);
  session.install(ligand);
  assert.deepEqual(commands.dispatch("style cartoon", "console"),
    { ok: true, text: "style · cartoon · no protein here: drawn as sticks" });
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, representation: "cartoon" });
  // A protein residue without a CA is not drawn either.
  session.install(residueScene("protein", ["N", "C", "O", "CB"]));
  assert.deepEqual(commands.dispatch("style Cartoon", "console"),
    { ok: true, text: "style · cartoon · no protein here: drawn as sticks" });
  // The other representations answer as before.
  assert.deepEqual(commands.dispatch("style licorice", "console"), { ok: true, text: "style · licorice" });
  assert.equal(calls.length, 3);
});

test("style cartoon on a scene with a protein residue the cartoon draws answers as before", () => {
  const { commands, session } = fakeHost();
  const protein = residueScene("protein", ["N", "CA", "C", "O", "CB"]);
  assert.equal(drawsCartoon(protein), true);
  session.install(protein);
  assert.deepEqual(commands.dispatch("style cartoon", "console"), { ok: true, text: "style · cartoon" });
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, representation: "cartoon" });
});

test("style cartoon on nucleic acids answers as on a protein: a nucleotide with a P, or a C4', is drawn", () => {
  const { commands, session } = fakeHost();
  const dna = residueScene("nucleic", ["P", "OP1", "C1'", "N9"]);
  assert.equal(drawsCartoon(dna), true);
  assert.equal(drawsCartoon(residueScene("nucleic", ["O5'", "C4'", "C1'", "N9"])), true);
  assert.equal(drawsCartoon(residueScene("nucleic", ["O5*", "C4*", "C1*", "N9"])), true);
  session.install(dna);
  assert.deepEqual(commands.dispatch("style cartoon", "console"), { ok: true, text: "style · cartoon" });
});

test("scheme sets the base colouring only", () => {
  const { commands, session, calls } = fakeHost();
  commands.dispatch("style licorice", "panel");
  calls.length = 0;
  assert.deepEqual(commands.dispatch("scheme Category", "panel"), { ok: true, text: "scheme · category" });
  assert.deepEqual(calls, [["changeStyle", { ...DEFAULT_STYLE, representation: "licorice", color: "category" }]]);
  assert.deepEqual(commands.dispatch("scheme element", "panel"), { ok: true, text: "scheme · element" });
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, representation: "licorice", color: "element" });
});

test("scheme chain, ss and rainbow answer as the others and set the base colouring", () => {
  const { commands, session, calls } = fakeHost();
  calls.length = 0;
  for (const scheme of ["chain", "ss", "rainbow"] as const) {
    assert.deepEqual(commands.dispatch(`scheme ${scheme}`, "console"), { ok: true, text: `scheme · ${scheme}` });
    assert.deepEqual(session.style, { ...DEFAULT_STYLE, color: scheme });
  }
  assert.deepEqual(commands.dispatch("scheme RAINBOW", "panel"), { ok: true, text: "scheme · rainbow" });
  assert.deepEqual(calls.map(([name]) => name), ["changeStyle", "changeStyle", "changeStyle", "changeStyle"]);
});

test("look changes the look to the one named, as the host names it, and leaves the style", () => {
  const { commands, session, calls, events } = fakeHost();
  const style = session.style;
  assert.deepEqual(commands.dispatch("look SWIFT", "panel"), { ok: true, text: "look · swift" });
  assert.deepEqual(commands.dispatch("look illustration", "console"), { ok: true, text: "look · illustration" });
  assert.deepEqual(calls, [["changeLook", "swift"], ["changeLook", "illustration"]]);
  assert.equal(session.look, "illustration");
  assert.equal(session.style, style);
  assert.deepEqual(events, ["look", "look"]);
});

test("the old looks' names open the looks they became, and the answer says which; help lists the three", () => {
  const { commands, session, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("look basic", "console"), { ok: true, text: "look · swift (basic is now swift)" });
  assert.equal(session.look, "swift");
  assert.deepEqual(commands.dispatch("look Gloss", "console"),
    { ok: true, text: "look · studio (gloss is now studio)" });
  assert.equal(session.look, "studio");
  assert.deepEqual(calls, [["changeLook", "swift"], ["changeLook", "studio"]]);
  assert.equal(commands.describe("look"), "look studio|illustration|swift\nRenders the view with the look named.");
  // A host without the look an old name became does not open it.
  const only = new Commands();
  registerViewCommands(only, { session, changeStyle: () => undefined, changeLook: () => undefined, looks: ["studio"] });
  assert.deepEqual(only.dispatch("look basic", "console"),
    { ok: false, position: 5, message: "unknown look 'basic': studio" });
  assert.deepEqual(only.dispatch("look gloss", "console"), { ok: true, text: "look · studio (gloss is now studio)" });
});

test("water, ions and hydrogens switch their own part of the style on or off", () => {
  const { commands, session, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("water on", "panel"), { ok: true, text: "water · on" });
  assert.deepEqual(commands.dispatch("ions ON", "panel"), { ok: true, text: "ions · on" });
  assert.deepEqual(commands.dispatch("hydrogens Off", "panel"), { ok: true, text: "hydrogens · off" });
  assert.deepEqual(calls, [
    ["changeStyle", { ...DEFAULT_STYLE, showWater: true }],
    ["changeStyle", { ...DEFAULT_STYLE, showWater: true, showIons: true }],
    ["changeStyle", { ...DEFAULT_STYLE, showWater: true, showIons: true, showHydrogens: false }],
  ]);
  assert.deepEqual(commands.dispatch("water off", "panel"), { ok: true, text: "water · off" });
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, showWater: false, showIons: true, showHydrogens: false });
});

test("style alone answers the base representation, as setting it does, and changes nothing", () => {
  const { commands, session, calls, events } = fakeHost();
  // The default style's: cartoon.
  assert.deepEqual(commands.dispatch("style", "console"), { ok: true, text: "style · cartoon" });
  assert.deepEqual(commands.dispatch("  STYLE  ", "remote"), { ok: true, text: "style · cartoon" });
  commands.dispatch("style licorice", "console");
  calls.length = 0;
  events.length = 0;
  const style = session.style;
  assert.deepEqual(commands.dispatch("style", "console"), { ok: true, text: "style · licorice" });
  assert.equal(session.style, style);
  // On a scene the cartoon does not draw, the same note as setting it.
  commands.dispatch("style cartoon", "console");
  session.install(residueScene("ligand", ["C1", "C2", "N1", "O1"]));
  calls.length = 0;
  events.length = 0;
  assert.deepEqual(commands.dispatch("style", "console"),
    { ok: true, text: "style · cartoon · no protein here: drawn as sticks" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
});

test("a missing value is an error at the line's end", () => {
  const { commands, calls, events } = fakeHost();
  assert.deepEqual(commands.dispatch("scheme  ", "console"),
    { ok: false, position: 8, message: "'scheme' needs element, category, chain, ss or rainbow" });
  assert.deepEqual(commands.dispatch(" look", "console"),
    { ok: false, position: 5, message: "'look' needs studio, illustration or swift" });
  assert.deepEqual(commands.dispatch("water", "console"), { ok: false, position: 5, message: "'water' needs on or off" });
  assert.deepEqual(commands.dispatch("ions ", "console"), { ok: false, position: 5, message: "'ions' needs on or off" });
  assert.deepEqual(commands.dispatch("hydrogens", "console"),
    { ok: false, position: 9, message: "'hydrogens' needs on or off" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
});

test("an unknown value is an error at its start", () => {
  const { commands, calls, events } = fakeHost();
  assert.deepEqual(commands.dispatch("style  sticks", "console"),
    { ok: false, position: 7, message: "unknown representation 'sticks': spacefill, licorice, ballstick or cartoon" });
  assert.deepEqual(commands.dispatch("scheme bfactor", "console"),
    { ok: false, position: 7, message: "unknown scheme 'bfactor': element, category, chain, ss or rainbow" });
  assert.deepEqual(commands.dispatch("look shiny", "console"),
    { ok: false, position: 5, message: "unknown look 'shiny': studio, illustration or swift" });
  assert.deepEqual(commands.dispatch("water yes", "console"), { ok: false, position: 6, message: "'yes' is not on or off" });
  assert.deepEqual(commands.dispatch("ions 1", "console"), { ok: false, position: 5, message: "'1' is not on or off" });
  assert.deepEqual(commands.dispatch("hydrogens  true", "console"),
    { ok: false, position: 11, message: "'true' is not on or off" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
});

test("anything after the value is an error at its start", () => {
  const { commands, calls, events } = fakeHost();
  assert.deepEqual(commands.dispatch("style licorice spacefill", "console"),
    { ok: false, position: 15, message: "'style' takes one value, found 'spacefill'" });
  assert.deepEqual(commands.dispatch("scheme element  , all ", "console"),
    { ok: false, position: 16, message: "'scheme' takes one value, found ', all'" });
  assert.deepEqual(commands.dispatch("look swift  studio", "console"),
    { ok: false, position: 12, message: "'look' takes one value, found 'studio'" });
  assert.deepEqual(commands.dispatch("water on off", "console"),
    { ok: false, position: 9, message: "'water' takes one value, found 'off'" });
  assert.deepEqual(commands.dispatch("ions off x", "console"),
    { ok: false, position: 9, message: "'ions' takes one value, found 'x'" });
  assert.deepEqual(commands.dispatch("hydrogens on  1", "console"),
    { ok: false, position: 14, message: "'hydrogens' takes one value, found '1'" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
});

test("with no scene shown, reset gives the base style back as cartoon, the default, and `style` then answers it", () => {
  const { commands, session } = fakeHost();
  const none = () => undefined;
  registerSelectionCommands(commands, { session, addRule: none, removeRule: none, resetRules: none, zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "", changeStyle: (next) => session.setStyle(next) });
  commands.dispatch("style spacefill", "console");
  commands.dispatch("water on", "console");
  assert.deepEqual(commands.dispatch("reset", "console"),
    { ok: true, text: "reset · rules, base style and clipping plane" });
  assert.deepEqual(session.style, DEFAULT_STYLE);
  assert.equal(session.style.representation, "cartoon");
  assert.deepEqual(commands.dispatch("style", "console"), { ok: true, text: "style · cartoon" });
});

test("the look's names are the host's own", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "day");
  const commands = new Commands();
  const looks: string[] = [];
  registerViewCommands(commands, { session, changeStyle: () => undefined, changeLook: (name) => looks.push(name),
    looks: ["day", "Night"] });
  assert.deepEqual(commands.dispatch("look", "console"), { ok: false, position: 4, message: "'look' needs day or Night" });
  assert.deepEqual(commands.dispatch("look night", "console"), { ok: true, text: "look · Night" });
  assert.deepEqual(commands.dispatch("look studio", "console"),
    { ok: false, position: 5, message: "unknown look 'studio': day or Night" });
  assert.deepEqual(looks, ["Night"]);
});

/** The marks command on a host whose switch starts on and dimming at 0.5, recording each setMarks and setDim. */
function marksHost() {
  let on = true;
  let dim = 0.5;
  const sets: boolean[] = [];
  const dims: number[] = [];
  const commands = new Commands();
  registerMarksCommand(commands, {
    marks: () => on,
    setMarks: (value) => {
      sets.push(value);
      on = value;
    },
    dim: () => dim,
    setDim: (value) => {
      dims.push(value);
      dim = value;
    },
  });
  return { commands, sets, dims };
}

test("marks answers whether the selection marks are on, and sets them on or off in any case", () => {
  const { commands, sets } = marksHost();
  assert.deepEqual(commands.names(), ["marks"]);
  assert.deepEqual(commands.dispatch("marks", "console"), { ok: true, text: "marks on" });
  assert.deepEqual(commands.dispatch("marks off", "key"), { ok: true, text: "marks off" });
  assert.deepEqual(commands.dispatch("  MARKS  ", "console"), { ok: true, text: "marks off" });
  assert.deepEqual(commands.dispatch("marks On ", "console"), { ok: true, text: "marks on" });
  assert.deepEqual(commands.dispatch("marks on", "panel"), { ok: true, text: "marks on" });
  assert.deepEqual(sets, [false, true, true]);
});

test("marks takes on or off, nothing else", () => {
  const { commands, sets } = marksHost();
  assert.deepEqual(commands.dispatch("marks yes", "console"), { ok: false, position: 6, message: "'marks' takes on or off" });
  assert.deepEqual(commands.dispatch("marks  dimmer 0.5", "console"),
    { ok: false, position: 7, message: "'marks' takes on or off" });
  assert.deepEqual(commands.dispatch("marks on off", "console"),
    { ok: false, position: 6, message: "'marks' takes on or off" });
  assert.deepEqual(sets, []);
  assert.deepEqual(commands.dispatch("marks", "console"), { ok: true, text: "marks on" });
});

test("marks dim answers the dimming, and sets it to a number from 0 to 1", () => {
  const { commands, sets, dims } = marksHost();
  assert.deepEqual(commands.dispatch("marks dim", "console"), { ok: true, text: "marks dim 0.5" });
  assert.deepEqual(commands.dispatch("marks dim 0.25", "console"), { ok: true, text: "marks dim 0.25" });
  assert.deepEqual(commands.dispatch("  marks  DIM  1 ", "console"), { ok: true, text: "marks dim 1" });
  assert.deepEqual(commands.dispatch("marks dim 0", "console"), { ok: true, text: "marks dim 0" });
  assert.deepEqual(commands.dispatch("marks dim .75", "console"), { ok: true, text: "marks dim 0.75" });
  assert.deepEqual(commands.dispatch("marks dim 1.0", "console"), { ok: true, text: "marks dim 1" });
  assert.deepEqual(commands.dispatch("marks dim", "console"), { ok: true, text: "marks dim 1" });
  assert.deepEqual(dims, [0.25, 1, 0, 0.75, 1]);
  assert.deepEqual(sets, []);
  assert.deepEqual(commands.dispatch("marks", "console"), { ok: true, text: "marks on" });
});

test("marks dim takes a number from 0 to 1, nothing else", () => {
  const { commands, dims } = marksHost();
  const error = (position: number) => ({ ok: false, position, message: "'marks dim' takes a number from 0 to 1" });
  assert.deepEqual(commands.dispatch("marks dim 1.5", "console"), error(10));
  assert.deepEqual(commands.dispatch("marks dim -0.1", "console"), error(10));
  assert.deepEqual(commands.dispatch("marks dim half", "console"), error(10));
  assert.deepEqual(commands.dispatch("marks dim 0.5 0.6", "console"), error(10));
  assert.deepEqual(commands.dispatch("marks dim  1e1", "console"), error(11));
  assert.deepEqual(commands.dispatch("marks dim 0x1", "console"), error(10));
  assert.deepEqual(commands.dispatch("marks dim Infinity", "console"), error(10));
  assert.deepEqual(commands.dispatch("marks dim on", "console"), error(10));
  assert.deepEqual(commands.dispatch("marks  dim 2", "console"), error(11));
  assert.deepEqual(dims, []);
  assert.deepEqual(commands.dispatch("marks dim", "console"), { ok: true, text: "marks dim 0.5" });
});

test("marks dim reads signed and exponent forms, and takes back its own answer", () => {
  const { commands, dims } = marksHost();
  assert.deepEqual(commands.dispatch("marks dim 1e-1", "console"), { ok: true, text: "marks dim 0.1" });
  assert.deepEqual(commands.dispatch("marks dim +0.5", "console"), { ok: true, text: "marks dim 0.5" });
  assert.deepEqual(commands.dispatch("marks dim 2.5E-1", "console"), { ok: true, text: "marks dim 0.25" });
  const tiny = commands.dispatch("marks dim 0.0000001", "console");
  assert.deepEqual(tiny, { ok: true, text: "marks dim 1e-7" });
  assert.ok(tiny.ok);
  assert.deepEqual(commands.dispatch(tiny.text, "console"), { ok: true, text: "marks dim 1e-7" });
  assert.deepEqual(dims, [0.1, 0.5, 0.25, 1e-7, 1e-7]);
});
