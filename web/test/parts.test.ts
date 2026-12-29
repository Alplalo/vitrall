// A run read whole or without its water (core/parts.ts), over the real streams and a server whose answers the test gives;
// then a real playback of it, and lines that wait for the water of the frame shown.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type FetchLike, seekFrame, STAY_MS } from "../src/core/frames.ts";
import { atOrigin, dryAtoms, type Part, partNeeded, Parts } from "../src/core/parts.ts";
import type { Scene } from "../src/core/scene.ts";
import { type CommandResult, Commands, WAITING } from "../src/session/commands.ts";
import { CommandError } from "../src/session/grammar.ts";
import { History, type HistoryState, recordSteps } from "../src/session/history.ts";
import { Playback, type Trajectory } from "../src/session/playback.ts";
import { dispatchInTurn } from "../src/session/session_commands.ts";

const WATER = 4;

test("the atoms that are no water, in their order; null when there are none or they are most of all", () => {
  const some = Uint8Array.from([4, 1, 4, 4, 6, 4, 4, 4]);
  assert.deepEqual([...dryAtoms(some, WATER)!], [1, 4]);
  assert.equal(dryAtoms(some, -1), null); // a scene that calls nothing water
  assert.equal(dryAtoms(new Uint8Array(5).fill(WATER), WATER), null);
  assert.equal(dryAtoms(new Uint8Array(0), WATER), null);
  const share = (dry: number, all: number) => dryAtoms(Uint8Array.from({ length: all }, (_, i) => (i < dry ? 1 : WATER)), WATER);
  for (const [most, all] of [[7, 10], [63, 90], [63_000, 90_000]]) { // 0.7 * 90 is under 63
    assert.equal(share(most, all)!.length, most);
    assert.equal(share(most + 1, all), null);
  }
});

test("the water is needed while an atom of it is drawn or in use, never for the others", () => {
  const categories = Uint8Array.from([1, 4, 4, 6]), none = new Float32Array(4);
  const at = (...on: number[]) => Uint8Array.from([0, 1, 2, 3], (i) => (on.includes(i) ? 1 : 0));
  assert.equal(partNeeded(categories, WATER, none, []), "dry");
  assert.equal(partNeeded(categories, WATER, [1.5, 0, 0, 1.5], [at(0, 3), at(0)]), "dry");
  assert.equal(partNeeded(categories, WATER, [0, 0, 0.3, 0], []), "whole");
  assert.equal(partNeeded(categories, WATER, none, [at(0), at(1, 3)]), "whole");
  assert.equal(partNeeded(categories, -1, [1, 1, 1, 1], [at(0, 1, 2, 3)]), "dry");
});

test("for the GPU, what has no place goes to the origin: in a copy, or in place", () => {
  const whole = Float32Array.from([1, 2, 3]), lacking = Float32Array.from([1, 2, 3, NaN, NaN, NaN, 4, 5, 6]);
  assert.equal(atOrigin(whole), whole);
  const placed = atOrigin(lacking);
  assert.deepEqual([...placed], [1, 2, 3, 0, 0, 0, 4, 5, 6]);
  assert.ok(Number.isNaN(lacking[3]));
  assert.equal(atOrigin(lacking, true), lacking);
  assert.equal(lacking[3], 0);
});

const FRAMES = 200;
/** Atom i's x in frame k. */
const at = (k: number, i: number) => k * 10_000 + i;

/**
 * The parts of a run of 200 frames of `atoms` atoms, the first of each ten no water, the need the test's; each answer held
 * until `answer(said)`, which may refuse it. `asked()`: what was asked for, `START+COUNT`, ` dry` and ` let go`.
 */
function run(atoms = 2000, budget?: number) {
  const categories = Uint8Array.from({ length: atoms }, (_, i) => (i % 10 === 0 ? 1 : WATER));
  const dry = dryAtoms(categories, WATER)!;
  const calls: { said: string; signal: AbortSignal; done: boolean; answer: (refused: boolean) => void }[] = [];
  const fetch: FetchLike = (url, { signal }) => new Promise((resolve, reject) => {
    const query = new URL(url, "http://localhost").searchParams, own = query.get("atoms") === "dry" ? dry : null;
    const start = Number(query.get("start")), m = Math.min(Number(query.get("count")), FRAMES - start);
    signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    const answer = (refused: boolean) => {
      const each = own ?? Uint32Array.from({ length: atoms }, (_, i) => i), n = each.length;
      const body = Float32Array.from({ length: m * n * 3 }, (_, i) => at(start + Math.floor(i / n / 3), each[Math.floor(i / 3) % n]));
      const of = (some: (k: number) => unknown) => Array.from({ length: m }, (_, j) => some(start + j)).join();
      if (refused) return resolve(new Response("no", { status: 500 }));
      const response = new Response(null, { headers: { "X-Vitrall-Frames": String(m), "X-Vitrall-Times": of((k) => k / 2),
        "X-Vitrall-Cells": of((k) => [k + 1, 2, 3, 90, 90, 90]) } });
      // Its body is there at once: a real one takes as long to be read as the computer is busy.
      resolve(Object.assign(response, { arrayBuffer: async () => body.buffer }));
    };
    calls.push({ said: `${start}+${query.get("count")}${own ? " dry" : ""}`, signal, done: false, answer });
  });
  const need = { part: "dry" as Part };
  const parts = new Parts({ name: "md", atoms, frames: FRAMES, time: 0, cell: [1, 2, 3, 90, 90, 90], fetch, dry,
    needed: () => need.part, budget });
  /** All that follows from what was answered is done as it ends: it is made of promises alone, none waiting for a time. */
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const answer = async (said: string, refused = false) => {
    const call = calls.find((c) => c.said === said && !c.done && !c.signal.aborted);
    assert.ok(call, `${said} is not asked for: ${asked()}`);
    call.done = true;
    call.answer(refused);
    await turn();
  };
  const asked = () => calls.map((c) => c.said + (c.signal.aborted ? " let go" : ""));
  return { parts, need, asked, answer, turn };
}

/** Frame k's positions: with every atom in its place, or the water's NaN. */
function check(parts: Parts, positions: Float32Array, k: number, whole: boolean): void {
  assert.equal(positions.length, parts.atoms * 3);
  assert.equal(parts.lacks(positions), !whole);
  for (let i = 0; i < parts.atoms; i++) {
    const want = whole || i % 10 === 0 ? at(k, i) : NaN;
    for (let d = 0; d < 3; d++) assert.ok(Object.is(positions[3 * i + d], want), `atom ${i}: ${positions[3 * i + d]}`);
  }
}

test("a frame that comes dry has every atom, the water's NaN, and its own time and cell", async () => {
  const { parts, need, asked, answer } = run();
  assert.throws(() => parts.time(70), /trajectory md: the time of frame 70 has not come/);
  const coming = parts.frame(70);
  await answer("64+64 dry");
  const frame = await coming;
  check(parts, frame, 70, false);
  assert.deepEqual([parts.time(70), parts.cell(70), parts.atoms, parts.frames], [35, [71, 2, 3, 90, 90, 90], 2000, FRAMES]);
  assert.equal(parts.wants(frame), false);
  need.part = "whole";
  assert.equal(parts.wants(frame), true);
  // Needed whole by now, the frame that came dry is read whole on its own.
  const again = parts.frame(70);
  await answer("70+1");
  check(parts, await again, 70, true);
  assert.equal(parts.wants(await again), false);
  assert.deepEqual(asked(), ["64+64 dry", "70+1"]);
});

test("the blocks are asked of the stream of what is needed, each as large as its atoms allow", async () => {
  const { parts, need, asked, turn } = run(100_000); // 1.2 MB a frame, 120 kB dry
  assert.equal(parts.blockSize, 64);
  parts.prefetch(64);
  need.part = "whole";
  assert.equal(parts.blockSize, 27);
  parts.prefetch(27);
  await turn();
  assert.deepEqual(asked(), ["64+64 dry", "27+27"]);
  parts.dispose();
});

test("read gives a frame whole on its own: no seek is let go, nor its block asked for, and it is used from then on", async (context) => {
  const { parts, need, asked, answer } = clocked(context, 20_000); // the seeks never stay long enough for a block
  const seek = parts.sought(30), read = parts.read(0), twice = parts.read(0);
  assert.deepEqual(asked(), ["30+1 dry", "0+1"]);
  await answer("0+1");
  check(parts, await read, 0, true);
  assert.equal(await twice, await read);
  await answer("30+1 dry");
  await seek;
  check(parts, await parts.frame(30), 30, false);
  check(parts, await parts.frame(0), 0, true); // there whole, though dry is enough
  await parts.sought(0);
  await parts.ready(0);
  need.part = "whole";
  await parts.sought(0);
  assert.equal(parts.atHand(0), true);
  assert.deepEqual(asked(), ["30+1 dry", "0+1"]);
  parts.dispose();
});

/** The bytes of a whole block of run()'s 2000 atoms, and of a dry one. */
const WHOLE = 64 * 2000 * 12, DRY = WHOLE / 10;

/** run() with that budget; `have(part, block)`: a frame of that block of 64 taken, as `part` is needed, the block answered if
 * it is asked for; whether it was. */
function budgeted(budget: number) {
  const view = run(2000, budget);
  const have = async (part: Part, block: number): Promise<boolean> => {
    view.need.part = part;
    const { length } = view.asked(), ready = view.parts.ready(64 * block);
    const asks = view.asked().length > length;
    if (asks) await view.answer(`${64 * block}+64${part === "dry" ? " dry" : ""}`);
    await ready;
    await view.parts.frame(64 * block); // taken, as a seek does: its block is then the one used last
    return asks;
  };
  return { ...view, have };
}

test("the two streams keep one budget: over it the blocks of the one not asked of go first; what fits stays", async () => {
  const { parts, have } = budgeted(2 * WHOLE + 2 * DRY);
  const all = [];
  for (const [part, block] of [["dry", 0], ["dry", 1], ["whole", 0], ["whole", 1], ["dry", 1], ["whole", 0]] as const) {
    all.push(await have(part, block));
  }
  assert.deepEqual([all, parts.cachedBytes], [[true, true, true, true, false, false], 2 * WHOLE + 2 * DRY]);
  // A whole block more: both dry ones go, then the whole one used the longest ago, 1.
  assert.equal(await have("whole", 2), true);
  assert.equal(parts.cachedBytes, 2 * WHOLE);
  assert.deepEqual([await have("whole", 0), await have("whole", 2)], [false, false]);
  assert.equal(await have("dry", 1), true);
  assert.equal(parts.cachedBytes, 2 * WHOLE + DRY);
});

test("in the other order the whole blocks go first, the one used the longest ago before; the dry ones stay", async () => {
  const { parts, have } = budgeted(2 * WHOLE + DRY);
  for (const block of [0, 1, 0]) await have("whole", block);
  assert.equal(await have("dry", 2), true);
  assert.equal(parts.cachedBytes, 2 * WHOLE + DRY);
  assert.equal(await have("dry", 1), false); // there whole
  assert.equal(await have("whole", 0), false);
  await have("dry", 3); // the last frames, fewer: whole block 1 goes
  assert.equal(parts.cachedBytes, WHOLE + DRY + (8 / 64) * DRY);
  assert.deepEqual([await have("dry", 2), await have("whole", 0), await have("dry", 1)], [false, false, true]);
  assert.ok(parts.cachedBytes <= 2 * WHOLE + DRY);
});

test("the block that has just come stays, alone over the budget, and of the stream not asked of by then", async () => {
  const { parts, need, have, answer } = budgeted(1000);
  await have("dry", 0);
  assert.equal(parts.cachedBytes, DRY);
  await have("whole", 0);
  assert.equal(parts.cachedBytes, WHOLE);
  assert.equal(await have("dry", 0), false);
  const late = budgeted(WHOLE);
  late.need.part = "dry";
  const coming = late.parts.ready(64);
  await late.have("whole", 0);
  assert.equal(late.parts.cachedBytes, WHOLE);
  await late.answer("64+64 dry"); // needed whole by now
  await coming;
  assert.equal(late.parts.cachedBytes, DRY);
  assert.equal(await late.have("dry", 1), false);
  need.part = "dry";
  const next = parts.ready(64);
  await answer("64+64 dry");
  await next;
  assert.equal(parts.cachedBytes, DRY);
});

/** The timers are the test's; `pass(ms)`. */
function clocked(context: TestContext, atoms: number) {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const view = run(atoms);
  return { ...view, pass: async (ms: number) => {
    await view.turn(); // what is under way has set its timers
    context.mock.timers.tick(ms);
    await view.turn();
  } };
}

test("what the seeks by hand asked one stream for is let go as they go on in the other", async (context) => {
  const { parts, need, asked, answer, pass } = clocked(context, 20_000);
  const first = parts.sought(10);
  need.part = "whole";
  const second = parts.sought(11);
  await first; // ended, without an error
  await answer("11+1");
  await second;
  await pass(STAY_MS);
  need.part = "dry";
  const third = parts.sought(12);
  await answer("12+1 dry");
  await third;
  await pass(STAY_MS);
  assert.deepEqual(asked(), ["10+1 dry let go", "11+1", "0+64 let go", "12+1 dry", "0+64 dry"]);
  parts.letGo();
  assert.equal(asked().at(-1), "0+64 dry let go");
});

test("a seek back to a frame there whole lets go of what the seeks before it asked for or timed, in either stream", async (context) => {
  const { parts, need, asked, answer, pass } = clocked(context, 20_000);
  const read = parts.read(3);
  await answer("3+1");
  await read;
  need.part = "whole";
  const whole = parts.sought(100);
  await answer("100+1");
  await whole;
  need.part = "dry";
  await parts.sought(3);
  await pass(STAY_MS);
  assert.deepEqual(asked(), ["3+1", "100+1"]); // not the whole block of frame 100
  const coming = parts.sought(70);
  await parts.sought(3);
  await coming; // ended, without an error
  const dry = parts.sought(71);
  await answer("71+1 dry");
  await dry;
  await parts.sought(3);
  await pass(STAY_MS);
  assert.deepEqual(asked(), ["3+1", "100+1", "70+1 dry let go", "71+1 dry"]);
});

test("a seek takes the frame from what is needed as it is taken, whichever stream it was asked of", async () => {
  const { parts, need, answer, turn } = run();
  let go: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => { go = resolve; });
  const seek = seekFrame(parts, 5, () => true, () => wait);
  await answer("0+64 dry");
  need.part = "whole";
  go();
  await turn();
  await answer("5+1");
  check(parts, (await seek)!, 5, true);
});

test("at rest, either stream lets go of all it holds and awaits, and what is sought is read again; the times stay", async (context) => {
  const { parts, need, asked, answer } = clocked(context, 20_000);
  const read = parts.read(3), block = parts.ready(70);
  await answer("3+1");
  await answer("64+64 dry");
  await Promise.all([read, block]);
  const coming = [parts.read(9), parts.ready(130)].map((p) => assert.rejects(p, /trajectory md: frames/)), sought = parts.sought(20);
  parts.rest();
  await Promise.all([...coming, sought]); // the seek ends without an error
  assert.deepEqual([asked().slice(2), parts.cachedBytes], [["9+1 let go", "128+64 dry let go", "20+1 dry let go"], 0]);
  assert.deepEqual([3, 70].map((k) => [parts.atHand(k), parts.time(k), parts.cell(k)?.[0]]), [[false, 1.5, 4], [false, 35, 71]]);
  const again = parts.sought(3);
  await answer("3+1 dry");
  await again;
  check(parts, await parts.frame(3), 3, false);
  need.part = "whole";
  const whole = parts.read(9);
  await answer("9+1");
  check(parts, await whole, 9, true);
  parts.dispose();
});

test("either stream failing fails what asked it alone, and is asked again; closed, both end", async (context) => {
  const { parts, asked, answer } = clocked(context, 20_000);
  const read = assert.rejects(parts.read(3), /trajectory md: frames 3\.\.3: the server answered 500/);
  const seek = parts.sought(3);
  await answer("3+1", true);
  await read;
  await answer("3+1 dry");
  await seek;
  check(parts, await parts.frame(3), 3, false);
  const failing = assert.rejects(parts.sought(4), /frames 4\.\.4: the server answered 500/);
  await answer("4+1 dry", true);
  await failing;
  const again = parts.read(3);
  await answer("3+1");
  check(parts, await again, 3, true);
  const closed = [parts.read(9), parts.ready(100)].map((p) => assert.rejects(p, /the stream was closed/));
  parts.dispose();
  await Promise.all(closed);
  assert.deepEqual(asked().slice(-2), ["9+1 let go", "64+64 dry let go"]);
  assert.equal(parts.cachedBytes, 0);
});

/** A playback open on a run of twenty atoms, two of them no water, frame `k` shown without its water. `shown`: each frame
 * put on the GPU, and whether whole; `draw()`: what the render loop does, the frame drawn or null. */
async function played(context: TestContext, k = 5) {
  const view = clocked(context, 20), shown: [number, boolean][] = [], errors: string[] = [];
  const host = { exporting: null as Promise<unknown> | null, figure: null as Promise<unknown> | null };
  const playback = new Playback({ capturing: () => host.exporting, keeping: () => host.figure, fps: () => 1000, error: (e) => errors.push(String(e)),
    showPositions: (positions, frame) => { shown.push([frame, positions.every((v) => !Number.isNaN(v))]); } });
  const scene = { positions: new Float32Array(60) } as unknown as Scene;
  const t: Trajectory = { stream: view.parts, scene, requested: 0, shown: 0, pending: Promise.resolve(null) };
  playback.open(t);
  const draw = async () => {
    await view.turn();
    const frame = playback.takeStaged();
    frame?.drawn();
    await view.turn();
    return frame && frame.k;
  };
  playback.seekTo(k);
  await view.answer("0+64 dry");
  assert.equal(await draw(), k);
  assert.deepEqual([playback.lacking, scene.positions[0], scene.positions[3]], [true, at(k, 0), NaN]);
  return { ...view, playback, t, scene, shown, errors, host, draw };
}

test("a frame shown without its water gets it once it has stayed 150 ms with nothing playing", async (context) => {
  const { playback, t, scene, shown, asked, answer, draw, pass } = await played(context);
  await pass(149);
  assert.deepEqual(asked(), ["0+64 dry"]);
  await pass(1);
  assert.deepEqual(asked(), ["0+64 dry", "5+1"]);
  await answer("5+1");
  assert.deepEqual([playback.lacking, t.shown, shown], [false, 5, [[5, false], [5, true]]]);
  assert.deepEqual([...scene.positions.slice(0, 6)], [0, 0, 0, 1, 1, 1].map((i) => at(5, i)));
  // Another frame shown before it comes: it is not that one's.
  playback.seekTo(6);
  await draw();
  await pass(150);
  playback.seekTo(7);
  await draw();
  await answer("6+1");
  assert.deepEqual([playback.lacking, scene.positions[0], scene.positions[3], shown.at(-1)], [true, at(7, 0), NaN, [7, false]]);
  // Playing, none is asked for; its failure at rest says nothing.
  playback.setPlaying(true);
  await pass(150);
  assert.equal(await draw(), 8);
  playback.setPlaying(false);
  assert.equal(asked().filter((said) => said === "8+1").length, 0);
  await pass(150);
  await answer("8+1", true);
  assert.deepEqual([playback.lacking, t.shown], [true, 8]);
  playback.close();
  assert.equal(playback.lacking, false);
});

test("the frame a figure is of stays while it waits for its pose, whose turn asks for that frame's water, which comes", async (context) => {
  const { playback, t, host, answer, draw } = await played(context);
  let taken: () => void = () => undefined;
  host.figure = new Promise<void>((resolve) => { taken = resolve; });
  const sought = playback.seekTo(6), held = playback.hold()!;
  await answer("5+1");
  await held;
  assert.deepEqual([playback.lacking, await draw(), t.shown], [false, null, 5]);
  host.figure = null;
  taken();
  assert.equal(await draw(), 6);
  assert.equal(await sought, 6);
  playback.close();
});

test("held, the frame shown stays while it plays or another is sought, until it has its water", async (context) => {
  const { playback, shown, answer, draw, pass } = await played(context);
  playback.setPlaying(true);
  const held = playback.hold()!;
  await pass(5);
  assert.equal(await draw(), null);
  await answer("5+1");
  await held;
  assert.equal(playback.hold(), null);
  assert.equal(await draw(), 6);
  const again = playback.hold()!;
  const sought = playback.seekTo(40);
  await pass(5);
  assert.equal(await draw(), null);
  const failed = assert.rejects(again, /frames 6\.\.6: the server answered 500/);
  await answer("6+1", true);
  await failed;
  assert.equal(await draw(), 40); // let go on
  assert.equal(await sought, 40);
  assert.deepEqual(shown, [[5, false], [5, true], [6, false], [40, false]]);
  const closed = assert.rejects(playback.hold()!, /the stream was closed/);
  playback.close();
  await closed;
});

test("during an export the water that has come waits, as a frame does", async (context) => {
  const { playback, host, shown, answer, turn } = await played(context);
  let end: () => void = () => undefined;
  host.exporting = new Promise<void>((resolve) => { end = resolve; });
  const held = playback.hold()!;
  await answer("5+1");
  assert.equal(shown.length, 1);
  host.exporting = null;
  end();
  await turn();
  await held;
  assert.deepEqual(shown, [[5, false], [5, true]]);
});

test("a frame loaded without its water, needed since, is shown with it, or its seek fails", async (context) => {
  const { playback, t, need, shown, answer, draw, turn } = await played(context);
  const seek = playback.seekTo(9);
  await turn();
  need.part = "whole";
  assert.deepEqual([await draw(), await draw()], [null, null]);
  await answer("9+1");
  assert.equal(await draw(), 9);
  assert.deepEqual([await seek, shown.at(-1)], [9, [9, true]]);
  need.part = "dry";
  const failing = playback.seekTo(12);
  await turn();
  need.part = "whole";
  await draw();
  const failed = assert.rejects(failing, /frames 12\.\.12: the server answered 500/);
  await answer("12+1", true);
  await failed;
  assert.deepEqual([t.shown, t.requested], [9, 9]);
  playback.close();
});

/** played(), with lines: `where` says the first atom and the first water of the frame shown, `ask` answers later, `no` is
 * refused, `look` changes the look, `both` runs a line within; `told`: the lines the listeners were told of. */
async function typed(context: TestContext) {
  const view = await played(context), { playback, scene } = view;
  const commands = new Commands(), told: string[] = [];
  let state = { look: "studio", rules: [], front: null } as unknown as HistoryState;
  const history = new History({ read: () => state, apply: (next) => { state = next; } });
  recordSteps(commands, history);
  commands.waitFor(() => playback.hold(), () => playback.trajectory);
  commands.onDispatch((line, origin, result) => told.push(`${line} (${origin}): ${result?.ok ? "ok" : result?.message}`));
  const add = (name: string, run: (line: string) => string | { text: string; later: Promise<CommandResult> }) =>
    commands.register({ name, usage: name, summary: name, parse: (line) => line, run });
  add("where", () => `${scene.positions[0]} ${scene.positions[3]}`);
  add("ask", () => ({ text: "asking…", later: Promise.resolve({ ok: true, text: "answered" }) }));
  add("no", () => { throw new CommandError("not here", 1); });
  add("change", () => {
    state = { ...state, look: "swift" };
    return "changed";
  });
  add("both", () => (commands.dispatch("where", "focus") as { text: string }).text);
  add("play", () => {
    playback.setPlaying(true);
    return "play";
  });
  const run = (line: string) => commands.dispatch(line, "console");
  const later = (result: CommandResult | null) => {
    assert.ok(result?.ok && result.text === WAITING && result.later, JSON.stringify(result));
    return result.later;
  };
  return { ...view, commands, history, told, run, later };
}

test("lines wait for the water of the frame they were typed at, in their order; Play holds there, then goes on", async (context) => {
  const { commands, history, told, run, later, answer, draw, pass, asked } = await typed(context);
  const waiting = ["where", "ask", "change", "no", "nothing", "both"].map(run).map(later);
  assert.deepEqual([run("play"), run("  ")], [{ ok: true, text: "play" }, null]); // these read no position
  await pass(5);
  assert.deepEqual([await draw(), told], [null, ["play (console): ok", "   (console): undefined"]]);
  await answer("5+1");
  const here = `${at(5, 0)} ${at(5, 1)}`;
  assert.deepEqual(await Promise.all(waiting), [{ ok: true, text: here }, { ok: true, text: "answered" },
    { ok: true, text: "changed" }, { ok: false, position: 1, message: "not here" },
    { ok: false, position: 0, message: "unknown command 'nothing': `help` lists them" }, { ok: true, text: here }]);
  assert.deepEqual(told.slice(2).map((line) => line.split(" ")[0]), ["where", "ask", "change", "no", "nothing", "where", "both"]);
  assert.deepEqual([commands.last, history.undoSteps.map((step) => step.line)], [{ line: "where", origin: "focus" }, ["change"]]);
  assert.deepEqual(run("where"), { ok: true, text: here }); // its water there, at once
  assert.equal(await draw(), 6);
  assert.deepEqual(asked(), ["0+64 dry", "5+1", "64+64 dry"]); // once, for all of them
});

test("a water that does not come fails its line, which says why, and the next asks for it again", async (context) => {
  const { told, run, later, answer } = await typed(context);
  const [first, second] = ["where", "where"].map(run).map(later);
  await answer("5+1", true);
  assert.deepEqual(await first, { ok: false, position: 0,
    message: "the water of the frame shown did not come: trajectory md: frames 5..5: the server answered 500" });
  await answer("5+1");
  assert.deepEqual(await second, { ok: true, text: `${at(5, 0)} ${at(5, 1)}` });
  assert.deepEqual(told, [`where (console): ${(await first as { message: string }).message}`, "where (console): ok"]);
});

for (const next of ["a scene that has one", "a scene without"]) {
  test(`the trajectory replaced by ${next}, all that waited on it fails, and none of it is run there`, async (context) => {
    const { commands, history, playback, told, run: type, later, asked } = await typed(context), other = run(20);
    const waiting = ["where", "change"].map(type).map(later);
    const field = assert.rejects(commands.inTurn(() => assert.fail("it was run"))!, /: the trajectory was closed$/);
    playback.close();
    if (next === "a scene that has one") {
      playback.open({ stream: other.parts, scene: { positions: new Float32Array(60) } as unknown as Scene, requested: 0,
        shown: 0, pending: Promise.resolve(null) });
    }
    const after = later(type("ask")); // of the scene there is now: run once those before it have failed
    const message = "the water of the frame shown did not come: the trajectory was closed";
    for (const result of await Promise.all(waiting)) assert.deepEqual(result, { ok: false, position: 0, message });
    await field;
    assert.deepEqual(await after, { ok: true, text: "answered" });
    assert.deepEqual(told, [`where (console): ${message}`, `change (console): ${message}`, "ask (console): ok"]);
    assert.deepEqual([history.undoSteps.length, asked().at(-1), other.asked()], [0, "5+1 let go", []]);
    playback.close();
  });
}

test("what evaluates without a line waits among them; a session's line gives its load as well", async (context) => {
  const { commands, playback, scene, run, later, answer, pass } = await typed(context);
  const order: string[] = [], line = later(run("where")).then(() => order.push("line"));
  const field = commands.inTurn(() => scene.positions[3])!.then((x) => { order.push(`field ${x}`); });
  const dispatched = (name: string, load: string) => dispatchInTurn(commands, name, () => ({
    result: commands.dispatch(name, "panel"), load: Promise.resolve(load) }));
  const [ok, refused] = [dispatched("where", "loaded"), dispatched("no", "never")];
  const said = later(ok.result);
  await answer("5+1");
  await Promise.all([line, field]);
  assert.deepEqual([order.includes("line"), order.includes(`field ${at(5, 1)}`)], [true, true]);
  assert.deepEqual([await said, await ok.load], [{ ok: true, text: `${at(5, 0)} ${at(5, 1)}` }, "loaded"]);
  await assert.rejects(async () => refused.load, (e) => e === "error at 1: not here");
  assert.equal(commands.inTurn(() => 1), null);
  assert.deepEqual(dispatched("where", "at once").result, await said);
  playback.close();
  await pass(0);
});

test("a run always read whole asks as a stream alone does", async () => {
  const urls: string[] = [];
  const parts = new Parts({ name: "md", atoms: 2, frames: 3, dry: null, needed: () => "dry", fetch: async (url) => {
    urls.push(url);
    return new Response(new Float32Array(18).buffer, { headers: { "X-Vitrall-Frames": "3" } });
  } });
  const frame = await parts.frame(1);
  assert.deepEqual([parts.lacks(frame), parts.wants(frame), urls], [false, false, ["/api/frames/md?start=0&count=64"]]);
});
