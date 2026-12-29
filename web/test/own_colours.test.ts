// A colour comes off as it went on (`color default`), a surface under a scheme rule, the chains of several objects, and the
// words a colour is typed by. What the swatches do is in selected.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScenes } from "../src/core/objects.ts";
import { build, CATEGORY, CHAIN_COLORS, chainNumbers, COLOR_MODES, COLOR_PARTS, type ColorPart, DEFAULT_STYLE, openingStyle,
  polymerChains, type Rule, rulesOver, type RuleSetting, SCHEME_NAMES, schemeAtomColors, schemeNamed, selectionStyle,
  SS_COLORS, type Style, SURFACE_CHAIN_LIGHTEN, surfaceChainColors } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import { defaultActions } from "../src/session/actions.ts";
import { Commands, registerHelpCommand } from "../src/session/commands.ts";
import { CONSOLE_COLOURS, parseCommand } from "../src/session/grammar.ts";
import { registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { ruleSessionLine } from "../src/session/session_commands.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";
import { describeSetting, ruleRow } from "../src/ui/rules_list.ts";
import { sceneStyle } from "../src/ui/style_panel.ts";

const CATEGORIES = ["other", "protein", "nucleic", "water", "ion", "ligand"];
const ATOMS: Record<string, [string, number][]> = {
  protein: [["N", 7], ["CA", 6], ["C", 6], ["O", 8], ["CB", 6]], ligand: [["C1", 6], ["O1", 8]], ion: [["ZN", 30]],
  other: [["C1", 6], ["N1", 7]], water: [["O", 8]],
};
const RESIDUE: Record<string, string> = { protein: "ALA", ligand: "BEN", ion: "ZN", other: "XXX", water: "HOH" };

/** A scene of a residue for each [category, chain], in order, its atoms along x. */
function sceneOf(...rows: [category: string, chain: string][]): Scene {
  const atoms = rows.flatMap(([category], residue) => ATOMS[category].map(([name, element]) => ({ name, element, category, residue })));
  const n = atoms.length, table = (names: string[]) => [...new Set(names)];
  const names = { atoms: table(atoms.map((a) => a.name)), residues: table(rows.map(([c]) => RESIDUE[c])), chains: table(rows.map((r) => r[1])) };
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: rows.length,
      bounds: [[0, 0, 0], [n, 0, 0]], box: null, categories: CATEGORIES, names, arrays: {} },
    positions: Float32Array.from({ length: n * 3 }, (_, k) => (k % 3 === 0 ? k / 2 : 0)), elements: Uint8Array.from(atoms, (a) => a.element),
    categories: Uint8Array.from(atoms, (a) => CATEGORIES.indexOf(a.category)), radii: new Float32Array(n).fill(1.5),
    residueIndex: Uint32Array.from(atoms, (a) => a.residue), bonds: new Uint32Array(0),
    atomNames: Uint16Array.from(atoms, (a) => names.atoms.indexOf(a.name)),
    residueNames: Uint16Array.from(rows, ([c]) => names.residues.indexOf(RESIDUE[c])),
    residueChains: Uint16Array.from(rows, (r) => names.chains.indexOf(r[1])), residueNumbers: Int32Array.from(rows, (_, r) => r + 1),
  };
}
const mixed = () => sceneOf(["protein", "A"], ["protein", "A"], ["protein", "A"], ["protein", "B"], ["ligand", "A"], ["ion", "C"],
  ["other", "D"], ["water", "D"]);

const packed = (hex: string) => {
  const v = parseInt(hex.slice(1), 16);
  return ((v >> 16) | (v & 0xff00) | ((v & 255) << 16) | (255 << 24)) >>> 0;
};
/** A colour lightened as the surface's chains are, toward #f2efe8. */
const lighter = (color: number) => [0xf2, 0xef, 0xe8].reduce((out, to, k) => {
  const from = (color >>> (8 * k)) & 255;
  return (out | (Math.round(from + (to - from) * SURFACE_CHAIN_LIGHTEN) << (8 * k))) >>> 0;
}, (255 << 24) >>> 0);

const on = (scene: Scene, setting: RuleSetting, text = "all"): Rule => ({ ...setting, text, mask: selectAtoms(scene, text) });
const back = (part?: ColorPart): RuleSetting => ({ kind: "scheme", value: "default", ...(part ? { part } : {}) });
const RED: RuleSetting = { kind: "color", value: [200, 10, 20] };
/** The colours of each part, and of a surface by chain. */
const seen = (scene: Scene, style: Style, rules: Rule[]) => {
  const { colors, cartoonColors, surfaceColors } = build(scene, style, rules);
  return { atoms: colors, cartoon: cartoonColors, surface: surfaceColors, chain: surfaceChainColors(scene, rules) };
};
const rulesOn = (scene: Scene): Rule[] => [on(scene, RED, "chain A"), on(scene, { kind: "scheme", value: "rainbow", part: "atoms" }, "resi 1 2"),
  on(scene, { kind: "color", value: [1, 2, 3], part: "cartoon" }, "protein"), on(scene, { kind: "scheme", value: "category", part: "surface" }, "resi 2-7")];

test("`default` gives every part the colours it has with no colour rule, or the part it names alone", () => {
  const scene = mixed(), rules = rulesOn(scene);
  for (const color of COLOR_MODES) {
    const style = { ...DEFAULT_STYLE, color }, bare = seen(scene, style, []), ruled = seen(scene, style, rules);
    for (const part of COLOR_PARTS) assert.notDeepEqual(ruled[part], bare[part], `${color} ${part}`);
    assert.deepEqual(seen(scene, style, [...rules, on(scene, back())]), bare, color); // the base's scheme, whichever it is
    for (const part of COLOR_PARTS) {
      const one = seen(scene, style, [...rules, on(scene, back(part))]);
      for (const p of COLOR_PARTS) assert.deepEqual(one[p], (p === part ? bare : ruled)[p], `${color}: ${part}, seen on ${p}`);
      assert.deepEqual(one.chain, (part === "surface" ? bare : ruled).chain);
    }
  }
});

test("`default` is a rule like any other: on its atoms alone, under those after it, and off it does nothing", () => {
  const scene = mixed(), style = { ...DEFAULT_STYLE, color: "chain" } as const, bare = seen(scene, style, []);
  const red = on(scene, RED), some = on(scene, back(), "resi 2");
  const { atoms, chain } = seen(scene, style, [red, some]);
  for (let i = 0; i < atoms.length; i++) {
    assert.equal(atoms[i], some.mask[i] ? bare.atoms[i] : packed("#c80a14"));
    assert.equal(chain[i], some.mask[i] ? bare.chain[i] : packed("#c80a14"));
  }
  assert.deepEqual(seen(scene, style, [red, some, red]), seen(scene, style, [red]));
  assert.deepEqual(seen(scene, style, [red, { ...some, off: true }]), seen(scene, style, [red]));
});

test("the rules laid over a part's colours: in order, the very base while none reaches it, the base never written", () => {
  const scene = mixed(), n = scene.header.atoms, base = Uint32Array.from({ length: n }, (_, i) => i), kept = base.slice();
  const asked: string[] = [], schemeColors = (mode: string) => {
    asked.push(mode);
    return new Uint32Array(n).fill(7);
  };
  const lay = (rules: Rule[], part: ColorPart = "atoms") => rulesOver(base, rules, part, schemeColors);
  assert.equal(lay([]), base);
  assert.equal(lay([on(scene, { ...RED, part: "surface" }), { ...on(scene, RED), off: true },
    on(scene, { kind: "opacity", value: 0.5 }), on(scene, { kind: "show", value: false })]), base);
  const scheme = on(scene, { kind: "scheme", value: "ss" }, "index 0-3"), own = on(scene, back(), "index 2-5"), red = on(scene, RED, "index 5");
  assert.deepEqual([...lay([scheme, own, red]).slice(0, 7)], [7, 7, 2, 3, 4, packed("#c80a14"), 6]);
  assert.deepEqual([...lay([red, own, scheme]).slice(0, 7)], [7, 7, 7, 7, 4, 5, 6]);
  assert.deepEqual([base, asked], [kept, ["ss", "ss"]]);
  const short = { ...red, text: "resi 5", mask: new Uint8Array(3) }, said = { message: `the rule on 'resi 5' has 3 atoms, the scene ${n}` };
  assert.throws(() => lay([short]), said);
  // In a scene, whatever the rule sets, but an off one; a surface by chain, those that reach it.
  for (const setting of [RED, back("cartoon"), { kind: "show", value: false }] as RuleSetting[]) {
    const rule: Rule = { ...setting, text: "resi 5", mask: new Uint8Array(3) };
    assert.throws(() => build(scene, DEFAULT_STYLE, [rule]), said);
    assert.doesNotThrow(() => build(scene, DEFAULT_STYLE, [{ ...rule, off: true }]));
  }
  assert.throws(() => surfaceChainColors(scene, [short]), said);
  assert.doesNotThrow(() => surfaceChainColors(scene, [{ ...short, ...RED, part: "atoms" }]));
});

test("the surface's colours are the atoms' very array while no rule names a part, `default` among them", () => {
  const scene = mixed(), red = on(scene, RED), whole = on(scene, back(), "resi 1");
  for (const rules of [[], [red], [red, whole], [red, { ...on(scene, back("surface")), off: true }] as Rule[]]) {
    const built = build(scene, DEFAULT_STYLE, rules);
    assert.equal(built.surfaceColors, built.colors);
  }
  const { colors, surfaceColors } = build(scene, DEFAULT_STYLE, [red, on(scene, back("surface"))]);
  assert.notEqual(surfaceColors, colors);
  assert.deepEqual(surfaceColors, schemeAtomColors(scene, "element"));
});

test("a surface by chain under a scheme rule: by chain as with none, by ss and rainbow one colour a residue, else the atoms'", () => {
  const scene = mixed(), bare = surfaceChainColors(scene), at = (text: string) => selectAtoms(scene, text).indexOf(1);
  const under = (value: (typeof COLOR_MODES)[number], text = "all") => surfaceChainColors(scene, [on(scene, { kind: "scheme", value }, text)]);
  assert.deepEqual(under("chain"), bare);
  assert.deepEqual(surfaceChainColors(scene, [on(scene, RED), on(scene, { kind: "scheme", value: "chain" })]), bare);
  for (const mode of ["element", "category"] as const) assert.deepEqual(under(mode), schemeAtomColors(scene, mode));
  for (const mode of ["ss", "rainbow"] as const) {
    const colors = under(mode), carbons = schemeAtomColors(scene, mode);
    for (let r = 0; r < scene.header.residues; r++) {
      const ones = [...colors].filter((_, i) => scene.residueIndex[i] === r);
      assert.equal(new Set(ones).size, 1, `${mode}: residue ${r}`);
      if (r < 4) assert.equal(ones[0], lighter(carbons[at(`resi ${r + 1} and elem C`)]), `${mode}: residue ${r}`);
    }
    // A residue of no polymer: its category's colour.
    for (const [text, category] of [["ligand", "ligand"], ["ion", "ion"], ["water", "water"], ["other", "other"]]) {
      assert.equal(colors[at(text)], lighter(packed(CATEGORY[category])), `${mode}: ${text}`);
    }
  }
  assert.equal(under("ss")[0], lighter(packed(SS_COLORS.coil)));
  const some = under("rainbow", "resi 1");
  assert.deepEqual([some[0] === bare[0], some.slice(5)], [false, bare.slice(5)]);
  // A surface coloured as the atoms keeps their colours, speckled by element.
  const { surfaceColors } = build(scene, DEFAULT_STYLE, [on(scene, { kind: "scheme", value: "rainbow" })]);
  assert.deepEqual(surfaceColors, schemeAtomColors(scene, "rainbow"));
});

test("chains are counted by object: two of one name are two, the first object's as alone, the next's going on from there", () => {
  const one = () => sceneOf(["protein", "A"], ["protein", "B"], ["ion", "C"]), two = () => sceneOf(["protein", "B"], ["protein", "A"], ["ligand", "A"]);
  const alone = one();
  assert.equal(chainNumbers(alone), alone.residueChains);
  const both = composeScenes([{ name: "one", scene: one() }, { name: "two", scene: two() }, { name: "three", scene: one() }]);
  assert.deepEqual(Array.from(chainNumbers(both)), [0, 1, 2, 3, 4, 4, 5, 6, 7]);
  assert.deepEqual([polymerChains(alone), polymerChains(both)], [2, 6]);
  // A single object named, in one block, is alone.
  const named = composeScenes([{ name: "one", scene: one() }]);
  assert.deepEqual(Array.from(chainNumbers(named)), [0, 1, 2]);
  const colors = schemeAtomColors(both, "chain"), surface = surfaceChainColors(both), n = alone.header.atoms;
  assert.deepEqual(colors.slice(0, n), schemeAtomColors(alone, "chain"));
  assert.deepEqual(surface.slice(0, n), surfaceChainColors(alone));
  for (let i = 0; i < both.header.atoms; i++) {
    const r = both.residueIndex[i], own = packed(CHAIN_COLORS[chainNumbers(both)[r] % CHAIN_COLORS.length]);
    assert.equal(surface[i], lighter(own), `atom ${i}`);
    if (both.elements[i] === 6 && both.categories[i] === CATEGORIES.indexOf("protein")) assert.equal(colors[i], own, `atom ${i}`);
  }
  // The blocks say it, whoever owns their atoms now.
  both.residueOwners!.fill(0);
  assert.equal(polymerChains(both), 6);
});

test("two objects of one chain each, of one name, open by chain with `reset`; one alone by secondary structure", () => {
  const one = () => sceneOf(["protein", "A"], ["protein", "A"]);
  assert.equal(openingStyle(one()).color, "ss");
  assert.equal(openingStyle(composeScenes([{ name: "one", scene: one() }, { name: "two", scene: one() }])).color, "chain");
  assert.equal(openingStyle(composeScenes([{ name: "one", scene: one() }, { name: "lig", scene: sceneOf(["ligand", "A"]) }])).color, "ss");
});

test("the panel takes an atom whose last colour rule is `default` as one of the base's scheme", () => {
  const scene = mixed(), style = { ...DEFAULT_STYLE, color: "chain" } as const, all = new Uint8Array(scene.header.atoms).fill(1);
  const says = (...rules: Rule[]) => [selectionStyle(scene, style, rules, all).color, sceneStyle(scene, style, rules).color];
  const red = on(scene, RED), ss = on(scene, { kind: "scheme", value: "ss" }), none = on(scene, back());
  assert.deepEqual(says(red), [null, null]);
  assert.deepEqual(says(red, none), ["chain", "chain"]);
  assert.deepEqual(says(ss, on(scene, back("atoms"))), ["chain", "chain"]);
  assert.deepEqual(says(none, ss), ["ss", "ss"]);
  assert.deepEqual(says(ss, on(scene, back("cartoon"))), ["ss", "ss"]);
  // Some of them alone: everything still has the base's while one drawn takes it, a selection of all is mixed.
  assert.deepEqual(says(ss, on(scene, back(), "ligand")), [null, "chain"]);
  assert.deepEqual(says(ss, on(scene, back(), "water")), [null, "ss"]); // the water is not drawn
});

/** The commands on a session with the scene open, its rules named as the app names them. */
function setUp() {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
  session.install(mixed());
  registerSelectionCommands(commands, { session, addRule: (setting, text, mask) => session.addRule(setting, text, mask),
    removeRule: (k) => session.removeRule(k), resetRules: () => session.resetRules(), zoomTo: () => undefined,
    drawnAtoms: (s) => build(s, session.style, session.rules).atoms, describeSetting });
  registerSetCommands(commands, { session });
  registerViewCommands(commands, { session, changeStyle: (style) => session.setStyle(style), changeLook: () => undefined, looks: ["studio"] });
  registerHelpCommand(commands);
  return { session, say: (line: string) => {
    const answer = commands.dispatch(line, "console");
    return answer?.ok ? answer.text : `${answer?.position}: ${answer?.message}`;
  } };
}

test("`color default` is answered, listed, written and rewritten as `colour default`, on a part too", () => {
  const { session, say } = setUp();
  assert.equal(say("color DEFAULT, resi 1"), "colour default · 5 atoms");
  assert.equal(say("color default, protein, Cartoon"), "cartoon colour default · 20 atoms");
  assert.equal(say("rules"), "rules · 1 colour default resi 1 · 2 cartoon colour default protein");
  assert.equal(say("rule 1 = color default, ligand, surface"), "rule 1 · surface colour default · 2 atoms");
  const lines = session.rules.map((rule) => ruleSessionLine(rule));
  assert.deepEqual(lines, ["color default, ligand, surface", "color default, protein, cartoon"]);
  const again = setUp();
  for (const line of lines) again.say(line);
  assert.deepEqual(again.session.rules, session.rules);
  const row = ruleRow(session.rules[1], 2, describeSetting);
  assert.deepEqual([row.label, row.color, row.rewrite],
    ["cartoon colour default · protein", null, "rule 2 = color default, protein, cartoon"]);
  // The base's scheme alone has no `default`.
  assert.match(say("scheme default"), /^7: unknown scheme 'default'/);
});

test("`default` may still name a set, and `color default, default` gives that set's atoms their own colours", () => {
  const { session, say } = setUp(), ligand = selectAtoms(session.installed!, "ligand");
  assert.match(say("define default = ligand"), /^define default · 2 atoms/);
  assert.equal(say("color default, default"), "colour default · 2 atoms");
  assert.deepEqual(session.rules, [{ kind: "scheme", value: "default", text: "ligand", mask: ligand }]);
});

test("color and scheme take a scheme by its key or its name in the menu, in any case: what an answer or `rules` calls it", () => {
  const { session, say } = setUp();
  for (const mode of COLOR_MODES) {
    const name = SCHEME_NAMES[mode];
    for (const word of [mode, mode.toUpperCase(), name, name.toLowerCase(), name.toUpperCase()]) {
      assert.equal(schemeNamed(word), mode, word);
      say("reset");
      assert.equal(say(`color ${word}, resi 1, atoms`), `atoms colour ${name.toLowerCase()} · 5 atoms`);
      const listed = /^rules · 1 atoms colour (.*) resi 1$/.exec(say("rules"));
      assert.equal(say(`color  ${listed?.[1]} , ligand`), `colour ${name.toLowerCase()} · 2 atoms`);
      assert.deepEqual(session.rules.map((rule) => rule.value), [mode, mode]);
      assert.equal(say(`  scheme  ${word} `), `scheme · ${mode}`);
      assert.equal(session.style.color, mode);
    }
  }
  assert.equal(schemeNamed("molecule"), null);
  assert.equal(say("scheme molecule"), "7: unknown scheme 'molecule': element, category, chain, ss or rainbow");
  assert.equal(say("color secondary, all").split(":").slice(0, 2).join(":"), "6: unknown colour 'secondary'");
});

test("the refusal of an unknown colour and `help color` list the names, the schemes and default; help says it goes over the base", () => {
  const { say } = setUp(), refused = say("color salmon, all"), help = say("help color");
  assert.match(refused, /^6: unknown colour 'salmon': a colour name \(red, /);
  for (const word of [...Object.keys(CONSOLE_COLOURS), ...COLOR_MODES, "default"]) {
    for (const text of [refused, help]) assert.match(text, new RegExp(`\\b${word}\\b`), word);
  }
  assert.match(help, /^color COLOUR\|SCHEME\|default, SEL\[, PART\]\n/);
  assert.match(help, /over the base `scheme`/);
});

test("the palette gives the selection its own colours back", () => {
  const action = defaultActions({ looks: [], skins: [] }).find((a) => a.title === "Give the selection its own colours back");
  assert.deepEqual([action?.group, action?.line, action?.needs], ["Colour", "color default, selected", ["scene", "selection"]]);
  assert.deepEqual(parseCommand(action!.line), { kind: "color", scheme: true, value: "default",
    selection: { text: "selected", position: 15, current: true, parsed: null } });
});
