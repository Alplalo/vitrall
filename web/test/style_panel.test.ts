import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createAtoms } from "../src/app/atoms.ts";
import { Camera } from "../src/core/camera.ts";
import { build, COLOR_MODES, type ColorMode, type ColorPart, DEFAULT_STYLE, REPRESENTATIONS, type Rule, type RuleSetting,
  sharedOpacity, type Style } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { openingStyle } from "../src/core/style.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { inSentence, SCHEME_WORDS } from "../src/session/actions.ts";
import { Commands } from "../src/session/commands.ts";
import { registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSurfaceCommands } from "../src/session/surface_commands.ts";
import { PARTS, partSaid, partWords } from "../src/ui/part.ts";
import { type AtomsDrawn, DRAW_AS, mountStylePanel, opacityShown, opacitySliderLine, opacitySliderTitle, panelLine, panelTitle,
  partScheme, rulesNote, sceneStyle, schemesTitle, type SliderRule, sliderRewrites, type SurfaceNow } from "../src/ui/style_panel.ts";
import { fakePage, fakePart } from "./fake_page.ts";

test("panelLine: a Representation button draws the selection, or with none sets the base style", () => {
  assert.equal(panelLine("representation", "licorice", "selection"), "draw licorice, selected");
  assert.equal(panelLine("representation", "licorice", "none"), "style licorice");
  assert.equal(panelLine("representation", "ballstick", "selection"), "draw ballstick, selected");
  assert.equal(panelLine("representation", "ballstick", "none"), "style ballstick");
  for (const r of REPRESENTATIONS) {
    assert.equal(panelLine("representation", r, "selection"), `draw ${r}, selected`);
    assert.equal(panelLine("representation", r, "none"), `style ${r}`);
  }
});

test("panelLine: a Colour button colours the selection by a scheme, or with none sets the base scheme", () => {
  assert.equal(panelLine("color", "chain", "selection"), "color chain, selected");
  assert.equal(panelLine("color", "chain", "none"), "scheme chain");
  assert.equal(panelLine("color", "rainbow", "selection"), "color rainbow, selected");
  assert.equal(panelLine("color", "rainbow", "none"), "scheme rainbow");
  for (const s of COLOR_MODES) {
    assert.equal(panelLine("color", s, "selection"), `color ${s}, selected`);
    assert.equal(panelLine("color", s, "none"), `scheme ${s}`);
  }
});

test("panelTitle: a Representation button says what it draws, then its line", () => {
  assert.equal(panelTitle("representation", "licorice", "selection"),
    "Draw the selection as licorice · draw licorice, selected");
  assert.equal(panelTitle("representation", "licorice", "none"),
    "Draw everything as licorice (the base style) · style licorice");
  assert.equal(panelTitle("representation", "ballstick", "selection"),
    "Draw the selection as ball and stick · draw ballstick, selected");
  assert.equal(panelTitle("representation", "ballstick", "none"),
    "Draw everything as ball and stick (the base style) · style ballstick");
  for (const r of REPRESENTATIONS) {
    assert.equal(panelTitle("representation", r, "selection"),
      `Draw the selection as ${inSentence(r)} · ${panelLine("representation", r, "selection")}`);
    assert.equal(panelTitle("representation", r, "none"),
      `Draw everything as ${inSentence(r)} (the base style) · ${panelLine("representation", r, "none")}`);
  }
});

test("panelTitle: a Colour button says how it colours, then its line", () => {
  assert.equal(panelTitle("color", "chain", "selection"), "Colour the selection by chain · color chain, selected");
  assert.equal(panelTitle("color", "chain", "none"), "Colour everything by chain (the base scheme) · scheme chain");
  assert.equal(panelTitle("color", "rainbow", "selection"),
    "Colour the selection as a rainbow from N to C · color rainbow, selected");
  assert.equal(panelTitle("color", "rainbow", "none"),
    "Colour everything as a rainbow from N to C (the base scheme) · scheme rainbow");
  for (const s of COLOR_MODES) {
    assert.equal(panelTitle("color", s, "selection"),
      `Colour the selection ${SCHEME_WORDS[s]} · ${panelLine("color", s, "selection")}`);
    assert.equal(panelTitle("color", s, "none"),
      `Colour everything ${SCHEME_WORDS[s]} (the base scheme) · ${panelLine("color", s, "none")}`);
  }
});

test("panelTitle: on a selection of no atoms, the selection's text and 'the selection has no atoms'", () => {
  assert.equal(panelTitle("representation", "licorice", "selection", true),
    "Draw the selection as licorice · the selection has no atoms");
  assert.equal(panelTitle("representation", "ballstick", "selection", true),
    "Draw the selection as ball and stick · the selection has no atoms");
  assert.equal(panelTitle("color", "chain", "selection", true),
    "Colour the selection by chain · the selection has no atoms");
  assert.equal(panelTitle("color", "rainbow", "selection", true),
    "Colour the selection as a rainbow from N to C · the selection has no atoms");
});

test("schemesTitle: the menu says what it colours, and its line by its kind", () => {
  assert.equal(schemesTitle("selection"), "Colour the selection by a scheme · color SCHEME, selected");
  assert.equal(schemesTitle("none"), "Colour everything by a scheme (the base scheme) · scheme SCHEME");
  assert.equal(schemesTitle("selection", true), "Colour the selection by a scheme · the selection has no atoms");
});

test("on one part, a scheme is a rule on it, on everything too, and its titles say the part; Draw as knows nothing of it", () => {
  assert.equal(panelLine("color", "chain", "none", "cartoon"), "color chain, all, cartoon");
  assert.equal(panelTitle("color", "chain", "none", false, "cartoon"), "Colour the cartoon by chain · color chain, all, cartoon");
  assert.equal(schemesTitle("none", false, "carbons"), "Colour all the carbons by a scheme · color SCHEME, elem C, atoms");
  assert.equal(schemesTitle("selection", true, "surface"), "Colour the selection's surface by a scheme · the selection has no atoms");
  for (const target of ["selection", "none"] as const) {
    const on = target === "selection";
    for (const part of PARTS) {
      if (part !== "all") {
        assert.equal(panelLine("color", "ss", target, part), `color ss, ${partWords(on, part)}`);
        assert.equal(schemesTitle(target, false, part), `Colour ${partSaid(on, part)} by a scheme · color SCHEME, ${partWords(on, part)}`);
      }
      assert.equal(panelLine("representation", "licorice", target, part), panelLine("representation", "licorice", target));
      assert.equal(panelTitle("representation", "licorice", target, false, part), panelTitle("representation", "licorice", target));
    }
  }
});

/** A scene of n atoms, as sharedOpacity reads it (its atom count). */
const atoms = (n: number) => ({ header: { atoms: n } }) as unknown as Scene;
const mask = (...bits: number[]) => new Uint8Array(bits);

test("rulesNote: how many rules are in force, an off one not counted; nothing with none", () => {
  const off = { off: true } as const;
  assert.deepEqual([[], [off], [{}], [{}, off, {}, {}]].map(rulesNote),
    ["", "", "1 style rule in force", "3 style rules in force"]);
});

test("sceneStyle: the base's while an atom drawn still takes it, else what all the atoms share, or none", () => {
  const scene = ligandAndWater(), style: Style = { ...DEFAULT_STYLE, showWater: true };
  const set = (setting: RuleSetting, ...bits: number[]): Rule => ({ ...setting, text: "t", mask: mask(...bits) }) as Rule;
  const licorice = (...bits: number[]) => set({ kind: "representation", value: "licorice" }, ...bits);
  const says = (rules: Rule[], more: Partial<Style> = {}, off: Uint8Array | null = null) => {
    const { representation, color } = sceneStyle(scene, { ...style, ...more }, rules, off);
    return [representation, color];
  };
  assert.deepEqual(says([]), ["cartoon", "element"]);
  assert.deepEqual(says([licorice(1, 1, 0)]), ["cartoon", "element"]); // the water is still the base's
  assert.deepEqual(says([licorice(1, 1, 1)]), ["licorice", "element"]);
  assert.deepEqual(says([licorice(1, 1, 0), set({ kind: "representation", value: "spacefill" }, 0, 0, 1)]), [null, "element"]);
  assert.deepEqual(says([{ ...licorice(1, 1, 1), off: true }]), ["cartoon", "element"]);
  assert.deepEqual(says([set({ kind: "color", value: [1, 2, 3] }, 1, 1, 1)]), ["cartoon", null]);
  assert.deepEqual(says([set({ kind: "scheme", value: "chain" }, 1, 1, 1)]), ["cartoon", "chain"]);
  assert.deepEqual(says([set({ kind: "color", value: [1, 2, 3], part: "surface" }, 1, 1, 1)]), ["cartoon", "element"]);
  // The water not drawn, by the style or its object hidden: the base draws nothing.
  assert.deepEqual(says([licorice(1, 1, 0)], { showWater: false }), [null, "element"]);
  assert.deepEqual(says([licorice(1, 1, 0)], {}, mask(0, 0, 1)), [null, "element"]);
});

test("sceneStyle: the scheme is that of the atoms drawn, the interactions' partners among them, but a hidden object's", () => {
  const scene = ligandAndWater(); // the base hides the water
  const chain = { kind: "scheme", value: "chain", text: "t", mask: mask(1, 1, 0) } as Rule;
  const says = (rules: Rule[], off: Uint8Array | null, partners: Uint8Array | null) => {
    const { representation, color } = sceneStyle(scene, DEFAULT_STYLE, rules, off, partners);
    return [representation, color];
  };
  assert.deepEqual(says([chain], null, null), ["cartoon", "chain"]);
  assert.deepEqual(says([chain], null, mask(0, 0, 1)), ["cartoon", "element"]); // the water, a partner, is the base's
  // A partner of an object hidden is not drawn: the ligand's scheme alone is left, or nothing drawn at all.
  assert.deepEqual(says([chain], mask(0, 0, 1), mask(0, 0, 1)), ["cartoon", "chain"]);
  assert.deepEqual(says([chain], mask(1, 1, 0), mask(1, 0, 0)), ["cartoon", null]);
  // One with a colour of its own among those by chain: none is shared.
  const own = { kind: "color", value: [1, 2, 3], text: "t", mask: mask(0, 0, 1) } as Rule;
  assert.deepEqual([says([chain, own], null, null)[1], says([chain, own], null, mask(0, 0, 1))[1]], ["chain", null]);
});

/** The atoms and the ribbons as build() draws them with these rules and partners. */
const drawnBy = (rules: Rule[], partners: Uint8Array | null = null): AtomsDrawn => ({
  atoms: (scene) => build(scene, DEFAULT_STYLE, rules, partners).atoms,
  ribbons: (scene) => build(scene, DEFAULT_STYLE, rules, partners).cartoon });

test("partScheme: the scheme of one part's own colouring, the carbons' of theirs alone, or none where its atoms differ", () => {
  const scene = { ...ligandAndWater(), elements: Uint8Array.of(6, 8, 8) }, all = mask(1, 1, 1); // the base hides the water
  const set = (setting: RuleSetting, ...bits: number[]): Rule => ({ ...setting, text: "t", mask: mask(...bits) }) as Rule;
  const says = (rules: Rule[], selected: Uint8Array | null = null, drawn = drawnBy(rules)) =>
    (["atoms", "carbons", "cartoon", "surface"] as const).map((part) =>
      partScheme(scene, DEFAULT_STYLE, rules, part, { selected, drawn }));
  for (const selected of [null, all]) {
    // The surface's own is by chain, whatever the base's.
    const base = ["element", "element", "element", "chain"];
    assert.deepEqual(says([], selected), base);
    const ss = (part: ColorPart) => set({ kind: "scheme", value: "ss", part }, 1, 1, 1);
    assert.deepEqual(says([ss("atoms")], selected), ["ss", "ss", "element", "chain"]);
    assert.deepEqual(says([ss("cartoon")], selected), ["element", "element", "ss", "chain"]);
    assert.deepEqual(says([ss("surface")], selected), ["element", "element", "element", "ss"]);
    assert.deepEqual(says([set({ kind: "scheme", value: "ss" }, 1, 1, 1)], selected), ["ss", "ss", "ss", "ss"]);
    assert.deepEqual(says([{ ...ss("atoms"), off: true }], selected), base);
    // The carbon alone: the atoms differ, the carbons do not. A colour is no scheme; `default` after it, the base's.
    const carbon = set({ kind: "scheme", value: "chain", part: "atoms" }, 1, 0, 0);
    assert.deepEqual(says([carbon], selected), [null, "chain", "element", "chain"]);
    const teal = set({ kind: "color", value: [1, 2, 3], part: "atoms" }, 1, 0, 0);
    assert.deepEqual(says([teal], selected), [null, null, "element", "chain"]);
    assert.deepEqual(says([teal, set({ kind: "scheme", value: "default", part: "atoms" }, 1, 0, 0)], selected), base);
  }
  // With nothing selected the atoms drawn count, the partners among them: the water is not, until it is one.
  const ligand = set({ kind: "scheme", value: "chain", part: "atoms" }, 1, 1, 0);
  const water = mask(0, 0, 1), away = { ...set({ kind: "show", value: false }, 0, 0, 1), away: true } as Rule;
  assert.deepEqual([says([ligand])[0], says([ligand], null, drawnBy([ligand], water))[0], says([ligand], all)[0]],
    ["chain", null, null]);
  // A partner of an object hidden is not drawn; with none drawn, every atom counts.
  assert.equal(says([ligand], null, drawnBy([ligand, away], water))[0], "chain");
  assert.equal(says([ligand, set({ kind: "show", value: false }, 1, 1, 1)])[0], null);
  // A selection without carbons has none of theirs.
  assert.equal(says([], mask(0, 1, 0))[1], null);
});

test("partScheme: a nucleotide's ribbon has the scheme of its C4', which colours it, not its phosphate's; without one, its P's", () => {
  /** Three nucleotides 6.5 Å apart, of these atoms, the first without its P unless told. */
  const strand = (names: string[], firstP: boolean) => {
    const rows = [0, 1, 2].flatMap((r) => names.filter((name) => firstP || r > 0 || name !== "P").map((name) => ({ r, name })));
    const n = rows.length;
    const scene: Scene = { header: { format: "vitrall-scene", version: 2, title: "dna", atoms: n, bonds: 0, residues: 3,
      bounds: [[0, 0, 0], [15, 2, 0]], box: null, categories: ["nucleic"], names: { atoms: names, residues: ["DA"], chains: ["A"] },
      arrays: {} }, positions: Float32Array.from(rows.flatMap(({ r, name }) => [6.5 * r, names.indexOf(name), 0])),
      elements: Uint8Array.from(rows, ({ name }) => (name === "P" ? 15 : 6)), categories: new Uint8Array(n),
      radii: new Float32Array(n).fill(1.5), residueIndex: Uint32Array.from(rows, ({ r }) => r), bonds: new Uint32Array(0),
      atomNames: Uint16Array.from(rows, ({ name }) => names.indexOf(name)), residueNames: new Uint16Array(3),
      residueChains: new Uint16Array(3), residueNumbers: Int32Array.of(1, 2, 3) };
    const chain = (name: string): Rule => ({ kind: "scheme", value: "chain", part: "cartoon", text: name,
      mask: Uint8Array.from(rows, (row) => (row.name === name ? 1 : 0)) });
    const said = (rules: Rule[], selected: Uint8Array | null = null) =>
      partScheme(scene, DEFAULT_STYLE, rules, "cartoon", { selected, drawn: drawnBy(rules) });
    return { scene, chain, said, every: new Uint8Array(n).fill(1) };
  };
  for (const firstP of [true, false]) {
    const { scene, chain, said, every } = strand(["P", "C4'", "C1'"], firstP);
    const all = { kind: "scheme", value: "chain", text: "all", mask: every } as Rule;
    const { cartoon, cartoonColors } = build(scene, DEFAULT_STYLE, [chain("C4'")]);
    assert.deepEqual([[...cartoon], cartoonColors], [[1, 1, 1], build(scene, DEFAULT_STYLE, [all]).cartoonColors]);
    for (const selected of [null, every]) {
      assert.equal(said([chain("C4'")], selected), "chain");
      assert.equal(said([chain("P")], selected), "element");
      assert.equal(said([{ ...chain("C4'"), mask: chain("C4'").mask.map((on, i) => (i < 3 ? on : 0)) }], selected), null);
    }
  }
  const { chain, said } = strand(["P", "C1'"], true);
  assert.deepEqual([said([chain("P")]), said([chain("C1'")])], ["chain", "element"]);
});

/** 3PTB as its file has it, with no bonds: the protein's residues 16 to 245, a calcium, the benzamidine and the water. */
function trypsin(): Scene {
  const text = readFileSync(new URL("../../tests/data/pdb/3PTB.pdb", import.meta.url), "utf8");
  const numbers: Record<string, number> = { C: 6, N: 7, O: 8, S: 16, CA: 20 };
  const rows = text.split("\n").filter((line) => /^(ATOM  |HETATM)/.test(line)).map((line) => ({ name: line.slice(12, 16).trim(),
    resn: line.slice(17, 20).trim(), key: line.slice(17, 27), resi: Number(line.slice(22, 26)),
    element: numbers[line.slice(76, 78).trim()], at: [30, 38, 46].map((k) => Number(line.slice(k, k + 8))) }));
  const residues = rows.filter((row, i) => row.key !== rows[i - 1]?.key), n = rows.length, categories = ["protein", "ion", "ligand", "water"];
  const names = [...new Set(rows.map((row) => row.name))], residueNames = [...new Set(residues.map((row) => row.resn))];
  let residue = -1;
  return { header: { format: "vitrall-scene", version: 2, title: "3PTB", atoms: n, bonds: 0, residues: residues.length,
    bounds: [[-20, -10, 0], [20, 30, 40]], box: null, categories, names: { atoms: names, residues: residueNames, chains: ["A"] },
    arrays: {} }, positions: Float32Array.from(rows.flatMap((row) => row.at)), elements: Uint8Array.from(rows, (row) => row.element),
    categories: Uint8Array.from(rows, ({ resn }) => Math.max(0, ["", "CA", "BEN", "HOH"].indexOf(resn))),
    radii: new Float32Array(n).fill(1.5), bonds: new Uint32Array(0),
    residueIndex: Uint32Array.from(rows, (row, i) => (row.key === rows[i - 1]?.key ? residue : ++residue)),
    atomNames: Uint16Array.from(rows, (row) => names.indexOf(row.name)), residueChains: new Uint16Array(residues.length),
    residueNames: Uint16Array.from(residues, (row) => residueNames.indexOf(row.resn)),
    residueNumbers: Int32Array.from(residues, (row) => row.resi) };
}

/** The panel on 3PTB as it opens, over a renderer that draws nothing: `run` gives the scheme shown for Atoms, Carbons and
 * Cartoon after these lines, that last part left chosen. */
function onTrypsin(t: TestContext) {
  const page = fakePage(t, ["representation", "look", "color", "opacity", "opacity-value", "rules-note", "thickness", "background",
    "outline", "shadows"]);
  const scene = trypsin(), session = new Session(openingStyle(scene), "studio"), commands = new Commands(), none = () => undefined;
  const renderer = { setAtoms: none, updateAtoms: none, setCartoon: none, setSelected: none } as unknown as Renderer;
  const view = createAtoms({ renderer, camera: new Camera(), session, aspect: () => 1,
    poseBrowser: () => null, loaded: () => null, ribbonsChanged: () => syncScheme() });
  registerSelectionCommands(commands, { session, addRule: view.addRuleOn, removeRule: view.removeRule, restyle: () => view.restyle(),
    resetRules: view.resetRules, zoomTo: none, drawnAtoms: view.drawnAtoms, describeSetting: () => "" });
  const part = fakePart(), menu = page.element("color");
  const { syncScheme } = mountStylePanel({ session, part, looks: [], inTurn: () => null, dispatch: none,
    drawn: { atoms: view.drawnAtoms, ribbons: view.drawnRibbons } });
  session.install(scene);
  const shown = () => (["atoms", "carbons", "cartoon"] as const).map((one) => {
    part.choose(one);
    return menu.value;
  });
  const run = (...lines: string[]) => {
    for (const line of lines) assert.equal(commands.dispatch(line, "console")?.ok, true, line);
    return shown();
  };
  return { scene, view, menu, run };
}

test("mounted, Atoms and Carbons show the scheme of the atoms drawn, not of those only in the ribbon", (t) => {
  assert.deepEqual(onTrypsin(t).run("color element, resn BEN, atoms"), ["element", "element", "ss"]);
});

test("mounted, Cartoon shows the scheme of the ribbons there are: a residue alone, drawn by its atoms, has none", (t) => {
  const { scene, view, menu, run } = onTrypsin(t);
  assert.deepEqual(run("color chain, resi 30-60, cartoon", "show only resi 16 or resi 30-60"), ["ss", "ss", "chain"]);
  // The last residue by ss: none is shared, until a frame takes it away from the others, its ribbon gone.
  assert.equal(run("color ss, resi 60, cartoon")[2], "");
  scene.residueIndex.forEach((r, i) => { if (scene.residueNumbers[r] === 60) scene.positions[i * 3] += 40; });
  view.followFrame();
  assert.equal(menu.value, "chain");
});

test("partScheme: the surface's by the atoms it blends alone, from the colouring it is in; a property's has none", () => {
  const scene = ligandAndWater();
  const says = (coloring: SurfaceNow["coloring"], rules: Rule[], selected: Uint8Array | null = null) =>
    partScheme(scene, DEFAULT_STYLE, rules, "surface", { selected,
      surface: { coloring, mesh: { blendAtoms: Uint32Array.of(0, 1), blendWeights: Float32Array.of(1, 0) } } });
  const ss = (...bits: number[]) => ({ kind: "scheme", value: "ss", part: "surface", text: "t", mask: mask(...bits) }) as Rule;
  assert.deepEqual([says("chain", []), says("atoms", []), says("charge", []), says("potential", [ss(1, 1, 1)])],
    ["chain", "element", null, null]);
  // Of atom 0 alone: the others colour nothing, selected or not; a selection off it has what its rules say.
  assert.deepEqual([says("chain", [ss(1, 0, 0)]), says("chain", [ss(0, 1, 1)]), says("chain", [ss(1, 0, 0)], mask(1, 1, 0)),
    says("chain", [ss(0, 0, 1)], mask(0, 0, 1))], ["ss", "chain", "ss", "ss"]);
});

test("mounted, the menu on the part Surface shows the scheme of the surface drawn, as it is drawn, coloured and removed", (t) => {
  const page = fakePage(t, ["representation", "look", "color", "opacity", "opacity-value", "rules-note", "thickness", "background",
    "outline", "shadows"]);
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), scene = ligandAndWater();
  const part = fakePart(), menu = page.element("color");
  session.install(scene);
  const surface = registerSurfaceCommands(commands, { session, draw: () => syncScheme(),
    colors: (s) => build(s, session.style, session.rules).surfaceColors });
  const { syncButtons, syncScheme } = mountStylePanel({ session, part, surface, looks: [], inTurn: () => null, dispatch: () => undefined });
  syncButtons();
  const run = (line: string) => {
    assert.equal(commands.dispatch(line, "console")?.ok, true, line);
    return menu.value;
  };
  const rule = (value: ColorMode | "default", bits: Uint8Array) => {
    session.addRule({ kind: "scheme", value, part: "surface" }, "t", bits);
    return menu.value;
  };
  part.choose("surface");
  assert.equal(run("surface resn LIG"), "chain"); // the base is by element
  const byChain = surface.mesh!.colors, ligand = mask(1, 1, 0);
  assert.equal(rule("ss", mask(0, 0, 1)), "chain"); // the water is not of it
  assert.equal(rule("element", ligand), "element");
  assert.notDeepEqual(surface.mesh!.colors, byChain);
  assert.equal(rule("default", ligand), "chain");
  assert.deepEqual(surface.mesh!.colors, byChain);
  assert.deepEqual(["atoms", "charge", "hydrophobicity", "chain"].map((mode) => run(`surface color ${mode}`)),
    ["element", "", "", "chain"]);
  run("surface color atoms");
  session.setStyle({ ...session.style, color: "rainbow" });
  assert.equal(menu.value, "rainbow");
  part.choose("all");
  assert.equal(run("surface color charge"), "rainbow"); // All, and the atoms, know nothing of it
  part.choose("surface");
  assert.equal(menu.value, "");
  session.setRules([]);
  assert.equal(run("surface off"), "chain"); // the next one's
});

test("mounted, the menu and the opacity show what the part chosen has, their lines and titles on it; choosing it sends none", (t) => {
  const page = fakePage(t, ["representation", "look", "color", "opacity", "opacity-value", "rules-note", "thickness", "background",
    "outline", "shadows"]);
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), scene = { ...ligandAndWater(), elements: Uint8Array.of(6, 8, 8) };
  const lines: string[] = [], part = fakePart(), menu = page.element("color"), opacity = page.element("opacity");
  const { syncButtons } = mountStylePanel({ session, part, looks: [], inTurn: () => null, dispatch: (line) => { lines.push(line); } });
  syncButtons();
  assert.equal(part.open, false);
  session.install(scene);
  assert.equal(part.open, true);
  const shown = () => PARTS.map((one) => {
    part.choose(one);
    return [menu.value, page.element("opacity-value").textContent];
  });
  const base = ["element", "100%"];
  assert.deepEqual(shown(), [base, base, base, base, ["chain", "100%"]]); // a surface is by chain
  session.addRule({ kind: "color", value: [1, 2, 3], part: "cartoon" }, "all", mask(1, 1, 1));
  session.addRule({ kind: "opacity", value: 0.4, part: "surface" }, "all", mask(1, 1, 1));
  assert.deepEqual(shown(), [["element", "mixed"], base, base, ["", "100%"], ["chain", "40%"]]);
  // The carbon by chain, and glass: theirs alone, with nothing selected and on a selection.
  session.setRules([]);
  session.addRule({ kind: "scheme", value: "chain", part: "atoms" }, "elem C", mask(1, 0, 0));
  session.addRule({ kind: "opacity", value: 0.7, part: "atoms" }, "elem C", mask(1, 0, 0));
  assert.deepEqual(shown().slice(1, 3), [["", "mixed"], ["chain", "70%"]]);
  session.setSelection({ scene, text: "resn LIG", mask: mask(1, 1, 0), atoms: 2, residues: 1 });
  assert.deepEqual(shown().slice(1, 3), [["", "mixed"], ["chain", "70%"]]);
  session.setSelection({ scene, text: "index 1", mask: mask(0, 1, 0), atoms: 1, residues: 1 });
  assert.deepEqual(shown()[2], ["", "100%"]); // no carbon there
  assert.deepEqual(lines, []);
  const use = () => {
    menu.value = "ss";
    menu.onchange!();
    opacity.value = "25";
    opacity.onchange!();
    return lines.splice(0);
  };
  for (const selected of [true, false]) {
    if (!selected) session.clearSelection();
    for (const one of PARTS) {
      part.choose(one);
      const words = partWords(selected, one);
      assert.deepEqual(use(), [selected || one !== "all" ? `color ss, ${words}` : "scheme ss", `opacity 25, ${words}`]);
      assert.ok(opacity.title.endsWith(` · opacity N, ${words}`), opacity.title);
      assert.equal(menu.title, schemesTitle(selected ? "selection" : "none", false, one));
      assert.equal(menu.children[3].title, panelTitle("color", "chain", selected ? "selection" : "none", false, one));
    }
  }
  // The buttons of Draw as: the same whatever the part.
  assert.ok(page.element("representation").children[1].title.endsWith(" · style licorice"));
});

test("mounted, the slider rewrites its rule on the same part alone, the carbons' by their own atoms", (t) => {
  const page = fakePage(t, ["representation", "look", "color", "opacity", "opacity-value", "rules-note", "thickness", "background",
    "outline", "shadows"]);
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), part = fakePart(), lines: string[] = [];
  session.install({ ...ligandAndWater(), elements: Uint8Array.of(6, 8, 8) });
  registerSelectionCommands(commands, { session, addRule: (setting, text, on) => session.addRule(setting, text, on),
    removeRule: () => undefined, resetRules: () => undefined, zoomTo: () => undefined,
    drawnAtoms: () => new Float32Array(12).fill(1), describeSetting: () => "" });
  mountStylePanel({ session, part, looks: [], inTurn: () => null, dispatch: (line) => {
    lines.push(line);
    assert.equal(commands.dispatch(line, "panel")?.ok, true, line);
  } });
  const opacity = page.element("opacity"), slide = (percent: number) => {
    opacity.value = String(percent);
    opacity.onchange!();
  };
  part.choose("carbons");
  slide(40);
  slide(30);
  part.choose("atoms");
  slide(20);
  slide(10);
  assert.deepEqual(lines, ["opacity 40, elem C, atoms", "rule 1 = opacity 30, elem C, atoms", "opacity 20, all, atoms",
    "rule 2 = opacity 10, all, atoms"]);
  assert.deepEqual(session.rules.map((rule) => [...rule.mask]), [[1, 0, 0], [1, 1, 1]]);
});

test("mounted, the menu of the schemes follows the partners drawn, and a slider being dragged then keeps its value", (t) => {
  const page = fakePage(t, ["representation", "look", "color", "opacity", "opacity-value", "rules-note", "thickness",
    "background", "outline", "shadows"]);
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), scene = ligandAndWater();
  const lines: string[] = [];
  let partners: { scene: Scene; mask: Uint8Array } | null = null;
  const { syncScheme } = mountStylePanel({ session, part: fakePart(), looks: [], inTurn: () => null, dispatch: (line) => { lines.push(line); },
    partners: () => partners });
  session.install(scene);
  session.addRule({ kind: "scheme", value: "chain" }, "resn LIG", mask(1, 1, 0));
  assert.equal(page.element("color").value, "chain");
  // Both sliders held at another value as the partners come: each sends it, released.
  const opacity = page.element("opacity"), thickness = page.element("thickness");
  opacity.value = "40";
  opacity.oninput!();
  thickness.value = "1.7";
  partners = { scene, mask: mask(0, 0, 1) };
  syncScheme();
  assert.equal(page.element("color").value, "element");
  assert.deepEqual([opacity.value, page.element("opacity-value").textContent, thickness.value], ["40", "40%", "1.7"]);
  thickness.onchange!();
  opacity.value = "40"; // held still: the release of the other has shown the session again
  opacity.onchange!();
  assert.deepEqual(lines, ["thickness 1.7", "opacity 40, all"]);
  partners = { scene: ligandAndWater(), mask: mask(0, 0, 1) }; // of another scene
  syncScheme();
  assert.equal(page.element("color").value, "chain");
});

const glass = (value: number, bits: Uint8Array, part?: ColorPart, off = false): Rule =>
  ({ kind: "opacity", value, ...(part === undefined ? {} : { part }), text: "t", mask: bits,
    ...(off ? { off: true } : {}) }) as Rule;

test("sharedOpacity: the last opacity rule reaching each atom for the part, 100 where none; null where they differ", () => {
  const scene = atoms(3);
  const all = mask(1, 1, 1);
  assert.equal(sharedOpacity(scene, [], all, "atoms"), 100);
  assert.equal(sharedOpacity(scene, [], all, "all"), 100);
  const first = mask(1, 1, 0);
  // On the two first atoms' atoms: 40, then 25 over it; the third atom none.
  const rules = [glass(0.4, first, "atoms"), glass(0.25, first, "atoms")];
  assert.equal(sharedOpacity(scene, rules, first, "atoms"), 25);
  assert.equal(sharedOpacity(scene, rules, all, "atoms"), null);
  assert.equal(sharedOpacity(scene, rules, mask(0, 0, 1), "atoms"), 100);
  assert.equal(sharedOpacity(scene, rules, first, "cartoon"), 100);
  // All: each of the three parts; a rule without a part reaches each.
  assert.equal(sharedOpacity(scene, rules, first, "all"), null);
  assert.equal(sharedOpacity(scene, [glass(0.5, all)], all, "all"), 50);
  assert.equal(sharedOpacity(scene, [glass(0.5, all)], first, "surface"), 50);
  assert.equal(sharedOpacity(scene, [glass(0.5, all), glass(0.4, all, "surface")], all, "all"), null);
  // An off rule is skipped; a mask of no atoms shares nothing.
  assert.equal(sharedOpacity(scene, [glass(0.4, first, "atoms", true)], first, "atoms"), 100);
  assert.equal(sharedOpacity(scene, rules, mask(0, 0, 0), "atoms"), null);
});

test("opacityShown: the shared percent, else the range at 100 and 'mixed'", () => {
  assert.deepEqual(opacityShown(100), { value: 100, text: "100%" });
  assert.deepEqual(opacityShown(25), { value: 25, text: "25%" });
  assert.deepEqual(opacityShown(null), { value: 100, text: "mixed" });
  assert.equal(opacitySliderTitle(false), "How opaque everything is drawn: 100% is solid · opacity N, all");
  assert.equal(opacitySliderTitle(false, "selection", "atoms"),
    "How opaque the selection's atoms are drawn: 100% is solid · opacity N, selected, atoms");
  assert.equal(opacitySliderTitle(false, "selection"), "How opaque the selection is drawn: 100% is solid · opacity N, selected");
  assert.equal(opacitySliderTitle(false, "none", "cartoon"), "How opaque the cartoon is drawn: 100% is solid · opacity N, all, cartoon");
  assert.equal(opacitySliderTitle(true), "How opaque the selection is drawn · the selection has no atoms");
});

test("opacitySliderLine: a new rule on the selection or on everything, the part left out for all; or a rewrite", () => {
  assert.equal(opacitySliderLine(40, "selection", "atoms"), "opacity 40, selected, atoms");
  assert.equal(opacitySliderLine(40, "selection", "all"), "opacity 40, selected");
  assert.equal(opacitySliderLine(50, "none", "all"), "opacity 50, all");
  assert.equal(opacitySliderLine(50, "none", "surface"), "opacity 50, all, surface");
  assert.equal(opacitySliderLine(50, "none", "carbons"), "opacity 50, elem C, atoms");
  assert.equal(opacitySliderLine(60, "none", "carbons", { n: 1, text: "elem C" }), "rule 1 = opacity 60, elem C, atoms");
  assert.equal(opacitySliderLine(60, "selection", "atoms", { n: 1, text: "ligand" }),
    "rule 1 = opacity 60, ligand, atoms");
  assert.equal(opacitySliderLine(30, "none", "all", { n: 3, text: "all" }), "rule 3 = opacity 30, all");
});

test("sliderRewrites: the last rule, when it is the slider's own on the same target text, part and atoms", () => {
  const atomsOf = mask(1, 1, 0);
  const made = glass(0.4, atomsOf, "atoms");
  const other = glass(0.4, mask(1, 1, 0), "atoms");
  const hide: Rule = { kind: "show", value: false, text: "protein", mask: mask(0, 0, 1) };
  const slider: SliderRule = { rule: made, text: "ligand", part: "atoms" };
  assert.equal(sliderRewrites([made], slider, "ligand", "atoms", atomsOf), 1);
  assert.equal(sliderRewrites([hide, made], slider, "ligand", "atoms", atomsOf), 2);
  // The same atoms in another mask (the same selection made again), any nonzero value an atom held: a rewrite.
  assert.equal(sliderRewrites([made], slider, "ligand", "atoms", mask(1, 1, 0)), 1);
  assert.equal(sliderRewrites([made], slider, "ligand", "atoms", Uint8Array.of(2, 1, 0)), 1);
  assert.equal(sliderRewrites([made], null, "ligand", "atoms", atomsOf), null);
  // Another target text or part: a new rule.
  assert.equal(sliderRewrites([made], slider, "all", "atoms", atomsOf), null);
  assert.equal(sliderRewrites([made], slider, "ligand", "all", atomsOf), null);
  // Something after it, or the rule changed (its row's range, turned off: a new rule): a new rule.
  assert.equal(sliderRewrites([made, hide], slider, "ligand", "atoms", atomsOf), null);
  assert.equal(sliderRewrites([other], slider, "ligand", "atoms", atomsOf), null);
  assert.equal(sliderRewrites([], slider, "ligand", "atoms", atomsOf), null);
  // No target atoms known (no scene installed), or a mask on a scene of another size: a new rule.
  assert.equal(sliderRewrites([made], slider, "ligand", "atoms", null), null);
  assert.equal(sliderRewrites([made], slider, "ligand", "atoms", mask(1, 1, 0, 0)), null);
});

test("sliderRewrites: a target with the same text but other atoms than its rule's gives a new rule", () => {
  // A carried selection: `opacity 40, all, atoms` on everything, one object of three atoms and another of two; then
  // `select back` gives the selection made before the second object opened, its text `all`, the first object's atoms.
  const everything = glass(0.4, mask(1, 1, 1, 1, 1), "atoms");
  const onAll: SliderRule = { rule: everything, text: "all", part: "atoms" };
  assert.equal(sliderRewrites([everything], onAll, "all", "atoms", mask(1, 1, 1, 0, 0)), null);
  assert.equal(sliderRewrites([everything], onAll, "all", "atoms", mask(1, 1, 1, 1, 1)), 1);
  // The same `within` selection made again after a frame change: the rule keeps the atoms chosen at its frame; the
  // positions moved, the text selects other atoms now (a new rule) or the same (a rewrite).
  const near = glass(0.4, mask(0, 1, 1, 0, 0), "atoms");
  const onNear: SliderRule = { rule: near, text: "within 3 of ligand", part: "atoms" };
  assert.equal(sliderRewrites([near], onNear, "within 3 of ligand", "atoms", mask(0, 0, 1, 1, 0)), null);
  assert.equal(sliderRewrites([near], onNear, "within 3 of ligand", "atoms", mask(0, 1, 1, 0, 0)), 1);
});

/** A ligand's two atoms, 10 Å apart, and a water's, far from both. */
function ligandAndWater(): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "md", atoms: 3, bonds: 0, residues: 2, bounds: [[0, 0, 0], [50, 0, 0]],
      box: null, categories: ["ligand", "water"], names: { atoms: ["C"], residues: ["LIG", "WAT"], chains: ["A"] }, arrays: {} },
    positions: Float32Array.of(0, 0, 0, 10, 0, 0, 50, 0, 0), elements: Uint8Array.of(6, 6, 8),
    categories: Uint8Array.of(0, 0, 1), radii: new Float32Array(3).fill(1.5), residueIndex: Uint32Array.of(0, 0, 1),
    bonds: new Uint32Array(0), atomNames: new Uint16Array(3), residueNames: Uint16Array.of(0, 1),
    residueChains: new Uint16Array(2), residueNumbers: Int32Array.of(1, 2),
  };
}

test("mounted, the Opacity slider released on a frame without its water reads the scene once it is there", async (t) => {
  const made = () => ({ value: "", textContent: "", classList: { toggle: () => false }, closest: () => null,
    append: () => undefined, remove: () => undefined, onchange: null as (() => void) | null });
  const elements = new Map<string, ReturnType<typeof made>>();
  const element = (id: string) => elements.get(id) ?? elements.set(id, made()).get(id)!;
  Object.defineProperty(globalThis, "document", { value: { getElementById: element, createElement: made }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), scene = ligandAndWater();
  session.install(scene);
  registerSelectionCommands(commands, { session, addRule: (setting, text, atoms) => session.addRule(setting, text, atoms),
    removeRule: () => undefined, resetRules: () => undefined, zoomTo: () => undefined,
    drawnAtoms: () => new Float32Array(12).fill(1), describeSetting: () => "" });
  const lines: string[] = [], text = "resn LIG and not within 3 of water";
  commands.dispatch(`select ${text}`, "console");
  mountStylePanel({ session, part: fakePart(), looks: [], inTurn: (run) => commands.inTurn(run), dispatch: (line) => {
    lines.push(line);
    assert.equal(commands.dispatch(line, "panel")?.ok, true, line);
  } });
  const settles: { come: (x: number) => void; fail: (e: Error) => void }[] = [];
  commands.waitFor(() => (Number.isNaN(scene.positions[6]) ? new Promise((resolve, reject) => {
    settles.push({ fail: reject, come: (x) => {
      scene.positions.set([x, 0, 0], 6);
      resolve();
    } });
  }) : null), () => scene);
  const slider = element("opacity"), tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const release = (percent: number) => {
    slider.value = String(percent);
    slider.onchange?.();
  };
  const rules = () => session.rules.map((rule) => [rule.value, [...rule.mask]]);
  // Released twice while the water is waited for: in order, the second rewriting the rule the first made.
  scene.positions.fill(NaN, 6);
  release(40);
  release(30);
  assert.deepEqual(lines, []);
  settles[0].come(50);
  await tick();
  assert.deepEqual(lines.splice(0), ["opacity 40, selected", `rule 1 = opacity 30, ${text}`]);
  assert.deepEqual(rules(), [[0.3, [1, 1, 0]]]);
  // The water beside atom 1 by now: the text selects atom 0 alone, and the rule keeps its atoms.
  scene.positions.fill(NaN, 6);
  release(20);
  settles[1].come(11);
  await tick();
  assert.deepEqual([lines.splice(0), rules()], [["rule 1 = opacity 20, index 0-1"], [[0.2, [1, 1, 0]]]]);
  // It does not come: no line, and the slider shows the session again. With nothing to wait for, at once.
  scene.positions.fill(NaN, 6);
  release(60);
  settles[2].fail(new Error("offline"));
  await tick();
  assert.deepEqual([lines, slider.value], [[], "20"]);
  scene.positions.set([11, 0, 0], 6);
  release(70);
  assert.deepEqual([lines, rules()], [["rule 1 = opacity 70, index 0-1"], [[0.7, [1, 1, 0]]]]);
});

test("mounted, the groups say the target's style and send their lines on it; the menu says Mixed while it has none", (t) => {
  /** A stand-in for an element: its value, texts, classes and children. */
  class Fake {
    id = "";
    value = "";
    textContent = "";
    title = "";
    disabled = false;
    hidden = false;
    checked = false;
    readonly children: Fake[] = [];
    readonly classes = new Set<string>();
    readonly classList = { toggle: (name: string, on: boolean) => { this.classes[on ? "add" : "delete"](name); } };
    onclick: (() => void) | null = null;
    onchange: (() => void) | null = null;
    append(...added: Fake[]): void { this.children.push(...added); }
    remove(): void {}
  }
  const elements = new Map<string, Fake>();
  const element = (id: string) => elements.get(id) ?? elements.set(id, new Fake()).get(id)!;
  Object.defineProperty(globalThis, "document",
    { value: { getElementById: element, createElement: () => new Fake() }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), scene = ligandAndWater(), lines: string[] = [];
  const part = fakePart();
  const { syncButtons } = mountStylePanel({ session, part, looks: [], inTurn: () => null, dispatch: (line) => { lines.push(line); } });
  const buttons = element("representation").children, menu = element("color"), note = element("rules-note");
  // Nothing open: all of it greyed, the parts too, no button lit, the menu on the base scheme.
  const controls = [...buttons, menu, element("opacity")];
  syncButtons();
  assert.deepEqual([controls.every((c) => c.disabled), part.open, buttons.some((b) => b.classes.has("on")), menu.value],
    [true, false, false, "element"]);
  session.install(scene);
  assert.ok(controls.every((c) => !c.disabled) && part.open);
  assert.deepEqual(buttons.map((b) => b.id), DRAW_AS.map((r) => `representation-${r}`));
  assert.deepEqual(menu.children.map((o) => o.textContent),
    ["Mixed", "Element", "Molecule type", "Chain", "Secondary structure", "Rainbow N→C"]);
  const lit = () => buttons.filter((b) => b.classes.has("on")).map((b) => b.textContent);
  assert.deepEqual([lit(), menu.value, note.textContent], [["Cartoon"], "element", ""]);
  const use = () => {
    buttons[1].onclick?.();
    menu.value = "chain";
    menu.onchange?.();
    return lines.splice(0);
  };
  assert.deepEqual(use(), ["style licorice", "scheme chain"]);
  assert.equal(menu.value, "element"); // nothing took the line here: the session's again
  session.addRule({ kind: "color", value: [1, 2, 3] }, "resn LIG", mask(1, 1, 0));
  assert.deepEqual([menu.value, note.textContent], ["", "1 style rule in force"]); // the water, still the base's, is not drawn
  session.setSelection({ scene, text: "index 0", mask: mask(1, 0, 0), atoms: 1, residues: 1 });
  assert.deepEqual([lit(), menu.value, buttons[1].title], [["Cartoon"], "", "Draw the selection as licorice · draw licorice, selected"]);
  assert.deepEqual(use(), ["draw licorice, selected", "color chain, selected"]);
  session.setSelection({ scene, text: "none", mask: mask(0, 0, 0), atoms: 0, residues: 0 });
  assert.deepEqual([lit(), menu.disabled, buttons.every((b) => b.disabled)], [[], true, true]);
});

test("index.html: the opacity under Colour and opacity, with its percent; the thickness under Style rules", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const order = ['id="orbital-panel"', 'id="pick-panel"', "<h2>Draw as</h2>", "<h2>Colour and opacity</h2>", 'id="part"',
    'id="opacity"', 'id="rules-note"', 'id="interactions-panel"', 'id="rules-fold"', 'id="style-base"', 'id="thickness"', 'id="style-rules"', 'id="style-clip"',
    'id="style-reset"'].map((part) => html.indexOf(part));
  assert.ok(order.every((at, k) => at > (order[k - 1] ?? 0)), JSON.stringify(order));
  assert.match(html, /<input type="range" id="opacity" min="5" max="100" step="5" value="100"\s+title="How opaque everything is drawn: 100% is solid · opacity N, all">/);
  assert.match(html, /id="opacity-value">100%</);
});
