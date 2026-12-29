// The frame shown, as read, wrapped and fitted, over the real playback and the real wrap, align and box commands.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrameShown, createNeed, placing } from "../src/app/frame_shown.ts";
import { type FetchLike, FrameStream } from "../src/core/frames.ts";
import type { Label } from "../src/core/labels.ts";
import { ownBlock } from "../src/core/layout.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Cell } from "../src/core/wrap.ts";
import { registerAlignCommands } from "../src/session/align_commands.ts";
import { followPlayback, registerBoxCommands } from "../src/session/box_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { Playback, type Trajectory } from "../src/session/playback.ts";
import { Session } from "../src/session/session.ts";
import { registerWrapCommands } from "../src/session/wrap_commands.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];
/** A chain of four CA, in no plane, and two waters' oxygens. */
const PLACES = [0, 0, 0, 3, 0, 0, 3, 3, 0, 3, 3, 3, 8, 0, 0, 0, -9, 4];
const N = PLACES.length / 3;
/** Each frame's cell, another at each. */
const CELLS: Cell[] = [[40, 41, 42, 90, 90, 90], [44, 45, 46, 90, 90, 90], [50, 51, 52, 90, 90, 90]];

function sample(positions: ArrayLike<number>, box: Cell | null = null): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: N, bonds: 3, residues: 6,
      bounds: [[0, 0, 0], [0, 0, 0]], box: box && [...box], categories: CATEGORIES,
      names: { atoms: ["CA", "O"], residues: ["ALA", "WAT"], chains: ["A"] }, arrays: {} },
    positions: Float32Array.from(positions), elements: new Uint8Array([6, 6, 6, 6, 8, 8]),
    categories: new Uint8Array([1, 1, 1, 1, 4, 4]), radii: new Float32Array(N).fill(1.5),
    residueIndex: new Uint32Array([0, 1, 2, 3, 4, 5]), bonds: new Uint32Array([0, 1, 1, 2, 2, 3]),
    atomNames: new Uint16Array([0, 0, 0, 0, 1, 1]), residueNames: new Uint16Array([0, 0, 0, 0, 1, 1]),
    residueChains: new Uint16Array(6), residueNumbers: new Int32Array([1, 2, 3, 4, 5, 6]),
  };
}

/** Frame k with its molecules together: the places, moved by k along x and turned k quarters about z. */
function together(k: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < PLACES.length; i += 3) {
    let [x, y] = [PLACES[i], PLACES[i + 1]];
    for (let q = 0; q < k; q++) [x, y] = [-y, x];
    out.push(x + k, y, PLACES[i + 2]);
  }
  return out;
}

/** Frame k as read: each water, and after frame 1 the chain too, some of that frame's cells away. */
function read(k: number): number[] {
  const [a, b, c] = CELLS[k];
  return together(k).map((v, i) => {
    const cells = i < 12 ? [k, -k, 0] : i < 15 ? [-2, 1, 3] : [1, k, -1];
    return v + cells[i % 3] * [a, b, c][i % 3];
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The view of a trajectory, with cells or not, opened alone or after another object; `drawn` holds each upload. */
function setUp({ cells = true, beside = false, energies = false } = {}) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sample(read(0), cells ? CELLS[0] : null), part = { name: "md", kind: "trajectory", scene };
  if (beside) {
    const other = sample(PLACES);
    session.install(other, [], [{ name: "ref", kind: "structure", scene: other }]);
    session.add(part);
  } else {
    session.install(scene, [], [part]);
  }
  const fetch: FetchLike = async (url) => {
    const query = new URL(url, "http://localhost").searchParams, start = Number(query.get("start"));
    const some = [0, 1, 2].slice(start, start + Number(query.get("count")));
    return new Response(new Float32Array(some.flatMap(read)).buffer, { headers: { "X-Vitrall-Frames": String(some.length),
      "X-Vitrall-Times": some.join(","), "X-Vitrall-Cells": some.flatMap((k) => CELLS[k]).join(",") } });
  };
  const stream = new FrameStream({ name: "md", atoms: N, frames: 3, time: 0, cell: cells ? CELLS[0] : null, fetch });
  const commands = new Commands(), drawn: Float32Array[] = [], followed: boolean[] = [];
  const playback = new Playback({ showPositions: (p, k) => frames.show(p, k), capturing: () => null, fps: () => 1000,
    error: (e) => { throw e; } });
  const frames = createFrameShown({ playback, session, renderer: { setPositions: (p) => { drawn.push(p.slice()); } },
    wrapping: () => wrap.wrapping(), motion: (p) => align.motion(p),
    follow: (again) => {
      followed.push(again);
      if (again) box.follow();
    } });
  const align = registerAlignCommands(commands, { session,
    trajectory: () => {
      const t = playback.trajectory;
      if (!t || t.energies) return null;
      const start = beside ? ownBlock(session.installed!, session.objects[1].id)!.start : 0;
      return { key: t.scene, shown: t.shown, start, atoms: N, positions: frames.unfitted(t) };
    },
    frame: frames.frame, redraw: frames.redraw });
  const wrap = registerWrapCommands(commands, {
    trajectory: () => {
      const t = playback.trajectory;
      return t && !t.energies ? { scene: t.scene, cell: t.stream.cell(t.shown), first: frames.first } : null;
    },
    fitted: () => align.alignment !== null || align.centring !== null, redraw: frames.redraw });
  const box = registerBoxCommands(commands, { session,
    trajectory: () => playback.trajectory && { cell: playback.trajectory.stream.cell(playback.trajectory.shown) },
    motion: () => frames.motion, centre: () => frames.centre });
  followPlayback(box, playback);
  const t: Trajectory = { stream, scene, requested: 0, shown: 0, pending: Promise.resolve(null),
    ...(energies ? { energies: [-1, -2, -3] } : {}) };
  playback.open(t);
  /** Seek frame k, from 1, and have it drawn, as the render loop does. */
  const show = async (k: number) => {
    const seek = playback.seekTo(k - 1);
    for (let i = 0; i < 1000; i++) {
      const frame = playback.takeStaged();
      if (frame) {
        frame.drawn();
        break;
      }
      await tick();
    }
    assert.equal(await seek, k - 1);
  };
  const run = (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    return result;
  };
  return { session, scene, playback, frames, align, wrap, box, drawn, followed, show, run,
    refused: (line: string) => commands.dispatch(line, "console") };
}

function assertNear(a: ArrayLike<number>, b: ArrayLike<number>, what: string): void {
  assert.equal(a.length, b.length, what);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-3, `${what}: ${i}: ${a[i]}, not ${b[i]}`);
}

/** Where the middle of the chain is in frame k (from 0) with its molecules together. */
const middle = (k: number) => [0, 1, 2].map((d) => [0, 3, 6, 9].reduce((sum, i) => sum + together(k)[i + d] / 4, 0));

test("each frame is drawn as read, then wrapped with its own cell as it is shown, and as read again once off", async () => {
  const { scene, frames, drawn, followed, show, run } = setUp();
  await show(2);
  assert.deepEqual([...drawn.at(-1)!], [...new Float32Array(read(1))]);
  assert.equal(frames.centre, null);
  run("wrap on"); // at frame 2: the chain goes where it was in frame 1
  assertNear(drawn.at(-1)!, together(1), "frame 2, wrapped");
  assert.deepEqual([...scene.positions], [...drawn.at(-1)!]);
  for (const k of [3, 1, 2]) {
    await show(k);
    assertNear(drawn.at(-1)!, together(k - 1), `frame ${k}, wrapped as it is shown`);
    assertNear(frames.centre!, middle(k - 1), `frame ${k}'s centre`);
    assert.deepEqual([...scene.positions], [...drawn.at(-1)!]); // what reads positions reads them wrapped
  }
  run("wrap off");
  assert.deepEqual([...drawn.at(-1)!], [...new Float32Array(read(1))]);
  assert.deepEqual([...scene.positions], [...drawn.at(-1)!]);
  assert.deepEqual([followed, frames.draws, frames.centre], [[false, true, false, false, false, true], 6, null]);
});

test("a frame is wrapped first and then fitted: align, center and rmsd read the frames wrapped", async () => {
  const { align, drawn, show, run, refused } = setUp();
  run("wrap on"); // at frame 1, which no one has shown yet
  assertNear(drawn.at(-1)!, together(0), "frame 1");
  run("align protein");
  await show(2);
  assertNear(drawn.at(-1)!, together(0), "frame 2 on frame 1, its waters too");
  assert.deepEqual(refused("wrap off"), { ok: false, position: 0,
    message: "wrap comes before align and center: 'align off' first" });
  run("center protein");
  await show(3);
  const at = middle(2), to = middle(0);
  assertNear(drawn.at(-1)!, together(2).map((v, i) => v - at[i % 3] + to[i % 3]), "frame 3, centred");
  run("center off");
  assertNear(drawn.at(-1)!, together(2), "frame 3, wrapped still");
  // Each frame is frame 1 turned and moved: nothing is left of the cells the molecules were apart by.
  assert.equal(align.alignment, null);
  assert.deepEqual(await run("rmsd all").later,
    { ok: true, text: "rmsd · all · frame 3 against frame 1 · 0.00 Å after its own fit" });
  run("wrap off");
  const raw = await run("rmsd all").later;
  assert.ok(raw?.ok && Number(/([\d.]+) Å after its own fit$/.exec(raw.text)![1]) > 10, JSON.stringify(raw));
});

test("the box is drawn around the centre while wrapped, through the same fit; else from the origin", async () => {
  const { box, show, run } = setUp();
  const corner = (k: number, centre: number[]) => centre.map((v, d) => v - CELLS[k][d] / 2);
  const drawn = () => Array.from(box.corners!).slice(0, 3);
  run("box on");
  assert.deepEqual(drawn(), [0, 0, 0]);
  run("wrap on");
  assertNear(drawn(), corner(0, middle(0)), "frame 1");
  await show(3);
  assertNear(drawn(), corner(2, middle(2)), "frame 3");
  await show(1);
  run("center protein");
  await show(2);
  assertNear(drawn(), corner(1, middle(0)), "frame 2, centred on frame 1");
  run("center off");
  run("wrap off");
  assert.deepEqual(drawn(), [0, 0, 0]);
});

test("beside another object, the frame goes wrapped to its own atoms alone", async () => {
  const { session, scene, drawn, show, run } = setUp({ beside: true });
  run("wrap on");
  await show(3);
  assertNear(drawn.at(-1)!, [...PLACES, ...together(2)], "both");
  assert.deepEqual([...session.installed!.positions], [...drawn.at(-1)!]);
  assertNear(scene.positions, together(2), "the trajectory's own scene");
});

test("a run without cells, and the steps of an optimization, are shown as they are read", async () => {
  const bare = setUp({ cells: false });
  assert.deepEqual(bare.refused("wrap on"), { ok: false, position: 0, message: "no periodic box here" });
  assert.equal(bare.frames.first, null);
  await bare.show(2);
  assert.deepEqual([...bare.drawn.at(-1)!], [...new Float32Array(read(1))]);
  const steps = setUp({ energies: true });
  assert.deepEqual(steps.refused("wrap on"), { ok: false, position: 0, message: "wrap needs a trajectory open" });
  await steps.show(2);
  assert.deepEqual([...steps.drawn.at(-1)!], [...new Float32Array(read(1))]);
});

test("the water is needed while drawn or in use by the trajectory's own atoms, or while everything is looked at", () => {
  for (const beside of [false, true]) {
    const { session, scene, playback } = setUp({ beside }), start = beside ? N : 0, all = start + N;
    const mask = (...atoms: number[]) => Uint8Array.from({ length: all }, (_, i) => (atoms.includes(i) ? 1 : 0));
    const now = { drawn: new Float32Array(4 * all), used: [] as Uint8Array[], fitted: [] as Uint8Array[],
      labels: [] as Label[], everything: false };
    const need = createNeed({ playback, session, drawnAtoms: () => now.drawn, everything: () => now.everything,
      used: () => now.used, fitted: () => now.fitted, labels: () => now.labels });
    /** The need with this changed, and as it was again after. */
    const with_ = (change: Partial<typeof now>) => {
      const before = { ...now };
      Object.assign(now, change);
      const part = need();
      Object.assign(now, before);
      assert.equal(need(), "dry");
      return part;
    };
    const radii = (...atoms: number[]) => Float32Array.from({ length: 4 * all }, (_, i) =>
      (i % 4 === 3 && atoms.includes((i - 3) / 4) ? 1.5 : 0));
    assert.equal(with_({ drawn: radii(start, start + 1) }), "dry");
    assert.equal(with_({ drawn: radii(start + 4) }), "whole");
    assert.equal(with_({ used: [mask(start), mask(start + 5)] }), "whole");
    assert.equal(with_({ used: [mask(start, start + 3)] }), "dry");
    assert.equal(with_({ fitted: [Uint8Array.from([0, 0, 0, 0, 0, 1])] }), "whole");
    assert.equal(with_({ labels: [{ anchor: start + 4, text: "WAT 5" }] }), "whole");
    assert.equal(with_({ labels: [{ anchor: [start, start + 5], text: "3.0 Å" }] }), "whole");
    assert.equal(with_({ everything: true }), "whole");
    if (beside) assert.equal(with_({ drawn: radii(4), used: [mask(5)] }), "dry"); // the other object's water
    session.setPick(start + 4);
    assert.equal(need(), "whole");
    session.setPick(null);
    assert.equal(need(), "dry");
    assert.equal(scene.positions.length, 3 * N);
  }
});

test("while the frame shown is without its water, its atoms go to the GPU at the origin, never as NaN", () => {
  const given: Record<string, Float32Array> = {};
  let lacking = true;
  const renderer = placing({ dim: 0.5, uploads: 0,
    setPositions(p: Float32Array) { given.positions = p; },
    updateAtoms(atoms: Float32Array, colours: Uint32Array) {
      this.uploads += colours.length;
      given.atoms = atoms;
    } }, () => lacking);
  const positions = Float32Array.from([1, 2, 3, NaN, NaN, NaN]), atoms = Float32Array.from([1, 2, 3, 1.5, NaN, NaN, NaN, 0]);
  renderer.setPositions(positions);
  assert.deepEqual([...given.positions], [1, 2, 3, 0, 0, 0]);
  assert.ok(Number.isNaN(positions[3])); // the scene's keep what they lack
  renderer.updateAtoms(atoms, new Uint32Array(2));
  assert.equal(given.atoms, atoms); // the array the renderer keeps is the one given
  assert.deepEqual([...atoms], [1, 2, 3, 1.5, 0, 0, 0, 0]);
  assert.deepEqual([renderer.dim, renderer.uploads], [0.5, 2]);
  lacking = false;
  renderer.setPositions(positions);
  assert.equal(given.positions, positions);
});

test("forget() lets the frames go; kept before, the very ones are put back, and unwrapped and unfitted again as read", async (t) => {
  const { scene, playback, frames, wrap, align, drawn, show, run } = setUp();
  run("wrap on");
  run("center protein");
  await show(2);
  const now = () => [frames.first, frames.motion, frames.centre, playback.trajectory && frames.unfitted(playback.trajectory)];
  const before = now(), { length } = drawn, back = [playback, frames, wrap, align].map((part) => part.keep());
  assert.ok(before.every(Boolean));
  playback.close();
  wrap.stop();
  align.stop();
  frames.forget();
  assert.deepEqual(now(), [null, null, null, null]);
  await assert.rejects(frames.frame(0), /no trajectory is open/);
  const copies = t.mock.method(scene.positions, "slice");
  for (const put of back) put();
  assert.equal(copies.mock.callCount(), 0); // no frame is copied to be put back
  copies.mock.restore();
  assert.deepEqual([now().map((value, i) => value === before[i]), drawn.length], [[true, true, true, true], length]);
  run("center off");
  assertNear(drawn.at(-1)!, together(1), "frame 2, wrapped still");
  run("wrap off");
  assert.deepEqual([...drawn.at(-1)!], [...new Float32Array(read(1))]);
});
