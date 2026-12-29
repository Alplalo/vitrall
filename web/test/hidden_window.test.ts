// The render loop (app/loop.ts) in a window that is hidden, where the browser calls no animation frame: what was asked for
// is drawn as soon as it is ready, and nothing else is.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createCanvasView, type LoopHost } from "../src/app/loop.ts";
import { Camera } from "../src/core/camera.ts";
import { FrameStream } from "../src/core/frames.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { Playback } from "../src/session/playback.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";

/** Until all that can go on has. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * The loop started over a run of ten frames, with no GPU, in a page that is seen until `hide()`. `drawn` counts the renders;
 * `calls` are the animation frames asked for, which `browser()` calls, as it does while the window is seen; `scene(name)`
 * installs a scene as an opening or a pose does, and ends once it is drawn; `figure` is the one being taken.
 */
function page(t: TestContext) {
  const none = () => undefined;
  let hidden = false, calls: (() => void)[] = [], drawn = 0;
  const globals: Record<string, unknown> = {
    navigator: { gpu: { getPreferredCanvasFormat: () => "rgba8unorm" } }, window: { devicePixelRatio: 1 },
    document: { get hidden() { return hidden; }, getElementById: () => ({ textContent: "" }) },
    ResizeObserver: class { observe(): void { /* the size stays */ } },
    requestAnimationFrame: (call: () => void) => calls.push(call),
  };
  const before = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true });
  t.after(() => {
    playback.close();
    for (const [name, own] of before) {
      if (own) Object.defineProperty(globalThis, name, own);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const canvas = { clientWidth: 80, clientHeight: 60, getContext: () => ({ configure: none,
    getCurrentTexture: () => ({ createView: none }) }) } as unknown as HTMLCanvasElement;
  const renderer = { device: {}, selections: 0, selectionChanges: 0, dim: 0, destroyTargets: none,
    targets: (width: number, height: number) => ({ width, height, samples: 0, refines: true, cameraVersion: -1 }),
    render: (targets: { cameraVersion: number; samples: number }, camera: Camera) => {
      targets.samples = targets.cameraVersion === camera.version ? targets.samples + 1 : 1;
      targets.cameraVersion = camera.version;
      drawn++;
    } } as unknown as Renderer;
  const view = createCanvasView(renderer, canvas), camera = new Camera();
  const redraw = () => {
    camera.version++;
    view.wake();
  };
  const stage = new Stage({ redraw }), taking: { figure: Promise<unknown> | null } = { figure: null };
  const playback = new Playback({ fps: () => 1000, error: none, capturing: () => taking.figure, ready: view.wake,
    showPositions: () => { camera.version++; } });
  const stream = new FrameStream({ name: "md", atoms: 1, frames: 10, time: null,
    fetch: async () => new Response(new Float32Array(30).buffer, { headers: { "X-Vitrall-Frames": "10" } }) });
  const run = { stream, scene: { positions: new Float32Array(3) } as unknown as Scene, requested: 0, shown: 0,
    pending: Promise.resolve(null) };
  playback.open(run);
  const look = { background: [1, 1, 1], ao: { radius: 1, intensity: 1, bias: 0 }, outline: { width: 1, strength: 1, step: 1 } };
  view.start({ camera, playback, stage, session: new Session({ ...DEFAULT_STYLE }, "studio"), looks: { studio: look },
    loaded: () => ({}), showPick: none, marks: () => false, capturing: () => taking.figure } as unknown as LoopHost);
  return { playback, stage, run, view, taking,
    get drawn() { return drawn; },
    get calls() { return calls.length; },
    /** The window is seen, or hidden: told as app/index.ts tells it. */
    see: (seen: boolean) => {
      hidden = !seen;
      view.wake();
    },
    browser: () => {
      const due = calls;
      calls = [];
      for (const call of due) call();
    },
    scene: (name: string) => new Promise<void>((resolve) => {
      void stage.enqueue(async () => { stage.install(name, resolve); });
    }) };
}

test("hidden, a scene or a pose installed is drawn once it is ready, once; nothing is refined, nor drawn unasked", async (t) => {
  const p = page(t);
  p.browser();
  p.see(false);
  const before = p.drawn;
  await settled();
  assert.equal(p.drawn, before);
  await p.scene("dock");
  assert.deepEqual([p.stage.presented, p.drawn], ["dock", before + 1]);
  await settled();
  assert.deepEqual([p.drawn, p.calls], [before + 1, 1]); // the loop's own call waits, the only one
});

test("hidden, a frame sought is drawn once it is loaded, and Play shows none of its own", async (t) => {
  const p = page(t);
  p.see(false);
  assert.equal(await p.playback.seekTo(3), 3);
  assert.equal(p.drawn, 1);
  p.playback.setPlaying(true);
  await settled();
  await p.scene("pose"); // drawn alone, not with the frame of playing that is there
  assert.deepEqual([p.run.shown, p.drawn], [3, 2]);
  assert.equal(await p.playback.seekTo(7), 7);
  await settled();
  assert.deepEqual([p.run.shown, p.drawn], [7, 3]);
});

test("hidden, a frame sought while a figure is taken is drawn once it is", async (t) => {
  const p = page(t);
  p.see(false);
  let taken: () => void = () => undefined;
  const sought = p.playback.seekTo(3);
  p.taking.figure = new Promise<void>((resolve) => {
    taken = () => {
      p.taking.figure = null;
      resolve();
    };
  });
  await settled();
  assert.deepEqual([p.run.shown, p.drawn], [0, 0]);
  taken();
  assert.equal(await sought, 3);
});

test("what was ready as the window was hidden is drawn; seen again, the view goes on with one loop", async (t) => {
  const p = page(t);
  const drawn = p.scene("dock");
  await settled();
  assert.equal(p.stage.presented, ""); // seen, the loop draws it, and wake() nothing
  p.see(false);
  await drawn;
  const { drawn: before } = p;
  p.see(true);
  await settled();
  for (let i = 1; i <= 3; i++) {
    assert.equal(p.calls, 1);
    p.browser();
    assert.equal(p.drawn, before + i); // refined, a sample a call
  }
});
