// `object NAME = SEL, move`: the line, its answers and refusals (atoms of two objects or more among them), queued and
// evaluated at its turn through the view's own objects (createObjectsView); the visibility of the object its atoms left;
// and what keeps atoms (the rules, the selection, the sets, the pick, the labels, the measures, the interactions
// followed, the surface, the fit of a trajectory beside, a kept pose beside a docking), after the move, after a session
// round trip, and after a frame or a pose.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Loaded } from "../src/app/content.ts";
import { Camera } from "../src/core/camera.ts";
import { ownersIn } from "../src/core/layout.ts";
import { composeScenes, nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import type { EngineEvent, InteractionsPayload } from "../src/net/api.ts";
import { registerAlignCommands } from "../src/session/align_commands.ts";
import { type CommandResult, Commands } from "../src/session/commands.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { registerLabelCommands } from "../src/session/label_commands.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import { holderNames, oneObjectRefusal } from "../src/session/moving.ts";
import { registerObjectCommands } from "../src/session/object_commands.ts";
import type { MadeFrom, Origin } from "../src/session/origin.ts";
import type { Playback } from "../src/session/playback.ts";
import { keepPose, Poses } from "../src/session/pose_browser.ts";
import { registerSceneCommands } from "../src/session/scene_commands.ts";
import { reopenedStyling, restoreStyling, savedStyling } from "../src/session/scene_state.ts";
import { chosen, registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands, sessionLines } from "../src/session/session_commands.ts";
import { Stage } from "../src/session/stage.ts";
import { registerSurfaceCommands } from "../src/session/surface_commands.ts";
import { registerThicknessCommand, registerViewCommands } from "../src/session/view_commands.ts";

registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

/** A scene of these residues, one carbon each, 1.2 Å apart along x from `x`, as an object of that name. */
function residuesOf(name: string, x: number, ...residues: string[]): Scene {
  const n = residues.length, table = [...new Set(residues)];
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: n,
      bounds: [[x, 0, 0], [x + 1.2 * (n - 1), 0, 0]], box: null, categories: ["other"],
      names: { atoms: ["C"], residues: table, chains: ["A"] }, arrays: {} },
    positions: Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 0 ? x + 1.2 * (i / 3) : 0)),
    elements: new Uint8Array(n).fill(6), categories: new Uint8Array(n), radii: new Float32Array(n).fill(1.7),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => i), bonds: new Uint32Array(0),
    atomNames: new Uint16Array(n), residueNames: Uint16Array.from(residues, (r) => table.indexOf(r)),
    residueChains: new Uint16Array(n), residueNumbers: Int32Array.from({ length: n }, (_, i) => i + 1),
  }, name);
}

/** The structures of the library: each scene made anew as it is opened or added. */
const STRUCTURES: Record<string, () => Scene> = {
  tryp: () => residuesOf("tryp", 0, "ALA", "BEN", "GLY", "HOH", "HOH"),
  cage: () => residuesOf("cage", 3, "GLY", "BEN"),
  /** Listed only once a test says so (a scene dropped): a ligand of its own. */
  lig: () => residuesOf("lig", 6, "UNL"),
};
/** The trajectory `md`: four atoms of ALA and a ligand, two frames. */
const md = () => residuesOf("md", 0, "ALA", "ALA", "ALA", "ALA", "UNL");
/** md's frames as read: its own positions, then turned and moved. */
function mdFrames(): Float32Array[] {
  const first = Float32Array.from(md().positions), turned = new Float32Array(first.length);
  for (let i = 0; i < first.length; i += 3) [turned[i], turned[i + 1], turned[i + 2]] = [-first[i + 1] + 4, first[i] - 1, 2];
  return [first, turned];
}
const SCENES = [{ name: "tryp", kind: "structure" }, { name: "cage", kind: "structure" }, { name: "dock", kind: "poses" },
  { name: "md", kind: "trajectory" }];

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A view of a real Session with the commands a session's lines run and every module that keeps atoms, all sessions
 * saved in `saved`: copies and moves made by the view's own objects (createObjectsView), queued on a real Stage; a
 * docking `dock` of three poses (two carbons each) and a trajectory `md` of two frames that can be opened; the engine
 * answers no interactions, each payload asked recorded. `scenes`: the library, which a test may add to.
 */
async function moveView(saved: Map<string, string>, scenes: { name: string; kind: string }[] = [...SCENES]) {
  const { createObjectsView } = await import("../src/app/objects.ts");
  const stage = new Stage({ redraw: () => undefined });
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.followLibrary(() => scenes.map((s) => s.name));
  const camera = new Camera(), commands = new Commands(), none = () => undefined;
  const poseScenes = [0, 1, 2].map((k) => residuesOf(`pose${k}`, 10 * k, "UNL", "UNL"));
  const poses = new Poses({ stage, session, camera, aspect: () => 1, fetchPose: async (_, k) => poseScenes[k],
    drawAtoms: (scene, style, rules) => build(scene, style, rules), keepDrawn: none, frame: none, status: none,
    error: none });
  const frames = mdFrames(), shown = { frame: 0 }, key = {};
  const trajectory = () => session.objects.find((o) => o.kind === "trajectory") ?? null;
  /** The load the line dispatched last started: a pose shown. */
  let started: Promise<unknown> | null = null;
  const part = (name: string, as = name) => ({ name: as, kind: name === "md" ? "trajectory" : "structure",
    scene: nameObject((name === "md" ? md : STRUCTURES[name])(), as), origin: { kind: "entry", entry: name } as Origin });
  registerSelectionCommands(commands, { session, addRule: (s, text, mask) => session.addRule(s, text, mask),
    removeRule: (k) => session.removeRule(k), resetRules: () => session.resetRules(), zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerSetCommands(commands, { session });
  const changeStyle = (style: typeof DEFAULT_STYLE) => session.setStyle(style);
  registerViewCommands(commands, { session, changeStyle, changeLook: (name) => session.setLook(name), looks: ["studio"] });
  registerThicknessCommand(commands, { session, changeStyle });
  registerSceneCommands(commands, { get scenes() { return scenes.map((s) => s.name); }, error: none,
    get objects() { return session.objects; },
    open: (name, as = name) => {
      poses.drop();
      shown.frame = 0;
      if (name !== "dock") {
        const p = part(name, as);
        session.install(p.scene, [], [p]);
        return;
      }
      const scene = nameObject(residuesOf("pose0", 0, "UNL", "UNL"), as);
      session.install(scene, [], [{ name: as, kind: "poses", scene, origin: { kind: "entry", entry: name } }]);
      const { bounds } = scene.header;
      const rows = [0, 1, 2].map((index) => ({ index, title: "", score: null, atoms: 2, properties: {} }));
      poses.open({ name, list: { name, count: 3, receptor: false, poses: rows }, receptor: null,
        scenes: new Map(poseScenes.map((s, k) => [k, s])), requested: 0, shown: 0,
        loaded: { scene, style: session.style, atomBounds: bounds, bounds, reach: 0, timings: {} } as Loaded });
    },
    playback: { get trajectory() { return trajectory() ? { stream: { frames: 2 } } : null; },
      seekTo: async (k) => { shown.frame = k; }, step: none, setPlaying: none },
    poses: { get browser() { return poses.browser; }, get order() { return poses.order; },
      start: (k) => {
        poses.start(k);
        started = poses.lastSelection;
      },
      add: async (k, colour, as) => keepPose(session, poses.browser!, k, poseScenes[k], colour ?? "#0080ff", as) },
    orbitals: () => null, chooseOrbital: none, chooseIso: none });
  const fit = registerAlignCommands(commands, { session,
    trajectory: () => (trajectory() ? { key, shown: shown.frame, start: 0, atoms: 5, positions: frames[shown.frame] } : null),
    frame: async (k) => frames[k], redraw: none });
  const status = { textContent: "" };
  const view = createObjectsView({ renderer: { setAtoms: none } as unknown as Renderer, camera, session, stage,
    playback: {} as Playback, poses, scenes, resetDrawn: none, restyle: none,
    status: status as unknown as HTMLElement });
  registerObjectCommands(commands, { scenes, get objects() { return session.objects; },
    add: (name, as) => session.add(part(name, as)),
    close: (name) => {
      if (session.objects.find((o) => o.name === name)?.kind === "poses") poses.drop();
      session.remove(name);
    },
    rename: (name, to) => session.rename(name, to), setVisible: (name, visible) => session.setVisible(name, visible),
    frame: () => (trajectory() ? { shown: shown.frame, frames: 2 } : null),
    pose: () => (poses.browser ? { shown: poses.browser.shown, count: 3 } : null),
    choose: (selection) => chosen({ session }, selection),
    context: () => [...(poses.browser ? [`pose ${poses.browser.shown + 1}`] : []),
      ...(trajectory() ? ["align off", ...fit.sessionLines()] : [])],
    copy: (name, mask, made, scene) => view.copy(name, mask, made, scene),
    holders: (mask, scene) => holderNames(session.objects, ownersIn(scene, session.objects), mask),
    move: (name, pick) => view.move(name, pick) });
  const labels = registerLabelCommands(commands, { session });
  const measures = registerMeasureCommands(commands, { session });
  const asked: InteractionsPayload[] = [];
  const interactions = registerInteractionCommands(commands, { session, ask: (payload) => {
    asked.push(payload);
    return Promise.resolve({ events: [] });
  } });
  const surface = registerSurfaceCommands(commands, { session, colors: (s) => new Uint32Array(s.header.atoms),
    draw: none });
  const nothing = () => [];
  const lines = { interactions: () => interactions.sessionLines(), surface: () => surface.sessionLines(),
    labels: () => labels.sessionLines(), measures: () => measures.sessionLines(), fit: () => fit.sessionLines(),
    box: nothing, view: nothing, clip: nothing };
  const host = { session, docking: () => poses.browser, scenes: () => scenes.map((s) => s.name), lines };
  registerSessionCommands(commands, { ...host,
    dispatch: (line) => {
      started = null;
      const result = commands.dispatch(line, "console");
      return { result, load: started };
    },
    baseline: none,
    save: async (name, text) => {
      saved.set(name, text);
      return { saved: `/inbox/${name}.vitrall` };
    },
    read: async (name) => saved.get(name) ?? null, list: async () => [...saved.keys()] });
  /** The promise's outcome, each scene installed meanwhile presented as a view's frame would. */
  const until = async <T>(promise: Promise<T>): Promise<T> => {
    let done = false;
    const out = promise.finally(() => { done = true; });
    void out.catch(() => undefined);
    for (let i = 0; i < 10000 && !done; i++) {
      await tick();
      stage.present();
    }
    return out;
  };
  /** Run a line, awaiting its later answer and the pose it showed: it must succeed; its answers. */
  const run = async (line: string) => {
    started = null;
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    const load = started;
    const later = result.later ? await until(result.later) : null;
    if (later) assert.equal(later.ok, true, `${line}: ${JSON.stringify(later)}`);
    if (load) assert.notEqual(await until(load), null, line);
    await until(tick());
    return [result.text, later?.ok ? later.text : null];
  };
  /** The frame changed, its positions the same: what follows the frames follows it. */
  const frame = () => {
    interactions.follow();
    measures.follow();
  };
  /** The atoms each keeper holds, by index on the installed scene (the pick, which sessions do not save, apart). */
  const kept = () => ({
    rules: session.rules.map((r) => [r.kind, [...r.mask]]),
    selection: session.selection && [...session.selection.mask],
    sets: session.sets.map((s) => [s.name, [...s.mask]]),
    labels: labels.labels, measures: measures.labels,
    surface: surface.mesh && [...new Set(surface.mesh.nearest)].sort((a, b) => a - b),
  });
  return { session, stage, commands, run, until, frame, kept, asked, fit, frames, shown,
    said: (line: string) => commands.dispatch(line, "console"), lines: () => sessionLines(host) };
}

/** The session `name` opened on a fresh view (another scene shown first), of that library: it must succeed. */
async function reopened(saved: Map<string, string>, name: string, scenes = [...SCENES]) {
  const second = await moveView(saved, scenes);
  await second.run("open cage");
  await second.run(`session open ${name}`);
  return second;
}

const error = (message: string, position: number): CommandResult => ({ ok: false, message, position });

test("oneObjectRefusal: atoms of one object pass; of two or more, refused, their objects named", () => {
  assert.equal(oneObjectRefusal("resn BEN", []), null);
  assert.equal(oneObjectRefusal("resn BEN", ["tryp"]), null);
  assert.equal(oneObjectRefusal("resn BEN", ["tryp", "ref"]),
    "'resn BEN' takes atoms of tryp and ref: move them one object at a time");
  assert.equal(oneObjectRefusal("all", ["a", "b", "c"]), "'all' takes atoms of a, b and c: move them one object at a time");
});

test("object NAME = SEL, move: answered now and once made, from the object it left", async () => {
  const v = await moveView(new Map());
  await v.run("open tryp");
  await v.run("add cage");
  const before = v.session.installed!.header.atoms;
  assert.deepEqual(await v.run("object lig = object tryp and resn BEN, move"),
    ["moving 1 atoms to lig", "object lig · 1 atoms moved from tryp"]);
  assert.deepEqual(v.session.objects.map((o) => [o.name, o.scene.header.atoms]), [["tryp", 4], ["cage", 2], ["lig", 1]]);
  assert.equal(v.session.installed!.header.atoms, before);
  const { origin } = v.session.objects[2];
  assert.ok(origin.kind === "copy");
  assert.deepEqual([origin.made, origin.left], [{ text: "object tryp and resn BEN", context: [],
    before: [{ id: 1, name: "tryp" }, { id: 2, name: "cage" }] }, [1]]);
  // The word in any case, the spaces around the comma any.
  assert.deepEqual(await v.run("OBJECT  w = resn HOH ,  MoVe  "), ["moving 2 atoms to w", "object w · 2 atoms moved from tryp"]);
  assert.deepEqual(v.session.objects.map((o) => o.name), ["tryp", "cage", "lig", "w"]);
});

test("object NAME = SEL, move: refused as a copy is, and for atoms of two objects; Session.move's refusals later, " +
  "at SEL", async () => {
  const v = await moveView(new Map());
  await v.run("open tryp");
  await v.run("add cage");
  assert.deepEqual(v.said("object = resn BEN, move"), error("'object' needs a name before '='", 7));
  assert.deepEqual(v.said("object lig = , move"), error("'object' needs a selection after '='", 13));
  assert.deepEqual(v.said("object lig =, move"), error("'object' needs a selection after '='", 12));
  assert.deepEqual(v.said("object tryp = resn BEN, move"), error("'tryp' is already open", 7));
  assert.deepEqual(v.said("object lig = resn XYZ, move"), error("'resn XYZ' selects no atoms", 13));
  assert.deepEqual(v.said("object lig = resn BEN, move"),
    error("'resn BEN' takes atoms of tryp and cage: move them one object at a time", 13));
  assert.deepEqual(v.said("object lig = all, move"),
    error("'all' takes atoms of tryp and cage: move them one object at a time", 13));
  const result = v.said("object all = object cage, move");
  assert.ok(result?.ok && result.later);
  assert.equal(result.text, "moving 2 atoms to all");
  assert.deepEqual(await v.until(result.later),
    error("nothing would be left of 'cage': to give it another name, rename cage, all", 13));
  assert.deepEqual(v.session.objects.map((o) => o.name), ["tryp", "cage"]);
  // Not the word last: read as a selection, refused as one.
  assert.equal(v.said("object lig = resn BEN, move it")?.ok, false);
  assert.match(v.commands.describe("object") ?? "", /object NAME = SEL\[, move\]/);
});

test("a move out of a hidden object: hidden too, written so, and opened again so", async () => {
  const saved = new Map<string, string>();
  const v = await moveView(saved);
  for (const line of ["open tryp", "add cage", "object tryp off"]) await v.run(line);
  const hidden = [...v.session.hidden!];
  assert.deepEqual(hidden, [1, 1, 1, 1, 1, 0, 0]);
  await v.run("object lig = object tryp and resn BEN, move");
  // Out of a visible one: visible.
  await v.run("object cl = object cage and resn BEN, move");
  const shown = () => v.session.objects.map((o) => [o.name, o.visible]);
  assert.deepEqual(shown(), [["tryp", false], ["cage", true], ["lig", false], ["cl", true]]);
  assert.deepEqual([...v.session.hidden!], hidden); // the same atoms, drawn as they were
  const lines = v.lines();
  assert.ok(lines.includes("object tryp off") && lines.includes("object lig off"), lines.join("\n"));
  assert.ok(!lines.includes("object cl off"), lines.join("\n"));
  await v.run("session save h");
  const w = await reopened(saved, "h");
  assert.deepEqual(w.session.objects.map((o) => [o.name, o.visible]), shown());
  assert.deepEqual([...w.session.hidden!], hidden);
  assert.deepEqual(w.lines(), lines);
});

test("moves queued one after the other: each evaluated at its turn; saved and opened again as they ran", async () => {
  const saved = new Map<string, string>();
  const v = await moveView(saved);
  await v.run("open tryp");
  const first = v.said("object extra = resn BEN or resn HOH, move");
  const second = v.said("object lig = resn BEN, move");
  const third = v.said("object gone = object tryp and resn BEN, move");
  assert.ok(first?.ok && first.later && second?.ok && second.later && third?.ok && third.later);
  assert.deepEqual([first.text, second.text, third.text],
    ["moving 3 atoms to extra", "moving 1 atoms to lig", "moving 1 atoms to gone"]);
  assert.deepEqual(await v.until(first.later), { ok: true, text: "object extra · 3 atoms moved from tryp" });
  // The second takes its atom where the first put it; the third finds none left in tryp.
  assert.deepEqual(await v.until(second.later), { ok: true, text: "object lig · 1 atoms moved from extra" });
  assert.deepEqual(await v.until(third.later), error("'object tryp and resn BEN' selects no atoms", 14));
  assert.deepEqual(v.session.objects.map((o) => [o.name, o.scene.header.atoms]), [["tryp", 2], ["extra", 2], ["lig", 1]]);
  const { origin } = v.session.objects[2];
  assert.ok(origin.kind === "copy");
  assert.deepEqual([origin.made.text, origin.made.before.map((o) => o.name), origin.left], ["resn BEN", ["tryp", "extra"], [2]]);
  const lines = v.lines();
  assert.deepEqual(lines.slice(0, 3), ["open tryp", "object extra = resn BEN or resn HOH, move", "object lig = resn BEN, move"]);
  await v.run("session save q");
  const w = await reopened(saved, "q");
  assert.deepEqual(w.session.objects.map((o) => [o.name, o.scene.header.atoms]), [["tryp", 2], ["extra", 2], ["lig", 1]]);
  assert.deepEqual([...selectAtoms(w.session.installed!, "object lig")], [...selectAtoms(v.session.installed!, "object lig")]);
  assert.deepEqual(w.lines(), lines);
});

test("a move keeps the rules, the selection, the sets, the pick, the labels, the measures, the interactions and the " +
  "surface on their atoms; so do a frame and a session round trip", async () => {
  const saved = new Map<string, string>();
  const first = await moveView(saved);
  for (const line of ["open tryp", "add cage", "color #ff00ff, object tryp and resn BEN", "hide resn HOH",
    "label object tryp and resn GLY", "distance object tryp and resn ALA, object tryp and resn BEN",
    "define site = object cage", "select object tryp and resn BEN", "interactions object tryp and resn BEN",
    "surface object tryp and resn BEN"]) await first.run(line);
  first.session.setPick(1);
  await tick();
  const kept = first.kept(), asked = first.asked.length;
  assert.equal(kept.labels.length, 1);
  assert.equal(kept.measures.length, 1);
  await first.run("object lig = object tryp and resn BEN, move");
  assert.deepEqual(first.kept(), kept);
  assert.equal(first.session.picked, 1);
  assert.equal(first.asked.length, asked); // its result drawn still: the very atoms, at the very positions
  assert.deepEqual(first.session.rules.map((r) => r.text), ["object tryp lig and resn BEN", "resn HOH"]);
  // A frame, its positions the same.
  first.frame();
  await tick();
  assert.deepEqual(first.kept(), kept);
  assert.equal(first.session.picked, 1);
  const request = first.asked[first.asked.length - 1];
  assert.deepEqual(request, first.asked[asked - 1]);
  // A session round trip: the same atoms held, the same lines, the engine asked the same.
  const lines = first.lines();
  assert.ok(lines.includes("object lig = object tryp and resn BEN, move"), lines.join("\n"));
  await first.run("session save k1");
  const second = await reopened(saved, "k1");
  assert.deepEqual(second.kept(), kept);
  assert.deepEqual(second.lines(), lines);
  assert.deepEqual(second.session.objects.map((o) => o.name), ["tryp", "cage", "lig"]);
  assert.deepEqual(second.asked[second.asked.length - 1], request);
  second.frame();
  await tick();
  assert.deepEqual(second.kept(), kept);
  assert.deepEqual(second.asked[second.asked.length - 1], request);
});

test("waters moved and closed: gone, written so, and the session opens to the same", async () => {
  const saved = new Map<string, string>();
  const first = await moveView(saved);
  for (const line of ["open tryp", "color #ff0000, object tryp and resn BEN", "object w = resn HOH, move", "close w",
    "object w = resn GLY, move", "close w"]) await first.run(line);
  assert.deepEqual(first.session.objects.map((o) => [o.name, o.scene.header.atoms]), [["tryp", 2]]);
  assert.deepEqual(first.session.closed.map((o) => [o.name, o.was]), [["w-1", "w"], ["w", undefined]]);
  const lines = first.lines();
  // Each closed under the name it was closed with: its close comes before the later one is made.
  assert.deepEqual(lines.slice(0, 5), ["open tryp", "object w = resn HOH, move", "close w", "object w = resn GLY, move",
    "close w"]);
  await first.run("session save k2");
  const second = await reopened(saved, "k2");
  assert.deepEqual(second.kept(), first.kept());
  assert.deepEqual(second.lines(), lines);
  assert.deepEqual(second.session.closed.map((o) => o.name), ["w-1", "w"]);
});

test("the styling of a scene left reads its texts among the closed objects atoms were moved to", async () => {
  const v = await moveView(new Map());
  await v.run("open tryp");
  await v.run("color #ff0000, object tryp and (resn HOH or resn ALA)");
  await v.run("object w = resn HOH, move");
  assert.deepEqual(v.session.rules.map((r) => r.text), ["object tryp w and (resn HOH or resn ALA)"]);
  await v.run("close w");
  // Closed, no text kept names it: none means an object later given its name.
  assert.deepEqual(v.session.rules.map((r) => r.text), ["object tryp and (resn HOH or resn ALA)"]);
  const styling = savedStyling(v.session, null);
  assert.deepEqual(styling.objects, [{ name: "tryp", own: true }, { name: "w", own: false }]);
  // Opened again (as tryp, its waters back): the rule on them, never on an object named w opened beside.
  const reopenedRules = reopenedStyling(styling, "tryp");
  assert.deepEqual(reopenedRules.rules.map((r) => r.text), ["object tryp and (resn HOH or resn ALA)"]);
  const scene = residuesOf("tryp", 0, "ALA", "HOH"), w = residuesOf("w", 5, "HOH");
  const both = composeScenes([{ name: "tryp", scene }, { name: "w", scene: w }]);
  assert.deepEqual([...restoreStyling(reopenedRules, both, DEFAULT_STYLE).rules[0].mask], [1, 1, 0]);
});

test("the interactions followed after a move: the carrying is built once for the objects (as the move checks the " +
  "query), never again at a frame; another query builds its own", async () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const parts = [{ name: "tryp", kind: "structure", scene: STRUCTURES.tryp() },
    { name: "cage", kind: "structure", scene: STRUCTURES.cage() }];
  session.install(composeScenes(parts), [], parts);
  const commands = new Commands();
  const lines = registerInteractionCommands(commands, { session,
    ask: async () => ({ events: [] }) });
  const scene = session.installed!, picked = selectAtoms(scene, "resn BEN");
  session.setSelection({ scene, mask: picked, atoms: 2, residues: 2, text: "resn BEN" });
  const made = (text: string): MadeFrom => ({ text, before: session.objects.map(({ id, name }) => ({ id, name })),
    context: [] });
  /** Follow `text`, move what `moved` selects, then show four frames: how many times the objects it was given on were
   * mapped during the move (the move's own uses too), and how many times since, after each frame. */
  const built = async (text: string, moved: string) => {
    const given = session.objects;
    const result = commands.dispatch(`interactions ${text}`, "console");
    assert.ok(result?.ok && result.later);
    await result.later;
    let count = 0;
    const map = given.map;
    Object.defineProperty(given, "map", { configurable: true,
      value: (...args: Parameters<typeof map>) => {
        count++;
        return map.apply(given, args);
      } });
    session.move(`m${session.objects.length}`, selectAtoms(session.installed!, moved), made(moved));
    const during = count;
    count = 0;
    const counts: number[] = [];
    for (let k = 0; k < 4; k++) {
      lines.follow();
      await tick();
      counts.push(count);
    }
    return { during, counts };
  };
  // `selected` kept: carried as the move checks the query, never again at a frame; a text that keeps no mask: never.
  const once = await built("selected or resn GLY", "resn HOH and object tryp");
  assert.ok(once.during > 0);
  assert.deepEqual(once.counts, [0, 0, 0, 0]);
  lines.remove();
  assert.deepEqual((await built("resn GLY or resn ALA", "resn GLY and object cage")).counts, [0, 0, 0, 0]);
  // Another query keeping a mask as saved, once following stopped: carried for itself at the first frame, never again.
  commands.dispatch("interactions off", "console");
  const again = (await built("selected", "resn ALA and object tryp")).counts;
  assert.ok(again[0] > 0);
  assert.deepEqual(again, again.map(() => again[0]));
});

/** Each rule as its text, its setting and its atoms, and whether it is a kept pose's own. */
function rulesOf(session: Session) {
  return session.rules.map((r) => [r.text, r.kind, JSON.stringify((r as { value?: unknown }).value ?? null), [...r.mask],
    session.poseRuleOf(r) !== null]);
}

test("beside a docking: its atoms refused; a kept pose and the atoms moved keep their atoms and colours as the poses " +
  "change, and after a session opened on a fresh view", async () => {
  const saved = new Map<string, string>();
  const v = await moveView(saved);
  for (const line of ["open dock", "add tryp", "pose add 2 #ff0000", "color #ff00ff, object tryp and resn BEN"]) {
    await v.run(line);
  }
  const refused = v.said("object p = object dock, move");
  assert.ok(refused?.ok && refused.later);
  assert.deepEqual(await v.until(refused.later), error("'dock' is a docking: the next pose would bring its atoms back; "
    + "copy them, without ', move'", 11));
  await v.run("object lig = object tryp and resn BEN, move");
  const atoms = (w: typeof v, name: string) => [...selectAtoms(w.session.installed!, `object ${name}`)];
  const held = (w: typeof v) => {
    assert.deepEqual(rulesOf(w.session).map((r) => r[3]), [atoms(w, "dock-2"), atoms(w, "lig")]);
    return rulesOf(w.session);
  };
  const rules = held(v);
  assert.deepEqual(rules.map((r) => [r[2], r[4]]), [["[255,0,0]", true], ["[255,0,255]", false]]);
  await v.run("pose 3");
  assert.deepEqual(v.session.objects.map((o) => o.name), ["dock", "tryp", "dock-2", "lig"]);
  assert.deepEqual(held(v), rules);
  const lines = v.lines();
  assert.deepEqual(lines.slice(0, 5), ["open dock", "add tryp", "pose add 2 #ff0000", "pose 1",
    "object lig = object tryp and resn BEN, move"]);
  await v.run("session save d");
  const w = await reopened(saved, "d");
  assert.deepEqual(w.session.objects.map((o) => o.name), ["dock", "tryp", "dock-2", "lig"]);
  assert.deepEqual(held(w), rules);
  assert.deepEqual(w.lines(), lines);
  // A pose change on the view opened again: the same atoms, the same colours.
  await w.run("pose 2");
  assert.deepEqual(held(w), rules);
  await v.run("pose 2");
  assert.deepEqual(held(v), rules);
});

test("beside a trajectory: its atoms refused; the fit holds its atoms after a move, at each frame, and after a " +
  "session opened on a fresh view", async () => {
  const saved = new Map<string, string>();
  const v = await moveView(saved);
  for (const line of ["open md", "add tryp", "align object md and resn ALA"]) await v.run(line);
  const refused = v.said("object p = object md and resn UNL, move");
  assert.ok(refused?.ok && refused.later);
  assert.deepEqual(await v.until(refused.later), error("'md' is a trajectory: the next frame would bring its atoms "
    + "back; copy them, without ', move'", 11));
  const fitted = (w: typeof v) => [...w.fit.fit(w.frames[1])];
  const fitLines = v.fit.sessionLines(), fit = fitted(v), mask = [...v.fit.alignment!.mask];
  await v.run("object lig = object tryp and resn BEN, move");
  assert.deepEqual(v.fit.sessionLines(), fitLines);
  assert.deepEqual(fitted(v), fit);
  await v.run("frame 2");
  assert.equal(v.shown.frame, 1);
  assert.deepEqual(fitted(v), fit);
  assert.deepEqual([...v.fit.alignment!.mask], mask);
  const lines = v.lines();
  await v.run("session save t");
  const w = await reopened(saved, "t");
  assert.deepEqual(w.session.objects.map((o) => [o.name, o.scene.header.atoms]), [["md", 5], ["tryp", 4], ["lig", 1]]);
  assert.equal(w.shown.frame, 1);
  assert.deepEqual(fitted(w), fit);
  assert.deepEqual([...w.fit.alignment!.mask], mask);
  assert.deepEqual(w.lines(), lines);
  await w.run("frame 1");
  assert.deepEqual(fitted(w), fit);
  assert.deepEqual(w.fit.sessionLines(), [...fitLines.slice(0, -1), "frame 1"]);
});

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** interaction_commands.test.ts's sample: 0-1 A:ALA 1 (N, CA); 2 A:WAT 2, a water; 3-4 UNL 3 without a chain (C1, O1);
 * 5 A:GLY 4, 30 Å away; 6 B:SER 5 (OG). Bonds N-CA, C1-O1 and CA-CA(GLY). */
function waterBridge(): Scene {
  const atoms: [string, string, number, number, string, string, [number, number, number]][] = [
    ["N", "ALA", 1, 7, "protein", "A", [0, 0, 0]], ["CA", "ALA", 1, 6, "protein", "A", [1, 0, 0]],
    ["O", "WAT", 2, 8, "water", "A", [0, 2, 0]], ["C1", "UNL", 3, 6, "ligand", "", [0, 4, 0]],
    ["O1", "UNL", 3, 8, "ligand", "", [0, 5, 0]], ["CA", "GLY", 4, 6, "protein", "A", [30, 0, 0]],
    ["OG", "SER", 5, 8, "protein", "B", [0, 10, 0]],
  ];
  const n = atoms.length, table = (k: 0 | 1 | 5) => [...new Set(atoms.map((a) => a[k]))];
  const [atomTable, residueTable, chainTable] = [table(0), table(1), table(5)];
  const residues: number[] = [], firsts: number[] = [], residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) {
      residues.push(a[2]);
      firsts.push(i);
    }
    residueIndex[i] = residues.length - 1;
  });
  const bonds = [0, 1, 3, 4, 1, 5];
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: bonds.length / 2,
      residues: residues.length, bounds: [[0, 0, 0], [30, 10, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable as string[], residues: residueTable as string[], chains: chainTable as string[] },
      arrays: {} },
    positions: new Float32Array(atoms.flatMap((a) => a[6])), elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))), radii: new Float32Array(n).fill(1.5),
    residueIndex, bonds: new Uint32Array(bonds), atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(firsts.map((i) => residueTable.indexOf(atoms[i][1]))),
    residueChains: new Uint16Array(firsts.map((i) => chainTable.indexOf(atoms[i][5]))),
    residueNumbers: new Int32Array(residues),
  };
}

/** UNL's O1 bridged to ALA's N through the water, as the engine answers it (the system's indices). */
const BRIDGE: EngineEvent = { type: "water_bridge", sense: "", cumple: 1, d: 2.7, d2: null, ang: 140.6, ang2: null,
  at_a: 4, at_b: 0, agua: 2, agua2: null, atoms_a: ["O1"], atoms_b: ["N"], ra: 2, rb: 0 };

test("the pick through a move with the interactions followed: their partners drawn still, the water picked among " +
  "them picked still, the engine not asked again", async () => {
  const { createAtoms } = await import("../src/app/atoms.ts");
  const { createObjectsView } = await import("../src/app/objects.ts");
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  /** The water's radius in each upload and update of the atoms. */
  const water: number[] = [];
  const renderer = { setCartoon: () => undefined, setSelected: () => undefined,
    setAtoms: (atoms: Float32Array) => { water.push(atoms[2 * 4 + 3]); },
    updateAtoms: (atoms: Float32Array) => { water.push(atoms[2 * 4 + 3]); } } as unknown as Renderer;
  const camera = new Camera();
  const atoms = createAtoms({ renderer, camera, session, aspect: () => 1,
    poseBrowser: () => null, loaded: () => null });
  session.install(waterBridge());
  const drawn = () => atoms.drawnAtoms(session.installed!)[2 * 4 + 3];
  assert.equal(drawn(), 0); // a water: not drawn but as a partner
  const commands = new Commands(), asked: InteractionsPayload[] = [];
  registerInteractionCommands(commands, { session, partners: (partners, redraw) => atoms.setPartners(partners, redraw),
    ask: async (payload) => {
      asked.push(payload);
      return { events: [BRIDGE] };
    } });
  const stage = new Stage({ redraw: () => undefined });
  const view = createObjectsView({ renderer: atoms.renderer, camera, session, stage, playback: {} as Playback,
    poses: { browser: null } as unknown as Poses, scenes: [], resetDrawn: atoms.resetDrawn,
    restyle: () => atoms.restyle(), status: { textContent: "" } as unknown as HTMLElement });
  const result = commands.dispatch("interactions resn UNL", "console");
  assert.ok(result?.ok && result.later);
  assert.equal((await result.later).ok, true);
  const radius = drawn();
  assert.ok(radius > 0);
  session.setPick(2);
  const made: MadeFrom = { text: "resn UNL", before: session.objects.map(({ id, name }) => ({ id, name })), context: [] };
  let done = false;
  const moving = view.move("lig", () => ({ mask: selectAtoms(session.installed!, "resn UNL"), made }))
    .finally(() => { done = true; });
  for (let i = 0; i < 1000 && !done; i++) {
    await tick();
    stage.present();
  }
  assert.deepEqual(await moving, { atoms: 2, from: ["scene"] });
  assert.deepEqual(session.objects.map((o) => o.name), ["scene", "lig"]);
  assert.equal(session.picked, 2);
  assert.equal(drawn(), radius);
  assert.equal(water[water.length - 1], radius); // drawn last as it was
  assert.equal(asked.length, 1);
  assert.equal(session.interactions?.scene, session.installed);
  assert.deepEqual(session.interactions?.events, [BRIDGE]);
});

test("a closed move destination's name given to another object: no text kept means it, through a pose and a " +
  "session opened again", async () => {
  const saved = new Map<string, string>();
  const v = await moveView(saved);
  for (const line of ["open dock", "add tryp", "select object tryp", "define site = object tryp",
    "color #ff00ff, object tryp", "surface object tryp", "object lig = object tryp and resn BEN, move"]) {
    await v.run(line);
  }
  const texts = () => [v.session.rules[0].text, v.session.selection!.text, v.session.sets[0].text];
  assert.deepEqual(texts(), ["object tryp lig", "object tryp lig", "object tryp lig"]);
  await v.run("close lig");
  assert.deepEqual(texts(), ["object tryp", "object tryp", "object tryp"]);
  await v.run("add cage as lig");
  assert.deepEqual(v.session.objects.map((o) => o.name), ["dock", "tryp", "lig"]);
  // Every keeper on tryp's four atoms, never on the new lig's.
  const four = [0, 0, 1, 1, 1, 1, 0, 0];
  const held = v.kept();
  assert.deepEqual([held.rules, held.selection, held.sets, held.surface],
    [[["color", four]], four, [["site", four]], [2, 3, 4, 5]]);
  const lines = v.lines();
  assert.ok(lines.includes("surface object tryp"), lines.join("\n"));
  await v.run("session save n1");
  await v.run("pose 2");
  assert.deepEqual(v.kept(), held);
  const w = await reopened(saved, "n1");
  assert.deepEqual(w.session.objects.map((o) => o.name), ["dock", "tryp", "lig"]);
  assert.deepEqual(w.kept(), held);
  assert.deepEqual(w.lines(), lines);
  await w.run("pose 2");
  assert.deepEqual(w.kept(), held);
});

test("a byobject across the cut: by its index ranges from the move, through a pose and a session opened again; the " +
  "interactions followed so, through a frame", async () => {
  const saved = new Map<string, string>();
  const v = await moveView(saved);
  const by = "byobject (object tryp and resn BEN)";
  for (const line of ["open dock", "add tryp", `select ${by}`, `define site = ${by}`, `color #ff00ff, ${by}`,
    `surface ${by}`]) await v.run(line);
  const held = v.kept();
  assert.deepEqual(held.selection, [0, 0, 1, 1, 1, 1, 1]);
  await v.run("object lig = object tryp and resn BEN, move");
  assert.deepEqual(v.kept(), held);
  assert.deepEqual([v.session.rules[0].text, v.session.selection!.text, v.session.sets[0].text],
    ["index 2-6", "index 2-6", "index 2-6"]);
  const lines = v.lines();
  assert.ok(lines.includes("surface index 2-6"), lines.join("\n"));
  await v.run("session save b1");
  await v.run("pose 2");
  assert.deepEqual(v.kept(), held);
  const w = await reopened(saved, "b1");
  assert.deepEqual(w.kept(), held);
  assert.deepEqual(w.lines(), lines);
  await w.run("pose 2");
  assert.deepEqual(w.kept(), held);

  // Beside a trajectory: the interactions of tryp's ALA (index 5), followed through a frame, and after a session.
  const t = await moveView(saved);
  for (const line of ["open md", "add tryp", `interactions ${by} and resn ALA`]) await t.run(line);
  const request = t.asked[t.asked.length - 1];
  assert.deepEqual(request.a.length, 1);
  await t.run("object lig = object tryp and resn BEN, move");
  assert.ok(t.lines().includes("interactions index 5"), t.lines().join("\n"));
  const asked = t.asked.length;
  t.frame();
  await tick();
  assert.equal(t.asked.length, asked + 1);
  assert.deepEqual(t.asked[asked], request);
  await t.run("session save b2");
  const u = await reopened(saved, "b2");
  assert.ok(u.lines().includes("interactions index 5"), u.lines().join("\n"));
  u.frame();
  await tick();
  assert.deepEqual(u.asked[u.asked.length - 1], request);
});

test("a closed move destination's name taken by a scene of the library: written under the name it has now, saved " +
  "and opened again", async () => {
  const saved = new Map<string, string>();
  const scenes = [...SCENES];
  const v = await moveView(saved, scenes);
  for (const line of ["open tryp", "select object tryp", "object lig = resn BEN, move", "close lig"]) await v.run(line);
  scenes.push({ name: "lig", kind: "structure" }); // lig.pdb dropped
  await v.run("add lig");
  assert.deepEqual(v.session.closed.map((o) => [o.name, o.was]), [["lig-1", "lig"]]);
  const lines = v.lines();
  assert.deepEqual(lines.slice(0, 4), ["open tryp", "object lig-1 = resn BEN, move", "close lig-1", "add lig"]);
  await v.run("session save l1");
  const w = await reopened(saved, "l1", [...scenes]);
  assert.deepEqual(w.session.objects.map((o) => [o.name, o.scene.header.atoms]), [["tryp", 4], ["lig", 1]]);
  assert.deepEqual(w.session.closed.map((o) => o.name), ["lig-1"]);
  assert.deepEqual(w.kept(), v.kept());
  assert.deepEqual(w.lines(), lines);
});

test("a text that no longer selected its atoms before a move is checked against them: by their index ranges from the " +
  "move, through a pose and a session opened again", async () => {
  const saved = new Map<string, string>();
  const v = await moveView(saved);
  for (const line of ["open dock", "add tryp", "select resn BEN", "define site = resn BEN", "color #ff0000, resn BEN",
    "add tryp as ref"]) await v.run(line);
  // `resn BEN` now meets ref's BEN too, while what keeps it holds tryp's alone.
  const ben = [...selectAtoms(v.session.installed!, "object tryp and resn BEN")];
  await v.run("object lig = object tryp and resn BEN, move");
  assert.deepEqual([...selectAtoms(v.session.installed!, "object lig")], ben);
  const texts = () => [v.session.rules[0].text, v.session.selection!.text, v.session.sets[0].text];
  assert.deepEqual(texts(), ["index 3", "index 3", "index 3"]);
  const held = v.kept();
  assert.deepEqual([held.rules, held.selection, held.sets], [[["color", ben]], ben, [["site", ben]]]);
  const lines = v.lines();
  await v.run("session save s1");
  await v.run("pose 2");
  assert.deepEqual(v.kept(), held);
  const w = await reopened(saved, "s1");
  assert.deepEqual(w.kept(), held);
  assert.deepEqual(w.lines(), lines);
  await w.run("pose 2");
  assert.deepEqual(w.kept(), held);
});

test("the fit and `interactions selected` are checked at a move as the other live texts: the live answers say their " +
  "atoms' index ranges once their texts no longer select them", async () => {
  const saved = new Map<string, string>();
  const v = await moveView(saved);
  const by = "object md and within 3 of (byobject (object tryp and resn BEN))";
  for (const line of ["open md", "add tryp", `align ${by}`]) await v.run(line);
  assert.deepEqual(v.said("align"), { ok: true, text: `align · ${by} · on frame 1` });
  const fit = [...v.fit.fit(v.frames[1])];
  await v.run("object lig = object tryp and resn BEN, move");
  // byobject now meets lig alone, within 3 Å of four of md's five atoms: the fit keeps its five, said so.
  assert.equal(selectAtoms(v.session.installed!, by.replace("tryp", "tryp lig")).filter(Boolean).length, 4);
  assert.deepEqual(v.said("align"), { ok: true, text: "align · index 0-4 · on frame 1" });
  assert.deepEqual([...v.fit.fit(v.frames[1])], fit);
  assert.deepEqual(v.fit.sessionLines(), ["frame 1", "align index 0-4", "frame 1"]);

  const t = await moveView(saved);
  for (const line of ["open tryp", "select byobject resn BEN", "interactions selected"]) await t.run(line);
  assert.equal(t.session.interactions?.text, "byobject resn BEN");
  await t.run("object lig = resn BEN, move");
  assert.equal(t.session.interactions?.text, "index 0-4");
  assert.ok(t.lines().includes("interactions index 0-4"), t.lines().join("\n"));
});
