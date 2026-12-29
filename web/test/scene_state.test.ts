import assert from "node:assert/strict";
import { test } from "node:test";
import { KEPT_ATOMS, Parked } from "../src/app/parked.ts";
import { build, DEFAULT_STYLE, type Rule, type Style } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import { namesText, reevaluateRules, reevaluateSelection, restoredBounds, restoreStyling, sameStyle, type SavedRule,
  savedStyling, SceneStates, type SceneStyling } from "../src/session/scene_state.ts";
import { Session, type SessionSelection } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** An atom: its name, residue name and number, chain and category. */
type AtomSpec = [string, string, number, string, string];

/** A scene of these atoms; consecutive atoms of the same residue name, number and chain make one residue. */
function sceneOf(title: string, atoms: AtomSpec[]): Scene {
  const n = atoms.length;
  const table = (values: string[]) => [...new Set(values)];
  const atomTable = table(atoms.map((a) => a[0]));
  const residueTable = table(atoms.map((a) => a[1]));
  const chainTable = table(atoms.map((a) => a[3]));
  const residueIndex = new Uint32Array(n);
  const residues: AtomSpec[] = [];
  atoms.forEach((a, i) => {
    const last = residues[residues.length - 1];
    if (!last || last[1] !== a[1] || last[2] !== a[2] || last[3] !== a[3]) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title, atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((_, i) => [i * 1.5, 0, 0])),
    elements: new Uint8Array(atoms.map((a) => (a[0].startsWith("O") ? 8 : a[0].startsWith("N") ? 7 : 6))),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r[1]))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r[3]))),
    residueNumbers: new Int32Array(residues.map((r) => r[2])),
  };
}

/** A protein of two residues and a water. */
const first = () => sceneOf("first", [
  ["N", "ALA", 1, "A", "protein"], ["CA", "ALA", 1, "A", "protein"], ["C", "ALA", 1, "A", "protein"],
  ["N", "GLY", 2, "A", "protein"], ["CA", "GLY", 2, "A", "protein"],
  ["O", "HOH", 3, "", "water"],
]);

/** Another scene: a water first, then three residues of chain B. */
const second = () => sceneOf("second", [
  ["O", "HOH", 1, "", "water"],
  ["N", "SER", 5, "B", "protein"], ["CA", "SER", 5, "B", "protein"],
  ["N", "LYS", 6, "B", "protein"], ["CA", "LYS", 6, "B", "protein"],
  ["CA", "ALA", 7, "B", "protein"],
]);

const bits = (mask: Uint8Array) => Array.from(mask);

const LICORICE: Style = { ...DEFAULT_STYLE, representation: "licorice" };

test("savedStyling keeps the very style, the rules' settings and texts (no masks), the selection's text and the plane", () => {
  const scene = first();
  const session = new Session(LICORICE, "studio");
  session.install(scene);
  session.addRule({ kind: "color", value: [255, 0, 0] }, "water", selectAtoms(scene, "water"));
  session.addRule({ kind: "show", value: false }, "resi 2", selectAtoms(scene, "resi 2"));
  const selection: SessionSelection = { scene, mask: selectAtoms(scene, "name CA"), atoms: 2, residues: 2,
    text: "name CA" };
  session.setSelection(selection);
  const saved = savedStyling(session, 4.5);
  assert.equal(saved.style, LICORICE);
  assert.deepEqual(saved.rules, [
    { kind: "color", value: [255, 0, 0], text: "water" },
    { kind: "show", value: false, text: "resi 2" },
  ]);
  for (const rule of saved.rules) assert.ok(!("mask" in rule), "a saved rule keeps no mask");
  assert.equal(saved.selection, "name CA");
  assert.equal(saved.front, 4.5);
  session.clearSelection();
  assert.equal(savedStyling(session, null).selection, null);
  assert.equal(savedStyling(session, null).front, null);
});

test("a scene opened for the first time starts from the style given, with no rules, no selection and no plane", () => {
  const states = new SceneStates();
  assert.equal(states.saved("trypsin"), undefined);
  const style = { ...DEFAULT_STYLE };
  const restored = restoreStyling(states.saved("trypsin"), first(), style);
  assert.equal(restored.style, style);
  assert.deepEqual(restored.rules, []);
  assert.equal(restored.selection, null);
  assert.equal(restored.front, null);
});

test("a scene opened again gets back its style and plane, its rules and selection evaluated on the scene now", () => {
  const rules: SavedRule[] = [
    { kind: "representation", value: "ballstick", text: "resn ALA" },
    { kind: "show", value: false, text: "water" },
  ];
  const states = new SceneStates();
  states.save("trypsin", { style: LICORICE, rules, selection: "name CA", sets: [], front: -2 });
  const now = second(); // the scene as installed now: other atoms, so other masks
  const restored = restoreStyling(states.saved("trypsin"), now, { ...DEFAULT_STYLE });
  assert.equal(restored.style, LICORICE);
  assert.equal(restored.front, -2);
  assert.equal(restored.rules.length, 2);
  assert.deepEqual(restored.rules.map((r) => [r.kind, r.value, r.text]),
    [["representation", "ballstick", "resn ALA"], ["show", false, "water"]]);
  assert.deepEqual(bits(restored.rules[0].mask), [0, 0, 0, 0, 0, 1]);
  assert.deepEqual(bits(restored.rules[1].mask), [1, 0, 0, 0, 0, 0]);
  const selection = restored.selection!;
  assert.equal(selection.scene, now);
  assert.equal(selection.text, "name CA");
  assert.deepEqual(bits(selection.mask), [0, 0, 1, 0, 1, 1]);
  assert.equal(selection.atoms, 3);
  assert.equal(selection.residues, 3);
});

test("rules re-evaluated from full rules (a pose change) get masks on the scene now", () => {
  const before = first();
  const held: Rule[] = [{ kind: "color", value: [0, 0, 255], text: "name CA", mask: selectAtoms(before, "name CA") }];
  const now = second();
  const rules = reevaluateRules(held, now);
  assert.deepEqual(rules.map((r) => [r.kind, r.value, r.text]), [["color", [0, 0, 255], "name CA"]]);
  assert.deepEqual(bits(rules[0].mask), [0, 0, 1, 0, 1, 1]);
});

test("an off rule is saved off, restored off and re-evaluated off (a scene left and opened again, a pose change)", () => {
  const scene = first();
  const session = new Session(LICORICE, "studio");
  session.install(scene);
  session.addRule({ kind: "show", value: false }, "water", selectAtoms(scene, "water"));
  session.addRule({ kind: "color", value: [0, 0, 255] }, "name CA", selectAtoms(scene, "name CA"));
  session.setRuleOff(0, true);
  const saved = savedStyling(session, null);
  assert.deepEqual(saved.rules, [
    { kind: "show", value: false, text: "water", off: true },
    { kind: "color", value: [0, 0, 255], text: "name CA" },
  ]);
  assert.equal("off" in saved.rules[1], false);
  const now = second();
  const restored = restoreStyling(saved, now, { ...DEFAULT_STYLE });
  assert.deepEqual(restored.rules.map((r) => [r.text, r.off]), [["water", true], ["name CA", undefined]]);
  assert.deepEqual(bits(restored.rules[0].mask), [1, 0, 0, 0, 0, 0]);
  // A pose change re-evaluates the rules held, off ones off.
  const again = reevaluateRules(session.rules, now);
  assert.deepEqual(again.map((r) => [r.text, r.off, bits(r.mask)]),
    [["water", true, [1, 0, 0, 0, 0, 0]], ["name CA", undefined, [0, 0, 1, 0, 1, 1]]]);
  // The off rule frames nothing away: the bounds are those of the rules on alone.
  assert.deepEqual(restoredBounds(now, DEFAULT_STYLE, again, now.header.bounds),
    build(now, DEFAULT_STYLE, [again[1]]).bounds);
});

test("a colour or scheme rule's part is saved, restored and re-evaluated with it; a rule without one has none", () => {
  const scene = first();
  const session = new Session(LICORICE, "studio");
  session.install(scene);
  session.addRule({ kind: "color", value: [255, 0, 255], part: "cartoon" }, "protein", selectAtoms(scene, "protein"));
  session.addRule({ kind: "scheme", value: "chain", part: "surface" }, "name CA", selectAtoms(scene, "name CA"));
  session.addRule({ kind: "color", value: [0, 0, 255] }, "water", selectAtoms(scene, "water"));
  session.setRuleOff(1, true);
  const saved = savedStyling(session, null);
  assert.deepEqual(saved.rules, [
    { kind: "color", value: [255, 0, 255], part: "cartoon", text: "protein" },
    { kind: "scheme", value: "chain", part: "surface", text: "name CA", off: true },
    { kind: "color", value: [0, 0, 255], text: "water" },
  ]);
  assert.equal("part" in saved.rules[2], false);
  const now = second();
  const restored = restoreStyling(saved, now, { ...DEFAULT_STYLE });
  assert.deepEqual(restored.rules.map((r) => [r.text, "part" in r ? r.part : null, r.off === true]),
    [["protein", "cartoon", false], ["name CA", "surface", true], ["water", null, false]]);
  // A pose change re-evaluates the rules held, each keeping its part.
  const again = reevaluateRules(session.rules, now);
  assert.deepEqual(again.map((r) => ({ ...r, mask: bits(r.mask) })), [
    { kind: "color", value: [255, 0, 255], part: "cartoon", text: "protein", mask: [0, 1, 1, 1, 1, 1] },
    { kind: "scheme", value: "chain", part: "surface", text: "name CA", off: true, mask: [0, 0, 1, 0, 1, 1] },
    { kind: "color", value: [0, 0, 255], text: "water", mask: [1, 0, 0, 0, 0, 0] },
  ]);
});

test("a rule or a selection whose text no longer evaluates is dropped without an error", () => {
  const scene = second();
  assert.throws(() => selectAtoms(scene, "selected")); // no saved selection to stand for
  const kept: SavedRule = { kind: "show", value: false, text: "water" };
  const gone: SavedRule = { kind: "color", value: [0, 255, 0], text: "selected" };
  const rules = reevaluateRules([gone, kept], scene);
  assert.deepEqual(rules.map((r) => r.text), ["water"]);
  assert.equal(reevaluateSelection("selected", scene), null);
  assert.equal(reevaluateSelection(null, scene), null);
  const saved: SceneStyling = { style: LICORICE, rules: [gone], selection: "selected", sets: [], front: null };
  const restored = restoreStyling(saved, scene, { ...DEFAULT_STYLE });
  assert.deepEqual(restored.rules, []);
  assert.equal(restored.selection, null);
  assert.equal(restored.style, LICORICE);
});

test("a selection of no atoms on the scene now is kept, with its text", () => {
  const selection = reevaluateSelection("resn XYZ", first())!;
  assert.equal(selection.text, "resn XYZ");
  assert.equal(selection.atoms, 0);
  assert.equal(selection.residues, 0);
});

test("a scene restored with a visibility rule is framed on the small part it leaves drawn", () => {
  const scene = first();
  const base = build(scene, DEFAULT_STYLE).bounds;
  // Hide all but residue 1 (atoms 0 to 2, x from 0 to 3 Å); residue 2 reaches 6 Å, the water is hidden anyway.
  const saved: SceneStyling = { style: DEFAULT_STYLE, rules: [{ kind: "show", value: false, text: "resi 2" }],
    selection: null, sets: [], front: null };
  const restored = restoreStyling(saved, scene, { ...DEFAULT_STYLE });
  const bounds = restoredBounds(scene, restored.style, restored.rules, base);
  assert.notEqual(bounds, base);
  assert.ok(bounds[1][0] < base[1][0] - 2, `framed to x ${bounds[1][0]}, the whole to ${base[1][0]}`);
  assert.ok(bounds[1][0] < 6, "residue 2 is not framed");
  assert.ok(bounds[0][0] <= 0 && bounds[1][0] >= 3, "residue 1 is framed");
  // With no rules, the bounds given (the base style's build) are framed, as they are.
  assert.equal(restoredBounds(scene, DEFAULT_STYLE, [], base), base);
});

test("each scene keeps its own styling; saving again replaces it", () => {
  const states = new SceneStates();
  const a: SceneStyling = { style: LICORICE, rules: [], selection: "protein", sets: [], front: 3 };
  const b: SceneStyling = { style: { ...DEFAULT_STYLE }, rules: [], selection: null, sets: [], front: null };
  states.save("trypsin", a);
  states.save("haemoglobin", b);
  assert.equal(states.saved("trypsin"), a);
  assert.equal(states.saved("haemoglobin"), b);
  const c: SceneStyling = { ...a, front: null };
  states.save("trypsin", c);
  assert.equal(states.saved("trypsin"), c);
  states.forget("trypsin"); // started anew
  assert.deepEqual([states.saved("trypsin"), states.saved("haemoglobin")], [undefined, b]);
});

test("a scene's objects are said by their names, past three the others counted", () => {
  const said = (...names: string[]) => namesText(names.map((name) => ({ name })));
  assert.deepEqual([said("mio"), said("mio", "4G73"), said("a", "b", "c"), said("a", "b", "c", "d"), said("a", "b", "c", "d", "e")],
    ["mio", "mio + 4G73", "a + b + c", "a + b + c + 1 more", "a + b + c + 2 more"]);
});

test("sameStyle compares every value of two base styles", () => {
  assert.ok(sameStyle({ ...DEFAULT_STYLE }, { ...DEFAULT_STYLE }));
  assert.ok(!sameStyle(DEFAULT_STYLE, LICORICE));
  assert.ok(!sameStyle(DEFAULT_STYLE, { ...DEFAULT_STYLE, showWater: true }));
  assert.ok(!sameStyle(DEFAULT_STYLE, { ...DEFAULT_STYLE, thickness: 2 }));
  assert.ok(sameStyle({ ...DEFAULT_STYLE, thickness: 1.5 }, { ...DEFAULT_STYLE, thickness: 1.5 }));
});

test("install with a selection sets it on the scene, with an empty history", () => {
  const scene = first();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(scene);
  session.setSelection({ scene, mask: selectAtoms(scene, "water"), atoms: 1, residues: 1, text: "water" });
  const next = second();
  const selection = reevaluateSelection("protein", next)!;
  session.install(next, [], undefined, selection);
  assert.equal(session.selection, selection);
  assert.deepEqual(session.history, []);
});

test("the sets are saved as names and texts, and restored in order by their texts on the scene now", () => {
  const before = first();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(before);
  const on = (text: string): SessionSelection => {
    const mask = selectAtoms(before, text);
    const atoms = bits(mask).filter((v) => v).length;
    return { scene: before, mask, atoms, residues: 1, text };
  };
  session.defineSet("cas", on("name CA"));
  session.defineSet("Gly", on("resn GLY"));
  session.defineSet("wet", on("water"));
  const saved = savedStyling(session, null);
  assert.deepEqual(saved.sets, [
    { name: "cas", text: "name CA" }, { name: "Gly", text: "resn GLY" }, { name: "wet", text: "water" },
  ]);
  const now = second(); // no glycine: that set selects no atoms there, and is dropped
  const restored = restoreStyling({ ...saved, sets: [...saved.sets, { name: "bad", text: "resn )" }] }, now,
    { ...DEFAULT_STYLE });
  assert.deepEqual(restored.sets.map((s) => [s.name, s.text, bits(s.mask), s.atoms, s.scene === now]), [
    ["cas", "name CA", [0, 0, 1, 0, 1, 1], 3, true],
    ["wet", "water", [1, 0, 0, 0, 0, 0], 1, true],
  ]);
  // A scene opened for the first time has none.
  assert.deepEqual(restoreStyling(undefined, now, { ...DEFAULT_STYLE }).sets, []);
});

/** The scenes left over a view that is a name and a number of atoms: `leave` it, `back` what each kept says again. */
function parkedView() {
  const said: string[] = [], shown = { name: "", atoms: 0, whole: true };
  const part = (what: string) => ({ keep: () => {
    const { name } = shown;
    return () => { said.push(`${what} of ${name}`); };
  } });
  const parked = new Parked({ parts: () => [part("first"), part("second")], whole: () => shown.whole,
    objects: () => [{ name: shown.name, origin: { kind: "entry", entry: shown.name } }], atoms: () => shown.atoms,
    styling: (key) => ({ front: shown.atoms, look: key }) as unknown as SceneStyling });
  const leave = (name: string, atoms: number, whole = true) => {
    Object.assign(shown, { name, atoms, whole });
    parked.leave(name);
  };
  return { parked, said, leave, kept: (...names: string[]) => names.filter((name) => parked.objects(name)) };
}

test("together the scenes kept whole hold KEPT_ATOMS at most: those left longest ago are let go, their styling kept", () => {
  const { parked, said, leave, kept } = parkedView();
  assert.equal(KEPT_ATOMS, 10_000_000);
  leave("a", 4_000_000);
  leave("b", 4_000_000);
  leave("c", 2_000_000);
  assert.deepEqual(kept("a", "b", "c"), ["a", "b", "c"]); // as many as are held
  parked.take("a")();
  assert.deepEqual(said, ["first of a", "second of a"]); // in their order
  leave("a", 4_000_000); // left again: `b` is now the oldest
  leave("d", 1);
  assert.deepEqual(kept("a", "b", "c", "d"), ["a", "c", "d"]);
  // One that is too many alone keeps its styling, and the others stay.
  leave("huge", KEPT_ATOMS + 1);
  assert.deepEqual(kept("a", "c", "d", "huge"), ["a", "c", "d"]);
  for (const name of ["b", "huge"]) {
    assert.throws(() => parked.take(name), /is not kept/);
    const { styling, letGo } = parked.reopen(name, false);
    assert.deepEqual([styling !== undefined, letGo], [true, true]);
    assert.equal(parked.reopen(name, false).letGo, false);
  }
});

test("a scene that is not whole keeps its styling; started anew, nothing", () => {
  const { parked, leave, kept } = parkedView();
  leave("OR", 10, false);
  assert.deepEqual([kept("OR"), parked.reopen("OR", false).letGo], [[], false]);
  assert.ok(parked.reopen("OR", false).styling);
  leave("a", 10);
  assert.deepEqual(parked.reopen("a", true), { styling: undefined, letGo: false });
  assert.deepEqual(kept("a"), []);
  assert.equal(parked.reopen("a", false).styling, undefined);
});
