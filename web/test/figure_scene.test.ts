// `png` on a scene without frames nor poses (app/opening.ts's figure, over the real openings and stage): the figure is of
// the scene shown as it was asked for, or nothing is saved.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import type { OpeningHost } from "../src/app/opening.ts";
import { Camera } from "../src/core/camera.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { type CommandResult, Commands } from "../src/session/commands.ts";
import { captureFigure, OrbitalRefreshes, registerFigureCommands, VIEW_CHANGED } from "../src/session/figure_commands.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";

// The opening imports the orbital's shader text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

/** A geometry alone, as the server sends it: a carbon. */
const MOLECULE = { title: "", atoms: { positions: [0, 0, 0], elements: [6], bonds: [], radii: [1.7], names: ["C1"] } };

/** Until all that can go on has. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** A promise that ends when it is told to. */
function held(): { ended: Promise<void>; end: () => void } {
  let end: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => { end = resolve; });
  return { ended, end };
}

/** The scenes `one`, open and drawn, and `two`. `follow` has interactions to come until what it returns is called, `slow`
 * the renders last so; `shots`, the scene each figure rendered was of. */
async function view(t: TestContext) {
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "location"); });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(MOLECULE)));
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined;
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), stage = new Stage({ redraw: none }), commands = new Commands();
  const renderer = { setAtoms: none, removeMeshes: none, device: { queue: { onSubmittedWorkDone: async () => undefined } } };
  const opening = createOpening({ renderer, camera: new Camera(), aspect: () => 1, session, stage, parts: () => [],
    playback: { trajectory: null, setPlaying: none }, poses: { browser: null, drop: none }, resetDrawn: none, restyle: none,
    redraws: () => 0, status: {}, scenes: ["one", "two"].map((name) => ({ name, kind: "orbital" })), orbitalPanel: {},
    orbitalSelect: {}, isoInput: {}, syncButtons: none, note: none } as unknown as OpeningHost);
  const shots: string[] = [], refreshes = new OrbitalRefreshes();
  let coming: Promise<void> | null = null, rendered: Promise<void> = Promise.resolve();
  const interactions = { get pending() { return coming !== null; }, settled: async () => { await coming; } };
  registerFigureCommands(commands, { aspect: () => 1, post: async () => ({ saved: "/r/fig.png" }),
    capture: (width, height, samples) => opening.figure((still) => captureFigure({ stage, refreshes, interactions, still,
      redraws: () => 0, render: () => {
        shots.push(session.objects[0].name);
        return stage.capture(rendered.then(() => new Blob(["png"])));
      } }, width, height, samples)) });
  const png = (): Promise<CommandResult> => {
    const result = commands.dispatch("png fig", "console");
    assert.ok(result?.ok && result.later);
    return result.later;
  };
  const open = async (name: string): Promise<void> => {
    await opening.open(name);
    stage.present(); // drawn, as the render loop does
  };
  const follow = (): (() => void) => {
    const { ended, end } = held();
    coming = ended;
    return () => {
      coming = null;
      end();
    };
  };
  const slow = (): (() => void) => {
    const { ended, end } = held();
    rendered = ended;
    return end;
  };
  await open("one");
  return { opening, session, stage, shots, png, open, follow, slow };
}

const SAVED = { ok: true, text: "png fig.png · 1600×900 · saved /r/fig.png" };

test("another scene opened while a figure waits for the interactions: none is taken, and the view changed", async (t) => {
  const { png, open, follow, shots } = await view(t);
  const come = follow(), taken = png();
  await settled();
  await open("two");
  come();
  assert.deepEqual([await taken, shots], [{ ok: false, position: 0, message: VIEW_CHANGED }, []]);
  assert.deepEqual([await png(), shots], [SAVED, ["two"]]);
});

test("the scene opened anew while a figure waits is another; left alone, the figure is taken", async (t) => {
  const { png, open, follow, shots } = await view(t);
  let come = follow();
  const left = png();
  await open("one");
  come();
  assert.deepEqual([await left, shots], [{ ok: false, position: 0, message: VIEW_CHANGED }, []]);
  come = follow();
  const taken = png();
  await settled();
  come();
  assert.deepEqual([await taken, shots], [SAVED, ["one"]]);
});

test("a scene opened while a figure is rendered comes after it: the figure is of the one before, and saved", async (t) => {
  const { opening, png, session, slow, shots } = await view(t);
  const release = slow(), taken = png();
  await settled();
  const opened = opening.open("two");
  await settled();
  assert.equal(session.objects[0].name, "one");
  release();
  assert.deepEqual([await taken, shots], [SAVED, ["one"]]);
  await opened;
  assert.equal(session.objects[0].name, "two");
});
