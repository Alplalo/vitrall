import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { PoseOrder } from "../src/core/poses.ts";
import { Commands } from "../src/session/commands.ts";
import { againLine, isoFieldLine, registerSceneCommands, type SceneHost, stepIso } from "../src/session/scene_commands.ts";
import { registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";

const SCENES = ["membrane", "vina", "water"];

interface Options {
  frames?: number | null;
  /** The poses' scores, in file order; null for no browser. */
  scores?: (number | null)[] | null;
  requested?: number;
  order?: PoseOrder;
  orbitals?: string[] | null;
  /** The frame the orbitals are of, while another is shown. */
  orbitalFrame?: number | null;
  /** Whether a seek rejects. */
  seekFails?: boolean;
  /** The objects open: the docking's alone by default. */
  objects?: SceneHost["objects"];
  /** Whether adding a pose rejects (refused once its turn comes). */
  addFails?: boolean;
  /** The scenes listed: SCENES by default. */
  scenes?: string[];
  /** Whether the host downloads PDB entries (it records each call), and whether the lines come from a session. */
  downloads?: boolean;
  session?: boolean;
  /** The scenes sessions made, and the objects of each scene that comes back as it was left: none by default. */
  sessions?: string[];
  returning?: SceneHost["returning"];
}

type Open = SceneHost["objects"][number];
/** The object of the docking `vina`, under that name. */
const docking = (name = "vina"): Open => ({ name, kind: "poses", origin: { kind: "entry", entry: "vina" } });
/** The object that holds pose k (from 0) of `vina`, under that name. */
const kept = (name: string, k: number): Open =>
  ({ name, kind: "pose", origin: { kind: "pose", docking: "vina", pose: k, colour: "#2a9d8f" } });

/** A host that records each call to its actions, with a trajectory, poses and an orbital menu as asked. */
function fakeHost(options: Options = {}) {
  const calls: unknown[][] = [];
  const frames = options.frames === undefined ? 12 : options.frames;
  const scores = options.scores === undefined ? [-7.5, -9.1, null, -8.2] : options.scores;
  const orbitals = options.orbitals === undefined ? ["HOMO  -0.320 Eh", "LUMO  0.050 Eh"] : options.orbitals;
  const failure = new Error("seek failed");
  const host: SceneHost = {
    scenes: options.scenes ?? SCENES,
    open: (name, as, fresh) => {
      calls.push(["open", name, ...(as === undefined ? [] : [as]), ...(fresh ? [{ fresh }] : [])]);
    },
    ...(options.sessions ? { sessions: options.sessions } : {}),
    ...(options.returning ? { returning: options.returning } : {}),
    ...(options.downloads ? { download: (code: string, add: boolean) => { calls.push(["download", code, add]); } } : {}),
    fromSession: () => options.session === true,
    playback: {
      trajectory: frames === null ? null : { stream: { frames } },
      seekTo: (k) => {
        calls.push(["seekTo", k]);
        return options.seekFails ? Promise.reject(failure) : Promise.resolve(k);
      },
      step: (by) => { calls.push(["step", by]); },
      setPlaying: (on) => { calls.push(["setPlaying", on]); },
    },
    poses: {
      browser: scores === null ? null
        : { name: "vina", list: { poses: scores.map((score) => ({ score })) }, requested: options.requested ?? 0 },
      order: options.order ?? "file",
      start: (k) => { calls.push(["start", k]); },
      add: (k, colour, as) => {
        calls.push(as !== undefined ? ["add", k, colour, as] : colour === undefined ? ["add", k] : ["add", k, colour]);
        return options.addFails ? Promise.reject(new Error("no poses are open"))
          : Promise.resolve({ name: as ?? `vina-${k + 1}`, atoms: 18 });
      },
    },
    objects: options.objects ?? [docking()],
    orbitals: () => orbitals,
    orbitalFrame: options.orbitalFrame,
    chooseOrbital: (k) => { calls.push(["chooseOrbital", k]); },
    chooseIso: (v) => { calls.push(["chooseIso", v]); },
    error: (e) => { calls.push(["error", e]); },
  };
  const commands = new Commands();
  registerSceneCommands(commands, host);
  return { commands, calls, failure };
}

test("the scene commands are registered in order, after the view commands", () => {
  assert.deepEqual(fakeHost().commands.names(), ["open", "frame", "step", "play", "pause", "pose", "orbital", "iso"]);
  const commands = new Commands();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const none = () => undefined;
  registerSelectionCommands(commands, { session, addRule: none, removeRule: none, resetRules: none, zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerViewCommands(commands, { session, changeStyle: none, changeLook: none, looks: ["studio"] });
  registerSceneCommands(commands, { scenes: SCENES, open: none,
    playback: { trajectory: null, seekTo: () => Promise.resolve(null), step: none, setPlaying: none },
    poses: { browser: null, order: "file", start: none, add: () => Promise.reject(new Error("none")) }, objects: [],
    orbitals: () => null, chooseOrbital: none, chooseIso: none, error: none });
  assert.deepEqual(commands.names(), ["show", "hide", "select", "selection", "zoom", "color", "draw", "opacity", "remove",
    "rules",
    "rule", "reset", "style", "scheme", "look", "water", "ions", "hydrogens",
    "open", "frame", "step", "play", "pause", "pose", "orbital", "iso"]);
});

test("open opens a scene of the list, matched exactly", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("open vina", "console"), { ok: true, text: "opening vina" });
  assert.deepEqual(commands.dispatch("  OPEN   water ", "console"), { ok: true, text: "opening water" });
  assert.deepEqual(calls, [["open", "vina"], ["open", "water"]]);
});

test("open: an unknown scene is an error at its start, naming the list", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("open  Vina", "console"),
    { ok: false, position: 6, message: "unknown scene 'Vina': membrane, vina or water" });
  assert.deepEqual(commands.dispatch("open plan", "console"),
    { ok: false, position: 5, message: "unknown scene 'plan': membrane, vina or water" });
  assert.deepEqual(calls, []);
});

test("open CODE: a listed name as now; a code of a listed scene, in any case, opens it; else it is downloaded", () => {
  const scenes = ["membrane", "1crn", "4G73"];
  const { commands, calls } = fakeHost({ scenes, downloads: true });
  assert.deepEqual(commands.dispatch("open membrane", "console"), { ok: true, text: "opening membrane" });
  assert.deepEqual(commands.dispatch("open 1crn", "console"), { ok: true, text: "opening 1crn" });
  assert.deepEqual(commands.dispatch("open 4g73", "console"), { ok: true, text: "opening 4G73" });
  assert.deepEqual(commands.dispatch("open 4G73 as x", "console"), { ok: true, text: "opening 4G73 as x" });
  assert.deepEqual(calls, [["open", "membrane"], ["open", "1crn"], ["open", "4G73"], ["open", "4G73", "x"]]);
  calls.length = 0;
  assert.deepEqual(commands.dispatch("open 1l2y", "console"),
    { ok: true, text: "downloading 1L2Y from the RCSB PDB" });
  assert.deepEqual(calls, [["download", "1L2Y", false]]);
});

test("open CODE: refused with as, from a session, and for a word that is not a code", () => {
  const scenes = ["membrane", "4G73"];
  const { commands, calls } = fakeHost({ scenes, downloads: true });
  assert.deepEqual(commands.dispatch("open 1l2y as x", "console"),
    { ok: false, position: 13, message: "a PDB entry opens under its code: open it, then rename it" });
  assert.deepEqual(commands.dispatch("open 1l2yx", "console"), { ok: false, position: 5,
    message: "unknown scene '1l2yx': membrane, 4G73 or a PDB code to download from the RCSB PDB" });
  assert.deepEqual(commands.dispatch("open 1l2y two", "console"),
    { ok: false, position: 10, message: "'open' takes one value, found 'two'" });
  // A session's line never downloads: an unknown name is refused as before, a listed code still opens.
  const session = fakeHost({ scenes, downloads: true, session: true });
  assert.deepEqual(session.commands.dispatch("open 1l2y", "console"),
    { ok: false, position: 5, message: "unknown scene '1l2y': membrane or 4G73" });
  assert.deepEqual(session.commands.dispatch("open 1l2y as x", "console"),
    { ok: false, position: 5, message: "unknown scene '1l2y': membrane or 4G73" });
  assert.deepEqual(session.commands.dispatch("open 4g73", "console"), { ok: true, text: "opening 4G73" });
  // Nor does a host without download.
  const bare = fakeHost({ scenes });
  assert.deepEqual(bare.commands.dispatch("open 1l2y", "console"),
    { ok: false, position: 5, message: "unknown scene '1l2y': membrane or 4G73" });
  assert.deepEqual(calls, []);
  assert.deepEqual(session.calls, [["open", "4G73"]]);
  assert.deepEqual(bare.calls, []);
});

test("open NAME as NEW opens it named NEW, refused at NEW; a name open now is free, since opening closes it", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("open water as wt", "console"), { ok: true, text: "opening water as wt" });
  assert.deepEqual(commands.dispatch(" OPEN  water  AS  water ", "console"),
    { ok: true, text: "opening water as water" });
  // `dock` is the docking's object here: the opening replaces it.
  const renamed = fakeHost({ objects: [docking("dock")] });
  assert.deepEqual(renamed.commands.dispatch("open water as dock", "console"),
    { ok: true, text: "opening water as dock" });
  assert.deepEqual(calls, [["open", "water", "wt"], ["open", "water", "water"]]);
  for (const [line, position, message] of [
    ["open water as vina", 14, "'vina' names a scene of the library: choose another name"],
    ["open water as  a b", 15, "'a b' cannot name an object: no whitespace, '(' or ')'"],
    ["open water as And", 14, "'And' cannot name an object"],
    ["open water as a=b", 14, "'a=b' cannot name an object"],
    ["open water as", 13, "'as' needs a name after it"],
    ["open plan as x", 5, "unknown scene 'plan': membrane, vina or water"],
  ] as const) assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position, message }, line);
  assert.equal(calls.length, 2);
});

test("open NAME fresh [as NEW] starts the scene anew; nothing but as NEW follows it", () => {
  const { commands, calls } = fakeHost({ downloads: true });
  assert.deepEqual(commands.dispatch("open water fresh", "console"), { ok: true, text: "opening water" });
  assert.deepEqual(commands.dispatch(" open  water  FRESH  as  wt ", "console"), { ok: true, text: "opening water as wt" });
  assert.deepEqual(commands.dispatch("open water as fresh", "console"), { ok: true, text: "opening water as fresh" });
  assert.deepEqual(calls, [["open", "water", { fresh: true }], ["open", "water", "wt", { fresh: true }],
    ["open", "water", "fresh"]]);
  assert.deepEqual(commands.dispatch("open 1l2y fresh", "console"), { ok: true, text: "downloading 1L2Y from the RCSB PDB" });
  for (const [line, position, message] of [
    ["open water fresh now", 17, "'open' takes one value, then fresh or as NEW, found 'now'"],
    ["open water fresher", 11, "'open' takes one value, found 'fresher'"],
    ["open water fresh as", 19, "'as' needs a name after it"],
  ] as const) assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position, message }, line);
  assert.equal(calls.length, 4);
});

test("open NAME as NEW, of a scene that comes back, is refused as rename refuses its first object NEW; fresh is not", () => {
  const returning = (name: string) => (name === "water" ? [{ name: "wt", origin: { kind: "entry", entry: "water" } } as const,
    { name: "lig", origin: { kind: "entry", entry: "vina" } } as const] : null);
  const { commands, calls } = fakeHost({ returning });
  for (const [name, message] of [["lig", "'lig' is already open"], ["wt", "'wt' is already open"],
    ["vina", "'vina' names a scene of the library: choose another name"]]) {
    assert.deepEqual(commands.dispatch(`open water as ${name}`, "console"), { ok: false, position: 14, message });
  }
  assert.deepEqual(calls, []);
  for (const line of ["open water as water", "open water fresh as lig", "open membrane as lig"]) {
    assert.equal(commands.dispatch(line, "console")?.ok, true, line);
  }
  // A session's line starts a scene of its own, whatever the one kept holds.
  assert.equal(fakeHost({ returning, session: true }).commands.dispatch("open water as wt", "console")?.ok, true);
});

test("a session's scene is opened by its file's name, and started again by its session alone", () => {
  const { commands, calls } = fakeHost({ sessions: ["fig1.vitrall"] });
  assert.deepEqual(commands.dispatch("open fig1.vitrall", "console"), { ok: true, text: "opening fig1.vitrall" });
  const message = "'fig1.vitrall' is a session's scene: `session open fig1` starts it again";
  assert.deepEqual(commands.dispatch("open fig1.vitrall fresh", "console"), { ok: false, position: 18, message });
  assert.deepEqual(commands.dispatch("open fig1.vitrall as x", "console"), { ok: false, position: 21, message });
  assert.deepEqual(commands.dispatch("open fig2.vitrall", "console"),
    { ok: false, position: 5, message: "unknown scene 'fig2.vitrall': membrane, vina or water" });
  assert.deepEqual(calls, [["open", "fig1.vitrall"]]);
  assert.deepEqual([againLine("fig1.vitrall", ["fig1.vitrall"]), againLine("water", ["fig1.vitrall"])],
    ["session open fig1", "open water fresh"]);
});

test("pose add N [#rrggbb] as NEW keeps the pose named NEW; the pose's refusals at N, the name's at NEW", async () => {
  const { commands, calls } = fakeHost({ objects: [docking("site"), kept("best", 2)] });
  const added = commands.dispatch("pose add 2 as ref", "console");
  assert.ok(added && added.ok);
  assert.equal(added.text, "adding pose 2 as ref");
  assert.deepEqual(await added.later, { ok: true, text: "pose add · ref · 18 atoms" });
  const coloured = commands.dispatch("pose add 1 #2A9D8F as one", "console");
  assert.ok(coloured && coloured.ok);
  assert.equal(coloured.text, "adding pose 1 as one");
  assert.deepEqual(calls, [["add", 1, undefined, "ref"], ["add", 0, "#2a9d8f", "one"]]);
  for (const [line, position, message] of [
    ["pose add 3 as other", 9, "pose 3 is already in the view as best"],
    ["pose add 2 as best", 14, "'best' is already open"],
    ["pose add 2 as vina", 14, "'vina' names a scene of the library: choose another name"],
    ["pose add 2 as x*", 14, "'x*' cannot name an object"],
    ["pose add 2 as", 13, "'as' needs a name after it"],
  ] as const) assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position, message }, line);
  assert.equal(calls.length, 2);
});

test("frame N seeks frame N-1, as the slider does, without leaving playing", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("frame 7", "console"), { ok: true, text: "frame 7 / 12" });
  assert.deepEqual(commands.dispatch("frame 1", "console"), { ok: true, text: "frame 1 / 12" });
  assert.deepEqual(commands.dispatch("Frame 12", "console"), { ok: true, text: "frame 12 / 12" });
  assert.deepEqual(calls, [["seekTo", 6], ["seekTo", 0], ["seekTo", 11]]);
});

test("frame: a seek that fails reports its error", async () => {
  const { commands, calls, failure } = fakeHost({ seekFails: true });
  assert.deepEqual(commands.dispatch("frame 3", "console"), { ok: true, text: "frame 3 / 12" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, [["seekTo", 2], ["error", failure]]);
});

test("frame: a frame out of range is an error at its start", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("frame 13", "console"),
    { ok: false, position: 6, message: "there is no frame 13: 1 to 12" });
  assert.deepEqual(commands.dispatch("frame  0", "console"),
    { ok: false, position: 7, message: "there is no frame 0: 1 to 12" });
  assert.deepEqual(commands.dispatch("frame -2", "console"),
    { ok: false, position: 6, message: "there is no frame -2: 1 to 12" });
  assert.deepEqual(commands.dispatch("frame x", "console"),
    { ok: false, position: 6, message: "'x' is not a whole number" });
  assert.deepEqual(commands.dispatch("frame 1.5", "console"),
    { ok: false, position: 6, message: "'1.5' is not a whole number" });
  assert.deepEqual(calls, []);
});

test("step N steps N frames, back when negative, as the step buttons do one", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("step -1", "console"), { ok: true, text: "step -1" });
  assert.deepEqual(commands.dispatch("step 5", "console"), { ok: true, text: "step 5" });
  assert.deepEqual(commands.dispatch("step +2", "console"), { ok: true, text: "step 2" });
  assert.deepEqual(commands.dispatch("step one", "console"),
    { ok: false, position: 5, message: "'one' is not a whole number" });
  assert.deepEqual(calls, [["step", -1], ["step", 5], ["step", 2]]);
});

test("play and pause start and stop playing", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("play", "console"), { ok: true, text: "play" });
  assert.deepEqual(commands.dispatch(" PAUSE ", "console"), { ok: true, text: "pause" });
  assert.deepEqual(calls, [["setPlaying", true], ["setPlaying", false]]);
  assert.deepEqual(commands.dispatch("play now", "console"),
    { ok: false, position: 5, message: "'play' takes no value, found 'now'" });
  assert.deepEqual(commands.dispatch("pause  1 2", "console"),
    { ok: false, position: 7, message: "'pause' takes no value, found '1 2'" });
  assert.equal(calls.length, 2);
});

test("without a trajectory, frame, step, play and pause are errors at 0", () => {
  const { commands, calls } = fakeHost({ frames: null });
  for (const line of ["frame 1", " step -1", "play", "pause"]) {
    assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position: 0, message: "no trajectory is open" });
  }
  assert.deepEqual(calls, []);
});

test("pose N starts pose N, numbered from 1 as the list shows it", () => {
  const { commands, calls } = fakeHost({ order: "score" });
  assert.deepEqual(commands.dispatch("pose 3", "console"), { ok: true, text: "pose 3" });
  assert.deepEqual(commands.dispatch("pose 1", "console"), { ok: true, text: "pose 1" });
  assert.deepEqual(calls, [["start", 2], ["start", 0]]);
});

test("pose next and previous go through the list in its order, from the pose asked for", () => {
  // Scores -7.5, -9.1, null, -8.2: by score the rows are poses 2, 4, 1, 3 (file indices 1, 3, 0, 2).
  /** A pose browser whose start(k) asks for pose k, as the Poses' does: each command goes on from the one before. */
  const browse = (order: PoseOrder, requested: number) => {
    const calls: number[] = [];
    const browser = { name: "vina", list: { poses: [-7.5, -9.1, null, -8.2].map((score) => ({ score })) }, requested };
    const commands = new Commands();
    registerSceneCommands(commands, { scenes: SCENES, open: () => undefined,
      playback: { trajectory: null, seekTo: () => Promise.resolve(null), step: () => undefined,
        setPlaying: () => undefined },
      poses: { browser, order, start: (k) => {
        calls.push(k);
        browser.requested = k;
      }, add: () => Promise.reject(new Error("none")) },
      objects: [],
      orbitals: () => null, chooseOrbital: () => undefined, chooseIso: () => undefined, error: () => undefined });
    return { commands, calls, browser };
  };
  let host = browse("score", 3);
  assert.deepEqual(host.commands.dispatch("pose next", "console"), { ok: true, text: "pose 1" });
  assert.deepEqual(host.commands.dispatch("pose next", "console"), { ok: true, text: "pose 3" });
  assert.deepEqual(host.commands.dispatch("pose Previous", "console"), { ok: true, text: "pose 1" });
  assert.deepEqual(host.commands.dispatch("pose previous", "console"), { ok: true, text: "pose 4" });
  assert.deepEqual(host.commands.dispatch("pose previous", "console"), { ok: true, text: "pose 2" });
  assert.deepEqual(host.calls, [0, 2, 0, 3, 1]);
  assert.equal(host.browser.requested, 1);
  host = browse("file", 1);
  assert.deepEqual(host.commands.dispatch("pose NEXT", "console"), { ok: true, text: "pose 3" });
  assert.deepEqual(host.commands.dispatch("pose next", "console"), { ok: true, text: "pose 4" });
  assert.deepEqual(host.commands.dispatch("pose previous", "console"), { ok: true, text: "pose 3" });
  assert.deepEqual(host.commands.dispatch("pose previous", "console"), { ok: true, text: "pose 2" });
  assert.deepEqual(host.calls, [2, 3, 2, 1]);
  assert.equal(host.browser.requested, 1);
});

test("pose next and previous stay at the ends, where the selection still starts", () => {
  let host = fakeHost({ order: "score", requested: 2 });
  assert.deepEqual(host.commands.dispatch("pose next", "console"), { ok: true, text: "pose 3" });
  assert.deepEqual(host.calls, [["start", 2]]);
  host = fakeHost({ order: "score", requested: 1 });
  assert.deepEqual(host.commands.dispatch("pose previous", "console"), { ok: true, text: "pose 2" });
  assert.deepEqual(host.calls, [["start", 1]]);
  host = fakeHost({ order: "file", requested: 0 });
  assert.deepEqual(host.commands.dispatch("pose previous", "console"), { ok: true, text: "pose 1" });
  assert.deepEqual(host.calls, [["start", 0]]);
});

test("pose: errors", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("pose 5", "console"), { ok: false, position: 5, message: "there is no pose 5: 1 to 4" });
  assert.deepEqual(commands.dispatch("pose  0", "console"),
    { ok: false, position: 6, message: "there is no pose 0: 1 to 4" });
  assert.deepEqual(commands.dispatch("pose last", "console"),
    { ok: false, position: 5, message: "'last' is not a pose number, next or previous" });
  assert.deepEqual(calls, []);
  const none = fakeHost({ scores: null });
  for (const line of ["pose 1", "pose next", "pose previous"]) {
    assert.deepEqual(none.commands.dispatch(line, "console"), { ok: false, position: 0, message: "no poses are open" });
  }
  assert.deepEqual(none.calls, []);
});

test("pose add N adds pose N as an object NAME-N, answered once added with its atoms", async () => {
  const { commands, calls } = fakeHost();
  const result = commands.dispatch("pose add 2", "console");
  assert.ok(result && result.ok);
  assert.equal(result.text, "adding pose 2 as vina-2");
  assert.deepEqual(await result.later, { ok: true, text: "pose add · vina-2 · 18 atoms" });
  // In any case, the number read as `pose N` reads it; the pose shown may be added too.
  const again = commands.dispatch("  POSE  Add  +4 ", "console");
  assert.ok(again && again.ok);
  assert.deepEqual(await again.later, { ok: true, text: "pose add · vina-4 · 18 atoms" });
  // A colour given is the pose's (as a session writes it), in any case; without one, the cycle's next.
  const coloured = commands.dispatch("pose add 1 #00A0FF", "console");
  assert.ok(coloured && coloured.ok);
  assert.deepEqual(await coloured.later, { ok: true, text: "pose add · vina-1 · 18 atoms" });
  assert.deepEqual(calls, [["add", 1], ["add", 3], ["add", 0, "#00a0ff"]]);
  // `help pose` says both forms, and the colour taken without one.
  assert.equal(commands.describe("pose")?.split("\n")[0], "pose N|next|previous · pose add N [#rrggbb] [as NEW]");
  assert.match(commands.describe("pose")!, /the colour given, else in one no other has while there is one, else in the least used\.$/);
  // Refused once its turn comes: the final answer says why, at 0.
  const failing = fakeHost({ addFails: true });
  const late = failing.commands.dispatch("pose add 1", "console");
  assert.ok(late && late.ok);
  assert.deepEqual(await late.later, { ok: false, position: 0, message: "no poses are open" });
});

test("pose add names the pose from the docking's object, and is refused by the pose held, not by a name", () => {
  const entry = (name: string): Open => ({ name, kind: "structure", origin: { kind: "entry", entry: name } });
  const { commands, calls } = fakeHost({ objects: [docking("site"), kept("best", 2), entry("vina-2"), entry("site-4")] });
  const added = commands.dispatch("pose add 2", "console");
  assert.ok(added && added.ok);
  assert.equal(added.text, "adding pose 2 as site-2");
  assert.deepEqual(commands.dispatch("pose add 3", "console"),
    { ok: false, position: 9, message: "pose 3 is already in the view as best" });
  // Pose 4 is in no object, but its name is another's.
  assert.deepEqual(commands.dispatch("pose add 4", "console"),
    { ok: false, position: 9, message: "'site-4' is already open" });
  assert.deepEqual(calls, [["add", 1]]);
});

test("pose add: parse errors, no poses, out of range and already added are refused, adding nothing", () => {
  const { commands, calls } = fakeHost({ objects: [docking(), kept("vina-3", 2)] });
  assert.deepEqual(commands.dispatch("pose add", "console"),
    { ok: false, position: 8, message: "'pose add' needs a pose number" });
  assert.deepEqual(commands.dispatch("pose add two", "console"),
    { ok: false, position: 9, message: "'two' is not a pose number" });
  assert.deepEqual(commands.dispatch("pose add 1 2", "console"),
    { ok: false, position: 11, message: "'pose add' takes a pose number and an optional colour #rrggbb, found '2'" });
  // A colour is # and six hexadecimal digits, and nothing follows it.
  assert.deepEqual(commands.dispatch("pose add 1 #12345", "console"),
    { ok: false, position: 11,
      message: "'pose add' takes a pose number and an optional colour #rrggbb, found '#12345'" });
  assert.deepEqual(commands.dispatch("pose add 1 #12345g", "console"),
    { ok: false, position: 11,
      message: "'pose add' takes a pose number and an optional colour #rrggbb, found '#12345g'" });
  assert.deepEqual(commands.dispatch("pose add 1 #123456 x", "console"),
    { ok: false, position: 19, message: "'pose add' takes a pose number and an optional colour #rrggbb, found 'x'" });
  assert.deepEqual(commands.dispatch("pose add 5", "console"),
    { ok: false, position: 9, message: "there is no pose 5: 1 to 4" });
  assert.deepEqual(commands.dispatch("pose add 0", "console"),
    { ok: false, position: 9, message: "there is no pose 0: 1 to 4" });
  assert.deepEqual(commands.dispatch("pose add 3", "console"),
    { ok: false, position: 9, message: "pose 3 is already in the view as vina-3" });
  assert.deepEqual(calls, []);
  const none = fakeHost({ scores: null });
  assert.deepEqual(none.commands.dispatch("pose add 1", "console"),
    { ok: false, position: 0, message: "no poses are open" });
  assert.deepEqual(none.calls, []);
});

test("orbital N chooses the menu's entry N and answers with its label", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("orbital 2", "console"), { ok: true, text: "orbital 2 · LUMO" });
  assert.deepEqual(commands.dispatch("ORBITAL 1", "console"), { ok: true, text: "orbital 1 · HOMO" });
  assert.deepEqual(calls, [["chooseOrbital", 1], ["chooseOrbital", 0]]);
  assert.deepEqual(commands.dispatch("orbital 3", "console"),
    { ok: false, position: 8, message: "there is no orbital 3: 1 to 2" });
  assert.equal(calls.length, 2);
});

/** The menu of an orbital scene, as the opening fills it: HOMO-2 to LUMO+2, each label then its energy. */
const MENU = ["HOMO-2  -0.512 Eh", "HOMO-1  -0.411 Eh", "HOMO  -0.320 Eh", "LUMO  0.050 Eh", "LUMO+1  0.120 Eh",
  "LUMO+2  0.230 Eh"];

test("orbital LABEL chooses the menu's entry of that label, in any case, and answers as its number does", () => {
  const { commands, calls } = fakeHost({ orbitals: MENU });
  assert.deepEqual(commands.dispatch("orbital homo", "console"), { ok: true, text: "orbital 3 · HOMO" });
  assert.deepEqual(commands.dispatch("orbital 3", "console"), commands.dispatch("orbital homo", "console"));
  assert.deepEqual(commands.dispatch("orbital LUMO", "console"), { ok: true, text: "orbital 4 · LUMO" });
  assert.deepEqual(commands.dispatch("orbital homo-1", "console"), { ok: true, text: "orbital 2 · HOMO-1" });
  assert.deepEqual(commands.dispatch("orbital Homo-2", "console"), { ok: true, text: "orbital 1 · HOMO-2" });
  assert.deepEqual(commands.dispatch("orbital lumo+2", "console"), { ok: true, text: "orbital 6 · LUMO+2" });
  assert.deepEqual(commands.dispatch("Orbital  LUMO+1 ", "console"), { ok: true, text: "orbital 5 · LUMO+1" });
  assert.deepEqual(calls.map((c) => c[1]), [2, 2, 2, 3, 1, 0, 5, 4]);
});

test("orbital: a label the menu does not hold is an error at the word, naming the range the menu holds", () => {
  const { commands, calls } = fakeHost({ orbitals: MENU });
  assert.deepEqual(commands.dispatch("orbital homo-99", "console"),
    { ok: false, position: 8, message: "no orbital 'homo-99': HOMO-2 to LUMO+2" });
  assert.deepEqual(commands.dispatch("orbital  sigma", "console"),
    { ok: false, position: 9, message: "no orbital 'sigma': HOMO-2 to LUMO+2" });
  assert.deepEqual(commands.dispatch("orbital lumo-1", "console"),
    { ok: false, position: 8, message: "no orbital 'lumo-1': HOMO-2 to LUMO+2" });
  assert.deepEqual(commands.dispatch("orbital 7", "console"),
    { ok: false, position: 8, message: "there is no orbital 7: 1 to 6" });
  assert.deepEqual(calls, []);
});

test("iso V sets an isovalue from 0.001 to 1", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("iso 0.05", "console"), { ok: true, text: "iso 0.05" });
  assert.deepEqual(commands.dispatch("iso .02", "console"), { ok: true, text: "iso 0.02" });
  assert.deepEqual(commands.dispatch("iso 1e-3", "console"), { ok: true, text: "iso 0.001" });
  assert.deepEqual(commands.dispatch("iso 1", "console"), { ok: true, text: "iso 1" });
  assert.deepEqual(calls, [["chooseIso", 0.05], ["chooseIso", 0.02], ["chooseIso", 0.001], ["chooseIso", 1]]);
  for (const [line, text] of [["iso 0", "0"], ["iso -0.1", "-0.1"], ["iso abc", "abc"], ["iso 0x10", "0x10"],
    ["iso Infinity", "Infinity"], ["iso 0,05", "0,05"]]) {
    assert.deepEqual(commands.dispatch(line, "console"),
      { ok: false, position: 4, message: `'${text}' is not a positive number` });
  }
  assert.equal(calls.length, 4);
});

test("orbital and iso at another frame than the orbitals' are held for it, and say so after their answer", () => {
  const { commands, calls } = fakeHost({ orbitals: MENU, orbitalFrame: 20 });
  assert.deepEqual(commands.dispatch("orbital lumo", "console"),
    { ok: true, text: "orbital 4 · LUMO · drawn at frame 20, its geometry" });
  assert.deepEqual(commands.dispatch("iso 0.05", "console"),
    { ok: true, text: "iso 0.05 · drawn at frame 20, its geometry" });
  assert.deepEqual(calls, [["chooseOrbital", 3], ["chooseIso", 0.05]]);
  const there = fakeHost({ orbitals: MENU, orbitalFrame: null });
  assert.deepEqual(there.commands.dispatch("orbital lumo", "console"), { ok: true, text: "orbital 4 · LUMO" });
  assert.deepEqual(there.commands.dispatch("iso 0.05", "console"), { ok: true, text: "iso 0.05" });
});

test("iso: a value outside 0.001 to 1 is an error at the value", () => {
  const { commands, calls } = fakeHost();
  for (const text of ["5", "0.0001", "1.001", "0.0009", "1e1"]) {
    assert.deepEqual(commands.dispatch(`iso  ${text}`, "console"),
      { ok: false, position: 5, message: `isovalue ${text} out of range: 0.001 to 1` });
  }
  assert.deepEqual(calls, []);
  // At the value, before the state.
  assert.deepEqual(fakeHost({ orbitals: null }).commands.dispatch("iso 5", "console"),
    { ok: false, position: 4, message: "isovalue 5 out of range: 0.001 to 1" });
});

test("the isovalue field's text is read with a comma as a dot", () => {
  assert.equal(isoFieldLine("0.05"), "iso 0.05");
  assert.equal(isoFieldLine("0,05"), "iso 0.05");
  assert.equal(isoFieldLine(" ,5 "), "iso .5");
  assert.equal(isoFieldLine(""), "iso ");
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch(isoFieldLine("0,03"), "panel"), { ok: true, text: "iso 0.03" });
  assert.deepEqual(calls, [["chooseIso", 0.03]]);
});

test("the isovalue field's arrows step to the next multiple of 0.005, never below 0.005", () => {
  assert.equal(stepIso(0.05, true), 0.055);
  assert.equal(stepIso(0.05, false), 0.045);
  assert.equal(stepIso(0.03, true), 0.035);
  assert.equal(stepIso(0.035, true), 0.04);
  assert.equal(stepIso(0.051, true), 0.055);
  assert.equal(stepIso(0.051, false), 0.05);
  assert.equal(stepIso(0.054, false), 0.05);
  assert.equal(stepIso(0.001, true), 0.005);
  assert.equal(stepIso(0.005, true), 0.01);
  assert.equal(stepIso(0.005, false), 0.005);
  assert.equal(stepIso(0.007, false), 0.005);
  assert.equal(stepIso(0.001, false), 0.005);
  assert.equal(stepIso(0.995, true), 1);
  // Each step lands on a multiple, written with three decimals at most.
  let v = 0.005;
  for (let k = 2; k <= 200; k++) {
    v = stepIso(v, true);
    assert.equal(v, Number((k * 0.005).toFixed(3)));
  }
  for (let k = 199; k >= 1; k--) {
    v = stepIso(v, false);
    assert.equal(v, Number((k * 0.005).toFixed(3)));
  }
});

test("without an orbital scene, orbital and iso are errors at 0", () => {
  const { commands, calls } = fakeHost({ orbitals: null });
  assert.deepEqual(commands.dispatch("orbital 1", "console"), { ok: false, position: 0, message: "no orbital is shown" });
  assert.deepEqual(commands.dispatch("iso 0.03", "console"), { ok: false, position: 0, message: "no orbital is shown" });
  assert.deepEqual(calls, []);
});

test("a missing value is an error at the line's end", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("open", "console"),
    { ok: false, position: 4, message: "'open' needs membrane, vina or water" });
  assert.deepEqual(commands.dispatch("frame ", "console"), { ok: false, position: 6, message: "'frame' needs a frame number" });
  assert.deepEqual(commands.dispatch("step", "console"), { ok: false, position: 4, message: "'step' needs a number of frames" });
  assert.deepEqual(commands.dispatch(" pose", "console"),
    { ok: false, position: 5, message: "'pose' needs a pose number, next or previous" });
  assert.deepEqual(commands.dispatch("orbital", "console"),
    { ok: false, position: 7, message: "'orbital' needs an orbital number or label" });
  assert.deepEqual(commands.dispatch("iso  ", "console"), { ok: false, position: 5, message: "'iso' needs a positive number" });
  assert.deepEqual(calls, []);
});

test("anything after the value is an error at its start", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("open vina water", "console"),
    { ok: false, position: 10, message: "'open' takes one value, found 'water'" });
  assert.deepEqual(commands.dispatch("frame 2  3 ", "console"),
    { ok: false, position: 9, message: "'frame' takes one value, found '3'" });
  assert.deepEqual(commands.dispatch("step -1 x", "console"),
    { ok: false, position: 8, message: "'step' takes one value, found 'x'" });
  assert.deepEqual(commands.dispatch("pose next 2", "console"),
    { ok: false, position: 10, message: "'pose' takes one value, found '2'" });
  assert.deepEqual(commands.dispatch("orbital 1 2", "console"),
    { ok: false, position: 10, message: "'orbital' takes one value, found '2'" });
  assert.deepEqual(commands.dispatch("iso 0.03 0.04", "console"),
    { ok: false, position: 9, message: "'iso' takes one value, found '0.04'" });
  assert.deepEqual(calls, []);
});

test("errors in the value come before the state: an unknown value with nothing open is still placed at the value", () => {
  const { commands } = fakeHost({ frames: null, scores: null, orbitals: null });
  assert.deepEqual(commands.dispatch("frame x", "console"), { ok: false, position: 6, message: "'x' is not a whole number" });
  assert.deepEqual(commands.dispatch("pose x", "console"),
    { ok: false, position: 5, message: "'x' is not a pose number, next or previous" });
  assert.deepEqual(commands.dispatch("iso 0", "console"), { ok: false, position: 4, message: "'0' is not a positive number" });
});
