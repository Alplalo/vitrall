// A scene left for another comes back whole (app/parked.ts, app/opening.ts), over the real session, commands and objects,
// with no GPU: everything that belongs to it, by identity to what was kept, nothing fetched, asked nor computed again; a
// session's scene; undo across an object hidden; the atoms kept; a run and a docking. Parked alone: scene_state.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { KEPT_ATOMS, cameraPart } from "../src/app/parked.ts";
import { Camera } from "../src/core/camera.ts";
import { type Modifiers, NO_MODIFIERS } from "../src/core/figure.ts";
import { ownersIn } from "../src/core/layout.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { secondaryStructure } from "../src/core/secondary.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import type { EngineEvent, InteractionsAnswer } from "../src/net/api.ts";
import { registerAlignCommands } from "../src/session/align_commands.ts";
import { followPlayback, registerBoxCommands } from "../src/session/box_commands.ts";
import { clipSessionLines, registerClipCommands } from "../src/session/clip_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { registerLabelCommands } from "../src/session/label_commands.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import { holderNames } from "../src/session/moving.ts";
import { registerObjectCommands } from "../src/session/object_commands.ts";
import { onlyShown } from "../src/session/object_list.ts";
import { registerOverlapCommands } from "../src/session/overlap_commands.ts";
import { Playback } from "../src/session/playback.ts";
import { Poses } from "../src/session/pose_browser.ts";
import { registerSceneCommands } from "../src/session/scene_commands.ts";
import { chosen, registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { dispatchInTurn, registerSessionCommands, sessionLines, type SessionScene, type SessionTurn }
  from "../src/session/session_commands.ts";
import { Stage } from "../src/session/stage.ts";
import { registerSurfaceCommands } from "../src/session/surface_commands.ts";
import { registerModifierCommands, registerThicknessCommand, registerViewCommands } from "../src/session/view_commands.ts";
import { registerViewLine, viewSessionLines } from "../src/session/view_line.ts";
import { registerWrapCommands } from "../src/session/wrap_commands.ts";

// The opening imports the orbital's shader text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

/** The cell of every scene, and of every frame of the run `md`: how many frames it has, and waters. */
const BOX = [40, 41, 42, 90, 90, 90], FRAMES = 4, WATERS = 14;

/** Where the atoms are along x: alanines 3 Å apart, then a ligand 2.2 Å from the last (they overlap), then waters, far. */
const placesOf = (alanines: number, waters: number) => Array.from({ length: alanines + 1 + waters },
  (_, i) => (i < alanines ? 3 * i : i > alanines ? 10 * i : 3 * (alanines - 1) + 2.2));

/** A structure as the server sends it: residues of an atom each, alanines, then a ligand BEN; with a cell. With waters, a
 * run at its first frame. The scene `dna` has nucleotides, a P each, for the alanines: a single atom draws their ribbon. */
function encoded(title: string, alanines: number, waters = 0): ArrayBuffer {
  const [polymer, name] = title.endsWith("dna") ? [2, 3] : [1, 0];
  const places = placesOf(alanines, waters), n = places.length, floats = (values: number[]) => Float32Array.from(values);
  const of = (alanine: number, ligand: number, water: number) =>
    places.map((_, i) => (i < alanines ? alanine : i > alanines ? water : ligand));
  const arrays: [string, string, ArrayBufferView][] = [["positions", "f4", floats(places.flatMap((x) => [x, 0, 0]))],
    ["elements", "u1", Uint8Array.from(of(6, 6, 8))], ["categories", "u1", Uint8Array.from(of(polymer, 6, 4))],
    ["radii", "f4", new Float32Array(n).fill(1.7)], ["residue_index", "u4", Uint32Array.from(places, (_, i) => i)],
    ["bonds", "u4", new Uint32Array(0)], ["atom_names", "u2", Uint16Array.from(of(name, 1, 2))],
    ["residue_names", "u2", Uint16Array.from(of(0, 1, 2))], ["residue_chains", "u2", new Uint16Array(n)],
    ["residue_numbers", "i4", Int32Array.from(places, (_, i) => i + 1)]];
  const header = { format: "vitrall-scene", version: 2, title, atoms: n, bonds: 0, residues: n,
    bounds: [[0, 0, 0], [3 * n, 0, 0]], box: BOX, ...(waters ? { trajectory: { frames: FRAMES, time: 0 } } : {}),
    categories: ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"],
    names: { atoms: ["CA", "C1", "O", "P"], residues: ["ALA", "BEN", "WAT"], chains: ["A"] },
    arrays: {} as Scene["header"]["arrays"] };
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

/** The library: how many alanines each has, `md` a trajectory, `dock` a docking, of poses of 0, 1 and 2, `dna` nucleotides. */
const LIBRARY: Record<string, number> = { mio: 4, "4G73": 3, hb: 6, md: 5, dock: 4, dna: 4 };
const KINDS: Record<string, string> = { md: "trajectory", dock: "poses" };
const POSES = { name: "dock", count: 3, receptor: true,
  poses: [0, 1, 2].map((index) => ({ index, title: `pose ${index}`, score: index, atoms: index + 1, properties: {} })) };

/** What /api/frames answers of `md`: frame k is k Å up and, but for the first, a cell away along x, at 10 k ps. */
function framesAnswer(query: URLSearchParams): Response {
  const start = Number(query.get("start")), count = Math.min(Number(query.get("count")), FRAMES - start);
  const frames = Array.from({ length: count }, (_, j) => start + j);
  const places = placesOf(LIBRARY.md, query.get("atoms") === "dry" ? 0 : WATERS);
  return new Response(Float32Array.from(frames.flatMap((k) => places.flatMap((x) => [k ? x + BOX[0] : x, k, 0]))).buffer,
    { headers: { "X-Vitrall-Frames": String(count), "X-Vitrall-Times": frames.map((k) => 10 * k).join(),
      "X-Vitrall-Cells": frames.map(() => BOX).join() } });
}

/** The engine's one event, between the first two atoms of the system. */
const EVENT: EngineEvent = { type: "hbond", sense: "", cumple: 1, d: 3, d2: null, ang: 160, ang2: null, at_a: 0, at_b: 1,
  agua: null, agua2: null, atoms_a: ["CA"], atoms_b: ["CA"], ra: 0, rb: 1 };
const ANSWER: InteractionsAnswer = { events: [EVENT] };

/** A view wired as app/index.ts wires it, empty: `run` a line, its load and its later answer awaited. `fetched`: the paths
 * asked of the server, which fails those of `failing`; `asks`: the engine's requests, answered at once unless `engine.hold`;
 * `drawn`: what each module gave the renderer last; `counts`: the uploads of the atoms, updates too, and of a ribbon. */
async function view(t: TestContext) {
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "location"); });
  const fetched: string[] = [], failing = new Set<string>();
  t.mock.method(globalThis, "fetch", async (path: string) => {
    fetched.push(path);
    const { pathname, searchParams } = new URL(path, "http://localhost"), [, , what, name, k] = pathname.split("/");
    if (failing.has(name)) return new Response("", { status: 500 });
    if (what === "frames" || what === "poses") return what === "poses" ? Response.json(POSES) : framesAnswer(searchParams);
    return new Response(what === "pose" ? encoded(`Pose ${k}`, Number(k))
      : encoded(`Title of ${name}`, LIBRARY[name], name === "md" ? WATERS : 0));
  });
  const { createAtoms } = await import("../src/app/atoms.ts");
  const { fetchScene } = await import("../src/app/content.ts");
  const { createFrameShown, createNeed } = await import("../src/app/frame_shown.ts");
  const { addable, createObjectsView } = await import("../src/app/objects.ts");
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined, counts = { uploads: 0, ribbons: 0 }, drawn: Record<string, unknown> = {}, notes: string[] = [];
  const renderer = new Proxy({ device: { queue: { onSubmittedWorkDone: async () => undefined } },
    setAtoms: () => { counts.uploads++; }, updateAtoms: () => { counts.uploads++; },
    setCartoon: (mesh: unknown) => { if (mesh) counts.ribbons++; } },
  { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const camera = new Camera(), session = new Session({ ...DEFAULT_STYLE }, "studio"), stage = new Stage({ redraw: none });
  const atoms = createAtoms({ renderer, camera, session, aspect: () => 1,
    poseBrowser: () => poses.browser, loaded: () => null });
  const scenes = Object.keys(LIBRARY).map((name) => ({ name, kind: KINDS[name] ?? "structure" }));
  const names = () => scenes.map((s) => s.name);
  session.followLibrary(names);
  const commands = new Commands();
  const changeLook = (name: string) => session.setLook(name);
  const changeModifiers = (next: Modifiers) => session.setModifiers(next);
  const labels = registerLabelCommands(commands, { session });
  const history: History = new History({
    read: () => ({ style: session.style, look: session.look, modifiers: session.modifiers, rules: session.rules,
      labels: labels.labels, front: camera.front }),
    apply: (state) => {
      session.setRules(state.rules);
      atoms.changeStyle(state.style);
      if (state.look !== session.look) changeLook(state.look);
      if (state.modifiers !== session.modifiers) changeModifiers(state.modifiers!);
      if (state.labels !== labels.labels) labels.set(state.labels!);
      if (state.front !== camera.front) camera.setFront(state.front);
    } });
  recordSteps(commands, history);
  let listed = session.objects;
  session.on("objects", () => { if (!onlyShown(listed, session.objects)) history.clear(); listed = session.objects; });
  const surface = registerSurfaceCommands(commands, { session, colors: (s) => new Uint32Array(s.header.atoms),
    draw: (mesh) => { drawn.surface = mesh; } });
  registerSelectionCommands(commands, { session, zoomTo: atoms.zoomTo, drawnAtoms: atoms.zoomAtoms, addRule: atoms.addRuleOn,
    removeRule: atoms.removeRule, restyle: () => atoms.restyle(), resetRules: atoms.resetRules,
    changeStyle: atoms.changeStyle, camera, describeSetting: () => "" });
  registerSetCommands(commands, { session });
  registerViewCommands(commands, { session, changeStyle: atoms.changeStyle, looks: ["studio", "flat"], changeLook });
  registerThicknessCommand(commands, { session, changeStyle: atoms.changeStyle });
  registerModifierCommands(commands, { session, changeModifiers, look: () => undefined });
  registerHistoryCommands(commands, history);
  registerClipCommands(commands, { session, camera, drawnAtoms: atoms.drawnAtoms });
  registerViewLine(commands, { camera, reach: () => 0 });
  const measures = registerMeasureCommands(commands, { session, draw: (segments) => { drawn.measures = segments; } });
  const overlaps = registerOverlapCommands(commands, { session, draw: (segments) => { drawn.overlaps = segments; } });
  const poses: Poses = new Poses({ stage, session, camera, aspect: () => 1, keepDrawn: atoms.keepDrawn, frame: none,
    drawAtoms: atoms.drawAtoms, status: none, error: none, fetchPose: (name, k) => fetchScene(`/api/pose/${name}/${k}`) });
  const playback: Playback = new Playback({ capturing: () => null, fps: () => 1, error: none,
    showPositions: (read, k) => frameShown.show(read, k) });
  commands.waitFor(() => playback.hold(), () => playback.trajectory);
  const needed = createNeed({ playback, session, drawnAtoms: atoms.drawnAtoms,
    everything: () => interactions.following || overlaps.on, used: () => [...measures.used, ...surface.used],
    fitted: () => align.used, labels: () => labels.labels });
  const frameShown = createFrameShown({ playback, session, renderer: atoms.renderer, wrapping: () => wrap.wrapping(),
    motion: (positions) => align.motion(positions), follow: (again) => {
      for (const following of [surface, interactions, measures, overlaps, ...(again ? [box] : [])]) following.follow();
      atoms.followFrame();
    } });
  const align = registerAlignCommands(commands, { session, frame: frameShown.frame, redraw: frameShown.redraw,
    trajectory: () => {
      const run = playback.trajectory; // the first object, wherever it is open below
      return run && { key: run.scene, shown: run.shown, start: 0, atoms: run.stream.atoms, positions: frameShown.unfitted(run) };
    } });
  const cell = () => playback.trajectory && playback.trajectory.stream.cell(playback.trajectory.shown);
  const wrap = registerWrapCommands(commands, { fitted: () => align.alignment !== null, redraw: frameShown.redraw,
    trajectory: () => playback.trajectory && { scene: playback.trajectory.scene, cell: cell(), first: frameShown.first } });
  const box = registerBoxCommands(commands, { session, trajectory: () => playback.trajectory && { cell: cell() },
    motion: () => frameShown.motion, centre: () => frameShown.centre, draw: (segments) => { drawn.box = segments; } });
  followPlayback(box, playback);
  const engine = { asks: 0, hold: null as Promise<unknown> | null };
  const interactions = registerInteractionCommands(commands, { session,
    ask: async () => { engine.asks++; await engine.hold; return ANSWER; },
    partners: (partners, redraw) => { atoms.setPartners(partners, redraw); drawn.partners = partners; },
    draw: (segments) => { drawn.interactions = segments; } });
  const letGo = () => { for (const gone of [align, wrap, { stop: frameShown.forget }]) gone.stop(); };
  for (const listener of [letGo, () => box.follow()]) playback.on("close", listener); // as the view does
  const status = { textContent: "" } as HTMLElement, element = () => ({}) as unknown as HTMLElement;
  const drawnAgain = { keep: () => () => { atoms.drawAtoms(session.installed!, session.style, session.drawRules); } };
  const partnersGiven = () => (drawn.partners ?? null) as Parameters<typeof atoms.setPartners>[0];
  const partners = { keep: () => ((kept) => () => atoms.setPartners(kept, false))(partnersGiven()) };
  const opening: import("../src/app/opening.ts").Opening = createOpening({ renderer: atoms.renderer, camera, session, stage,
    playback, needed, poses, aspect: () => 1, scenes, status, syncButtons: none, note: (text) => { notes.push(text); },
    parts: () => [opening, partners, session, poses, playback, frameShown, wrap, align, interactions, drawnAgain, labels,
      surface, measures, box, overlaps, cameraPart(camera), history],
    resetDrawn: () => {
      atoms.setPartners(null, false);
      for (const gone of [interactions, measures, overlaps, box, surface]) gone.remove();
      letGo();
      labels.clear();
      atoms.resetDrawn();
    },
    restyle: atoms.restyle, redraws: () => atoms.redraws, framedBounds: atoms.framedBounds, orbitalPanel: element(),
    orbitalSelect: element() as HTMLSelectElement, isoInput: element() as HTMLInputElement });
  const objects = createObjectsView({ renderer: atoms.renderer, camera: atoms.objectsCamera, session, stage, playback, poses,
    needed, scenes, resetDrawn: atoms.resetDrawn, restyle: () => atoms.restyle(), status });
  let started: Promise<unknown> | null = null, replayed: SessionScene | undefined, openings = 0;
  const dispatch = (line: string, turn: SessionTurn = (run) => run(), scene?: SessionScene) =>
    dispatchInTurn(commands, line, () => turn(() => {
      started = null;
      replayed = scene;
      const result = commands.dispatch(line, "console");
      replayed = undefined;
      const load = started as Promise<unknown> | null; // set by the line
      load?.catch(none);
      return { result, load };
    }));
  const open = (name: string, as?: string, fresh?: boolean) => {
    openings++;
    started = opening.open(name, { as, fresh, ...replayed });
  };
  registerSceneCommands(commands, { scenes: names(), get sessions() { return opening.sessions; }, returning: opening.returning,
    get objects() { return session.objects; }, error: none, fromSession: () => replayed !== undefined, open,
    playback: { get trajectory() { return playback.trajectory; }, seekTo: (k) => (started = playback.seekTo(k)), step: none,
      setPlaying: none },
    poses: { get browser() { return poses.browser; }, order: "file", start: (k) => { started = poses.select(k); },
      add: (k, colour, as) => objects.addPose(k, colour, as) },
    orbitals: () => null, chooseOrbital: none, chooseIso: none });
  registerObjectCommands(commands, { get scenes() { return addable(scenes, opening.empty); },
    get objects() { return session.objects; },
    add: (name, as) => { if (opening.empty) open(name, as); else started = objects.add(name, undefined, as); },
    close: (name) => { started = objects.close(name); },
    rename: objects.rename, setVisible: objects.setVisible, frame: () => null, pose: () => null,
    choose: (selection) => chosen({ session }, selection), context: () => [], copy: objects.copy,
    holders: (mask, scene) => holderNames(session.objects, ownersIn(scene, session.objects), mask), move: objects.move });
  const files = new Map<string, string>();
  const host = { session, docking: () => poses.browser, scenes: names, lines: {
    interactions: () => interactions.sessionLines(), surface: () => surface.sessionLines(),
    labels: () => labels.sessionLines(), measures: () => measures.sessionLines(),
    fit: () => [...wrap.sessionLines(), ...align.sessionLines()],
    box: () => [...box.sessionLines(), ...overlaps.sessionLines()], view: () => viewSessionLines(camera),
    clip: () => clipSessionLines(camera.front) } };
  registerSessionCommands(commands, { ...host, dispatch, openings: () => openings,
    baseline: () => { changeModifiers(NO_MODIFIERS); interactions.resetSwitches(); },
    save: async (name, text) => ({ saved: `/inbox/${name}.vitrall`, files: files.set(name, text) }),
    read: async (name) => files.get(name) ?? null, list: async () => [...files.keys()] });
  /** Run a line; its last answer's text. It must succeed. */
  const run = async (line: string): Promise<string> => {
    const { result, load } = dispatch(line);
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    await load;
    const last = result.later ? await result.later : result;
    assert.ok(last.ok, `${line}: ${JSON.stringify(last)}`);
    return last.text;
  };
  /** Run a line, what is ready drawn meanwhile as the render loop does. */
  const show = async (line: string): Promise<string> => {
    let ended = false;
    const running = run(line).finally(() => { ended = true; });
    while (!ended) {
      playback.takeStaged()?.drawn();
      stage.present();
      await new Promise((resolve) => setImmediate(resolve));
    }
    return running;
  };
  /** A line refused at once: its message. */
  const refused = (line: string): string => {
    const { result } = dispatch(line);
    assert.ok(result && !result.ok, line);
    return result.message;
  };
  /** Every value that belongs to the scene shown, but for the camera's: each compared by identity. */
  const values = (): Record<string, unknown> => ({
    ...Object.fromEntries(session.objects.map((o) => [`object ${o.id}`, o])), closed: session.closed,
    installed: session.installed, structure: secondaryStructure(session.installed!), style: session.style,
    look: session.look, modifiers: session.modifiers, rules: session.rules, selection: session.selection,
    before: session.history, sets: session.sets, picked: session.picked, labels: labels.labels,
    interactions: session.interactions, partnersOn: session.interactionPartners, distances: interactions.distances,
    mesh: surface.mesh, measures: measures.measures, measured: measures.labels, box: box.corners, pairs: overlaps.on && overlaps.pairs,
    undo: history.undoSteps, redo: history.redoSteps, loaded: opening.loaded, docking: poses.browser, pose: poses.browser?.shown,
    trajectory: playback.trajectory, frame: playback.trajectory?.shown, positions: playback.trajectory?.scene.positions,
    lacking: playback.lacking, first: frameShown.first, motion: frameShown.motion, centre: frameShown.centre,
    read: playback.trajectory && frameShown.unfitted(playback.trajectory), wrapped: wrap.contextLine(), fit: align.alignment,
    ...Object.fromEntries(Object.entries(drawn).map(([what, given]) => [`drawn ${what}`, given])) });
  const looking = () => structuredClone({ target: camera.target, distance: camera.distance, rotation: camera.rotation,
    extent: camera.extent, front: camera.front });
  return { session, opening, history, camera, stage, playback, poses, align, status, notes, scenes, fetched, failing, engine,
    counts, interactions, files, dispatch, run, show, refused, values, looking, lines: () => sessionLines(host), names: () => session.objects.map((o) => o.name) };
}

/** The view's render loop (app/loop.ts), on a page that stands in for the browser's: what is returned draws one frame. */
async function looping(t: TestContext, v: Awaited<ReturnType<typeof view>>): Promise<() => void> {
  const { createCanvasView } = await import("../src/app/loop.ts");
  const none = () => undefined, look = { background: [1, 1, 1], outline: {}, ao: {} };
  let next: () => void = none;
  const page = { window: {}, document: { getElementById: () => ({}) }, ResizeObserver: class { observe = none; },
    navigator: { gpu: { getPreferredCanvasFormat: none } }, requestAnimationFrame: (loop: () => void) => { next = loop; } };
  for (const [name, value] of Object.entries(page)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const context = { configure: none, getCurrentTexture: () => ({ createView: none }) };
  createCanvasView({ targets: () => ({ samples: 0 }), destroyTargets: none, render: none } as unknown as Renderer,
    { getContext: () => context, clientWidth: 1, clientHeight: 1 } as unknown as HTMLCanvasElement).start({ camera: v.camera,
    session: v.session, playback: v.playback, stage: v.stage, loaded: () => v.opening.loaded, showPick: none,
    marks: () => false, looks: { studio: look, flat: look } as unknown as typeof import("../src/gpu/renderer.ts").LOOKS });
  return () => next();
}

/** Each value of `now` is the very one of `before`. */
function same(now: Record<string, unknown>, before: Record<string, unknown>, what: string): void {
  assert.deepEqual(Object.keys(now), Object.keys(before), what);
  for (const [name, value] of Object.entries(now)) assert.ok(Object.is(value, before[name]), `${what}: ${name} is another`);
}

/** A scene of two structures and all that can be done to them, a step undone. */
const WORK = ["open mio", "style licorice", "add 4G73", "object lig = object mio and resn BEN",
  "color #ff00ff, object mio and resn BEN", "define site = object lig", "label object mio and resi 1",
  "distance object mio and resi 1, object lig", "surface object mio", "surface color charge", "overlaps object mio",
  "interactions object lig", "box on", "look flat", "background #336699", "select object 4G73", "select object mio and resi 2",
  "object 4G73 off", "clip 2", "color teal, object mio and resi 1", "hide object lig", "undo"];

/** Work on other scenes, everything of theirs drawn too. */
const AWAY = ["open hb", "style ballstick", "color red, all", "background white", "interactions partners off", "label resi 1",
  "surface all", "distance resi 1, resi 2", "overlaps", "box on", "select resi 3", "clip 5", "open 4G73", "select all"];

test("a scene of two structures left for others comes back whole, by identity, nothing fetched, asked nor computed", async (t) => {
  const v = await view(t);
  for (const line of WORK) await v.run(line);
  v.session.setPick(1);
  v.camera.orbit(30, 12, 400);
  v.camera.pan(5, 3, 400);
  const before = v.values(), looking = v.looking(), lines = v.lines();
  // Everything there is to keep is there (the box's corners too, which a playback closed would draw anew).
  assert.deepEqual([v.names(), v.session.objects.map((o) => o.visible)], [["mio", "4G73", "lig"], [true, false, true]]);
  assert.deepEqual([v.session.rules.length, v.session.sets.length, v.session.history.length], [2, 1, 2]);
  assert.deepEqual([v.history.undoSteps.length > 0, v.history.redoSteps.length], [true, 1]);
  for (const what of ["interactions", "mesh", "box", "drawn partners", "drawn measures", "drawn overlaps", "drawn surface"]) {
    assert.ok(before[what], what);
  }
  for (const line of AWAY) await v.run(line);
  assert.deepEqual([v.names(), v.opening.shown], [["4G73"], "4G73"]); // a scene of its own, not the object added
  assert.deepEqual([v.opening.objects("mio")?.map((o) => o.name), v.opening.objects("md")], [["mio", "4G73", "lig"], null]);
  const { length } = v.fetched, { asks } = v.engine, { uploads } = v.counts, { version } = v.camera;
  assert.equal(await v.run("open mio"), "opening mio");
  same(v.values(), before, "back");
  assert.deepEqual([v.looking(), v.lines()], [looking, lines]);
  assert.deepEqual([v.fetched.length, v.engine.asks, v.counts.uploads], [length, asks, uploads + 1]); // drawn once
  assert.ok(v.camera.version > version);
  assert.equal(v.status.textContent, `mio + 4G73 + lig · ${v.session.installed!.header.atoms} atoms`);
  assert.equal(v.stage.incoming?.name, "mio");
  // Opened on itself, it stays as it is.
  await v.run("open mio");
  same(v.values(), before, "opened on itself");
  assert.deepEqual([v.looking(), v.counts.uploads], [looking, uploads + 1]);
  // The one left meanwhile is as it was left too; then the steps of the first are those it had.
  await v.run("open hb");
  assert.deepEqual([await v.run("style"), v.session.rules.length, v.session.interactionPartners], ["style · ballstick", 1, false]);
  await v.run("open mio");
  assert.deepEqual([await v.run("redo"), await v.run("undo"), await v.run("undo")],
    ["redo · hide object lig", "undo · hide object lig", "undo · color teal, object mio and resi 1"]);
  await v.run("select back");
  assert.equal(v.session.selection?.text, "object 4G73");
  // An object made now has an id that none had, in any scene.
  const ids = new Set([...v.session.objects, ...v.opening.objects("hb")! as typeof v.session.objects].map((o) => o.id));
  await v.run("add hb");
  assert.ok(!ids.has(v.session.objects.at(-1)!.id));
});

test("the scene is the one opened, whatever its objects are called, even once that object is closed", async (t) => {
  const v = await view(t);
  for (const line of ["open mio", "add 4G73", "rename mio, wt", "close wt"]) await v.run(line);
  assert.deepEqual([v.names(), v.opening.shown], [["4G73"], "mio"]);
  const { installed } = v.session;
  await v.run("open 4G73");
  assert.notEqual(v.session.installed, installed);
  await v.run("open mio");
  assert.equal(v.session.installed, installed);
});

test("in an empty window `add` is `open`: drawn, framed and exportable, then, and as its scene comes back", async (t) => {
  const v = await view(t), opened = await view(t), draw = await looping(t, v);
  /** What is on the canvas once a frame is drawn, and whether a figure can be taken. */
  const drawn = () => {
    assert.equal(v.stage.exportable, false); // installed, and still to be drawn
    draw();
    return [v.opening.shown, v.opening.loaded?.scene.header.title, v.stage.presented, v.stage.exportable];
  };
  assert.deepEqual([v.opening.shown, v.opening.empty], [null, true]);
  assert.equal(await v.run("add mio as wt"), "adding mio as wt");
  await opened.run("open mio as wt");
  assert.deepEqual([v.opening.empty, v.names(), v.looking(), v.status.textContent],
    [false, ["wt"], opened.looking(), opened.status.textContent]);
  assert.deepEqual(drawn(), ["mio", "Title of mio", "wt", true]);
  await v.run("open hb");
  assert.deepEqual(drawn(), ["hb", "Title of hb", "hb", true]);
  await v.run("open mio");
  assert.deepEqual(drawn(), ["mio", "Title of mio", "wt", true]);
  // Any kind of scene opens, though only some can be added.
  const { addable } = await import("../src/app/objects.ts"), dock = [{ name: "dock", kind: "poses" }];
  assert.deepEqual([addable(dock, true), addable(dock, false)], [[{ name: "dock", kind: "structure" }], dock]);
});

test("an add asked for while a scene opens waits for it, and is refused when nothing is open even then", async (t) => {
  const v = await view(t);
  v.failing.add("hb");
  const failed = v.run("open hb"), waited = v.run("add mio");
  await Promise.all([assert.rejects(failed, /500/),
    assert.rejects(waited, { message: "nothing is open to add mio to: open mio opens it" })]);
  assert.deepEqual([v.names(), v.opening.shown, v.opening.empty], [[], null, true]);
  await Promise.all([v.run("add mio"), v.run("add 4G73")]); // the first opens, and the second stands beside it
  assert.deepEqual([v.names(), v.opening.shown], [["mio", "4G73"], "mio"]);
});

test("open NAME as NEW renames the first object of a scene that comes back, as rename does; fresh starts it anew", async (t) => {
  const v = await view(t);
  for (const line of ["open mio", "add 4G73", "color red, object mio", "look flat", "background black", "open hb"]) {
    await v.run(line);
  }
  assert.deepEqual([v.session.look, v.session.modifiers.background], ["flat", [0, 0, 0]]); // those in force
  await v.run("look studio");
  assert.equal(v.refused("open mio as 4G73"), "'4G73' is already open");
  assert.equal(v.refused("open mio as mio"), "'mio' is already open");
  assert.equal(v.refused("open mio as hb"), "'hb' names a scene of the library: choose another name");
  assert.deepEqual(v.names(), ["hb"]);
  assert.equal(await v.run("open mio as wt"), "opening mio as wt");
  assert.deepEqual([v.names(), v.session.rules.map((r) => r.text), v.session.look], [["wt", "4G73"], ["object wt"], "flat"]);
  assert.equal(v.history.undoSteps.length, 0); // as an object renamed empties them
  const { installed } = v.session;
  assert.equal(await v.run("open mio fresh"), "opening mio");
  assert.deepEqual([v.names(), v.session.rules, v.session.look], [["mio"], [], "flat"]);
  assert.notEqual(v.session.installed, installed);
  await v.run("open hb");
  await v.run("open mio");
  assert.deepEqual([v.names(), v.session.rules], [["mio"], []]); // nothing is left of it as it was
  // The status line says the object's name, on a first opening too.
  await v.run("open mio fresh as wt");
  assert.equal(v.status.textContent, "wt · 5 atoms · Title of mio");
  await v.run("open 4G73 as ref");
  assert.equal(v.status.textContent, "ref · 4 atoms · Title of 4G73");
});

test("an interactions query left before its answer is asked again as its scene comes back, and only then", async (t) => {
  const v = await view(t);
  await v.run("open mio");
  let release = (): void => undefined;
  v.engine.hold = new Promise<void>((resolve) => { release = resolve; });
  const asked = v.run("interactions resn BEN");
  await v.run("open hb");
  release();
  await asked;
  assert.deepEqual([v.engine.asks, v.session.interactions, v.interactions.following], [1, undefined, false]);
  await v.run("open mio");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([v.engine.asks, v.interactions.following], [2, true]);
  const found = v.session.interactions;
  assert.deepEqual([found?.scene, found?.text], [v.session.installed, "resn BEN"]);
  await v.run("open hb");
  await v.run("open mio");
  assert.deepEqual([v.engine.asks, v.session.interactions === found], [2, true]);
});

test("a session opened is a scene of its own: the one shown is kept unchanged, and both come back", async (t) => {
  const v = await view(t);
  for (const line of [...WORK, "interactions partners off"]) await v.run(line);
  await v.run("session save fig1");
  const before = v.values();
  assert.match(await v.run("session open fig1"), /^session open · fig1 · \d+ lines$/);
  assert.deepEqual([v.names(), v.opening.shown, v.opening.sessions], [["mio", "4G73", "lig"], "fig1.vitrall", ["fig1.vitrall"]]);
  const { installed } = v.session;
  assert.notEqual(installed, before.installed);
  await v.run("open mio");
  same(v.values(), before, "the scene shown as the session opened");
  await v.run("open fig1.vitrall");
  assert.equal(v.session.installed, installed);
  for (const line of ["open fig1.vitrall fresh", "open fig1.vitrall as x"]) {
    assert.equal(v.refused(line), "'fig1.vitrall' is a session's scene: `session open fig1` starts it again");
  }
  // Opened again, it starts anew, bare: its own place, no other's.
  await v.run("color red, all");
  await v.run("session open fig1");
  assert.deepEqual([v.opening.sessions, v.session.rules.some((r) => r.text === "all")], [["fig1.vitrall"], false]);
  assert.notEqual(v.session.installed, installed);
  // One that opens the entry under a name the scene kept has: they are two scenes.
  for (const line of ["open mio", "rename mio, wt", "session save fig2", "session open fig2"]) await v.run(line);
  assert.deepEqual([v.names(), v.opening.shown], [["wt", "4G73", "lig"], "fig2.vitrall"]);
  assert.deepEqual(v.opening.objects("mio")?.map((o) => o.name), ["wt", "4G73", "lig"]);
  // One whose first line opens no scene acts on the one shown, what its file does not say put back first.
  v.files.set("plain", "# no scene of its own\nstyle licorice\n");
  await v.run("open hb");
  await v.run("background black");
  const shown = v.session.installed;
  assert.equal(await v.run("session open plain"), "session open · plain · 1 lines");
  assert.deepEqual([v.session.installed === shown, v.opening.shown, v.session.modifiers, await v.run("style")],
    [true, "hb", NO_MODIFIERS, "style · licorice"]);
  assert.deepEqual(v.opening.sessions, ["fig1.vitrall", "fig2.vitrall"]);
  // One whose scene cannot be opened leaves the one shown as it is.
  v.files.set("gone", "open nothing\n");
  await v.run("background black");
  const left = v.values();
  await assert.rejects(v.run("session open gone"), /line 1: unknown scene 'nothing'/);
  same(v.values(), left, "a session that opened nothing");
});

test("a session's lines stop once another scene is opened, which gets none of them, and its scene is kept", async (t) => {
  const v = await view(t), stopped = (k: number) => ({ ok: false, position: 0,
    message: `session open · fig · line ${k}: another scene was opened, so this line and those after it were not run` });
  v.files.set("fig", "open mio\nselect resi 2\ninteractions resn BEN\n\nlabel resi 1\nclip 2\n");
  await v.run("open hb");
  const before = v.values(), looking = v.looking();
  let release = (): void => undefined;
  v.engine.hold = new Promise<void>((resolve) => { release = resolve; });
  const { result } = v.dispatch("session open fig");
  assert.ok(result?.ok);
  while (v.engine.asks === 0) await new Promise((resolve) => setTimeout(resolve, 0)); // the third line waits for its answer
  assert.equal(v.opening.shown, "fig.vitrall");
  await v.run("open hb");
  release();
  assert.deepEqual(await result.later, stopped(5));
  same(v.values(), before, "the scene opened meanwhile");
  assert.deepEqual(v.looking(), looking);
  await v.run("open fig.vitrall");
  assert.deepEqual([v.names(), v.session.selection?.text, await v.run("label"), v.camera.front],
    [["mio"], "resi 2", "label · none", null]);
  // Overtaken before its own scene is there, it opens nothing.
  const again = v.dispatch("session open fig").result;
  while (v.status.textContent !== "loading mio…") await Promise.resolve();
  await v.run("open hb");
  assert.deepEqual([again?.ok && await again.later, v.opening.shown], [stopped(1), "hb"]);
});

test("an object hidden or shown keeps the undo steps; one renamed, added or closed empties them", async (t) => {
  const v = await view(t);
  for (const line of ["open mio", "add 4G73", "color teal, object mio", "object 4G73 off"]) await v.run(line);
  assert.equal(await v.run("undo"), "undo · color teal, object mio");
  await v.run("object 4G73 on");
  assert.equal(await v.run("redo"), "redo · color teal, object mio");
  assert.equal(v.session.objects[1].visible, true); // no step says which are shown
  for (const line of ["rename mio, wt", "add hb", "object lig = resn BEN and object wt", "close hb"]) {
    await v.run("color teal, object 4G73");
    assert.ok(v.history.undoSteps.length > 0);
    await v.run(line);
    assert.equal(v.refused("undo"), "nothing to undo", line);
  }
});

test("a scene let go for the atoms kept comes back with its styles alone, which the Console says once", async (t) => {
  for (const name of ["mio", "md"]) { // a run's atoms count as any other's
    const v = await view(t);
    for (const line of [`open ${name}`, "add 4G73", `color red, object ${name}`]) await v.run(line);
    const { header } = v.session.installed!, { atoms } = header;
    header.atoms = KEPT_ATOMS;
    await v.run("open hb");
    header.atoms = atoms;
    assert.equal(v.opening.returning(name), null);
    await v.run(`open ${name}`);
    assert.deepEqual([v.names(), v.session.rules.map((r) => r.text)], [[name], [`object ${name}`]]);
    const note = `${name} opened again with its styles alone: too many atoms were kept`;
    assert.deepEqual(v.notes, [note]);
    for (const line of ["open hb", `open ${name}`]) await v.run(line);
    assert.deepEqual(v.notes, [note]);
  }
});

test("a scene started anew lets go of what was kept of it before the one left is counted: no other goes for it", async (t) => {
  for (const [first, again, key] of [["open 4G73", "open 4G73 fresh", "4G73"],
    ["session open fig", "session open fig", "fig.vitrall"]]) {
    const v = await view(t);
    v.files.set("fig", "open 4G73\n");
    const kept = (...keys: string[]) => keys.filter((k) => v.opening.objects(k) !== null);
    for (const line of ["open mio", first, "open hb"]) {
      await v.run(line);
      v.session.installed!.header.atoms = 0.4 * KEPT_ATOMS; // two of them fit, not three
    }
    v.failing.add("4G73"); // not fetched: nothing is let go
    await assert.rejects(v.run(again), /500/);
    assert.deepEqual([v.opening.shown, kept("mio", key)], ["hb", ["mio", key]]);
    v.failing.clear();
    await v.run(again);
    assert.deepEqual([v.opening.shown, kept("mio", "hb")], [key, ["mio", "hb"]]);
  }
});

/** Work on other scenes, that draws what each of the two below does. */
const ELSEWHERE = ["open hb", "style ballstick", "box on", "distance resi 1, resi 2", "open 4G73", "select all"];

test("a run comes back whole, wrapped and aligned at its frame, a structure beside it: nothing is read again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const v = await view(t);
  for (const line of ["open md", "add hb", "frame 2", "wrap on", "align object md and protein", "frame 4", "box on",
    "distance object md and resi 1, object hb and resi 1", "color red, object md and resn BEN", "select object hb"]) {
    await v.show(line);
  }
  const before = v.values(), lines = v.lines(), looking = v.looking(), run = v.playback.trajectory!;
  for (const what of ["trajectory", "first", "read", "motion", "centre", "fit", "box"]) assert.ok(before[what], what);
  assert.deepEqual([run.shown, v.names()], [3, ["md", "hb"]]);
  for (const line of ELSEWHERE) await v.show(line);
  assert.deepEqual([v.playback.trajectory, v.align.alignment, run.stream.cachedBytes], [null, null, 0]);
  const { length } = v.fetched;
  await v.run("open md");
  same(v.values(), before, "back");
  assert.deepEqual([v.lines(), v.looking(), v.fetched.length, run.stream.time(3)], [lines, looking, length, 30]);
  await v.show("frame 3"); // read again; then, opened on itself, it goes on playing
  assert.deepEqual([run.shown, v.fetched.slice(length)], [2, ["/api/frames/md?start=0&count=64&atoms=dry"]]);
  v.playback.setPlaying(true);
  await v.opening.open("md");
  assert.deepEqual([v.playback.playing, v.playback.trajectory === run], [true, true]);
  // Started again, it is at frame 1, unwrapped and unfitted; the run it was is closed for good.
  await v.show("open md fresh");
  assert.deepEqual([v.names(), v.playback.trajectory!.shown, await v.run("wrap"), await v.run("align"), v.session.rules],
    [["md"], 0, "wrap · off", "align · off", []]);
  await assert.rejects(run.stream.read(0), /the stream was closed/);
});

test("a run left without the water of its frame, playing or with a frame on its way, comes back so, stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const v = await view(t);
  for (const line of ["open md", "frame 3"]) await v.show(line);
  const run = v.playback.trajectory!, before = v.values();
  for (const leaving of [() => undefined, () => v.playback.setPlaying(true), () => { void v.playback.seekTo(0); }]) {
    leaving();
    await v.opening.open("hb"); // not a line, which would wait for that water
    await v.opening.open("md");
    same(v.values(), before, String(leaving));
    assert.deepEqual([v.playback.playing, v.playback.lacking, run.shown, run.requested], [false, true, 2, 2]);
  }
  const { length } = v.fetched;
  t.mock.timers.tick(150); // it has stayed long enough: its water is asked for, and comes
  while (v.playback.lacking) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(v.fetched.slice(length), ["/api/frames/md?start=2&count=1"]);
});

test("a docking comes back whole at the pose shown, another kept beside it: nothing is asked for again", async (t) => {
  const v = await view(t);
  for (const line of ["open dock", "pose 3", "pose add 2", "box on", "distance object dock and resn BEN, object dock-2",
    "color red, object dock and resn BEN", "select object dock-2"]) await v.show(line);
  const before = v.values(), lines = v.lines(), looking = v.looking(), docking = v.poses.browser!;
  assert.deepEqual([docking.shown, v.names()], [2, ["dock", "dock-2"]]);
  for (const line of ELSEWHERE) await v.show(line);
  assert.equal(v.poses.browser, null);
  const { length } = v.fetched;
  await v.run("open dock");
  same(v.values(), before, "back");
  assert.deepEqual([v.lines(), v.looking()], [lines, looking]);
  await v.show("pose previous");
  assert.deepEqual([docking.shown, v.fetched.length], [1, length]); // its scene was fetched before
  await v.run("open dock fresh");
  assert.deepEqual([v.names(), v.poses.browser!.shown, v.session.rules], [["dock"], 0, []]);
});

test("a docking left while a pose is on its way comes back at the pose drawn; asked for itself, it goes on to it", async (t) => {
  const v = await view(t);
  for (const line of ["open hb", "open dock", "color red, object dock and resn BEN", "select resn BEN"]) await v.show(line);
  const before = v.values(), docking = v.poses.browser!, through = globalThis.fetch, asked: string[] = [];
  let come = (): void => undefined;
  const held = new Promise<void>((resolve) => { come = resolve; });
  t.mock.method(globalThis, "fetch", async (path: string) => { asked.push(path); await held; return through(path); });
  const sought = v.poses.select(2);
  while (asked.length === 0) await new Promise((resolve) => setImmediate(resolve));
  const left = v.show("open hb"); // its turn is after that pose's
  come();
  await left;
  assert.deepEqual([await sought, v.names(), docking.shown, asked], [null, ["hb"], 0, ["/api/pose/dock/2"]]);
  await v.show("open dock");
  same(v.values(), before, "back");
  await Promise.all([v.show("pose 2"), v.run("open dock")]);
  assert.equal(docking.shown, 1);
});

test("a ribbon with the interactions' partners drawn comes back built and uploaded once", async (t) => {
  const v = await view(t);
  for (const line of ["open dna", "interactions resn BEN"]) await v.run(line);
  assert.ok(v.values()["drawn partners"]);
  await v.run("open hb");
  const { ribbons, uploads } = v.counts;
  await v.run("open dna");
  assert.deepEqual([v.counts.ribbons - ribbons, v.counts.uploads - uploads], [1, 1]);
});
