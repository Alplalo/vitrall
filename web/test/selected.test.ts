import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CommandError, parseCommand } from "../src/session/grammar.ts";
import { build, DEFAULT_STYLE, type RuleSetting } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { parseSelection, selectAtoms } from "../src/core/select.ts";
import type { EngineEvent } from "../src/net/api.ts";
import { Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { registerSelectionCommands, registerSetCommands, type SelectionHost } from "../src/session/selection_commands.ts";
import { Session, type SessionEvent } from "../src/session/session.ts";
import { ruleSessionLine } from "../src/session/session_commands.ts";
import { SWATCHES } from "../src/core/swatches.ts";
import { mountSelectPanel } from "../src/ui/select_panel.ts";
import { placeOf } from "../src/core/place.ts";
import { fakePart } from "./fake_page.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: ALA 1 (A, protein), 2-3: GLY 2 (A, protein), 4: WAT 3 (water), 5-6: UNL 4 (ligand). */
function sample(): Scene {
  const atoms: [string, string, number, number, string, [number, number, number]][] = [
    ["N", "ALA", 1, 7, "protein", [0, 0, 0]],
    ["CA", "ALA", 1, 6, "protein", [1, 0, 0]],
    ["N", "GLY", 2, 7, "protein", [2, 0, 0]],
    ["CA", "GLY", 2, 6, "protein", [3, 0, 0]],
    ["O", "WAT", 3, 8, "water", [10, 0, 0]],
    ["C1", "UNL", 4, 6, "ligand", [0, 5, 0]],
    ["O1", "UNL", 4, 8, "ligand", [0, 6, 0]],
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
      bounds: [[0, 0, 0], [10, 6, 0]], box: null, categories: CATEGORIES,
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

/** The target and the colours on stand-in elements, for the test's length: `enter(text)` types it in the field and enters
 * it, saying whether Enter was left to write a line; `lines` are those the controls dispatch. */
function mountBar(t: TestContext, session: Session, inTurn: (run: () => void) => Promise<void> | null,
  more: { run?: (line: string) => void; failed?: (e: unknown) => void } = {}) {
  const swatches: { onclick: (() => void) | null }[] = [];
  const made = () => {
    const listeners = new Map<string, (e: unknown) => void>(), classes = new Set<string>(), attributes = new Map<string, string>();
    return { value: "", textContent: "", title: "", hidden: true, disabled: false, checked: false, parentElement: null,
      dataset: {} as Record<string, string>, classes, attributes, children: [{ textContent: "" }, { textContent: "" }],
      onclick: null as (() => void) | null, onchange: null as (() => void) | null, style: { setProperty: () => undefined },
      classList: { toggle: (name: string, on: boolean) => { classes[on ? "add" : "delete"](name); } },
      addEventListener: (type: string, run: (e: unknown) => void) => { listeners.set(type, run); },
      fire: (type: string, event: object = {}) => listeners.get(type)?.({ preventDefault: () => undefined, ...event }),
      setAttribute: (name: string, value: string) => { attributes.set(name, value); },
      removeAttribute: (name: string) => { attributes.delete(name); },
      replaceChildren: (...children: typeof swatches) => { swatches.push(...children); } };
  };
  const elements = new Map<string, ReturnType<typeof made>>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, made());
    return elements.get(id)!;
  };
  Object.defineProperty(globalThis, "document", { value: { getElementById: element, createElement: made }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const lines: string[] = [], part = fakePart();
  const partners = mountSelectPanel({ session, part, inTurn, failed: more.failed, dispatch: (line) => {
    lines.push(line);
    more.run?.(line);
  } });
  const field = element("select-input"), error = element("select-error");
  return { field, error, element, lines, swatches, partners, part, enter: (text: string) => {
    let written = true;
    field.value = text;
    field.fire("input");
    field.fire("keydown", { key: "Enter", preventDefault: () => { written = false; } });
    return written;
  } };
}

test("mounted, the strip and its like under the view follow the session, and an error hangs until the field is written in", (t) => {
  const session = new Session({ ...DEFAULT_STYLE, showWater: true }, "studio");
  const { field, error, element, enter } = mountBar(t, session, () => null);
  const strip = () => [element("select-target").textContent, element("select-result").dataset.chip, element("target").classes.has("lit"),
    !element("select-clear").hidden];
  const below = () => (element("strip-target").hidden ? null : element("strip-target").children.map((c) => c.textContent));
  assert.deepEqual([strip(), below()], [["Nothing open", "", false, false], null]);
  session.install(sample());
  assert.deepEqual([strip(), below(), element("select-result").textContent], [["Everything", "7 atoms", false, false], null, ""]);
  assert.equal(enter("resn\nUNL"), false, "Enter writes no line");
  assert.deepEqual([strip(), below()], [["UNL A 4", "2 atoms", true, true], ["UNL A 4", "2 atoms"]]);
  assert.deepEqual([element("select-result").textContent, field.value], ["2 atoms · 1 residues", "resn UNL"]);
  session.addRule({ kind: "show", value: false }, "resn UNL", Uint8Array.of(0, 0, 0, 0, 0, 1, 1));
  assert.deepEqual(below(), ["UNL A 4", "2 atoms, 2 hidden"]);
  const every = "UNL A 4 · 2 atoms, 2 hidden"; // the tooltips give the name and every figure
  assert.deepEqual(["target", "strip-target", "select-result"].map((id) => element(id).title), [every, every, `${every}\n2 atoms · 1 residues`]);
  enter("resn )");
  assert.deepEqual([error.hidden, error.textContent.startsWith("error at "), field.attributes.get("aria-invalid"), strip()[0]],
    [false, true, "true", "UNL A 4"]);
  field.fire("input");
  assert.deepEqual([error.hidden, field.attributes.has("aria-invalid")], [true, false]);
  enter("resn XYZ");
  assert.deepEqual([strip(), below()], [["Nothing matches", "0 atoms", false, true], null]);
  session.clearSelection();
  assert.deepEqual([strip(), field.value], [["Everything", "7 atoms, 2 hidden", false, false], ""]);
});

test("mounted, the field's words follow an object renamed or put elsewhere; a text typed since stays", (t) => {
  const session = new Session({ ...DEFAULT_STYLE, showWater: true }, "studio");
  session.add({ name: "one", kind: "structure", scene: sample() });
  const { field, enter } = mountBar(t, session, () => null);
  enter("protein");
  session.add({ name: "two", kind: "structure", scene: sample() });
  assert.equal(field.value, "(protein) and object one");
  session.rename("one", "first");
  assert.equal(field.value, "(protein) and object first");
  field.value = "(protein) and object f"; // typed, and not entered
  field.fire("input");
  session.rename("first", "one");
  assert.equal(field.value, "(protein) and object f");
  field.value = "(protein) and object one";
  session.rename("one", "first");
  assert.equal(field.value, "(protein) and object first");
  field.fire("keydown", { key: "Enter" }); // entered as it is, it names the same atoms
  assert.deepEqual([session.selection?.atoms, session.selection?.text], [4, "(protein) and object first"]);
  // Its atoms no longer where its words say, and there again.
  const near = "within 1 of object first and object two";
  enter(near);
  const place = (x: number) =>
    session.setPlaces(new Map([[session.objects[0].id, placeOf([x, 0, 0], [0, 0, 0, 1])!]]));
  place(50);
  assert.equal(field.value, `${near} (its words name other atoms now)`);
  place(0);
  assert.equal(field.value, near);
});

test("the hidden count follows the interactions' partners: drawn, off, on, and the interactions removed", async (t) => {
  const session = new Session({ ...DEFAULT_STYLE, showWater: true }, "studio");
  session.install(sample());
  const { element, enter, partners } = mountBar(t, session, () => null);
  const says = () => {
    const chip = element("select-result").dataset.chip;
    assert.equal(element("strip-target").children[1].textContent, chip); // its like under the view says the same
    return chip;
  };
  // UNL's O1 to ALA's N, in the system asked of: ALA, GLY and UNL, their atoms 0 to 5.
  const hbond: EngineEvent = { type: "hbond", sense: "", cumple: 1, d: 3, d2: null, ang: 160, ang2: null, at_a: 5, at_b: 0,
    agua: null, agua2: null, atoms_a: ["O1"], atoms_b: ["N"], ra: 2, rb: 0 };
  const commands = new Commands();
  registerInteractionCommands(commands, { session, partners,
    ask: () => Promise.resolve({ events: [hbond] }) });
  const run = async (line: string) => {
    const answer = commands.dispatch(line, "console");
    assert.ok(answer?.ok, line);
    await answer.later;
  };
  enter("resn UNL");
  session.addRule({ kind: "show", value: false }, "resn UNL", Uint8Array.of(0, 0, 0, 0, 0, 1, 1));
  assert.equal(says(), "2 atoms, 2 hidden");
  for (const [line, wanted] of [["interactions selected", "2 atoms"], ["interactions partners off", "2 atoms, 2 hidden"],
    ["interactions partners on", "2 atoms"], ["interactions off", "2 atoms, 2 hidden"]]) {
    await run(line);
    assert.equal(says(), wanted, line);
  }
});

test("mounted, each control sends its line on the target, the colours and Default on the part chosen, which sends none", (t) => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), { element, lines, swatches, enter, part } = mountBar(t, session, () => null);
  assert.ok(element("color-default").disabled); // nothing open
  session.install(sample());
  const colour = () => {
    swatches[1].onclick!();
    element("select-color").value = "#112233";
    element("select-color").onchange!();
    element("color-default").onclick!();
    return lines.splice(0);
  };
  const colours = (words: string) => ["#3fa7a0", "#112233", "default"].map((value) => `color ${value}, ${words}`);
  assert.deepEqual(colour(), colours("all"));
  part.choose("carbons");
  assert.deepEqual([lines.splice(0), colour()], [[], colours("elem C, atoms")]);
  enter("resn UNL"); // the part stays as the selection changes
  assert.deepEqual(colour(), colours("selected and elem C, atoms"));
  assert.match(element("select-color").title, / · color COLOUR, selected and elem C, atoms$/);
  part.choose("cartoon");
  assert.deepEqual(colour(), colours("selected, cartoon"));
  assert.deepEqual([element("select-color").title, element("color-default").title],
    ["Colour the selection's cartoon with the colour picked · color COLOUR, selected, cartoon",
      "Give the selection's cartoon the base scheme's colours back · color default, selected, cartoon"]);
  enter("resn XYZ"); // no atoms: disabled as the swatches are, and nothing sent
  assert.deepEqual([element("color-default").disabled, element("select-color").disabled, colour()], [true, true, []]);
  enter("resn UNL");
  part.choose("all");
  assert.deepEqual(colour(), colours("selected"));
  for (const id of ["select-zoom", "selbar-focus", "select-show", "select-hide", "select-hide-others", "select-clear"]) element(id).onclick!();
  assert.deepEqual(lines, ["zoom selected", "focus selected", "show selected", "hide selected", "show only selected", "pick none"]);
});

/** The colours on a session whose lines run, each a step of the history, with the sample open: `click(k)` a swatch, `pick`
 * the colour of one's own, `back` Default, `part` the part chosen, `type` a line of the console; `rules` as they are listed. */
function mountColours(t: TestContext, inTurn: (run: () => void) => Promise<void> | null = () => null,
  failed?: (e: unknown) => void) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
  session.install(sample());
  registerSelectionCommands(commands, { session, addRule: (setting, text, mask) => session.addRule(setting, text, mask),
    removeRule: (k) => session.removeRule(k), resetRules: () => session.resetRules(), zoomTo: () => undefined,
    drawnAtoms: () => new Float32Array(28).fill(1), describeSetting: () => "" });
  registerSetCommands(commands, { session });
  const history = new History({ apply: (state) => session.setRules(state.rules),
    read: () => ({ style: session.style, look: session.look, rules: session.rules, front: null }) });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  const type = (line: string) => assert.equal(commands.dispatch(line, "console")?.ok, true, line);
  const { element, lines, swatches, enter, part } = mountBar(t, session, inTurn, { failed,
    run: (line) => assert.equal(commands.dispatch(line, "panel")?.ok, true, line) });
  const pick = (colour: string) => {
    element("select-color").value = colour;
    element("select-color").onchange!();
  };
  return { session, history, lines, type, part, pick, enter, back: () => element("color-default").onclick!(),
    click: (k: number) => swatches[k].onclick!(),
    rules: () => session.rules.map((rule) => ruleSessionLine(rule)) };
}
const [ORANGE, TEAL, MAGENTA] = SWATCHES.map((s) => s.colour);

test("colours tried on the same atoms leave one rule, each click a step undone by itself", (t) => {
  const { session, history, lines, type, click, pick, rules } = mountColours(t);
  type("select resn UNL");
  click(0);
  click(1);
  pick("#112233");
  assert.deepEqual(lines, [`color ${ORANGE}, selected`, `rule 1 = color ${TEAL}, resn UNL`, "rule 1 = color #112233, resn UNL"]);
  assert.deepEqual(rules(), ["color #112233, resn UNL"]);
  assert.equal(history.undoSteps.length, 3);
  for (const left of [[`color ${TEAL}, resn UNL`], [`color ${ORANGE}, resn UNL`], []]) {
    type("undo");
    assert.deepEqual(rules(), left);
  }
  for (let k = 0; k < 3; k++) type("redo");
  click(0); // the rule made last is there again
  assert.deepEqual(rules(), [`color ${ORANGE}, resn UNL`]);
  // On everything, the same.
  type("reset");
  session.clearSelection();
  click(0);
  click(1);
  assert.deepEqual(rules(), [`color ${TEAL}, all`]);
});

test("Default takes the place of the colour tried on the same atoms and part, as a colour does its; else it adds a rule", (t) => {
  const { session, lines, type, click, back, part, rules } = mountColours(t);
  type("select resn UNL");
  part.choose("cartoon");
  click(0);
  back();
  assert.deepEqual(lines, [`color ${ORANGE}, selected, cartoon`, "rule 1 = color default, resn UNL, cartoon"]);
  assert.deepEqual(rules(), ["color default, resn UNL, cartoon"]);
  type("undo");
  assert.deepEqual(rules(), [`color ${ORANGE}, resn UNL, cartoon`]);
  type("redo");
  back(); // again, and a colour after it: still one rule
  click(1);
  assert.deepEqual(rules(), [`color ${TEAL}, resn UNL, cartoon`]);
  // On another part, or other atoms, a rule of its own.
  part.choose("surface");
  back();
  assert.deepEqual(rules(), [`color ${TEAL}, resn UNL, cartoon`, "color default, resn UNL, surface"]);
  session.clearSelection();
  back();
  part.choose("all");
  back();
  assert.deepEqual(rules().slice(2), ["color default, all, surface", "color default, all"]);
});

test("a colour adds a rule where the last is not the one it made, or is on other atoms, or on another part", (t) => {
  const { session, type, part, click, rules } = mountColours(t), first = `color ${ORANGE}, resn UNL`, second = `color ${TEAL}, resn UNL`;
  const start = () => {
    for (const line of ["reset", "select resn UNL"]) type(line);
    click(0);
  };
  // A rule typed in between, of the same colour and atoms too; the rule turned off, or written again.
  for (const [line, left] of [["color red, resn UNL", [first, "color #e0473c, resn UNL", second]],
    ["hide water", [first, "hide water", second]], [first, [first, first, second]], ["rule 1 off", [first, second]],
    [`rule 1 = ${first}`, [first, second]], ["undo", [second]]] as const) {
    start();
    type(line);
    click(1);
    assert.deepEqual(rules(), left, line);
  }
  // Another selection, or none; the same atoms by other words are another too.
  for (const on of ["protein", "resi 4", "all"]) {
    start();
    if (on === "all") session.clearSelection();
    else type(`select ${on}`);
    click(1);
    click(2);
    assert.deepEqual(rules(), [first, `color ${MAGENTA}, ${on}`], on);
  }
  // The same one, made again.
  start();
  type("select protein");
  type("select resn UNL");
  click(1);
  assert.deepEqual(rules(), [second]);
  // The carbons: a rule of their own, on the atoms alone, that the next colours rewrite; so each part.
  start();
  part.choose("carbons");
  click(1);
  click(2);
  assert.deepEqual(rules(), [first, `color ${MAGENTA}, (resn UNL) and elem C, atoms`]);
  part.choose("atoms");
  click(1);
  click(2);
  assert.deepEqual(rules().slice(2), [`color ${MAGENTA}, resn UNL, atoms`]);
  part.choose("all");
  click(1);
  assert.deepEqual(rules().slice(3), [second]);
});

test("a colour keeps the atoms of the rule it rewrites, where its words name others by then", (t) => {
  const { session, type, click, rules } = mountColours(t);
  type(`select ${NEAR}`);
  click(0);
  const mask = [...session.rules[0].mask];
  moveAtoms(session.installed!);
  click(1);
  assert.deepEqual([rules(), [...session.rules[0].mask]], [[`color ${TEAL}, index 0-1`], mask]);
  // A set named since as a value of those words does not refuse the line.
  for (const line of ["reset", "select chain A nosuch"]) type(line);
  click(0);
  type("define nosuch = resn UNL");
  click(1);
  assert.deepEqual(rules(), [`color ${TEAL}, index 0-6`]);
});

test("colours clicked while the water of the frame is waited for go in order, on the target clicked; one not run is said", async (t) => {
  const turns: { run: () => void; fail: (e: Error) => void }[] = [], said: unknown[] = [];
  let waits = true;
  const { type, click, rules, lines } = mountColours(t, (run) => (waits ? new Promise((resolve, reject) => {
    turns.push({ fail: reject, run: () => { resolve(run()); } });
  }) : null), (e) => said.push(e));
  type("select resn UNL");
  click(0);
  click(1);
  assert.deepEqual(lines, []);
  for (const { run } of turns.splice(0)) run();
  assert.deepEqual(rules(), [`color ${TEAL}, resn UNL`]);
  const offline = new Error("offline");
  click(2);
  turns[0].fail(offline);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([rules(), said], [[`color ${TEAL}, resn UNL`], [offline]]);
  waits = false;
  click(2);
  assert.deepEqual(rules(), [`color ${MAGENTA}, resn UNL`]);
});

test("a colour clicked on everything while a selection waits is everything's: the next, on the selection, adds its own", (t) => {
  const turns: (() => void)[] = [];
  let waits = true;
  const { session, type, enter, click, rules, lines } = mountColours(t, (run) => (waits ? new Promise((resolve) => {
    turns.push(() => { resolve(run()); });
  }) : null));
  enter("resn UNL");
  click(0);
  click(1); // on everything too: it rewrites the first
  for (const run of turns.splice(0)) run();
  assert.equal(session.selection?.text, "resn UNL");
  assert.deepEqual(lines.splice(0), [`color ${ORANGE}, all`, `rule 1 = color ${TEAL}, all`]);
  waits = false;
  click(2);
  assert.deepEqual(lines.splice(0), [`color ${MAGENTA}, selected`]);
  assert.deepEqual(rules(), [`color ${TEAL}, all`, `color ${MAGENTA}, resn UNL`]);
  assert.deepEqual([...session.rules[1].mask], [0, 0, 0, 0, 0, 1, 1]);
  // Clicked on a selection gone by its turn: its line is refused, and everything's rule is not rewritten.
  type("reset");
  session.clearSelection();
  click(0);
  type("select resn UNL");
  waits = true;
  click(1);
  session.clearSelection();
  assert.throws(turns[0]);
  assert.deepEqual([lines.at(-1), rules()], [`color ${TEAL}, selected`, [`color ${ORANGE}, all`]]);
});

test("the field's text is evaluated in its turn, as it was entered; what does not come is said under it", async (t) => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), scene = sample();
  session.install(scene);
  const turns: { run: () => void; fail: (e: Error) => void }[] = [];
  let waits = false;
  const { field, error, enter } = mountBar(t, session, (run) => (waits ? new Promise((resolve, reject) => {
    turns.push({ fail: reject, run: () => { resolve(run()); } });
  }) : null));
  enter("resn UNL");
  assert.deepEqual([session.selection?.text, session.selection?.atoms], ["resn UNL", 2]); // nothing to wait for
  waits = true;
  enter("within 1.5 of index 0");
  assert.equal(session.selection?.text, "resn UNL");
  field.value = "wat"; // a draft typed meanwhile
  scene.positions.set([0.5, 0, 0], 6);
  turns[0].run();
  assert.deepEqual([session.selection?.text, session.selection?.atoms], ["within 1.5 of index 0", 3]);
  enter("protein");
  turns[1].fail(new Error("the water of the frame shown did not come: offline"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([error.textContent, error.hidden, session.selection?.atoms],
    ["the water of the frame shown did not come: offline", false, 3]);
});

/** The selection's text: atoms 0 and 1 where the scene starts; atoms 0 and 2 once moveAtoms has moved them. */
const NEAR = "within 1.5 of index 0";

/** Move atom 1 away and atom 2 next to atom 0: NEAR evaluated again would pick other atoms. */
function moveAtoms(scene: Scene): void {
  scene.positions.set([20, 0, 0], 3);
  scene.positions.set([0.5, 0, 0], 6);
}

/**
 * A host on a Session with the sample scene installed and NEAR selected (as the field's Enter saves it): it records the
 * masks given to it (by identity) and the Session's events after the selection.
 */
function fakeHost() {
  const scene = sample();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(scene);
  const mask = selectAtoms(scene, NEAR);
  session.setSelection({ scene, mask, atoms: 2, residues: 1, text: NEAR });
  const saved = session.selection!;
  const calls: unknown[][] = [];
  const masks: Uint8Array[] = [];
  const events: SessionEvent[] = [];
  for (const event of ["scene", "style", "look", "rules", "selection", "pick"] as SessionEvent[]) {
    session.on(event, () => events.push(event));
  }
  // What is drawn, read only (not recorded): every atom but the water (atom 4), until a rule says otherwise.
  const now = (s: Scene) => build(s, session.style, session.drawRules);
  const radii = (s: Scene) => now(s).atoms;
  const host: SelectionHost = {
    session,
    addRule: (setting, text, mask) => {
      calls.push(["addRule", setting, text, Array.from(mask)]);
      masks.push(mask);
      session.addRule(setting, text, mask);
    },
    removeRule: (k) => {
      calls.push(["removeRule", k]);
      session.removeRule(k);
    },
    resetRules: () => {
      calls.push(["resetRules"]);
      session.resetRules();
    },
    zoomTo: (s, mask) => {
      calls.push(["zoomTo", s === scene, Array.from(mask)]);
      masks.push(mask);
    },
    drawnAtoms: radii,
    drawn: { atoms: radii, ribbons: (s) => now(s).cartoon, surface: { mesh: null, coloring: "chain" }, partners: () => null },
    describeSetting: (setting: RuleSetting) => setting.kind === "show" ? (setting.value ? "show" : "hide")
      : setting.kind === "representation" ? setting.value
      : setting.kind === "cartoon" ? `cartoon ${setting.value ? "on" : "off"}`
      : setting.kind === "opacity" ? `opacity ${Math.round(setting.value * 100)}%`
      : setting.kind === "scheme" ? `colour ${setting.value}` : `colour ${setting.value.join(",")}`,
  };
  const commands = new Commands();
  registerSelectionCommands(commands, host);
  return { scene, commands, session, saved, calls, masks, events };
}

test("show, hide, color and draw on a selection of no atoms add no rule and answer 'SETTING · no atoms'", () => {
  const { scene, commands, session, calls, events } = fakeHost();
  session.setSelection({ scene, mask: new Uint8Array(scene.header.atoms), atoms: 0, residues: 0, text: "resn XYZ" });
  events.length = 0;
  for (const [line, text] of [["hide selected", "hide · no atoms"], ["show selected", "show · no atoms"],
    ["color #ff0000, selected", "colour 255,0,0 · no atoms"], ["draw licorice, selected", "licorice · no atoms"],
    ["draw licorice, resn XYZ", "licorice · no atoms"], ["hide not all", "hide · no atoms"],
    ["color red, selected and protein", "colour 224,71,60 · no atoms"]]) {
    assert.deepEqual(commands.dispatch(line, "panel"), { ok: true, text }, line);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
  assert.deepEqual(session.rules, []);
  // remove finds no rule.
  assert.deepEqual(commands.dispatch("remove 1", "console"),
    { ok: false, position: 7, message: "there is no rule 1: 0 rules" });
});

test("draw and color on atoms none of them drawn add their rule and say so; show and hide do not", () => {
  const { commands, session, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("draw licorice, water", "console"),
    { ok: true, text: "licorice · 1 atoms · none drawn: 1 with water off" });
  assert.deepEqual(commands.dispatch("color red, water", "console"),
    { ok: true, text: "colour 224,71,60 · 1 atoms · none drawn: 1 with water off" });
  assert.deepEqual(commands.dispatch("hide water", "console"), { ok: true, text: "hide · 1 atoms" });
  assert.deepEqual(commands.dispatch("show water", "console"), { ok: true, text: "show · 1 atoms" });
  // Drawn now, the water shown: an ordinary answer.
  assert.deepEqual(commands.dispatch("draw licorice, water or index 0", "console"),
    { ok: true, text: "licorice · 2 atoms" });
  assert.deepEqual(calls.map((c) => [c[0], c[2], c[3]]), [
    ["addRule", "water", [0, 0, 0, 0, 1, 0, 0]],
    ["addRule", "water", [0, 0, 0, 0, 1, 0, 0]],
    ["addRule", "water", [0, 0, 0, 0, 1, 0, 0]],
    ["addRule", "water", [0, 0, 0, 0, 1, 0, 0]],
    ["addRule", "water or index 0", [1, 0, 0, 0, 1, 0, 0]],
  ]);
  assert.equal(session.rules.length, 5);
});

test("`selected` alone, in any case and with spaces around it, parses to no selection, current", () => {
  for (const [line, text, position] of [["show selected", "selected", 5], ["  HIDE   Selected  ", "Selected", 9],
    ["select\tSELECTED", "SELECTED", 7], ["zoom selected", "selected", 5]] as [string, string, number][]) {
    const command = parseCommand(line);
    assert.ok(command && "selection" in command && command.selection, line);
    assert.deepEqual(command.selection, { text, position, current: true, parsed: null }, line);
  }
  for (const line of ["color #f0962c, selected", "draw ballstick,  selected "]) {
    const command = parseCommand(line);
    assert.ok(command && (command.kind === "color" || command.kind === "draw"), line);
    assert.equal(command.selection.current, true, line);
    assert.equal(command.selection.parsed, null, line);
    assert.equal(command.selection.text, "selected", line);
  }
  const other = parseCommand("show protein");
  assert.ok(other && other.kind === "show");
  assert.equal(other.selection.current, false);
  assert.deepEqual(other.selection.parsed, parseSelection("protein"));
});

/** Lines with `selected` in a longer selection, and where the word starts. */
const COMBINED: [string, number][] = [["show selected and protein", 5], ["hide protein or selected", 16],
  ["zoom (selected)", 6], ["color red, not selected", 15]];

test("`selected` in a longer selection parses as a term of it, not as the current selection", () => {
  for (const [line, position] of COMBINED) {
    const command = parseCommand(line);
    assert.ok(command && "selection" in command && command.selection, line);
    assert.equal(command.selection.current, false, line);
    assert.ok(command.selection.parsed, line);
    // The term records where the word starts in the selection's text.
    assert.ok(JSON.stringify(command.selection.parsed)
      .includes(`{"kind":"selected","position":${position - command.selection.position}}`), line);
  }
  // A selection after `selected` with nothing between them is still a parse error.
  assert.throws(() => parseCommand("select selected protein"), (e: unknown) => {
    assert.ok(e instanceof CommandError, `${e}`);
    assert.equal(e.position, 16);
    return true;
  });
  const result = fakeHost().commands.dispatch("select selected protein", "console");
  assert.ok(result && !result.ok);
  assert.equal(result.position, 16);
});

test("`selected` in a longer selection is evaluated with the saved mask, its text in parentheses", () => {
  const { scene, commands, session, calls } = fakeHost();
  moveAtoms(scene); // NEAR evaluated again would pick atoms 0 and 2; the saved mask is atoms 0 and 1
  assert.deepEqual(commands.dispatch("show selected and protein", "console"), { ok: true, text: "show · 2 atoms" });
  assert.deepEqual(commands.dispatch("hide protein or selected", "console"), { ok: true, text: "hide · 4 atoms" });
  assert.deepEqual(commands.dispatch("color red, not selected", "console"),
    { ok: true, text: "colour 224,71,60 · 5 atoms" });
  assert.deepEqual(commands.dispatch("zoom (selected)", "console"), { ok: true, text: "zoom · 2 atoms" });
  assert.deepEqual(calls, [
    ["addRule", { kind: "show", value: true }, `(${NEAR}) and protein`, [1, 1, 0, 0, 0, 0, 0]],
    ["addRule", { kind: "show", value: false }, `protein or (${NEAR})`, [1, 1, 1, 1, 0, 0, 0]],
    ["addRule", { kind: "color", value: [224, 71, 60] }, `not (${NEAR})`, [0, 0, 1, 1, 1, 1, 1]],
    ["zoomTo", true, [1, 1, 0, 0, 0, 0, 0]],
  ]);
  assert.deepEqual(session.rules.map((r) => r.text), [`(${NEAR}) and protein`, `protein or (${NEAR})`, `not (${NEAR})`]);
  // select saves the substituted text; the next `selected` is that selection.
  assert.deepEqual(commands.dispatch("select SELECTED or index 4", "console"),
    { ok: true, text: "select · 3 atoms · 2 residues" });
  assert.equal(session.selection?.text, `(${NEAR}) or index 4`);
  assert.deepEqual(Array.from(session.selection!.mask), [1, 1, 0, 0, 1, 0, 0]);
  assert.deepEqual(commands.dispatch("select selected and not selected", "console"),
    { ok: true, text: "select · 0 atoms · 0 residues" });
  assert.equal(session.selection?.text, `((${NEAR}) or index 4) and not ((${NEAR}) or index 4)`);
});

test("show and hide with `selected` add their rule on the saved mask, with the saved text", () => {
  const { scene, commands, session, saved, calls, masks, events } = fakeHost();
  moveAtoms(scene);
  assert.deepEqual(commands.dispatch("show selected", "panel"), { ok: true, text: "show · 2 atoms" });
  assert.deepEqual(commands.dispatch("HIDE  Selected ", "console"), { ok: true, text: "hide · 2 atoms" });
  assert.deepEqual(calls, [
    ["addRule", { kind: "show", value: true }, NEAR, [1, 1, 0, 0, 0, 0, 0]],
    ["addRule", { kind: "show", value: false }, NEAR, [1, 1, 0, 0, 0, 0, 0]],
  ]);
  assert.ok(masks.every((mask) => mask === saved.mask));
  assert.deepEqual(events, ["rules", "rules"]);
  assert.deepEqual(session.rules.map((r) => r.text), [NEAR, NEAR]);
  assert.equal(session.selection, saved);
});

test("color and draw with `selected` add a rule with their value on the saved mask", () => {
  const { scene, commands, saved, calls, masks } = fakeHost();
  moveAtoms(scene);
  assert.deepEqual(commands.dispatch("color #f0962c, selected", "panel"), { ok: true, text: "colour 240,150,44 · 2 atoms" });
  assert.deepEqual(commands.dispatch("draw ballstick, selected", "panel"), { ok: true, text: "ballstick · 2 atoms" });
  assert.deepEqual(calls, [
    ["addRule", { kind: "color", value: [240, 150, 44] }, NEAR, [1, 1, 0, 0, 0, 0, 0]],
    ["addRule", { kind: "representation", value: "ballstick" }, NEAR, [1, 1, 0, 0, 0, 0, 0]],
  ]);
  assert.ok(masks.every((mask) => mask === saved.mask));
});

test("zoom with `selected` frames the saved mask; an empty one is not framed", () => {
  const { scene, commands, session, saved, calls, masks } = fakeHost();
  moveAtoms(scene);
  assert.deepEqual(commands.dispatch("zoom selected", "panel"), { ok: true, text: "zoom · 2 atoms" });
  assert.deepEqual(calls, [["zoomTo", true, [1, 1, 0, 0, 0, 0, 0]]]);
  assert.equal(masks[0], saved.mask);
  session.setSelection({ scene, mask: new Uint8Array(scene.header.atoms), atoms: 0, residues: 0, text: "resn XYZ" });
  calls.length = 0;
  assert.deepEqual(commands.dispatch("zoom selected", "panel"), { ok: true, text: "zoom · 0 atoms" });
  assert.deepEqual(calls, []);
});

test("select with `selected` sets the same selection again", () => {
  const { scene, commands, session, saved, calls, events } = fakeHost();
  moveAtoms(scene);
  assert.deepEqual(commands.dispatch("select selected", "console"), { ok: true, text: "select · 2 atoms · 1 residues" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, ["selection"]);
  const s = session.selection;
  assert.ok(s);
  assert.equal(s.scene, scene);
  assert.equal(s.mask, saved.mask);
  assert.deepEqual(Array.from(s.mask), [1, 1, 0, 0, 0, 0, 0]);
  assert.equal(s.text, NEAR);
  assert.equal(s.atoms, 2);
  assert.equal(s.residues, 1);
});

test("`selected` with no selection, or one on a scene no longer installed, is an error at the word", () => {
  const lines: [string, number][] = [["show selected", 5], ["hide  selected", 6], ["select selected", 7],
    ["zoom selected", 5], ["color red, selected", 11], ["draw licorice,selected", 14], ...COMBINED,
    ["select byres within 5 of selected", 25]];
  const none = fakeHost();
  none.session.clearSelection();
  // A selection saved on the scene installed before.
  const replaced = fakeHost();
  replaced.session.install(sample());
  replaced.session.setSelection(replaced.saved);
  for (const { commands, session, calls } of [none, replaced]) {
    const before = session.selection;
    for (const [line, position] of lines) {
      assert.deepEqual(commands.dispatch(line, "panel"), { ok: false, position, message: "there is no selection" }, line);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(session.rules, []);
    assert.equal(session.selection, before);
  }
  // A fresh Session, no scene installed yet: still no selection at the word; other lines keep 'no scene is shown' at 0.
  const fresh = new Session({ ...DEFAULT_STYLE }, "studio");
  const freshCalls: unknown[][] = [];
  const freshCommands = new Commands();
  registerSelectionCommands(freshCommands, {
    session: fresh,
    addRule: (...args) => freshCalls.push(["addRule", ...args]),
    removeRule: (k) => freshCalls.push(["removeRule", k]),
    resetRules: () => freshCalls.push(["resetRules"]),
    zoomTo: () => freshCalls.push(["zoomTo"]),
    drawnAtoms: () => {
      freshCalls.push(["drawnAtoms"]);
      return new Float32Array(0);
    },
    describeSetting: () => "",
  });
  for (const [line, position] of lines) {
    assert.deepEqual(freshCommands.dispatch(line, "panel"), { ok: false, position, message: "there is no selection" },
      `fresh: ${line}`);
  }
  for (const line of ["show protein", "zoom", "zoom protein"]) {
    assert.deepEqual(freshCommands.dispatch(line, "console"), { ok: false, position: 0, message: "no scene is shown" },
      `fresh: ${line}`);
  }
  assert.deepEqual(freshCalls, []);
  assert.equal(fresh.selection, null);
});
