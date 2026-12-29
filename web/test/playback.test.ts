import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type FetchLike, FrameStream, placed, Seeker } from "../src/core/frames.ts";
import type { Scene } from "../src/core/scene.ts";
import { Playback, type PlaybackEvent, type PlaybackHost, type TakenFrame, type Trajectory } from "../src/session/playback.ts";

const EVENTS: PlaybackEvent[] = ["open", "close", "frame", "playing", "revert"];
const NATOM = 4;

/** A fake server of `frames` frames, as /api/frames answers, frame j's positions all j, its time 10 j ps; `fail`
 * refuses a start, and the second atom of a frame that is `lost` has no position. */
function fakeServer(frames: number, fail?: (start: number) => boolean, lost?: (k: number) => boolean) {
  const starts: number[] = [];
  const fetch: FetchLike = async (url) => {
    const query = new URL(url, "http://localhost").searchParams;
    const start = Number(query.get("start")), count = Number(query.get("count"));
    starts.push(start);
    if (fail?.(start)) return new Response("no", { status: 500 });
    const m = Math.min(count, frames - start);
    const body = new Float32Array(m * NATOM * 3);
    for (let j = 0; j < m; j++) body.fill(start + j, j * NATOM * 3, (j + 1) * NATOM * 3);
    for (let j = 0; j < m; j++) if (lost?.(start + j)) body[(j * NATOM + 1) * 3] = NaN;
    const times = Array.from({ length: m }, (_, j) => (start + j) * 10).join(",");
    return new Response(body.buffer, { headers: { "X-Vitrall-Frames": String(m), "X-Vitrall-Times": times } });
  };
  return { starts, fetch };
}

/** A trajectory of `frames` frames (64 per block), on frame 0, with a fake stream. */
function trajectoryOf(frames: number, fail?: (start: number) => boolean, lost?: (k: number) => boolean) {
  const server = fakeServer(frames, fail, lost);
  const stream = new FrameStream({ name: "md", atoms: NATOM, frames, time: 0, fetch: server.fetch });
  const scene = { header: { atoms: NATOM }, positions: new Float32Array(NATOM * 3) } as unknown as Scene;
  const t: Trajectory = { stream, scene, requested: 0, shown: 0, pending: Promise.resolve(null) };
  return { t, server };
}

/** A playback with a fake host and a log of every event, in order. */
function logged() {
  const shown: number[] = [];
  const errors: unknown[] = [];
  const host: PlaybackHost & { exporting: Promise<unknown> | null } = {
    exporting: null,
    showPositions: (positions, k) => {
      assert.equal(k, positions[0]); // the frame they are of, said as it is being shown
      shown.push(k);
    },
    capturing: () => host.exporting,
    fps: () => 1000,
    error: (e) => errors.push(e),
  };
  const playback = new Playback(host);
  const log: PlaybackEvent[] = [];
  for (const event of EVENTS) playback.on(event, () => log.push(event));
  return { playback, host, shown, errors, log };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** What the render loop does: take the frame staged, waiting for one (frame k is expected), and draw it. */
async function drawNext(playback: Playback, k: number): Promise<TakenFrame> {
  for (let i = 0; i < 1000; i++) {
    const frame = playback.takeStaged();
    if (frame) {
      frame.drawn();
      return frame;
    }
    await tick();
  }
  throw new Error(`frame ${k} was never staged (gave up after 1000 ticks)`);
}

test("open sets the trajectory and emits open; close drops it and its stream, and emits close", async () => {
  const { playback, log } = logged();
  assert.equal(playback.trajectory, null);
  assert.equal(playback.playing, false);
  assert.equal(playback.drawnWhilePlaying, 0);
  playback.close(); // nothing open: the bar hides all the same
  assert.deepEqual(log, ["close"]);
  const { t } = trajectoryOf(10);
  playback.open(t);
  assert.equal(playback.trajectory, t);
  assert.deepEqual(log, ["close", "open"]);
  playback.close();
  assert.equal(playback.trajectory, null);
  assert.deepEqual(log, ["close", "open", "close"]);
  await assert.rejects(t.stream.frame(0), /the stream was closed/);
  assert.equal(await playback.seekTo(3), null); // no trajectory: nothing to seek
});

test("kept, then closed, a trajectory is opened again at the frame drawn, stopped, its stream at rest meanwhile", async () => {
  const { playback, shown, log } = logged();
  playback.keep()(); // nothing open: nothing to open again
  assert.deepEqual(log, []);
  const { t, server } = trajectoryOf(100);
  playback.open(t);
  const seek = playback.seekTo(70);
  await drawNext(playback, 70);
  await seek;
  playback.setPlaying(true);
  const coming = playback.seekTo(5), back = playback.keep();
  playback.close();
  assert.deepEqual([await coming, playback.trajectory, t.stream.cachedBytes], [null, null, 0]);
  playback.open(trajectoryOf(10).t); // another scene's, which is disposed as it closes
  const other = playback.trajectory!;
  playback.close();
  await assert.rejects(other.stream.frame(0), /the stream was closed/);
  const { length } = server.starts;
  log.length = 0;
  back();
  assert.deepEqual([playback.trajectory === t, t.shown, t.requested, playback.playing, playback.lacking], [true, 70, 70, false, false]);
  assert.deepEqual([log, t.stream.time(70), server.starts.length], [["open"], 700, length]);
  const next = playback.seekTo(71);
  await drawNext(playback, 71);
  assert.deepEqual([await next, shown, server.starts.length], [71, [70, 71], length + 1]);
  playback.close(); // not left this time: closed for good
  await assert.rejects(t.stream.frame(70), /the stream was closed/);
});

test("a seek is staged, then taken by the render loop: shown, then resolved once drawn", async () => {
  const { playback, host, shown, log } = logged();
  const { t } = trajectoryOf(100);
  playback.open(t);
  await t.stream.ready(70); // cached: the seek stages its frame without a request
  const seek = playback.seekTo(70);
  assert.equal(t.requested, 70);
  await tick();
  // During an export the staged frame waits.
  host.exporting = new Promise<void>(() => undefined);
  assert.equal(playback.takeStaged(), null);
  assert.deepEqual(shown, []);
  host.exporting = null;
  const frame = await drawNext(playback, 70);
  assert.equal(frame.k, 70);
  assert.deepEqual(shown, [70]);
  assert.equal(t.shown, 70);
  assert.equal(t.scene.positions[0], 70);
  assert.equal(await seek, 70);
  assert.equal(playback.drawnWhilePlaying, 0); // drawn while paused
  assert.deepEqual(log, ["open", "frame"]);
});

test("as it opens and at each frame event, the stream has the time of the frame shown", async () => {
  const { playback } = logged();
  const { t } = trajectoryOf(200);
  const times: (number | null)[] = [];
  const note = () => times.push(t.stream.time(t.shown));
  playback.on("open", note);
  playback.on("frame", note);
  playback.open(t);
  for (const k of [1, 150, 70]) {
    const seek = playback.seekTo(k);
    await drawNext(playback, k);
    assert.equal(await seek, k);
  }
  assert.deepEqual(times, [0, 10, 1500, 700]);
});

test("a staged frame is dropped when a newer seek supersedes it, and its seek resolves null", async () => {
  const { playback, shown, log } = logged();
  const { t } = trajectoryOf(100);
  playback.open(t);
  await t.stream.ready(0); // cached: a seek stages its frame without a request
  const two = playback.seekTo(2);
  await tick();
  const five = playback.seekTo(5);
  assert.equal(await two, null);
  assert.equal((await drawNext(playback, 5)).k, 5);
  assert.equal(await five, 5);
  assert.deepEqual(shown, [5]);
  assert.deepEqual(log, ["open", "frame"]);
});

test("a failed latest seek sets the requested frame back to the one shown, and emits revert", async () => {
  const { playback, log } = logged();
  const { t } = trajectoryOf(100, (start) => start === 64);
  playback.open(t);
  await assert.rejects(playback.seekTo(70), /the server answered 500/);
  assert.equal(t.requested, 0);
  assert.deepEqual(log, ["open", "revert"]);
});

/** What is said of frame k (0-based) of a run that blew up, `lost` of its four atoms without position. */
const blewUp = (k: number, lost = 1) => ({ message: `frame ${k + 1}: no position for ${lost} of its 4 atoms: the run blew up` });

test("the positions of a frame are given as they are, or refused saying how many atoms have none", () => {
  const whole = Float32Array.from({ length: 3 * NATOM }, (_, i) => i - 5);
  assert.equal(placed(4, whole), whole);
  const without = (...at: [number, number][]) => {
    const positions = whole.slice();
    for (const [i, value] of at) positions[i] = value;
    return positions;
  };
  assert.throws(() => placed(4, without([4, NaN])), blewUp(4));
  assert.throws(() => placed(4, without([11, Infinity])), blewUp(4));
  assert.throws(() => placed(0, without([0, NaN], [2, -Infinity], [9, NaN])), blewUp(0, 2));
  assert.throws(() => placed(4, new Float32Array(3 * NATOM).fill(NaN)), blewUp(4, 4));
});

test("of a block with a frame that is not whole, that one is refused and the others given, by frame and by read", async () => {
  const { t: { stream }, server } = trajectoryOf(100, undefined, (k) => k === 5);
  await assert.rejects(stream.read(5), blewUp(5)); // on its own
  await assert.rejects(stream.read(5), blewUp(5)); // kept
  await assert.rejects(stream.frame(5), blewUp(5));
  assert.equal((await stream.read(4))[0], 4);
  assert.deepEqual(server.starts, [5, 4]);
  assert.equal((await stream.frame(6))[0], 6);
  assert.equal((await stream.read(7))[0], 7);
  await assert.rejects(stream.frame(5), blewUp(5)); // of its block
  await assert.rejects(stream.read(5), blewUp(5));
  assert.deepEqual(server.starts, [5, 4, 0]);
});

test("a frame that is not whole is not shown: the one shown stays, and Play stops there, saying why", async () => {
  const { playback, shown, errors, log } = logged();
  const { t } = trajectoryOf(5, undefined, (k) => k >= 3);
  playback.open(t);
  const seek = playback.seekTo(1);
  await drawNext(playback, 1);
  assert.equal(await seek, 1);
  const positions = t.scene.positions.slice();
  await assert.rejects(playback.seekTo(4), blewUp(4));
  playback.step(2);
  await t.pending;
  await tick();
  assert.deepEqual([t.shown, t.requested, playback.takeStaged(), shown], [1, 1, null, [1]]);
  assert.deepEqual(t.scene.positions, positions);
  assert.deepEqual(errors, [new Error(blewUp(3).message)]);
  assert.deepEqual(log, ["open", "frame", "revert", "revert"]);
  playback.setPlaying(true);
  await drawNext(playback, 2);
  for (let i = 0; i < 1000 && playback.playing; i++) await tick();
  assert.deepEqual([playback.playing, t.shown, t.requested, playback.takeStaged(), shown], [false, 2, 2, null, [1, 2]]);
  assert.deepEqual(errors.slice(1), [new Error(blewUp(3).message)]);
});

test("step moves one frame from the one asked for, and does nothing past either end", async () => {
  const { playback } = logged();
  const { t, server } = trajectoryOf(3);
  playback.step(1); // nothing open
  playback.open(t);
  playback.step(-1);
  assert.equal(t.requested, 0);
  await tick();
  assert.deepEqual(server.starts, []);
  playback.step(1);
  playback.step(1);
  assert.equal(t.requested, 2);
  assert.equal((await drawNext(playback, 2)).k, 2);
  playback.step(1);
  assert.equal(t.requested, 2);
  await tick();
  assert.equal(playback.takeStaged(), null);
  playback.step(-1);
  assert.equal(t.requested, 1);
  assert.equal((await drawNext(playback, 1)).k, 1);
  assert.equal(t.shown, 1);
});

test("a step's load ends once its frame is drawn, and fails as it fails or as another takes its place; none at an end", async () => {
  const { playback, errors } = logged();
  assert.equal(playback.step(1), null); // nothing open
  playback.open(trajectoryOf(200, (start) => start === 192).t);
  assert.equal(playback.step(-1), null);
  assert.equal(playback.step(0), null);
  const drawn = playback.step(20)!;
  await drawNext(playback, 20);
  assert.equal(await drawn, 20);
  const overtaken = playback.step(5)!, last = playback.step(3)!;
  await assert.rejects(overtaken, { message: "frame 26 was not shown" });
  await drawNext(playback, 28);
  assert.equal(await last, 28);
  assert.deepEqual(errors, []);
  await assert.rejects(playback.step(500)!, /500/); // to the last one, whose block the server refuses
  assert.equal(errors.length, 1);
});

test("the host is told as a frame sought is there to be shown, held up or not; the next one of playing is not awaited", async () => {
  const { playback, host } = logged();
  let told = 0;
  host.ready = () => { told++; };
  playback.open(trajectoryOf(3).t);
  const sought = playback.seekTo(1);
  assert.deepEqual([told, playback.awaited], [0, false]);
  for (let i = 0; i < 20 && told < 1; i++) await tick();
  assert.deepEqual([told, playback.awaited], [1, true]);
  playback.takeStaged()!.drawn();
  assert.deepEqual([await sought, playback.awaited], [1, false]);
  playback.setPlaying(true);
  for (let i = 0; i < 20 && told < 2; i++) await tick();
  assert.deepEqual([told, playback.awaited], [2, false]);
  playback.close();
});

test("seeking is the seek to a frame asked for and not shown yet, never the next frame of playing", async () => {
  const { playback } = logged();
  assert.equal(playback.seeking, null);
  const { t } = trajectoryOf(5);
  playback.open(t);
  assert.equal(playback.seeking, null);
  playback.setPlaying(true);
  await tick();
  assert.deepEqual([t.requested, playback.seeking], [1, null]);
  const seek = playback.seekTo(3);
  assert.equal(playback.seeking, t.pending);
  await drawNext(playback, 3);
  assert.equal(await seek, 3);
  assert.equal(playback.seeking, null);
  playback.close();
  assert.equal(playback.seeking, null);
});

test("setPlaying emits playing as it starts or stops, never without a trajectory or a change", async () => {
  const { playback, log } = logged();
  playback.setPlaying(true);
  assert.equal(playback.playing, false);
  assert.deepEqual(log, []);
  const { t } = trajectoryOf(5);
  playback.open(t);
  playback.setPlaying(true);
  assert.equal(playback.playing, true);
  playback.setPlaying(true);
  assert.deepEqual(log, ["open", "playing"]);
  // Playing, each frame drawn is counted, and the next one follows.
  assert.equal((await drawNext(playback, 1)).k, 1);
  assert.equal((await drawNext(playback, 2)).k, 2);
  assert.equal(playback.drawnWhilePlaying, 2);
  playback.toggle();
  assert.equal(playback.playing, false);
  assert.deepEqual(log, ["open", "playing", "frame", "frame", "playing"]);
  playback.setPlaying(false);
  assert.equal(t.requested, t.shown);
  assert.deepEqual(log, ["open", "playing", "frame", "frame", "playing"]);
});

test("a seek's load is told when a newer seek or cancel() supersedes it; null from it shows nothing", async () => {
  const seeker = new Seeker();
  const shown: number[] = [];
  const show = (k: number) => shown.push(k);
  const currents = new Map<number, () => boolean>();
  const loaded = new Map<number, (value: number | null) => void>();
  const load = (k: number, current: () => boolean) => {
    currents.set(k, current);
    return new Promise<number | null>((resolve) => { loaded.set(k, resolve); });
  };
  const one = seeker.seek(1, load, show);
  assert.equal(currents.get(1)!(), true);
  const two = seeker.seek(2, load, show);
  assert.equal(currents.get(1)!(), false);
  assert.equal(currents.get(2)!(), true);
  seeker.cancel();
  assert.equal(currents.get(2)!(), false);
  loaded.get(1)!(1);
  loaded.get(2)!(2);
  assert.deepEqual([await one, await two], [false, false]);

  const three = seeker.seek(3, load, show);
  loaded.get(3)!(null);
  assert.equal(await three, false);
  assert.deepEqual(shown, []);
});

/** A playback open on a trajectory of 200 frames (or `frames`) whose blocks of 64 are too heavy to be asked for at once,
 * each answer held until `answer(i)`, or refused by `answer(i, true)`; `asked` says what was asked for: `START+COUNT`, and
 * ` let go` if aborted. The clock and the timers are the test's: `pass(ms)`. */
function heavy(context: TestContext, frames = 200) {
  let now = 1000;
  context.mock.timers.enable({ apis: ["setTimeout"] });
  context.mock.method(performance, "now", () => now);
  const atoms = 2000, calls: { said: string; signal: AbortSignal; answer: (refused?: boolean) => void }[] = [];
  const fetch: FetchLike = (url, { signal }) => new Promise((resolve, reject) => {
    const query = new URL(url, "http://localhost").searchParams;
    const start = Number(query.get("start")), count = Number(query.get("count")), m = Math.min(count, frames - start);
    signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    calls.push({ said: `${start}+${count}`, signal, answer: (refused = false) => {
      const body = new Float32Array(m * atoms * 3).map((_, i) => start + Math.floor(i / (atoms * 3)));
      resolve(refused ? new Response("no", { status: 500 }) : new Response(body.buffer, { headers: {
        "X-Vitrall-Frames": String(m), "X-Vitrall-Times": Array.from({ length: m }, (_, j) => (start + j) * 10).join(",") } }));
    } });
  });
  const open = (): Trajectory => ({ stream: new FrameStream({ name: "md", atoms, frames, time: 0, fetch }),
    scene: { header: { atoms }, positions: new Float32Array(atoms * 3) } as unknown as Scene,
    requested: 0, shown: 0, pending: Promise.resolve(null) });
  const view = logged(), t = open();
  view.playback.open(t);
  view.log.length = 0;
  const asked = () => calls.map(({ said, signal }) => said + (signal.aborted ? " let go" : ""));
  /** Long enough for what is under way to come to where it waits. */
  const turn = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };
  const answer = async (i: number, refused = false) => {
    calls[i].answer(refused);
    await turn();
  };
  /** What the render loop does: the frame drawn, or null with none staged. */
  const draw = async () => {
    const frame = view.playback.takeStaged();
    frame?.drawn();
    await turn();
    return frame && frame.k;
  };
  const pass = async (ms: number) => {
    now += ms;
    context.mock.timers.tick(ms);
    await turn();
  };
  return { ...view, t, open, asked, answer, draw, pass, turn };
}

test("dragged, the frame on its way is drawn, then the latest sought is asked for; those between never are", async (context) => {
  const { playback, t, shown, log, asked, answer, draw } = heavy(context);
  const seeks = [10, 20, 30].map((k) => playback.seekTo(k));
  assert.equal(await seeks[1], null);
  assert.deepEqual([t.requested, asked()], [30, ["10+1"]]);
  await answer(0);
  assert.deepEqual(asked(), ["10+1"]); // not before the first is drawn
  assert.equal(await draw(), 10);
  assert.deepEqual([t.shown, t.requested, playback.seeking === t.pending, asked()], [10, 30, true, ["10+1", "30+1"]]);
  assert.equal(await seeks[0], 10);
  await answer(1);
  assert.equal(await draw(), 30);
  assert.deepEqual([await seeks[2], playback.seeking, shown, log], [30, null, [10, 30], ["frame", "frame"]]);
});

test("the frame on its way is overtaken 250 ms after it was asked for", async (context) => {
  const { playback, shown, asked, answer, draw, pass } = heavy(context);
  const first = playback.seekTo(10);
  await pass(200);
  const second = playback.seekTo(20);
  await pass(49);
  assert.deepEqual(asked(), ["10+1"]);
  await pass(1);
  assert.deepEqual([await first, asked()], [null, ["10+1 let go", "20+1"]]);
  await pass(250);
  const third = playback.seekTo(30); // late already: it does not wait
  assert.deepEqual([await second, asked().slice(1)], [null, ["20+1 let go", "30+1"]]);
  await answer(2);
  assert.equal(await draw(), 30);
  assert.deepEqual([await third, shown], [30, [30]]);
});

test("a frame at hand waits for none, and overtakes the one on its way and the one waiting", async (context) => {
  const { playback, t, asked, answer, draw, pass, turn } = heavy(context);
  t.stream.prefetch(128);
  await answer(0);
  const seeks = [10, 20, 130].map((k) => playback.seekTo(k));
  assert.deepEqual(await Promise.all(seeks.slice(0, 2)), [null, null]);
  await turn();
  assert.equal(await draw(), 130);
  await pass(250);
  assert.deepEqual([await seeks[2], asked()], [130, ["128+64", "10+1 let go"]]);
});

test("the one on its way fails: the one waiting goes on and nothing is said; the latest failing is an error", async (context) => {
  const { playback, t, log, asked, answer } = heavy(context);
  const first = playback.seekTo(10), second = playback.seekTo(20);
  await answer(0, true);
  assert.deepEqual([await first, log, t.requested, asked()], [null, [], 20, ["10+1", "20+1"]]);
  const failed = assert.rejects(second, /frames 20\.\.20: the server answered 500/);
  await answer(1, true);
  await failed;
  assert.deepEqual([log, t.requested], [["revert"], 0]);
  playback.step(1); // from the frame shown
  assert.equal(asked().at(-1), "1+1");
});

test("during an export the frame on its way is held, then overtaken; the latest is drawn once it ends", async (context) => {
  const { playback, host, shown, asked, answer, draw, pass } = heavy(context);
  let end: () => void = () => undefined;
  host.exporting = new Promise<void>((resolve) => { end = resolve; });
  const first = playback.seekTo(10), second = playback.seekTo(100);
  await answer(0);
  assert.equal(await draw(), null);
  await pass(250);
  assert.equal(await first, null);
  await answer(2);
  assert.equal(await draw(), null);
  host.exporting = null;
  end();
  await pass(0);
  assert.equal(await draw(), 100);
  // The block of the first was asked for, as the slider stayed there for 150 ms, and let go as it left.
  assert.deepEqual([await second, shown, asked()], [100, [100], ["10+1", "0+64 let go", "100+1"]]);
});

test("Play overtakes the frame on its way and the one waiting, and plays from the one sought last", async (context) => {
  const { playback, t, shown, asked, answer, draw, pass, turn } = heavy(context);
  const seeks = [10, 70].map((k) => playback.seekTo(k));
  playback.setPlaying(true);
  assert.deepEqual(await Promise.all(seeks), [null, null]); // before any answer
  assert.deepEqual([t.requested, playback.seeking, asked()], [70, null, ["10+1 let go", "128+64", "64+64"]]);
  await answer(2);
  assert.equal(await draw(), 70);
  await pass(1);
  assert.equal(await draw(), 71);
  // Sought while it plays, a frame overtakes Play's at once and lets its block come; paused, it is still shown.
  const away = playback.seekTo(10);
  assert.deepEqual(asked().slice(1), ["128+64", "64+64", "10+1"]);
  await turn();
  playback.setPlaying(false);
  await answer(3);
  assert.equal(await draw(), 10);
  assert.deepEqual([await away, shown], [10, [70, 71, 10]]);
});

test("a block on its way for the seeks by hand comes whole once Play wants it, paused or not", async (context) => {
  const { playback, t, asked, answer, draw, pass } = heavy(context);
  playback.seekTo(10);
  await answer(0);
  assert.equal(await draw(), 10);
  await pass(150);
  const sought = playback.seekTo(11);
  playback.setPlaying(true);
  assert.equal(await sought, null);
  assert.deepEqual(asked(), ["10+1", "0+64", "11+1 let go", "64+64"]);
  playback.setPlaying(false);
  assert.equal(t.requested, 10); // the frame playing waited for is not shown
  playback.seekTo(130);
  assert.deepEqual(asked(), ["10+1", "0+64", "11+1 let go", "64+64", "130+1"]);
  playback.close();
});

/** heavy(), with frame k sought by hand, on its own, and drawn. */
async function drawnByHand(context: TestContext, k: number, frames?: number) {
  const view = heavy(context, frames);
  view.playback.seekTo(k);
  await view.answer(0);
  assert.equal(await view.draw(), k);
  return view;
}

test("Play started in another block lets go the one the seeks by hand stayed in, unless anyone else wants it", async (context) => {
  for (const wanted of [false, true]) {
    const { playback, t, asked, answer, draw, pass } = await drawnByHand(context, 10);
    await pass(150);
    const aligned = wanted ? t.stream.frame(5) : null;
    const seeks = [11, 70].map((k) => playback.seekTo(k));
    playback.setPlaying(true);
    assert.deepEqual(await Promise.all(seeks), [null, null]);
    const all = ["10+1", wanted ? "0+64" : "0+64 let go", "11+1 let go", "128+64", "64+64"];
    assert.deepEqual(asked(), all);
    if (aligned) {
      await answer(1);
      assert.equal((await aligned)[0], 5);
    }
    await answer(4);
    assert.equal(await draw(), 70);
    await pass(150);
    assert.deepEqual(asked(), all);
    playback.close();
    context.mock.reset();
  }
});

test("Play started before the seeks by hand stayed long enough: their block is never asked for", async (context) => {
  const { playback, asked, answer, draw, pass, turn } = await drawnByHand(context, 63);
  await pass(149);
  playback.setPlaying(true);
  await turn();
  await pass(150);
  assert.deepEqual(asked(), ["63+1", "128+64", "64+64"]);
  await answer(2);
  assert.equal(await draw(), 64);
  playback.close();
});

test("Play started in the block that follows the seeks by hand takes it as it comes; paused, they stay anew", async (context) => {
  const { playback, shown, asked, answer, draw, pass, turn } = await drawnByHand(context, 10);
  await pass(150);
  playback.setPlaying(true);
  await turn();
  assert.deepEqual(asked(), ["10+1", "0+64", "64+64"]);
  await answer(1);
  await pass(1);
  assert.equal(await draw(), 11);
  await pass(1);
  assert.deepEqual([await draw(), shown, asked()], [12, [10, 11, 12], ["10+1", "0+64", "64+64"]]);
  playback.setPlaying(false);
  playback.seekTo(150);
  await answer(3);
  assert.equal(await draw(), 150);
  await pass(149);
  assert.deepEqual(asked().slice(3), ["150+1"]);
  await pass(1);
  assert.deepEqual(asked().slice(3), ["150+1", "128+64"]);
  playback.close();
});

test("Play started in the last block keeps the first one, its next, on its way for the seeks by hand", async (context) => {
  const { playback, asked, pass, turn } = await drawnByHand(context, 63, 128);
  await pass(150);
  playback.setPlaying(true);
  await turn();
  assert.deepEqual(asked(), ["63+1", "0+64", "64+64"]);
  playback.close();
});

test("Play going on from a frame sought while it plays leaves its block too", async (context) => {
  const { playback, asked, answer, draw, pass, turn } = heavy(context);
  playback.setPlaying(true);
  await turn();
  await answer(1);
  await pass(1);
  assert.equal(await draw(), 1);
  playback.seekTo(191);
  await answer(2);
  assert.equal(await draw(), 191);
  await pass(150);
  assert.deepEqual(asked(), ["64+64", "0+64", "191+1", "192+64"]);
  playback.close();
});

test("another trajectory opened, the block the seeks by hand stayed in is let go, or never asked for", async (context) => {
  const { playback, open, asked, answer, draw, pass } = await drawnByHand(context, 10);
  await pass(150);
  playback.open(open());
  assert.deepEqual(asked(), ["10+1", "0+64 let go"]);
  playback.seekTo(70);
  await answer(2);
  assert.equal(await draw(), 70);
  playback.open(open());
  await pass(150);
  assert.deepEqual(asked().slice(2), ["70+1"]);
  playback.close();
});

test("the frame sought that Play took over fails: playing stops, and the error is said once", async (context) => {
  const { playback, t, log, errors, answer } = heavy(context);
  const sought = playback.seekTo(70);
  playback.setPlaying(true);
  await answer(2, true);
  assert.deepEqual([await sought, playback.playing, t.requested, log], [null, false, 0, ["playing", "revert", "playing"]]);
  assert.match(String(errors), /^Error: trajectory md: frames 64\.\.127: the server answered 500$/);
});

test("closed, or with another trajectory opened, neither the frame on its way nor the one waiting is shown", async (context) => {
  const { playback, open, shown, asked, draw, pass } = heavy(context);
  const closed = [10, 20].map((k) => playback.seekTo(k));
  playback.close();
  assert.deepEqual(await Promise.all(closed), [null, null]);
  await pass(250);
  assert.deepEqual([await draw(), asked()], [null, ["10+1 let go"]]);
  playback.open(open());
  const replaced = [30, 40].map((k) => playback.seekTo(k));
  const other = open();
  playback.open(other);
  assert.deepEqual(await Promise.all(replaced), [null, null]); // before any seek on the other
  playback.seekTo(50); // it waits for none of the other's frames
  assert.deepEqual([asked().slice(1), other.requested, shown], [["30+1 let go", "50+1"], 50, []]);
  playback.close();
});

test("close stops playing first, and the frame playing waited for is never shown", async () => {
  const { playback, shown, log } = logged();
  const { t } = trajectoryOf(5);
  playback.open(t);
  playback.setPlaying(true);
  for (let i = 0; i < 20; i++) await tick(); // the next frame staged, not drawn
  playback.close();
  assert.equal(playback.playing, false);
  assert.equal(playback.trajectory, null);
  assert.equal(playback.takeStaged(), null);
  assert.deepEqual(shown, []);
  assert.deepEqual(log, ["open", "playing", "playing", "close"]);
});
