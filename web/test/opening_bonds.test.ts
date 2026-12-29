// The bonds of a calculation of several geometries as it plays (app/opening.ts): their lists are read when they are others,
// or as a word is said or the pairs of metals are chosen, not at each frame nor each time the panel asks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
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

/** A carbon, a hydrogen and two irons farther apart at each of four geometries; the bond is half broken from the third. */
const PLACES = [2.5, 2.75, 3, 3.25].map((apart) => [0, 0, 0, 1, 0, 0, 0, 9, 0, apart, 9, 0]);

/** The calculation open, without orbitals nor GPU, its lists counting in `reads` the pairs read from them. `show(k)` shows
 * frame k as the render loop does; `told()`: how many bonds are drawn, whole and dashed, how many changed by hand, and how
 * far apart the metals are. */
async function view(t: TestContext) {
  const globals: Record<string, unknown> = { location: { hash: "" }, ...Object.fromEntries(
    ["GPUBufferUsage", "GPUShaderStage", "GPUMapMode"].map((name) => [name, new Proxy({}, { get: () => 0 })])) };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  const counts = { reads: 0 };
  const counted = (...pairs: number[]) => new Proxy(pairs, { get: (target, key) => {
    if (typeof key === "string" && /^\d+$/.test(key)) counts.reads++;
    return Reflect.get(target, key);
  } });
  const whole = { bonds: counted(0, 1), metal_metal: counted(2, 3) };
  const half = { bonds: counted(), metal_metal: counted(2, 3), partial: counted(0, 1) };
  const scene = { title: "", steps: { energies: [-1, -2, -3, -4], bonds: [[0, whole], [2, half]] },
    atoms: { positions: PLACES[0], elements: [6, 1, 26, 26], radii: [1.7, 1.1, 2, 2], names: ["C1", "H2", "Fe3", "Fe4"],
      ...whole } };
  t.mock.method(globalThis, "fetch", async (path: string) => (path.startsWith("/api/frames/")
    ? new Response(Float32Array.from(PLACES.flat()).buffer, { headers: { "X-Vitrall-Frames": "4" } })
    : { ok: true, json: async () => scene }));
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined, element = () => ({ textContent: "", hidden: true, value: "" }) as unknown;
  const renderer = new Proxy({ device: { queue: { onSubmittedWorkDone: async () => undefined } }, lobes: [] },
    { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const playback = new Playback({ showPositions: none, fps: () => 1000, capturing: () => null,
    error: (e) => { throw e; } });
  const drawn = { again: 0 };
  const opening = createOpening({ renderer, camera: new Camera(), session, aspect: () => 1, resetDrawn: none,
    restyle: () => { drawn.again++; }, redraws: () => drawn.again, framedBounds: (_scene, _style, _rules, bounds) => bounds,
    stage: new Stage({ redraw: none }), playback, parts: () => [],
    poses: { drop: none, order: "file", open: none, frame: none } as unknown as Poses,
    status: element() as HTMLElement, scenes: [{ name: "path", kind: "orbital" }],
    orbitalPanel: element() as HTMLElement, orbitalSelect: element() as HTMLSelectElement,
    isoInput: element() as HTMLInputElement, syncButtons: none, note: none });
  playback.on("frame", () => { void opening.followFrame(); });
  await opening.open("path");
  const show = async (k: number): Promise<void> => {
    playback.seekTo(k).catch(() => undefined);
    for (let i = 0; i < 1000; i++) {
      const frame = playback.takeStaged();
      if (frame) return frame.drawn();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error("no frame was staged");
  };
  const told = () => {
    const { drawn: whole, partial, byHand, pairs } = opening.bonds!;
    return [whole, partial, byHand, pairs?.shortest ?? null];
  };
  return { opening, counts, drawn, show, told };
}

test("frame after frame with the same lists they are not read again, and the metals are measured at each", async (t) => {
  const { opening, counts, drawn, show, told } = await view(t);
  assert.deepEqual(told(), [1, 0, 0, 2.5]);
  opening.changeBond(0, 1, "none");
  assert.ok(counts.reads > 0);
  counts.reads = 0;
  for (const [k, apart] of [[1, 2.75], [0, 2.5], [1, 2.75]]) {
    await show(k);
    for (let asked = 0; asked < 3; asked++) assert.deepEqual(told(), [0, 0, 1, apart]);
  }
  assert.deepEqual([counts.reads, drawn.again], [0, 1]);
  await show(2); // other lists
  assert.ok(counts.reads > 0);
  counts.reads = 0;
  await show(3);
  assert.deepEqual([told(), counts.reads, drawn.again], [[0, 0, 1, 3.25], 0, 2]);
});

test("undo's parts are the metals' switch and the words, others only where a line changes them; put back, they are drawn", async (t) => {
  const { opening, drawn, told } = await view(t);
  const [pairs, words] = opening.bondParts;
  const none = words.now();
  assert.deepEqual([pairs.now(), none?.size], [false, 0]);
  opening.changeBond(0, 2, "none"); // not joined
  opening.chooseMetalMetal(false);
  opening.resetBonds();
  assert.ok(words.now() === none && drawn.again === 0);
  assert.deepEqual(opening.bondLines(), []);
  opening.changeBond(1, 0, "none");
  const broken = words.now();
  assert.ok(broken !== none && words.now() === broken);
  opening.changeBond(0, 1, "none"); // said again
  assert.equal(words.now(), broken);
  opening.chooseMetalMetal(true);
  assert.deepEqual([pairs.now(), told()], [true, [1, 0, 1, 2.5]]);
  assert.deepEqual(opening.bondLines(), ["bonds metal-metal on", "unbond index 0, index 1"]);
  pairs.put(false);
  assert.deepEqual([opening.metalMetal, told()], [false, [0, 0, 1, 2.5]]);
  words.put(none);
  assert.ok(words.now() === none);
  assert.deepEqual(told(), [1, 0, 0, 2.5]);
  words.put(broken);
  assert.deepEqual([told(), opening.bondLines()], [[0, 0, 1, 2.5], ["unbond index 0, index 1"]]);
  words.put(null); // what they are without a calculation
  pairs.put(null);
  assert.deepEqual([opening.metalMetal, told()], [false, [0, 0, 1, 2.5]]);
});

test("the metals' switch leaves the words the very ones, unless it makes one say nothing more", async (t) => {
  const { opening, drawn } = await view(t), [pairs, words] = opening.bondParts;
  for (const word of [null, "none"] as const) { // without words, and with one that the switch does not touch
    if (word) opening.changeBond(0, 1, word);
    const held = words.now(), { again } = drawn;
    opening.chooseMetalMetal(true);
    assert.equal(words.now(), held);
    pairs.put(false);
    assert.equal(words.now(), held);
    assert.equal(drawn.again, again + 2); // once for each change of the switch
  }
  opening.changeBond(2, 3, "whole");
  const joined = words.now();
  opening.chooseMetalMetal(true); // it says so of them without a word
  assert.deepEqual([joined?.size, words.now()?.size], [2, 1]);
});

test("with other lists, another word or the metals chosen, what is said is right at once", async (t) => {
  const { opening, show, told } = await view(t);
  opening.changeBond(0, 1, "partial");
  assert.deepEqual(told(), [0, 1, 1, 2.5]);
  await show(2); // where the core says the same
  assert.deepEqual(told(), [0, 1, 0, 3]);
  await show(1);
  assert.deepEqual(told(), [0, 1, 1, 2.75]);
  opening.chooseMetalMetal(true);
  assert.deepEqual(told(), [1, 1, 1, 2.75]);
  opening.changeBond(2, 3, "none");
  assert.deepEqual(told(), [0, 1, 2, null]);
  await show(3);
  assert.deepEqual(told(), [0, 1, 1, null]);
  opening.chooseMetalMetal(false); // it says so of the metals without a word
  assert.deepEqual(told(), [0, 1, 0, 3.25]);
  await show(0);
  assert.deepEqual(told(), [0, 1, 1, 2.5]);
  opening.resetBonds();
  assert.deepEqual(told(), [1, 0, 0, 2.5]);
});
