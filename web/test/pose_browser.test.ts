import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import type { Loaded } from "../src/app/content.ts";
import { createNeed } from "../src/app/frame_shown.ts";
import type { FetchLike } from "../src/core/frames.ts";
import { placeFrame } from "../src/core/layout.ts";
import { addedColor, nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE, type Rule } from "../src/core/palette.ts";
import { dryAtoms, Parts } from "../src/core/parts.ts";
import type { PoseList } from "../src/core/poses.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import { notePoseCuts } from "../src/session/clip_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { objectLines } from "../src/session/object_lines.ts";
import { Playback } from "../src/session/playback.ts";
import { carbonsRule, keepPose, keepRefusal, keptPoseName, type PoseBrowser, Poses, type PosesEvent, type PosesHost }
  from "../src/session/pose_browser.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";

/** Each object of the scene: its name, and its block's first atom and atom count. */
const placed = (scene: Scene) => (scene.header.objects ?? []).map((name, k) => {
  const block = scene.header.blocks?.[k];
  return [name, block?.start, block?.atoms];
});

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** One residue `resn` of atoms C, N, O... at x = x0, x0 + 1...: protein for the receptor, ligand for a pose. */
function scene(title: string, resn: string, x0: number, atoms: number): Scene {
  const names = ["C", "N", "O"].slice(0, atoms);
  return {
    header: { format: "vitrall-scene", version: 2, title, atoms, bonds: 0, residues: 1,
      bounds: [[x0, 0, 0], [x0 + atoms - 1, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: names, residues: [resn], chains: [""] }, arrays: {} },
    positions: new Float32Array(names.flatMap((_, i) => [x0 + i, 0, 0])),
    elements: new Uint8Array(names.map((_, i) => [6, 7, 8][i])),
    categories: new Uint8Array(atoms).fill(resn === "REC" ? 1 : 6),
    radii: new Float32Array(atoms).fill(1.5),
    residueIndex: new Uint32Array(atoms),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(names.map((_, i) => i)),
    residueNames: new Uint16Array(1),
    residueChains: new Uint16Array(1),
    residueNumbers: new Int32Array([1]),
  };
}

/** Pose k: a ligand of k + 1 atoms (at most 3), at x = 10 k. */
const pose = (k: number) => scene(`pose ${k}`, "UNL", 10 * k, Math.min(k + 1, 3));

/** A deferred value, settled from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A browser of three poses with a receptor, pose 0 shown, on a real Stage and Session with one rule ("resn UNL"); the
 * host logs the poses fetched (each answered by `fetched`, if given), the scenes and rules drawn and kept, and the
 * status, and the Poses' events are logged too. The docking's entry is `dock`, its object's name `name`.
 */
function opened(fetched?: (k: number) => Promise<Scene>, name = "dock", inTurn?: PosesHost["inTurn"]) {
  const stage = new Stage({ redraw: () => undefined });
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const receptor = scene("receptor", "REC", -3, 2);
  const list: PoseList = { name: "dock", count: 3, receptor: true, poses: [0, 1, 2].map((k) => ({ index: k,
    title: `pose ${k}`, score: -k, atoms: k + 1, properties: {} })) };
  const fetches: number[] = [];
  const drawnScenes: Scene[] = [];
  const drawnRules: (readonly Rule[])[] = [];
  const kept: { scene: Scene; rules: readonly Rule[] }[] = [];
  const statuses: string[] = [];
  const errors: unknown[] = [];
  const host: PosesHost = {
    stage,
    session,
    inTurn,
    camera: new Camera(),
    aspect: () => 1,
    fetchPose: async (entry, k) => {
      assert.equal(entry, "dock");
      fetches.push(k);
      return fetched ? fetched(k) : pose(k);
    },
    drawAtoms: (drawn, style, rules) => {
      drawnScenes.push(drawn);
      drawnRules.push(rules);
      return build(drawn, style, rules);
    },
    keepDrawn: (drawn, _style, rules) => {
      kept.push({ scene: drawn, rules });
    },
    frame: () => undefined,
    status: (text) => statuses.push(text),
    error: (e) => errors.push(e),
  };
  const poses = new Poses(host);
  const log: PosesEvent[] = [];
  for (const event of ["open", "drop", "pose", "order"] as const) poses.on(event, () => log.push(event));
  const first = pose(0);
  const loaded = { scene: first, style: session.style, atomBounds: first.header.bounds, bounds: first.header.bounds,
    reach: 0, timings: {} } as Loaded;
  // As the opening installs it: one object named after the entry, of kind 'poses'.
  session.install(nameObject(first, name), [], [{ name, kind: "poses", scene: first,
    origin: { kind: "entry", entry: "dock" } }]);
  session.addRule({ kind: "color", value: [255, 0, 0] }, "resn UNL", selectAtoms(first, "resn UNL"));
  const b: PoseBrowser = { name: "dock", list, receptor, scenes: new Map([[0, first]]), requested: 0, shown: 0, loaded };
  poses.open(b);
  return { stage, session, poses, b, fetches, drawnScenes, drawnRules, kept, statuses, errors, log };
}

/** What the render loop does: wait for the scene installed to be ready, and present it. */
async function presentNext(stage: Stage): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (stage.present()) return;
    await tick();
  }
  throw new Error("no scene was ever ready to present (gave up after 1000 ticks)");
}

test("a pose selected is installed with the receptor, the rules re-evaluated on it, and resolves once drawn", async () => {
  const { stage, session, poses, b, fetches, drawnScenes, drawnRules, kept, statuses, log } = opened();
  poses.start(2);
  const selection = poses.lastSelection!;
  assert.equal(b.requested, 2);
  await presentNext(stage);
  assert.equal(await selection, 2);
  assert.deepEqual(fetches, [2]);
  assert.equal(b.shown, 2);
  const installed = session.installed!;
  assert.equal(drawnScenes.length, 1);
  assert.equal(drawnScenes[0], installed);
  assert.equal(drawnRules[0], session.rules); // every object visible: the rules themselves
  assert.equal(drawnRules[0], session.drawRules);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].scene, installed);
  assert.equal(kept[0].rules, session.rules);
  assert.equal(b.loaded.scene, installed);
  assert.equal(installed.header.atoms, 5); // the receptor's 2 atoms, then the pose's 3
  assert.equal(session.rules.length, 1);
  assert.deepEqual([...session.rules[0].mask], [0, 0, 1, 1, 1]);
  assert.deepEqual(statuses, ["receptor: 5 atoms"]);
  assert.deepEqual(log, ["open", "pose"]);
  // The pose shown again: nothing is fetched or drawn, and it resolves at once.
  assert.equal(await poses.select(2), 2);
  assert.deepEqual(fetches, [2]);
  assert.equal(drawnScenes.length, 1);
});

test("a pose shown that the plane cuts says so, once: not asked for again, nor drawn again, nor when it is cut no more", async () => {
  const { stage, session, poses } = opened(), camera = new Camera(), notes: string[] = [];
  notePoseCuts(poses, { session, camera, drawnAtoms: (of) => build(of, session.style, session.drawRules).atoms },
    (text) => { notes.push(text); });
  const scene = session.installed!;
  const show = async (k: number) => {
    poses.start(k);
    await presentNext(stage);
    await poses.lastSelection;
  };
  camera.setRotation([0, -Math.SQRT1_2, 0, Math.SQRT1_2]); // seen along x, from the side of the greater: pose k is at 10 k
  camera.setFront(10.5);
  await show(1);
  assert.deepEqual(notes, []); // nothing is selected
  await show(0);
  session.setSelection({ scene: session.installed!, mask: selectAtoms(session.installed!, "resn UNL"), atoms: 1, residues: 1,
    text: "resn UNL" });
  assert.notEqual(session.installed, scene);
  await show(1);
  assert.deepEqual(notes, ["pose 2 · clip cuts 1 of the 2 atoms selected · clip selected, or clip off"]);
  await poses.select(1); // shown already
  stage.present();
  assert.equal(notes.length, 1);
  await show(2);
  assert.equal(notes.length, 2);
  assert.equal(notes[1], "pose 3 · clip cuts 3 of the 3 atoms selected · clip selected, or clip off");
  await show(0);
  camera.setFront(null);
  await show(2);
  assert.equal(notes.length, 2);
});

test("a pose changed is installed as one object named after the entry, of kind 'poses'", async () => {
  const { stage, session, poses, b } = opened();
  const rules = session.rules;
  poses.start(1);
  await presentNext(stage);
  assert.equal(await poses.lastSelection!, 1);
  const installed = session.installed!;
  assert.equal(installed.header.atoms, 4); // the receptor's 2 atoms, then the pose's 2
  assert.deepEqual([installed.header.objects, installed.header.blocks],
    [["dock"], [{ start: 0, atoms: 4, residueStart: 0, residues: 2, id: session.objects[0].id }]]);
  assert.equal(session.objects.length, 1);
  const [object] = session.objects;
  assert.deepEqual({ name: object.name, kind: object.kind, visible: object.visible },
    { name: "dock", kind: "poses", visible: true });
  assert.equal(object.scene, installed);
  // The rules re-evaluated on it, kept as the session's; and `object dock` selects every atom of it.
  assert.notEqual(session.rules, rules);
  assert.deepEqual([...session.rules[0].mask], [0, 0, 1, 1]);
  assert.deepEqual([...selectAtoms(installed, "object dock")], [1, 1, 1, 1]);

  // Without a receptor, the pose's own scene is that one object.
  b.receptor = null;
  poses.start(2);
  await presentNext(stage);
  assert.equal(await poses.lastSelection!, 2);
  const alone = session.installed!;
  assert.equal(alone, b.scenes.get(2));
  assert.deepEqual([alone.header.objects, alone.header.blocks],
    [["dock"], [{ start: 0, atoms: 3, residueStart: 0, residues: 1, id: session.objects[0].id }]]);
  assert.deepEqual(session.objects.map((o) => [o.name, o.kind, o.scene]), [["dock", "poses", alone]]);
  assert.deepEqual([...session.rules[0].mask], [1, 1, 1]);
});

test("a pose changed beside another object replaces only the poses object's scene, a rule read again there and nowhere else", async () => {
  const { stage, session, poses, b, drawnScenes, drawnRules, kept, statuses } = opened();
  const other = scene("other", "UNL", 50, 2);
  session.add({ name: "other", kind: "structure", scene: other });
  session.setVisible("other", false);
  session.setPick(4);
  assert.deepEqual([...session.rules[0].mask], [1, 0, 0]); // carried onto the composition: none of other's atoms
  const rules = session.rules, kept0 = session.objects[1];
  poses.start(1);
  await presentNext(stage);
  assert.equal(await poses.lastSelection!, 1);
  assert.equal(b.shown, 1);
  const installed = session.installed!;
  assert.equal(installed.header.atoms, 6); // the receptor's 2 atoms and the pose's 2, then other's 2
  assert.deepEqual(placed(installed), [["dock", 0, 4], ["other", 4, 2]]);
  assert.deepEqual(session.objects.map((o) => [o.name, o.kind, o.visible]),
    [["dock", "poses", true], ["other", "structure", false]]);
  assert.equal(session.objects[1], kept0); // the other object kept as it was
  assert.equal(session.objects[1].scene, other);
  assert.equal(session.objects[0].scene.header.atoms, 4);
  assert.deepEqual([...selectAtoms(installed, "object dock")], [1, 1, 1, 1, 0, 0]);
  // The rule read again on the docking, whose ligand it named; none of other's atoms, which it did not hold.
  assert.notEqual(session.rules, rules);
  assert.equal(session.rules.length, 1);
  assert.equal(session.rules[0].text, "resn UNL");
  assert.deepEqual([...session.rules[0].mask], [0, 0, 1, 1, 0, 0]);
  assert.equal(session.picked, null);
  assert.equal(session.selection, null);
  // Drawn and kept: the installed scene, with the rules and the hiding of other.
  assert.equal(drawnScenes.length, 1);
  assert.equal(drawnScenes[0], installed);
  assert.equal(drawnRules[0], session.drawRules);
  assert.equal(session.drawRules.length, 2);
  assert.deepEqual([...session.drawRules[1].mask], [0, 0, 0, 0, 1, 1]);
  assert.deepEqual(kept, [{ scene: installed, rules: session.drawRules }]);
  assert.equal(kept[0].scene, installed);
  assert.equal(b.loaded.scene, installed);
  const { bounds } = build(installed, session.style, session.drawRules);
  assert.deepEqual(b.loaded.bounds, bounds);
  assert.deepEqual(b.loaded.atomBounds, bounds);
  assert.deepEqual(statuses, ["receptor: 4 atoms"]); // the poses object's scene, as alone
});

test("a selection overtaken by a newer one resolves null, and only the newer pose is installed", async () => {
  const slow = deferred<Scene>();
  const { stage, session, poses, b, fetches, drawnScenes, log } = opened((k) => (k === 1 ? slow.promise : Promise.resolve(pose(k))));
  const one = poses.select(1);
  await tick(); // pose 1 is being fetched
  const two = poses.select(2);
  slow.resolve(pose(1));
  assert.equal(await one, null);
  await presentNext(stage);
  assert.equal(await two, 2);
  assert.deepEqual(fetches, [1, 2]);
  assert.equal(drawnScenes.length, 1);
  assert.equal(session.installed!.header.atoms, 5);
  assert.equal(b.shown, 2);
  assert.equal(b.scenes.has(1), true); // kept for later
  assert.deepEqual(log, ["open", "pose"]);
});

test("a pose the server refuses is said, and the pose shown stays", async () => {
  const refusal = new Error("no position for 1 of the 2 atoms of pose 2");
  const { session, poses, b, drawnScenes, statuses, errors, log } = opened(() => Promise.reject(refusal));
  const { installed } = session;
  poses.start(1);
  await assert.rejects(poses.lastSelection!, refusal);
  assert.deepEqual([b.shown, b.requested, b.scenes.has(1), drawnScenes, statuses, errors, log],
    [0, 0, false, [], [], [refusal], ["open"]]);
  assert.equal(session.installed, installed);
});

test("a pose added is an object of its own, of kind 'pose', with one rule on its carbons, kept as other poses are shown", async () => {
  const { stage, session, poses, b, fetches } = opened();
  // Its scene: fetched as a pose is, then the browser's cached one; the pose alone, not the receptor.
  const second = await poses.poseScene(b, 1);
  assert.deepEqual(fetches, [1]);
  assert.equal(b.scenes.get(1), second);
  assert.equal(await poses.poseScene(b, 1), second);
  assert.deepEqual(fetches, [1]);
  assert.equal(keptPoseName(b, 1), "dock-2");
  assert.deepEqual(keepPose(session, b, 1, second, "#2a9d8f"), { name: "dock-2", atoms: 2 });
  assert.equal(second.header.objects, undefined); // the cached scene is left as it was
  assert.deepEqual(session.objects.map((o) => [o.name, o.kind, o.visible, o.scene.header.atoms]),
    [["dock", "poses", true, 1], ["dock-2", "pose", true, 2]]);
  let installed = session.installed!;
  assert.deepEqual(placed(installed), [["dock", 0, 1], ["dock-2", 1, 2]]);
  // One rule added, after the others: its carbons (C, N: the first atom) in the colour given.
  assert.equal(session.rules.length, 2);
  const rule = session.rules[1];
  assert.deepEqual({ kind: rule.kind, value: rule.value, text: rule.text },
    { kind: "color", value: [0x2a, 0x9d, 0x8f], text: "object dock-2 and elem C" });
  assert.deepEqual([...rule.mask], [0, 1, 0]);
  // Added again: refused, changing nothing.
  const objects = session.objects, rules = session.rules;
  assert.throws(() => keepPose(session, b, 1, second, "#c2185b"), /^Error: pose 2 is already in the view as dock-2$/);
  assert.equal(session.objects, objects);
  assert.equal(session.rules, rules);

  // Another pose shown replaces only the docking's object: the pose added stays, its rule on its own carbons.
  poses.start(2);
  await presentNext(stage);
  assert.equal(await poses.lastSelection!, 2);
  installed = session.installed!;
  assert.deepEqual(placed(installed), [["dock", 0, 5], ["dock-2", 5, 2]]);
  assert.deepEqual(session.objects.map((o) => [o.name, o.kind]), [["dock", "poses"], ["dock-2", "pose"]]);
  assert.deepEqual(session.rules.map((r) => r.text), ["resn UNL", "object dock-2 and elem C"]);
  assert.deepEqual([...session.rules[1].mask], [0, 0, 0, 0, 0, 1, 0]);
  assert.deepEqual([...selectAtoms(installed, "object dock-2")], [0, 0, 0, 0, 0, 1, 1]);

  // The pose shown may be added too; closing a pose added takes its rule with it.
  assert.deepEqual(keepPose(session, b, 2, b.scenes.get(2)!, "#c2185b"), { name: "dock-3", atoms: 3 });
  assert.deepEqual(session.objects.map((o) => o.name), ["dock", "dock-2", "dock-3"]);
  session.remove("dock-2");
  assert.deepEqual(session.objects.map((o) => o.name), ["dock", "dock-3"]);
  assert.deepEqual(session.rules.map((r) => r.text), ["resn UNL", "object dock-3 and elem C"]);
});

test("a docking's object under another name than its entry's: its poses fetched by the entry, its scene replaced by its kind", async () => {
  const { stage, session, poses, fetches, errors } = opened(undefined, "site");
  // An object that has the entry's name is not the docking.
  const other = scene("other", "LIG", 50, 2);
  session.add({ name: "dock", kind: "structure", scene: other });
  poses.start(1);
  await presentNext(stage);
  assert.equal(await poses.lastSelection!, 1);
  assert.deepEqual([fetches, errors], [[1], []]); // fetchPose is asked for the entry's
  assert.equal(session.objects[1].scene, other);
  assert.deepEqual(placed(session.installed!), [["site", 0, 4], ["dock", 4, 2]]);
  assert.deepEqual(session.objects[0].scene.header.objects, ["site"]);
  assert.deepEqual(session.objects[0].origin, { kind: "entry", entry: "dock" });
  assert.equal(stage.presented, "site");
});

test("a pose is refused when an object holds it, whatever its name, and when another has the name it would take", () => {
  const { session, b } = opened(undefined, "site");
  const colour = "#2a9d8f";
  // Named from the docking's object; its origin, the docking's entry, the pose and its colour.
  assert.deepEqual(keepPose(session, b, 0, pose(0), colour), { name: "site-1", atoms: 1 });
  assert.deepEqual(session.objects[1].origin, { kind: "pose", docking: "dock", pose: 0, colour });
  assert.equal(session.rules[1].text, "object site-1 and elem C");
  assert.equal(session.poseRuleOf(session.rules[1]), session.objects[1].id);
  session.add({ name: "best", kind: "pose", scene: scene("pose 1", "UNL", 10, 2),
    origin: { kind: "pose", docking: "dock", pose: 1, colour } });
  session.add({ name: "dock-3", kind: "structure", scene: scene("other", "LIG", 50, 2) });
  const refusals = () => [0, 1, 2].map((k) => keepRefusal(session.objects, b, k));
  assert.deepEqual(refusals(),
    ["pose 1 is already in the view as site-1", "pose 2 is already in the view as best", null]);
  session.add({ name: "site-3", kind: "structure", scene: scene("another", "LIG", 60, 2) });
  assert.equal(refusals()[2], "'site-3' is already open");
  const { objects, rules } = session;
  assert.throws(() => keepPose(session, b, 1, pose(1), colour), { message: "pose 2 is already in the view as best" });
  assert.throws(() => keepPose(session, b, 2, pose(2), colour), { message: "'site-3' is already open" });
  assert.equal(session.objects, objects);
  assert.equal(session.rules, rules);
});

test("a pose's rule is on its own carbons alone, by their index ranges where its name cannot say them", () => {
  const { session, b } = opened();
  keepPose(session, b, 1, pose(1), "#238c8c", "OR_ref");
  keepPose(session, b, 2, pose(2), "#604dbf", "OR");
  assert.deepEqual(session.rules.slice(1).map((r) => [r.text, [...r.mask]]),
    [["object OR_ref and elem C", [0, 1, 0, 0, 0, 0]], ["index 3", [0, 0, 0, 1, 0, 0]]]);
  assert.deepEqual(session.rules.map((r) => session.poseRuleOf(r)), [null, session.objects[1].id, session.objects[2].id]);
});

test("a pose without carbons takes no rule, nor a colour from the others; a session's line gives it one, as it counts on", () => {
  const dry = { ...pose(1), elements: new Uint8Array([7, 8]) }, colour = "#238c8c";
  const { session, b } = opened();
  const { rules } = session;
  assert.deepEqual(keepPose(session, b, 1, dry, colour), { name: "dock-2", atoms: 2 });
  assert.deepEqual([session.rules.map((r) => r.text), addedColor(session.rules)], [rules.map((r) => r.text), colour]);
  // Saved: its `pose add` line, which gives it the rule as the session opens, and that one's removal.
  const lines = objectLines(session, ["dock"]);
  assert.deepEqual([lines.lines, lines.rules], [["open dock", `pose add 2 ${colour}`, "remove 1"], []]);
  // A session saved before, which says no removal, or `rule last off`, opens with it.
  const { session: again, b: browser } = opened();
  keepPose(again, browser, 1, dry, colour, undefined, true);
  const own = again.rules[1];
  assert.deepEqual([own.text, [...own.mask], again.poseRuleOf(own)],
    ["object dock-2 and elem C", [0, 0, 0], again.objects[1].id]);
  assert.deepEqual(objectLines(again, ["dock"]).lines, ["open dock", `pose add 2 ${colour}`]);
});

test("a pose added's own rule is remembered by identity, told apart from a person's rule with the same text", async () => {
  const { stage, session, poses, b } = opened();
  const second = await poses.poseScene(b, 1);
  keepPose(session, b, 1, second, "#2a9d8f");
  const own = session.rules[1], { id } = session.objects[1];
  assert.equal(session.poseRuleOf(own), id);
  assert.equal(session.poseRuleOf(session.rules[0]), null); // the rule given before, "resn UNL"
  // A person's rule with the very same text and setting is not the pose's.
  session.addRule({ kind: "color", value: [0x2a, 0x9d, 0x8f] }, "object dock-2 and elem C",
    selectAtoms(session.installed!, "object dock-2 and elem C"));
  const person = session.rules[2];
  assert.deepEqual([own.text, person.text], ["object dock-2 and elem C", "object dock-2 and elem C"]);
  assert.equal(session.poseRuleOf(person), null);
  /** Which object's own each of the session's rules is, in order. */
  const marks = () => session.rules.map((r) => session.poseRuleOf(r));
  assert.deepEqual(marks(), [null, id, null]);

  // Carried onto another composition (an object added, then closed): the copy of the pose's rule is still its own.
  session.add({ name: "other", kind: "structure", scene: scene("other", "UNL", 50, 2) });
  assert.notEqual(session.rules[1], own);
  assert.deepEqual(marks(), [null, id, null]);
  session.remove("other");
  assert.deepEqual(marks(), [null, id, null]);

  // Another pose shown re-evaluates the rules: the pose's still its own, the person's still not.
  poses.start(2);
  await presentNext(stage);
  assert.equal(await poses.lastSelection!, 2);
  assert.deepEqual(session.rules.map((r) => r.text), ["resn UNL", "object dock-2 and elem C", "object dock-2 and elem C"]);
  assert.deepEqual(marks(), [null, id, null]);

  // A rule marked by hand is one (markPoseRule returns it), and a fresh object is not.
  const marked = { text: "x" };
  assert.equal(session.markPoseRule(marked, 5), marked);
  assert.equal(session.poseRuleOf(marked), 5);
  assert.equal(session.poseRuleOf({ text: "x" }), null);
});

/** A docking open and, beside it, a run of 200 frames that plays, its water hidden: an atom of protein and two waters', the
 * first 1 Å from pose 2's last atom in frame 6 alone. `arrive()`: the pose asked for comes; `come(refused)`: the frame asked
 * for whole. */
function besideRun() {
  const commands = new Commands(), arriving = deferred<Scene>(), whole: ((refused: boolean) => void)[] = [];
  const docking = opened(() => arriving.promise, "dock", (run) => commands.inTurn(run)), { session, stage } = docking;
  session.add({ name: "md", kind: "trajectory", scene: { ...scene("md", "WAT", 100, 3), categories: Uint8Array.of(1, 4, 4) } });
  const md = session.objects[1], hidden = new Float32Array(400), asked: string[] = [];
  const fetch: FetchLike = async (url) => {
    const query = new URL(url, "http://localhost").searchParams, own = query.get("atoms") === "dry";
    const start = Number(query.get("start")), count = Math.min(Number(query.get("count")), 200 - start);
    asked.push(`${start}+${count}${own ? " dry" : ""}`);
    if (!own && await new Promise((resolve) => { whole.push(resolve); })) return new Response("no", { status: 500 });
    const frames = Array.from({ length: count }, (_, j) =>
      [100, 0, 0, ...(own ? [] : [start + j === 6 ? 23 : 60, 0, 0, 500, 0, 0])]);
    return new Response(new Float32Array(frames.flat()).buffer, { headers: { "X-Vitrall-Frames": String(count) } });
  };
  const playback = new Playback({ capturing: () => stage.capturing, fps: () => 1000, error: (e) => { throw e; },
    showPositions: (positions) => placeFrame(session.installed!, md.id, positions) });
  const needed = createNeed({ playback, session, drawnAtoms: () => hidden, everything: () => false, used: () => [],
    fitted: () => [], labels: () => [] });
  const stream = new Parts({ name: "md", atoms: 3, frames: 200, fetch, needed, dry: dryAtoms(md.scene.categories, 4) });
  playback.open({ stream, scene: md.scene, requested: 0, shown: 0, pending: Promise.resolve(null) });
  commands.waitFor(() => playback.hold(), () => playback.trajectory);
  session.addRule({ kind: "color", value: [0, 255, 0] }, "resn UNL and within 1.5 of water", new Uint8Array(4));
  playback.setPlaying(true);
  /** Draw as the render loop does until frame k is shown. */
  const playTo = async (k: number) => {
    for (let i = 0; i < 2000 && playback.trajectory!.shown !== k; i++) {
      playback.takeStaged()?.drawn();
      await tick();
    }
    assert.deepEqual([playback.trajectory!.shown, playback.lacking], [k, true]);
  };
  const come = async (refused: boolean) => {
    for (let i = 0; i < 1000 && whole.length === 0; i++) await tick();
    whole.shift()!(refused);
  };
  return { ...docking, playback, asked, playTo, arrive: () => arriving.resolve(pose(2)), come };
}

test("beside a docking left as it is a run plays without its water; a pose come on such a frame waits for it", async () => {
  const { stage, session, poses, b, errors, playback, asked, playTo, arrive, come } = besideRun();
  await playTo(4);
  assert.deepEqual([...new Set(asked)].sort(), ["0+64 dry", "64+64 dry"]);
  poses.start(2);
  await playTo(6); // it goes on while the pose is fetched
  arrive();
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual([b.shown, playback.takeStaged(), asked.at(-1)], [0, null, "6+1"]); // held at that frame
  await come(false);
  await presentNext(stage);
  assert.equal(await poses.lastSelection!, 2);
  assert.deepEqual(session.rules.map((r) => [...r.mask]), [[0, 0, 1, 1, 1, 0, 0, 0], [0, 0, 0, 0, 1, 0, 0, 0]]);
  await playTo(8);
  assert.deepEqual([asked.filter((said) => !said.endsWith(" dry")), errors], [["6+1"], []]);
  playback.close();
});

test("a pose come on a frame whose water does not come is not shown, and says why", async () => {
  const { session, poses, b, errors, playback, playTo, arrive, come } = besideRun(), before = session.installed;
  await playTo(2);
  poses.start(2);
  arrive();
  await come(true);
  await assert.rejects(poses.lastSelection!, /the water of the frame shown did not come: .*the server answered 500/);
  assert.deepEqual([b.shown, b.requested, session.installed === before, errors.length], [0, 0, true, 1]);
  playback.close();
});

test("a pose whose turn comes as an export begins waits for that too", async () => {
  const turns: (() => void)[] = [];
  const { stage, poses, b } = opened(undefined, "dock", (run) => (turns.length ? null : new Promise((resolve) => {
    turns.push(() => resolve(run()));
  })));
  poses.start(1);
  for (let i = 0; i < 20; i++) await tick();
  const shot = deferred<void>(), exported = stage.capture(shot.promise);
  turns[0]();
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(b.shown, 0);
  shot.resolve();
  await exported;
  await presentNext(stage);
  assert.deepEqual([await poses.lastSelection!, b.shown], [1, 1]);
});

test("the colour given as an object came stays on its own carbons as poses of other sizes are shown; a person's `index` stays on its atom", async () => {
  const { stage, session, poses, b } = opened(); // its pose 1 alone: one atom
  const beside = scene("OR", "LIG", 50, 2);
  session.add({ name: "OR", kind: "structure", scene: beside });
  const { setting, text, mask } = carbonsRule(session, "#604dbf");
  session.addRule(setting, text, mask);
  keepPose(session, b, 1, pose(1), "#238c8c", "AND"); // as OR, a word the names after `object` end at
  session.addRule({ kind: "color", value: [0, 0, 255] }, "index 1", Uint8Array.of(0, 1, 0, 0, 0));
  const rules = () => session.rules.slice(1).map((r) => [r.text, r.mask.indexOf(1), r.off === true]);
  assert.deepEqual(rules(), [["index 1", 1, false], ["index 3", 3, false], ["index 1", 1, false]]);
  const own = session.objects[2].id;
  session.setRuleOff(1, true);
  // The receptor's two atoms and the pose's three, then its two.
  for (const [k, at] of [[2, 5], [1, 4], [2, 5]]) {
    poses.start(k);
    await presentNext(stage);
    assert.equal(await poses.lastSelection!, k);
    assert.deepEqual(rules(), [[`index ${at}`, at, true], [`index ${at + 2}`, at + 2, false], ["index 1", at, false]]);
    assert.deepEqual(session.rules.map((r) => session.poseRuleOf(r)), [null, null, own, null]);
  }
});

test("kept, then dropped, the browser is opened again at the pose shown, with the poses fetched", async () => {
  const { stage, poses, b, fetches, log } = opened();
  poses.start(1);
  await presentNext(stage);
  await poses.lastSelection!;
  const coming = poses.select(2), back = poses.keep(); // asked for, and not its turn yet
  poses.drop();
  poses.keep()(); // nothing open: nothing to open again
  assert.equal(await coming, null);
  assert.deepEqual([poses.browser, log.at(-1)], [null, "drop"]);
  back();
  assert.deepEqual([poses.browser === b, b.shown, b.requested, log.at(-1), fetches], [true, 1, 1, "open", [1]]);
  poses.start(0);
  await presentNext(stage);
  assert.deepEqual([await poses.lastSelection!, fetches], [0, [1]]);
});

test("a pose overtaken by another scene is not installed; one installed already is still drawn", async () => {
  const slow = deferred<Scene>();
  const { stage, session, poses, b, log } = opened((k) => (k === 2 ? slow.promise : Promise.resolve(pose(k))));
  const { installed, rules } = session, coming = poses.select(2);
  await tick(); // it is being fetched
  poses.overtake();
  assert.deepEqual([b.shown, b.requested, poses.browser === b], [0, 0, true]);
  slow.resolve(pose(2));
  assert.equal(await coming, null);
  assert.deepEqual([session.installed === installed, session.rules === rules, stage.incoming, log], [true, true, null, ["open"]]);
  const next = poses.select(1);
  for (let i = 0; i < 1000 && !stage.incoming?.ready; i++) await tick(); // installed, not drawn
  poses.overtake();
  await presentNext(stage);
  assert.deepEqual([await next, b.shown, b.requested], [1, 1, 1]);
});

test("dropping the browser settles the selection in flight with null", async () => {
  const { stage, poses, log } = opened();
  const selection = poses.select(1);
  for (let i = 0; i < 1000 && !stage.incoming?.ready; i++) await tick(); // installed, not drawn
  assert.equal(stage.incoming?.ready, true);
  poses.drop();
  assert.equal(poses.browser, null);
  assert.equal(await selection, null);
  assert.deepEqual(log, ["open", "pose", "drop"]);
});
