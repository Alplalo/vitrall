// The lines that make a session's objects again, open and closed since (object_lines.ts), and round trips through a
// real Session: made, closed, saved, and opened again on another through the commands.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Loaded } from "../src/app/content.ts";
import { Camera } from "../src/core/camera.ts";
import { nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import { type CommandOrigin, type CommandResult, Commands } from "../src/session/commands.ts";
import { keptText } from "../src/session/kept_text.ts";
import { type ClosedObject, objectLines, type OpenObject, type SavedObjects } from "../src/session/object_lines.ts";
import { registerObjectCommands } from "../src/session/object_commands.ts";
import type { MadeFrom, Origin } from "../src/session/origin.ts";
import { keepPose, type PoseBrowser, Poses } from "../src/session/pose_browser.ts";
import { registerSceneCommands } from "../src/session/scene_commands.ts";
import { chosen, registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands, sessionLines } from "../src/session/session_commands.ts";
import { Stage } from "../src/session/stage.ts";
import { registerThicknessCommand, registerViewCommands } from "../src/session/view_commands.ts";

type Rule = { readonly text: string; readonly off?: true };

const entry = (id: number, name: string, of = name, visible = true): OpenObject =>
  ({ id, name, visible, origin: { kind: "entry", entry: of } });
const pose = (id: number, name: string, k: number, docking = "dock", colour = "#0080ff"): OpenObject =>
  ({ id, name, visible: true, origin: { kind: "pose", docking, pose: k, colour } });
/** The objects open as a copy is made, by id and name. */
const beside = (...objects: { id: number; name: string }[]) => objects.map(({ id, name }) => ({ id, name }));
const copy = (id: number, name: string, text: string, before: MadeFrom["before"], context: string[] = []): OpenObject =>
  ({ id, name, visible: true, origin: { kind: "copy", made: { text, before, context } } });
/** The object closed once `made` objects had been made: its id, name and origin, nothing else. */
const shut = ({ id, name, origin, renamed }: OpenObject, made: number): ClosedObject =>
  ({ id, name, origin, made, ...(renamed ? { renamed } : {}) });

/** The object lines of these objects open and closed, with these rules (a kept pose's own told by `own`). */
function written(objects: OpenObject[], closed: ClosedObject[] = [], options: { rules?: Rule[];
  own?: Map<Rule, number>; scenes?: string[] } = {}) {
  const { rules = [], own = new Map(), scenes = [] } = options;
  const state: SavedObjects<Rule> = { objects, closed, rules, poseRuleOf: (r) => own.get(r as Rule) ?? null };
  return objectLines(state, scenes);
}

/**
 * As the lines run, the objects open: as each copy is made, those it was made beside; as each object is made, those open
 * then, as `made` tells (each closed one open until an object made after it was closed); at the end those open. Reads
 * `open`, `add`, `pose add`, `object NAME = ` and `close` lines.
 */
function assertOpenAsMade(lines: readonly string[], objects: readonly OpenObject[], closed: readonly ClosedObject[]) {
  const all: { id: number; name: string; origin: Origin }[] = [...objects, ...closed].sort((a, b) => a.id - b.id);
  const open: string[] = [];
  let made = 0;
  for (const line of lines) {
    const close = /^close (\S+)$/.exec(line);
    if (close) {
      assert.ok(open.includes(close[1]), `${line}: not open`);
      open.splice(open.indexOf(close[1]), 1);
      continue;
    }
    if (!/^(open|add|pose add|object \S+ = )/.test(line)) continue;
    const object = all[made++];
    if (object.origin.kind === "copy") assert.deepEqual(open, object.origin.made.before.map((b) => b.name), line);
    const then = all.filter((o) => o.id < object.id && !closed.some((c) => c.id === o.id && c.made < object.id));
    assert.deepEqual(open, then.map((o) => o.name), line);
    open.push(object.name);
  }
  assert.equal(made, all.length);
  assert.deepEqual(open, objects.map((o) => o.name));
}

test("a copy whose source is closed: the source made first, closed where it was, before the hiding", () => {
  const tryp = entry(1, "tryp"), lig = copy(2, "lig", "resn BEN", beside(tryp)), cage = entry(3, "cage", "cage", false);
  // Closed once cage was added: after the last object.
  const late = [shut(tryp, 3)];
  const { lines, rules, refitted } = written([lig, cage], late);
  assert.deepEqual(lines, ["open tryp", "object lig = resn BEN", "add cage", "close tryp", "object cage off"]);
  assert.deepEqual([rules, refitted], [[], false]);
  assertOpenAsMade(lines, [lig, cage], late);
  // Closed before cage was added: before it.
  const early = [shut(tryp, 2)];
  assert.deepEqual(written([lig, cage], early).lines,
    ["open tryp", "object lig = resn BEN", "close tryp", "add cage", "object cage off"]);
  assertOpenAsMade(written([lig, cage], early).lines, [lig, cage], early);
  // Open still, nothing closed: no `close` line.
  assert.deepEqual(written([tryp, lig]).lines, ["open tryp", "object lig = resn BEN"]);
});

test("a copy of a copy, both sources closed: each closed before the first object made after it was", () => {
  const tryp = entry(1, "tryp"), cage = entry(2, "cage");
  const lig = copy(3, "lig", "object tryp and resn BEN", beside(tryp, cage));
  const core = copy(4, "core", "object lig and elem C", beside(tryp, cage, lig));
  // tryp and lig closed, then a copy of core made: they go before it, in the order they were closed.
  const late = copy(5, "late", "object core", beside(cage, core));
  const closed = [shut(tryp, 4), shut(lig, 4)];
  const { lines } = written([cage, core, late], closed);
  assert.deepEqual(lines, ["open tryp", "add cage", "object lig = object tryp and resn BEN",
    "object core = object lig and elem C", "close tryp", "close lig", "object late = object core"]);
  assertOpenAsMade(lines, [cage, core, late], closed);
  // Without the late copy, after the last object.
  assert.deepEqual(written([cage, core], closed).lines.slice(-2), ["close tryp", "close lig"]);
});

test("the order of the `close` lines: as each copy is made, the objects it had open, those closed since closed", () => {
  // tryp, cage; a made; cage closed; b made; a closed; c made beside b; box added; tryp closed last.
  const tryp = entry(1, "tryp"), cage = entry(2, "cage");
  const a = copy(3, "a", "index 0", beside(tryp, cage)), b = copy(4, "b", "index 1", beside(tryp, a));
  const c = copy(5, "c", "index 2", beside(tryp, b)), d = entry(6, "box");
  const closed = [shut(tryp, 6), shut(cage, 3), shut(a, 4)];
  const { lines } = written([b, c, d], closed);
  assert.deepEqual(lines, ["open tryp", "add cage", "object a = index 0", "close cage", "object b = index 1",
    "close a", "object c = index 2", "add box", "close tryp"]);
  assertOpenAsMade(lines, [b, c, d], closed);
  // cage closed only once b was made, beside it: after b, though b's line would not need it closed before c either.
  const b2 = copy(4, "b", "index 1", beside(tryp, cage, a)), c2 = copy(5, "c", "index 2", beside(tryp, a, b2));
  const later = [shut(cage, 4)];
  const kept = written([tryp, a, b2, c2], later).lines;
  assert.deepEqual(kept, ["open tryp", "add cage", "object a = index 0", "object b = index 1", "close cage",
    "object c = index 2"]);
  assertOpenAsMade(kept, [tryp, a, b2, c2], later);
});

test("a trajectory closed and another added after: the first closed before the second is added", () => {
  const run1 = entry(1, "run1"), snap = copy(2, "snap", "index 0-9", beside(run1), ["align off", "frame 3"]);
  const closed = [shut(run1, 2)];
  const { lines, refitted } = written([snap, entry(3, "run2")], closed);
  assert.deepEqual(lines, ["open run1", "align off", "frame 3", "object snap = index 0-9", "close run1", "add run2"]);
  assert.equal(refitted, true);
  assertOpenAsMade(lines, [snap, entry(3, "run2")], closed);
});

test("a pose kept from a docking closed since: the docking opened, the pose kept, the docking closed", () => {
  const dock = entry(1, "dock"), own: Rule = { text: "object dock-5 and elem C", off: true };
  const best = pose(2, "dock-5", 4);
  const p3 = copy(3, "p3", "object dock and ligand", beside(dock, best), ["pose 3"]);
  const { lines, rules } = written([best, p3], [shut(dock, 3)], { rules: [own], own: new Map([[own, 2]]) });
  assert.deepEqual(lines, ["open dock", "pose add 5 #0080ff", "rule last off", "pose 3",
    "object p3 = object dock and ligand", "close dock"]);
  assert.deepEqual(rules, [own]);
  // Renamed before it was closed: its name, and the pose's from it, as they were; its own rule gone with it, removed.
  const site = { ...shut(dock, 2), name: "site" };
  assert.deepEqual(written([{ ...best, name: "site-5" }], [site]).lines,
    ["open dock as site", "pose add 5 #0080ff", "remove 1", "close site"]);
  // A pose of a docking the state does not hold, open or closed, cannot be made again.
  assert.throws(() => written([entry(1, "dock"), pose(2, "vina-5", 4, "vina")]),
    { message: "vina-5 was kept from a docking no longer open: open it again, or close vina-5" });
  assert.throws(() => written([pose(2, "dock-2", 1)]),
    { message: "dock-2 was kept from a docking no longer open: open it again, or close dock-2" });
});

test("a pose kept as hit, copied, closed, kept again as best, the docking closed: hit closed before best is kept", () => {
  const dock = entry(1, "dock"), hit = pose(2, "hit", 1), snap = copy(3, "snap", "object hit", beside(dock, hit));
  const best = pose(4, "best", 1);
  // hit's own rule, carried onto snap's atoms, still listed; best's too. hit closed, its `pose add` never gives its
  // rule back: removed after its line, the rule written among the others (sessionLines).
  const ownHit: Rule = { text: "object hit and elem C" }, ownBest: Rule = { text: "object best and elem C" };
  const closed = [shut(dock, 4), shut(hit, 3)];
  const { lines, rules } = written([snap, best], closed,
    { rules: [ownHit, ownBest], own: new Map([[ownHit, 2], [ownBest, 4]]) });
  assert.deepEqual(lines, ["open dock", "pose add 2 #0080ff as hit", "remove 1", "object snap = object hit",
    "close hit", "pose add 2 #0080ff as best", "close dock"]);
  assert.deepEqual(rules, [ownBest]);
  assertOpenAsMade(lines, [snap, best], closed);
});

test("two objects closed that had the same name one after the other: the first, renamed, closed before the second", () => {
  // lig made, a made from it, lig closed; another lig made (the first renamed lig-1 then), b from it, closed too.
  const tryp = entry(1, "tryp"), lig = copy(2, "lig-1", "resn BEN", beside(tryp));
  const a = copy(3, "a", "object lig-1", beside(tryp, lig));
  const lig2 = copy(4, "lig", "resn HIS", beside(tryp, a)), b = copy(5, "b", "object lig", beside(tryp, a, lig2));
  const closed = [shut(lig, 3), shut(lig2, 5)];
  const { lines } = written([tryp, a, b], closed);
  assert.deepEqual(lines, ["open tryp", "object lig-1 = resn BEN", "object a = object lig-1", "close lig-1",
    "object lig = resn HIS", "object b = object lig", "close lig"]);
  assertOpenAsMade(lines, [tryp, a, b], closed);
  // An entry added under the name the closed one had: closed before it.
  assert.deepEqual(written([tryp, a, entry(4, "lig", "cage")], [shut(lig, 3)]).lines,
    ["open tryp", "object lig-1 = resn BEN", "object a = object lig-1", "close lig-1", "add cage as lig"]);
});

test("a copy made beside an object the state does not hold cannot be made again", () => {
  const lig = copy(2, "lig", "resn BEN", beside(entry(1, "tryp")));
  assert.throws(() => written([lig]),
    { message: "lig cannot be saved: it was made beside tryp, which the session no longer holds" });
  // Another object of its name does not stand for it.
  assert.throws(() => written([entry(9, "tryp"), copy(10, "lig", "all", beside(entry(1, "tryp")))]),
    { message: "lig cannot be saved: it was made beside tryp, which the session no longer holds" });
});

test("the objects are opened and added by where they came from, never by their names", () => {
  const own: Rule = { text: "object dock-5 and elem C" };
  const rules = { rules: [own], own: new Map([[own, 3]]) };
  const dock = entry(1, "dock"), box = entry(2, "water-box", "water-box", false), p5 = pose(3, "dock-5", 4);
  assert.deepEqual(written([dock, box, p5], [], rules).lines,
    ["open dock", "add water-box", "pose add 5 #0080ff", "object water-box off"]);
  assert.deepEqual(written([{ ...dock, name: "site" }, { ...box, name: "dock" }, { ...p5, name: "best" }], [], rules)
    .lines, ["open dock as site", "add water-box as dock", "pose add 5 #0080ff as best", "object dock off"]);
  // A pose named as its line would name it, from the docking's name, has no `as`; one that kept the name it had before
  // the docking was renamed has one. The same entry open twice: each by its own name.
  assert.deepEqual(written([{ ...dock, name: "site" }, { ...p5, name: "site-5" }], [], rules).lines,
    ["open dock as site", "pose add 5 #0080ff"]);
  assert.deepEqual(written([{ ...dock, name: "site" }, p5], [], rules).lines,
    ["open dock as site", "pose add 5 #0080ff as dock-5"]);
  assert.deepEqual(written([dock, { ...box, visible: true }, entry(7, "ref", "water-box")]).lines,
    ["open dock", "add water-box", "add water-box as ref"]);
  // Its own rule no longer listed: removed after its line, at the place it takes.
  assert.deepEqual(written([dock, p5]).lines, ["open dock", "pose add 5 #0080ff", "remove 1"]);
});

test("refused: a copy, or an object given a name of its own, open or closed, whose name a scene of the library took", () => {
  const dock = entry(1, "dock"), box = entry(2, "water-box"), p5 = pose(3, "dock-5", 4);
  const snap = copy(4, "snap", "all", beside(dock, box, p5));
  const library = (name: string) => ({ message: `${name} cannot be saved: a scene of the library is named ${name} now` });
  assert.throws(() => written([dock, box, p5, snap], [], { scenes: ["dock", "snap"] }), library("snap"));
  // Closed, too: its line would be refused as well.
  const after = copy(5, "after", "all", beside(dock, box, p5, snap));
  assert.throws(() => written([dock, box, p5, after], [shut(snap, 5)], { scenes: ["snap"] }), library("snap"));
  // A scene's own name (the docking's, not a copy) is no reason to refuse.
  assert.ok(written([dock, box, p5], [], { scenes: ["dock", "water-box"] }).lines.length > 0);
  for (const objects of [[{ ...dock, name: "late" }, box], [dock, { ...box, name: "late" }],
    [dock, { ...p5, name: "late" }]]) {
    assert.throws(() => written(objects, [], { scenes: ["dock", "water-box", "late"] }), library("late"));
  }
  // A pose renamed to the very name its line gives, once a scene took it, open or closed; an entry's object renamed
  // back, not.
  assert.throws(() => written([dock, { ...p5, renamed: true }], [], { scenes: ["dock-5"] }), library("dock-5"));
  const from = copy(4, "from", "all", beside(dock, box, p5));
  assert.throws(() => written([dock, box, from], [shut({ ...p5, renamed: true }, 4)], { scenes: ["dock-5"] }),
    library("dock-5"));
  assert.deepEqual(written([dock, box, from], [shut(p5, 4)], { scenes: ["dock-5"] }).lines.slice(-2),
    ["object from = all", "close dock-5"]);
  assert.deepEqual(written([{ ...dock, renamed: true }, p5], [], { scenes: ["dock", "dock-5"] }).lines.slice(0, 2),
    ["open dock", "pose add 5 #0080ff"]);
});

test("a copy's context comes before its line, in its place among the objects; a fit of its own is said", () => {
  const dock = entry(1, "dock"), p5 = pose(2, "dock-5", 4);
  const lig = copy(3, "lig", "resn UNL", beside(dock, p5), ["pose 3"]);
  const snap = copy(4, "snap", "index 0-9", beside(dock, p5, lig), ["align off", "frame 1", "align protein", "frame 5"]);
  const { lines, refitted } = written([dock, p5, lig, { ...snap, visible: false }]);
  assert.deepEqual(lines, ["open dock", "pose add 5 #0080ff", "remove 1", "pose 3", "object lig = resn UNL",
    "align off", "frame 1", "align protein", "frame 5", "object snap = index 0-9", "object snap off"]);
  assert.equal(refitted, true);
  assert.equal(written([dock, p5, lig]).refitted, false);
});

// ---- through a real Session -----------------------------------------------------------------------------------------

/** A scene of these residues, one carbon each, 1 Å apart along x from `x`, as an object of that name. */
function residuesOf(name: string, x: number, ...residues: string[]): Scene {
  const n = residues.length, table = [...new Set(residues)];
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: n,
      bounds: [[x, 0, 0], [x + n - 1, 0, 0]], box: null, categories: ["other"],
      names: { atoms: ["C"], residues: table, chains: ["A"] }, arrays: {} },
    positions: Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 0 ? x + i / 3 : 0)),
    elements: new Uint8Array(n).fill(6), categories: new Uint8Array(n), radii: new Float32Array(n).fill(1.7),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => i), bonds: new Uint32Array(0),
    atomNames: new Uint16Array(n), residueNames: Uint16Array.from(residues, (r) => table.indexOf(r)),
    residueChains: new Uint16Array(n), residueNumbers: Int32Array.from({ length: n }, (_, i) => i + 1),
  }, name);
}

/** The library: each scene made anew as it is opened or added. */
const LIBRARY: Record<string, () => Scene> = {
  tryp: () => residuesOf("tryp", 0, "ALA", "BEN", "GLY"),
  cage: () => residuesOf("cage", 10, "GLY", "BEN"),
};

/** The lines a session writes but the objects': none here. */
const nothing = () => [];
const NO_LINES = { interactions: nothing, surface: nothing, labels: nothing, measures: nothing, fit: nothing,
  box: nothing, view: nothing, clip: nothing };

/** A view of a real Session with the commands a session's lines run, all sessions saved in `saved`. */
function view(saved: Map<string, string>) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.followLibrary(() => Object.keys(LIBRARY));
  const commands = new Commands(), none = () => undefined;
  const part = (name: string, as = name) =>
    ({ name: as, kind: "structure", scene: nameObject(LIBRARY[name](), as), origin: { kind: "entry", entry: name } as Origin });
  registerSelectionCommands(commands, { session, addRule: (s, text, mask) => session.addRule(s, text, mask),
    removeRule: (k) => session.removeRule(k), resetRules: () => session.resetRules(), zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerSetCommands(commands, { session });
  const changeStyle = (style: typeof DEFAULT_STYLE) => session.setStyle(style);
  registerViewCommands(commands, { session, changeStyle, changeLook: (name) => session.setLook(name), looks: ["studio"] });
  registerThicknessCommand(commands, { session, changeStyle });
  registerSceneCommands(commands, { scenes: Object.keys(LIBRARY), error: none, get objects() { return session.objects; },
    open: (name, as) => {
      const p = part(name, as);
      session.install(p.scene, [], [p]);
    },
    playback: { trajectory: null, seekTo: () => Promise.resolve(null), step: none, setPlaying: none },
    poses: { browser: null, order: "file", start: none, add: () => Promise.reject(new Error("none")) },
    orbitals: () => null, chooseOrbital: none, chooseIso: none });
  registerObjectCommands(commands, { scenes: Object.keys(LIBRARY).map((name) => ({ name, kind: "structure" })),
    get objects() { return session.objects; }, add: (name, as) => session.add(part(name, as)),
    close: (name) => session.remove(name), rename: (name, to) => session.rename(name, to),
    setVisible: (name, visible) => session.setVisible(name, visible), frame: () => null, pose: () => null,
    choose: (selection) => chosen({ session }, selection), context: () => [],
    copy: async (name, mask, made) => session.copy(name, mask, made) });
  const host = { session, docking: () => null, scenes: () => Object.keys(LIBRARY), lines: NO_LINES };
  registerSessionCommands(commands, { ...host,
    dispatch: (line) => ({ result: commands.dispatch(line, "console"), load: null }),
    baseline: none,
    save: async (name, text) => {
      saved.set(name, text);
      return { saved: `/inbox/${name}.vitrall` };
    },
    read: async (name) => saved.get(name) ?? null, list: async () => [...saved.keys()] });
  /** Run a line, awaiting its later answer: it must succeed. */
  const run = async (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    if (result.later) assert.equal((await result.later).ok, true, line);
  };
  return { session, run, lines: () => sessionLines(host) };
}

/** The objects as names, residue names and positions, and the rules as settings, texts and atoms. */
function made(session: Session) {
  return {
    objects: session.objects.map(({ name, scene }) => ({ name, residues: Array.from(scene.residueNames,
      (k) => scene.header.names.residues[k]), positions: [...scene.positions] })),
    rules: session.rules.map(({ kind, value, text, mask, off }) => ({ kind, value, text, mask: [...mask], off })),
  };
}

/** Save the first view's session as `name`, open it on a second view: the same names, atoms and rules, and lines. */
async function roundTrip(first: ReturnType<typeof view>, saved: Map<string, string>, name: string) {
  await first.run(`session save ${name}`);
  const second = view(saved);
  await second.run("open cage");
  await second.run(`session open ${name}`);
  assert.deepEqual(made(second.session), made(first.session));
  assert.deepEqual(second.session.closed.map((o) => o.name), first.session.closed.map((o) => o.name));
  assert.deepEqual(second.lines(), first.lines());
}

test("a round trip: copies made beside objects closed since, saved, open again on another Session the same", async () => {
  const saved = new Map<string, string>();
  const first = view(saved);
  await first.run("open tryp");
  await first.run("add cage");
  await first.run("color #ff0000, resn BEN");
  await first.run("object lig = object tryp and resn BEN");
  await first.run("close tryp");
  await first.run("object two = resn BEN");
  await first.run("close lig");
  await first.run("hide object cage and resn GLY");
  // Closed, tryp and lig are kept, and nothing of them but what they are: two needs lig, lig tryp.
  assert.deepEqual(first.session.closed.map(({ name, kind }) => [name, kind]),
    [["tryp", "structure"], ["lig", "structure"]]);
  const lines = first.lines();
  assert.deepEqual(lines.slice(0, 6), ["open tryp", "add cage", "object lig = object tryp and resn BEN", "close tryp",
    "object two = resn BEN", "close lig"]);
  await roundTrip(first, saved, "s1");
  assert.deepEqual(made(first.session).objects.map((o) => [o.name, o.residues]),
    [["cage", ["GLY", "BEN"]], ["two", ["BEN", "BEN"]]]);
  // Closing two, nothing needs them any more: neither is kept, nor written.
  await first.run("close two");
  assert.deepEqual(first.session.closed, []);
  assert.deepEqual(first.lines().filter((l) => /^(open|add|object|close)\b/.test(l)), ["open cage"]);
});

test("a round trip: two objects closed that had one name, the first renamed as the second took it", async () => {
  const saved = new Map<string, string>();
  const first = view(saved);
  await first.run("open tryp");
  await first.run("object lig = resn BEN");
  await first.run("object a = object lig");
  await first.run("close lig");
  await first.run("object lig = resn GLY");
  await first.run("object b = object lig");
  await first.run("close lig");
  assert.deepEqual(first.session.closed.map((o) => o.name), ["lig-1", "lig"]);
  assert.deepEqual(first.lines().slice(0, 7), ["open tryp", "object lig-1 = resn BEN", "object a = object lig-1",
    "close lig-1", "object lig = resn GLY", "object b = object lig", "close lig"]);
  await roundTrip(first, saved, "s2");
  assert.deepEqual(made(first.session).objects.map((o) => [o.name, o.residues]),
    [["tryp", ["ALA", "BEN", "GLY"]], ["a", ["BEN"]], ["b", ["GLY"]]]);
});

test("a round trip: an object renamed to a closed one's name, then back; the copy keeps its atoms", async () => {
  const saved = new Map<string, string>();
  const first = view(saved);
  await first.run("open tryp as ref");
  await first.run("add cage as alt");
  await first.run("object snap = object ref");
  await first.run("close ref");
  await first.run("rename alt, ref");
  // The closed one renamed first: the copy's text says it.
  assert.deepEqual(first.session.closed.map((o) => o.name), ["ref-1"]);
  assert.deepEqual(first.lines().slice(0, 4), ["open tryp as ref-1", "add cage as ref", "object snap = object ref-1",
    "close ref-1"]);
  await roundTrip(first, saved, "s3");
  await first.run("rename ref, alt");
  assert.deepEqual(first.lines().slice(0, 4), ["open tryp as ref-1", "add cage as alt", "object snap = object ref-1",
    "close ref-1"]);
  await roundTrip(first, saved, "s4");
  assert.deepEqual(made(first.session).objects.map((o) => [o.name, o.residues]),
    [["alt", ["GLY", "BEN"]], ["snap", ["ALA", "BEN", "GLY"]]]);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A real Session with a docking `dock` of three poses of two carbons each, and its Poses, the first pose shown. */
function docking() {
  const stage = new Stage({ redraw: () => undefined });
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const poseScenes = [0, 1, 2].map((k) => residuesOf(`pose${k}`, 10 * k, "UNL", "UNL"));
  const first = nameObject(poseScenes[0], "dock");
  session.install(first, [], [{ name: "dock", kind: "poses", scene: first, origin: { kind: "entry", entry: "dock" } }]);
  const none = () => undefined;
  const poses = new Poses({ stage, session, camera: new Camera(), aspect: () => 1,
    fetchPose: async (_, k) => poseScenes[k], drawAtoms: (scene, style, rules) => build(scene, style, rules),
    keepDrawn: none, frame: none, status: none, error: none });
  const { bounds } = first.header;
  const b: PoseBrowser = { name: "dock", list: { name: "dock", count: 3, receptor: false, poses: [] }, receptor: null,
    scenes: new Map(poseScenes.map((s, k) => [k, s])), requested: 0, shown: 0,
    loaded: { scene: first, style: session.style, atomBounds: bounds, bounds, reach: 0, timings: {} } as Loaded };
  poses.open(b);
  /** Show pose k (a file index), as `pose K+1` does. */
  const show = async (k: number) => {
    const showing = poses.select(k);
    for (let i = 0; i < 1000 && !stage.present(); i++) await tick();
    assert.equal(await showing, k);
  };
  return { session, b, poseScenes, show };
}

test("a pose kept, copied, closed, kept again; a pose change never gives the first one's rule the second's atoms",
  async () => {
  const { session, b, poseScenes, show } = docking();
  // `pose add 2 #ff0000`, `object snap = object dock-2`, `close dock-2`, `pose add 2 #00ff00`.
  keepPose(session, b, 1, poseScenes[1], "#ff0000");
  const [dock, hit] = session.objects;
  session.copy("snap", selectAtoms(session.installed!, "object dock-2"),
    { text: "object dock-2", context: ["pose 1"], before: beside(dock, hit) });
  session.remove("dock-2");
  keepPose(session, b, 1, poseScenes[1], "#00ff00");
  const again = session.objects[2];
  assert.deepEqual(session.closed.map((c) => [c.name, c.id]), [["dock-2-1", hit.id]]);
  assert.deepEqual(session.rules.map((r) => [[...r.mask], session.poseRuleOf(r)]),
    [[[0, 0, 1, 1, 0, 0], hit.id], [[0, 0, 0, 0, 1, 1], again.id]]);
  // dock-2 closed, the first rule's text no longer names it: the second pose, given its name, is not meant by it.
  assert.deepEqual(session.rules.map((r) => r.text), ["none and elem C", "object dock-2 and elem C"]);
  // `pose 3`: the first rule's text names nothing, and it stays on the copy's atoms, none of the second pose's; each is
  // still its own pose's.
  await show(2);
  assert.deepEqual(session.rules.map((r) => [[...r.mask], session.poseRuleOf(r)]),
    [[[0, 0, 1, 1, 0, 0], hit.id], [[0, 0, 0, 0, 1, 1], again.id]]);
  // `close dock`: the first rule removed after its line, the closed pose's, and written by the copy's atoms.
  session.remove("dock");
  const lines = sessionLines({ session, docking: () => null, scenes: () => [], lines: NO_LINES });
  assert.deepEqual(lines.slice(0, 7), ["open dock", "pose add 2 #ff0000 as dock-2-1", "remove 1", "pose 1",
    "object snap = object dock-2-1", "close dock-2-1", "pose add 2 #00ff00"]);
  assert.ok(lines.includes("color #ff0000, index 0-1"), lines.join("\n"));
});

test("a closed pose renamed as an object takes its name keeps that it was: refused once a library scene takes it", () => {
  const { session, b, poseScenes } = docking();
  // `pose add 1 #ff0000 as hit`, `object snap = object hit`, `close hit`, `rename dock, hit`: the closed one hit-1,
  // the very name its line gives (pose 1 of hit).
  keepPose(session, b, 0, poseScenes[0], "#ff0000", "hit");
  const [dock, hit] = session.objects;
  session.copy("snap", selectAtoms(session.installed!, "object hit"),
    { text: "object hit", context: [], before: beside(dock, hit) });
  session.remove("hit");
  session.rename("dock", "hit");
  assert.deepEqual(session.closed.map(({ name, renamed }) => [name, renamed]), [["hit-1", true]]);
  const host = (scenes: string[]) => ({ session, docking: () => null, scenes: () => scenes, lines: NO_LINES });
  assert.ok(sessionLines(host([])).length > 0);
  assert.throws(() => sessionLines(host(["hit-1"])),
    { message: "hit-1 cannot be saved: a scene of the library is named hit-1 now" });
});

test("a kept pose's own rule on a copy's atoms too keeps them as a pose is shown: its line gives it back", async () => {
  const stage = new Stage({ redraw: () => undefined });
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const poseScenes = [0, 1, 2].map((k) => residuesOf(`pose${k}`, 10 * k, "UNL", "UNL"));
  const first = nameObject(poseScenes[0], "dock");
  session.install(first, [], [{ name: "dock", kind: "poses", scene: first, origin: { kind: "entry", entry: "dock" } }]);
  const none = () => undefined;
  const poses = new Poses({ stage, session, camera: new Camera(), aspect: () => 1,
    fetchPose: async (_, k) => poseScenes[k], drawAtoms: (scene, style, rules) => build(scene, style, rules),
    keepDrawn: none, frame: none, status: none, error: none });
  const { bounds } = first.header;
  const b: PoseBrowser = { name: "dock", list: { name: "dock", count: 3, receptor: false, poses: [] }, receptor: null,
    scenes: new Map(poseScenes.map((s, k) => [k, s])), requested: 0, shown: 0,
    loaded: { scene: first, style: session.style, atomBounds: bounds, bounds, reach: 0, timings: {} } as Loaded };
  poses.open(b);
  // `pose add 2 #123456`, `object snap = object dock-2`: the rule its own, on the copy's atoms too.
  keepPose(session, b, 1, poseScenes[1], "#123456");
  const [dock, kept] = session.objects;
  session.copy("snap", selectAtoms(session.installed!, "object dock-2"),
    { text: "object dock-2", context: ["pose 1"], before: beside(dock, kept) });
  assert.deepEqual([[...session.rules[0].mask], session.poseRuleOf(session.rules[0])], [[0, 0, 1, 1, 1, 1], kept.id]);
  const host = { session, docking: () => null, scenes: () => [], lines: NO_LINES };
  // `pose 3`: its text names the kept pose's atoms alone; the copy's, which it did not name, stay in it.
  const showing = poses.select(2);
  for (let i = 0; i < 1000 && !stage.present(); i++) await tick();
  assert.equal(await showing, 2);
  assert.deepEqual([[...session.rules[0].mask], session.poseRuleOf(session.rules[0])], [[0, 0, 1, 1, 1, 1], kept.id]);
  // `close dock`.
  session.remove("dock");
  const lines = sessionLines(host);
  assert.deepEqual(lines.slice(0, 5), ["open dock", "pose add 2 #123456", "pose 1", "object snap = object dock-2",
    "close dock"]);
  assert.ok(!lines.some((line) => line.startsWith("color ")), lines.join("\n"));
});

/** A pose of one residue UNL, a carbon then a hydrogen, 1 Å apart along x from `x`. */
function ligand(name: string, x: number): Scene {
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: 2, bonds: 0, residues: 1,
      bounds: [[x, 0, 0], [x + 1, 0, 0]], box: null, categories: ["other"],
      names: { atoms: ["C", "H"], residues: ["UNL"], chains: ["A"] }, arrays: {} },
    positions: Float32Array.from([x, 0, 0, x + 1, 0, 0]), elements: Uint8Array.from([6, 1]),
    categories: new Uint8Array(2), radii: Float32Array.from([1.7, 1.1]), residueIndex: new Uint32Array(2),
    bonds: new Uint32Array(0), atomNames: Uint16Array.from([0, 1]), residueNames: new Uint16Array(1),
    residueChains: new Uint16Array(1), residueNumbers: Int32Array.from([1]),
  }, name);
}

/**
 * A view of a real Session with a docking `dock` in the library (three poses of a carbon and a hydrogen) and the
 * commands a session's lines run, `pose N` and `pose add` among them, all sessions saved in `saved`.
 */
function dockView(saved: Map<string, string>) {
  const stage = new Stage({ redraw: () => undefined });
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.followLibrary(() => ["dock"]);
  const poseScenes = [0, 1, 2].map((k) => ligand(`pose${k}`, 10 * k));
  const commands = new Commands(), none = () => undefined;
  const poses = new Poses({ stage, session, camera: new Camera(), aspect: () => 1,
    fetchPose: async (_, k) => poseScenes[k], drawAtoms: (scene, style, rules) => build(scene, style, rules),
    keepDrawn: none, frame: none, status: none, error: none });
  /** The load the line dispatched last started: a pose shown. */
  let started: Promise<unknown> | null = null;
  registerSelectionCommands(commands, { session, addRule: (s, text, mask) => session.addRule(s, text, mask),
    removeRule: (k) => session.removeRule(k), resetRules: () => session.resetRules(), zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerSetCommands(commands, { session });
  const changeStyle = (style: typeof DEFAULT_STYLE) => session.setStyle(style);
  registerViewCommands(commands, { session, changeStyle, changeLook: (name) => session.setLook(name), looks: ["studio"] });
  registerThicknessCommand(commands, { session, changeStyle });
  registerSceneCommands(commands, { scenes: ["dock"], error: none, get objects() { return session.objects; },
    open: (name, as = name) => {
      poses.drop();
      const scene = nameObject(ligand("pose0", 0), as);
      session.install(scene, [], [{ name: as, kind: "poses", scene, origin: { kind: "entry", entry: name } }]);
      const { bounds } = scene.header;
      const rows = [0, 1, 2].map((index) => ({ index, title: "", score: null, atoms: 2, properties: {} }));
      poses.open({ name, list: { name, count: 3, receptor: false, poses: rows }, receptor: null,
        scenes: new Map(poseScenes.map((s, k) => [k, s])), requested: 0, shown: 0,
        loaded: { scene, style: session.style, atomBounds: bounds, bounds, reach: 0, timings: {} } as Loaded });
    },
    playback: { trajectory: null, seekTo: () => Promise.resolve(null), step: none, setPlaying: none },
    poses: { get browser() { return poses.browser; }, get order() { return poses.order; },
      start: (k) => {
        poses.start(k);
        started = poses.lastSelection;
      },
      add: async (k, colour, as) => keepPose(session, poses.browser!, k, poseScenes[k], colour ?? "#0080ff", as) },
    orbitals: () => null, chooseOrbital: none, chooseIso: none });
  registerObjectCommands(commands, { scenes: [{ name: "dock", kind: "poses" }],
    get objects() { return session.objects; }, add: () => Promise.reject(new Error("none")),
    close: (name) => {
      if (session.objects.find((o) => o.name === name)?.kind === "poses") poses.drop();
      session.remove(name);
    },
    rename: (name, to) => session.rename(name, to), setVisible: (name, visible) => session.setVisible(name, visible),
    frame: () => null, pose: () => (poses.browser ? { shown: poses.browser.shown, count: 3 } : null),
    choose: (selection) => chosen({ session }, selection),
    context: () => (poses.browser ? [`pose ${poses.browser.shown + 1}`] : []),
    copy: async (name, mask, made) => session.copy(name, mask, made) });
  const host = { session, docking: () => poses.browser, scenes: () => ["dock"], lines: NO_LINES };
  registerSessionCommands(commands, { ...host,
    dispatch: (line) => {
      started = null;
      // As the view dispatches a session's lines (app/index.ts).
      const result = commands.dispatch(line, "session" as string as CommandOrigin);
      return { result, load: started };
    },
    baseline: none,
    save: async (name, text) => {
      saved.set(name, text);
      return { saved: `/inbox/${name}.vitrall` };
    },
    read: async (name) => saved.get(name) ?? null, list: async () => [...saved.keys()] });
  /** Run a line, awaiting its later answer and the pose it showed: it must succeed. */
  const run = async (line: string) => {
    started = null;
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    if (result.later) assert.equal((await result.later).ok, true, line);
    const showing = started;
    if (showing) {
      for (let i = 0; i < 1000 && !stage.present(); i++) await tick();
      assert.notEqual(await showing, null, line);
    }
  };
  return { session, stage, commands, run, lines: () => sessionLines(host) };
}

/** Save the first view's session as `name`, open it on a second view through the commands: the same names, atoms,
 * rules and lines. */
async function dockRoundTrip(first: ReturnType<typeof dockView>, saved: Map<string, string>, name: string) {
  await first.run(`session save ${name}`);
  const second = dockView(saved);
  const result = second.commands.dispatch(`session open ${name}`, "console");
  assert.ok(result?.ok && result.later, JSON.stringify(result));
  // Its `pose N` lines wait for their pose drawn: each presented as a view's frame would.
  const answer: { value?: CommandResult } = {};
  void result.later.then((value) => {
    answer.value = value;
  });
  for (let i = 0; i < 10000 && !answer.value; i++) {
    await tick();
    second.stage.present();
  }
  assert.equal(answer.value?.ok, true, JSON.stringify(answer.value));
  // The rules' texts as they are written: one no words name comes back with its atoms' index ranges.
  const written = (session: Session) => ({ ...made(session), rules: made(session).rules.map((rule) =>
    ({ ...rule, text: keptText(session.installed!, rule.text, Uint8Array.from(rule.mask)) })) });
  assert.deepEqual(written(second.session), written(first.session));
  assert.deepEqual(second.session.closed.map((o) => o.name), first.session.closed.map((o) => o.name));
  assert.deepEqual(second.lines(), first.lines());
  return second;
}

test("a round trip: a closed pose's own rule, on a copy that took its name, is written among the rules", async () => {
  const saved = new Map<string, string>();
  const first = dockView(saved);
  for (const line of ["open dock", "pose add 2 #ff0000 as hit", "object tmp = object hit", "close hit",
    "object hit = object tmp and not elem H", "close tmp", "pose 3"]) await first.run(line);
  // The red rule's text no longer names hit once it was closed: the copy later given its name is not meant by it, and
  // the pose change leaves the rule on the carbon it held (dock's two atoms, then hit's one).
  const red = () => first.session.rules.map((r) => [r.text, [...r.mask]]);
  assert.deepEqual(red(), [["none and elem C", [0, 0, 1]]]);
  // The closed pose, hit-1 now, never gives back its rule: removed after its line, the rule written among the others.
  const lines = first.lines();
  assert.deepEqual(lines.slice(0, 8), ["open dock", "pose add 2 #ff0000 as hit-1", "remove 1", "pose 1",
    "object tmp = object hit-1", "close hit-1", "pose 1", "object hit = object tmp and not elem H"]);
  assert.ok(lines.includes("color #ff0000, index 2"), lines.join("\n"));
  await dockRoundTrip(first, saved, "r1");
  // The docking copied and closed as well: the rule still on hit's carbon.
  await first.run("object ref = object dock");
  await first.run("close dock");
  assert.deepEqual(red(), [["none and elem C", [1, 0, 0]]]);
  await dockRoundTrip(first, saved, "r2");
});
