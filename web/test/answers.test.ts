// What the answers add once their line has run (session/answers.ts), clause by clause, through the commands themselves: on a
// protein with two nucleotides, a ligand, an ion, a water and hydrogens, and on two objects with one hidden. What is drawn is
// app/atoms.ts's, over a renderer that draws nothing: the ribbons with their geometry, a residue alone by its atoms.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAtoms } from "../src/app/atoms.ts";
import { Camera } from "../src/core/camera.ts";
import { composeScenes } from "../src/core/objects.ts";
import { build } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { DEFAULT_STYLE, type Style } from "../src/core/style.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import type { DrawnNow } from "../src/session/answers.ts";
import { Commands } from "../src/session/commands.ts";
import { registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";
import { describeSetting } from "../src/ui/rules_list.ts";

type Residue = [name: string, category: string, atoms: string[]];

const RESIDUES: Residue[] = [
  ["GLY", "protein", ["N", "CA", "C", "O"]], // 0-3
  ["ALA", "protein", ["N", "CA", "C", "O", "CB", "H", "HA"]], // 4-10
  ["PRO", "protein", ["N", "CA", "C", "O", "CB", "CD"]], // 11-16
  ["DA", "nucleic", ["P", "OP1", "O5'", "C4'", "C1'", "N9"]], // 17-22
  ["DA", "nucleic", ["P", "C4'"]], // 23-24
  ["BEN", "ligand", ["C1", "N1", "H2"]], // 25-27
  ["ZN", "ion", ["ZN"]], // 28
  ["HOH", "water", ["O", "H1"]], // 29-30
];
const CA = 5, C1 = 25, ZN = 28, WATER = 29;
const CATEGORIES = ["protein", "nucleic", "ligand", "ion", "water"];
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8, P: 15, Z: 30 };

/** The residues as a scene, 3.8 Å from one to the next along x, as a ribbon joins them; each one's atoms bonded in a row
 * along y. */
function sceneOf(residues: Residue[]): Scene {
  const atoms = residues.flatMap(([, category, names], residue) => names.map((name, k) => ({ category, residue, name, k })));
  const names = [...new Set(atoms.map((a) => a.name))], N = atoms.length, R = residues.length;
  const residueNames = [...new Set(residues.map(([name]) => name))];
  const bonds = atoms.flatMap((a, i) => (i > 0 && atoms[i - 1].residue === a.residue ? [i - 1, i] : []));
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: N, bonds: bonds.length / 2, residues: R,
      bounds: [[0, 0, 0], [60, 5, 5]], box: null, categories: CATEGORIES,
      names: { atoms: names, residues: residueNames, chains: ["A"] }, arrays: {} },
    positions: Float32Array.from(atoms.flatMap((a) => [3.8 * a.residue, 1.5 * a.k, a.k % 2])),
    elements: Uint8Array.from(atoms, (a) => ELEMENTS[a.name[0]]),
    categories: Uint8Array.from(atoms, (a) => CATEGORIES.indexOf(a.category)),
    radii: new Float32Array(N).fill(1.5), residueIndex: Uint32Array.from(atoms, (a) => a.residue),
    bonds: Uint32Array.from(bonds), atomNames: Uint16Array.from(atoms, (a) => names.indexOf(a.name)),
    residueNames: Uint16Array.from(residues, ([name]) => residueNames.indexOf(name)), residueChains: new Uint16Array(R),
    residueNumbers: Int32Array.from({ length: R }, (_, r) => r + 1),
  };
}

/**
 * The selection and view commands on a session with these scenes installed, objects `one`, `two`…, in this style.
 * `run(line)` gives the whole answer, `added(line)` what follows its count (or, the base's, its value); `surface` is what is
 * drawn besides the atoms, `showPartners` gives the interactions' partners.
 */
function setUp(over: Partial<Style> = {}, scenes: Scene[] = [sceneOf(RESIDUES)], told = true) {
  const session = new Session({ ...DEFAULT_STYLE, ...over }, "studio"), none = () => undefined;
  const renderer = { setAtoms: none, updateAtoms: none, setCartoon: none, setSelected: none } as unknown as Renderer;
  const view = createAtoms({ renderer, camera: new Camera(), session, aspect: () => 1,
    poseBrowser: () => null, loaded: () => null });
  const parts = scenes.map((scene, k) => ({ name: ["one", "two"][k], scene }));
  session.install(composeScenes(parts), [], parts.map((part) => ({ ...part, kind: "structure",
    origin: { kind: "entry", entry: part.name } })));
  const surface: { -readonly [K in keyof DrawnNow["surface"]]: DrawnNow["surface"][K] } = { mesh: null, coloring: "chain" };
  let partners: ReturnType<DrawnNow["partners"]> = null;
  const showPartners = (mask: Uint8Array | null) => {
    partners = mask && { scene: session.installed!, mask };
    view.setPartners(partners);
  };
  const drawn: DrawnNow = { atoms: view.drawnAtoms, ribbons: view.drawnRibbons, surface, partners: () => partners };
  const commands = new Commands(), given = told ? { drawn } : {};
  registerSelectionCommands(commands, { session, ...given, addRule: view.addRuleOn, removeRule: view.removeRule,
    restyle: () => view.restyle(), resetRules: view.resetRules, zoomTo: none, drawnAtoms: view.drawnAtoms, describeSetting });
  registerViewCommands(commands, { session, ...given, changeStyle: view.changeStyle, changeLook: none, looks: ["studio"] });
  const run = (line: string): string => {
    const answer = commands.dispatch(line, "console");
    assert.ok(answer?.ok, `${line}: ${JSON.stringify(answer)}`);
    return answer.text;
  };
  const added = (line: string): string => run(line).replace(/^(style|scheme|water|ions|hydrogens) · \w+|^.*? · \d+ atoms/, "");
  /** The atoms marked, of the scene installed. */
  const marked = (...atoms: number[]) => Uint8Array.from(session.installed!.categories, (_, i) => (atoms.includes(i) ? 1 : 0));
  /** Draw a surface that blends these atoms' colours, and holds atom `buried` with no weight. */
  const drawSurface = (blended: number[], buried: number) => {
    surface.mesh = { blendAtoms: Uint32Array.from([...blended, buried]),
      blendWeights: Float32Array.from([...blended.map(() => 1), 0]) };
  };
  return { session, run, added, surface, showPartners, marked, drawSurface };
}

/** A protein of one residue: its ribbon gets no geometry, so it is drawn by its atoms. */
const alone = () => [sceneOf([["GLY", "protein", ["N", "CA", "C", "O"]]])];

const two = () => [sceneOf(RESIDUES), sceneOf(RESIDUES)];

test("show says its atoms are in the ribbon, without 'none drawn' where a ribbon of theirs is drawn", () => {
  const { run } = setUp();
  assert.equal(run("show resn ALA"), "show · 7 atoms · 7 in the ribbon");
  assert.equal(run("show resn BEN"), "show · 3 atoms");
  assert.equal(run("show resn HOH ZN"), "show · 3 atoms");
  assert.equal(run("show all"), "show · 31 atoms · 21 in the ribbon");
  // CB has no ribbon of its own: none of what was asked is there.
  assert.equal(run("show name CB"), "show · 2 atoms · none drawn: 2 in the ribbon");
});

test("draw says every reason in order, what is 0 left out, 'none drawn' when none of its atoms is", () => {
  const { session, run, added } = setUp({}, two());
  run("hydrogens off");
  assert.equal(run("hide resn GLY"), "hide · 8 atoms");
  session.setVisible("two", false);
  assert.equal(run("draw licorice, all"), "licorice · 62 atoms · 9 in the ribbon, 4 hidden, 2 with water off, 1 with ions off, "
    + "3 with hydrogens off, 31 in an object hidden");
  assert.equal(added("draw licorice, resn BEN and object one"), " · 1 with hydrogens off");
  assert.equal(added("draw spacefill, resn HOH ZN and object one"), " · none drawn: 2 with water off, 1 with ions off");
  assert.equal(added("draw ballstick, resn GLY and object one"), " · none drawn: 4 hidden");
  assert.equal(added("show object two"), " · none drawn: 31 in an object hidden");
  assert.equal(added("draw licorice, name CB CD and object one"), "");
});

test("a water's hydrogen is out with water off, or with hydrogens off where they alone keep it", () => {
  const { run, added } = setUp({ showHydrogens: false });
  assert.equal(added("draw licorice, resn HOH"), " · none drawn: 2 with water off");
  run("water on");
  assert.equal(added("draw licorice, resn HOH"), " · 1 with hydrogens off");
});

test("draw cartoon and show cartoon say when no ribbon is there; a guide atom stands for a nucleotide's", () => {
  const { run, added } = setUp({ representation: "licorice" });
  // A residue alone on the layer gets no ribbon: it stays drawn by its atoms.
  assert.equal(run("draw cartoon, resn ALA"), "cartoon · 7 atoms · no ribbon there");
  assert.equal(run("draw cartoon, resn ALA PRO"), "cartoon · 13 atoms");
  assert.equal(run("draw cartoon, resn BEN"), "cartoon · 3 atoms · no ribbon there");
  assert.equal(run("show cartoon, resn HOH"), "show cartoon · 2 atoms · no ribbon there");
  assert.equal(added("show cartoon, name CB"), " · no ribbon there");
  assert.equal(added("show cartoon, resn DA and name P"), "");
  assert.equal(added("show cartoon"), "");
  const hidden = setUp();
  hidden.run("hide resn GLY");
  assert.equal(hidden.added("draw cartoon, resn GLY"), " · no ribbon there");
  assert.equal(hidden.added("show cartoon, resn GLY"), "");
});

test("hide cartoon says the atoms drawn in the ribbon's place", () => {
  const { run } = setUp();
  assert.equal(run("hide cartoon, resn ALA"), "hide cartoon · 7 atoms · 7 drawn in its place");
  assert.equal(run("hide cartoon"), "hide cartoon · 31 atoms · 25 drawn in its place");
  assert.equal(run("hide cartoon, resn BEN"), "hide cartoon · 3 atoms");
  run("hide resn ALA GLY PRO DA");
  assert.equal(run("hide cartoon"), "hide cartoon · 31 atoms");
  // There was no ribbon to take the place of.
  assert.equal(setUp({}, alone()).run("hide cartoon"), "hide cartoon · 4 atoms");
});

test("hide says what the interactions' partners keep drawn, and nothing else", () => {
  const { run, showPartners, marked } = setUp();
  assert.equal(run("hide resn BEN"), "hide · 3 atoms");
  showPartners(marked(C1, C1 + 1));
  assert.equal(run("hide resn BEN"), "hide · 3 atoms · 2 drawn still, partners of the interactions");
  assert.equal(run("hide resn GLY"), "hide · 4 atoms");
});

test("hide and reset say the surface stays: hide where it has atoms of SEL, those buried too, reset where it is drawn", () => {
  const { run, surface, showPartners, marked, drawSurface } = setUp();
  const stays = " · the surface stays: `surface off` removes it", reset = "reset · rules, base style and clipping plane";
  assert.equal(run("hide resn BEN"), "hide · 3 atoms");
  assert.equal(run("reset"), reset);
  drawSurface([C1], C1 + 1);
  surface.atoms = marked(C1, C1 + 1);
  assert.equal(run("hide resn BEN"), `hide · 3 atoms${stays}`);
  assert.equal(run("hide name N1"), `hide · 1 atoms${stays}`);
  assert.equal(run("hide resn GLY"), "hide · 4 atoms");
  assert.equal(run("show resn BEN"), "show · 3 atoms");
  assert.equal(run("hide cartoon, resn BEN"), "hide cartoon · 3 atoms");
  showPartners(marked(C1));
  assert.equal(run("hide resn BEN"), `hide · 3 atoms · 1 drawn still, partners of the interactions${stays}`);
  assert.equal(run("reset"), `${reset}${stays}`);
  assert.ok(surface.mesh);
});

test("a colour or an opacity of the surface says when none is there, and what colours it instead of the rules", () => {
  const { added, surface, drawSurface } = setUp();
  assert.equal(added("color red, all, surface"), " · no surface there");
  assert.equal(added("opacity 40, all, surface"), " · no surface there");
  drawSurface([C1], CA);
  assert.equal(added("color red, resn BEN, surface"), "");
  // The alanine's CA is held with no weight: it colours nothing.
  assert.equal(added("color red, resn ALA, surface"), " · no surface there");
  surface.coloring = "charge";
  assert.equal(added("color red, resn BEN, surface"), " · the surface is coloured by charge");
  assert.equal(added("color chain, resn BEN, surface"), " · the surface is coloured by charge");
  assert.equal(added("opacity 40, resn BEN, surface"), "");
  assert.equal(added("color red, resn ALA, surface"), " · no surface there");
  surface.coloring = "atoms";
  assert.equal(added("color red, resn BEN, surface"), "");
});

test("a colour or an opacity of the ribbon says when none is there to take it; a nucleotide's is its C4''s", () => {
  const { added } = setUp();
  for (const setting of ["color red", "color chain", "opacity 40"]) {
    assert.equal(added(`${setting}, resn ALA, cartoon`), "", setting);
    assert.equal(added(`${setting}, resn BEN, cartoon`), " · no ribbon there", setting);
  }
  assert.equal(added("color red, resn DA and name C4', cartoon"), "");
  assert.equal(added("color red, resn DA and name P, cartoon"), " · no ribbon there");
});

test("a colour or an opacity of the atoms gives the counts only when none is drawn", () => {
  const { added } = setUp();
  assert.equal(added("color red, resn ALA, atoms"), " · none drawn: 7 in the ribbon");
  assert.equal(added("opacity 40, resn ALA, atoms"), " · none drawn: 7 in the ribbon");
  assert.equal(added("color red, resn ALA BEN, atoms"), "");
});

test("a colour or an opacity of all three gives the counts only when no atom, ribbon or surface is there to take it", () => {
  const { added, surface, drawSurface } = setUp();
  assert.equal(added("color red, resn ALA"), "");
  assert.equal(added("color red, resn HOH"), " · none drawn: 2 with water off");
  assert.equal(added("opacity 40, resn HOH ZN"), " · none drawn: 2 with water off, 1 with ions off");
  assert.equal(added("color red, resn HOH BEN"), "");
  drawSurface([WATER], CA);
  assert.equal(added("color red, resn HOH"), "");
  surface.coloring = "potential";
  assert.equal(added("color red, resn HOH"), " · none drawn: 2 with water off");
  assert.equal(added("opacity 40, resn HOH"), "");
});

test("no atoms, and a host that tells nothing drawn, add nothing", () => {
  const { run } = setUp();
  assert.equal(run("draw licorice, resn XYZ"), "licorice · no atoms");
  assert.equal(run("show only resn XYZ"), "show only · no atoms");
  const untold = setUp({}, undefined, false);
  for (const [line, answer] of [["show resn ALA", "show · 7 atoms"], ["draw licorice, resn HOH", "licorice · 2 atoms"],
    ["color red, all, surface", "surface colour #e0473c · 31 atoms"], ["hide cartoon", "hide cartoon · 31 atoms"],
    ["color red, all", "colour #e0473c · 31 atoms"], ["scheme chain", "scheme · chain"], ["water on", "water · on"]]) {
    assert.equal(untold.run(line), answer);
  }
});

test("show only leaves its atoms alone, what an earlier line hid of them seen, and says what show does", () => {
  const { session, run } = setUp({}, two());
  session.setVisible("two", false);
  run("hide all");
  assert.equal(run("show only resn BEN HOH"), "show only · 10 atoms · 5 in an object hidden");
  const { atoms, cartoon } = build(session.installed!, session.style, session.drawRules);
  assert.deepEqual(Array.from(session.installed!.categories).flatMap((_, i) => (atoms[i * 4 + 3] > 0 ? [i] : [])),
    [C1, C1 + 1, C1 + 2, WATER, WATER + 1]);
  assert.ok(cartoon.every((on) => on === 0));
  assert.equal(run("show only resn ALA PRO and object one"), "show only · 13 atoms · 13 in the ribbon");
  // Left alone, a residue has no ribbon: its atoms are drawn.
  assert.equal(run("show only resn ALA and object one"), "show only · 7 atoms");
});

test("style and scheme say that nothing changes when the rules over them are why", () => {
  const { run } = setUp({ representation: "licorice" });
  assert.equal(run("style ballstick"), "style · ballstick");
  run("draw spacefill, all");
  assert.equal(run("style licorice"), "style · licorice · nothing changes: rules are over it");
  // The value it had already: not another one.
  assert.equal(run("style licorice"), "style · licorice");
  // A ribbon the base brings, under the spheres, is a change.
  assert.equal(run("style cartoon"), "style · cartoon");
  assert.equal(run("scheme chain"), "scheme · chain");
  run("color red, resn BEN");
  assert.equal(run("scheme element"), "scheme · element");
  run("color red, all");
  assert.equal(run("scheme chain"), "scheme · chain · nothing changes: rules are over it");
  run("rule last off");
  assert.equal(run("scheme element"), "scheme · element");
});

test("a stick's width is a change only where a bond draws it: the ion's, alone, is not seen", () => {
  const styled = (over: Partial<Scene>, rule: string) => {
    const { run } = setUp({ representation: "licorice", showIons: true }, [{ ...sceneOf(RESIDUES), ...over }]);
    run(rule);
    return run("style ballstick");
  };
  const covered = "style · ballstick · nothing changes: rules are over it", pair = Uint32Array.of(C1 + 1, ZN);
  assert.equal(styled({}, "draw spacefill, not resn ZN"), covered);
  assert.equal(styled({}, "draw licorice, not resn ZN"), covered);
  for (const over of [{ coordination: pair }, { partial: pair }]) {
    assert.equal(styled(over, "draw licorice, not resn ZN"), "style · ballstick");
    // Its bond has no stick beside a sphere.
    assert.equal(styled(over, "draw spacefill, not resn ZN"), covered);
  }
});

test("a residue alone is drawn by its atoms, with the rules and without: style and scheme compare those", () => {
  const { run } = setUp({}, alone());
  run("scheme element");
  run("color red, all");
  assert.equal(run("scheme category"), "scheme · category · nothing changes: rules are over it");
  // Cartoon drew it as licorice already: no rule is why nothing changes.
  assert.equal(run("style licorice"), "style · licorice");
});

test("style and scheme do not lay on the rules what an object hidden does", () => {
  const { session, run } = setUp({ representation: "licorice" });
  session.setVisible("one", false);
  assert.equal(run("style ballstick"), "style · ballstick");
  assert.equal(run("scheme chain"), "scheme · chain");
});

test("water, ions and hydrogens say what the rules keep hidden, or shown", () => {
  const { run, showPartners, marked } = setUp();
  assert.equal(run("water on"), "water · on");
  assert.equal(run("water off"), "water · off");
  showPartners(marked(WATER));
  assert.equal(run("water off"), "water · off"); // a partner: no rule shows it
  showPartners(null);
  run("hide resn HOH ZN");
  assert.equal(run("water on"), "water · on · 2 hidden by rules");
  assert.equal(run("ions on"), "ions · on · 1 hidden by rules");
  assert.equal(run("water off"), "water · off");
  run("show resn HOH ZN");
  assert.equal(run("water off"), "water · off · 2 shown by rules");
  assert.equal(run("ions off"), "ions · off · 1 shown by rules");
  run("hide elem H");
  assert.equal(run("hydrogens on"), "hydrogens · on · 4 hidden by rules");
  run("show elem H");
  // The alanine's two are in its ribbon.
  assert.equal(run("hydrogens off"), "hydrogens · off · 2 shown by rules");
});

test("the hydrogens the rules show of a residue left alone, which has no ribbon to be in, are counted", () => {
  const { run } = setUp();
  run("show only resn ALA");
  run("show elem H and resn ALA");
  assert.equal(run("hydrogens off"), "hydrogens · off · 2 shown by rules");
  run("rule last off");
  // The ligand's and the water's, hidden with the rest.
  assert.equal(run("hydrogens on"), "hydrogens · on · 2 hidden by rules");
  assert.equal(run("hydrogens off"), "hydrogens · off");
});

test("water, ions and hydrogens say when the scene has none", () => {
  const { run } = setUp({}, alone());
  for (const name of ["water", "ions", "hydrogens"]) {
    for (const value of ["on", "off"]) assert.equal(run(`${name} ${value}`), `${name} · ${value} · none here`);
  }
});
