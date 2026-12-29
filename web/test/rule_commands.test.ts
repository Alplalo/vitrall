import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE, type RuleSetting } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { type CommandOrigin, Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerSelectionCommands, registerSetCommands, type SelectionHost }
  from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { sessionLines } from "../src/session/session_commands.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: ALA 1 (protein), 2-3: GLY 2 (protein), 4: WAT 3 (water), 5-6: UNL 4 (ligand). */
function sample(): Scene {
  const atoms: [string, string, number, number, string][] = [
    ["N", "ALA", 1, 7, "protein"], ["CA", "ALA", 1, 6, "protein"],
    ["N", "GLY", 2, 7, "protein"], ["CA", "GLY", 2, 6, "protein"],
    ["O", "WAT", 3, 8, "water"],
    ["C1", "UNL", 4, 6, "ligand"], ["O1", "UNL", 4, 8, "ligand"],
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
      bounds: [[0, 0, 0], [6, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((_, i) => [i, 0, 0])),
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

/**
 * A setting as the rule list names it, close enough to the page's: 'hide', 'licorice', 'colour #e0473c', a part first
 * ('cartoon colour #e0473c'), an opacity by its percent ('surface opacity 40%').
 */
const describeSetting = (setting: RuleSetting): string => setting.kind === "show" ? (setting.value ? "show" : "hide")
  : setting.kind === "representation" ? setting.value
  : setting.kind === "cartoon" ? (setting.value ? "cartoon on" : "cartoon off")
  : `${setting.part ? `${setting.part} ` : ""}${setting.kind === "scheme" ? `colour ${setting.value}`
    : setting.kind === "opacity" ? `opacity ${Math.round(setting.value * 100)}%`
    : `colour #${setting.value.map((v) => v.toString(16).padStart(2, "0")).join("")}`}`;

/**
 * The selection and set commands, `undo` and `redo` on a session with the sample installed, every line run through
 * the history as the app runs it; `restyles` counts the host's redraws.
 */
function fakeHost() {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(sample());
  const calls: string[] = [];
  let events = 0;
  session.on("rules", () => events++);
  const host: SelectionHost = {
    session,
    addRule: (setting, text, mask) => session.addRule(setting, text, mask),
    removeRule: (k) => session.removeRule(k),
    resetRules: () => session.resetRules(),
    restyle: () => calls.push("restyle"),
    zoomTo: () => undefined,
    drawnAtoms: (s) => {
      const radii = new Float32Array(s.header.atoms * 4);
      for (let i = 0; i < s.header.atoms; i++) radii[i * 4 + 3] = 1.5;
      return radii;
    },
    describeSetting,
  };
  const commands = new Commands();
  registerSelectionCommands(commands, host);
  registerSetCommands(commands, { session });
  const history = new History({
    read: () => ({ style: session.style, look: session.look, rules: session.rules, front: null }),
    apply: (state) => session.setRules(state.rules),
  });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  const run = (line: string) => commands.dispatch(line, "console");
  return { commands, session, calls, run, history, events: () => events };
}

/** The sample with three rules: hide protein, colour red on the ligand, licorice on the ligand. */
function ruled() {
  const h = fakeHost();
  h.run("hide protein");
  h.run("color red, resn UNL");
  h.run("draw licorice, resn UNL");
  return h;
}

const ok = (text: string) => ({ ok: true, text });
const refused = (position: number, message: string) => ({ ok: false, position, message });

const LISTED = "rules · 1 hide protein · 2 colour #e0473c resn UNL · 3 licorice resn UNL";

test("rules lists each rule as N SETTING TEXT, an off one marked, or none; it changes nothing", () => {
  const { run, session, history } = fakeHost();
  assert.deepEqual(run("rules"), ok("rules · none"));
  run("hide protein");
  run("color red, resn UNL");
  run("draw licorice, resn UNL");
  const steps = history.undoSteps.length, rules = session.rules;
  assert.deepEqual(run("rules"), ok(LISTED));
  assert.deepEqual(run("  RULES  "), ok(LISTED));
  run("rule 1 off");
  assert.deepEqual(run("rules"),
    ok("rules · 1 hide protein (off) · 2 colour #e0473c resn UNL · 3 licorice resn UNL"));
  run("rule 1 on");
  assert.equal(history.undoSteps.length, steps + 2); // only the off and the on
  assert.notEqual(session.rules, rules);
  assert.deepEqual(run("rules now"), refused(6, "'rules' takes nothing after it"));
});

test("rule N off and on answer, even when it already was so, and change only when it was not", () => {
  const { run, session, calls, events, history } = ruled();
  const before = session.rules, seen = events(), steps = history.undoSteps.length;
  assert.deepEqual(run("rule 1 off"), ok("rule 1 · off"));
  assert.equal(session.rules[0].off, true);
  assert.equal(session.rules[0].text, "protein");
  assert.notEqual(session.rules, before);
  assert.deepEqual(calls, ["restyle"]);
  assert.equal(events(), seen + 1);
  // Already off: the same answer, nothing changed, no redraw, no step.
  const off = session.rules;
  assert.deepEqual(run("rule 1 off"), ok("rule 1 · off"));
  assert.equal(session.rules, off);
  assert.deepEqual(calls, ["restyle"]);
  assert.equal(events(), seen + 1);
  assert.equal(history.undoSteps.length, steps + 1);
  assert.deepEqual(run("rule 2 on"), ok("rule 2 · on")); // already on
  assert.equal(session.rules, off);
  assert.deepEqual(run("RULE 1 ON"), ok("rule 1 · on"));
  assert.equal("off" in session.rules[0], false);
  assert.deepEqual(calls, ["restyle", "restyle"]);
  assert.equal(history.undoSteps.length, steps + 2);
});

test("last names the last rule, in any case", () => {
  const { run, session } = ruled();
  assert.deepEqual(run("rule last off"), ok("rule 3 · off"));
  assert.equal(session.rules[2].off, true);
  assert.deepEqual(run("rule LAST up"), ok("rule 3 → 2"));
  assert.deepEqual(session.rules.map((r) => r.kind), ["show", "representation", "color"]);
  assert.equal(session.rules[1].off, true); // moved off
});

test("rule N up, down and to M move it, answering 'rule N → M'; the others keep their order", () => {
  const { run, session, calls } = ruled();
  const order = () => session.rules.map((r) => describeSetting(r));
  assert.deepEqual(run("rule 3 up"), ok("rule 3 → 2"));
  assert.deepEqual(order(), ["hide", "licorice", "colour #e0473c"]);
  assert.deepEqual(run("rule 1 to 3"), ok("rule 1 → 3"));
  assert.deepEqual(order(), ["licorice", "colour #e0473c", "hide"]);
  assert.deepEqual(run("rule 1 down"), ok("rule 1 → 2"));
  assert.deepEqual(order(), ["colour #e0473c", "licorice", "hide"]);
  assert.deepEqual(run("rule 3 to 1"), ok("rule 3 → 1"));
  assert.deepEqual(order(), ["hide", "colour #e0473c", "licorice"]);
  assert.equal(calls.length, 4);
  // To its own place: the answer, and nothing changed.
  const rules = session.rules;
  assert.deepEqual(run("rule 2 to 2"), ok("rule 2 → 2"));
  assert.equal(session.rules, rules);
  assert.equal(calls.length, 4);
});

test("a move past either end, or to no place, is refused", () => {
  const { run, session } = ruled();
  const rules = session.rules;
  assert.deepEqual(run("rule 1 up"), refused(7, "rule 1 is first"));
  assert.deepEqual(run("rule 3 down"), refused(7, "rule 3 is last"));
  assert.deepEqual(run("rule last down"), refused(10, "rule 3 is last"));
  assert.deepEqual(run("rule 1 to 7"), refused(10, "there is no place 7: 3 rules"));
  assert.deepEqual(run("rule 1 to 0"), refused(10, "there is no place 0: 3 rules"));
  assert.equal(session.rules, rules);
});

test("rule N = LINE puts the rule LINE adds in N's place, on, and answers its setting and atoms", () => {
  const { run, session, calls } = ruled();
  run("rule 1 off");
  calls.length = 0;
  assert.deepEqual(run("rule 1 = color blue, resn UNL and elem C"), ok("rule 1 · colour #3366ff · 1 atoms"));
  assert.equal(session.rules.length, 3);
  assert.deepEqual([session.rules[0].kind, session.rules[0].text, session.rules[0].off],
    ["color", "resn UNL and elem C", undefined]);
  assert.deepEqual(Array.from(session.rules[0].mask), [0, 0, 0, 0, 0, 1, 0]);
  assert.deepEqual(calls, ["restyle"]);
  assert.deepEqual(run("rule 2 = hide water"), ok("rule 2 · hide · 1 atoms"));
  assert.deepEqual(run("rule last=draw ballstick, protein"), ok("rule 3 · ballstick · 4 atoms"));
  assert.deepEqual(run("rule 1 = color chain, protein"), ok("rule 1 · colour chain · 4 atoms"));
  assert.equal(session.rules[0].kind, "scheme");
  assert.deepEqual(run("rule 2 = show cartoon, protein"), ok("rule 2 · cartoon on · 4 atoms"));
  assert.deepEqual(run("rule 2 = HIDE CARTOON"), ok("rule 2 · cartoon off · 7 atoms"));
  assert.deepEqual([session.rules[1].kind, session.rules[1].value, session.rules[1].text], ["cartoon", false, "all"]);
  assert.deepEqual(run("rules"),
    ok("rules · 1 colour chain protein · 2 cartoon off all · 3 ballstick protein"));
});

test("rule N = LINE chooses its atoms as the line would: the selection and the sets", () => {
  const { run, session } = ruled();
  run("select resn UNL");
  assert.deepEqual(run("rule 2 = color green, selected"), ok("rule 2 · colour #5bb85d · 2 atoms"));
  assert.equal(session.rules[1].text, "resn UNL");
  run("define wet = water");
  assert.deepEqual(run("rule 3 = show wet or selected"), ok("rule 3 · show · 3 atoms"));
  assert.equal(session.rules[2].text, "(water) or (resn UNL)");
});

test("rule N = LINE refuses a selection of no atoms, a line that adds no rule and the line's own errors", () => {
  const { run, session } = ruled();
  const rules = session.rules;
  assert.deepEqual(run("rule 1 = color red, resn ZZZ"), refused(20, "'resn ZZZ' selects no atoms"));
  assert.deepEqual(run("rule 1 = select protein"),
    refused(9, "'rule N = LINE' needs a line that adds a rule: show, hide, draw, color or opacity"));
  assert.deepEqual(run("rule 1 = zoom"),
    refused(9, "'rule N = LINE' needs a line that adds a rule: show, hide, draw, color or opacity"));
  assert.deepEqual(run("rule 1 ="),
    refused(8, "'rule N = LINE' needs a line that adds a rule: show, hide, draw, color or opacity"));
  assert.deepEqual(run("rule 1 = colour red, protein"),
    refused(9, "'rule N = LINE' needs a line that adds a rule: show, hide, draw, color or opacity"));
  // LINE's own errors, at their place in the whole line.
  const unknown = run("rule 1 = color nocolour, protein");
  assert.ok(unknown && !unknown.ok);
  assert.equal(unknown.position, 15);
  assert.match(unknown.message, /^unknown colour 'nocolour'/);
  assert.deepEqual(run("rule 1 = show"), refused(13, "'show' needs a selection"));
  const bad = run("rule 1 = hide resn");
  assert.ok(bad && !bad.ok);
  assert.ok(bad.position >= 14, `at ${bad.position}`);
  assert.deepEqual(run("rule 1 = hide selected"), refused(14, "there is no selection"));
  assert.equal(session.rules, rules);
});

test("a rule N that is not listed, no N, or anything else after N is refused where it is", () => {
  const { run, session, history } = ruled();
  const rules = session.rules, steps = history.undoSteps.length;
  assert.deepEqual(run("rule 9 off"), refused(5, "there is no rule 9: 3 rules"));
  assert.deepEqual(run("rule 0 on"), refused(5, "there is no rule 0: 3 rules"));
  assert.deepEqual(run("rule 9 = hide water"), refused(5, "there is no rule 9: 3 rules"));
  const usage = "'rule' needs a rule number: rule N off|on|up|down|to M|= LINE";
  assert.deepEqual(run("rule"), refused(4, usage));
  assert.deepEqual(run("rule  "), refused(6, usage));
  assert.deepEqual(run("rule first off"), refused(5, usage));
  const takes = "'rule N' takes off, on, up, down, to M or = LINE";
  assert.deepEqual(run("rule 1 sideways"), refused(7, takes));
  assert.deepEqual(run("rule 1"), refused(6, takes));
  assert.deepEqual(run("rule 1 off now"), refused(7, takes));
  assert.deepEqual(run("rule 1 to"), refused(7, takes));
  assert.deepEqual(run("rule 1 to x"), refused(7, takes));
  assert.deepEqual(run("rule 1 to 2 3"), refused(7, takes));
  assert.equal(session.rules, rules);
  assert.equal(history.undoSteps.length, steps);
  // One rule, or none.
  run("reset");
  run("hide water");
  assert.deepEqual(run("rule 2 off"), refused(5, "there is no rule 2: 1 rule"));
  run("reset");
  assert.deepEqual(run("rule last off"), refused(5, "there is no rule last: 0 rules"));
});

test("each change is one undo step: undo puts the rule back on, in its place, as it was", () => {
  const { run, session } = ruled();
  const before = session.rules;
  run("rule 1 off");
  assert.deepEqual(run("rule 1 off"), ok("rule 1 · off")); // no step
  assert.deepEqual(run("undo"), ok("undo · rule 1 off"));
  assert.equal(session.rules, before);
  assert.equal(session.rules[0].off, undefined);
  assert.deepEqual(run("redo"), ok("redo · rule 1 off"));
  assert.equal(session.rules[0].off, true);
  run("rule 3 to 1");
  run("rule 2 = show water");
  assert.deepEqual(run("undo"), ok("undo · rule 2 = show water"));
  assert.deepEqual(run("undo"), ok("undo · rule 3 to 1"));
  assert.deepEqual(run("undo"), ok("undo · rule 1 off"));
  assert.equal(session.rules, before);
  assert.deepEqual(run("rules"), ok(LISTED));
});

test("a session's rule lines give the rules back as they were, an off one whose text selects no atoms now among them", () => {
  const h = ruled();
  // Its text selects nothing at the frame saved (a `within` fixed at another frame, say): its atom, the ligand's C1.
  h.session.addRule({ kind: "color", value: [51, 102, 255] }, "resn ZZZ", Uint8Array.from([0, 0, 0, 0, 0, 1, 0]));
  h.run("rule last off");
  h.run("rule 1 off");
  h.run("rule 2 down");
  const none = () => [];
  const lines = sessionLines({ session: h.session, docking: () => null, scenes: none,
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: none } });
  const ruleLines = lines.filter((l) => /^(show|hide|draw|color|rule|remove) /.test(l));
  assert.deepEqual(ruleLines, ["hide protein", "rule last off", "draw licorice, resn UNL", "color #e0473c, resn UNL",
    "color #3366ff, index 5", "rule last off"]);
  const again = fakeHost();
  for (const line of ruleLines) assert.equal(again.run(line)?.ok, true, line);
  const shown = (session: Session) => session.rules.map((r) => [describeSetting(r), Array.from(r.mask), r.off]);
  assert.deepEqual(shown(again.session), shown(h.session));
});

test("a colour rule on one part is named with the part first: the answer, rules and rule N = color …, PART", () => {
  const { run, session } = ruled();
  assert.deepEqual(run("color #ff00ff, protein, cartoon"), ok("cartoon colour #ff00ff · 4 atoms"));
  assert.deepEqual(session.rules[3], { kind: "color", value: [255, 0, 255], part: "cartoon", text: "protein",
    mask: Uint8Array.from([1, 1, 1, 1, 0, 0, 0]) });
  assert.deepEqual(run("color element, resn UNL, ATOMS"), ok("atoms colour element · 2 atoms"));
  assert.deepEqual(run("rules"), ok(`${LISTED} · 4 cartoon colour #ff00ff protein · 5 atoms colour element resn UNL`));
  assert.deepEqual(run("rule 2 = color #ff00ff, protein, surface"), ok("rule 2 · surface colour #ff00ff · 4 atoms"));
  assert.equal(session.rules[1].kind === "color" && session.rules[1].part, "surface");
  // Without a part, none: the key absent.
  assert.deepEqual(run("rule 2 = color #ff00ff, protein"), ok("rule 2 · colour #ff00ff · 4 atoms"));
  assert.equal("part" in session.rules[1], false);
  // Turned off or moved, a rule keeps its part.
  run("rule 4 off");
  run("rule 4 to 1");
  assert.deepEqual(session.rules[0], { kind: "color", value: [255, 0, 255], part: "cartoon", text: "protein",
    mask: Uint8Array.from([1, 1, 1, 1, 0, 0, 0]), off: true });
  // The refusals, at their place in the whole line; nothing changes.
  const rules = session.rules;
  assert.deepEqual(run("rule 1 = color red, protein, ribbon"),
    refused(29, "'ribbon' is not a part: atoms, cartoon or surface"));
  assert.deepEqual(run("color red, cartoon"),
    refused(11, "'color' needs a selection before the part 'cartoon': color COLOUR, SEL, cartoon"));
  assert.deepEqual(run("color red, protein, "),
    refused(20, "'color' needs a part after the comma: atoms, cartoon or surface"));
  assert.equal(session.rules, rules);
});

test("a session's lines keep each rule's part, and give the rules back with it", () => {
  const h = fakeHost();
  h.run("color #ff00ff, protein, cartoon");
  h.run("color #ff00ff, protein, atoms");
  h.run("rule last off");
  h.run("color chain, resn UNL, surface");
  h.run("color red, water");
  const none = () => [];
  const lines = sessionLines({ session: h.session, docking: () => null, scenes: none,
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: none } });
  const ruleLines = lines.filter((l) => /^(show|hide|draw|color|rule|remove) /.test(l));
  assert.deepEqual(ruleLines, ["color #ff00ff, protein, cartoon", "color #ff00ff, protein, atoms", "rule last off",
    "color chain, resn UNL, surface", "color #e0473c, water"]);
  const again = fakeHost();
  for (const line of ruleLines) assert.equal(again.run(line)?.ok, true, line);
  assert.deepEqual(again.session.rules.map((r) => ({ ...r, mask: Array.from(r.mask) })),
    h.session.rules.map((r) => ({ ...r, mask: Array.from(r.mask) })));
});

test("opacity N, SEL, PART adds an opacity rule, named as a colour rule is: answer, rules, rule N = opacity …", () => {
  const { run, session } = ruled();
  assert.deepEqual(run("opacity 40, protein, surface"), ok("surface opacity 40% · 4 atoms"));
  assert.deepEqual(session.rules[3], { kind: "opacity", value: 0.4, part: "surface", text: "protein",
    mask: Uint8Array.from([1, 1, 1, 1, 0, 0, 0]) });
  assert.deepEqual(run("OPACITY 25 , resn UNL , Cartoon"), ok("cartoon opacity 25% · 2 atoms"));
  // Without a part, the ribbon and the surface (the key absent); without SEL, all atoms.
  assert.deepEqual(run("opacity 100, water"), ok("opacity 100% · 1 atoms"));
  assert.equal("part" in session.rules[5], false);
  assert.deepEqual(run("opacity 1"), ok("opacity 1% · 7 atoms"));
  assert.equal(session.rules[6].text, "all");
  assert.deepEqual(run("rules"), ok(`${LISTED} · 4 surface opacity 40% protein · 5 cartoon opacity 25% resn UNL · `
    + "6 opacity 100% water · 7 opacity 1% all"));
  assert.deepEqual(run("rule 4 = opacity 60, protein, cartoon"), ok("rule 4 · cartoon opacity 60% · 4 atoms"));
  assert.deepEqual(session.rules[3], { kind: "opacity", value: 0.6, part: "cartoon", text: "protein",
    mask: Uint8Array.from([1, 1, 1, 1, 0, 0, 0]) });
  // Off, on, moved and removed as any rule; each change one undo step.
  assert.deepEqual(run("rule 4 off"), ok("rule 4 · off"));
  assert.equal(session.rules[3].off, true);
  assert.deepEqual(run("rule 4 to 1"), ok("rule 4 → 1"));
  assert.equal(session.rules[0].kind, "opacity");
  assert.deepEqual(run("undo")?.ok, true);
  assert.equal(session.rules[3].kind, "opacity");
  assert.deepEqual(run("remove 4"), ok("removed rule 4"));
  assert.equal(session.rules.length, 6);
  assert.deepEqual(run("undo")?.ok, true);
  assert.equal(session.rules.length, 7);
});

test("opacity refuses 0, over 100, not a whole number and a part that is not one; the atoms are a part", () => {
  const { run, session } = ruled();
  const rules = session.rules;
  assert.deepEqual(run("opacity 0, protein, surface"), refused(8, "0% draws nothing: `hide SEL` hides"));
  assert.deepEqual(run("opacity 000"), refused(8, "0% draws nothing: `hide SEL` hides"));
  for (const n of ["150", "101", "half", "40.5", "-5", "40%"]) {
    assert.deepEqual(run(`opacity ${n}, protein, surface`), refused(8, "opacity is a percent from 1 to 100"), n);
  }
  assert.deepEqual(run("opacity"), refused(7, "'opacity' needs a percent: opacity N[, SEL[, PART]]"));
  assert.deepEqual(run("opacity 40, protein, ribbon"), refused(21, "'ribbon' is not a part: atoms, cartoon or surface"));
  assert.deepEqual(run("opacity 40, surface"),
    refused(12, "'opacity' needs a selection before the part 'surface': opacity N, SEL, surface"));
  assert.deepEqual(run("rule 1 = opacity 0, protein"), refused(17, "0% draws nothing: `hide SEL` hides"));
  assert.equal(session.rules, rules);
});

test("opacity N, SEL, atoms adds a rule on the atoms alone: 'atoms opacity 40% · K atoms'", () => {
  const { run, session } = ruled();
  assert.deepEqual(run("opacity 40, protein, atoms"), ok("atoms opacity 40% · 4 atoms"));
  assert.deepEqual(session.rules[3], { kind: "opacity", value: 0.4, part: "atoms", text: "protein",
    mask: Uint8Array.from([1, 1, 1, 1, 0, 0, 0]) });
});

test("a session's lines write an opacity rule as `opacity N, TEXT[, PART]`, and give it back", () => {
  const h = fakeHost();
  h.run("opacity 40, protein, surface");
  h.run("opacity 75, resn UNL");
  h.run("rule last off");
  const none = () => [];
  const lines = sessionLines({ session: h.session, docking: () => null, scenes: none,
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: none } });
  const ruleLines = lines.filter((l) => /^(opacity|rule) /.test(l));
  assert.deepEqual(ruleLines, ["opacity 40, protein, surface", "opacity 75, resn UNL", "rule last off"]);
  const again = fakeHost();
  for (const line of ruleLines) assert.equal(again.run(line)?.ok, true, line);
  assert.deepEqual(again.session.rules.map((r) => ({ ...r, mask: Array.from(r.mask) })),
    h.session.rules.map((r) => ({ ...r, mask: Array.from(r.mask) })));
});

test("rule and rules have their usage and a one-sentence summary", () => {
  const { commands } = fakeHost();
  const [ruleUsage, ruleSummary] = commands.describe("rule")!.split("\n");
  assert.equal(ruleUsage, "rule N off|on|up|down|to M|= LINE");
  assert.match(ruleSummary, /^[A-Z].*\.$/);
  const [rulesUsage, rulesSummary] = commands.describe("rules")!.split("\n");
  assert.equal(rulesUsage, "rules");
  assert.match(rulesSummary, /^[A-Z].*\.$/);
});

test("show only SEL hides every other atom and shows SEL's: two rules of the list, one line, one undo step", () => {
  const { run, session, history } = fakeHost();
  const listed = () => session.rules.map((r) => [r.kind, "value" in r && r.value, r.text, Array.from(r.mask)]);
  run("hide resn UNL");
  const before = session.rules, steps = history.undoSteps.length;
  assert.deepEqual(run("show only resn UNL"), ok("show only · 2 atoms"));
  assert.deepEqual(listed().slice(1), [["show", false, "not (resn UNL)", [1, 1, 1, 1, 1, 0, 0]],
    ["show", true, "resn UNL", [0, 0, 0, 0, 0, 1, 1]]]);
  assert.deepEqual(run("rules"), ok("rules · 1 hide resn UNL · 2 hide not (resn UNL) · 3 show resn UNL"));
  assert.equal(history.undoSteps.length, steps + 1);
  assert.deepEqual(run("undo"), ok("undo · show only resn UNL"));
  assert.equal(session.rules, before);
  assert.equal(run("redo")?.ok, true);
  assert.equal(session.rules.length, 3);
  // A session needs nothing new: hide and show.
  const none = () => [];
  const lines = sessionLines({ session, docking: () => null, scenes: none, lines: { interactions: none, surface: none,
    labels: none, measures: none, fit: none, box: none, view: none, clip: none } });
  assert.deepEqual(lines.filter((line) => /^(show|hide) /.test(line)),
    ["hide resn UNL", "hide not (resn UNL)", "show resn UNL"]);
});

test("show only selected takes the saved selection's atoms; an `or` keeps its meaning under the others' not", () => {
  const { run, session } = fakeHost();
  run("select resn UNL or water");
  assert.deepEqual(run("show only selected"), ok("show only · 3 atoms"));
  assert.deepEqual(run("show only resn GLY or water"), ok("show only · 3 atoms"));
  assert.deepEqual(session.rules.map((r) => [r.text, Array.from(r.mask)]), [
    ["not (resn UNL or water)", [1, 1, 1, 1, 0, 0, 0]], ["resn UNL or water", [0, 0, 0, 0, 1, 1, 1]],
    ["not (resn GLY or water)", [1, 1, 0, 0, 0, 1, 1]], ["resn GLY or water", [0, 0, 1, 1, 1, 0, 0]]]);
});

test("show only of no atoms changes nothing, of all adds no hide; alone, unparsed or as `rule N =` it is refused", () => {
  const { run, session, history } = ruled();
  const { rules } = session, steps = history.undoSteps.length;
  assert.deepEqual(run("show only resn XYZ"), ok("show only · no atoms"));
  assert.deepEqual(run("show only"), refused(9, "'show only' needs a selection"));
  assert.deepEqual(run("show only selected"), refused(10, "there is no selection"));
  assert.deepEqual(run("rule 1 = show only water"),
    refused(9, "'show only' adds two rules: 'rule N = LINE' takes one"));
  assert.equal(session.rules, rules);
  assert.equal(history.undoSteps.length, steps);
  assert.deepEqual(run("show only all"), ok("show only · 7 atoms"));
  assert.deepEqual(session.rules.slice(rules.length).map((r) => [r.kind, r.text]), [["show", "all"]]);
});

test("a rule line on no atoms adds no rule from the console, but keeps its rule in a session being opened", () => {
  const h = fakeHost();
  assert.equal(h.run("hide protein")?.ok, true);
  const before = h.session.rules.length;
  const typed = h.commands.dispatch("color red, resn ZZZ", "console");
  assert.ok(typed?.ok && typed.text.endsWith("· no atoms"), JSON.stringify(typed));
  assert.equal(h.session.rules.length, before);
  // Opening a session: the saved off rule on no atoms comes back, and `rule last off` turns it off, not the one before.
  const replay = (line: string) => h.commands.dispatch(line, "session" as string as CommandOrigin);
  const answer = replay("color red, resn ZZZ");
  assert.equal(answer?.ok, true);
  assert.ok(answer?.ok && answer.text.endsWith("· no atoms"), JSON.stringify(answer));
  assert.equal(h.session.rules.length, before + 1);
  assert.equal(replay("rule last off")?.ok, true);
  assert.deepEqual(h.session.rules.map((r) => [r.text, r.off === true]), [["protein", false], ["resn ZZZ", true]]);
});
