// Atoms moved to an object of their own (Session.move, session/moving.ts): no atom nor residue of the composition
// changes its index, only their owners; what keeps atoms keeps the very ones; the texts say the new object too.
import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScenes, nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE, type RuleSetting } from "../src/core/palette.ts";
import { atomInfo, type Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import type { SurfaceMesh } from "../src/core/surface.ts";
import type { InteractionsPayload } from "../src/net/api.ts";
import { Commands } from "../src/session/commands.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { kindRefusal, moveRefusal, noAtomsRefusal, residueRefusal, wholeRefusal } from "../src/session/moving.ts";
import type { MadeFrom } from "../src/session/origin.ts";
import { type ObjectPart, Session, type SessionEvent } from "../src/session/session.ts";
import { registerSurfaceCommands } from "../src/session/surface_commands.ts";

const CATEGORIES = ["protein", "ligand", "water"];

/** A residue: its name, number, atom count, category and chain. */
type Residue = [name: string, number: number, atoms: number, category: string, chain?: string];

/** A structure of these residues, its atoms along x from `x`, with these bonds, and that periodic cell. */
function structure(title: string, residues: Residue[], bonds: number[][], x = 0, box: number[] | null = null): Scene {
  const n = residues.reduce((sum, r) => sum + r[2], 0), m = residues.length;
  const names = { atoms: ["N", "CA", "C"], residues: [...new Set(residues.map((r) => r[0]))], chains: ["A", "B"] };
  const residueIndex = new Uint32Array(n), categories = new Uint8Array(n), atomNames = new Uint16Array(n);
  let i = 0;
  residues.forEach(([, , count, category], r) => {
    for (let k = 0; k < count; k++, i++) {
      residueIndex[i] = r;
      categories[i] = CATEGORIES.indexOf(category);
      atomNames[i] = k % 3;
    }
  });
  return {
    header: { format: "vitrall-scene", version: 2, title, atoms: n, bonds: bonds.length, residues: m,
      bounds: [[x, 0, 0], [x + n - 1, 2, 2]], box, categories: CATEGORIES, names, arrays: {} },
    positions: Float32Array.from({ length: n * 3 }, (_, k) => (k % 3 === 0 ? x + k / 3 : (k % 3) * 0.5)),
    elements: Uint8Array.from({ length: n }, (_, k) => 6 + (k % 3)),
    categories, radii: new Float32Array(n).fill(1.7), residueIndex, bonds: Uint32Array.from(bonds.flat()), atomNames,
    residueNames: Uint16Array.from(residues, (r) => names.residues.indexOf(r[0])),
    residueChains: Uint16Array.from(residues, (r) => (r[4] === "B" ? 1 : 0)),
    residueNumbers: Int32Array.from(residues, (r) => r[1]),
  };
}

/** tryp: SER 195 (0-2), GLY 196 (3-4), BEN 1 (5-7, bonded to GLY), HOH 2 (8), HOH 3 (9); a periodic cell. */
const trypsin = () => structure("trypsin", [["SER", 195, 3, "protein"], ["GLY", 196, 2, "protein"],
  ["BEN", 1, 3, "ligand"], ["HOH", 2, 1, "water"], ["HOH", 3, 1, "water"]],
[[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7]], 0, [30, 30, 30, 90, 90, 90]);
/** cage: TRP 6 (2 atoms, chain B), HOH 7. */
const cage = () => structure("cage", [["TRP", 6, 2, "protein", "B"], ["HOH", 7, 1, "water", "B"]], [[0, 1]], 100);

const EVENTS: SessionEvent[] = ["objects", "scene", "style", "look", "rules", "selection", "pick", "sets"];
const EMITTED = ["objects", "scene", "pick", "selection", "rules", "sets"];

/** A session with these parts open, logging its events and each rewrite given to onRename ('rename'). */
function opened(...parts: ObjectPart[]): { session: Session; log: string[] } {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(composeScenes(parts.map(({ name, scene }) => ({ name, scene }))), [], parts);
  const log: string[] = [];
  for (const event of EVENTS) session.on(event, () => log.push(event));
  session.onRename(() => log.push("rename"));
  return { session, log };
}

const part = (name: string, scene: Scene, kind = "structure"): ObjectPart => ({ name, kind, scene });
const both = () => opened(part("tryp", trypsin()), part("cage", cage()));

/** What `text` selected among the objects open: the selection's text and the objects then. */
const made = (session: Session, text: string): MadeFrom =>
  ({ text, before: session.objects.map(({ id, name }) => ({ id, name })), context: [] });
const mask = (session: Session, text: string) => selectAtoms(session.installed!, text);
const names = (session: Session) => session.objects.map((o) => o.name);

/** Each atom of the scene: its chain, residue, number, name, element, residue index and position. */
const atoms = (scene: Scene) => Array.from({ length: scene.header.atoms }, (_, i) => [
  ...Object.values(atomInfo(scene, i)), scene.elements[i], scene.residueIndex[i],
  ...scene.positions.subarray(i * 3, i * 3 + 3)]);
/** The scene's bonds, each as 'i-j', sorted. */
const bonds = (scene: Scene) => Array.from({ length: scene.header.bonds },
  (_, b) => [scene.bonds[b * 2], scene.bonds[b * 2 + 1]].sort((p, q) => p - q).join("-")).sort();
const blocks = (scene: Scene) => scene.header.blocks!.map((b) => ({ ...b }));
const firstIn = (session: Session, name: string) => {
  const f = session.objects.find((o) => o.name === name)!.firstIn!;
  return [Array.from(f.ids), Array.from(f.indices), Array.from(f.residues.ids), Array.from(f.residues.indices)];
};

const color: RuleSetting = { kind: "color", value: [1, 2, 3] };

function select(session: Session, text: string): void {
  const scene = session.installed!, picked = mask(session, text);
  session.setSelection({ scene, mask: picked, ...selectionSummary(scene, picked), text });
}

// The questions, alone.

test("noAtomsRefusal, kindRefusal: a selection of no atoms; a docking's or a trajectory's atoms, no other kind", () => {
  assert.equal(noAtomsRefusal("resn XYZ"), "'resn XYZ' selects no atoms");
  assert.equal(kindRefusal({ name: "dock", kind: "poses" }),
    "'dock' is a docking: the next pose would bring its atoms back; copy them, without ', move'");
  assert.equal(kindRefusal({ name: "md", kind: "trajectory" }),
    "'md' is a trajectory: the next frame would bring its atoms back; copy them, without ', move'");
  for (const kind of ["structure", "pose", "orbital"]) assert.equal(kindRefusal({ name: "x", kind }), null);
  // Told by the scene's header too: a scene installed without parts is of kind 'structure'.
  const headed = (extra: object): Scene => {
    const scene = trypsin();
    Object.assign(scene.header, extra);
    return scene;
  };
  const trajectory = headed({ trajectory: { frames: 2, time: 0 } });
  const poses = headed({ poses: { count: 2, receptor: true } });
  const pose = headed({ pose: { index: 0, title: "p", score: null, properties: {} } });
  assert.match(kindRefusal({ name: "md", kind: "structure", scene: trajectory })!, /^'md' is a trajectory: the next frame/);
  assert.match(kindRefusal({ name: "d", kind: "structure", scene: poses })!, /^'d' is a docking: the next pose/);
  assert.match(kindRefusal({ name: "d", kind: "structure", scene: pose })!, /^'d' is a docking: the next pose/);
  // A pose kept is its own: no pose replaces it.
  assert.equal(kindRefusal({ name: "p", kind: "pose", scene: pose }), null);
  assert.equal(kindRefusal({ name: "t", kind: "structure", scene: trypsin() }), null);
});

test("wholeRefusal: every atom of an object taken; some left, none", () => {
  const tryp = { name: "tryp", scene: trypsin() };
  assert.equal(wholeRefusal(tryp, 10, "lig"),
    "nothing would be left of 'tryp': to give it another name, rename tryp, lig");
  assert.equal(wholeRefusal(tryp, 9, "lig"), null);
});

test("residueRefusal: the first residue the mask takes part of, with its chain; whole residues, none", () => {
  const scene = composeScenes([{ name: "tryp", scene: trypsin() }, { name: "cage", scene: cage() }]);
  const bits = (...on: number[]) => Uint8Array.from({ length: 13 }, (_, i) => (on.includes(i) ? 1 : 0));
  assert.equal(residueRefusal(scene, bits(1, 2, 3), "index 1-3"),
    "'index 1-3' takes part of A:SER 195: move whole residues (byres index 1-3)");
  assert.equal(residueRefusal(scene, bits(5, 6, 7, 10), "x"), "'x' takes part of B:TRP 6: move whole residues (byres x)");
  assert.equal(residueRefusal(scene, bits(0, 1, 2, 8, 12), "x"), null);
  const lone = structure("t", [["HOH", 1, 2, "water", ""]], []);
  lone.header.names.chains = [""];
  assert.equal(residueRefusal(lone, Uint8Array.of(1, 0), "x"), "'x' takes part of HOH 1: move whole residues (byres x)");
});

test("moveRefusal: no atom first, then a docking's or trajectory's, then every atom of an object, then part of a residue", () => {
  const { session } = opened(part("tryp", trypsin()), part("dock", cage(), "poses"));
  const scene = session.installed!, objects = session.objects;
  const bits = (...on: number[]) => Uint8Array.from({ length: 13 }, (_, i) => (on.includes(i) ? 1 : 0));
  assert.equal(moveRefusal(objects, [0, 0], scene, bits(), "none", "x"), "'none' selects no atoms");
  const all = bits(...Array(13).keys());
  assert.match(moveRefusal(objects, [10, 3], scene, all, "all", "x")!, /^'dock' is a docking/);
  assert.match(moveRefusal(objects, [10, 0], scene, all, "all", "x")!, /^nothing would be left of 'tryp'/);
  assert.match(moveRefusal(objects, [2, 0], scene, bits(2, 3), "index 2 3", "x")!, /takes part of A:SER 195/);
  assert.equal(moveRefusal(objects, [3, 0], scene, bits(5, 6, 7), "resn BEN", "x"), null);
});

// Session.move.

test("a ligand moved: every index, block and residue kept, its owners its own, the bonds across the cut gone", () => {
  const { session, log } = both();
  const before = session.installed!, [tryp, cage] = session.objects, objects = session.objects;
  const moved = session.move("lig", mask(session, "resn BEN"), made(session, "resn BEN"));
  assert.deepEqual(moved, { atoms: 3, from: ["tryp"] });
  assert.deepEqual(log, ["rename", ...EMITTED]);
  const scene = session.installed!;
  assert.notEqual(scene, before);
  assert.deepEqual(atoms(scene), atoms(before));
  assert.deepEqual(Array.from(scene.residueNumbers), Array.from(before.residueNumbers));
  assert.deepEqual(blocks(scene), blocks(before));
  assert.deepEqual(Array.from(scene.atomOwners!), [0, 0, 0, 0, 0, 2, 2, 2, 0, 0, 1, 1, 1]);
  assert.deepEqual(Array.from(scene.residueOwners!), [0, 0, 2, 0, 0, 1, 1]);
  assert.deepEqual(scene.header.objects, ["tryp", "cage", "lig"]);
  assert.deepEqual(bonds(scene), bonds(before).filter((b) => b !== "4-5"));
  // tryp: its id, name, kind, origin, visibility, title and cell, its atoms less the ligand's, all said first in it.
  const [t, c, lig] = session.objects;
  assert.deepEqual([t.id, t.name, t.kind, t.origin, t.visible, t.scene.header.title, t.scene.header.box],
    [tryp.id, "tryp", "structure", tryp.origin, true, "trypsin", [30, 30, 30, 90, 90, 90]]);
  assert.equal(t.scene.header.atoms, 7);
  assert.deepEqual(firstIn(session, "tryp"), [[1, 1, 1, 1, 1, 1, 1], [0, 1, 2, 3, 4, 8, 9], [1, 1, 1, 1], [0, 1, 3, 4]]);
  assert.equal(c, cage); // untouched: the very object
  assert.deepEqual([lig.id, lig.name, lig.kind, lig.visible, lig.scene.header.atoms], [3, "lig", "structure", true, 3]);
  assert.deepEqual(firstIn(session, "lig"), [[1, 1, 1], [5, 6, 7], [1], [2]]);
  assert.deepEqual(lig.origin, { kind: "copy", made: made({ objects } as unknown as Session, "resn BEN"), left: [1] });
  assert.deepEqual(bonds(lig.scene), ["0-1", "1-2"]);
  assert.deepEqual(session.closed, []);
});

test("a move keeps the rules, the selection and those before it, the sets and the pick on their very atoms", () => {
  const { session, log } = both();
  session.addRule(color, "resn BEN", mask(session, "resn BEN"));
  session.addRule({ kind: "show", value: false }, "object tryp", mask(session, "object tryp"));
  session.setRuleOff(1, true);
  session.addRule(color, "object cage or object tryp", mask(session, "object cage or object tryp"));
  session.markPoseRule(session.rules[2], 2);
  session.addRule(color, "resn BEN and resn HOH", new Uint8Array(13)); // of no atom: kept so
  select(session, "index 4 5");
  select(session, "resn HOH");
  session.defineSet("w", session.selection!);
  session.setPick(6);
  const rules = session.rules, selection = session.selection!, history = session.history;
  log.length = 0;
  session.move("lig", mask(session, "resn BEN"), made(session, "resn BEN"));
  const scene = session.installed!;
  assert.deepEqual(session.rules.map((r) => [r.text, r.off === true]), [["resn BEN", false],
    ["object tryp lig", true], ["object cage or object tryp lig", false], ["resn BEN and resn HOH", false]]);
  session.rules.forEach((r, k) => assert.equal(r.mask, rules[k].mask));
  assert.equal(session.rules[0], rules[0]); // a text that says no object left: the very rule
  assert.equal(session.poseRuleOf(session.rules[2]), 2);
  assert.deepEqual(session.rules.map((r) => Array.from(selectAtoms(scene, r.text))), rules.map((r) => Array.from(r.mask)));
  const now = session.selection!;
  assert.deepEqual([now.scene, now.mask, now.text, now.atoms, now.residues],
    [scene, selection.mask, "resn HOH", 3, 3]);
  assert.equal(session.history.length, history.length);
  assert.deepEqual(session.history.map((s) => s && [s.scene, s.mask, s.text]),
    history.map((s) => s && [scene, s.mask, s.text]));
  assert.deepEqual(session.sets.map((s) => [s.name, s.scene, s.mask, s.text]), [["w", scene, selection.mask, "resn HOH"]]);
  assert.equal(session.picked, 6);
  assert.deepEqual(log, ["rename", ...EMITTED]);
});

test("the texts: each kept text said by renameObjects, each object left itself and the new one, before 'scene'", () => {
  const { session } = both();
  const rewrites: ((text: string) => string)[] = [];
  let shown: Scene | null = null;
  session.onRename((rewrite) => { rewrites.push(rewrite); shown = session.installed; });
  const before = session.installed;
  session.move("wat", mask(session, "resn HOH and object tryp"), made(session, "resn HOH and object tryp"));
  assert.equal(rewrites.length, 1);
  assert.notEqual(shown, before); // told once the objects are the new ones, before any event
  const [rewrite] = rewrites;
  assert.equal(rewrite("object tryp"), "object tryp wat");
  assert.equal(rewrite("object cage"), "object cage");
  assert.equal(rewrite("object tryp and resn HOH"), "object tryp wat and resn HOH");
  assert.equal(rewrite("resn HOH"), "resn HOH");
});

test("waters of two objects moved, then their object closed: the waters gone, the rest in place", () => {
  const { session } = both();
  session.addRule(color, "resn HOH or resn BEN", mask(session, "resn HOH or resn BEN"));
  const before = session.installed!;
  assert.deepEqual(session.move("wat", mask(session, "resn HOH"), made(session, "resn HOH")),
    { atoms: 3, from: ["tryp", "cage"] });
  assert.deepEqual(Array.from(session.installed!.atomOwners!), [0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 1, 1, 2]);
  assert.deepEqual(firstIn(session, "wat"), [[1, 1, 2], [8, 9, 2], [1, 1, 2], [3, 4, 1]]);
  assert.deepEqual(firstIn(session, "cage"), [[2, 2], [0, 1], [2], [0]]);
  assert.deepEqual(atoms(session.installed!), atoms(before));
  session.remove("wat");
  const kept = [0, 1, 2, 3, 4, 5, 6, 7, 10, 11];
  assert.deepEqual(atoms(session.installed!).map((a) => a.filter((_, k) => k !== 5)),
    kept.map((i) => atoms(before)[i].filter((_, k) => k !== 5)));
  assert.deepEqual(Array.from(session.installed!.residueIndex), [0, 0, 0, 1, 1, 2, 2, 2, 3, 3]);
  assert.deepEqual(Array.from(session.rules[0].mask), [0, 0, 0, 0, 0, 1, 1, 1, 0, 0]);
  assert.deepEqual(names(session), ["tryp", "cage"]);
  // Kept closed, without which tryp and cage would have their waters back.
  assert.deepEqual(session.closed.map((o) => [o.name, o.origin.kind === "copy" && o.origin.left]), [["wat", [1, 2]]]);
});

test("atoms moved twice: from what a move made, each keeping where it was first", () => {
  const { session } = both();
  const before = session.installed!;
  session.move("w1", mask(session, "resn HOH and object tryp"), made(session, "resn HOH and object tryp"));
  assert.deepEqual(session.move("w2", mask(session, "resi 3"), made(session, "resi 3")), { atoms: 1, from: ["w1"] });
  assert.deepEqual(names(session), ["tryp", "cage", "w1", "w2"]);
  assert.deepEqual(atoms(session.installed!), atoms(before));
  assert.deepEqual(blocks(session.installed!), blocks(before));
  assert.deepEqual(Array.from(session.installed!.atomOwners!), [0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 1, 1, 1]);
  assert.deepEqual(firstIn(session, "w1"), [[1], [8], [1], [3]]);
  assert.deepEqual(firstIn(session, "w2"), [[1], [9], [1], [4]]);
  const w2 = session.objects[3].origin;
  assert.ok(w2.kind === "copy");
  assert.deepEqual(w2.left, [session.objects[2].id]);
  assert.throws(() => session.move("w3", mask(session, "object w1"), made(session, "object w1")),
    { message: "nothing would be left of 'w1': to give it another name, rename w1, w3" });
});

test("each refusal changes nothing; and copy's checks of the scene, the mask, taken and the name", () => {
  const { session, log } = opened(part("tryp", trypsin()), part("dock", cage(), "poses"));
  const objects = session.objects, installed = session.installed;
  const refused = (text: string, name = "x") => session.move(name, mask(session, text), made(session, text));
  assert.throws(() => refused("resn BEN and resn HOH"), { message: "'resn BEN and resn HOH' selects no atoms" });
  assert.throws(() => refused("resn TRP"),
    { message: "'dock' is a docking: the next pose would bring its atoms back; copy them, without ', move'" });
  assert.throws(() => refused("object tryp", "t2"),
    { message: "nothing would be left of 'tryp': to give it another name, rename tryp, t2" });
  assert.throws(() => refused("index 4-5"),
    { message: "'index 4-5' takes part of A:GLY 196: move whole residues (byres index 4-5)" });
  assert.throws(() => session.move("x", new Uint8Array(2), made(session, "x")), /the mask has 2 atoms, the scene 13/);
  assert.throws(() => refused("resn BEN", "dock"), { message: "'dock' is already open" });
  assert.throws(() => refused("resn BEN", "a b"), /'a b' has whitespace/);
  const other = structure("t", [["BEN", 1, 2, "ligand"]], []);
  assert.throws(() => session.move("x", mask(session, "resn BEN"), made(session, "resn BEN"), other),
    { message: "the atoms taken are 2, the mask's 3" });
  assert.deepEqual([session.objects, session.installed, log], [objects, installed, []]);
  const md = opened(part("md", trypsin(), "trajectory")).session;
  assert.throws(() => md.move("x", mask(md, "resn BEN"), made(md, "resn BEN")),
    { message: "'md' is a trajectory: the next frame would bring its atoms back; copy them, without ', move'" });
  assert.throws(() => new Session({ ...DEFAULT_STYLE }, "studio").move("x", new Uint8Array(1), made(md, "x")),
    { message: "no scene is shown" });
});

test("a trajectory's or a docking's scene installed without parts is refused too, changing nothing", () => {
  for (const [extra, said] of [[{ trajectory: { frames: 2, time: 0 } }, "a trajectory: the next frame"],
    [{ poses: { count: 2, receptor: true } }, "a docking: the next pose"]] as const) {
    const scene = nameObject(trypsin(), "md");
    Object.assign(scene.header, extra);
    const session = new Session({ ...DEFAULT_STYLE }, "studio");
    session.install(scene);
    const objects = session.objects, installed = session.installed;
    assert.equal(objects[0].kind, "structure");
    assert.throws(() => session.move("w", mask(session, "resn HOH"), made(session, "resn HOH")),
      { message: `'md' is ${said} would bring its atoms back; copy them, without ', move'` });
    assert.deepEqual([session.objects, session.installed], [objects, installed]);
  }
});

test("a composed scene installed as one object: a move keeps every block it had, and the rainbow", () => {
  // Two structures sharing chain A, each two protein residues and a ligand.
  const half = (x: number) => structure("half", [["SER", 1, 3, "protein"], ["GLY", 2, 2, "protein"],
    ["BEN", 3, 3, "ligand"]], [[0, 1], [1, 2], [2, 3], [3, 4]], x);
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(composeScenes([{ name: "p", scene: half(0) }, { name: "q", scene: half(50) }]));
  const before = session.installed!, rainbow = (scene: Scene) =>
    Array.from(build(scene, { ...DEFAULT_STYLE, color: "rainbow" }).colors);
  const shape = (scene: Scene) => scene.header.blocks!.map(({ start, atoms, residueStart, residues }) =>
    ({ start, atoms, residueStart, residues }));
  assert.equal(before.header.blocks!.length, 2);
  session.move("lig", mask(session, "resn BEN"), made(session, "resn BEN"));
  const scene = session.installed!;
  assert.deepEqual(names(session), ["scene", "lig"]);
  assert.deepEqual(shape(scene), shape(before));
  assert.deepEqual(atoms(scene), atoms(before));
  assert.deepEqual(rainbow(scene), rainbow(before));
  // Moved again, and the new object closed: the blocks stay, the rest in place.
  session.move("ser", mask(session, "resn SER"), made(session, "resn SER"));
  assert.deepEqual(shape(session.installed!), shape(before));
  assert.deepEqual(rainbow(session.installed!), rainbow(before));
  session.remove("lig");
  assert.deepEqual(shape(session.installed!), [{ start: 0, atoms: 5, residueStart: 0, residues: 2 },
    { start: 5, atoms: 5, residueStart: 2, residues: 2 }]);
});

test("the surface and the interactions followed keep their very atoms at a move, their texts rewritten, by their " +
  "index ranges once they no longer select them", async () => {
  // A and B, each with a BEN: `object A and resn BEN` is A's alone; both BEN moved into lig.
  const half = (x: number) => structure("half", [["SER", 1, 3, "protein"], ["GLY", 2, 2, "protein"],
    ["BEN", 3, 3, "ligand"]], [[0, 1], [1, 2], [2, 3], [3, 4]], x);
  const { session } = opened(part("A", half(0)), part("B", half(20)));
  const commands = new Commands();
  const shown = registerSurfaceCommands(commands, { session, colors: (s) => new Uint32Array(s.header.atoms),
    draw: () => undefined });
  const asked: InteractionsPayload[] = [];
  registerInteractionCommands(commands, { session, ask: (payload) => {
    asked.push(payload);
    return Promise.resolve({ events: [] });
  } });
  const run = (line: string) => commands.dispatch(line, "console");
  assert.ok(run("surface object A and resn BEN")?.ok);
  const said = run("interactions object A and resn BEN");
  assert.ok(said && said.ok && said.later);
  await said.later;
  const nearest = (mesh: SurfaceMesh | null) => [...new Set(mesh!.nearest)].sort((a, b) => a - b);
  assert.deepEqual(nearest(shown.mesh), [5, 6, 7]);
  assert.equal(asked.length, 1);
  session.move("lig", mask(session, "resn BEN"), made(session, "resn BEN"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(nearest(shown.mesh), [5, 6, 7]);
  assert.deepEqual(asked.length, 1); // its result drawn still: the very atoms, at the very positions
  // `object A lig and resn BEN` would take B's BEN too, now in lig: their index ranges.
  const answer = run("surface");
  assert.ok(answer?.ok);
  assert.match(answer.text, /^surface · index 5-7 · /);
  // A text evaluated again where it was before a move existed: an object added. The very atoms still.
  session.add(part("C", cage()));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(nearest(shown.mesh), [5, 6, 7]);
  assert.equal(asked.length, 2); // asked again on the scene with C, for the very atoms
  assert.deepEqual(asked[1].a, asked[0].a);
});

/** A and B, each SER 1, GLY 2, BEN 3 (A's BEN 5-7, B's 13-15), with surface and interactions registered; each
 * request to the engine pending until answered, in order. */
function pending() {
  const half = (x: number) => structure("half", [["SER", 1, 3, "protein"], ["GLY", 2, 2, "protein"],
    ["BEN", 3, 3, "ligand"]], [[0, 1], [1, 2], [2, 3], [3, 4]], x);
  const { session } = opened(part("A", half(0)), part("B", half(20)));
  const commands = new Commands();
  const asked: InteractionsPayload[] = [], answers: (() => void)[] = [];
  const lines = registerInteractionCommands(commands, { session, ask: (payload) => {
    asked.push(payload);
    return new Promise((resolve) => answers.push(() => resolve({ events: [] })));
  } });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** Answer the oldest request not answered, and let what follows it start. */
  const answer = async () => {
    answers.shift()!();
    await settled();
    await settled();
  };
  return { session, commands, asked, lines, answer, run: (line: string) => commands.dispatch(line, "console") };
}

test("interactions with a request pending: an object added, then a move, each counted for the request merged", async () => {
  const { session, asked, lines, answer, run } = pending();
  const said = run("interactions object A and resn BEN");
  assert.ok(said && said.ok && said.later);
  assert.equal(asked.length, 1);
  // Its request pending: C added (the text evaluated again: A's BEN), then both BEN moved into lig (kept).
  session.add(part("C", cage()));
  session.move("lig", mask(session, "resn BEN"), made(session, "resn BEN"));
  assert.equal(asked.length, 1);
  await answer();
  await said.later;
  assert.equal(asked.length, 2);
  assert.deepEqual(asked[1], asked[0]);
  // The line saved says the atoms followed, A's BEN, not those the text rewritten selects now (both BEN).
  await answer();
  assert.deepEqual(lines.sessionLines(), ["interactions index 5-7"]);
});

test("interactions with a request pending: a move, then a frame, the text evaluated again on the frame", async () => {
  const { session, asked, lines, answer, run } = pending();
  const said = run("interactions within 1.5 of index 0");
  assert.ok(said && said.ok && said.later);
  session.move("lig", mask(session, "resn BEN"), made(session, "resn BEN"));
  // A frame shown, the request still pending: GLY's first atom (3) beside atom 0, within 1.5 of it now.
  session.installed!.positions.set([0.5, 0.5, 1], 9);
  lines.follow();
  await answer();
  await said.later;
  assert.equal(asked.length, 2);
  assert.deepEqual([asked[0].a.length, asked[1].a.length], [1, 2]); // SER, then SER and GLY
  // The same as asked afresh on the frame shown.
  const again = run("interactions within 1.5 of index 0");
  assert.ok(again && again.ok && again.later);
  await answer();
  assert.equal(asked.length, 3);
  assert.deepEqual(asked[1], asked[2]);
  await answer();
  await again.later;
});

test("keepsAtomsOf: the scene installed and those moves alone made it from, no other", () => {
  const { session } = both();
  const first = session.installed!;
  session.move("lig", mask(session, "resn BEN"), made(session, "resn BEN"));
  const second = session.installed!;
  session.move("w", mask(session, "object tryp and resn HOH"), made(session, "object tryp and resn HOH"));
  assert.ok(session.keepsAtomsOf(first) && session.keepsAtomsOf(second) && session.keepsAtomsOf(session.installed!));
  session.add(part("c2", cage()));
  assert.ok(!session.keepsAtomsOf(first) && !session.keepsAtomsOf(second) && session.keepsAtomsOf(session.installed!));
});

test("a move with `taken`: the new object is made of it, every index kept", () => {
  const { session } = both();
  const before = session.installed!, picked = mask(session, "resn BEN");
  const taken = structure("taken", [["BEN", 1, 3, "ligand"]], [[0, 1]], 50);
  session.move("lig", picked, made(session, "resn BEN"), taken);
  assert.equal(session.objects[2].scene, taken);
  assert.deepEqual(session.installed!.header.blocks, before.header.blocks);
  assert.deepEqual(Array.from(session.installed!.positions.subarray(15, 18)), [50, 0.5, 1]);
});

test("a move then an add, a close, a copy and a pose beside: the atoms where they were first", () => {
  const pose = (n: number) => nameObject(structure("pose", [["UNL", 1, n, "ligand"]], []), "dock");
  const { session } = opened(part("tryp", trypsin()), part("dock", pose(2), "poses"));
  const before = session.installed!;
  session.move("lig", mask(session, "resn BEN"), made(session, "resn BEN"));
  // A pose shown beside: the docking's atoms replaced, the others where they were.
  session.replace("dock", pose(4), () => []);
  assert.deepEqual(atoms(session.installed!).slice(0, 10), atoms(before).slice(0, 10));
  assert.equal(session.installed!.header.atoms, 14);
  assert.deepEqual(Array.from(session.installed!.atomOwners!), [0, 0, 0, 0, 0, 2, 2, 2, 0, 0, 1, 1, 1, 1]);
  // An object added after the others.
  session.add(part("cage", cage()));
  assert.deepEqual(atoms(session.installed!).slice(0, 10), atoms(before).slice(0, 10));
  assert.deepEqual(names(session), ["tryp", "dock", "lig", "cage"]);
  // A copy of the ligand: after the others, the rules' bits copied.
  session.addRule(color, "resn BEN", mask(session, "resn BEN"));
  assert.deepEqual(session.copy("c", mask(session, "object lig"), made(session, "object lig")),
    { atoms: 3, from: ["lig"] });
  assert.deepEqual(Array.from(session.rules[0].mask).slice(14), [0, 0, 0, 1, 1, 1]);
  // tryp closed: the ligand stays, at the start, where it was first; tryp kept, lig and c made beside it.
  session.remove("tryp");
  assert.deepEqual(names(session), ["dock", "lig", "cage", "c"]);
  assert.deepEqual(atoms(session.installed!).slice(0, 3).map((a) => a.slice(0, 7)),
    atoms(before).slice(5, 8).map((a) => [...a.slice(0, 5), 0, ...a.slice(6, 7)]));
  assert.deepEqual(session.closed.map((o) => o.name), ["tryp"]);
  assert.deepEqual(Array.from(session.rules[0].mask), [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1]);
});
