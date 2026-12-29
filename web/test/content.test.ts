// Calculations of several geometries in the view (app/content.ts, app/opening.ts): without orbitals, geometries alone,
// and with them, the bonds drawn those of the geometry shown; and the lobes' colours, of the orbital drawn.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { LOBE_LOOK, type LobePair, rgbOf } from "../src/core/lobes.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { Camera } from "../src/core/camera.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { captionText } from "../src/session/bond_commands.ts";
import { Playback } from "../src/session/playback.ts";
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

/** The positions of a hydrogen at x between a carbon and a nitrogen, and of two irons `apart`. */
const place = (x: number, apart: number) => [0, 0, 0, x, 0, 0, 3, 0, 0, 0, 9, 0, apart, 9, 0];
/** Five geometries, and what is drawn at each: the bonds change at the third and the fourth, where the irons part. */
const PLACES = [place(1, 2.5), place(1.125, 2.75), place(1.375, 3), place(2, 4), place(2.0625, 4.5)];
const BONDED = { bonds: [0, 1], metal_metal: [3, 4] };
const HALF = { bonds: [], metal_metal: [3, 4], partial: [0, 1] };
const GIVEN = { bonds: [1, 2] };
const LISTS = [BONDED, BONDED, HALF, GIVEN, GIVEN];
const ENERGIES = [-1, null, -3, -4, -5];

const atoms = (k: number) => ({ positions: PLACES[k], elements: [6, 1, 7, 26, 26], radii: [1.7, 1.1, 1.55, 2, 2],
  names: ["C1", "H2", "N3", "Fe4", "Fe5"], ...LISTS[k] });
const steps = { energies: ENERGIES, bonds: [[0, BONDED], [2, HALF], [3, GIVEN]] };
const SCENES: Record<string, object> = {
  path: { title: "", atoms: atoms(0), steps },
  ...Object.fromEntries([2, 4].map((opens) => [`output${opens}`, { title: "", atoms: atoms(opens), steps: { ...steps, opens } }])),
  opt: { title: "opt", atoms: atoms(4), steps, grid: { origin: [0, 0, 0], spacing: 0.5, shape: [2, 2, 2] },
    orbitals: [["HOMO", 2], ["LUMO", 0]].map(([label, occupation], index) =>
      ({ label, index, energy: index - 0.5, occupation, terms: [0, 0, 0, 0, 0, 0, 1, 1] })),
    electrons: { alpha: 1, beta: 1 } },
  ...Object.fromEntries(LISTS.map((_, k) => [`alone${k}`, { title: "", atoms: atoms(k) }])),
};

/** The view's opening over its atoms as drawn, with no GPU, on a server with SCENES: every upload of atoms recorded, and
 * the lobes drawn counted, each with its colour and opacity as last painted. `show(k)` shows frame k as the render loop does, and gives what followFrame did. */
async function view(t: TestContext) {
  const globals: Record<string, unknown> = {
    location: { hash: "" }, Option: function Option(text: string, value: string) { return { text, value }; },
    ...Object.fromEntries(["GPUBufferUsage", "GPUShaderStage", "GPUMapMode"].map((name) =>
      [name, new Proxy({}, { get: () => 0 })])),
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  t.mock.method(globalThis, "fetch", async (path: string) => (path.startsWith("/api/frames/")
    ? new Response(Float32Array.from(PLACES.flat()).buffer, { headers: { "X-Vitrall-Frames": String(PLACES.length) } })
    : new Response(JSON.stringify(SCENES[path.slice("/api/scene/".length)]))));
  const { createAtoms } = await import("../src/app/atoms.ts");
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined;
  const device = {
    queue: { writeBuffer: none, submit: none, onSubmittedWorkDone: async () => undefined },
    createBuffer: ({ size }: { size: number }) => ({ size, mapAsync: async () => undefined,
      getMappedRange: () => new ArrayBuffer(size), unmap: none, destroy: none }),
  };
  /** `added` is called as each lobe is. */
  const lobes = { drawn: 0, everDrawn: 0, added: none as () => void,
    reps: [] as { painted: unknown[]; paint(...as: unknown[]): void }[] };
  const uploads: { atoms: Float32Array; colors: Uint32Array; sticks: Float32Array; bonds: number[]; partial: number[];
    asked: number[]; glass: number[] | null }[] = [];
  const renderer = new Proxy({
    device: new Proxy(device, { get: (target, key) => Reflect.get(target, key) ?? (() => inert()) }),
    setAtoms: (atoms: Float32Array, colors: Uint32Array, bonds: Uint32Array, sticks: Float32Array, _opacities: unknown,
               partial?: Uint32Array | null, asked?: Uint32Array | null, glass?: Uint8Array | null) => {
      uploads.push({ atoms, colors, sticks, bonds: [...bonds], partial: [...partial ?? []], asked: [...asked ?? []],
        glass: glass ? [...glass] : null });
    },
    addMesh: (_vertices: unknown, _indices: unknown, _drawArgs: unknown, ...painted: unknown[]) => {
      lobes.drawn++;
      lobes.everDrawn++;
      lobes.reps.push({ painted, paint(...as) { this.painted = as; } });
      lobes.added();
    },
    removeMeshes: () => {
      lobes.drawn = 0;
      lobes.reps.length = 0;
    },
    lobes: lobes.reps,
  }, { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const camera = new Camera(), session = new Session({ ...DEFAULT_STYLE }, "studio"), stage = new Stage({ redraw: none });
  const drawn = createAtoms({ renderer, camera, session, aspect: () => 1, poseBrowser: () => null,
    loaded: () => null });
  const playback = new Playback({ showPositions: none, fps: () => 1000, capturing: () => null,
    error: (e) => { throw e; } });
  const element = () => ({ textContent: "", hidden: true, value: "", replaceChildren: none }) as unknown;
  const status = element() as HTMLElement, orbitalPanel = element() as HTMLElement, notes: string[] = [];
  const opening = createOpening({ renderer: drawn.renderer, camera, session, aspect: () => 1,
    resetDrawn: () => drawn.resetDrawn(), restyle: (s) => drawn.restyle(s), redraws: () => drawn.redraws,
    framedBounds: (scene, s, rules, bounds) => drawn.framedBounds(scene, s, rules, bounds), stage, playback,
    poses: { drop: none, order: "file", open: none, frame: none } as unknown as Poses, status,
    scenes: Object.keys(SCENES).map((name) => ({ name, kind: "orbital" })), orbitalPanel,
    orbitalSelect: element() as HTMLSelectElement, isoInput: element() as HTMLInputElement, syncButtons: none,
    parts: () => [], note: (text) => { notes.push(text); } });
  let back: Promise<void> | null = null;
  playback.on("frame", () => { back = opening.followFrame(); });
  const show = async (k: number): Promise<Promise<void>[]> => {
    playback.seekTo(k).catch(() => undefined);
    for (let i = 0; i < 1000; i++) {
      const frame = playback.takeStaged();
      if (frame) {
        frame.drawn();
        return back ? [back] : [];
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error("no frame was staged");
  };
  /** What `bonds` says: how many are drawn whole and dashed, changed by hand, and how far apart the metals are. */
  const told = () => {
    const { drawn, partial, byHand, pairs } = opening.bonds!;
    return [drawn, partial, byHand, pairs?.shortest ?? null];
  };
  return { opening, playback, session, camera, uploads, lobes, notes, status, orbitalPanel, show, told };
}

test("geometries alone open at the first, with nothing evaluated, and no frame speaks of orbitals", async (t) => {
  const { opening, playback, lobes, notes, status, orbitalPanel, show, told, session } = await view(t);
  await opening.open("path");
  const { loaded } = opening, open = playback.trajectory!;
  assert.deepEqual([loaded!.orbital, loaded!.steps!.energies, loaded!.reach], [undefined, ENERGIES, 0]);
  assert.deepEqual([open.shown, open.requested, open.stream.frames, open.energies], [0, 0, 5, ENERGIES]);
  assert.deepEqual([...session.installed!.positions], PLACES[0]);
  assert.deepEqual([opening.withoutOrbitals, opening.lobesDrawn, orbitalPanel.hidden], [true, false, true]);
  assert.equal(status.textContent, "path · 5 atoms");
  assert.deepEqual(notes, ["1 Fe-Fe contact not drawn (2.50 Å) · bonds metal-metal on"]);
  for (const k of [4, 2, 0]) {
    assert.deepEqual(await show(k), []);
    assert.deepEqual([opening.orbitalFrame, status.textContent], [null, "path · 5 atoms"]);
  }
  await opening.refreshOrbital(); // nothing to draw
  assert.equal(lobes.everDrawn, 0);
  assert.deepEqual(told(), [1, 0, 0, 2.5]);
});

test("geometries alone open at the one their scene says, an output of Gaussian at the last, with its bonds", async (t) => {
  for (const [opens, bonds, partial, said] of [[4, [1, 2], [], [1, 0, 0, null]], [2, [], [0, 1], [0, 1, 0, 3]]] as const) {
    const { opening, playback, uploads, lobes, show, told, session } = await view(t);
    await opening.open(`output${opens}`);
    const open = playback.trajectory!;
    assert.deepEqual([open.shown, open.requested, open.stream.frames, open.energies], [opens, opens, 5, ENERGIES]);
    assert.deepEqual([...session.installed!.positions], PLACES[opens]);
    assert.deepEqual([uploads.at(-1)!.bonds, uploads.at(-1)!.partial, told()], [bonds, partial, said]);
    await show(0);
    assert.deepEqual([uploads.at(-1)!.bonds, uploads.at(-1)!.partial, told()], [[0, 1], [], [1, 0, 0, 2.5]]);
    await show(opens);
    assert.deepEqual([uploads.at(-1)!.bonds, uploads.at(-1)!.partial, told()], [bonds, partial, said]);
    assert.deepEqual([opening.withoutOrbitals, opening.orbitalFrame, lobes.everDrawn], [true, null, 0]);
  }
});

test("one geometry alone opens no playback; the lobes of the scene before go with it", async (t) => {
  const { opening, playback, lobes, told } = await view(t);
  await opening.open("opt");
  assert.deepEqual([lobes.drawn, opening.withoutOrbitals, opening.lobesDrawn], [2, false, true]);
  await opening.open("alone2");
  assert.deepEqual([lobes.drawn, opening.withoutOrbitals, opening.lobesDrawn], [0, true, false]);
  assert.deepEqual([playback.trajectory, opening.loaded!.orbital, opening.loaded!.steps], [null, undefined, undefined]);
  assert.deepEqual(told(), [0, 1, 0, 3]);
});

test("each frame is drawn as its geometry alone is, uploaded again only when the bonds are others", async (t) => {
  for (const metals of [false, true]) {
    const alone = [], among = [];
    const one = await view(t);
    one.opening.chooseMetalMetal(metals);
    for (const k of LISTS.keys()) {
      await one.opening.open(`alone${k}`);
      alone.push([one.uploads.at(-1), one.told(), captionText(one.opening)]);
    }
    const { opening, uploads, show, told, session, camera } = await view(t);
    opening.chooseMetalMetal(metals);
    await opening.open("path");
    for (const [k, again] of [[1, 0], [2, 1], [3, 1], [4, 0], [0, 1], [2, 1], [4, 1], [3, 0], [1, 1]]) {
      const { length } = uploads, { version } = camera;
      await show(k);
      assert.equal(uploads.length, length + again, `frame ${k}`);
      assert.equal(camera.version > version, again === 1);
      if (!again) continue;
      among.push(k);
      assert.deepEqual([uploads.at(-1), told(), captionText(opening)], alone[k], `frame ${k}, metals ${metals}`);
      assert.deepEqual([...session.installed!.positions], PLACES[k]);
    }
    assert.equal(among.length, 6);
    // Within the same bonds the metals are still measured at the frame shown.
    await show(0);
    assert.equal(told()[3], 2.5);
  }
});

test("the pairs of metals chosen where there are none are drawn where there are", async (t) => {
  const { opening, uploads, show } = await view(t);
  await opening.open("path");
  await show(4);
  const { length } = uploads;
  opening.chooseMetalMetal(true);
  assert.deepEqual([uploads.length, opening.bonds!.pairs], [length, null]);
  await show(0);
  assert.deepEqual([uploads.at(-1)!.bonds, opening.bonds!.drawn], [[0, 1, 3, 4], 2]);
});

test("a calculation's metals are bonded by rods of glass: their pairs as drawn, and a bond put by hand, not a dashed one", async (t) => {
  const { opening, uploads } = await view(t), drawn = () => [uploads.at(-1)!.bonds, uploads.at(-1)!.glass];
  opening.chooseMetalMetal(true);
  await opening.open("path");
  assert.deepEqual(drawn(), [[0, 1, 3, 4], [0, 1]]); // as it opens
  opening.chooseMetalMetal(false);
  assert.deepEqual(drawn(), [[0, 1], null]);
  opening.changeBond(3, 2, "whole");
  assert.deepEqual([drawn()[1], uploads.at(-1)!.asked], [[0, 1], [2, 3]]);
  opening.changeBond(3, 2, "partial");
  assert.deepEqual([...drawn(), uploads.at(-1)!.partial], [[0, 1], null, [2, 3]]);
});

test("a word on a bond holds in every frame, counted where it changes something, until it is forgotten", async (t) => {
  const { opening, uploads, show, told } = await view(t);
  await opening.open("path");
  const drawn = () => [uploads.at(-1)!.bonds, uploads.at(-1)!.partial, uploads.at(-1)!.asked];
  opening.changeBond(1, 0, "whole"); // drawn already here
  opening.changeBond(1, 2, "none"); // nothing to take until the fourth
  assert.deepEqual([drawn(), told()], [[[0, 1], [], []], [1, 0, 0, 2.5]]);
  await show(2);
  assert.deepEqual([drawn(), told()], [[[0, 1], [], [0, 1]], [1, 0, 1, 3]]);
  await show(4);
  assert.deepEqual([drawn(), told()], [[[0, 1], [], [0, 1]], [1, 0, 2, null]]);
  await show(0);
  assert.deepEqual([drawn(), told()], [[[0, 1], [], []], [1, 0, 0, 2.5]]);
  opening.resetBonds(); // there are words still, though they change nothing here
  await show(4);
  assert.deepEqual([drawn(), told()], [[[1, 2], [], []], [1, 0, 0, null]]);
  // One that changes nothing in any geometry is not held.
  opening.changeBond(0, 2, "none");
  const { length } = uploads;
  opening.resetBonds();
  assert.equal(uploads.length, length);
});

test("an optimization with its orbitals opens at the last, and its other frames have their own bonds, without lobes", async (t) => {
  const { opening, playback, uploads, lobes, status, orbitalPanel, show, told } = await view(t);
  await opening.open("opt");
  assert.deepEqual([playback.trajectory!.shown, uploads.at(-1)!.bonds, told()], [4, [1, 2], [1, 0, 0, null]]);
  assert.deepEqual([orbitalPanel.hidden, opening.loaded!.steps!.energies], [false, ENERGIES]);
  const { length } = uploads;
  await show(3);
  assert.deepEqual([uploads.length, lobes.drawn, opening.orbitalFrame], [length, 0, 5]);
  assert.equal(status.textContent, "the orbitals are those of frame 5, the last");
  await show(2);
  assert.deepEqual([uploads.at(-1)!.bonds, uploads.at(-1)!.partial, told()], [[], [0, 1], [0, 1, 0, 3]]);
  await Promise.all(await show(4));
  assert.deepEqual([uploads.at(-1)!.bonds, uploads.at(-1)!.partial, lobes.drawn], [[1, 2], [], 2]);
});

const RED_BLUE = { positive: "#ff0000", negative: "#0000ff" }, LIME_PINK = { positive: "#00ff00", negative: "#ff00ff" };
/** The two lobes of an orbital painted in a pair, at an opacity. */
const inPair = ({ positive, negative }: LobePair, opacity = 1) => [[rgbOf(positive), opacity], [rgbOf(negative), opacity]];

test("the lobes have the pair of the orbital drawn, not of the one chosen meanwhile, and the other kind's change draws nothing", async (t) => {
  const { opening, lobes, camera } = await view(t), painted = () => lobes.reps.map((rep) => rep.painted);
  await opening.open("opt");
  assert.deepEqual(painted(), inPair(LOBE_LOOK.occupied));
  opening.chooseOrbital(1); // held: the HOMO is still the one drawn
  let { version } = camera;
  opening.chooseLobes({ ...opening.lobes, empty: LIME_PINK });
  assert.deepEqual([painted(), opening.lobeChanges, camera.version], [inPair(LOBE_LOOK.occupied), 0, version]);
  opening.chooseLobes({ ...opening.lobes, occupied: RED_BLUE });
  assert.deepEqual([painted(), opening.lobeChanges, lobes.everDrawn], [inPair(RED_BLUE), 1, 2]);
  assert.ok(camera.version > version);
  await opening.refreshOrbital();
  assert.deepEqual(painted(), inPair(LIME_PINK)); // the LUMO, in the pair held
  opening.chooseOrbital(0);
  ({ version } = camera);
  opening.chooseLobes({ ...opening.lobes, occupied: LOBE_LOOK.occupied });
  assert.deepEqual([painted(), opening.lobeChanges, camera.version], [inPair(LIME_PINK), 1, version]);
  opening.chooseLobes({ ...opening.lobes, empty: RED_BLUE, opacity: 0.5 });
  assert.deepEqual([painted(), opening.lobeChanges, lobes.everDrawn], [inPair(RED_BLUE, 0.5), 2, 4]);
  await opening.refreshOrbital();
  assert.deepEqual(painted(), inPair(LOBE_LOOK.occupied, 0.5));
});

test("a look chosen as a scene's lobes are added, before it is the one loaded, is the one they have", async (t) => {
  const { opening, lobes } = await view(t);
  lobes.added = () => queueMicrotask(() => {
    assert.equal(opening.loaded, null);
    opening.chooseLobes({ ...LOBE_LOOK, occupied: RED_BLUE });
  });
  await opening.open("opt");
  assert.deepEqual(lobes.reps.map((rep) => rep.painted), inPair(RED_BLUE));
});

test("a scene the server cannot build is refused with what the server says, or with its status", async (t) => {
  for (const name of ["location", "GPUBufferUsage", "GPUShaderStage", "GPUMapMode"]) {
    const value = name === "location" ? { hash: "" } : new Proxy({}, { get: () => 0 });
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => { Reflect.deleteProperty(globalThis, name); });
  }
  let body = '{"error": "path: geometry 1 is not whole"}';
  t.mock.method(globalThis, "fetch", async () => new Response(body, { status: 422 }));
  const { fetchScene, loadOrbital, loadStructure } = await import("../src/app/content.ts");
  const renderer = {} as Renderer, camera = new Camera(); // neither is touched
  const loads = [() => loadStructure(renderer, camera, "path", DEFAULT_STYLE), () => fetchScene("/api/scene/path"),
    () => loadOrbital(renderer, camera, "path", DEFAULT_STYLE)];
  for (const load of loads) await assert.rejects(load, { message: "path: geometry 1 is not whole" });
  body = "";
  for (const [k, what] of ["scene path", "/api/scene/path", "orbital path"].entries()) {
    await assert.rejects(loads[k], { message: `${what}: 422` });
  }
});
