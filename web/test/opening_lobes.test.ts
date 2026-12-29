// A look of the lobes chosen while a scene is being installed (app/opening.ts's chooseLobes): the lobes there may already
// be the next orbital's, of the other kind, and they are never painted in the pair of the one before.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { LOBE_LOOK, type LobePair, rgbOf } from "../src/core/lobes.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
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

/** A molecule with one orbital of this occupation. */
const orbital = (occupation: number) => ({
  title: "", grid: { origin: [0, 0, 0], spacing: 0.5, shape: [2, 2, 2] },
  orbitals: [{ label: "one", index: 0, energy: -0.5, occupation, terms: [0, 0, 0, 0, 0, 0, 1, 1] }],
  electrons: { alpha: 1, beta: 1 },
  atoms: { positions: [0, 0, 0, 1.2, 0, 0], elements: [6, 8], bonds: [0, 1], radii: [1.7, 1.52], names: ["C1", "O1"] },
});

/** The view's opening with no GPU, on a server with `full`, whose orbital is occupied, and `none`, whose orbital is empty.
 * `lobes.reps`: those drawn, each as last painted; `lobes.paints`: every paint of them since they were added; `lobes.added`
 * is called as each is. */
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
  t.mock.method(globalThis, "fetch", async (path: string) =>
    new Response(JSON.stringify(orbital(path.endsWith("/full") ? 2 : 0))));
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined, element = () => ({ textContent: "", hidden: true, value: "", replaceChildren: none }) as unknown;
  const device = {
    queue: { writeBuffer: none, submit: none, onSubmittedWorkDone: async () => undefined },
    createBuffer: ({ size }: { size: number }) => ({ size, mapAsync: async () => undefined,
      getMappedRange: () => new ArrayBuffer(size), unmap: none, destroy: none }),
  };
  const lobes = { added: none as () => void, paints: [] as unknown[][],
    reps: [] as { painted: unknown[]; paint(...as: unknown[]): void }[] };
  const renderer = new Proxy({
    device: new Proxy(device, { get: (target, key) => Reflect.get(target, key) ?? (() => inert()) }),
    addMesh: (_vertices: unknown, _indices: unknown, _drawArgs: unknown, ...painted: unknown[]) => {
      lobes.reps.push({ painted, paint(...as) { lobes.paints.push(this.painted = as); } });
      lobes.added();
    },
    removeMeshes: () => { lobes.reps.length = lobes.paints.length = 0; },
    lobes: lobes.reps,
  }, { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const camera = new Camera(), stage = new Stage({ redraw: none });
  const opening = createOpening({ renderer, camera, session: new Session({ ...DEFAULT_STYLE }, "studio"), aspect: () => 1,
    parts: () => [], resetDrawn: none, restyle: none, redraws: () => 0, framedBounds: (_scene, _style, _rules, bounds) => bounds, stage,
    playback: { setPlaying: none, close: none } as unknown as Playback,
    poses: { drop: none, order: "file", open: none, frame: none } as unknown as Poses, status: element() as HTMLElement,
    scenes: ["full", "none"].map((name) => ({ name, kind: "orbital" })), orbitalPanel: element() as HTMLElement,
    orbitalSelect: element() as HTMLSelectElement, isoInput: element() as HTMLInputElement, syncButtons: none, note: none });
  return { opening, stage, camera, lobes, painted: () => lobes.reps.map((rep) => rep.painted) };
}

const RED_BLUE = { positive: "#ff0000", negative: "#0000ff" }, LIME_PINK = { positive: "#00ff00", negative: "#ff00ff" };
/** The two lobes of an orbital painted in a pair. */
const inPair = ({ positive, negative }: LobePair) => [[rgbOf(positive), 1], [rgbOf(negative), 1]];

test("a look chosen while a scene is being installed is held, and painted on its lobes in the pair of their own kind", async (t) => {
  const { opening, stage, camera, lobes, painted } = await view(t);
  await opening.open("full");
  const before = opening.loaded, look = { ...LOBE_LOOK, occupied: RED_BLUE, empty: LIME_PINK };
  assert.deepEqual(painted(), inPair(LOBE_LOOK.occupied));
  let chosen = 0;
  lobes.added = () => {
    if (lobes.reps.length < 2) return;
    queueMicrotask(() => { // both lobes of `none` are there, and the scene loaded is still `full`
      chosen++;
      assert.deepEqual([stage.installing, opening.loaded === before], [true, true]);
      const { version } = camera;
      opening.chooseLobes(look);
      assert.deepEqual([opening.lobes, lobes.paints, painted()], [look, [], inPair(LOBE_LOOK.empty)]);
      assert.deepEqual([opening.lobeChanges, camera.version], [0, version]);
    });
  };
  await opening.open("none");
  assert.equal(chosen, 1);
  assert.deepEqual([painted(), lobes.paints, opening.lobeChanges], [inPair(LIME_PINK), inPair(LIME_PINK), 0]);
  // Once it is installed, a look is drawn at once again.
  const { version } = camera;
  opening.chooseLobes({ ...look, empty: RED_BLUE });
  assert.deepEqual([painted(), opening.lobeChanges, camera.version], [inPair(RED_BLUE), 1, version + 1]);
});
