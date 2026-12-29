import assert from "node:assert/strict";
import { test } from "node:test";
import { nearestShape, shapeDrawn } from "../src/core/cell_shape.ts";
import type { Fit } from "../src/core/fit.ts";
import { BOX, type InteractionSegment, type Point } from "../src/core/interaction_lines.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { type FetchLike, FrameStream } from "../src/core/frames.ts";
import { type Cell, cellVectors } from "../src/core/wrap.ts";
import { type BoxTrajectory, boxAnswer, boxSegments, edgeTube, followPlayback, movedCorners, registerBoxCommands,
  TUBE_SIDES, tubeRadius } from "../src/session/box_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { Playback, type Trajectory } from "../src/session/playback.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** One carbon at the origin, with the cell `box` (or none) in its header. */
function sample(box: number[] | null): Scene {
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: 1, bonds: 0, residues: 1,
      bounds: [[0, 0, 0], [0, 0, 0]], box, categories: CATEGORIES,
      names: { atoms: ["C1"], residues: ["UNL"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array([0, 0, 0]),
    elements: new Uint8Array([6]),
    categories: new Uint8Array([6]),
    radii: new Float32Array([1.5]),
    residueIndex: new Uint32Array([0]),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array([0]),
    residueNames: new Uint16Array([0]),
    residueChains: new Uint16Array(1),
    residueNumbers: new Int32Array([1]),
  };
}

function near(a: ArrayLike<number>, b: ArrayLike<number>, tolerance = 1e-4): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tolerance) return false;
  return true;
}

const SHIFT: Fit = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [-1, 2, 0.5] };

/** The segments drawing a cell, as the commands have them drawn. */
function drawnAs(cell: Cell, motion: Fit | null = null, centre: Point | null = null): InteractionSegment[] {
  const shape = shapeDrawn(cell, centre);
  return boxSegments(shape, movedCorners(shape, motion), tubeRadius(cell));
}

test("an orthogonal cell: a, b, c along x, y, z", () => {
  const [a, b, c] = cellVectors([10, 20, 30, 90, 90, 90]);
  assert.ok(near(a, [10, 0, 0]));
  assert.ok(near(b, [0, 20, 0]));
  assert.ok(near(c, [0, 0, 30]));
  const corners = movedCorners(shapeDrawn([10, 20, 30, 90, 90, 90], null), null);
  assert.equal(corners.length, 24);
  assert.ok(near(corners.subarray(0, 3), [0, 0, 0])); // the origin at 0, 0, 0
  assert.ok(near(corners.subarray(21, 24), [10, 20, 30]));
});

test("a triclinic cell: a along x, b in the xy plane, each vector its length, the angles between them kept", () => {
  const cell: Cell = [10, 12, 15, 80, 100, 110];
  const [a, b, c] = cellVectors(cell);
  assert.ok(near(a, [10, 0, 0]));
  assert.ok(Math.abs(b[2]) < 1e-12);
  const length = (v: number[]) => Math.hypot(v[0], v[1], v[2]);
  const angle = (u: number[], v: number[]) =>
    Math.acos((u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (length(u) * length(v))) * 180 / Math.PI;
  assert.ok(Math.abs(length(b) - 12) < 1e-9 && Math.abs(length(c) - 15) < 1e-9);
  assert.ok(Math.abs(angle(b, c) - 80) < 1e-9, `alpha ${angle(b, c)}`);
  assert.ok(Math.abs(angle(a, c) - 100) < 1e-9, `beta ${angle(a, c)}`);
  assert.ok(Math.abs(angle(a, b) - 110) < 1e-9, `gamma ${angle(a, b)}`);
  assert.ok(c[2] > 0);
  // A truncated octahedron's cell (Amber's 109.47°) as well.
  const [, , c2] = cellVectors([50, 50, 50, 109.4712206, 109.4712206, 109.4712206]);
  assert.ok(Math.abs(length(c2) - 50) < 1e-6);
});

/** Each edge's own segment among boxSegments' (the first of its tube). */
const EDGE = TUBE_SIDES + 1;

test("the 12 edges: each joins two corners one cell vector apart, each corner on three", () => {
  const edges = drawnAs([10, 20, 30, 90, 90, 90]).filter((_, k) => k % EDGE === 0);
  assert.equal(edges.length, 12);
  assert.ok(edges.every((e) => e.type === BOX));
  const lengths = edges.map((e) => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]));
  assert.deepEqual(lengths.map((l) => Math.round(l)), [10, 10, 10, 10, 20, 20, 20, 20, 30, 30, 30, 30]);
  const key = (p: number[]) => p.map((v) => Math.round(v)).join(",");
  const counts = new Map<string, number>();
  for (const e of edges) for (const p of [e.a, e.b]) counts.set(key(p), (counts.get(key(p)) ?? 0) + 1);
  assert.equal(counts.size, 8);
  assert.ok([...counts.values()].every((n) => n === 3));
});

test("each edge drawn as a tube: its own segment, then parallel ones at the cell's radius around it", () => {
  const cell: Cell = [100, 200, 300, 90, 90, 90];
  assert.equal(tubeRadius(cell), 0.3);
  const edge: InteractionSegment = { type: BOX, a: [0, 0, 0], b: [0, 0, 300] };
  const tube = edgeTube(edge, 0.3);
  assert.equal(tube.length, EDGE);
  assert.deepEqual(tube[0], edge);
  for (const s of tube.slice(1)) {
    assert.equal(s.type, BOX);
    assert.ok(Math.abs(Math.hypot(s.a[0], s.a[1]) - 0.3) < 1e-9 && Math.abs(s.a[2]) < 1e-9);
    assert.ok(near([s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]], [0, 0, 300]));
  }
  const segments = drawnAs(cell);
  assert.equal(segments.length, 12 * EDGE);
  // Line for line: the 4 along a, from the corners at 0, b, c and b + c, then the 4 along b, then along c.
  assert.deepEqual(segments.slice(0, EDGE), edgeTube({ type: BOX, a: [0, 0, 0], b: [100, 0, 0] }, 0.3));
  [
    [0, 0, 0, 100, 0, 0], [0, 200, 0, 100, 200, 0], [0, 0, 300, 100, 0, 300], [0, 200, 300, 100, 200, 300],
    [0, 0, 0, 0, 200, 0], [100, 0, 0, 100, 200, 0], [0, 0, 300, 0, 200, 300], [100, 0, 300, 100, 200, 300],
    [0, 0, 0, 0, 0, 300], [100, 0, 0, 100, 0, 300], [0, 200, 0, 0, 200, 300], [100, 200, 0, 100, 200, 300],
  ].forEach((edge, k) => assert.ok(near([...segments[k * EDGE].a, ...segments[k * EDGE].b], edge), `edge ${k}`));
});

test("the fit in force moves the corners: the edges go through it", () => {
  const plain = drawnAs([10, 20, 30, 90, 90, 90]);
  const moved = drawnAs([10, 20, 30, 90, 90, 90], SHIFT);
  assert.equal(moved.length, 12 * EDGE);
  for (let k = 0; k < moved.length; k++) {
    assert.ok(near(moved[k].a, [plain[k].a[0] - 1, plain[k].a[1] + 2, plain[k].a[2] + 0.5]));
    assert.ok(near(moved[k].b, [plain[k].b[0] - 1, plain[k].b[1] + 2, plain[k].b[2] + 0.5]));
  }
  // A turn too: 90° about z sends a to y.
  const turned = drawnAs([10, 20, 30, 90, 90, 90], { rotation: [0, -1, 0, 1, 0, 0, 0, 0, 1], translation: [0, 0, 0] });
  assert.ok(near(turned[0].b, [0, 10, 0]));
  assert.equal(boxAnswer([54.84, 58.45, 67.61, 90, 90, 90]), "box · on · 54.8 × 58.5 × 67.6 Å");
});

/** The middle of corners given as x, y, z each. */
const middleOf = (corners: ArrayLike<number>) => [0, 1, 2].map((d) =>
  Array.from(corners).reduce((sum, v, i) => (i % 3 === d ? sum + v * 3 / corners.length : sum), 0));

test("around a centre, the shape's middle is there, before the fit; a right-angled cell keeps its lines", () => {
  for (const cell of [[10, 12, 15, 80, 100, 110], [10, 12, 15, 90, 90, 90]] as Cell[]) {
    const around = movedCorners(shapeDrawn(cell, [5, -4, 3]), null);
    assert.ok(near(middleOf(around), [5, -4, 3]), `${middleOf(around)}`);
    const moved = drawnAs(cell, SHIFT, [5, -4, 3]), still = drawnAs(cell, null, [5, -4, 3]);
    assert.ok(moved.every((s, k) => near(s.a, [still[k].a[0] - 1, still[k].a[1] + 2, still[k].a[2] + 0.5])));
  }
  const cell: Cell = [10, 12, 15, 90, 90, 90], plain = drawnAs(cell), around = drawnAs(cell, null, [5, -4, 3]);
  assert.equal(around.length, plain.length);
  around.forEach((s, k) => { // from its corner at 0, -10, -4.5
    assert.ok(near(s.a, [plain[k].a[0], plain[k].a[1] - 10, plain[k].a[2] - 4.5]));
    assert.ok(near(s.b, [plain[k].b[0], plain[k].b[1] - 10, plain[k].b[2] - 4.5]));
  });
});

/** The box commands over a Session with one scene of cell `box` installed, and a trajectory (or none) of these cells,
 * one per frame. */
function setUp(box: number[] | null, cells?: (Cell | null)[]) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(sample(box));
  const state = { shown: 0, motion: null as Fit | null, centre: null as Point | null, draws: [] as InteractionSegment[][] };
  const commands = new Commands();
  const lines = registerBoxCommands(commands, { session,
    trajectory: (): BoxTrajectory | null => cells ? { cell: cells[state.shown] } : null,
    motion: () => state.motion,
    centre: () => state.centre,
    draw: (segments) => { state.draws.push(segments); } });
  return { lines, state, session, run: (line: string) => commands.dispatch(line, "console") };
}

test("box on draws a structure's cell and answers its lengths; box alone and box off answer as they should", () => {
  const { lines, state, run } = setUp([54.84, 58.45, 67.61, 90, 90, 90]);
  assert.deepEqual(run("box"), { ok: true, text: "box · off" });
  assert.equal(state.draws.length, 0);
  assert.deepEqual(run("box on"), { ok: true, text: "box · on · 54.8 × 58.5 × 67.6 Å" });
  assert.equal(state.draws.length, 1);
  assert.equal(state.draws[0].length, 12 * EDGE);
  assert.equal(lines.segments.length, 12 * EDGE);
  // Its corners as drawn: the cell's, moved by the fit in force once it is drawn again.
  assert.deepEqual(lines.corners, movedCorners(shapeDrawn([54.84, 58.45, 67.61, 90, 90, 90], null), null));
  state.motion = SHIFT;
  lines.follow();
  assert.ok(lines.corners && near([lines.corners[0], lines.corners[1], lines.corners[2]], [-1, 2, 0.5]));
  state.motion = null;
  lines.follow();
  assert.deepEqual(run("box"), { ok: true, text: "box · on · 54.8 × 58.5 × 67.6 Å" });
  assert.deepEqual(run("BOX   OFF"), { ok: true, text: "box · off" });
  assert.deepEqual(state.draws.at(-1), []);
  assert.equal(lines.corners, null);
  assert.equal(lines.on, false);
  assert.deepEqual(run("box"), { ok: true, text: "box · off" });
});

test("refusals: no cell for box on and box alone, anything but on or off", () => {
  const { state, run } = setUp(null);
  assert.deepEqual(run("box on"), { ok: false, position: 0, message: "no periodic box here" });
  assert.deepEqual(run("box"), { ok: false, position: 0, message: "no periodic box here" });
  assert.deepEqual(run("box off"), { ok: true, text: "box · off" });
  assert.deepEqual(run("box maybe"), { ok: false, position: 4, message: "'box' takes on or off" });
  assert.equal(state.draws.length, 0);
  // A trajectory without a cell is refused at once too.
  const none = setUp([10, 10, 10, 90, 90, 90], [null]);
  assert.deepEqual(none.run("box on"), { ok: false, position: 0, message: "no periodic box here" });
});

test("session lines: box on while it is on, none while off, and none after a refusal or remove()", () => {
  const { lines, run } = setUp([54.84, 58.45, 67.61, 90, 90, 90]);
  assert.deepEqual(lines.sessionLines(), []);
  run("box on");
  assert.deepEqual(lines.sessionLines(), ["box on"]);
  // The line written, given again, answers as the box drawn.
  assert.deepEqual(run(lines.sessionLines()[0]), { ok: true, text: "box · on · 54.8 × 58.5 × 67.6 Å" });
  run("box off");
  assert.deepEqual(lines.sessionLines(), []);
  run("box on");
  lines.remove();
  assert.deepEqual(lines.sessionLines(), []);
  const refused = setUp(null);
  refused.run("box on");
  assert.deepEqual(refused.lines.sessionLines(), []);
});

test("on a trajectory: the frame shown's cell, at once, fitted with the frame; remove() turns it off", () => {
  const cells: Cell[] = [[10, 20, 30, 90, 90, 90], [11, 21, 31, 90, 90, 90]];
  const { lines, state, run } = setUp([99, 99, 99, 90, 90, 90], cells);
  assert.deepEqual(run("box on"), { ok: true, text: "box · on · 10.0 × 20.0 × 30.0 Å" });
  assert.ok(near(lines.segments[11 * EDGE].b, [10, 20, 30]));
  // Frame 2 shown, its own cell; then fitted as the frame is.
  state.shown = 1;
  lines.follow();
  assert.deepEqual(run("box"), { ok: true, text: "box · on · 11.0 × 21.0 × 31.0 Å" });
  assert.ok(near(lines.segments[11 * EDGE].b, [11, 21, 31]));
  state.motion = SHIFT;
  lines.follow();
  assert.ok(near(lines.segments[11 * EDGE].b, [10, 23, 31.5]));
  assert.ok(near(lines.segments[0].a, [-1, 2, 0.5]));
  // Another scene opens: off, drawn as nothing.
  lines.remove();
  assert.equal(lines.on, false);
  assert.deepEqual(state.draws.at(-1), []);
  const draws = state.draws.length;
  lines.follow();
  assert.equal(state.draws.length, draws); // nothing drawn, nothing to take away
});

const T = 109.4712206;

test("the answers say a truncated octahedron, or the angles that are not right, with box on and box alone", () => {
  for (const [cell, text] of [
    [[60, 60, 60, T, T, T], "box · on · 60.0 × 60.0 × 60.0 Å · truncated octahedron"],
    [[52, 52, 66, 90, 90, 120], "box · on · 52.0 × 52.0 × 66.0 Å · 90.0 × 90.0 × 120.0°"],
    [[54, 60, 66, 82, 97, 104], "box · on · 54.0 × 60.0 × 66.0 Å · 82.0 × 97.0 × 104.0°"],
  ] as [number[], string][]) {
    const { lines, run } = setUp(cell);
    assert.deepEqual(run("box on"), { ok: true, text });
    assert.deepEqual(run("box"), { ok: true, text });
    assert.deepEqual(run("box off"), { ok: true, text: "box · off" });
    assert.deepEqual(lines.sessionLines(), []);
  }
});

test("a truncated octahedron, as read and around a centre, fitted, on frames whose cell changes: all its corners", () => {
  const cells: Cell[] = [[60, 60, 60, T, T, T], [63, 63, 63, T, T, T], [52, 52, 66, 90, 90, 120]];
  const { lines, state, run } = setUp(null, cells);
  /** What is drawn is this cell's shape around this point, moved by SHIFT when fitted. */
  const assertDrawn = (cell: Cell, middle: Point, count: number) => {
    const shape = nearestShape(cell, middle), corners = movedCorners(shape, state.motion);
    assert.equal(corners.length, 3 * count);
    assert.ok(near(lines.corners!, corners), `${cell} around ${middle}`);
    const to = state.motion ? middle.map((v, d) => v + SHIFT.translation[d]) : middle;
    assert.ok(near(middleOf(lines.corners!), to));
    assert.deepEqual(lines.segments, boxSegments(shape, corners, tubeRadius(cell)));
    assert.deepEqual(state.draws.at(-1), lines.segments);
  };
  run("box on");
  assertDrawn(cells[0], [30, 30, 30], 24);
  state.shown = 1;
  lines.follow();
  assertDrawn(cells[1], [31.5, 31.5, 31.5], 24);
  state.centre = [37, 21, 44];
  lines.follow();
  assertDrawn(cells[1], [37, 21, 44], 24);
  state.motion = SHIFT;
  lines.follow();
  assertDrawn(cells[1], [37, 21, 44], 24);
  state.shown = 0; // the cell alone changes
  lines.follow();
  assertDrawn(cells[0], [37, 21, 44], 24);
  state.centre = [40, 20, 41]; // the centre alone
  lines.follow();
  assertDrawn(cells[0], [40, 20, 41], 24);
  state.shown = 2;
  lines.follow();
  assertDrawn(cells[2], [40, 20, 41], 12);
  // No longer wrapped nor fitted: the prism's cell from the origin, its 8 corners.
  state.centre = state.motion = null;
  lines.follow();
  assert.equal(lines.corners!.length, 24);
  assert.ok(near(Array.from(lines.corners!).slice(0, 6), [0, 0, 0, 52, 0, 0]));
});

test("the shape is worked out once for the same cell and centre", () => {
  const { lines, state, run } = setUp(null, [[60, 60, 60, T, T, T], [60, 60, 60, T, T, T], [61, 61, 61, T, T, T]]);
  // The centre's numbers are read to tell the shape from the last one, and again only to work it out.
  let reads = 0;
  state.centre = new Proxy([1, 2, 3] as Point, { get: (at, key) => {
    if (key === "0") reads++;
    return Reflect.get(at, key);
  } });
  const readBy = (what: () => void) => {
    const before = reads;
    what();
    return reads - before;
  };
  const first = readBy(() => run("box on"));
  state.shown = 1;
  const again = readBy(lines.follow);
  state.shown = 2;
  assert.equal(readBy(lines.follow), first);
  assert.ok(again < first, `${again} reads, then ${first}`);
});

test("a composed scene: the first object's cell when no trajectory is open", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const commands = new Commands();
  const lines = registerBoxCommands(commands, { session, trajectory: () => null, motion: () => null });
  assert.equal(lines.there, false); // nothing is open
  session.install(sample(null));
  assert.equal(lines.there, false);
  assert.equal(commands.dispatch("box on", "console")?.ok, false);
  session.add({ name: "boxed", kind: "structure", scene: sample([40, 50, 60, 90, 90, 90]) });
  assert.deepEqual([lines.there, lines.on], [true, false]);
  assert.deepEqual(commands.dispatch("box on", "console"), { ok: true, text: "box · on · 40.0 × 50.0 × 60.0 Å" });
});

test("a frame whose cell is not six finite numbers has none: refused there, drawn as nothing, back with the next", () => {
  const { lines, state, run } = setUp([99, 99, 99, 90, 90, 90],
    [[10, 20, 30, 90, 90, 90], [11, NaN, 31, 90, 90, 90], [12, 22, 32, 90, 90, Infinity], [13, 23, 33, 90, 90, 90]]);
  run("box on");
  for (const k of [1, 2]) {
    state.shown = k;
    lines.follow();
    assert.deepEqual([lines.segments, lines.corners], [[], null]);
    assert.deepEqual([lines.there, lines.on], [false, true]); // on still, with nothing to draw
    assert.deepEqual(run("box"), { ok: false, position: 0, message: "no periodic box here" });
  }
  state.shown = 3;
  lines.follow();
  assert.equal(lines.there, true);
  assert.equal(lines.segments.length, 12 * EDGE);
  assert.deepEqual(run("box"), { ok: true, text: "box · on · 13.0 × 23.0 × 33.0 Å" });
});

const NATOM = 2;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A trajectory of these cells, one per frame (frame j's positions all j), or of `count` frames without one, and a
 * Playback whose host draws nothing of the box, as the app's (the box follows the playback's events, followPlayback). */
function played(cells: Cell[] | null, count = cells?.length ?? 1) {
  const fetch: FetchLike = async (url) => {
    const query = new URL(url, "http://localhost").searchParams;
    const start = Number(query.get("start"));
    const m = Math.min(Number(query.get("count")), count - start);
    const body = new Float32Array(m * NATOM * 3);
    for (let j = 0; j < m; j++) body.fill(start + j, j * NATOM * 3, (j + 1) * NATOM * 3);
    const times = Array.from({ length: m }, (_, j) => start + j).join(",");
    return new Response(body.buffer, { headers: { "X-Vitrall-Frames": String(m), "X-Vitrall-Times": times,
      ...(cells ? { "X-Vitrall-Cells": cells.slice(start, start + m).flat().join(",") } : {}) } });
  };
  const box = cells ? cells[0] : null;
  const stream = new FrameStream({ name: "md", atoms: NATOM, frames: count, time: 0, cell: box, fetch });
  const scene = { header: { atoms: NATOM, box }, positions: new Float32Array(NATOM * 3) } as unknown as Scene;
  const t: Trajectory = { stream, scene, requested: 0, shown: 0, pending: Promise.resolve(null) };
  const playback = new Playback({ showPositions: () => undefined, capturing: () => null, fps: () => 1000,
    error: (e) => { throw e; } });
  return { t, playback };
}

/** The box commands following a real Playback, over a Session with one scene of cell `box` installed. */
function boxOverPlayback(playback: Playback, box: number[] | null) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(sample(box));
  const draws: InteractionSegment[][] = [];
  const commands = new Commands();
  const lines = registerBoxCommands(commands, { session,
    trajectory: () => {
      const t = playback.trajectory;
      return t ? { cell: t.stream.cell(t.shown) } : null;
    },
    motion: () => null,
    draw: (segments) => { draws.push(segments); } });
  followPlayback(lines, playback);
  return { lines, draws, run: (line: string) => commands.dispatch(line, "console") };
}

/** The far corner drawn (the end of the last edge along c). */
const farCorner = (segments: readonly InteractionSegment[]) => segments[11 * EDGE].b;

/** Seek frame k and have it drawn, as the render loop does; `meanwhile` is called at each turn until it is. */
async function show(playback: Playback, k: number, meanwhile: () => void = () => undefined): Promise<void> {
  const seek = playback.seekTo(k);
  for (let i = 0; i < 1000; i++) {
    meanwhile();
    const frame = playback.takeStaged();
    if (frame) {
      frame.drawn();
      break;
    }
    await tick();
  }
  assert.equal(await seek, k);
}

/** Frame k's cell in a run whose cell breathes. */
const breathing = (k: number): Cell => [40 + k, 41 + k, 42 + k, 90, 90, 90];
const said = (k: number) => ({ ok: true, text: boxAnswer(breathing(k)) });

test("a seek draws the new frame's cell, as box answers it; until then both are the frame shown's", async () => {
  const { t, playback } = played(Array.from({ length: 150 }, (_, k) => breathing(k)));
  playback.open(t);
  const { lines, draws, run } = boxOverPlayback(playback, null);
  assert.deepEqual(run("box on"), said(0)); // before any block came
  assert.ok(near(farCorner(lines.segments), [40, 41, 42]));
  let shown = 0;
  for (const k of [1, 149, 70, 0, 63]) { // near, and in blocks that have not come
    await show(playback, k, () => assert.deepEqual(run("box"), said(shown)));
    shown = k;
    assert.equal(t.shown, k);
    assert.deepEqual(run("box"), said(k));
    assert.ok(near(farCorner(lines.segments), [40 + k, 41 + k, 42 + k]));
    assert.deepEqual(draws.at(-1), lines.segments);
  }
});

test("a trajectory added among objects: its cell in place of the structure's, or none without one", async () => {
  const boxed = played([breathing(0), breathing(1)]);
  const a = boxOverPlayback(boxed.playback, [60, 60, 60, 90, 90, 90]);
  assert.deepEqual(a.run("box on"), { ok: true, text: "box · on · 60.0 × 60.0 × 60.0 Å" });
  assert.ok(near(farCorner(a.lines.segments), [60, 60, 60]));
  boxed.playback.open(boxed.t);
  assert.ok(near(farCorner(a.lines.segments), [40, 41, 42])); // at once
  assert.deepEqual(a.draws.at(-1), a.lines.segments);
  assert.deepEqual(a.run("box"), said(0));
  await show(boxed.playback, 1);
  assert.deepEqual(a.run("box"), said(1));
  assert.ok(near(farCorner(a.lines.segments), [41, 42, 43]));

  const bare = played(null);
  const b = boxOverPlayback(bare.playback, [60, 60, 60, 90, 90, 90]);
  b.run("box on");
  bare.playback.open(bare.t);
  assert.deepEqual(b.lines.segments, []);
  assert.deepEqual(b.draws.at(-1), []);
  assert.deepEqual(b.run("box"), { ok: false, position: 0, message: "no periodic box here" });
});
