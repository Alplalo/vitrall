// The styles a scene opens with (core/palette.ts's openingStyle, app/opening.ts, app/content.ts): a structure, a
// docking among them, as cartoon by chain (several polymer chains) or by secondary structure (one, or none); an
// orbital's molecule with balls and sticks under spacefill or cartoon.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { orbitalCaption } from "../src/app/orbital_label.ts";
import { Camera } from "../src/core/camera.ts";
import { build, DEFAULT_STYLE, openingStyle, orbitalStyle, polymerChains, type Style } from "../src/core/palette.ts";
import { combineScenes } from "../src/core/poses.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { captureFigure, OrbitalRefreshes } from "../src/session/figure_commands.ts";
import type { Playback } from "../src/session/playback.ts";
import type { Poses } from "../src/session/pose_browser.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";

// The opening imports the orbital's shader text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

/** Anything a GPU object is asked for: callable, each property another such (never a promise). */
function inert(): unknown {
  return new Proxy(() => inert(), { get: (_target, key) => (key === "then" ? undefined : inert()) });
}

/** The orbital `OR` as the server sends it: a carbon bonded to an oxygen, one orbital on a small grid. */
const ORBITAL = {
  title: "OR", grid: { origin: [0, 0, 0], spacing: 0.5, shape: [2, 2, 2] },
  orbitals: [{ label: "HOMO", index: 0, energy: -0.5, occupation: 2, terms: [0, 0, 0, 0, 0, 0, 1, 1] }],
  electrons: { alpha: 1, beta: 1 },
  atoms: { positions: [0, 0, 0, 1.2, 0, 0], elements: [6, 8], bonds: [0, 1], radii: [1.7, 1.52], names: ["C1", "O1"] },
};

/** For the test's length: a page with no GPU but its constants, and a server answering each path as `answer` does. */
function serve(t: TestContext, answer: (path: string) => Response | Promise<Response>): void {
  const globals: Record<string, unknown> = {
    location: { hash: "" }, GPUBufferUsage: new Proxy({}, { get: () => 0 }),
    GPUShaderStage: new Proxy({}, { get: () => 0 }), GPUMapMode: new Proxy({}, { get: () => 0 }),
    Option: function Option(text: string, value: string) { return { text, value }; },
  };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true });
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  t.mock.method(globalThis, "fetch", async (path: string) => answer(path));
}

/** For the test's length: a page with no GPU but its constants, and a server answering the orbital `OR`. */
const serveOrbital = (t: TestContext): void => serve(t, () => new Response(JSON.stringify(ORBITAL)));

/** A scene as the server sends it (core/scene.ts's decodeScene reads it): its header in 4096 bytes, then its arrays. */
function encodeScene(scene: Scene): ArrayBuffer {
  const n = scene.header.atoms, m = scene.header.bonds, r = scene.header.residues;
  const parts: [string, string, number[], ArrayBufferView][] = [
    ["positions", "f4", [n, 3], scene.positions], ["elements", "u1", [n], scene.elements],
    ["categories", "u1", [n], scene.categories], ["radii", "f4", [n], scene.radii],
    ["residue_index", "u4", [n], scene.residueIndex], ["bonds", "u4", [m, 2], scene.bonds],
    ["atom_names", "u2", [n], Uint16Array.from(scene.atomNames)],
    ["residue_names", "u2", [r], Uint16Array.from(scene.residueNames)],
    ["residue_chains", "u2", [r], Uint16Array.from(scene.residueChains)],
    ["residue_numbers", "i4", [r], scene.residueNumbers],
  ];
  const HEADER = 4096;
  let offset = 12 + HEADER;
  const arrays: Record<string, { offset: number; dtype: string; shape: number[] }> = {};
  for (const [name, dtype, shape, data] of parts) {
    arrays[name] = { offset, dtype, shape };
    offset += Math.ceil(data.byteLength / 4) * 4;
  }
  const text = new TextEncoder().encode(JSON.stringify({ ...scene.header, arrays }).padEnd(HEADER, " "));
  if (text.length !== HEADER) throw new Error("the test scene's header is too long");
  const bytes = new Uint8Array(offset);
  bytes.set(new TextEncoder().encode("VTRL"));
  new DataView(bytes.buffer).setUint32(4, 2, true);
  new DataView(bytes.buffer).setUint32(8, HEADER, true);
  bytes.set(text, 12);
  for (const [name, , , data] of parts) {
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), arrays[name].offset);
  }
  return bytes.buffer;
}

/**
 * The view's opening (createOpening) over its atoms as drawn (createAtoms), on a real Session, Stage and Camera whose
 * base style is `style`, with no GPU (serve first), the server listing `scenes` (the orbital `OR` by default); every
 * atoms upload recorded, and the lobes drawn counted. `playback` does nothing unless given; `gpu.done` is awaited as the
 * GPU's work is.
 */
async function orbitalView(style: Style, scenes: { name: string; kind: string }[] = [{ name: "OR", kind: "orbital" }],
                           playback?: Playback, gpu: { done: () => Promise<void> } = { done: async () => undefined }) {
  const { createAtoms } = await import("../src/app/atoms.ts");
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined;
  const device = {
    queue: { writeBuffer: none, submit: none, onSubmittedWorkDone: () => gpu.done() },
    createBuffer: ({ size }: { size: number }) => ({ size, mapAsync: async () => undefined,
      getMappedRange: () => new ArrayBuffer(size), unmap: none, destroy: none }),
  };
  /** `reps`: the lobes drawn, each with its colour and opacity as last painted. */
  const lobes = { drawn: 0, everDrawn: 0, reps: [] as { painted: unknown[]; paint(...as: unknown[]): void }[] };
  const uploads: { atoms: Float32Array; colors: Uint32Array; bonds: Uint32Array; sticks: Float32Array;
    partial?: Uint32Array; asked?: Uint32Array }[] = [];
  const notes: string[] = [];
  const renderer = new Proxy({
    device: new Proxy(device, { get: (target, key) => Reflect.get(target, key) ?? (() => inert()) }),
    setAtoms: (atoms: Float32Array, colors: Uint32Array, bonds: Uint32Array, sticks: Float32Array, _opacities: unknown,
               partial: Uint32Array | null, asked: Uint32Array | null) => {
      uploads.push({ atoms, colors, bonds, sticks, ...(partial ? { partial } : {}), ...(asked ? { asked } : {}) });
    },
    addMesh: (_vertices: unknown, _indices: unknown, _drawArgs: unknown, ...painted: unknown[]) => {
      lobes.everDrawn++;
      lobes.drawn = lobes.reps.push({ painted, paint(...as) { this.painted = as; } });
    },
    removeMeshes: () => { lobes.drawn = lobes.reps.length = 0; },
    lobes: lobes.reps,
  }, { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const camera = new Camera();
  const session = new Session({ ...style }, "studio");
  const atoms = createAtoms({ renderer, camera, session, aspect: () => 1,
    poseBrowser: () => null, loaded: () => null });
  const element = () => ({ textContent: "", hidden: true, value: "", replaceChildren: none }) as unknown;
  const status = element() as HTMLElement;
  const stage = new Stage({ redraw: none });
  const opening = createOpening({ renderer: atoms.renderer, camera, session, aspect: () => 1,
    resetDrawn: () => atoms.resetDrawn(), restyle: (s) => atoms.restyle(s), redraws: () => atoms.redraws,
    framedBounds: (scene, s, rules, bounds) => atoms.framedBounds(scene, s, rules, bounds),
    parts: () => [session, { keep: () => () => { atoms.drawAtoms(session.installed!, session.style, session.drawRules); } }],
    stage, playback: playback ?? { setPlaying: none, close: none } as unknown as Playback,
    poses: { drop: none, order: "file", open: none, frame: none } as unknown as Poses, status,
    scenes, orbitalPanel: element() as HTMLElement,
    orbitalSelect: element() as HTMLSelectElement, isoInput: element() as HTMLInputElement, syncButtons: none,
    note: (text) => { notes.push(text); } });
  return { session, opening, uploads, lobes, status, stage, atoms, camera, notes };
}

/** The orbital scene `OR` as the end of an optimization of three steps, open in the view with its playback as the app
 * wires them, two orbitals in its menu; `NEXT`, listed too, is another such. `show(k)` shows frame k as the render loop
 * does, and gives what followFrame did; `hold()` keeps the GPU's work from ending until what it returns is called.
 * `atoms`: others than ORBITAL's, at the same places. */
async function optimizationView(t: TestContext, atoms: object = {}) {
  const [homo] = ORBITAL.orbitals;
  const scene = { ...ORBITAL, atoms: { ...ORBITAL.atoms, ...atoms }, orbitals: [homo, { ...homo, label: "LUMO", index: 1, occupation: 0 }],
    steps: { energies: [-1, -2, -3] } };
  const frames = Float32Array.from({ length: 18 }, (_, i) => (i < 12 ? i : ORBITAL.atoms.positions[i - 12]));
  serve(t, (path) => (path.startsWith("/api/frames/OR?")
    ? new Response(frames.slice().buffer, { headers: { "X-Vitrall-Frames": "3" } })
    : new Response(JSON.stringify(scene))));
  const { Playback } = await import("../src/session/playback.ts");
  let uploaded = 0;
  const playback = new Playback({ showPositions: () => { uploaded++; }, fps: () => 1000,
    capturing: () => view.stage.capturing ?? view.opening.holding, error: (e) => { throw e; } });
  const gpu = { done: async (): Promise<void> => undefined };
  const view = await orbitalView({ ...DEFAULT_STYLE }, ["OR", "NEXT"].map((name) => ({ name, kind: "orbital" })),
    playback, gpu);
  const refreshes = new OrbitalRefreshes();
  let back: Promise<void> | null = null;
  playback.on("frame", () => {
    back = view.opening.followFrame();
    if (back) refreshes.track(back);
  });
  await view.opening.open("OR");
  view.stage.present(); // drawn, as the render loop does: figures wait for it
  /** Draw the frame sought last, once it is staged. */
  const draw = async (): Promise<void> => {
    for (let i = 0; i < 1000; i++) {
      const frame = playback.takeStaged();
      if (frame) return frame.drawn();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error("no frame was staged");
  };
  /** Wrapped, so that awaiting it does not await the refresh. */
  const show = async (k: number): Promise<{ back: Promise<void> | null }> => {
    playback.seekTo(k).catch(() => undefined);
    await draw();
    return { back };
  };
  const hold = (): (() => void) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    gpu.done = () => held;
    return () => { gpu.done = async () => undefined; release(); };
  };
  /** A figure as the app takes it, `shots` having the frame shown and the lobes drawn as each one's render ends. */
  const shots: [number, number][] = [];
  const render = async () => {
    await pause();
    shots.push([playback.trajectory!.shown, view.lobes.drawn]);
    return new Blob();
  };
  const figure = () => view.opening.figure(() => captureFigure({ stage: view.stage, redraws: () => uploaded, refreshes,
    render: () => view.stage.capture(render()) }, 16, 16, 1));
  return { ...view, playback, draw, show, hold, figure, shots };
}

/** Long enough for what is under way to come to where it waits. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

const ELSEWHERE = "the orbitals are those of frame 3, the last";

test("an optimization opens at its last frame with its orbital; a single point opens no playback", async (t) => {
  const { opening, playback, lobes, status } = await optimizationView(t);
  const open = playback.trajectory!;
  assert.deepEqual([open.shown, open.requested, open.stream.frames, open.energies], [2, 2, 3, [-1, -2, -3]]);
  assert.equal(open.scene, opening.loaded!.scene);
  assert.equal(lobes.drawn, 2);
  assert.equal(opening.orbitalFrame, null);
  assert.equal(opening.holding, null);
  assert.equal(status.textContent, "OR-1 · 2 atoms"); // `OR` names no object
  // The same scene without steps.
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(ORBITAL)));
  await opening.open("OR");
  assert.equal(playback.trajectory, null);
  assert.equal(opening.followFrame(), null);
  assert.equal(lobes.drawn, 2);
});

test("the lobes go with another frame, and come back at the last, of the orbital and isovalue held by then", async (t) => {
  const { opening, lobes, status, show } = await optimizationView(t);
  assert.equal((await show(0)).back, null);
  assert.equal(lobes.drawn, 0);
  assert.equal(opening.orbitalFrame, 3);
  assert.equal(status.textContent, ELSEWHERE);
  opening.chooseOrbital(1);
  opening.chooseIso(0.05);
  await opening.refreshOrbital(); // held: nothing is built
  assert.equal((await show(1)).back, null);
  assert.deepEqual([lobes.drawn, lobes.everDrawn, status.textContent], [0, 2, ELSEWHERE]);
  const { back } = await show(2);
  assert.equal(opening.orbitalFrame, null);
  await back;
  assert.equal(lobes.drawn, 2);
  assert.deepEqual([opening.loaded!.orbital!.current, opening.loaded!.orbital!.iso], [1, 0.05]);
  assert.match(status.textContent!, /^orbital in /);
  // The last frame shown again: its lobes are there already.
  assert.equal((await show(2)).back, null);
  assert.equal(lobes.drawn, 2);
});

test("the lobes of a refresh overtaken by another frame are never drawn, nor once back but by a refresh of their own", async (t) => {
  const { opening, lobes, status, show, hold } = await optimizationView(t);
  const caption = orbitalCaption(opening), name = () => caption()?.text ?? null; // it goes and comes with them
  opening.chooseLobes({ ...opening.lobes, label: true });
  assert.equal(name(), "HOMO ↑↓");
  let release = hold();
  opening.chooseOrbital(1);
  const overtaken = opening.refreshOrbital();
  await show(1);
  release();
  await overtaken;
  assert.deepEqual([lobes.drawn, lobes.everDrawn, status.textContent], [0, 2, ELSEWHERE]);
  assert.equal(opening.loaded!.orbital!.current, 0); // the orbital held was never shown
  // Left and back before the GPU ends: only the refresh its return asked for draws, of what is held then.
  await (await show(2)).back;
  assert.deepEqual([lobes.drawn, lobes.everDrawn, name()], [2, 4, "LUMO"]);
  release = hold();
  const again = opening.refreshOrbital();
  await show(0);
  opening.chooseOrbital(0);
  const { back } = await show(2);
  assert.deepEqual([opening.orbitalFrame, lobes.drawn, name()], [null, 0, null]); // back, its lobes still to be drawn
  release();
  await again;
  assert.deepEqual([lobes.everDrawn, name()], [4, null]);
  await back;
  assert.deepEqual([lobes.drawn, lobes.everDrawn, opening.loaded!.orbital!.current, name()], [2, 6, 0, "HOMO ↑↓"]);
});

const PAIR = { positive: "#ff0000", negative: "#0000ff" }, RED_BLUE = { occupied: PAIR, empty: PAIR, opacity: 0.5, label: false };
const PAINTED = [[[1, 0, 0], 0.5], [[0, 0, 1], 0.5]];

test("the look of the lobes is drawn at once, nothing built again, and kept from one orbital and scene to the next", async (t) => {
  const { opening, lobes, camera } = await optimizationView(t);
  const painted = () => lobes.reps.map((rep) => rep.painted);
  const { LOBE_LOOK, rgbOf } = await import("../src/core/lobes.ts");
  assert.equal(opening.lobes, LOBE_LOOK);
  assert.deepEqual(painted(), [[rgbOf(LOBE_LOOK.occupied.positive), 1], [rgbOf(LOBE_LOOK.occupied.negative), 1]]);
  opening.chooseLobes(RED_BLUE);
  assert.deepEqual([painted(), lobes.everDrawn, opening.lobeChanges], [PAINTED, 2, 1]);
  const version = camera.version;
  opening.chooseLobes({ ...RED_BLUE, label: true }); // the name is drawn over the picture, which stays
  assert.deepEqual([opening.lobes.label, opening.lobeChanges, camera.version], [true, 1, version]);
  opening.chooseLobes(RED_BLUE);
  opening.chooseOrbital(1);
  assert.deepEqual([opening.orbital, opening.loaded!.orbital!.current], [1, 0]); // held, and still to be drawn
  await opening.refreshOrbital();
  assert.deepEqual([painted(), lobes.everDrawn], [PAINTED, 4]);
  await opening.open("NEXT");
  assert.deepEqual([painted(), lobes.everDrawn, opening.lobes], [PAINTED, 6, RED_BLUE]);
});

test("a look chosen while a refresh is under way, or another frame is shown, is the one the lobes come with", async (t) => {
  const { opening, lobes, show, hold } = await optimizationView(t);
  const release = hold();
  const refresh = opening.refreshOrbital();
  await pause();
  assert.equal(lobes.drawn, 0); // the lobes are being built
  opening.chooseLobes(RED_BLUE);
  release();
  await refresh;
  assert.deepEqual(lobes.reps.map((rep) => rep.painted), PAINTED);
  await show(0);
  opening.chooseLobes({ ...RED_BLUE, opacity: 1 });
  assert.deepEqual([lobes.drawn, opening.lobeChanges], [0, 0]); // nothing drawn has changed
  await (await show(2)).back;
  assert.deepEqual(lobes.reps.map((rep) => rep.painted), [[[1, 0, 0], 1], [[0, 0, 1], 1]]);
});

const IRONS = { elements: [26, 26], names: ["Fe1", "Fe2"], bonds: [], metal_metal: [0, 1] };
const IRONS_SAID = "1 Fe-Fe contact not drawn (1.20 Å) · bonds metal-metal on";

test("two metals side by side are left out and said; chosen, drawn at once at the positions shown, and left out again", async (t) => {
  const { opening, session, atoms, camera, uploads, lobes, notes, show } = await optimizationView(t, IRONS);
  const told = { partial: 0, byHand: 0, pairs: { count: 1, of: "Fe-Fe", shortest: 1.2, longest: 1.2 }, elements: [26, 26] };
  assert.deepEqual([notes, opening.metalMetal, opening.bonds], [[IRONS_SAID], false, { drawn: 0, ...told }]);
  assert.deepEqual([...uploads.at(-1)!.bonds], []);
  for (const k of [2, 0]) { // the orbitals' own frame, then another
    await (await show(k)).back;
    atoms.changeStyle({ ...session.style, representation: k ? "licorice" : "ballstick" });
    atoms.addRuleOn({ kind: "color", value: [255, 0, 0] }, "index 1", Uint8Array.of(0, 1));
    const { everDrawn } = lobes, before = [camera.target, camera.distance, camera.rotation].map((v) => String(v));
    for (const on of [true, false]) {
      const { version } = camera, { redraws } = atoms, { length } = uploads;
      opening.chooseMetalMetal(on);
      const scene = session.installed!, built = build(scene, session.style, session.rules);
      assert.deepEqual(uploads.slice(length), [{ atoms: built.atoms, colors: built.colors, sticks: built.sticks,
        bonds: Uint32Array.from(on ? [0, 1] : []) }]);
      assert.deepEqual([...scene.positions], k ? [...new Float32Array(ORBITAL.atoms.positions)] : [0, 1, 2, 3, 4, 5]);
      const apart = k ? 1.2 : Math.hypot(3, 3, 3), pairs = { ...told.pairs, shortest: apart, longest: apart }; // as shown
      assert.deepEqual([opening.metalMetal, opening.bonds], [on, { drawn: on ? 1 : 0, ...told, pairs }]);
      assert.ok(camera.version > version && atoms.redraws > redraws); // drawn again, and a figure under way knows
      opening.chooseMetalMetal(on);
      assert.equal(uploads.length, length + 1); // chosen already
    }
    assert.equal(lobes.everDrawn, everDrawn);
    assert.deepEqual([camera.target, camera.distance, camera.rotation].map((v) => String(v)), before);
  }
  assert.equal(notes.length, 1);
});

test("the choice stays for the scenes opened next, one on its way too, which say nothing with their metals drawn", async (t) => {
  const { opening, session, uploads, notes, hold } = await optimizationView(t, IRONS);
  const drawn = () => [session.installed!.header.bonds, [...uploads.at(-1)!.bonds]];
  opening.chooseMetalMetal(true);
  await opening.open("NEXT");
  assert.deepEqual([drawn(), opening.bonds!.drawn, notes.length], [[1, [0, 1]], 1, 1]);
  // Fetched, and waiting for a refresh to install.
  let release = hold();
  const refresh = opening.refreshOrbital();
  let opened = opening.open("OR");
  await pause();
  opening.chooseMetalMetal(false);
  release();
  await Promise.all([refresh, opened]);
  assert.deepEqual([drawn(), notes], [[0, []], [IRONS_SAID, IRONS_SAID]]);
  // Installed, its lobes being built.
  release = hold();
  const left = session.installed;
  opened = opening.open("NEXT");
  await pause();
  assert.notEqual(session.installed, left);
  opening.chooseMetalMetal(true);
  release();
  await opened;
  assert.deepEqual([drawn(), notes.length], [[1, [0, 1]], 2]);
});

test("without two metals together nothing is said, and the choice draws nothing again", async (t) => {
  const { opening, camera, uploads, notes } = await optimizationView(t);
  const { version } = camera, { length } = uploads;
  opening.chooseMetalMetal(true);
  assert.deepEqual([opening.metalMetal, opening.bonds],
    [true, { drawn: 1, partial: 0, byHand: 0, pairs: null, elements: [6, 8] }]);
  assert.deepEqual([camera.version, uploads.length, notes], [version, length, []]);
  assert.deepEqual([...uploads.at(-1)!.bonds], [0, 1]);
});

test("a bond changed by hand is drawn at once, the orbital and the camera still, and forgotten with its scene", async (t) => {
  const { opening, session, camera, uploads, lobes } = await optimizationView(t, { bonds: [], partial: [0, 1] });
  const drawn = () => [uploads.at(-1)!.bonds, uploads.at(-1)!.partial].map((pairs) => pairs && [...pairs]);
  const counts = () => [opening.bonds!.drawn, opening.bonds!.partial, opening.bonds!.byHand];
  assert.deepEqual([drawn(), counts()], [[[], [0, 1]], [0, 1, 0]]);
  assert.deepEqual([...session.installed!.partial!], [0, 1]); // apart from its bonds
  const { everDrawn } = lobes, before = [camera.target, camera.distance, camera.rotation].map((v) => String(v));
  for (const [word, lists, count] of [["whole", [[0, 1], undefined], [1, 0, 1]], ["none", [[], undefined], [0, 0, 1]],
    ["partial", [[], [0, 1]], [0, 1, 0]], ["whole", [[0, 1], undefined], [1, 0, 1]]] as const) {
    const { version } = camera, { length } = uploads;
    opening.changeBond(1, 0, word);
    assert.deepEqual([drawn(), counts(), uploads.length], [lists, count, length + 1], word);
    assert.deepEqual([...uploads.at(-1)!.asked ?? []], word === "whole" ? [0, 1] : []); // put by hand: however long
    assert.ok(camera.version > version);
  }
  assert.equal(lobes.everDrawn, everDrawn);
  assert.deepEqual([camera.target, camera.distance, camera.rotation].map((v) => String(v)), before);
  // Another scene has no words, and this one none once opened again.
  await opening.open("NEXT");
  assert.deepEqual([drawn(), counts()], [[[], [0, 1]], [0, 1, 0]]);
  opening.changeBond(0, 1, "none");
  await opening.open("NEXT");
  assert.deepEqual([drawn(), counts()], [[[], [0, 1]], [0, 1, 0]]);
  opening.changeBond(0, 1, "none");
  opening.resetBonds();
  assert.deepEqual([drawn(), counts()], [[[], [0, 1]], [0, 1, 0]]);
  const { length } = uploads;
  opening.resetBonds();
  assert.equal(uploads.length, length); // there was nothing to forget
});

test("a pair of metals with a word of its own is no contact, until the choice says the same", async (t) => {
  const { opening } = await optimizationView(t, IRONS);
  const told = () => [opening.bonds!.drawn, opening.bonds!.pairs?.count ?? 0, opening.bonds!.byHand];
  opening.changeBond(0, 1, "whole");
  assert.deepEqual(told(), [1, 0, 1]);
  opening.chooseMetalMetal(true);
  assert.deepEqual(told(), [1, 1, 0]);
  opening.changeBond(0, 1, "none");
  assert.deepEqual(told(), [0, 0, 1]);
});

test("a figure asked for right after a frame is of that frame, any one, with the orbital at the last alone", async (t) => {
  const { playback, draw, figure, shots } = await optimizationView(t);
  const seek = (k: number) => { playback.seekTo(k).catch(() => undefined); };
  for (const k of [0, 1, 2]) {
    seek(k);
    const taken = figure();
    await pause();
    assert.equal(shots.length, k); // it waits for the frame
    await draw();
    assert.ok(await taken);
    assert.deepEqual(shots.at(-1), [k, k === 2 ? 2 : 0]);
  }
  // A frame asked for after the figure waits for it; asked for twice, it is still the one of the figure.
  const last = figure();
  seek(0);
  assert.equal(playback.takeStaged(), null);
  assert.ok(await last);
  const first = figure();
  seek(0);
  await draw();
  assert.ok(await first);
  assert.deepEqual(shots.slice(3), [[2, 2], [0, 0]]);
});

test("a figure whose frame is overtaken before it is shown is not taken, rather than be of another", async (t) => {
  const { opening, playback, draw, figure, shots } = await optimizationView(t);
  playback.seekTo(0).catch(() => undefined);
  const overtaken = figure();
  playback.seekTo(1).catch(() => undefined);
  const next = figure();
  assert.equal(await overtaken, null);
  await draw();
  assert.ok(await next);
  assert.deepEqual(shots, [[1, 0]]);
  // Nor is one whose scene is closed meanwhile.
  playback.seekTo(0).catch(() => undefined);
  const closed = figure();
  playback.close();
  assert.equal(await closed, null);
  assert.deepEqual([shots.length, opening.holding], [1, null]);
});

test("a figure waiting for its lobes while another scene is opened is not the figure asked for", async (t) => {
  const { opening, stage, playback, show, hold, figure, shots } = await optimizationView(t);
  await show(0);
  const release = hold();
  await show(2);
  await pause();
  assert.ok(stage.refreshing); // the last frame is back, its lobes being built
  const asked = playback.trajectory;
  const taken = figure();
  const opened = opening.open("NEXT");
  await pause(); // it is fetched, and waits for the refresh too
  release();
  await opened;
  assert.notEqual(playback.trajectory, asked);
  stage.present();
  assert.equal(await taken, null);
  assert.deepEqual([shots, opening.holding], [[[2, 2]], null]); // one was taken, of the scene opened
  assert.ok(await figure());
});

test("a figure asked for while playing is of the frame shown, which stays until it is taken, its lobes too", async (t) => {
  const { playback, draw, show, figure, shots, hold } = await optimizationView(t);
  await show(0);
  playback.setPlaying(true);
  await pause();
  assert.equal(playback.trajectory!.requested, 1); // the next frame is on its way
  const taken = figure();
  assert.equal(playback.takeStaged(), null);
  assert.ok(await taken);
  assert.deepEqual(shots, [[0, 0]]);
  await draw();
  const release = hold();
  await draw();
  assert.equal(playback.trajectory!.shown, 2);
  await pause();
  const withLobes = figure();
  await pause();
  assert.equal(playback.takeStaged(), null); // the lobes are being built, and playing waits
  assert.equal(shots.length, 1);
  release();
  assert.ok(await withLobes);
  assert.deepEqual(shots, [[0, 0], [2, 2]]);
  await draw(); // playing goes on
  assert.equal(playback.trajectory!.shown, 0);
  playback.setPlaying(false);
});

test("an orbital opened under cartoon uploads its molecule with balls and sticks, as under spacefill", async (t) => {
  serveOrbital(t);
  for (const representation of ["cartoon", "spacefill"] as const) {
    const { session, opening, uploads } = await orbitalView({ ...DEFAULT_STYLE, representation });
    await opening.open("OR");
    const scene = session.installed!;
    assert.equal(session.style.representation, "ballstick", representation);
    assert.equal(opening.loaded!.style, session.style, representation);
    // What was uploaded last is the molecule in ball & stick: the carbon a ball of 0.28 × 1.7 Å, the bond's stick
    // thinner than it (not the cartoon's licorice, whose atoms and sticks are one radius).
    const ballstick = build(scene, session.style);
    const last = uploads.at(-1)!;
    assert.deepEqual(last.atoms, ballstick.atoms, representation);
    assert.deepEqual(last.sticks, ballstick.sticks, representation);
    assert.ok(Math.abs(last.atoms[3] - 0.28 * 1.7) < 1e-6, `${representation}: ${last.atoms[3]}`);
    assert.notDeepEqual(last.atoms, build(scene, { ...session.style, representation: "licorice" }).atoms);
  }
});

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** A residue: its name, number, chain, category and atoms (name, element), placed along x. */
type ResidueRow = [resn: string, resi: number, chain: string, category: string, atoms: [string, number][]];

/** A scene of these residues, each atom 1.5 Å after the one before, the atoms of a residue bonded in a row. */
function sceneOf(rows: ResidueRow[]): Scene {
  const atoms = rows.flatMap(([, , , category, list], r) => list.map(([name, element]) => ({ name, element, category,
    residue: r })));
  const n = atoms.length;
  const table = (values: string[]) => [...new Set(values)];
  const atomTable = table(atoms.map((a) => a.name));
  const residueTable = table(rows.map((r) => r[0]));
  const chainTable = table(rows.map((r) => r[2]));
  const bonds = atoms.flatMap((a, i) => (i > 0 && atoms[i - 1].residue === a.residue ? [i - 1, i] : []));
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: bonds.length / 2, residues: rows.length,
      bounds: [[0, 0, 0], [1.5 * n, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((_, i) => [1.5 * i, 0, 0])),
    elements: new Uint8Array(atoms.map((a) => a.element)),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a.category))),
    radii: new Float32Array(n).fill(1.6),
    residueIndex: new Uint32Array(atoms.map((a) => a.residue)),
    bonds: new Uint32Array(bonds),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a.name))),
    residueNames: new Uint16Array(rows.map((r) => residueTable.indexOf(r[0]))),
    residueChains: new Uint16Array(rows.map((r) => chainTable.indexOf(r[2]))),
    residueNumbers: new Int32Array(rows.map((r) => r[1])),
  };
}

const BACKBONE: [string, number][] = [["N", 7], ["CA", 6], ["C", 6], ["O", 8]];
const NUCLEOTIDE: [string, number][] = [["P", 15], ["C4'", 6], ["N1", 7]];
const LIGAND: [string, number][] = [["C1", 6], ["C2", 6], ["N1", 7]];
/** A protein residue of chain `chain`, numbered `resi`. */
const aa = (resi: number, chain: string): ResidueRow => ["ALA", resi, chain, "protein", BACKBONE];
/** A ligand, a water and an ion, each in a chain of its own. */
const HETEROGENS: ResidueRow[] = [["UNL", 1, "L", "ligand", LIGAND], ["HOH", 2, "W", "water", [["O", 8]]],
  ["NA", 3, "I", "ion", [["NA", 11]]]];

test("a structure with one polymer chain opens as cartoon by secondary structure; ligands, water and ions count none", () => {
  for (const scene of [sceneOf([aa(1, "A"), aa(2, "A"), aa(3, "A")]),
    sceneOf([aa(1, "A"), aa(2, "A"), ...HETEROGENS])]) {
    assert.equal(polymerChains(scene), 1);
    const style = openingStyle(scene);
    assert.deepEqual(style, { ...DEFAULT_STYLE, color: "ss" });
    assert.equal(style.representation, "cartoon");
  }
  // A new object on every call; the default itself is never given away, nor changed.
  const scene = sceneOf([aa(1, "A")]);
  assert.notEqual(openingStyle(scene), openingStyle(scene));
  assert.notEqual(openingStyle(scene), DEFAULT_STYLE);
  assert.equal(DEFAULT_STYLE.color, "element");
});

test("a structure with several polymer chains opens as cartoon by chain", () => {
  const two = sceneOf([aa(1, "A"), aa(2, "A"), aa(1, "B"), aa(2, "B"), ...HETEROGENS]);
  assert.equal(polymerChains(two), 2);
  assert.deepEqual(openingStyle(two), { ...DEFAULT_STYLE, color: "chain" });
  const three = sceneOf([aa(1, "A"), aa(1, "B"), aa(1, "C")]);
  assert.equal(polymerChains(three), 3);
  assert.equal(openingStyle(three).color, "chain");
});

test("a nucleic chain with a protein one is two polymer chains: cartoon by chain; a nucleic chain alone by ss", () => {
  const both = sceneOf([["DA", 1, "N", "nucleic", NUCLEOTIDE], ["DT", 2, "N", "nucleic", NUCLEOTIDE], aa(1, "P")]);
  assert.equal(polymerChains(both), 2);
  assert.deepEqual(openingStyle(both), { ...DEFAULT_STYLE, color: "chain" });
  const alone = sceneOf([["DA", 1, "N", "nucleic", NUCLEOTIDE], ["DT", 2, "N", "nucleic", NUCLEOTIDE]]);
  assert.equal(polymerChains(alone), 1);
  assert.equal(openingStyle(alone).color, "ss");
});

test("a scene with no polymer opens as cartoon by ss, which colours it as the element scheme does", () => {
  const molecule = sceneOf(HETEROGENS);
  assert.equal(polymerChains(molecule), 0);
  const style = openingStyle(molecule);
  assert.deepEqual(style, { ...DEFAULT_STYLE, color: "ss" });
  assert.deepEqual(build(molecule, style).colors, build(molecule, { ...style, color: "element" }).colors);
});

test("a docking opens as any structure: cartoon by its receptor's chains, its pose drawn as licorice in its colours", () => {
  const pose = sceneOf([["UNL", 1, "", "ligand", LIGAND]]);
  for (const [receptor, color] of [[sceneOf([aa(1, "A"), aa(2, "A"), aa(3, "A")]), "ss"],
    [sceneOf([aa(1, "A"), aa(2, "A"), aa(1, "B"), aa(2, "B")]), "chain"]] as const) {
    const docking = combineScenes(receptor, pose);
    const style = openingStyle(docking);
    assert.deepEqual(style, { ...DEFAULT_STYLE, color }, color);
    assert.equal(style.representation, "cartoon"); // no longer licorice
    // The pose, off any ribbon, is drawn as licorice (its bonded atoms a stick's radius), its carbons the ligand's
    // green and its other atoms their element's, as under the element scheme.
    const built = build(docking, style), element = build(docking, { ...style, color: "element" });
    const licorice = build(docking, { ...style, representation: "licorice" });
    const n = receptor.header.atoms;
    for (let i = n; i < docking.header.atoms; i++) {
      assert.ok(Math.abs(built.atoms[i * 4 + 3] - 0.24) < 1e-6, `${color}: atom ${i} r ${built.atoms[i * 4 + 3]}`);
      assert.equal(built.atoms[i * 4 + 3], licorice.atoms[i * 4 + 3]);
      assert.equal(built.colors[i], element.colors[i], `${color}: atom ${i}`);
    }
  }
});

test("the view opens a structure and a docking in their opening style, and a scene reopened in its own", async (t) => {
  const one = sceneOf([aa(1, "A"), aa(2, "A"), ...HETEROGENS]);
  const two = sceneOf([aa(1, "A"), aa(2, "A"), aa(1, "B"), aa(2, "B")]);
  const pose = sceneOf([["UNL", 1, "", "ligand", LIGAND]]);
  const list = { name: "dock", count: 1, receptor: true, poses: [{ index: 0, title: "pose 1", score: -6 }] };
  const routes: Record<string, () => Response> = {
    "/api/scene/one": () => new Response(encodeScene(one)),
    "/api/scene/two": () => new Response(encodeScene(two)),
    "/api/scene/dock": () => new Response(encodeScene(two)), // the receptor: two chains
    "/api/poses/dock": () => new Response(JSON.stringify(list)),
    "/api/pose/dock/0": () => new Response(encodeScene(pose)),
  };
  serve(t, (path) => routes[path]?.() ?? new Response("", { status: 404 }));
  const { session, opening } = await orbitalView({ ...DEFAULT_STYLE, representation: "spacefill" },
    [{ name: "one", kind: "structure" }, { name: "two", kind: "structure" }, { name: "dock", kind: "poses" }]);
  await opening.open("two");
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, color: "chain" });
  await opening.open("one");
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, color: "ss" });
  // The docking: cartoon (no longer licorice), by its receptor's two chains; its pose's atoms are in the scene.
  await opening.open("dock");
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, color: "chain" });
  assert.equal(session.installed!.header.atoms, two.header.atoms + pose.header.atoms);
  assert.deepEqual(session.style, openingStyle(session.installed!));
  // Restyled, left and reopened, each scene gets back its own style, not its opening style.
  const own: Style = { ...DEFAULT_STYLE, representation: "licorice", color: "element" };
  session.setStyle({ ...own });
  await opening.open("two");
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, color: "chain" });
  session.setStyle({ ...DEFAULT_STYLE, representation: "ballstick" });
  await opening.open("dock");
  assert.deepEqual(session.style, own);
  await opening.open("two");
  assert.deepEqual(session.style, { ...DEFAULT_STYLE, representation: "ballstick" });
});

test("a docking whose pose list is refused before its scene arrives says why, and the scene there was stays", async (t) => {
  let arrive = (): void => undefined;
  const late = new Promise<void>((resolve) => { arrive = resolve; });
  const refusals = [new Response('{"error": "dock: not whole"}', { status: 422 }), new Response("", { status: 500 })];
  serve(t, (path) => (path === "/api/poses/dock" ? refusals.shift()! : path === "/api/scene/dock"
    ? late.then(() => new Response(encodeScene(sceneOf([aa(1, "A")])))) : new Response(JSON.stringify(ORBITAL))));
  const { session, opening, uploads } = await orbitalView({ ...DEFAULT_STYLE }, [{ name: "OR", kind: "orbital" }, { name: "dock", kind: "poses" }]);
  await opening.open("OR");
  const { installed } = session, { loaded } = opening, { length } = uploads;
  for (const message of ["dock: not whole", "/api/poses/dock: 500"]) await assert.rejects(opening.open("dock"), { message });
  arrive();
  await pause();
  assert.deepEqual([session.installed === installed, opening.loaded === loaded, uploads.length], [true, true, length]);
});

test("an orbital's molecule is shown with balls and sticks under cartoon, as under spacefill", () => {
  const cartoon: Style = { ...DEFAULT_STYLE, color: "category", showHydrogens: false };
  assert.deepEqual(orbitalStyle(cartoon), { ...cartoon, representation: "ballstick" });
  assert.equal(orbitalStyle(DEFAULT_STYLE).representation, "ballstick");
  const spacefill: Style = { ...DEFAULT_STYLE, representation: "spacefill" };
  assert.deepEqual(orbitalStyle(spacefill), { ...spacefill, representation: "ballstick" });
  // Licorice and ball & stick are shown as they are: the very style given.
  for (const representation of ["licorice", "ballstick"] as const) {
    const style: Style = { ...DEFAULT_STYLE, representation };
    assert.equal(orbitalStyle(style), style);
  }
});
