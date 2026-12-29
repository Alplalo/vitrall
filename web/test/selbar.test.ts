import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CONSOLE_COLOURS, parseCommand } from "../src/session/grammar.ts";
import { SWATCHES } from "../src/core/swatches.ts";
import type { Scene } from "../src/core/scene.ts";
import { build, DEFAULT_STYLE, type Rule, type RuleSetting, type Style } from "../src/core/palette.ts";
import { type BarControl, barLine, barTitle, chipFixed, chipTitle, colourRewrites, controlDisabled, countText, FIELD_TITLE,
  fieldAfter, type FieldState, fieldTexts, fixedFrame, focusDisabled, oneLine, residueName, shortened, stripTexts, type TitledControl }
  from "../src/ui/select_panel.ts";
import { PARTS, partSaid, partWords } from "../src/ui/part.ts";

const TEAL = "#3fa7a0";

/** Two residues of chain A (BEN 1 of two atoms, CA 480) and two waters without a chain; of the object 0, the waters of 1. */
function sample(...objects: string[]): Scene {
  const categories = ["ligand", "ion", "water"];
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: 5, bonds: 0, residues: 4,
      bounds: [[0, 0, 0], [1, 1, 1]], box: null, categories,
      names: { atoms: ["C1", "H1", "CA", "O"], residues: ["BEN", "CA", "HOH"], chains: ["A", " "] }, arrays: {}, objects },
    positions: new Float32Array(15), elements: Uint8Array.of(6, 1, 20, 8, 8), categories: Uint8Array.of(0, 0, 1, 2, 2),
    radii: new Float32Array(5).fill(1.7), residueIndex: Uint32Array.of(0, 0, 1, 2, 3), bonds: new Uint32Array(0),
    atomNames: Uint16Array.of(0, 1, 2, 3, 3), residueNames: Uint16Array.of(0, 1, 2, 2),
    residueChains: Uint16Array.of(0, 0, 1, 1), residueNumbers: Int32Array.of(1, 480, 501, 502),
    atomOwners: Uint8Array.of(0, 0, 0, 1, 1),
  } as unknown as Scene;
}
const ALL_SHOWN = { ...DEFAULT_STYLE, showWater: true, showIons: true, showHydrogens: true };
/** The rule Session.drawRules ends with, of the atoms of the objects hidden. */
const away = (mask: Uint8Array): Rule => ({ kind: "show", value: false, text: "hidden objects", mask, away: true });
/** What the strip says with these atoms selected (null: nothing), by that text, under a style and rules. */
const says = (atoms: number[] | null, { text = "sel", style = ALL_SHOWN, rules = [] as Rule[], scene = sample("one"),
  hidden = null as Uint8Array | null } = {}) => {
  const mask = Uint8Array.from({ length: 5 }, (_, i) => (atoms?.includes(i) ? 1 : 0));
  const residues = new Set(atoms?.map((i) => scene.residueIndex[i])).size;
  const { name, count, lit, selected } = stripTexts({ installed: scene, style, drawRules: hidden ? [...rules, away(hidden)] : rules,
    selection: atoms && { scene, mask, atoms: atoms.length, residues, text } });
  return [name, count, lit, selected];
};
const ruleOn = (setting: RuleSetting, ...atoms: number[]): Rule =>
  ({ ...setting, text: "t", mask: Uint8Array.from({ length: 5 }, (_, i) => (atoms.includes(i) ? 1 : 0)) }) as Rule;

test("the strip says everything, the selection by its residue or its text, no match, or nothing open; lit with atoms", () => {
  assert.deepEqual(says(null), ["Everything", "5 atoms", false, false]);
  assert.deepEqual(says([0, 1]), ["BEN A 1", "2 atoms", true, true]);
  assert.deepEqual(says([2]), ["CA A 480", "1 atom", true, true]);
  assert.deepEqual(says([3]), ["HOH 501", "1 atom", true, true]); // no chain
  assert.deepEqual(says([3, 4], { text: "water" }), ["water", "2 atoms", true, true]);
  assert.deepEqual(says([0], { text: "resn BEN and elem C" }), ["resn BEN and elem C", "1 atom", true, true]); // part of one
  assert.deepEqual(says([], { text: "resn XYZ" }), ["Nothing matches", "0 atoms", false, true]);
  const nothing = { installed: null, selection: null, style: ALL_SHOWN, drawRules: [] };
  assert.deepEqual(stripTexts(nothing), { name: "Nothing open", count: "", lit: false, selected: false });
  // A selection on another scene is none.
  const other = { scene: sample("one"), mask: new Uint8Array(5).fill(1), atoms: 5, residues: 4, text: "all" };
  assert.equal(stripTexts({ ...nothing, installed: sample("one"), selection: other }).name, "Everything");
});

test("with several objects open a residue's name says its object", () => {
  const scene = sample("trypsin", "bath");
  assert.equal(residueName(scene, Uint8Array.of(1, 1, 0, 0, 0)), "BEN A 1 · trypsin");
  assert.equal(residueName(scene, Uint8Array.of(0, 0, 0, 0, 1)), "HOH 502 · bath");
  assert.equal(residueName(scene, new Uint8Array(5)), null);
});

test("the count says apart the atoms not drawn: a kind off, a rule, an object hidden", () => {
  assert.equal(countText(1701, 0), "1701 atoms");
  assert.equal(countText(1701, 62), "1701 atoms, 62 hidden");
  const count = (atoms: number[] | null, more: Parameters<typeof says>[1]) => says(atoms, more)[1];
  assert.equal(count(null, { style: { ...ALL_SHOWN, showWater: false } }), "5 atoms, 2 hidden");
  assert.equal(count(null, { style: { ...ALL_SHOWN, showIons: false, showHydrogens: false } }), "5 atoms, 2 hidden");
  assert.equal(count([0, 1], { style: { ...ALL_SHOWN, showWater: false } }), "2 atoms");
  const hide = ruleOn({ kind: "show", value: false }, 0, 1), show = ruleOn({ kind: "show", value: true }, 3);
  assert.equal(count([0, 1], { rules: [hide] }), "2 atoms, 2 hidden");
  assert.equal(count(null, { rules: [{ ...hide, off: true }] }), "5 atoms");
  assert.equal(count(null, { style: { ...ALL_SHOWN, showWater: false }, rules: [hide, show] }), "5 atoms, 3 hidden");
  // Those of an object hidden, one hidden already counted once.
  const hidden = Uint8Array.of(0, 0, 0, 1, 1);
  assert.equal(count(null, { hidden }), "5 atoms, 2 hidden");
  assert.equal(count(null, { hidden, style: { ...ALL_SHOWN, showWater: false } }), "5 atoms, 2 hidden");
});

test("the strip has room for each figure of its count in thousands from 10000 on", () => {
  for (const [atoms, hidden, seen] of [[494769, 366389, "495k atoms, 366k hidden"], [10000, 9999, "10k atoms, 9999 hidden"],
    [9999, 62, "9999 atoms, 62 hidden"], [13284, 0, "13k atoms"], [1, 0, "1 atom"]] as const) {
    assert.equal(shortened(countText(atoms, hidden)), seen);
  }
  assert.equal(shortened(""), "");
});

test("the atoms counted hidden are those build() does not draw, the interactions' partners drawn but of an object hidden", () => {
  const scene = sample("one"), style: Style = { ...ALL_SHOWN, representation: "licorice", showWater: false };
  const drawRules = [ruleOn({ kind: "show", value: false }, 0, 1), away(Uint8Array.of(0, 0, 1, 0, 0))];
  const session = { installed: scene, style, drawRules, selection: null };
  for (const [mask, wanted] of [[null, "5 atoms, 5 hidden"], [Uint8Array.of(1, 1, 0, 0, 0), "5 atoms, 3 hidden"],
    [Uint8Array.of(1, 0, 1, 1, 0), "5 atoms, 3 hidden"], [Uint8Array.of(1, 1, 1, 1, 1), "5 atoms, 1 hidden"]] as const) {
    assert.equal(stripTexts(session, mask && { scene, mask }).count, wanted);
    const { atoms } = build(scene, style, drawRules, mask);
    assert.equal(countText(5, [0, 1, 2, 3, 4].filter((i) => atoms[i * 4 + 3] === 0).length), wanted);
  }
  // Partners of another scene are not drawn on this one.
  const other = { scene: sample("one"), mask: new Uint8Array(5).fill(1) };
  assert.equal(stripTexts(session, other).count, "5 atoms, 5 hidden");
});

test("a line's end pasted in the field is read as a space, each place as it was", () => {
  assert.equal(oneLine("protein\nand not elem H"), "protein and not elem H");
  assert.equal(oneLine("resn BEN\r\n"), "resn BEN  ");
});

test("the field and the result line show the selection on the installed scene, counts in plain digits", () => {
  const scene = {};
  const selection = { scene, text: "protein", atoms: 13284, residues: 1629 };
  assert.deepEqual(fieldTexts({ installed: scene, selection }),
    { field: "protein", result: "13284 atoms · 1629 residues" });
  assert.deepEqual(fieldTexts({ installed: scene, selection: { scene, text: "water", atoms: 494769, residues: 7 } }),
    { field: "water", result: "494769 atoms · 7 residues" });
  assert.deepEqual(fieldTexts({ installed: scene, selection: { scene, text: "index 3", atoms: 1, residues: 1 } }),
    { field: "index 3", result: "1 atoms · 1 residues" });
});

test("a selection of no atoms keeps its text and shows its count", () => {
  const scene = {};
  // `select resn XYZ` entered: it matched nothing.
  assert.deepEqual(fieldTexts({ installed: scene, selection: { scene, text: "resn XYZ", atoms: 0, residues: 0 } }),
    { field: "resn XYZ", result: "0 atoms · 0 residues" });
  // `select none` typed.
  assert.deepEqual(fieldTexts({ installed: scene, selection: { scene, text: "none", atoms: 0, residues: 0 } }),
    { field: "none", result: "0 atoms · 0 residues" });
});

test("the field and the result line are empty while there is no selection on the installed scene", () => {
  const scene = {};
  const empty = { field: "", result: "" };
  // `pick none`, a click on empty space, the palette's Select nothing: the selection cleared.
  assert.deepEqual(fieldTexts({ installed: scene, selection: null }), empty);
  // Another scene installed (a scene opened, a pose shown): the selection was on the scene before.
  const before = { scene, text: "protein", atoms: 120, residues: 12 };
  assert.deepEqual(fieldTexts({ installed: {}, selection: before }), empty);
  assert.deepEqual(fieldTexts({ installed: {}, selection: { scene, text: "none", atoms: 0, residues: 0 } }), empty);
  assert.deepEqual(fieldTexts({ installed: {}, selection: null }), empty);
  // No scene installed at all.
  assert.deepEqual(fieldTexts({ installed: null, selection: before }), empty);
  assert.deepEqual(fieldTexts({ installed: null, selection: null }), empty);
});

const MESSAGE = "error at 4: 'resn' needs at least one value";

test("a change of the selection or of the scene shows what fieldTexts says, a draft or an error replaced", () => {
  const scene = {};
  const draft: FieldState = { field: "resn UN", result: "", error: "", entered: false };
  const failed: FieldState = { field: "resn", result: "120 atoms · 12 residues", error: MESSAGE, entered: true };
  const counted = fieldTexts({ installed: scene, selection: { scene, text: "protein", atoms: 13284, residues: 1629 } });
  for (const state of [draft, failed]) {
    assert.deepEqual(fieldAfter(state, "changed", counted),
      { field: "protein", result: "13284 atoms · 1629 residues", error: "", entered: false });
    // The selection cleared (`pick none` of a selection), another scene installed.
    assert.deepEqual(fieldAfter(state, "changed", { field: "", result: "" }),
      { field: "", result: "", error: "", entered: false });
  }
  // `select resn XYZ` entered: a selection of no atoms, its text kept.
  assert.deepEqual(fieldAfter(draft, "changed", { field: "resn XYZ", result: "0 atoms · 0 residues" }),
    { field: "resn XYZ", result: "0 atoms · 0 residues", error: "", entered: false });
});

test("a text typed and not entered stays while neither the selection nor the scene changes", () => {
  const draft: FieldState = { field: "resn UN", result: "120 atoms · 12 residues", error: "", entered: false };
  assert.deepEqual(fieldAfter(draft, "none", { field: "protein", result: "120 atoms · 12 residues" }), draft);
  // An explicit clear of a selection already cleared leaves a draft never entered alone.
  const typed: FieldState = { field: "resn UN", result: "", error: "", entered: false };
  assert.deepEqual(fieldAfter(typed, "cleared", { field: "", result: "" }), typed);
});

test("an explicit clear drops a submitted error and its text, but keeps a draft typed after it", () => {
  const empty = { field: "", result: "" };
  // No selection: `resn` entered, refused; then Select nothing (`pick none`): the field and its error are cleared.
  const submitted: FieldState = { field: "resn", result: "", error: MESSAGE, entered: true };
  assert.deepEqual(fieldAfter(submitted, "cleared", empty), { field: "", result: "", error: "", entered: false });
  // The same, with `resn UNL` typed after the refusal and not entered: the draft stays, the stale error goes.
  const drafted: FieldState = { field: "resn UNL", result: "", error: MESSAGE, entered: false };
  assert.deepEqual(fieldAfter(drafted, "cleared", empty),
    { field: "resn UNL", result: "", error: "", entered: false });
  // Without a clear, the error stays with its text.
  assert.deepEqual(fieldAfter(submitted, "none", empty), submitted);
});

test("an error under the field goes when the field changes; the count of the last selection stays", () => {
  const failed: FieldState = { field: "resn UNL)", result: "120 atoms · 12 residues", error: MESSAGE, entered: true };
  assert.deepEqual(fieldAfter(failed, "typed", { field: "protein", result: "120 atoms · 12 residues" }),
    { field: "resn UNL)", result: "120 atoms · 12 residues", error: "", entered: false });
  // An error never shows in the result line: it keeps the selection's count.
  assert.equal(failed.result, "120 atoms · 12 residues");
});

test("the count's title is the full count, and goes when the selection clears", () => {
  const scene = {};
  const water = fieldTexts({ installed: scene, selection: { scene, text: "water", atoms: 365193, residues: 121731 } });
  const shown = fieldAfter({ field: "", result: "", error: "", entered: false }, "changed", water);
  assert.equal(shown.result, "365193 atoms · 121731 residues");
  assert.equal(chipTitle(shown.result), "365193 atoms · 121731 residues");
  assert.equal(chipTitle("0 atoms · 0 residues"), "0 atoms · 0 residues");
  // `pick none`: the selection cleared, the result line empty and without a title.
  const cleared = fieldAfter(shown, "changed", fieldTexts({ installed: scene, selection: null }));
  assert.equal(cleared.result, "");
  assert.equal(chipTitle(cleared.result), null);
  // An explicit clear of a selection already cleared leaves it without a title.
  assert.equal(chipTitle(fieldAfter(cleared, "cleared", { field: "", result: "" }).result), null);
});

test("a selection fixed in time adds the frame to the chip's title and gives the chip the class fixed", () => {
  const scene = {};
  const fixed = { installed: scene, selection: { scene, frame: 3 } };
  assert.equal(fixedFrame(fixed), 3);
  assert.equal(fixedFrame({ installed: scene, selection: { scene } }), null);
  assert.equal(fixedFrame({ installed: {}, selection: { scene, frame: 3 } }), null); // on another scene
  assert.equal(fixedFrame({ installed: scene, selection: null }), null);
  assert.equal(fixedFrame({ installed: null, selection: { scene, frame: 3 } }), null);
  assert.equal(chipTitle("12 atoms · 4 residues", 3), "12 atoms · 4 residues\nFixed at frame 3: these atoms stay "
    + "selected as the frames play. Enter the text again to choose at the frame shown.");
  assert.equal(chipTitle("12 atoms · 4 residues", null), "12 atoms · 4 residues");
  assert.equal(chipTitle("", 3), null);
  assert.equal(chipFixed("12 atoms · 4 residues", 3), true);
  assert.equal(chipFixed("12 atoms · 4 residues", null), false);
  assert.equal(chipFixed("", 3), false);
  // The skin marks the class with its own tokens, in a way that never moves the slots: in taller, a solid inner line
  // of the chip's ink (it draws nothing dashed).
  const fixedRule = (skin: string) => {
    const css = readFileSync(new URL(`../static/skins/${skin}/skin.css`, import.meta.url), "utf8");
    const rule = /#select-result\.fixed[^{]*\{([^}]*)\}/.exec(css);
    assert.ok(rule, skin);
    assert.doesNotMatch(rule[1], /(^|[;\s])(border|width|padding|margin)\s*:/, skin);
    return rule[1];
  };
  const taller = fixedRule("taller");
  assert.match(taller, /box-shadow:\s*inset 0 0 0 var\(--bw\) var\(--sel-on\)/);
  assert.doesNotMatch(taller, /dashed|dotted/);
});

test("the swatches are six console colours, in order, each with the console's value", () => {
  assert.deepEqual(SWATCHES.map((s) => [s.name, s.colour]), [
    ["orange", "#f0962c"], ["teal", TEAL], ["magenta", "#d14fa8"], ["green", "#5bb85d"], ["yellow", "#e8c23c"],
    ["grey", "#9a9ea6"],
  ]);
  for (const { name, colour } of SWATCHES) {
    assert.equal(CONSOLE_COLOURS[name], colour, name);
    const command = parseCommand(`color ${name}, all`);
    assert.ok(command && command.kind === "color", name);
    assert.deepEqual(command.value, [1, 3, 5].map((k) => parseInt(colour.slice(k, k + 2), 16)), name);
  }
});

test("teal is a console colour, and gray is grey", () => {
  const teal = parseCommand("color Teal, resn XYZ");
  assert.ok(teal && teal.kind === "color");
  assert.deepEqual(teal.value, [0x3f, 0xa7, 0xa0]);
  const gray = parseCommand("color gray, all");
  const grey = parseCommand("color grey, all");
  assert.ok(gray && gray.kind === "color" && grey && grey.kind === "color");
  assert.deepEqual(gray.value, grey.value);
  assert.deepEqual(parseCommand("color GRAY, all"), gray);
});

test("a scheme's name, in any case, colours by that scheme; an unknown name is refused at the value", () => {
  const chain = parseCommand("color Chain, all");
  assert.ok(chain && chain.kind === "color" && "scheme" in chain);
  assert.equal(chain.value, "chain");
  assert.throws(() => parseCommand("color plaid, all"), {
    message: "unknown colour 'plaid': a colour name (red, orange, yellow, green, cyan, blue, purple, magenta, pink, white, "
      + "grey, black, teal, gray), #rrggbb, a scheme (element, category, chain, ss or rainbow) or default",
    position: 6,
  });
});

test("with the selection, every control acts on selected", () => {
  assert.equal(barLine("zoom", "selection"), "zoom selected");
  assert.equal(barLine("show", "selection"), "show selected");
  assert.equal(barLine("hide", "selection"), "hide selected");
  assert.equal(barLine("hide-others", "selection"), "show only selected");
  assert.equal(barLine("colour", "selection", TEAL), `color ${TEAL}, selected`);
  assert.equal(barLine("swatch", "selection", TEAL), `color ${TEAL}, selected`);
});

test("with none, the controls act on everything, and Hide and Show only have no line", () => {
  assert.equal(barLine("zoom", "none"), "zoom all");
  assert.equal(barLine("show", "none"), "show all");
  assert.equal(barLine("hide", "none"), null);
  assert.equal(barLine("hide-others", "none"), null);
  assert.equal(barLine("colour", "none", TEAL), `color ${TEAL}, all`);
  assert.equal(barLine("swatch", "none", TEAL), `color ${TEAL}, all`);
});

test("the swatches, the colour and Default act on the part chosen of the target, and nothing else changes with it", () => {
  for (const control of ["colour", "swatch"] as const) {
    assert.equal(barLine(control, "selection", TEAL, "carbons"), `color ${TEAL}, selected and elem C, atoms`);
    assert.equal(barLine(control, "none", TEAL, "carbons"), `color ${TEAL}, elem C, atoms`);
    assert.equal(barLine(control, "selection", TEAL, "cartoon"), `color ${TEAL}, selected, cartoon`);
    assert.equal(barLine(control, "none", TEAL, "surface"), `color ${TEAL}, all, surface`);
  }
  assert.deepEqual([barLine("default", "selection"), barLine("default", "none")], ["color default, selected", "color default, all"]);
  for (const part of PARTS) {
    assert.equal(barLine("default", "selection", "", part), `color default, ${partWords(true, part)}`);
    assert.equal(barLine("default", "none", "", part), `color default, ${partWords(false, part)}`);
    for (const control of ["zoom", "show", "hide", "hide-others", "focus"] as const) {
      for (const target of ["selection", "none"] as const) {
        assert.equal(barLine(control, target, "", part), barLine(control, target));
        assert.equal(barTitle(control, target, "", part), barTitle(control, target));
      }
    }
  }
  assert.deepEqual((["zoom", "show", "hide", "hide-others", "focus"] as const).map((c) => barLine(c, "selection", "", "carbons")),
    ["zoom selected", "show selected", "hide selected", "show only selected", "focus selected"]);
});

test("no line for a colour that is not #rrggbb", () => {
  for (const target of ["selection", "none"] as const) {
    for (const control of ["colour", "swatch"] as const) {
      for (const value of ["", "teal", "#3fa7a", "#3fa7a0ff"]) assert.equal(barLine(control, target, value), null);
    }
  }
});

test("every line parses", () => {
  const controls: BarControl[] = ["zoom", "show", "hide", "hide-others", "colour", "swatch", "default"];
  for (const target of ["selection", "none"] as const) {
    for (const control of controls) {
      for (const part of PARTS) {
        const line = barLine(control, target, TEAL, part);
        if (line === null) continue;
        assert.doesNotThrow(() => parseCommand(line), line);
      }
    }
  }
});

test("every control's title names what it does and the line it sends on the target", () => {
  assert.equal(barTitle("zoom", "selection"), "Zoom to the selection · zoom selected");
  assert.equal(barTitle("zoom", "none"), "Zoom to everything · zoom all");
  assert.equal(barTitle("focus", "selection"), "Focus on the selection: ribbon, pocket, ligand (f) · focus selected");
  assert.equal(barTitle("focus", "none"), "Focus on the selection: ribbon, pocket, ligand (f) · needs a selection");
  assert.equal(barTitle("show", "selection"), "Show the selection · show selected");
  assert.equal(barTitle("show", "none"), "Show everything · show all");
  assert.equal(barTitle("hide", "selection"), "Hide the selection · hide selected");
  assert.equal(barTitle("hide", "none"), "Hide the selection · needs a selection");
  assert.equal(barTitle("hide-others", "selection"), "Hide everything but the selection · show only selected");
  assert.equal(barTitle("hide-others", "none"), "Hide everything but the selection · needs a selection");
  // The colour input: its value is chosen at use, so its title names what it sends by its kind.
  assert.equal(barTitle("colour", "selection"), "Colour the selection with the colour picked · color COLOUR, selected");
  assert.equal(barTitle("colour", "none"), "Colour everything with the colour picked · color COLOUR, all");
  assert.equal(barTitle("colour", "none", TEAL), `Colour everything with the colour picked · color ${TEAL}, all`);
  assert.equal(barTitle("colour", "selection", "", "carbons"),
    "Colour the selection's carbons with the colour picked · color COLOUR, selected and elem C, atoms");
  assert.equal(barTitle("colour", "none", "", "cartoon"), "Colour the cartoon with the colour picked · color COLOUR, all, cartoon");
  // A swatch: its name first, then the line its click sends, with its colour.
  assert.equal(barTitle("swatch", "selection", "teal"), `teal · color ${TEAL}, selected`);
  assert.equal(barTitle("swatch", "none", "teal"), `teal · color ${TEAL}, all`);
  assert.equal(barTitle("swatch", "none", "teal", "carbons"), `teal on all the carbons · color ${TEAL}, elem C, atoms`);
  assert.equal(barTitle("swatch", "selection", "teal", "surface"), `teal on the selection's surface · color ${TEAL}, selected, surface`);
  // Default: the colours there are with no colour rule.
  assert.equal(barTitle("default", "selection"), "Give the selection the base scheme's colours back · color default, selected");
  assert.equal(barTitle("default", "none"), "Give everything the base scheme's colours back · color default, all");
  assert.equal(barTitle("default", "none", "", "atoms"), "Give all the atoms the base scheme's colours back · color default, all, atoms");
  assert.equal(barTitle("field", "selection"), FIELD_TITLE);
  assert.equal(barTitle("field", "none"), FIELD_TITLE);
});

test("on each target, every title holds the line barLine gives its control", () => {
  const titled: TitledControl[] = ["field", "zoom", "focus", "show", "hide", "hide-others", "colour", "swatch", "default"];
  for (const target of ["selection", "none"] as const) {
    for (const part of PARTS) {
      for (const control of ["colour", "swatch", "default"] as const) {
        const title = barTitle(control, target, control === "swatch" ? "teal" : TEAL, part);
        assert.ok(title.endsWith(` · ${barLine(control, target, TEAL, part)}`), title);
        assert.ok(title.includes(partSaid(target === "selection", part)) || (control === "swatch" && part === "all"), title);
      }
    }
    for (const control of titled) {
      if (control === "field") {
        // The field sends no line.
        assert.equal(barTitle(control, target), FIELD_TITLE);
        continue;
      }
      // Each control with the value it sends, a colour; each swatch with its own.
      const values: [string, string][] = control === "swatch" ? SWATCHES.map((s) => [s.name, s.colour]) : [[TEAL, TEAL]];
      for (const [given, sent] of values) {
        const title = barTitle(control, target, given);
        assert.ok(title.trim().length > 0, `${control} on ${target}`);
        const line = barLine(control, target, sent);
        if (line === null) {
          assert.ok(title.endsWith(" · needs a selection"), `${title}: ${control} has no line on ${target}`);
          continue;
        }
        assert.ok(title.includes(line), `${title} does not hold ${line}`);
        assert.ok(title.endsWith(` · ${line}`), `${title} does not end in ${line}`);
      }
    }
  }
});

test("each swatch's title starts with its name, a colour the console accepts as the colour its click sends", () => {
  for (const target of ["selection", "none"] as const) {
    for (const { name, colour } of SWATCHES) {
      const title = barTitle("swatch", target, name);
      const word = title.trim().split(/\s+/)[0].toLowerCase();
      assert.equal(word, name);
      assert.doesNotThrow(() => parseCommand(`color ${word}, resn XYZ`), title);
      const typed = parseCommand(`color ${word}, all`);
      const clicked = parseCommand(barLine("swatch", "none", colour) ?? "");
      assert.ok(typed && typed.kind === "color" && clicked && clicked.kind === "color");
      assert.deepEqual(typed.value, clicked.value, name);
    }
  }
});

test("the target's markup, first in Style and out of what scrolls: the strip, the field, its error, the buttons", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const style = /<div role="tabpanel" id="inspector-item"[^>]*>\s*<div id="selbar"[^>]*>([\s\S]*?)\n {6}<\/div>\s*<div id="item-sections">/.exec(html);
  assert.ok(style);
  assert.deepEqual([...style[1].matchAll(/\bid="([\w-]+)"/g)].map((id) => id[1]), ["target", "select-target", "select-result",
    "select-clear", "select-input", "select-error", "select-zoom", "selbar-focus", "select-show", "select-hide",
    "select-hide-others"]);
  assert.match(style[1], /<textarea id="select-input" rows="2"/);
  assert.match(style[1], /<div id="select-error" role="alert" hidden><\/div>/);
  assert.deepEqual([...style[1].matchAll(/>([^<>]+)<\/button>/g)].map((m) => m[1]), ["×", "Zoom", "Focus", "Show", "Hide", "Show only"]);
  // The colours are under their heading; every control of both is titled.
  const colour = /<h2>Colour and opacity<\/h2>([\s\S]*?)<\/section>/.exec(html);
  assert.ok(colour);
  assert.deepEqual([...colour[1].matchAll(/\bid="([\w-]+)"/g)].map((id) => id[1]),
    ["part", "color", "select-swatches", "select-color", "color-default", "opacity", "opacity-value", "rules-note"]);
  assert.match(colour[1], /<button id="color-default"[^>]* disabled>Default<\/button>/);
  for (const [, tag, attributes] of (style[1] + colour[1]).matchAll(/<(button|select|input|textarea)\b([^>]*)>/g)) {
    assert.match(attributes, /\btitle="[^"]+"/, `<${tag}${attributes}> has no title`);
  }
  // What left the panel: its menu, and the boxes the menu View has.
  for (const id of ["select-representation", "water", "ions", "hydrogens"]) assert.ok(!html.includes(`id="${id}"`), id);
});

test("Focus sends `focus selected` with the selection, and nothing without one", () => {
  assert.equal(barLine("focus", "selection"), "focus selected");
  assert.equal(barLine("focus", "none"), null);
  assert.equal(barLine("focus", "none", TEAL), null);
});

test("Focus, after Zoom, is disabled without a selection that selects atoms on the installed scene", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  assert.match(html, /<button id="select-zoom"[^>]* disabled>Zoom<\/button>\s*<button id="selbar-focus"[^>]* disabled>Focus<\/button>/);
  const scene = { header: { atoms: 3 } } as unknown as Scene;
  const other = { header: { atoms: 3 } } as unknown as Scene;
  const selection = (on: Scene, atoms: number) => ({ scene: on, mask: new Uint8Array(3), atoms, residues: 1, text: "x" });
  assert.equal(focusDisabled({ installed: null, selection: null }), true);
  assert.equal(focusDisabled({ installed: scene, selection: null }), true);
  assert.equal(focusDisabled({ installed: scene, selection: selection(other, 2) }), true);
  assert.equal(focusDisabled({ installed: scene, selection: selection(scene, 0) }), true);
  assert.equal(focusDisabled({ installed: null, selection: selection(scene, 2) }), true);
  assert.equal(focusDisabled({ installed: scene, selection: selection(scene, 2) }), false);
});

test("a colour rewrites the very rule made last, while last, on the same words and atoms, and the same part", () => {
  const rule = (): Rule => ({ kind: "color", value: [1, 2, 3], text: "resn BEN", mask: Uint8Array.of(1, 1, 0) });
  const mine = rule(), other = rule(), on = (text: string, ...mask: number[]) => ({ text, mask: Uint8Array.from(mask) });
  const ben = on("resn BEN", 1, 1, 0), made = { rule: mine, selection: ben, part: "all" } as const;
  assert.equal(colourRewrites([other, mine], made, on("resn BEN", 1, 1, 0), "all"), 2);
  assert.equal(colourRewrites([mine], { ...made, selection: null, part: "carbons" }, null, "carbons"), 1);
  for (const [rules, was, selection, part] of [[[], made, ben, "all"], [[mine], null, ben, "all"], [[mine, other], made, ben, "all"],
    [[other], made, ben, "all"], [[mine], made, ben, "carbons"], [[mine], made, null, "all"], [[mine], { ...made, selection: null }, ben, "all"],
    [[mine], made, on("resi 1", 1, 1, 0), "all"], [[mine], made, on("resn BEN", 1, 0, 0), "all"]] as const) {
    assert.equal(colourRewrites(rules, was, selection, part), null);
  }
  // Each part is another's: the carbons' rule holds the atoms, and is not theirs.
  for (const one of PARTS) {
    for (const now of PARTS) assert.equal(colourRewrites([mine], { ...made, part: one }, ben, now), one === now ? 1 : null, `${one}, ${now}`);
  }
});

const CONTROLS: BarControl[] = ["zoom", "focus", "show", "hide", "hide-others", "colour", "swatch", "default"];

test("a selection of no atoms on the installed scene disables every control", () => {
  const scene = { header: { atoms: 3 } } as unknown as Scene;
  const other = { header: { atoms: 3 } } as unknown as Scene;
  const selection = (on: Scene, atoms: number) => ({ scene: on, mask: new Uint8Array(3), atoms, residues: 1, text: "x" });
  const disabled = (session: Parameters<typeof controlDisabled>[1]) =>
    CONTROLS.filter((control) => controlDisabled(control, session));
  // No scene: nothing acts.
  assert.deepEqual(disabled({ installed: null, selection: null }), CONTROLS);
  assert.deepEqual(disabled({ installed: null, selection: selection(scene, 2) }), CONTROLS);
  // A selection of no atoms: every control.
  assert.deepEqual(disabled({ installed: scene, selection: selection(scene, 0) }), CONTROLS);
  // A selection of atoms: every control acts.
  assert.deepEqual(disabled({ installed: scene, selection: selection(scene, 2) }), []);
  // No selection on the installed scene (none, or one of no atoms on another scene): Focus, Hide and Show only.
  for (const s of [null, selection(other, 0), selection(other, 2)]) {
    assert.deepEqual(disabled({ installed: scene, selection: s }), ["focus", "hide", "hide-others"]);
  }
});
