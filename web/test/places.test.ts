// What the view does as an object is put somewhere else (app/places.ts), over the real session, commands, frames, poses and
// openings, with no GPU: what the renderer holds, what follows, what Frame pose frames, undo, a copy's lines; and a docking
// left while a pose installed is not drawn yet, which comes back at it (app/opening.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { createPlaces } from "../src/app/places.ts";
import { cameraPart } from "../src/app/parked.ts";
import { Camera } from "../src/core/camera.ts";
import { layoutOf, ownersIn } from "../src/core/layout.ts";
import { DEFAULT_STYLE, type Style } from "../src/core/palette.ts";
import { placed, placeOf } from "../src/core/place.ts";
import { poseBox } from "../src/core/poses.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { registerAlignCommands } from "../src/session/align_commands.ts";
import { followPlayback, registerBoxCommands } from "../src/session/box_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { registerLabelCommands } from "../src/session/label_commands.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import { holderNames } from "../src/session/moving.ts";
import { registerObjectCommands } from "../src/session/object_commands.ts";
import { onlyShown } from "../src/session/object_list.ts";
import { placeLine } from "../src/session/place_commands.ts";
import { Playback } from "../src/session/playback.ts";
import { Poses } from "../src/session/pose_browser.ts";
import { chosen, registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { sessionLines } from "../src/session/session_commands.ts";
import { Stage } from "../src/session/stage.ts";
import { registerSurfaceCommands } from "../src/session/surface_commands.ts";
import { registerWrapCommands } from "../src/session/wrap_commands.ts";

// The view imports the renderer's shader texts, which the bundle inlines: read here as text too.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

const THERE = placeOf([31.25, -12.5, 7.75], [0.36, -0.48, 0.48, 0.64])!, MOVE = "31.25 -12.5 7.75 0.36 -0.48 0.48 0.64";
const BOX = [40, 41, 42, 90, 90, 90], FRAMES = 3;
/** How many alanines each scene has, before its ligand BEN. */
const LIBRARY: Record<string, number> = { mio: 4, cage: 3, md: 5, dock: 4, bare: 0 };
/** `bare`: a docking without a receptor. */
const KINDS: Record<string, string> = { md: "trajectory", dock: "poses", bare: "poses" };

/** Where the atoms of frame k are: alanines 3 Å apart, in no plane, and a ligand; past frame 1, a cell away. */
const placesAt = (alanines: number, k = 0) => Array.from({ length: alanines + 1 }, (_, i) =>
  [3 * i + (k ? BOX[0] : 0), Math.sin(i + k) * 2, Math.cos(2 * i) + k]).flat();

/** A scene as the server sends it: residues of an atom each, alanines, then a BEN. Those of `mio`, and of the poses of
 * `bare`, are nucleotides, a P each: a single atom of each draws the ribbon of two or more. */
function encoded(title: string, alanines: number, extra: object): ArrayBuffer {
  const polymer = /^(mio|bare)/.test(title) ? 2 : 0;
  const n = alanines + 1, of = (alanine: number, ligand: number) => Array.from({ length: n }, (_, i) => (i < alanines ? alanine : ligand));
  const arrays: [string, string, ArrayBufferView][] = [["positions", "f4", Float32Array.from(placesAt(alanines))],
    ["elements", "u1", Uint8Array.from(of(6, 6))], ["categories", "u1", Uint8Array.from(of(polymer, 1))],
    ["radii", "f4", new Float32Array(n).fill(1.7)], ["residue_index", "u4", Uint32Array.from({ length: n }, (_, i) => i)],
    ["bonds", "u4", new Uint32Array(0)], ["atom_names", "u2", Uint16Array.from(of(polymer, 1))],
    ["residue_names", "u2", Uint16Array.from(of(0, 1))], ["residue_chains", "u2", new Uint16Array(n)],
    ["residue_numbers", "i4", Int32Array.from({ length: n }, (_, i) => i + 1)]];
  const header = { format: "vitrall-scene", version: 2, title, atoms: n, bonds: 0, residues: n,
    bounds: [[0, -2, -1], [3 * n, 2, 1]], box: BOX, categories: ["protein", "ligand", "nucleic"],
    names: { atoms: ["CA", "C1", "P"], residues: ["ALA", "BEN"], chains: ["A"] }, arrays: {} as Scene["header"]["arrays"], ...extra };
  const buffer = new ArrayBuffer(8192), bytes = new Uint8Array(buffer), words = new DataView(buffer);
  let offset = 4096; // past the header
  for (const [name, dtype, array] of arrays) {
    bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
    header.arrays[name] = { offset, dtype, shape: [array.byteLength / Number(dtype[1])] };
    offset += Math.ceil(array.byteLength / 8) * 8;
  }
  const text = new TextEncoder().encode(JSON.stringify(header));
  bytes.set(new TextEncoder().encode("VTRL"));
  words.setUint32(4, 2, true);
  words.setUint32(8, text.length, true);
  bytes.set(text, 12);
  return buffer;
}

/** What the server answers at each path. */
function answer(path: string): Response {
  const { pathname, searchParams } = new URL(path, "http://localhost"), [, , what, name, k] = pathname.split("/");
  if (what === "poses") {
    return Response.json({ name, count: 3, receptor: name !== "bare", poses: [0, 1, 2].map((index) =>
      ({ index, title: `pose ${index}`, score: index, atoms: index + 1, properties: {} })) });
  }
  if (what === "frames") {
    const start = Number(searchParams.get("start")), count = Math.min(Number(searchParams.get("count")), FRAMES - start);
    const frames = Array.from({ length: count }, (_, j) => start + j);
    return new Response(Float32Array.from(frames.flatMap((f) => placesAt(LIBRARY[name], f))).buffer, { headers: {
      "X-Vitrall-Frames": String(count), "X-Vitrall-Times": frames.join(), "X-Vitrall-Cells": frames.map(() => BOX).join() } });
  }
  return new Response(what === "pose" ? encoded(`${name}'s pose ${k}`, Number(k), {})
    : encoded(name, LIBRARY[name], name === "md" ? { trajectory: { frames: FRAMES, time: 0 } } : {}));
}

/** A view wired as app/index.ts wires it, empty. `gpu.at`: the positions the renderer holds; `asks`: how many times the
 * interactions were asked. */
async function view(t: TestContext) {
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "location"); });
  t.mock.method(globalThis, "fetch", async (path: string) => answer(path));
  const { createAtoms } = await import("../src/app/atoms.ts");
  const { fetchScene, frame } = await import("../src/app/content.ts");
  const { createFrameShown } = await import("../src/app/frame_shown.ts");
  const { createObjectsView } = await import("../src/app/objects.ts");
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined, gpu = { at: new Float32Array(0), ribbons: 0, asks: 0 };
  const hold = (atoms: Float32Array) => { gpu.at = atoms.filter((_, i) => i % 4 < 3); };
  const renderer = new Proxy({ device: { queue: { onSubmittedWorkDone: async () => undefined } }, setAtoms: hold,
    updateAtoms: hold, setPositions: (at: Float32Array) => { gpu.at = at.slice(); }, setCartoon: () => { gpu.ribbons++; } },
  { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const camera = new Camera(), session = new Session({ ...DEFAULT_STYLE }, "studio"), stage = new Stage({ redraw: none });
  const atoms = createAtoms({ renderer, camera, session, aspect: () => 1,
    poseBrowser: () => poses.browser, loaded: () => null });
  const scenes = Object.keys(LIBRARY).map((name) => ({ name, kind: KINDS[name] ?? "structure" }));
  const commands = new Commands(), labels = registerLabelCommands(commands, { session });
  const history: History = new History({
    read: () => ({ style: session.style, look: session.look, rules: session.rules, labels: labels.labels,
      places: session.places, front: camera.front }),
    apply: (state) => {
      if (state.rules !== session.rules) session.setRules(state.rules);
      if (state.labels !== labels.labels) labels.set(state.labels!);
      if (state.places !== session.places) places.apply(state.places!);
    } });
  recordSteps(commands, history);
  let listed = session.objects;
  session.on("objects", () => { if (!onlyShown(listed, session.objects)) history.clear(); listed = session.objects; });
  registerHistoryCommands(commands, history);
  const surface = registerSurfaceCommands(commands, { session, colors: (s) => new Uint32Array(s.header.atoms), draw: none });
  registerSelectionCommands(commands, { session, zoomTo: atoms.zoomTo, drawnAtoms: atoms.zoomAtoms, addRule: atoms.addRuleOn,
    removeRule: atoms.removeRule, restyle: () => atoms.restyle(), resetRules: atoms.resetRules, describeSetting: () => "" });
  registerSetCommands(commands, { session });
  const measures = registerMeasureCommands(commands, { session });
  const interactions = registerInteractionCommands(commands, { session,
    ask: async () => { gpu.asks++; return { events: [] }; } });
  const poses: Poses = new Poses({ stage, session, camera, aspect: () => 1, keepDrawn: atoms.keepDrawn,
    frame: (loaded) => frame(camera, atoms.framedLoaded(loaded), 1), drawAtoms: atoms.drawAtoms, status: none, error: none,
    fetchPose: (name, k) => fetchScene(`/api/pose/${name}/${k}`) });
  const playback: Playback = new Playback({ capturing: () => null, fps: () => 1, error: none,
    showPositions: (read, k) => frameShown.show(read, k) });
  const frameShown = createFrameShown({ playback, session, renderer: atoms.renderer, wrapping: () => wrap.wrapping(),
    motion: (positions) => align.motion(positions), follow: (again) => places.follow(again) });
  const run = () => playback.trajectory;
  const align = registerAlignCommands(commands, { session, frame: frameShown.frame, redraw: frameShown.redraw,
    trajectory: () => run() && { key: run()!.scene, shown: run()!.shown, start: 0, atoms: run()!.stream.atoms,
      positions: frameShown.unfitted(run()!) } });
  const wrap = registerWrapCommands(commands, { fitted: () => align.alignment !== null, redraw: frameShown.redraw,
    trajectory: () => run() && { scene: run()!.scene, cell: run()!.stream.cell(run()!.shown), first: frameShown.first } });
  const box = registerBoxCommands(commands, { session, motion: () => frameShown.motion, centre: () => frameShown.centre,
    trajectory: () => run() && { cell: run()!.stream.cell(run()!.shown) } });
  followPlayback(box, playback);
  const drawnAgain = { keep: () => () => { atoms.drawAtoms(session.installed!, session.style, session.drawRules); } };
  const opening: import("../src/app/opening.ts").Opening = createOpening({ renderer: atoms.renderer, camera, session, stage,
    playback, poses, aspect: () => 1, scenes, status: {} as HTMLElement, syncButtons: none, note: none,
    parts: () => [opening, session, poses, playback, frameShown, wrap, align, interactions, drawnAgain, labels, surface,
      measures, box, cameraPart(camera), history],
    resetDrawn: () => {
      for (const gone of [interactions, measures, box, surface]) gone.remove();
      for (const gone of [align, wrap, { stop: frameShown.forget }]) gone.stop();
      labels.clear();
      atoms.resetDrawn();
    },
    restyle: atoms.restyle, redraws: () => atoms.redraws, framedBounds: atoms.framedBounds, orbitalPanel: {} as HTMLElement,
    orbitalSelect: {} as HTMLSelectElement, isoInput: {} as HTMLInputElement });
  const objects = createObjectsView({ renderer: atoms.renderer, camera: atoms.objectsCamera, session, stage, playback, poses,
    scenes, resetDrawn: atoms.resetDrawn, restyle: () => atoms.restyle(), status: {} as HTMLElement });
  const places = createPlaces({ session, camera, renderer: atoms.renderer, atoms, surface, playback, poses, analysis: {
    follow: (again) => { for (const following of [interactions, measures, ...(again ? [box] : [])]) following.follow(); },
    align, wrap, box } });
  registerObjectCommands(commands, { scenes, get objects() { return session.objects; }, add: none, close: none,
    rename: objects.rename, setVisible: objects.setVisible, frame: () => run() && { shown: run()!.shown, frames: FRAMES },
    pose: () => poses.browser && { shown: poses.browser.shown, count: 3 }, choose: (selection) => chosen({ session }, selection),
    context: places.context, copy: objects.copy, move: objects.move,
    holders: (mask, scene) => holderNames(session.objects, ownersIn(scene, session.objects), mask) });
  places.register(commands);
  assert.deepEqual(commands.names().slice(-2), ["place", "superpose"]);
  /** Run a line: its last answer. It must succeed. */
  const dispatch = async (line: string): Promise<string> => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    const last = result.later ? await result.later : result;
    assert.ok(last.ok, `${line}: ${JSON.stringify(last)}`);
    return last.text;
  };
  /** What is asked for, once it is drawn, as the render loop does. */
  const drawn = async <T>(asked: Promise<T>): Promise<T> => {
    let ended = false;
    const done = asked.finally(() => { ended = true; });
    while (!ended) {
      playback.takeStaged()?.drawn();
      stage.present();
      await new Promise((resolve) => setImmediate(resolve));
    }
    stage.present();
    return done;
  };
  /** Each object is where its place puts its own positions, bit for bit, and the renderer holds what is installed. */
  const assertThere = (what: string) => {
    const layout = layoutOf(session.objects), at = new Float32Array(session.installed!.positions.length);
    session.objects.forEach((o, k) => {
      const own = placed(o.scene.positions, o.place);
      for (let i = 0; i < o.scene.header.atoms; i++) at.set(own.subarray(i * 3, i * 3 + 3), layout.atomOf(k, i) * 3);
    });
    assert.deepEqual(session.installed!.positions, at, what);
    assert.deepEqual(gpu.at, at, `${what}, on the GPU`);
  };
  /** The lines that rebuild the view, but for what is found and measured on it. */
  const lines = () => sessionLines({ session, docking: () => poses.browser, scenes: () => scenes.map(({ name }) => name),
    lines: { interactions: () => [], surface: () => [], labels: () => [], measures: () => [], box: () => [], view: () => [],
      clip: () => [], fit: () => [...wrap.sessionLines(), ...align.sessionLines()] } });
  return { session, camera, atoms, stage, playback, poses, frameShown, opening, objects, places, history, labels, measures,
    surface, box, gpu, commands, run: dispatch, drawn, assertThere, lines, open: (name: string) => drawn(opening.open(name)),
    add: (name: string) => drawn(objects.add(name)) };
}

test("a lone object placed: the ribbon, the surface, the measures, the box and the renderer follow; undo and redo", async (t) => {
  const v = await view(t);
  await v.open("mio");
  for (const line of ["surface resn BEN", "distance resi 1, resn BEN", "label resi 1", "box on", "interactions resn BEN"]) {
    await v.run(line);
  }
  const { asks, ribbons } = v.gpu, own = v.gpu.at.slice(), mesh = v.surface.mesh!.positions, corners = v.box.corners as Float32Array;
  const [measure] = v.measures.measures, target = [...v.camera.target, v.camera.distance, ...v.camera.rotation];
  await v.run(`place mio ${MOVE}`);
  v.assertThere("placed");
  assert.deepEqual(v.box.corners, placed(corners, THERE));
  assert.ok(Math.abs(v.measures.measures[0].value - measure.value) < 1e-4);
  assert.notDeepEqual(v.measures.measures[0].centres, measure.centres);
  assert.notDeepEqual(v.surface.mesh!.positions, mesh);
  assert.deepEqual([v.gpu.asks, v.gpu.ribbons > ribbons, v.labels.labels.length, v.places.draws], [asks + 1, true, 1, 1]);
  assert.deepEqual([...v.camera.target, v.camera.distance, ...v.camera.rotation], target); // the camera stays, not its planes
  const reach = Math.max(...Array.from({ length: 5 }, (_, i) => Math.hypot(...[0, 1, 2].map((k) =>
    v.gpu.at[i * 3 + k] - v.camera.target[k]))));
  assert.ok(v.camera.extent >= reach);
  // One step of undo, of the place alone, which keeps the steps there were.
  const there = v.gpu.at.slice(), steps = v.history.undoSteps.map((s) => s.line);
  assert.deepEqual(steps, ["label resi 1", `place mio ${MOVE}`]);
  assert.equal(await v.run("undo"), `undo · place mio ${MOVE}`);
  assert.deepEqual([v.gpu.at, v.session.objects[0].place, v.box.corners], [own, undefined, corners]);
  v.assertThere("undone");
  assert.equal(await v.run("redo"), `redo · place mio ${MOVE}`);
  assert.deepEqual([v.gpu.at, v.session.objects[0].place], [there, THERE]);
  assert.equal(await v.run("undo"), `undo · place mio ${MOVE}`);
  assert.equal(await v.run("undo"), "undo · label resi 1");
  assert.equal(await v.run("redo"), "redo · label resi 1");
  assert.equal(await v.run("redo"), `redo · place mio ${MOVE}`);
  v.assertThere("redone");
  // Where it is already: no step.
  const { length } = v.history.undoSteps;
  for (const line of [`place mio ${MOVE}`, "place mio"]) await v.run(line);
  assert.equal(v.history.undoSteps.length, length);
});

test("a place is a step like every other: it empties what could be redone, and a step puts back every place", async (t) => {
  const v = await view(t), [A, B] = ["10 0 0 0 0 0 1", "0 5 0 0 0 0 1"];
  const at = () => v.session.objects.map((o) => o.place?.translation.join(" ") ?? "");
  await v.open("mio");
  await v.add("cage");
  await v.run("label resi 1");
  await v.run(`place mio ${A}`);
  await v.run("undo");
  await v.run(`place cage ${B}`);
  assert.deepEqual(v.commands.dispatch("redo", "console"), { ok: false, position: 0, message: "nothing to redo" });
  assert.deepEqual([at(), v.history.undoSteps.map((s) => s.line)], [["", "0 5 0"], ["label resi 1", `place cage ${B}`]]);
  // A pose kept, put apart from its docking, which is then put back with it.
  await v.open("dock");
  await v.drawn(v.objects.addPose(1));
  await v.run(`place dock-2 ${A}`);
  await v.run("place dock off");
  assert.deepEqual(at(), ["", ""]);
  for (const [line, ...there] of [["undo", "", "10 0 0"], ["redo", "", ""], ["undo", "", "10 0 0"]]) {
    assert.equal(await v.run(line), `${line} · place dock off`);
    assert.deepEqual(at(), there, line);
    v.assertThere(line);
  }
});

test("a run alone back where its file has it, by off or undo, costs a frame what it did: its positions written once", async (t) => {
  const v = await view(t);
  await v.open("md");
  const own = v.session.objects[0].scene.positions, shared = () => v.session.installed!.positions === own;
  let written = 0;
  Object.defineProperty(own, "set", { value: (from: ArrayLike<number>, start?: number) => {
    written++;
    Float32Array.prototype.set.call(own, from, start);
  } });
  await v.run("select resn BEN");
  assert.ok(shared());
  for (const [k, back] of ["place md off", "undo"].entries()) {
    await v.run(`place md ${MOVE}`);
    const { installed, selection } = v.session, before = own.slice();
    assert.ok(!shared());
    v.assertThere("placed");
    await v.run(back);
    assert.ok(shared(), back);
    assert.deepEqual([v.session.installed === installed, v.session.selection === selection, own], [true, true, before]);
    written = 0;
    await v.drawn(v.playback.seekTo(k + 1));
    assert.equal(written, 1, back);
    v.assertThere(`a frame after ${back}`);
  }
  await v.run("redo"); // apart again: its own stay as the frame has them
  assert.deepEqual([shared(), [...own.slice(0, 3)]], [false, placesAt(5, 2).slice(0, 3).map(Math.fround)]);
  v.assertThere("redone");
});

test("the camera's clipping takes in the box put elsewhere with its object, as `view` does", async (t) => {
  const v = await view(t);
  await v.open("md");
  await v.run("box on");
  Object.assign(v.camera, { target: [20, 20.5, 21], distance: 200, rotation: [0, 0, 0, 1], extent: 40 });
  await v.run("place md 0 0 70 0 0 0 1");
  const corners = v.box.corners as Float32Array;
  const reach = Math.max(...Array.from({ length: corners.length / 3 }, (_, i) =>
    Math.hypot(corners[3 * i] - 20, corners[3 * i + 1] - 20.5, corners[3 * i + 2] - 21)));
  assert.ok(reach > 90 && v.camera.extent >= reach, `${v.camera.extent}, under ${reach}`);
  assert.ok(v.camera.clip()[0] < 109); // the nearest face's depth
});

test("an object added, copied from, hidden, moved out of and closed beside one placed: each is where it is to be", async (t) => {
  const v = await view(t);
  await v.open("mio");
  await v.run(`place mio ${MOVE}`);
  await v.add("cage");
  v.assertThere("added");
  await v.run("place cage 0 3 0 0 0 1 0");
  v.assertThere("the second placed");
  await v.run("object cage off");
  await v.run("undo"); // hidden or shown is no step, and empties none
  assert.deepEqual([v.session.objects.map((o) => [o.place, o.visible])], [[[THERE, true], [undefined, false]]]);
  await v.run("object lig = object mio and resn BEN");
  v.assertThere("copied");
  await v.run("object two = object mio and resi 2, move");
  v.assertThere("moved out of it");
  await v.run("place mio off");
  v.assertThere("off, among atoms moved");
  await v.drawn(v.objects.close("cage"));
  v.assertThere("closed");
});

test("a copy asked for just before its lone object is first placed is made, where its atoms were as it was asked", async (t) => {
  const v = await view(t);
  await v.open("mio");
  const at = v.gpu.at.slice(12);
  const copying = v.run("object lig = resn BEN");
  await v.run(`place mio ${MOVE}`);
  await v.drawn(copying);
  const [mio, lig] = v.session.objects;
  assert.deepEqual([mio.place, lig.place, lig.scene.positions], [THERE, undefined, at]);
  assert.deepEqual(lig.origin.kind === "copy" && lig.origin.made.context, []); // no place then
  v.assertThere("both");
});

test("a run's frames, wrapped and fitted, are put where its place says; the fit is on its own positions", async (t) => {
  const v = await view(t), plain = await view(t);
  const both = async (line: string) => {
    const said = [];
    for (const one of [v, plain]) {
      said.push(/^frame/.test(line) ? await one.drawn(one.playback.seekTo(Number(line.split(" ")[1]) - 1)) : await one.run(line));
    }
    assert.equal(said[0], said[1], line);
  };
  for (const one of [v, plain]) await one.open("md");
  await v.run(`place md ${MOVE}`);
  for (const line of ["frame 2", "wrap on", "align protein", "box on", "frame 3", "rmsd protein", "align off", "frame 1", "wrap off"]) {
    await both(line);
    v.assertThere(line);
    assert.deepEqual(v.session.objects[0].scene.positions, plain.session.objects[0].scene.positions, line);
    assert.deepEqual(v.session.installed!.positions, placed(plain.session.installed!.positions, THERE), line);
    if (v.box.on) assert.deepEqual(v.box.corners, placed(plain.box.corners as Float32Array, THERE), line);
  }
  await v.run("place md off");
  await both("frame 3");
  v.assertThere("off");
  assert.deepEqual(v.gpu.at, plain.gpu.at);
  // A copy's lines say where it was, then its frame.
  await v.run(`place md ${MOVE}`);
  assert.deepEqual(v.places.context(), [placeLine("md", THERE), "align off", "wrap off", "frame 3"]);
});

test("a docking's poses are put where its place says, one kept with it; Frame pose looks at the pose there", async (t) => {
  const v = await view(t);
  await v.open("dock");
  await v.run(`place dock ${MOVE}`);
  assert.equal(v.poses.browser!.loaded.scene, v.session.installed);
  v.assertThere("placed");
  await v.drawn(v.poses.select(2));
  v.assertThere("another pose");
  await v.drawn(v.objects.addPose(1));
  v.assertThere("a pose kept");
  assert.deepEqual(v.session.objects.map((o) => o.place), [THERE, THERE]);
  assert.deepEqual(v.places.context(), [placeLine("dock", THERE), placeLine("dock-2", THERE), "pose 3"]);
  const pose = v.poses.browser!.scenes.get(2)!, seen = new Camera();
  seen.rotation = [...v.camera.rotation];
  seen.frame(...poseBox({ ...pose, positions: placed(pose.positions, THERE) }, 8), 1);
  v.poses.frame();
  assert.deepEqual([v.camera.target, v.camera.distance], [seen.target, seen.distance]);
  await v.run("place dock off");
  v.assertThere("off");
  await v.run("undo"); // one step, the pose kept with it
  assert.deepEqual(v.session.objects.map((o) => o.place), [THERE, THERE]);
});

test("Frame pose, without a receptor, looks at what is drawn now where it is now, placed, put back or placed again", async (t) => {
  for (const representation of ["licorice", "cartoon"] satisfies Style["representation"][]) {
    for (const k of [0, 2]) { // a ligand alone, then one with a ribbon beside it in the cartoon style
      const v = await view(t), what = `${representation}, pose ${k + 1}`;
      await v.open("bare");
      if (k) await v.drawn(v.poses.select(k));
      v.atoms.changeStyle({ ...v.session.style, representation });
      /** What Frame pose looks at, and from how far. */
      const framed = () => {
        v.poses.frame();
        return [...v.camera.target, v.camera.distance];
      };
      const { ribbons } = v.gpu, own = framed();
      const looksAt = (from: number[], moved: number[], line: string) => framed().forEach((at, i) =>
        assert.ok(Math.abs(at - from[i] - (moved[i] ?? 0)) < 1e-4, `${what}, ${line}: ${at}, not ${from[i]} + ${moved[i] ?? 0}`));
      for (const [line, ...moved] of [["place bare 30 0 0 0 0 0 1", 30, 0, 0], ["place bare off", 0, 0, 0],
        ["place bare 0 30 0 0 0 0 1", 0, 30, 0], ["place bare 0 0 30 0 0 0 1", 0, 0, 30], ["undo", 0, 30, 0],
        ["undo", 0, 0, 0], ["redo", 0, 30, 0], ["place bare off", 0, 0, 0]] as [string, ...number[]][]) {
        await v.run(line);
        looksAt(own, moved, line);
      }
      assert.equal(v.gpu.ribbons > ribbons, representation === "cartoon" && k > 0, what);
      // Twice in a row, and nothing framed between.
      for (const x of [30, 60]) await v.run(`place bare ${x} 0 0 0 0 0 1`);
      looksAt(own, [60], "placed twice");
      await v.run("place bare off");
      // A pose kept, hidden, then put far away: the framing is what it was; shown, it is taken in.
      await v.drawn(v.objects.addPose(1));
      await v.run("object bare-2 off");
      const alone = framed();
      looksAt(own, [], "a pose kept hidden");
      await v.run("place bare-2 100 0 0 0 0 0 1");
      assert.deepEqual(framed(), alone, what);
      await v.run("object bare-2 on");
      assert.ok(framed()[3] > alone[3] + 50, what);
    }
  }
});

test("a docking left while a pose installed is not drawn yet comes back at that pose, all that is its own agreeing", async (t) => {
  const v = await view(t);
  await v.open("mio");
  await v.open("dock");
  await v.add("md");
  await v.drawn(v.playback.seekTo(1));
  await v.run(`place dock ${MOVE}`);
  const docking = v.poses.browser!, run = v.playback.trajectory!, coming = v.poses.select(2);
  while (docking.shown !== 2 || !v.stage.incoming?.ready) await new Promise((resolve) => setImmediate(resolve));
  const { installed, objects } = v.session, lines = v.lines(), at = installed!.positions.slice();
  await v.opening.open("mio"); // before that pose is drawn
  assert.deepEqual([await coming, v.stage.present(), v.session.objects[0].name], [null, true, "mio"]);
  await v.open("dock");
  assert.deepEqual([v.poses.browser === docking, docking.shown, docking.requested], [true, 2, 2]);
  assert.ok(v.session.installed === installed && docking.loaded.scene === installed && v.session.objects === objects);
  assert.deepEqual([objects[0].scene.header.atoms, installed!.positions], [LIBRARY.dock + 1 + 3, at]); // the receptor's, the pose's
  v.assertThere("back");
  assert.deepEqual([v.playback.trajectory === run, run.shown, run.requested], [true, 1, 1]);
  assert.deepEqual(v.lines(), lines);
  for (const line of [placeLine("dock", THERE), "pose 3", "frame 2"]) assert.ok(lines.includes(line), `${line}: ${lines}`);
  // It goes on as any other.
  await v.drawn(v.poses.select(0));
  await v.drawn(v.playback.seekTo(2));
  assert.deepEqual([docking.shown, run.shown], [0, 2]);
  v.assertThere("another pose, another frame");
});
