// What the list of actions knows of the view (app/facts.ts), over a real session and stand-ins for the rest of what holds
// it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFacts, type FactsView } from "../src/app/facts.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import { SURFACE } from "../src/core/surface.ts";
import type { Cell } from "../src/core/wrap.ts";
import { type Need, NEEDS, type State } from "../src/session/actions.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** One atom per residue, of these categories, the last one a hydrogen. */
function sample(...kinds: string[]): Scene {
  const n = kinds.length;
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: n,
      bounds: [[0, 0, 0], [n, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: ["X"], residues: ["XXX"], chains: ["A"] }, arrays: {} },
    positions: Float32Array.from({ length: 3 * n }, (_, i) => (i % 3 ? 0 : i)),
    elements: Uint8Array.from(kinds, (_, i) => (i === n - 1 ? 1 : 6)),
    categories: Uint8Array.from(kinds, (kind) => CATEGORIES.indexOf(kind)), radii: new Float32Array(n).fill(1.5),
    residueIndex: Uint32Array.from(kinds, (_, i) => i), bonds: new Uint32Array(0), atomNames: new Uint16Array(n),
    residueNames: new Uint16Array(n), residueChains: new Uint16Array(n),
    residueNumbers: Int32Array.from(kinds, (_, i) => i + 1),
  };
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** The facts of a view with nothing open, whose parts are then changed in `view`; `select` selects in its session. */
function setUp() {
  const session = new Session({ ...DEFAULT_STYLE, showWater: true, showIons: true, showHydrogens: true }, "studio");
  const view: Writable<FactsView> = { session, playback: { trajectory: null }, poses: { browser: null },
    analysis: { align: { alignment: null, centring: null }, ownAtoms: () => null, wrap: { wrapping: () => null },
      box: { there: false, on: false }, interactions: { following: false }, overlaps: { on: false } },
    surface: { used: [] }, labels: { labels: [] }, history: { undoSteps: [], redoSteps: [] }, camera: { front: null },
    marks: false, level: "auto", sequence: false, page: { left: false, right: false, console: false, clear: false } };
  const facts = createFacts(() => view);
  const mask = (text: string) => selectAtoms(session.installed!, text);
  const select = (text: string) => {
    const scene = session.installed!;
    session.setSelection({ scene, mask: mask(text), ...selectionSummary(scene, mask(text)), text });
  };
  const has = (...needs: Need[]) => needs.map((need) => facts.has(need));
  const on = (...states: State[]) => states.map((state) => facts.on(state));
  return { session, view, facts, mask, select, has, on };
}

const FIT = {} as NonNullable<FactsView["analysis"]["align"]["alignment"]>;
const CENTRING = {} as NonNullable<FactsView["analysis"]["align"]["centring"]>;

/** A trajectory whose frame k has cells[k], frame `shown` shown. */
const run = (cells: readonly (Cell | null)[] = [null], shown = 0) => ({ shown, stream: { cell: (k: number) => cells[k] } });

test("with nothing open there is nothing to act on, nor too much of it, nor a fit to stop first", () => {
  const { facts } = setUp();
  assert.deepEqual((Object.keys(NEEDS) as Need[]).filter((need) => facts.has(need)), ["small", "unfitted", "unfittedOff"]);
});

test("the scene, and the kinds of atoms it has", () => {
  const { session, has } = setUp();
  session.install(sample("protein", "water"));
  assert.deepEqual(has("scene", "protein", "ligand", "water", "ion", "lipid"), [true, true, false, true, false, false]);
  session.install(sample("ligand", "ion", "lipid"));
  assert.deepEqual(has("scene", "protein", "ligand", "water", "ion", "lipid"), [true, false, true, false, true, true]);
});

test("a selection is one of some atom, on the scene shown; an earlier one, one that `select back` finds", () => {
  const { session, view, select, has } = setUp();
  session.install(sample("protein", "water"));
  assert.deepEqual(has("selection", "earlier"), [false, false]);
  select("protein");
  assert.deepEqual(has("selection", "earlier"), [true, true]); // back to none selected
  select("lipid");
  assert.deepEqual(has("selection", "earlier"), [false, true]);
  select("water");
  assert.deepEqual(has("selection", "earlier"), [true, false]); // back to one of no atoms
  // One of a scene no longer shown is none.
  const { selection, history, style, rules, objects } = session;
  view.session = { installed: sample("protein"), objects, selection, history, style, rules };
  assert.deepEqual(has("selection"), [false]);
});

test("a fit wants 3 atoms selected of the trajectory's own block, wherever it is", () => {
  const { session, view, select, has } = setUp();
  session.install(sample("water", "water", "water", "protein", "protein", "protein", "protein", "ligand"));
  select("all");
  assert.deepEqual(has("fit"), [false]); // no trajectory
  view.analysis = { ...view.analysis, ownAtoms: () => ({ start: 3, atoms: 4 }) };
  for (const [text, takes] of [["all", true], ["protein", true], ["index 3-5", true], ["index 2-4", false],
    ["index 5-7", false], ["index 3", false], ["water", false], ["lipid", false]] as const) {
    select(text);
    assert.deepEqual(has("fit"), [takes], text);
  }
  session.clearSelection();
  assert.deepEqual(has("fit"), [false]);
});

test("a cell with images is told apart from one to draw: the frame shown's", () => {
  const { view, has } = setUp();
  view.analysis = { ...view.analysis, box: { there: true, on: false } };
  const cells: Cell[] = [[80, 80, 80, 90, 90, 90], [80, 80, 80, 90, 90, 0]]; // the second, flat
  for (const [shown, periodic] of [[0, true], [1, false]] as const) {
    view.playback = { trajectory: run(cells, shown) };
    assert.deepEqual(has("cell", "periodic"), [true, periodic]);
  }
  view.playback = { trajectory: run([null]) };
  assert.deepEqual(has("periodic"), [false]);
});

test("the pose shown can be kept while no object holds it, nor has the name it would take", () => {
  const { session, view, has } = setUp();
  const docking = sample("ligand", "ligand");
  session.install(docking, [], [{ name: "dock", kind: "poses", scene: docking }]);
  assert.deepEqual(has("poses", "unkept"), [false, false]);
  view.poses = { browser: { name: "dock", shown: 0 } };
  assert.deepEqual(has("poses", "unkept"), [true, true]);
  session.add({ name: "best", kind: "pose", scene: sample("ligand"),
    origin: { kind: "pose", docking: "dock", pose: 0, colour: "#238c8c" } });
  assert.deepEqual(has("poses", "unkept"), [true, false]);
  view.poses = { browser: { name: "dock", shown: 1 } };
  assert.deepEqual(has("unkept"), [true]);
  session.add({ name: "dock-2", kind: "structure", scene: sample("protein") });
  assert.deepEqual(has("unkept"), [false]);
});

test("a surface takes so much protein and no more, whatever else there is", () => {
  const { session, has } = setUp();
  const scene = sample(...Array<string>(SURFACE.maxAtoms + 1).fill("protein"));
  session.install(scene);
  assert.deepEqual(has("protein", "small"), [true, false]);
  scene.categories[0] = CATEGORIES.indexOf("water");
  assert.deepEqual(has("protein", "small"), [true, true]);
});

test("a trajectory, the steps of an optimization, the box, the poses, a surface, the steps to undo", () => {
  const { view, has } = setUp();
  view.playback = { trajectory: run() };
  assert.deepEqual(has("trajectory", "run"), [true, true]);
  view.playback = { trajectory: { ...run(), energies: [-76] } };
  assert.deepEqual(has("trajectory", "run"), [true, false]);
  view.analysis = { ...view.analysis, box: { there: true, on: false } };
  view.poses = { browser: { name: "dock", shown: 0 } };
  view.surface = { used: [new Uint8Array(1)] };
  const step = {} as FactsView["history"]["undoSteps"][number];
  view.history = { undoSteps: [step], redoSteps: [] };
  assert.deepEqual(has("cell", "poses", "surface", "undo", "redo"), [true, true, true, true, false]);
  view.history = { undoSteps: [], redoSteps: [step] };
  assert.deepEqual(has("undo", "redo"), [false, true]);
});

test("a fit is to be stopped first only where `wrap` would change something", () => {
  const { view, has } = setUp();
  const wrapping = () => () => null;
  for (const align of [{ alignment: FIT, centring: null }, { alignment: null, centring: CENTRING }]) {
    view.analysis = { ...view.analysis, align, wrap: { wrapping: () => null } };
    assert.deepEqual(has("unfitted", "unfittedOff"), [false, true]);
    view.analysis = { ...view.analysis, wrap: { wrapping } };
    assert.deepEqual(has("unfitted", "unfittedOff"), [true, false]);
  }
  view.analysis = { ...view.analysis, align: { alignment: null, centring: null } };
  assert.deepEqual(has("unfitted", "unfittedOff"), [true, true]);
});

test("the water, the ions and the hydrogens are as the base has them, and mixed while a rule touches them", () => {
  const { session, mask, on } = setUp();
  session.install(sample("protein", "water", "ion", "protein"));
  const kinds = () => on("water", "ions", "hydrogens");
  assert.deepEqual(kinds(), [true, true, true]);
  session.addRule({ kind: "show", value: false }, "water", mask("water"));
  assert.deepEqual(kinds(), ["mixed", true, true]);
  session.setRuleOff(0, true);
  assert.deepEqual(kinds(), [true, true, true]);
  session.addRule({ kind: "show", value: true }, "all", mask("all")); // shown by a rule: not the base's to say
  assert.deepEqual(kinds(), ["mixed", "mixed", "mixed"]);
  session.resetRules();
  session.setStyle({ ...session.style, showIons: false, showHydrogens: false });
  assert.deepEqual(kinds(), [true, false, false]);
});

test("what else is on, each from what holds it, read again each time", () => {
  const { view, on } = setUp();
  const states = ["marks", "box", "clip", "interactions", "overlaps", "surface", "labels", "aligned", "centred",
    "whole", "left", "right", "console", "clear"] as const;
  assert.deepEqual(on(...states), states.map(() => false));
  const { analysis, page } = view;
  const changes: Record<(typeof states)[number], Partial<FactsView>> = {
    marks: { marks: true }, clip: { camera: { front: 0 } }, surface: { surface: { used: [new Uint8Array(1)] } },
    labels: { labels: { labels: [{ anchor: 0, text: "XXX 1" }] } },
    box: { analysis: { ...analysis, box: { there: true, on: true } } },
    interactions: { analysis: { ...analysis, interactions: { following: true } } },
    overlaps: { analysis: { ...analysis, overlaps: { on: true } } },
    aligned: { analysis: { ...analysis, align: { alignment: FIT, centring: null } } },
    centred: { analysis: { ...analysis, align: { alignment: null, centring: CENTRING } } },
    whole: { analysis: { ...analysis, wrap: { wrapping: () => () => null } } },
    left: { page: { ...page, left: true } }, right: { page: { ...page, right: true } },
    console: { page: { ...page, console: true } }, clear: { page: { ...page, clear: true } },
  };
  for (const state of states) {
    const before = { ...view };
    Object.assign(view, changes[state]);
    assert.deepEqual(states.filter((s) => on(s)[0]), [state]);
    Object.assign(view, before);
  }
  assert.deepEqual(on("level auto", "level residue"), [true, false]);
  view.level = "residue";
  assert.deepEqual(on("level auto", "level residue"), [false, true]);
});
