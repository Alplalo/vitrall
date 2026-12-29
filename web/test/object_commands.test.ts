import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import type { Loaded } from "../src/app/content.ts";
import { Camera } from "../src/core/camera.ts";
import { ownersIn } from "../src/core/layout.ts";
import { nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { Commands } from "../src/session/commands.ts";
import { joinStopped } from "../src/session/joining.ts";
import { holderNames } from "../src/session/moving.ts";
import { type ObjectsHost, registerObjectCommands } from "../src/session/object_commands.ts";
import type { MadeFrom, Origin } from "../src/session/origin.ts";
import type { Playback } from "../src/session/playback.ts";
import { Poses } from "../src/session/pose_browser.ts";
import { registerSceneCommands } from "../src/session/scene_commands.ts";
import { reevaluateSelection } from "../src/session/scene_state.ts";
import { chosen, registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";

const SCENES = [
  { name: "lyso", kind: "structure" },
  { name: "cage", kind: "structure" },
  { name: "Lyso", kind: "structure" },
  { name: "membrane", kind: "trajectory" },
  { name: "vina", kind: "poses" },
  { name: "water", kind: "orbital" },
];
const LISTED = "lyso, cage, Lyso, membrane, vina or water";

type Open = [name: string, kind: string, atoms: number, visible?: boolean];

/** A host with the scenes above, the objects given open, the trajectory's frame shown (from 0) and frames, if any,
 * and the pose shown (from 0) and number of poses, if any, that records each call to its actions; `extra` gives it
 * more members, from the record of calls. */
function fakeHost(open: Open[] = [["lyso", "structure", 1001]], scenes = SCENES,
  frame: { shown: number; frames: number } | null = null, pose: { shown: number; count: number } | null = null,
  extra: (calls: unknown[][]) => Partial<ObjectsHost> = () => ({})) {
  const calls: unknown[][] = [];
  const host: ObjectsHost = {
    ...extra(calls),
    scenes,
    objects: open.map(([name, kind, atoms, visible], k) => ({ id: k + 1, name, kind, visible: visible ?? true,
      scene: { header: { atoms } }, origin: { kind: "entry", entry: name } })),
    add: (name, as) => { calls.push(as === undefined ? ["add", name] : ["add", name, as]); },
    close: (name) => { calls.push(["close", name]); },
    rename: (name, to) => { calls.push(["rename", name, to]); },
    setVisible: (name, visible) => { calls.push(["setVisible", name, visible]); },
    frame: () => frame,
    pose: () => pose,
    choose: () => { throw new Error("nothing to choose"); },
    context: () => [],
    copy: () => { throw new Error("nothing to copy"); },
    holders: () => [],
    move: () => { throw new Error("nothing to move"); },
  };
  const commands = new Commands();
  registerObjectCommands(commands, host);
  return { commands, calls };
}

/** The error a line comes to. */
function error(message: string, position: number) {
  return { ok: false, message, position };
}

test("the object commands are registered in order, and their names are free of the others'", () => {
  assert.deepEqual(fakeHost().commands.names(), ["add", "close", "rename", "object", "objects"]);
  const commands = new Commands();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const none = () => undefined;
  registerSelectionCommands(commands, { session, addRule: none, removeRule: none, resetRules: none, zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerViewCommands(commands, { session, changeStyle: none, changeLook: none, looks: ["studio"] });
  registerSceneCommands(commands, { scenes: [], open: none,
    playback: { trajectory: null, seekTo: () => Promise.resolve(null), step: none, setPlaying: none },
    poses: { browser: null, order: "file", start: none, add: () => Promise.reject(new Error("none")) }, objects: [],
    orbitals: () => null, chooseOrbital: none, chooseIso: none, error: none });
  // The Session's objects fit the host.
  registerObjectCommands(commands, { scenes: [], objects: session.objects, add: none, close: none, rename: none,
    setVisible: none, frame: () => null, pose: () => null });
  assert.deepEqual(commands.names().slice(-5), ["add", "close", "rename", "object", "objects"]);
  assert.deepEqual(commands.dispatch("objects", "console"), { ok: true, text: "no objects are open" });
});

test("add adds a structure of the list to structures, matched exactly", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["cage", "structure", 304]]);
  assert.deepEqual(commands.dispatch("add Lyso", "console"), { ok: true, text: "adding Lyso" });
  assert.deepEqual(commands.dispatch("  ADD   Lyso ", "console"), { ok: true, text: "adding Lyso" });
  assert.deepEqual(calls, [["add", "Lyso"], ["add", "Lyso"]]);
});

test("add needs one scene name of the list", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("add", "console"), error(`'add' needs a scene name: ${LISTED}`, 3));
  assert.deepEqual(commands.dispatch("add  ", "console"), error(`'add' needs a scene name: ${LISTED}`, 5));
  assert.deepEqual(commands.dispatch("add LYSO", "console"), error(`unknown scene 'LYSO': ${LISTED}`, 4));
  assert.deepEqual(commands.dispatch("add  nowhere x", "console"), error(`unknown scene 'nowhere': ${LISTED}`, 5));
  assert.deepEqual(commands.dispatch("add cage  two values", "console"),
    error("'add' takes one value, found 'two values'", 10));
  assert.deepEqual(calls, []);
});

test("add lists one, two or three scenes as alternatives", () => {
  const one = fakeHost([], [{ name: "a", kind: "structure" }]).commands;
  assert.deepEqual(one.dispatch("add", "console"), error("'add' needs a scene name: a", 3));
  const two = fakeHost([], [{ name: "a", kind: "structure" }, { name: "b", kind: "poses" }]).commands;
  assert.deepEqual(two.dispatch("add", "console"), error("'add' needs a scene name: a or b", 3));
  assert.deepEqual(two.dispatch("add c", "console"), error("unknown scene 'c': a or b", 4));
  const three = fakeHost([], [{ name: "a", kind: "structure" }, { name: "b", kind: "poses" },
    { name: "c", kind: "orbital" }]).commands;
  assert.deepEqual(three.dispatch("add", "console"), error("'add' needs a scene name: a, b or c", 3));
});

test("add adds a trajectory to structures, and structures to a trajectory", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["cage", "structure", 304]]);
  assert.deepEqual(commands.dispatch("add membrane", "console"), { ok: true, text: "adding membrane" });
  const onTrajectory = fakeHost([["membrane", "trajectory", 9000]]);
  assert.deepEqual(onTrajectory.commands.dispatch("add cage", "console"), { ok: true, text: "adding cage" });
  const among = fakeHost([["lyso", "structure", 1001], ["membrane", "trajectory", 9000]]);
  assert.deepEqual(among.commands.dispatch("add Lyso", "console"), { ok: true, text: "adding Lyso" });
  assert.deepEqual(calls, [["add", "membrane"]]);
  assert.deepEqual(onTrajectory.calls, [["add", "cage"]]);
  assert.deepEqual(among.calls, [["add", "Lyso"]]);
});

test("add adds structures and a trajectory beside a docking", () => {
  const poses = fakeHost([["vina", "poses", 50]]);
  assert.deepEqual(poses.commands.dispatch("add cage", "console"), { ok: true, text: "adding cage" });
  assert.deepEqual(poses.commands.dispatch("add membrane", "console"), { ok: true, text: "adding membrane" });
  assert.deepEqual(poses.calls, [["add", "cage"], ["add", "membrane"]]);
  const among = fakeHost([["vina", "poses", 50], ["cage", "structure", 304], ["membrane", "trajectory", 9000]]);
  assert.deepEqual(among.commands.dispatch("add lyso", "console"), { ok: true, text: "adding lyso" });
  assert.deepEqual(among.calls, [["add", "lyso"]]);
});

test("add refuses an object open already, a scene neither a structure nor a trajectory, a second trajectory, " +
  "and adding to an orbital", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["cage", "structure", 304]]);
  assert.deepEqual(commands.dispatch("add  cage", "console"), error("'cage' is already open", 5));
  assert.deepEqual(commands.dispatch("add vina", "console"),
    error("only structures and trajectories can be added for now; 'vina' is a poses", 4));
  assert.deepEqual(commands.dispatch("add water", "console"),
    error("only structures and trajectories can be added for now; 'water' is a orbital", 4));
  assert.deepEqual(calls, []);

  const scenes = [...SCENES, { name: "md", kind: "trajectory" }];
  const trajectory = fakeHost([["lyso", "structure", 1001], ["membrane", "trajectory", 9000]], scenes);
  assert.deepEqual(trajectory.commands.dispatch("add  md", "console"),
    error("only one trajectory can be open at a time; 'membrane' is open", 5));
  assert.deepEqual(trajectory.commands.dispatch("add membrane", "console"), error("'membrane' is already open", 4));
  assert.deepEqual(trajectory.calls, []);

  const orbital = fakeHost([["water", "orbital", 3]]);
  assert.deepEqual(orbital.commands.dispatch("add lyso", "console"),
    error("objects cannot be added to an orbital for now; 'water' is one", 0));
  assert.deepEqual(orbital.commands.dispatch("add membrane", "console"),
    error("objects cannot be added to an orbital for now; 'water' is one", 0));
  assert.deepEqual(orbital.commands.dispatch("add  water", "console"), error("'water' is already open", 5));
  assert.deepEqual(orbital.commands.dispatch("add vina", "console"),
    error("only structures and trajectories can be added for now; 'vina' is a poses", 4));
  assert.deepEqual(orbital.calls, []);

  const poses = fakeHost([["vina", "poses", 50]]);
  assert.deepEqual(poses.commands.dispatch("add vina", "console"), error("'vina' is already open", 4));
  assert.deepEqual(poses.commands.dispatch("add water", "console"),
    error("only structures and trajectories can be added for now; 'water' is a orbital", 4));
  assert.deepEqual(poses.calls, []);

  const mixed = fakeHost([["vina", "poses", 50], ["lyso", "structure", 1001], ["membrane", "trajectory", 9000]], scenes);
  assert.deepEqual(mixed.commands.dispatch("add membrane", "console"), error("'membrane' is already open", 4));
  assert.deepEqual(mixed.commands.dispatch("add water", "console"),
    error("only structures and trajectories can be added for now; 'water' is a orbital", 4));
  assert.deepEqual(mixed.commands.dispatch("add md", "console"),
    error("only one trajectory can be open at a time; 'membrane' is open", 4));
  assert.deepEqual(mixed.calls, []);
});

test("add NAME as NEW names what it adds, a scene already open too; NEW refused at NEW, NAME as before", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["wt", "structure", 304]]);
  assert.deepEqual(commands.dispatch("add lyso as ref", "console"), { ok: true, text: "adding lyso as ref" });
  assert.deepEqual(commands.dispatch(" ADD  lyso  AS  two ", "console"), { ok: true, text: "adding lyso as two" });
  assert.deepEqual(commands.dispatch("add cage as cage", "console"), { ok: true, text: "adding cage as cage" });
  assert.deepEqual(calls, [["add", "lyso", "ref"], ["add", "lyso", "two"], ["add", "cage", "cage"]]);
  for (const [line, message, position] of [
    ["add lyso as wt", "'wt' is already open", 12],
    ["add lyso as lyso", "'lyso' is already open", 12],
    ["add lyso as cage", "'cage' names a scene of the library: choose another name", 12],
    ["add lyso as a b", "'a b' cannot name an object: no whitespace, '(' or ')'", 12],
    ["add lyso as Or", "'Or' cannot name an object", 12],
    ["add lyso as", "'as' needs a name after it", 11],
    ["add lyso asa", "'add' takes one value, found 'asa'", 9],
    ["add nowhere as x", `unknown scene 'nowhere': ${LISTED}`, 4],
    // The entry's own refusals stay.
    ["add vina as v", "only structures and trajectories can be added for now; 'vina' is a poses", 4],
  ] as const) assert.deepEqual(commands.dispatch(line, "console"), error(message, position), line);
  assert.equal(calls.length, 3);
  assert.equal(commands.describe("add")?.split("\n")[0], "add NAME|CODE [as NEW]");
});

/** A host that downloads PDB entries, recording each call; its lines from a session when `session` says so. */
function downloadingHost(scenes = SCENES, session = false) {
  return fakeHost([["lyso", "structure", 1001]], scenes, null, null, (calls) => ({
    download: (code, add) => { calls.push(["download", code, add]); },
    fromSession: () => session,
  }));
}

test("add CODE: a listed name as now; a code of a listed scene, in any case, adds it; else it is downloaded", () => {
  const scenes = [...SCENES, { name: "1crn", kind: "structure" }, { name: "4G73", kind: "structure" }];
  const { commands, calls } = downloadingHost(scenes);
  assert.deepEqual(commands.dispatch("add cage", "console"), { ok: true, text: "adding cage" });
  assert.deepEqual(commands.dispatch("add 1crn", "console"), { ok: true, text: "adding 1crn" });
  assert.deepEqual(commands.dispatch("add 4g73", "console"), { ok: true, text: "adding 4G73" });
  assert.deepEqual(commands.dispatch("add 4G73 as x", "console"), { ok: true, text: "adding 4G73 as x" });
  assert.deepEqual(calls, [["add", "cage"], ["add", "1crn"], ["add", "4G73"], ["add", "4G73", "x"]]);
  calls.length = 0;
  assert.deepEqual(commands.dispatch("add 1l2y", "console"), { ok: true, text: "downloading 1L2Y from the RCSB PDB" });
  assert.deepEqual(calls, [["download", "1L2Y", true]]);
});

test("add CODE: refused with as, from a session, and for a word that is not a code", () => {
  const { commands, calls } = downloadingHost();
  assert.deepEqual(commands.dispatch("add 1l2y as x", "console"),
    error("a PDB entry opens under its code: open it, then rename it", 12));
  assert.deepEqual(commands.dispatch("add 1l2y two", "console"), error("'add' takes one value, found 'two'", 9));
  assert.deepEqual(commands.dispatch("add nowhere", "console"),
    error(`unknown scene 'nowhere': lyso, cage, Lyso, membrane, vina, water or a PDB code to download from the RCSB PDB`,
      4));
  // A session's line never downloads: an unknown name is refused as before.
  const session = downloadingHost(SCENES, true);
  assert.deepEqual(session.commands.dispatch("add 1l2y", "console"), error(`unknown scene '1l2y': ${LISTED}`, 4));
  assert.deepEqual(session.commands.dispatch("add 1l2y as x", "console"), error(`unknown scene '1l2y': ${LISTED}`, 4));
  // Nor does a host without download.
  const bare = fakeHost();
  assert.deepEqual(bare.commands.dispatch("add 1l2y", "console"), error(`unknown scene '1l2y': ${LISTED}`, 4));
  assert.deepEqual(calls, []);
  assert.deepEqual(session.calls, []);
  assert.deepEqual(bare.calls, []);
});

test("rename OLD, NEW renames an object of any kind, split at the last comma", () => {
  const { commands, calls } = fakeHost([["mine", "poses", 10], ["cage", "structure", 304], ["a,b", "structure", 3]]);
  assert.deepEqual(commands.dispatch("rename mine, d", "console"), { ok: true, text: "rename · mine → d" });
  assert.deepEqual(commands.dispatch("  RENAME  cage ,best  ", "console"), { ok: true, text: "rename · cage → best" });
  assert.deepEqual(commands.dispatch("rename a,b, c", "console"), { ok: true, text: "rename · a,b → c" });
  assert.deepEqual(calls, [["rename", "mine", "d"], ["rename", "cage", "best"], ["rename", "a,b", "c"]]);
  assert.equal(commands.describe("rename")?.split("\n")[0], "rename OLD, NEW");
});

test("rename refuses a name missing at its place, OLD at OLD and NEW at NEW", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["wt", "structure", 304]]);
  for (const [line, message, position] of [
    ["rename", "'rename' needs an object name, a comma and its new name", 6],
    ["rename , x", "'rename' needs an object name, a comma and its new name", 7],
    ["rename lyso", "'rename' needs a comma and a new name after 'lyso'", 11],
    ["rename lyso, ", "'rename' needs a comma and a new name after 'lyso'", 13],
    ["rename  Lyso, a b", "no object 'Lyso' is open: lyso or wt", 8],
    ["rename lyso, wt", "'wt' is already open", 13],
    ["rename lyso, lyso", "'lyso' is already open", 13],
    ["rename lyso,  cage", "'cage' names a scene of the library: choose another name", 14],
    ["rename lyso, a b", "'a b' cannot name an object: no whitespace, '(' or ')'", 13],
    ["rename lyso, a(b", "'a(b' cannot name an object: no whitespace, '(' or ')'", 13],
    ["rename lyso, AND", "'AND' cannot name an object", 13],
    ["rename lyso, x*", "'x*' cannot name an object", 13],
    ["rename lyso, x=y", "'x=y' cannot name an object", 13],
  ] as const) assert.deepEqual(commands.dispatch(line, "console"), error(message, position), line);
  assert.deepEqual(calls, []);
});

test("an object takes back its entry's name, and no copy nor pose takes a scene's", () => {
  const { session, commands } = copyHost(undefined, { scenes: SCENES });
  session.rename("tryp", "wt");
  session.add({ name: "ref", kind: "structure", scene: sceneOf(2), origin: { kind: "entry", entry: "lyso" } });
  session.add({ name: "p", kind: "pose", scene: sceneOf(2),
    origin: { kind: "pose", docking: "lyso", pose: 0, colour: "#2a9d8f" } });
  assert.deepEqual(commands.dispatch("rename p, lyso", "console"),
    error("'lyso' names a scene of the library: choose another name", 10));
  assert.deepEqual(commands.dispatch("rename ref, lyso", "console"), { ok: true, text: "rename · ref → lyso" });
  assert.deepEqual(session.objects.map((o) => o.name), ["wt", "cage", "lyso", "p"]);
});

test("close closes an object open, matched exactly", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["cage", "structure", 304]]);
  assert.deepEqual(commands.dispatch("close cage", "console"), { ok: true, text: "closed cage" });
  assert.deepEqual(commands.dispatch(" CLOSE  lyso  ", "console"), { ok: true, text: "closed lyso" });
  assert.deepEqual(calls, [["close", "cage"], ["close", "lyso"]]);
});

test("close needs one object name, of an object open and not the only one", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["cage", "structure", 304]]);
  assert.deepEqual(commands.dispatch("close", "console"), error("'close' needs an object name: lyso or cage", 5));
  assert.deepEqual(commands.dispatch("close ", "console"), error("'close' needs an object name: lyso or cage", 6));
  assert.deepEqual(commands.dispatch("close cage  lyso", "console"), error("'close' takes one value, found 'lyso'", 12));
  assert.deepEqual(commands.dispatch("close  Lyso", "console"), error("no object 'Lyso' is open: lyso or cage", 7));
  assert.deepEqual(calls, []);

  const one = fakeHost([["lyso", "structure", 1001]]);
  assert.deepEqual(one.commands.dispatch("close", "console"), error("'close' needs an object name: lyso", 5));
  assert.deepEqual(one.commands.dispatch("close cage", "console"), error("no object 'cage' is open: lyso", 6));
  assert.deepEqual(one.commands.dispatch("close  lyso", "console"),
    error("'lyso' is the only object; open another scene in its place", 7));
  assert.deepEqual(one.calls, []);

  const three = fakeHost([["a", "structure", 1], ["b", "structure", 2], ["c", "structure", 3]]);
  assert.deepEqual(three.commands.dispatch("close", "console"), error("'close' needs an object name: a, b or c", 5));
  assert.deepEqual(three.commands.dispatch("close d", "console"), error("no object 'd' is open: a, b or c", 6));

  const none = fakeHost([]);
  assert.deepEqual(none.commands.dispatch("close", "console"), error("'close' needs an object name: none is open", 5));
  assert.deepEqual(none.commands.dispatch("close lyso", "console"), error("no object 'lyso' is open", 6));
  assert.deepEqual(none.calls, []);
});

test("object shows or hides an object open, on and off in any case", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["cage", "structure", 304]]);
  assert.deepEqual(commands.dispatch("object cage off", "console"), { ok: true, text: "cage hidden" });
  assert.deepEqual(commands.dispatch("  OBJECT  cage  On ", "console"), { ok: true, text: "cage shown" });
  assert.deepEqual(commands.dispatch("object lyso OFF", "console"), { ok: true, text: "lyso hidden" });
  // The only object can be hidden.
  const one = fakeHost([["lyso", "structure", 1001]]);
  assert.deepEqual(one.commands.dispatch("object lyso off", "console"), { ok: true, text: "lyso hidden" });
  assert.deepEqual(calls, [["setVisible", "cage", false], ["setVisible", "cage", true], ["setVisible", "lyso", false]]);
  assert.deepEqual(one.calls, [["setVisible", "lyso", false]]);
});

test("object needs an object name open and on or off", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["cage", "structure", 304]]);
  assert.deepEqual(commands.dispatch("object", "console"), error("'object' needs an object name and on or off", 6));
  assert.deepEqual(commands.dispatch("object  ", "console"), error("'object' needs an object name and on or off", 8));
  assert.deepEqual(commands.dispatch("object cage", "console"), error("'object' needs on or off after the name", 11));
  assert.deepEqual(commands.dispatch("object cage ", "console"), error("'object' needs on or off after the name", 12));
  assert.deepEqual(commands.dispatch("object cage  yes", "console"), error("'yes' is not on or off", 13));
  assert.deepEqual(commands.dispatch("object cage of more", "console"), error("'of' is not on or off", 12));
  assert.deepEqual(commands.dispatch("object cage on  and more", "console"),
    error("'object' takes two values, found 'and more'", 16));
  assert.deepEqual(commands.dispatch("object Cage on", "console"), error("no object 'Cage' is open: lyso or cage", 7));
  assert.deepEqual(calls, []);

  const none = fakeHost([]);
  assert.deepEqual(none.commands.dispatch("object lyso off", "console"), error("no object 'lyso' is open", 7));
  assert.deepEqual(none.calls, []);
});

/** A scene of this many carbon atoms in one residue, as a selection reads it. */
function sceneOf(atoms: number): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "s", atoms, bonds: 0, residues: 1,
      bounds: [[0, 0, 0], [atoms, 0, 0]], box: null, categories: ["ligand"],
      names: { atoms: ["C"], residues: ["BEN"], chains: ["A"] }, arrays: {} },
    positions: Float32Array.from({ length: atoms * 3 }, (_, i) => (i % 3 === 0 ? i / 3 : 0)),
    elements: new Uint8Array(atoms).fill(6), categories: new Uint8Array(atoms), radii: new Float32Array(atoms).fill(1.7),
    residueIndex: new Uint32Array(atoms), bonds: new Uint32Array(0), atomNames: new Uint16Array(atoms),
    residueNames: new Uint16Array(1), residueChains: new Uint16Array(1), residueNumbers: new Int32Array([1]),
  };
}

/**
 * The object commands on a real session holding `tryp` (4 atoms) and `cage` (2), SEL chosen as the app chooses it,
 * copies recorded and made as the session makes them (or failing with `fails`).
 */
function copyHost(fails?: string, extra: Partial<ObjectsHost> = {}) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const tryp = sceneOf(4), cage = sceneOf(2);
  session.install(tryp, [], [{ name: "tryp", kind: "structure", scene: tryp }]);
  session.add({ name: "cage", kind: "structure", scene: cage });
  const copies: { name: string; mask: number[]; made: MadeFrom; scene: Scene }[] = [];
  const moves: typeof copies = [];
  const none = () => undefined;
  const host: ObjectsHost = {
    scenes: [], get objects() { return session.objects; }, add: none, close: none, frame: () => null, pose: () => null,
    setVisible: (name, visible) => session.setVisible(name, visible),
    rename: (name, to) => session.rename(name, to),
    choose: (selection) => chosen({ session }, selection),
    context: () => ["pose 3", "align off", "frame 2"],
    copy: async (name, mask, made, scene) => {
      copies.push({ name, mask: [...mask], made, scene });
      if (fails) throw new Error(fails);
      return session.copy(name, mask, made);
    },
    holders: (mask, scene) => holderNames(session.objects, ownersIn(scene, session.objects), mask),
    move: async (name, pick) => {
      const { mask, made } = pick();
      moves.push({ name, mask: [...mask], made, scene: session.installed! });
      if (fails) throw new Error(fails);
      return session.move(name, mask, made);
    },
    ...extra,
  };
  const commands = new Commands();
  registerObjectCommands(commands, host);
  return { session, commands, copies, moves };
}

test("object NAME = SEL copies SEL's atoms, answered now and once made", async () => {
  const { session, commands, copies } = copyHost();
  const scene = session.installed;
  const result = commands.dispatch("object lig = object tryp and index 1-2", "console");
  assert.ok(result?.ok);
  assert.equal(result.text, "copying 2 atoms to lig");
  assert.deepEqual(await result.later, { ok: true, text: "object lig · 2 atoms copied from tryp" });
  assert.deepEqual(copies, [{ name: "lig", mask: [0, 1, 1, 0, 0, 0], scene,
    made: { text: "object tryp and index 1-2", before: [{ id: 1, name: "tryp" }, { id: 2, name: "cage" }],
      context: ["pose 3", "align off", "frame 2"] } }]);
  assert.equal(copies[0].scene, scene);
  // Any spaces around '='; the objects the atoms came from, in order, the copy among them.
  const two = commands.dispatch("  OBJECT two=index 3-4  ", "console");
  assert.ok(two?.ok);
  assert.deepEqual(await two.later, { ok: true, text: "object two · 2 atoms copied from tryp and cage" });
  assert.deepEqual([copies[1].name, copies[1].made.text, copies[1].made.before],
    ["two", "index 3-4", session.objects.slice(0, 3).map(({ id, name }) => ({ id, name }))]);
  const three = commands.dispatch("object all3 = index 0 4 6", "console");
  assert.ok(three?.ok);
  assert.deepEqual(await three.later, { ok: true, text: "object all3 · 3 atoms copied from tryp, cage and lig" });
  // The other form is as it was, on a copy too.
  assert.deepEqual(commands.dispatch("object lig off", "console"), { ok: true, text: "lig hidden" });
});

test("a copy keeps its selection's text while it selects those atoms, else their index ranges", async () => {
  const { session, commands, copies } = copyHost();
  const texts = async (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, line);
    await result.later;
    return copies[copies.length - 1].made.text;
  };
  const scene = session.installed!;
  const held = (text: string, ...mask: number[]) =>
    session.setSelection({ scene: session.installed!, mask: new Uint8Array(mask), atoms: 2, residues: 1, text });
  held("index 0-1", 1, 1, 0, 0, 0, 0);
  assert.equal(await texts("object a = selected"), "index 0-1"); // the selection's own text
  assert.equal(scene.header.atoms, 6);
  // A selection whose text no longer selects its atoms (a `within` fixed at another frame), or none at all.
  held("within 1 of index 5", 1, 1, 0, 1, 0, 0, 0, 0);
  assert.equal(await texts("object b = selected"), "index 0-1 3");
  session.setSelection({ scene: session.installed!, mask: new Uint8Array([0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]), atoms: 1,
    residues: 1, text: "(" });
  assert.equal(await texts("object c = selected"), "index 2");
  // `selected` and a set's name inside a longer one: their texts in their place, no name kept.
  session.defineSet("pocket", { scene: session.installed!, mask: new Uint8Array(12).fill(1, 0, 2), atoms: 2, residues: 1,
    text: "index 0-1" });
  assert.equal(await texts("object d = pocket and index 1"), "(index 0-1) and index 1");
  // A text whose atoms depend on positions (within, helix, sheet, coil) is written by index even while it selects
  // them: the session may read it at another frame, or on a secondary structure computed at another.
  const n = session.installed!.header.atoms;
  assert.equal(await texts("object e = index 1 and within 0.5 of index 1"), "index 1");
  assert.equal(await texts(`object f = index ${n - 1} or coil`), `index ${n - 1}`);
});

test("a copy's texts go on selecting the atoms copied once an object takes a name they would match", async () => {
  const context = (fit: string) => ["align off", "frame 1", `align ${fit}`, "frame 2"];
  for (const [text, now] of [["object tr*", "object tryp"], ["not object tr*", "not object tryp"],
    ["index 0-3 or object tr2", "index 0-3 or none"], ["object tryp", "object tryp"]]) {
    const { session, commands, copies } = copyHost(undefined, { context: () => context("object tr*") });
    const result = commands.dispatch(`object part = ${text}`, "console");
    assert.ok(result?.ok);
    await result.later;
    const written = () => {
      const { origin } = session.objects[2];
      assert.ok(origin.kind === "copy");
      return { text: origin.made.text, context: origin.made.context };
    };
    assert.deepEqual(written(), { text, context: context("object tr*") });
    session.rename("cage", "tr2");
    assert.deepEqual(written(), { text: now, context: context("object tryp") });
    const again = copyHost();
    again.session.rename("cage", "tr2");
    assert.equal(again.commands.dispatch(`object part = ${written().text}`, "console")?.ok, true);
    assert.deepEqual(again.copies[0].mask, copies[0].mask);
  }
});

test("object NAME = SEL refuses a line with no name, a name no object takes, and no selection", () => {
  const { commands, copies } = copyHost();
  const refusals: [string, string, number][] = [
    ["object = resn BEN", "'object' needs a name before '='", 7],
    ["object  =", "'object' needs a name before '='", 8],
    ["object a(b = resn BEN", "'a(b' cannot name an object: no whitespace, '(' or ')'", 7],
    ["object  a b = resn BEN", "'a b' cannot name an object: no whitespace, '(' or ')'", 8],
    ["object a) =", "'a)' cannot name an object: no whitespace, '(' or ')'", 7],
    ["object or = resn BEN", "'or' cannot name an object", 7],
    ["object a,b = resn BEN", "'a,b' cannot name an object", 7],
    ["object x* = resn BEN", "'x*' cannot name an object", 7],
    ["object lig =", "'object' needs a selection after '='", 12],
    ["object lig =  ", "'object' needs a selection after '='", 14],
  ];
  for (const [line, message, position] of refusals) {
    assert.deepEqual(commands.dispatch(line, "console"), error(message, position), line);
  }
  // The selection's own errors, at their place in the line.
  const bad = commands.dispatch("object lig =  resn BEN and", "console");
  assert.ok(bad && !bad.ok && bad.position >= 14);
  const unknown = commands.dispatch("object lig = nothere", "console");
  assert.ok(unknown && !unknown.ok && unknown.position === 13);
  assert.deepEqual(commands.dispatch("object lig = selected", "console"), error("there is no selection", 13));
  assert.deepEqual(copies, []);
});

test("object NAME = SEL refuses a name open, a selection of no atoms, and a copy beside an orbital", () => {
  const { session, commands, copies } = copyHost();
  assert.deepEqual(commands.dispatch("object  tryp = resn BEN", "console"), error("'tryp' is already open", 8));
  assert.deepEqual(commands.dispatch("object lig =  resn XYZ ", "console"), error("'resn XYZ' selects no atoms", 14));
  assert.deepEqual(session.objects.map((o) => o.name), ["tryp", "cage"]);
  assert.deepEqual(copies, []);
  const orbital = fakeHost([["water", "orbital", 3]]);
  assert.deepEqual(orbital.commands.dispatch("object lig = all", "console"),
    error("objects cannot be made beside an orbital for now; 'water' is one", 0));
  assert.deepEqual(orbital.calls, []);
});

test("object NAME = SEL refuses a scene's name, and a copy while a docking or a trajectory is still opening", () => {
  const listed = copyHost(undefined, { scenes: [{ name: "lig", kind: "structure" }] });
  assert.deepEqual(listed.commands.dispatch("object lig = resn BEN", "console"),
    error("'lig' names a scene of the library: choose another name", 7));
  assert.deepEqual(listed.copies, []);
  for (const kind of ["poses", "trajectory"]) {
    const opening = copyHost(undefined, { objects: [{ id: 1, name: "dock", kind, visible: true,
      scene: { header: { atoms: 6 } }, origin: { kind: "entry", entry: "dock" } }] });
    assert.deepEqual(opening.commands.dispatch("object lig = all", "console"),
      error("'dock' is still opening: copy once it is shown", 0));
    assert.deepEqual(opening.copies, []);
  }
  // Shown (the pose browser or the playback open), a docking or a trajectory is copied from.
  const docking = copyHost(undefined, { pose: () => ({ shown: 2, count: 9 }), objects: [
    { id: 1, name: "tryp", kind: "poses", visible: true, scene: { header: { atoms: 4 } },
      origin: { kind: "entry", entry: "tryp" } },
    { id: 2, name: "cage", kind: "structure", visible: true, scene: { header: { atoms: 2 } },
      origin: { kind: "entry", entry: "cage" } }] });
  assert.equal(docking.commands.dispatch("object lig = resn BEN", "console")?.ok, true);
  assert.equal(docking.copies.length, 1);
});

test("a copy that fails later is the line's failure, with its message", async () => {
  const { session, commands } = copyHost("the scene changed before lig was made");
  const result = commands.dispatch("object lig = index 0", "console");
  assert.ok(result?.ok);
  assert.equal(result.text, "copying 1 atoms to lig");
  assert.deepEqual(await result.later, error("the scene changed before lig was made", 0));
  assert.equal(session.objects.length, 2);
});

// The view's objects import the shaders' text, which the bundle inlines: read here as text too, before their import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

/** The view's own copy (createObjectsView) on a real Stage, Session, Camera and Poses, with no GPU: a docking of two
 * poses, pose 1 shown (4 atoms), its second pose (2 atoms) cached; its entry is `dock`, its object's name `name`. */
async function viewHost(name = "dock") {
  const { createObjectsView } = await import("../src/app/objects.ts");
  const stage = new Stage({ redraw: () => undefined });
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const camera = new Camera();
  const first = nameObject(sceneOf(4), name);
  session.install(first, [], [{ name, kind: "poses", scene: first, origin: { kind: "entry", entry: "dock" } }]);
  const errors: unknown[] = [], none = () => undefined;
  const poses = new Poses({ stage, session, camera, aspect: () => 1, fetchPose: async () => sceneOf(2),
    drawAtoms: (scene, style, rules) => build(scene, style, rules), keepDrawn: none, frame: none, status: none,
    error: (e) => errors.push(e) });
  const { bounds } = first.header;
  poses.open({ name: "dock", list: { name: "dock", count: 2, receptor: false, poses: [] }, receptor: null,
    scenes: new Map([[0, first], [1, sceneOf(2)]]), requested: 0, shown: 0,
    loaded: { scene: first, style: session.style, atomBounds: bounds, bounds, reach: 0, timings: {} } as Loaded });
  const status = { textContent: "" }, scenes = [{ name: "dock", kind: "poses" }];
  const view = createObjectsView({ renderer: { setAtoms: none } as unknown as Renderer, camera, session, stage,
    playback: {} as Playback, poses, scenes, resetDrawn: none, restyle: none,
    status: status as unknown as HTMLElement });
  return { stage, session, camera, poses, view, errors, status, scenes };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The scene as the server sends it (decodeScene reads it back). */
function encoded(scene: Scene): ArrayBuffer {
  const arrays: [string, string, ArrayBufferView][] = [["positions", "f4", scene.positions],
    ["elements", "u1", scene.elements], ["categories", "u1", scene.categories], ["radii", "f4", scene.radii],
    ["residue_index", "u4", scene.residueIndex], ["bonds", "u4", scene.bonds], ["atom_names", "u2", scene.atomNames],
    ["residue_names", "u2", scene.residueNames], ["residue_chains", "u2", scene.residueChains],
    ["residue_numbers", "i4", scene.residueNumbers]];
  const buffer = new ArrayBuffer(8192), bytes = new Uint8Array(buffer), words = new DataView(buffer);
  const header = { ...scene.header, arrays: {} as Scene["header"]["arrays"] };
  let offset = 4096; // past the header
  for (const [name, dtype, array] of arrays) {
    bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
    header.arrays[name] = { offset, dtype, shape: [array.byteLength / Number(dtype[1])] };
    offset += Math.ceil(array.byteLength / 8) * 8;
  }
  const text = new TextEncoder().encode(JSON.stringify(header));
  assert.ok(text.length <= 4096 - 12 && offset <= buffer.byteLength);
  bytes.set(new TextEncoder().encode("VTRL"));
  words.setUint32(4, scene.header.version, true);
  words.setUint32(8, text.length, true);
  bytes.set(text, 12);
  return buffer;
}

/** A server of scenes of 2 atoms for the test's length, each answer held until release(); the paths asked for. */
function heldScenes(t: TestContext) {
  const asked: string[] = [], held: ((response: Response) => void)[] = [];
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "location"); });
  t.mock.method(globalThis, "fetch", (path: string) => {
    asked.push(path);
    return new Promise<Response>((resolve) => { held.push(resolve); });
  });
  return { asked, release: () => { held.shift()!(new Response(encoded(sceneOf(2)))); } };
}

test("a scene with a trajectory keeps its styling, whatever its object's name; with a pose left first, none", async (t) => {
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "location"); });
  t.mock.method(globalThis, "fetch", async () => new Response(encoded(sceneOf(2))));
  const { createOpening } = await import("../src/app/opening.ts");
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), camera = new Camera(), none = () => undefined;
  const element = () => ({}) as unknown as HTMLElement;
  const opening = createOpening({ camera, session, aspect: () => 1, resetDrawn: none, restyle: none, redraws: () => 0,
    renderer: { dropMeshes: none, setAtoms: none, device: { queue: { onSubmittedWorkDone: async () => undefined } } } as
      unknown as Renderer,
    stage: new Stage({ redraw: none }), playback: { setPlaying: none, close: none } as unknown as Playback,
    poses: { drop: none } as unknown as Poses, framedBounds: (_scene, _style, _rules, bounds) => bounds, note: none,
    status: element(), scenes: ["lyso", "cage", "OR"].map((name) => ({ name, kind: "trajectory" })), orbitalPanel: element(),
    orbitalSelect: element() as HTMLSelectElement, isoInput: element() as HTMLInputElement, syncButtons: none, parts: () => [] });
  await opening.open("lyso", { as: "mine" });
  session.setStyle({ ...session.style, thickness: 2 });
  await opening.open("cage");
  assert.equal(session.style.thickness, DEFAULT_STYLE.thickness); // `cage` opened for the first time
  // The entry's object closed, one named as the entry is, but of none, left first: the scene is still that one.
  await opening.open("lyso", { as: "mine" });
  const pose: Origin = { kind: "pose", docking: "dock", pose: 1, colour: "#2a9d8f" };
  session.add({ name: "lyso", kind: "pose", scene: nameObject(sceneOf(2), "lyso"), origin: pose });
  session.add({ name: "md", kind: "trajectory", scene: nameObject(sceneOf(2), "md") });
  session.remove("mine");
  session.setStyle({ ...session.style, thickness: 2.5 });
  await opening.open("cage");
  await opening.open("lyso");
  assert.equal(session.style.thickness, 2);
  assert.deepEqual(session.objects.map((o) => [o.name, o.origin]), [["lyso", { kind: "entry", entry: "lyso" }]]);

  // Opened under a name: fetched and styled by its entry, its texts saying the name each time it is opened with.
  const style = (text: string) => session.addRule({ kind: "color", value: [255, 0, 0] }, text,
    selectAtoms(session.installed!, text));
  style("object lyso and index 0");
  await opening.open("cage");
  await opening.open("lyso", { as: "wt" });
  const shown =() => [session.objects.map((o) => [o.name, o.origin]), session.rules.map((r) => [r.text, [...r.mask]])];
  const entry = { kind: "entry", entry: "lyso" };
  assert.deepEqual(shown(), [[["wt", entry]], [["object wt and index 0", [1, 0]]]]);
  assert.deepEqual(session.installed!.header.objects, ["wt"]);
  // Its entry's name on another object open beside it: each text goes on saying its own.
  session.add({ name: "lyso", kind: "structure", scene: sceneOf(2) });
  style("object lyso");
  await opening.open("cage");
  await opening.open("lyso", { as: "back" });
  assert.deepEqual(shown(), [[["back", entry]], [["object back and index 0", [1, 0]], ["none", [0, 0]]]]);
  // Opened under the name that other object had: its text does not come to say this one. Nor does one that says a name
  // no object had, once the scene takes it.
  style("object lyso ref");
  await opening.open("cage");
  await opening.open("lyso");
  assert.deepEqual(shown(), [[["lyso", entry]],
    [["object lyso and index 0", [1, 0]], ["none", [0, 0]], ["none", [0, 0]]]]);
  session.resetRules();
  // A wildcard that matched the second instance alone does not come to match the scene's, whatever its entry's name.
  await opening.open("cage");
  await opening.open("lyso", { as: "wt" });
  session.add({ name: "lyso", kind: "structure", scene: sceneOf(2) });
  style("object lyso*");
  assert.deepEqual([...session.rules[0].mask], [0, 0, 1, 1]);
  await opening.open("cage");
  await opening.open("lyso", { as: "wt" });
  assert.deepEqual(shown(), [[["wt", entry]], [["none", [0, 0]]]]);
  // An entry whose name the language cannot say keeps its styling under any name.
  await opening.open("OR", { as: "wt" });
  style("object wt and elem C");
  session.defineSet("all2", reevaluateSelection("object w*", session.installed!)!);
  await opening.open("cage");
  await opening.open("OR", { as: "back" });
  const styled = (text: string) => [[["back", { kind: "entry", entry: "OR" }]], [[text, [1, 1]]]];
  assert.deepEqual(shown(), styled("object back and elem C"));
  assert.deepEqual(session.sets.map((s) => [s.name, s.text, s.atoms]), [["all2", "object w* back", 2]]);
  await opening.open("cage");
  await opening.open("OR");
  assert.deepEqual(shown(), [[["OR-1", { kind: "entry", entry: "OR" }]], [["object OR-1 and elem C", [1, 1]]]]);
  await opening.open("cage");
  await opening.open("OR", { as: "back" });
  assert.deepEqual(session.rules.map((r) => [...r.mask]), [[1, 1]]);
  // Asked again as its turn comes: a scene of that name, listed since, refuses it and nothing changes; a name open does
  // not, since its object goes.
  const kept = session.installed;
  await assert.rejects(opening.open("lyso", { as: "cage" }),
    { message: "'cage' names a scene of the library: choose another name" });
  assert.equal(session.installed, kept);
  await opening.open("cage", { as: "back" });
  assert.deepEqual(session.objects.map((o) => [o.name, o.origin]), [["back", { kind: "entry", entry: "cage" }]]);
});

test("the same structure added twice, under a name of its own, refused in its turn when the name was taken", async (t) => {
  const { session, view, status, scenes } = await viewHost();
  const { asked, release } = heldScenes(t);
  const add = async (as?: string) => {
    const adding = view.add("cage", undefined, as);
    await tick();
    release();
    return adding;
  };
  assert.equal(await add(), true);
  assert.equal(await add("ref"), true);
  assert.equal(status.textContent, "added ref: 8 atoms in 3 objects");
  assert.deepEqual(asked, ["/api/scene/cage", "/api/scene/cage"]);
  assert.deepEqual(session.objects.map((o) => [o.name, o.origin]), ["dock", "cage", "ref"].map((name, k) =>
    [name, { kind: "entry", entry: k === 0 ? "dock" : "cage" }]));
  await assert.rejects(add("ref"), { message: "'ref' is already open" });
  scenes.push({ name: "late", kind: "structure" });
  await assert.rejects(add("late"), { message: "'late' names a scene of the library: choose another name" });
  assert.equal(session.objects.length, 3);
});

test("a close and a copy waiting their turn go on with an object renamed meanwhile", async () => {
  const { stage, session, view, status } = await viewHost();
  session.add({ name: "cage", kind: "structure", scene: sceneOf(2) });
  let finish!: () => void;
  const capture = stage.capture(new Promise<void>((resolve) => { finish = resolve; }));
  const made: MadeFrom = { text: "object cage", before: [{ id: 1, name: "dock" }, { id: 2, name: "cage" }],
    context: ["align off", "frame 1", "align object cage", "frame 5"] };
  const copying = view.copy("snap", new Uint8Array([0, 0, 0, 0, 1, 1]), made, session.installed!);
  const closing = view.close("cage");
  await tick();
  view.rename("cage", "box");
  view.rename("dock", "cage"); // the name asked to close is another's now
  finish();
  await capture;
  assert.deepEqual(await copying, { atoms: 2, from: ["box"] });
  await closing;
  assert.deepEqual(session.objects.map((o) => o.name), ["cage", "snap"]);
  assert.deepEqual(session.objects[1].origin, { kind: "copy", made: { text: "object box",
    before: [{ id: 1, name: "cage" }, { id: 2, name: "box" }], context: ["align off", "frame 1", "align object box", "frame 5"] } });
  assert.equal(status.textContent, "closed box: 6 atoms in 2 objects");
});

test("a copy waiting its turn keeps what its text selected, an object renamed meanwhile to a name it matches", async () => {
  const { stage, session, view } = await viewHost();
  session.add({ name: "cage", kind: "structure", scene: sceneOf(2) });
  let finish!: () => void;
  const capture = stage.capture(new Promise<void>((resolve) => { finish = resolve; }));
  const made: MadeFrom = { text: "object c*", before: [{ id: 1, name: "dock" }, { id: 2, name: "cage" }], context: [] };
  const copying = view.copy("snap", new Uint8Array([0, 0, 0, 0, 1, 1]), made, session.installed!);
  await tick();
  view.rename("dock", "c2");
  finish();
  await capture;
  assert.deepEqual(await copying, { atoms: 2, from: ["cage"] });
  const { origin } = session.objects[2];
  assert.ok(origin.kind === "copy");
  assert.equal(origin.made.text, "object cage");
});

test("a docking renamed goes on changing its pose, its texts with it, and a pose is kept under a name", async () => {
  const { stage, session, poses, view, errors, scenes } = await viewHost();
  session.addRule({ kind: "color", value: [0, 0, 255] }, "object dock", new Uint8Array(4).fill(1));
  view.rename("dock", "d");
  const showing = poses.select(1);
  for (let i = 0; i < 1000 && !stage.present(); i++) await tick();
  assert.equal(await showing, 1);
  assert.equal(stage.presented, "d");
  assert.deepEqual(session.objects.map((o) => [o.name, o.scene.header.atoms]), [["d", 2]]);
  assert.deepEqual(session.installed!.header.objects, ["d"]);
  assert.deepEqual(session.rules.map((r) => [r.text, [...r.mask]]), [["object d", [1, 1]]]);
  // A pose kept under a name, then renamed: known for what it is, its rule its own.
  scenes.push({ name: "late", kind: "structure" });
  await assert.rejects(view.addPose(1, undefined, "late"),
    { message: "'late' names a scene of the library: choose another name" });
  await assert.rejects(view.addPose(1, undefined, "d"), { message: "'d' is already open" });
  assert.deepEqual(await view.addPose(1, "#2a9d8f", "best"), { name: "best", atoms: 2 });
  view.rename("best", "first");
  assert.equal(session.rules[1].text, "object first and elem C");
  assert.equal(session.poseRuleOf(session.rules[1]), session.objects[1].id);
  await assert.rejects(view.addPose(1, undefined, "again"), { message: "pose 2 is already in the view as first" });
  assert.deepEqual([await view.addPose(0), session.rules[2].value], [{ name: "d-1", atoms: 4 }, [0x23, 0x8c, 0x8c]]);
  assert.deepEqual(errors, []);
});

test("an add queued behind the close of the first object, under another name than its entry's, is not made once it is closed", async (t) => {
  const { session, camera, view, status } = await viewHost("site");
  const { asked, release } = heldScenes(t);
  // As joinFiles asks it, no other scene asked for meanwhile.
  const stopped = () => joinStopped({ first: "dock", openings: 0 }, { objects: session.objects, openings: 0 });
  // As the files given together are added: one after another, each asked for once the one before is in.
  const joining = (async () => [await view.add("cage", stopped), await view.add("late", stopped)])();
  await tick();
  assert.equal(status.textContent, "loading cage…");
  const closing = view.close("site"); // while cage loads: before late is queued
  release();
  await closing;
  const version = camera.version;
  await tick(); // late's turn came
  assert.deepEqual(asked, ["/api/scene/cage"]);
  assert.deepEqual(await joining, [true, false]);
  assert.deepEqual(session.objects.map((o) => o.name), ["cage"]);
  assert.equal(camera.version, version);
  assert.equal(status.textContent, "closed site: 2 atoms in 1 object");
});

test("an add stopped while it loads, or while an export holds it, installs nothing and writes no status", async (t) => {
  const { stage, session, camera, view, status } = await viewHost();
  const { release } = heldScenes(t);
  const installed = session.installed, version = camera.version;
  for (const exporting of [false, true]) {
    let stop = false, finish!: () => void;
    const adding = view.add("cage", () => stop);
    await tick();
    const capture = exporting ? stage.capture(new Promise<void>((resolve) => { finish = resolve; })) : null;
    if (exporting) {
      release();
      await tick(); // loaded, and waiting for the export
    }
    stop = true; // another scene is asked for
    status.textContent = "another's";
    if (exporting) finish();
    else release();
    await capture;
    assert.equal(await adding, false);
    assert.equal(session.installed, installed);
    assert.equal(stage.incoming, null);
    assert.equal(camera.version, version);
    assert.equal(status.textContent, "another's");
  }
  // Never stopped, or with nothing to stop it, it is added.
  const adding = view.add("cage");
  await tick();
  release();
  assert.equal(await adding, true);
  assert.equal(status.textContent, "added cage: 6 atoms in 2 objects");
});

test("a copy waiting for an export has the positions shown as its line ran, not those drawn since", async () => {
  const { stage, session, view, status } = await viewHost();
  let finish!: () => void;
  const capture = stage.capture(new Promise<void>((resolve) => { finish = resolve; }));
  const scene = session.installed!;
  const made: MadeFrom = { text: "index 1-2", before: [{ id: 1, name: "dock" }], context: ["align off", "frame 5"] };
  const copying = view.copy("snap", new Uint8Array([0, 1, 1, 0]), made, scene);
  await tick();
  assert.equal(session.objects.length, 1); // it waits
  // As `align off` draws the frame again while the copy waits: the same scene, its positions moved in place.
  for (let i = 0; i < scene.positions.length; i += 3) scene.positions[i] += 10;
  finish();
  await capture;
  assert.deepEqual(await copying, { atoms: 2, from: ["dock"] });
  const copy = session.objects[1];
  assert.deepEqual([...copy.scene.positions], [1, 0, 0, 2, 0, 0]);
  assert.deepEqual(copy.scene.header.bounds, [[1, 0, 0], [2, 0, 0]]);
  assert.deepEqual(copy.origin, { kind: "copy", made });
  assert.deepEqual([...session.installed!.positions], [10, 0, 0, 11, 0, 0, 12, 0, 0, 13, 0, 0, 1, 0, 0, 2, 0, 0]);
  assert.equal(status.textContent, "copied snap: 6 atoms in 2 objects");
});

test("a copy is refused, changing nothing, when another scene was installed while it waited", async () => {
  const { session, view, status } = await viewHost();
  const copying = view.copy("snap", new Uint8Array([1, 0, 0, 0]), { text: "index 0", before: [{ id: 1, name: "dock" }], context: [] },
    session.installed!);
  session.add({ name: "cage", kind: "structure", scene: sceneOf(2) });
  await assert.rejects(copying, { message: "the scene changed before snap was made" });
  assert.deepEqual(session.objects.map((o) => o.name), ["dock", "cage"]);
  assert.equal(status.textContent, "");
});

test("a copy is refused, changing nothing, when a scene of its name was listed while an export held it", async () => {
  const { stage, session, view, status, scenes } = await viewHost();
  let finish!: () => void;
  const capture = stage.capture(new Promise<void>((resolve) => { finish = resolve; }));
  const installed = session.installed!;
  const copying = view.copy("lig", new Uint8Array([1, 0, 0, 0]), { text: "index 0", before: [{ id: 1, name: "dock" }], context: [] },
    installed);
  const refused = assert.rejects(copying, { message: "'lig' names a scene of the library: choose another name" });
  await tick();
  scenes.push({ name: "lig", kind: "structure" }); // as `vitrall open --add` lists it, its add queued behind the copy
  finish();
  await capture;
  await refused;
  assert.deepEqual(session.objects.map((o) => o.name), ["dock"]);
  assert.equal(session.installed, installed);
  assert.equal(status.textContent, "");
});

test("a copy made before the pose shown is drawn leaves its selection to resolve once both are", async () => {
  const { stage, session, poses, view, errors } = await viewHost();
  let resolved: number | null | undefined;
  const selection = poses.select(1).then((k) => { resolved = k; });
  for (let i = 0; i < 1000 && !stage.incoming?.ready; i++) await tick(); // installed, not drawn
  assert.equal(poses.browser?.shown, 1);
  const copied = await view.copy("snap", new Uint8Array([1, 1]), { text: "all", before: [{ id: 1, name: "dock" }], context: ["pose 2"] },
    session.installed!);
  assert.deepEqual(copied, { atoms: 2, from: ["dock"] });
  await tick();
  assert.equal(resolved, undefined); // nothing is on the canvas yet
  assert.equal(stage.present(), true);
  // Waited for a bounded time: left unresolved, the test fails instead of hanging.
  for (let i = 0; i < 100 && resolved === undefined; i++) await tick();
  assert.equal(resolved, 1);
  await selection;
  assert.equal(stage.incoming, null);
  assert.deepEqual(errors, []);
});

test("object's usage names both forms; a host without copies refuses the second", () => {
  const { commands } = copyHost();
  assert.equal(commands.describe("object"), "object NAME on|off · object NAME = SEL[, move]\n"
    + "Shows or hides the object NAME, or copies the atoms SEL selects into a new object NAME (with ', move', moves "
    + "them there).");
  const bare = new Commands(), none = () => undefined;
  registerObjectCommands(bare, { scenes: [], objects: [], add: none, close: none, rename: none, setVisible: none,
    frame: () => null, pose: () => null });
  assert.deepEqual(bare.dispatch("object lig = all", "console"), error("objects cannot be copied here", 0));
  assert.deepEqual(bare.dispatch("object lig = all, move", "console"), error("objects cannot be copied here", 0));
});

test("objects lists the objects open, in order, their counts in plain digits", () => {
  const { commands, calls } = fakeHost([["lyso", "structure", 1001], ["cage", "structure", 304, false]]);
  const text = "lyso (structure, 1001 atoms), cage (structure, 304 atoms, hidden)";
  assert.deepEqual(commands.dispatch("objects", "console"), { ok: true, text });
  assert.deepEqual(commands.dispatch("  OBJECTS ", "console"), { ok: true, text });
  assert.deepEqual(fakeHost([["membrane", "trajectory", 1234567]]).commands.dispatch("objects", "console"),
    { ok: true, text: "membrane (trajectory, 1234567 atoms)" });
  assert.deepEqual(fakeHost([]).commands.dispatch("objects", "console"), { ok: true, text: "no objects are open" });
  assert.deepEqual(commands.dispatch("objects  lyso cage", "console"),
    error("'objects' takes no value, found 'lyso cage'", 9));
  assert.deepEqual(calls, []);
});

test("objects gives the trajectory's frame shown, counted from 1", () => {
  const open: Open[] = [["lyso", "structure", 2203], ["md", "trajectory", 494769]];
  assert.deepEqual(fakeHost(open, SCENES, { shown: 5, frames: 12 }).commands.dispatch("objects", "console"),
    { ok: true, text: "lyso (structure, 2203 atoms), md (trajectory, 494769 atoms, frame 6 / 12)" });
  assert.deepEqual(fakeHost([["md", "trajectory", 9000, false], ["cage", "structure", 304]], SCENES,
    { shown: 0, frames: 3 }).commands.dispatch("objects", "console"),
    { ok: true, text: "md (trajectory, 9000 atoms, frame 1 / 3, hidden), cage (structure, 304 atoms)" });
});

test("objects gives the docking's pose shown, counted from 1", () => {
  assert.deepEqual(fakeHost([["dock", "poses", 1234], ["cage", "structure", 304]], SCENES, null,
    { shown: 1, count: 7 }).commands.dispatch("objects", "console"),
    { ok: true, text: "dock (poses, 1234 atoms, pose 2 / 7), cage (structure, 304 atoms)" });
  assert.deepEqual(fakeHost([["dock", "poses", 2018]], SCENES, null, { shown: 0, count: 9 })
    .commands.dispatch("objects", "console"), { ok: true, text: "dock (poses, 2018 atoms, pose 1 / 9)" });
  assert.deepEqual(fakeHost([["dock", "poses", 2018, false], ["md", "trajectory", 9000]], SCENES,
    { shown: 2, frames: 5 }, { shown: 8, count: 9 }).commands.dispatch("objects", "console"),
    { ok: true, text: "dock (poses, 2018 atoms, pose 9 / 9, hidden), md (trajectory, 9000 atoms, frame 3 / 5)" });
  // Without a pose browser open, no pose is named.
  assert.deepEqual(fakeHost([["dock", "poses", 2018]]).commands.dispatch("objects", "console"),
    { ok: true, text: "dock (poses, 2018 atoms)" });
});
