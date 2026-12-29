// `png` right after a pose or a frame is asked for (app/opening.ts's figure, over the real playback, pose browser, stage
// and interactions): the figure is of those, with the interactions asked again for them, or nothing is saved.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { FrameAsked, Opening, OpeningHost } from "../src/app/opening.ts";
import type { Loaded } from "../src/app/content.ts";
import { createNeed } from "../src/app/frame_shown.ts";
import { type CardView, pictureCard } from "../src/app/picture_card.ts";
import { Camera } from "../src/core/camera.ts";
import { FrameStream } from "../src/core/frames.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import { dryAtoms, Parts } from "../src/core/parts.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import type { InteractionsAnswer } from "../src/net/api.ts";
import { type CommandResult, Commands } from "../src/session/commands.ts";
import { captureFigure, OrbitalRefreshes, registerFigureCommands, VIEW_CHANGED } from "../src/session/figure_commands.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { Playback, type Trajectory } from "../src/session/playback.ts";
import { Poses } from "../src/session/pose_browser.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";

// The opening imports the orbital's shader text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

/** The ligand UNL, one carbon, as pose k has it; the tenth's is named LIG. */
const poseScene = (k: number): Scene => ({
  header: { format: "vitrall-scene", version: 2, title: `pose ${k}`, atoms: 1, bonds: 0, residues: 1,
    bounds: [[k, 0, 0], [k, 0, 0]], box: null, categories: ["ligand"],
    names: { atoms: ["C"], residues: [k === 9 ? "LIG" : "UNL"], chains: [""] }, arrays: {} },
  positions: new Float32Array([k, 0, 0]), elements: new Uint8Array([6]), categories: new Uint8Array(1),
  radii: new Float32Array([1.5]), residueIndex: new Uint32Array(1), bonds: new Uint32Array(0),
  atomNames: new Uint16Array(1), residueNames: new Uint16Array(1), residueChains: new Uint16Array(1),
  residueNumbers: new Int32Array([1]),
});

/** Until all that can go on has. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const refused = (message: string) => ({ ok: false, position: 0, message });

/**
 * A docking of ten poses and a run of ten frames beside it, wired as app/index.ts does; pose 3 is refused. `png` is the
 * final answer of its line; `shots` what each figure rendered had: the frame, the pose (from 1), and the poses of the
 * interactions drawn then. `loop` draws what is there to be drawn, as the render loop does. Each question to the engine waits
 * in `asked`, with the x of the ligand it is about. `slow` keeps the poses fetched from coming until what it returns is
 * called; `objects` adds and closes as the app does.
 */
async function view() {
  const { createOpening } = await import("../src/app/opening.ts");
  const { createObjectsView } = await import("../src/app/objects.ts");
  const none = () => undefined;
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), stage = new Stage({ redraw: none }), commands = new Commands();
  const camera = new Camera();
  let redraws = 0, fetched: Promise<void> = Promise.resolve();
  const holding = () => opening.holding;
  const playback = new Playback({ fps: () => 1000, error: none, capturing: () => stage.capturing ?? holding(),
    keeping: () => opening.keeping,
    showPositions: () => {
      redraws++;
      lines.follow();
    } });
  const poses = new Poses({ stage, session, camera, aspect: () => 1, frame: none, status: none, error: none, keepDrawn: none,
    holding, drawAtoms: build, fetchPose: async (_name, k) => {
      await fetched;
      if (k === 2) throw new Error("no such pose");
      return poseScene(k);
    } });
  const opening: Opening = createOpening({ session, stage, playback, poses, camera, parts: () => [], scenes: [] } as unknown as
    OpeningHost);
  const objects = createObjectsView({ renderer: { setAtoms: none } as unknown as Renderer, camera, session, stage, playback,
    poses, scenes: [], resetDrawn: none, restyle: none, status: { textContent: "" } as HTMLElement });
  const asked: { x: number; answer(): void; fail(why: string): void }[] = [];
  const lines = registerInteractionCommands(commands, { session, ask: ({ positions }) => new Promise((resolve, reject) => {
    asked.push({ x: positions[0][0], fail: (why) => reject(new Error(why)),
      answer: () => resolve({ events: [] } as InteractionsAnswer) });
  }) });

  const first = poseScene(0);
  session.install(first, [], [{ name: "dock", kind: "poses", scene: first, origin: { kind: "entry", entry: "dock" } }]);
  const rows = Array.from({ length: 10 }, (_, k) => ({ index: k, title: `pose ${k}`, score: -k, atoms: 1, properties: {} }));
  poses.open({ name: "dock", list: { name: "dock", count: 10, receptor: false, poses: rows }, receptor: null,
    scenes: new Map([[0, first]]), requested: 0, shown: 0, loaded: { scene: first } as Loaded });
  const stream = new FrameStream({ name: "md", atoms: 1, frames: 10, time: null,
    fetch: async () => new Response(new Float32Array(30).buffer, { headers: { "X-Vitrall-Frames": "10" } }) });
  const run: Trajectory = { stream, scene: poseScene(0), requested: 0, shown: 0, pending: Promise.resolve(null) };
  playback.open(run);

  const shots: [frame: number, pose: number, interactions: number | null][] = [];
  const refreshes = new OrbitalRefreshes();
  let said: string | null = null, held: Promise<void> = Promise.resolve();
  registerFigureCommands(commands, { aspect: () => 1, of: () => said, post: async () => ({ saved: "/r/fig.png" }),
    capture: (width, height, samples) => {
      const interactions = lines.forFigure();
      return opening.figure(() => captureFigure({ stage, refreshes, interactions, redraws: () => redraws, render: () => {
        said = opening.pictured;
        const found = session.interactions;
        shots.push([run.shown + 1, poses.browser!.shown + 1, found ? found.scene.positions[0] + 1 : null]);
        return stage.capture(held.then(() => new Blob(["png"])));
      } }, width, height, samples), commands.asked as FrameAsked | undefined);
    } });
  const loop = async (): Promise<void> => {
    await settled();
    playback.takeStaged()?.drawn();
    stage.present();
    await settled();
  };
  const png = (): Promise<CommandResult> => {
    const result = commands.dispatch("png fig", "console");
    assert.ok(result?.ok && result.later);
    return result.later;
  };
  const seek = (k: number) => { playback.seekTo(k - 1).catch(none); };
  /** Follow the interactions of the ligand, found at the pose shown. */
  const follow = async (): Promise<void> => {
    commands.dispatch("interactions resn UNL", "console");
    asked.shift()!.answer();
    await settled();
  };
  /** The next renders last until what is returned is called. */
  const hold = (): (() => void) => {
    let release: () => void = none;
    held = new Promise((resolve) => { release = resolve; });
    return release;
  };
  const slow = (): (() => void) => {
    let release: () => void = none;
    fetched = new Promise((resolve) => { release = resolve; });
    return release;
  };
  /** Another structure beside the docking, without the ligand followed. */
  const beside = (name: string) => {
    session.add({ name, kind: "structure", scene: poseScene(9), origin: { kind: "entry", entry: name } });
  };
  return { opening, playback, poses, commands, stage, session, lines, asked, run, shots, loop, png, seek, follow, hold, slow,
    objects, beside, show: (n: number) => poses.start(n - 1) };
}
/** What it comes to, or "waiting" when it has not once all that can go on has. */
const outcome = <T>(of: Promise<T>): Promise<T | "waiting"> => Promise.race([of, settled().then(() => "waiting" as const)]);
const figure = (of: string) => ({ ok: true, text: `png fig.png · 1600×900 · ${of} · saved /r/fig.png` });

test("a figure waits for the pose and the frame asked for before it, and says them", async () => {
  const { show, seek, png, loop, shots } = await view();
  show(5);
  const pose = png();
  await settled();
  assert.deepEqual(shots, []); // it waits for the pose to be drawn
  await loop();
  assert.deepEqual(await pose, figure("frame 1 / 10 · pose 5"));
  seek(7);
  const frame = png();
  await settled();
  assert.equal(shots.length, 1);
  await loop();
  assert.deepEqual(await frame, figure("frame 7 / 10 · pose 5"));
  seek(8);
  show(6);
  const both = png();
  await loop();
  await loop();
  assert.deepEqual(await both, figure("frame 8 / 10 · pose 6"));
  assert.deepEqual(shots, [[1, 5, null], [7, 5, null], [8, 6, null]]);
});

test("a pose or a frame never shown leaves no figure: refused, overtaken by another, or closed with its scene", async () => {
  const { show, seek, png, loop, shots, playback, poses, opening } = await view();
  show(3);
  assert.deepEqual(await png(), refused(VIEW_CHANGED)); // refused by the server
  show(5);
  const pose = png();
  show(6);
  const next = png();
  assert.deepEqual(await pose, refused(VIEW_CHANGED));
  await loop();
  assert.deepEqual(await next, figure("frame 1 / 10 · pose 6"));
  seek(4);
  const frame = png();
  seek(5);
  assert.deepEqual(await frame, refused(VIEW_CHANGED));
  await loop();
  show(7);
  const dropped = png();
  poses.drop();
  assert.deepEqual(await dropped, refused(VIEW_CHANGED));
  seek(9);
  const closed = png();
  playback.close();
  assert.deepEqual(await closed, refused(VIEW_CHANGED));
  assert.deepEqual([shots, opening.holding], [[[1, 6, null]], null]);
});

test("the same pose asked for again is still the one of the figure", async () => {
  const { show, png, loop } = await view();
  show(5);
  const taken = png();
  show(5);
  await loop();
  assert.deepEqual(await taken, figure("frame 1 / 10 · pose 5"));
});

test("a figure waits for the interactions followed, asked again for its pose, which stays until it is taken", async () => {
  const { show, png, loop, shots, asked, follow, poses } = await view();
  await follow();
  show(5);
  const taken = png();
  await loop();
  assert.deepEqual([shots, asked.map(({ x }) => x)], [[], [4]]);
  show(6); // asked for since: it waits for the figure
  await loop();
  assert.equal(poses.browser!.shown, 4);
  asked.shift()!.answer();
  assert.deepEqual(await taken, figure("frame 1 / 10 · pose 5"));
  await loop();
  assert.equal(poses.browser!.shown, 5);
  assert.deepEqual(shots, [[1, 5, 5]]);
});

test("playing, a figure holds the frame shown until the interactions of it have come", async () => {
  const { png, loop, shots, asked, follow, playback, run } = await view();
  await follow();
  playback.setPlaying(true);
  await loop();
  assert.equal(run.shown, 1);
  const taken = png();
  await loop();
  assert.deepEqual([run.shown, shots], [1, []]);
  asked.shift()!.answer();
  assert.deepEqual(await taken, figure("frame 2 / 10 · pose 1"));
  await loop();
  assert.equal(run.shown, 2);
  playback.close();
});

test("the interactions fail: nothing is saved, and it says why, whether they do before `png` or after; then no more", async () => {
  const why = refused("fig.png not saved: interactions · the engine failed: boom");
  for (const before of [true, false]) {
    const { show, png, loop, shots, asked, follow } = await view();
    await follow();
    show(5);
    await loop();
    if (before) asked.shift()!.fail("the engine failed: boom");
    await settled();
    const taken = png();
    await settled();
    if (!before) asked.shift()!.fail("the engine failed: boom");
    assert.deepEqual([await taken, shots], [why, []]);
    assert.deepEqual(await png(), figure("frame 1 / 10 · pose 5")); // told, it is taken without the lines
  }
});

test("given up while a figure waits for them, the interactions are waited for no more", async () => {
  const { show, png, loop, commands, follow, lines } = await view();
  await follow();
  show(5);
  const taken = png();
  await loop();
  assert.equal(lines.forFigure().pending, true);
  commands.dispatch("interactions off", "console");
  assert.deepEqual([await taken, lines.forFigure().pending], [figure("frame 1 / 10 · pose 5"), false]);
});

test("the interactions fail while a figure waits for its pose: it is refused once that is shown, saying why", async () => {
  const why = refused("fig.png not saved: interactions · boom");
  const { show, png, loop, commands, shots, asked, slow } = await view();
  const release = slow();
  commands.dispatch("interactions resn UNL", "console");
  show(5);
  const taken = png();
  asked.shift()!.fail("boom"); // of the pose shown before: the line itself says it too
  assert.equal(await outcome(taken), "waiting");
  release();
  await loop();
  assert.deepEqual([await outcome(taken), shots, asked.length], [why, [], 0]);
  assert.deepEqual(await png(), figure("frame 1 / 10 · pose 5"));
});

test("a failure of the interactions is told to every figure asked for by then, not to the first alone", async () => {
  const why = refused("fig.png not saved: interactions · boom");
  const { show, png, loop, shots, asked, follow, slow, seek } = await view();
  await follow();
  seek(3);
  await loop(); // asked again, for the frame
  const release = slow();
  show(5);
  const two = [png(), png()];
  asked.shift()!.fail("boom");
  await settled();
  two.push(png()); // no one was told yet
  release();
  await loop();
  assert.deepEqual([await outcome(Promise.all(two)), shots], [[why, why, why], []]);
  assert.deepEqual(await png(), figure("frame 3 / 10 · pose 5"));
});

test("another object closed or a pose added before the pose is drawn: it is shown with it, and its figure taken", async () => {
  for (const change of ["close", "add"]) {
    const { show, png, loop, beside, objects, poses, stage } = await view();
    beside("ref");
    show(5);
    const shown = poses.lastSelection!, taken = png();
    const changed = change === "close" ? objects.close("ref") : objects.addPose(1);
    await settled();
    assert.deepEqual([poses.browser!.shown, stage.incoming?.ready], [4, true]);
    await changed; // both installed, and neither drawn
    assert.equal(await outcome(shown), "waiting");
    await loop();
    assert.deepEqual([await outcome(shown), poses.coming], [4, null], change);
    assert.deepEqual(await outcome(taken), figure("frame 1 / 10 · pose 5"), change);
  }
});

test("playing, a figure that waits for its pose is of the frame shown as it was asked for, which stays", async () => {
  const { show, png, loop, shots, slow, playback, run, opening } = await view();
  playback.setPlaying(true);
  await loop();
  assert.equal(run.shown, 1);
  const release = slow();
  show(5);
  const taken = png();
  for (let i = 0; i < 3; i++) await loop();
  assert.deepEqual([run.shown, shots, opening.holding], [1, [], null]);
  release(); // the pose itself does not wait for the figure
  await loop();
  assert.deepEqual([await outcome(taken), shots], [figure("frame 2 / 10 · pose 5"), [[2, 5, null]]]);
  await loop();
  assert.deepEqual([run.shown, opening.keeping], [2, null]);
  playback.close();
});

test("a frame sought while a figure waits for its pose comes after it; a figure whose pose never comes lets it go", async () => {
  const { show, seek, png, loop, slow, run, shots } = await view();
  let release = slow();
  show(5);
  const taken = png();
  seek(9);
  await loop();
  assert.equal(run.shown, 0);
  release();
  await loop();
  assert.deepEqual(await outcome(taken), figure("frame 1 / 10 · pose 5"));
  await loop();
  assert.equal(run.shown, 8);
  release = slow();
  show(3); // refused by the server
  const never = png();
  seek(4);
  await loop();
  assert.equal(run.shown, 8);
  release();
  await loop();
  assert.deepEqual([await outcome(never), shots.length], [refused(VIEW_CHANGED), 1]);
  await loop();
  assert.equal(run.shown, 3);
});

test("an object without the atoms followed closed before: a pose that lacks them fails its figure all the same", async () => {
  const { show, png, loop, asked, follow, beside, objects, shots } = await view();
  beside("ref");
  await follow();
  const closed = objects.close("ref");
  await loop();
  await closed;
  asked.shift()!.answer(); // found again without it
  await settled();
  show(10);
  const taken = png();
  await loop();
  assert.deepEqual([await outcome(taken), shots],
    [refused("fig.png not saved: interactions · 'resn UNL' selects no atoms on what is shown"), []]);
});

test("a pose without the atoms followed fails its figure; the object followed being closed fails none", async () => {
  const { show, png, loop, commands, asked, follow, session, stage } = await view();
  await follow();
  show(10);
  await loop();
  assert.deepEqual(await png(),
    refused("fig.png not saved: interactions · 'resn UNL' selects no atoms on what is shown"));
  session.add({ name: "lig", kind: "structure", scene: poseScene(0), origin: { kind: "entry", entry: "lig" } });
  commands.dispatch("interactions object lig", "console");
  asked.shift()!.answer();
  await settled();
  session.remove("lig");
  stage.present();
  assert.deepEqual(await png(), figure("frame 1 / 10 · pose 10"));
});

test("a figure that waited for its turn is of the frame asked for as its line was given, not of one asked for since", async () => {
  const { png, loop, commands, opening, seek, run, shots } = await view();
  let water: Promise<void> | null = null, come: () => void = () => undefined;
  commands.waitFor(() => water, () => run, opening.frameAsked);
  water = new Promise((resolve) => {
    come = () => {
      water = null;
      resolve();
    };
  });
  const taken = png();
  seek(6); // `frame` lines do not wait
  const next = png();
  come();
  assert.deepEqual(await taken, figure("frame 1 / 10 · pose 1"));
  await loop();
  assert.deepEqual(await next, figure("frame 6 / 10 · pose 1"));
  assert.deepEqual(shots.map(([frame]) => frame), [1, 6]);
  assert.equal(commands.asked, undefined);
});

test("a card asked for while a frame is on its way without its water has it: it is read, and counted", async () => {
  const { createOpening } = await import("../src/app/opening.ts"), none = () => undefined;
  for (const staged of [false, true]) {
    // A ligand and two waters, hidden, the first 2.8 Å from it in frame 7 alone.
    const scene: Scene = { ...poseScene(0), positions: Float32Array.of(0, 0, 0, 60, 0, 0, 500, 0, 0), elements: Uint8Array.of(6, 8, 8),
      categories: Uint8Array.of(0, 1, 1), radii: new Float32Array(3).fill(1.5), residueIndex: Uint32Array.of(0, 1, 2),
      atomNames: new Uint16Array(3), residueNames: Uint16Array.of(0, 1, 1), residueChains: new Uint16Array(3), residueNumbers: Int32Array.of(1, 2, 3) };
    Object.assign(scene.header, { atoms: 3, residues: 3, categories: ["ligand", "water"], names: { atoms: ["C"], residues: ["UNL", "HOH"], chains: ["A"] } });
    const session = new Session({ ...DEFAULT_STYLE }, "studio"), stage = new Stage({ redraw: none }), commands = new Commands(), camera = new Camera();
    session.install(scene, [], [{ name: "md", kind: "trajectory", scene, origin: { kind: "entry", entry: "md" } }]);
    session.setSelection({ scene, mask: Uint8Array.of(1, 0, 0), atoms: 1, residues: 1, text: "resn UNL" });
    const drawn = () => Float32Array.from({ length: 12 }, (_, i) => (i % 4 < 3 ? scene.positions[Math.floor(i / 4) * 3 + i % 4] : i === 3 ? 1.5 : 0));
    const hidden = drawn(), asked: string[] = [];
    const playback = new Playback({ fps: () => 1000, error: none, showPositions: none, capturing: () => stage.capturing ?? opening.holding,
      keeping: () => opening.keeping });
    const needed = createNeed({ playback, session, drawnAtoms: () => hidden, everything: () => opening.reading, used: () => [], fitted: () => [],
      labels: () => [] });
    const opening: Opening = createOpening({ session, stage, playback, poses: { browser: null }, camera, parts: () => [], scenes: [] } as unknown as
      OpeningHost);
    const stream = new Parts({ name: "md", atoms: 3, frames: 10, time: null, needed, dry: dryAtoms(scene.categories, 1), fetch: async (url) => {
      const query = new URL(url, "http://localhost").searchParams, dry = query.get("atoms") === "dry";
      const start = Number(query.get("start")), count = Math.min(Number(query.get("count")), 10 - start);
      asked.push(dry ? "dry" : "whole");
      const frames = Array.from({ length: count }, (_, j) => [0, 0, 0, ...(dry ? [] : [start + j === 6 ? 2.8 : 60, 0, 0, 500, 0, 0])]);
      return new Response(new Float32Array(frames.flat()).buffer, { headers: { "X-Vitrall-Frames": String(count) } });
    } });
    playback.open({ stream, scene, requested: 0, shown: 0, pending: Promise.resolve(null) });
    commands.waitFor(() => playback.hold(), () => playback.trajectory, opening.frameAsked);
    const renderer = { uploaded: () => ({ atoms: drawn(), sticks: new Float32Array(3) }), cartoon: null, surface: null, lobes: [] };
    let card: string[] | null = null;
    registerFigureCommands(commands, { aspect: () => 1, post: async () => ({ saved: "/r/fig.png" }), selected: () => true, card: () => card,
      capture: (width, height, samples, options) => opening.figure((still) => captureFigure({ stage, still, refreshes: new OrbitalRefreshes(),
        redraws: () => 0, render: (w, h) => {
          card = options.card ? pictureCard({ session, renderer } as unknown as CardView, camera, w, h) : null;
          return stage.capture(Promise.resolve(new Blob(["png"])));
        } }, width, height, samples, options), commands.asked as FrameAsked | undefined, options.card) });
    const loop = async (): Promise<void> => {
      await settled();
      playback.takeStaged()?.drawn();
      await settled();
    };
    const png = async (line: string): Promise<string> => {
      const result = commands.dispatch(line, "console");
      assert.ok(result?.ok && result.later, JSON.stringify(result));
      for (let i = 0; i < 3; i++) await loop();
      const answer = await outcome(result.later);
      assert.ok(answer !== "waiting" && answer.ok, JSON.stringify(answer));
      return answer.text;
    };
    playback.seekTo(6).catch(none);
    if (staged) await settled(); // loaded without it, and not shown yet
    assert.equal(opening.reading, false);
    const first = await png("png fig card");
    assert.match(first, /\nbeside, not drawn · 1 water from 2\.80 Å\n/);
    assert.deepEqual([playback.trajectory!.shown, playback.lacking, asked.includes("whole"), opening.reading], [6, false, true, false]);
    assert.equal(await png("png fig card"), first);
    playback.seekTo(3).catch(none); // without a card, the water is not needed
    const plain = commands.dispatch("png fig", "console");
    await settled();
    playback.takeStaged()?.drawn();
    assert.deepEqual([playback.trajectory!.shown, playback.lacking], [3, true]);
    assert.ok(plain?.ok && plain.later);
    assert.deepEqual(await outcome(plain.later), { ok: true, text: "png fig.png · 1600×900 · saved /r/fig.png" });
    playback.close();
  }
});

test("the pose asked for while a figure is rendered comes after it", async () => {
  const { show, png, loop, hold, poses } = await view();
  const release = hold(), taken = png();
  show(5);
  await loop();
  assert.equal(poses.browser!.shown, 0);
  release();
  assert.deepEqual(await taken, figure("frame 1 / 10 · pose 1"));
  await loop();
  assert.equal(poses.browser!.shown, 4);
});
