import assert from "node:assert/strict";
import { test } from "node:test";
import { blockSize, CACHE_BYTES, type FetchLike, FrameStream, seekFrame, Seeker, STAY_MS } from "../src/core/frames.ts";

interface Call { url: string; start: number; count: number; signal: AbortSignal }

/** Frame j's positions are all j, so a frame shows where it came from. */
function frameBody(natom: number, start: number, m: number): ArrayBuffer {
  const body = new Float32Array(m * natom * 3);
  for (let j = 0; j < m; j++) body.fill(start + j, j * natom * 3, (j + 1) * natom * 3);
  return body.buffer;
}

/** A fake server of `frames` frames, as /api/frames answers; `answer` may replace a reply. */
function fakeServer(natom: number, frames: number,
                    answer?: (call: Call, index: number) => Promise<Response | undefined> | Response | undefined) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const query = new URL(url, "http://localhost").searchParams;
    const call = { url, start: Number(query.get("start")), count: Number(query.get("count")), signal: init.signal };
    calls.push(call);
    const replaced = await answer?.(call, calls.length - 1);
    if (replaced) return replaced;
    const m = Math.min(call.count, frames - call.start);
    return new Response(frameBody(natom, call.start, m), { headers: { "X-Vitrall-Frames": String(m) } });
  };
  return { calls, fetch };
}

/** A promise settled from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("blocks hold up to 32 MiB of positions, 1 to 64 frames", () => {
  assert.equal(blockSize(1), 64);
  assert.equal(blockSize(43_690), 64); // 32 MiB / (43,690 * 12) is just over 64
  assert.equal(blockSize(43_691), 63);
  assert.equal(blockSize(494_769), 5); // the membrane
  assert.equal(blockSize(2_796_202), 1);
  assert.equal(blockSize(3_000_000), 1); // one frame is over 32 MiB: still one per block
  assert.equal(new FrameStream({ name: "md", atoms: 200_000, frames: 30, fetch: fakeServer(1, 1).fetch }).blockSize, 13);
});

test("frames come from whole blocks aligned to the block size", async () => {
  const natom = 200_000; // 13 frames per block
  const server = fakeServer(natom, 30);
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 30, fetch: server.fetch });
  const f14 = await stream.frame(14);
  assert.equal(f14.length, natom * 3);
  assert.ok(f14[0] === 14 && f14[natom * 3 - 1] === 14);
  const f27 = await stream.frame(27); // the last block holds 4 frames
  assert.ok(f27[0] === 27 && f27[natom * 3 - 1] === 27);
  const f13 = await stream.frame(13); // cached with 14
  assert.equal(f13[0], 13);
  assert.deepEqual(server.calls.map((c) => c.url), ["/api/frames/md?start=13&count=13", "/api/frames/md?start=26&count=13"]);
  assert.equal(stream.cachedBytes, (13 + 4) * natom * 12);
  await assert.rejects(stream.frame(30), /trajectory md: frame 30/);
  await assert.rejects(stream.frame(-1), /trajectory md: frame -1/);
});

test("requests for frames of a block in flight share that request", async () => {
  const gate = deferred<void>();
  const server = fakeServer(10, 200, async () => {
    await gate.promise;
    return undefined;
  });
  const stream = new FrameStream({ name: "md", atoms: 10, frames: 200, fetch: server.fetch });
  const waiting = [stream.frame(0), stream.frame(5), stream.frame(63)];
  stream.prefetch(20);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(server.calls.length, 1);
  gate.resolve();
  const frames = await Promise.all(waiting);
  assert.deepEqual(frames.map((f) => f[0]), [0, 5, 63]);
  assert.equal(server.calls.length, 1);
  stream.prefetch(64); // the next block, once
  stream.prefetch(70);
  await stream.frame(65);
  assert.deepEqual(server.calls.map((c) => c.start), [0, 64]);
});

test("blocks are evicted least recently used first, beyond the budget", async () => {
  const natom = 1000; // 64 frames per block, 768,000 bytes
  const block = 64 * natom * 12;
  const server = fakeServer(natom, 256);
  assert.equal(new FrameStream({ name: "md", atoms: natom, frames: 256, fetch: server.fetch }).budget, CACHE_BYTES);
  assert.equal(CACHE_BYTES, 512 * 1024 * 1024);
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 256, fetch: server.fetch, budget: 2 * block });
  await stream.frame(0);
  await stream.frame(64);
  await stream.frame(3); // block 0 is now the most recently used
  assert.deepEqual(stream.cachedBlocks, [1, 0]);
  await stream.frame(130); // block 2 pushes out block 1
  assert.deepEqual(stream.cachedBlocks, [0, 2]);
  assert.equal(stream.cachedBytes, 2 * block);
  assert.equal(server.calls.length, 3);
  await stream.frame(10);
  assert.equal(server.calls.length, 3); // block 0 stayed
  assert.equal((await stream.frame(100))[0], 100); // block 1 again, from the server
  assert.equal(server.calls.length, 4);
  assert.deepEqual(stream.cachedBlocks, [0, 1]);
});

test("a block alone over the budget is still kept", async () => {
  const natom = 1000;
  const server = fakeServer(natom, 128);
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 128, fetch: server.fetch, budget: 1000 });
  await stream.frame(0);
  assert.deepEqual(stream.cachedBlocks, [0]);
  assert.equal(stream.cachedBytes, 64 * natom * 12);
  await stream.frame(1);
  assert.equal(server.calls.length, 1);
  await stream.frame(64);
  assert.deepEqual(stream.cachedBlocks, [1]);
  assert.equal(stream.cachedBytes, 64 * natom * 12);
});

test("a failed request rejects, is not cached, and a later request retries", async () => {
  const server = fakeServer(10, 100, (call, index) => {
    if (index === 0) return new Response("no", { status: 500 });
    if (index === 1) throw new TypeError("Failed to fetch");
    return undefined;
  });
  const stream = new FrameStream({ name: "md", atoms: 10, frames: 100, fetch: server.fetch });
  await assert.rejects(stream.frame(5), (e: Error) => /trajectory md/.test(e.message) && /frames 0\.\.63/.test(e.message) && /500/.test(e.message));
  assert.equal(stream.cachedBytes, 0);
  await assert.rejects(stream.frame(5), (e: Error) => e instanceof Error && /trajectory md: frames 0\.\.63/.test(e.message) && /Failed to fetch/.test(e.message));
  assert.equal(stream.cachedBytes, 0);
  assert.equal((await stream.frame(5))[0], 5);
  assert.equal(server.calls.length, 3);
});

test("a reply with the wrong frame count or length is refused", async () => {
  const natom = 10;
  const replies: Response[] = [
    new Response(frameBody(natom, 64, 36), { headers: { "X-Vitrall-Frames": "35" } }),
    new Response(frameBody(natom, 64, 36)),
    new Response(frameBody(natom, 64, 35), { headers: { "X-Vitrall-Frames": "36" } }),
    new Response(new ArrayBuffer(36 * natom * 12 + 4), { headers: { "X-Vitrall-Frames": "36" } }),
  ];
  const server = fakeServer(natom, 100, (_call, index) => replies[index]);
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 100, fetch: server.fetch });
  await assert.rejects(stream.frame(70), /trajectory md: frames 64\.\.99: the server sent 35 frames, expected 36/);
  await assert.rejects(stream.frame(70), /trajectory md: frames 64\.\.99: the server sent no frames, expected 36/);
  await assert.rejects(stream.frame(70), /trajectory md: frames 64\.\.99: the server sent 4200 bytes, expected 4320/);
  await assert.rejects(stream.frame(70), /trajectory md: frames 64\.\.99: the server sent 4324 bytes, expected 4320/);
  assert.equal(stream.cachedBytes, 0);
  assert.equal((await stream.frame(70))[0], 70);
  assert.equal(server.calls.length, 5);
});

/** An answer of m frames from `start`, with X-Vitrall-Times when `times` is given. */
function timedReply(natom: number, start: number, m: number, times?: string): Response {
  return new Response(frameBody(natom, start, m),
    { headers: { "X-Vitrall-Frames": String(m), ...(times === undefined ? {} : { "X-Vitrall-Times": times }) } });
}

/** Frame k's time in the tests below: uneven, and few of them short in decimals. */
const timeOf = (k: number) => Math.fround(7.3 + k * 0.1 + (k % 7) * 0.013);
const timesOf = (start: number, m: number) => Array.from({ length: m }, (_, j) => timeOf(start + j));

test("the times come with the blocks, exact, and stay when the cache lets a block go; none is guessed", async () => {
  const natom = 1000, frames = 200; // 64 frames per block, one block in the budget
  const server = fakeServer(natom, frames, (call) => {
    const m = Math.min(call.count, frames - call.start);
    return timedReply(natom, call.start, m, timesOf(call.start, m).join(","));
  });
  const stream = new FrameStream({ name: "md", atoms: natom, frames, time: timeOf(0), fetch: server.fetch,
    budget: 64 * natom * 12 });
  assert.equal(stream.time(0), timeOf(0)); // the scene's header gave it
  assert.throws(() => stream.time(1), /trajectory md: the time of frame 1 has not come/);
  const loading = stream.frame(5);
  assert.throws(() => stream.time(5), /trajectory md: the time of frame 5 has not come/);
  await loading;
  assert.deepEqual(Array.from({ length: 64 }, (_, k) => stream.time(k)), timesOf(0, 64));
  assert.throws(() => stream.time(64), /has not come/);
  await stream.ready(199);
  assert.deepEqual(stream.cachedBlocks, [3]); // block 0 was let go
  assert.deepEqual([0, 5, 63, 192, 199].map((k) => stream.time(k)), [0, 5, 63, 192, 199].map(timeOf));
  assert.throws(() => stream.time(100), /has not come/);
  assert.throws(() => stream.time(200), /trajectory md: frame 200 is not in 0\.\.199/);
  assert.equal(server.calls.length, 2); // asking for a time asks the server for nothing
});

test("a file without times has none for any frame, before and after its block comes", async () => {
  const server = fakeServer(10, 100);
  const stream = new FrameStream({ name: "md", atoms: 10, frames: 100, time: null, fetch: server.fetch });
  assert.deepEqual([stream.time(0), stream.time(70)], [null, null]);
  await stream.frame(70);
  assert.equal(stream.time(70), null);
  assert.throws(() => stream.time(100), /trajectory md: frame 100 is not in 0\.\.99/);
});

test("a reply whose times are missing, too few, too many or not numbers is refused", async () => {
  const natom = 10, good = timesOf(64, 36);
  const but = (text: string) => [...good.slice(0, 35), text].join(",");
  const cases: [string | undefined, RegExp][] = [
    [undefined, /trajectory md: frames 64\.\.99: the server sent no times, expected 36/],
    [good.slice(0, 35).join(","), /trajectory md: frames 64\.\.99: the server sent 35 times, expected 36/],
    [[...good, 1].join(","), /the server sent 37 times, expected 36/],
    ["", /the server sent 1 times, expected 36/],
    [but("nan"), /the server sent 'nan' for a time/],
    [but("inf"), /the server sent 'inf' for a time/],
    [but("Infinity"), /the server sent 'Infinity' for a time/],
    [but(""), /the server sent '' for a time/],
    [but("1.5 ps"), /the server sent '1\.5 ps' for a time/],
  ];
  const server = fakeServer(natom, 100, (_call, index) =>
    timedReply(natom, 64, 36, index < cases.length ? cases[index][0] : good.join(",")));
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 100, time: timeOf(0), fetch: server.fetch });
  for (const [, message] of cases) {
    await assert.rejects(stream.frame(70), message);
    assert.equal(stream.cachedBytes, 0);
    assert.throws(() => stream.time(70), /has not come/);
  }
  assert.equal((await stream.frame(70))[0], 70); // a later request asks again
  assert.equal(stream.time(70), timeOf(70));
});

/** Frame k's cell in the tests below: it breathes, few of its numbers short in decimals. */
const cellOf = (k: number) => [80 + k / 3, 81 + k / 7, 82 + (k % 5) * 0.1, 90, 109.4712206, 70 + k / 9];
const cellsOf = (start: number, m: number) => Array.from({ length: m }, (_, j) => cellOf(start + j)).flat();

/** An answer of m frames from `start`, with X-Vitrall-Cells when `cells` is given, and no times. */
function celledReply(natom: number, start: number, m: number, cells?: string): Response {
  return new Response(frameBody(natom, start, m),
    { headers: { "X-Vitrall-Frames": String(m), ...(cells === undefined ? {} : { "X-Vitrall-Cells": cells }) } });
}

test("the cells come with the blocks, exact, and stay when the cache lets a block go; none is another frame's", async () => {
  const natom = 1000, frames = 200; // 64 frames per block, one block in the budget
  const server = fakeServer(natom, frames, (call) => {
    const m = Math.min(call.count, frames - call.start);
    return celledReply(natom, call.start, m, cellsOf(call.start, m).join(","));
  });
  const stream = new FrameStream({ name: "md", atoms: natom, frames, cell: cellOf(0), fetch: server.fetch,
    budget: 64 * natom * 12 });
  assert.deepEqual(stream.cell(0), cellOf(0)); // the scene's header gave it
  assert.throws(() => stream.cell(1), /trajectory md: the cell of frame 1 has not come/);
  const loading = stream.frame(5);
  assert.throws(() => stream.cell(5), /trajectory md: the cell of frame 5 has not come/);
  await loading;
  assert.deepEqual(Array.from({ length: 64 }, (_, k) => stream.cell(k)), Array.from({ length: 64 }, (_, k) => cellOf(k)));
  assert.throws(() => stream.cell(64), /has not come/);
  await stream.ready(199);
  assert.deepEqual(stream.cachedBlocks, [3]); // block 0 was let go
  for (const k of [0, 5, 63, 192, 199]) assert.deepEqual(stream.cell(k), cellOf(k));
  assert.throws(() => stream.cell(100), /has not come/);
  assert.throws(() => stream.cell(200), /trajectory md: frame 200 is not in 0\.\.199/);
  assert.equal(stream.time(199), null); // a file with a cell may have no times
  assert.equal(server.calls.length, 2); // asking for a cell asks the server for nothing
});

test("a file without a cell has none for any frame, before and after its block comes", async () => {
  const server = fakeServer(10, 100);
  const stream = new FrameStream({ name: "md", atoms: 10, frames: 100, cell: null, fetch: server.fetch });
  assert.deepEqual([stream.cell(0), stream.cell(70)], [null, null]);
  await stream.frame(70);
  assert.equal(stream.cell(70), null);
  assert.throws(() => stream.cell(100), /trajectory md: frame 100 is not in 0\.\.99/);
});

test("a reply whose cells are missing, too few or too many is refused", async () => {
  const natom = 10, good = cellsOf(64, 36);
  const cases: [string | undefined, RegExp][] = [
    [undefined, /trajectory md: frames 64\.\.99: the server sent no cells, expected 36/],
    [good.slice(0, 35 * 6).join(","), /frames 64\.\.99: the server sent 210 numbers for the cells, expected 216/],
    [good.slice(1).join(","), /the server sent 215 numbers for the cells, expected 216/],
    [[...good, 1].join(","), /the server sent 217 numbers for the cells, expected 216/],
    ["", /the server sent 1 numbers for the cells, expected 216/],
  ];
  const server = fakeServer(natom, 100, (_call, index) =>
    celledReply(natom, 64, 36, index < cases.length ? cases[index][0] : good.join(",")));
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 100, cell: cellOf(0), fetch: server.fetch });
  for (const [, message] of cases) {
    await assert.rejects(stream.frame(70), message);
    assert.equal(stream.cachedBytes, 0);
    assert.throws(() => stream.cell(70), /has not come/);
  }
  assert.equal((await stream.frame(70))[0], 70); // a later request asks again
  assert.deepEqual(stream.cell(70), cellOf(70));
});

test("a cell with a value that is no finite number is kept as it came, its block and the other cells with it", async () => {
  const values = cellsOf(0, 10).map(String);
  values[3 * 6] = "nan"; // as Python writes them
  values[4 * 6 + 2] = "-inf";
  values[5 * 6 + 1] = "";
  const server = fakeServer(10, 10, () => celledReply(10, 0, 10, values.join(",")));
  const stream = new FrameStream({ name: "md", atoms: 10, frames: 10, cell: cellOf(0), fetch: server.fetch });
  assert.equal((await stream.frame(3))[0], 3);
  for (const [k, at] of [[3, 0], [4, 2], [5, 1]]) {
    const cell = stream.cell(k)!;
    assert.equal(cell.length, 6);
    assert.deepEqual(cell.map((v) => Number.isFinite(v)), cell.map((_, i) => i !== at));
  }
  assert.deepEqual(stream.cell(2), cellOf(2));
  assert.deepEqual(stream.cell(6), cellOf(6));
});

test("a stream of a run of any length takes no memory for the frames that have not come", () => {
  const frames = 2 ** 40; // an array of a number each would be refused
  const stream = new FrameStream({ name: "md", atoms: 10, frames, time: 0, cell: cellOf(0), fetch: fakeServer(1, 1).fetch });
  assert.equal(stream.time(0), 0);
  assert.throws(() => stream.time(frames - 1), /has not come/);
  assert.throws(() => stream.cell(frames - 1), /has not come/);
});

test("rest and dispose abort what is on its way and hold no frame; one keeps the times and reads again, the other serves nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { stream, asked, answer, seek } = heavyStream();
  await seek(70);
  const waiting = [stream.frame(130), stream.read(5)].map((p) => assert.rejects(p, /trajectory md: frames/)), left = stream.sought(20);
  assert.deepEqual(asked(), ["70+1", "128+64", "5+1", "20+1"]);
  stream.rest();
  await Promise.all([...waiting, left]);
  assert.deepEqual(asked(), ["70+1", "128+64 let go", "5+1 let go", "20+1 let go"]);
  assert.deepEqual([stream.has(70), stream.cachedBytes, stream.time(70), stream.cell(70)], [false, 0, timeOf(70), cellOf(70)]);
  const again = stream.read(5), block = stream.frame(70);
  answer(4);
  answer(5);
  assert.deepEqual([(await again)[0], (await block)[0], stream.cachedBlocks], [5, 70, [1]]);
  const closed = assert.rejects(stream.frame(130), /trajectory md: frames 128\.\.191: the stream was closed/);
  stream.dispose();
  await closed;
  await assert.rejects(stream.frame(1), /trajectory md: frames 0\.\.63: the stream was closed/);
  assert.deepEqual([asked().slice(5), stream.cachedBytes], [["64+64", "128+64 let go"], 0]);
});

test("a seek overtaken by a newer seek is never shown", async () => {
  const seeker = new Seeker();
  const shown: number[] = [];
  const show = (k: number) => shown.push(k);
  const loads = new Map<number, ReturnType<typeof deferred<number>>>();
  const load = (k: number) => {
    const d = deferred<number>();
    loads.set(k, d);
    return d.promise;
  };

  // The older frame arrives last: only the newer one is shown.
  const first = seeker.seek(1, load, show);
  const second = seeker.seek(2, load, show);
  loads.get(2)!.resolve(2);
  loads.get(1)!.resolve(1);
  assert.deepEqual([await first, await second], [false, true]);
  assert.deepEqual(shown, [2]);

  // The older frame arrives first, but a newer seek has started: still not shown.
  const third = seeker.seek(3, load, show);
  const fourth = seeker.seek(4, load, show);
  loads.get(3)!.resolve(3);
  assert.equal(await third, false);
  assert.deepEqual(shown, [2]);
  loads.get(4)!.resolve(4);
  assert.equal(await fourth, true);
  assert.deepEqual(shown, [2, 4]);

  // A failure of an overtaken seek is ignored; of the latest, reported.
  const fifth = seeker.seek(5, load, show);
  const sixth = seeker.seek(6, load, show);
  loads.get(5)!.reject(new Error("five"));
  assert.equal(await fifth, false);
  loads.get(6)!.reject(new Error("six"));
  await assert.rejects(sixth, /six/);

  // cancel() overtakes every seek on its way (another scene was opened).
  const seventh = seeker.seek(7, load, show);
  seeker.cancel();
  loads.get(7)!.resolve(7);
  assert.equal(await seventh, false);
  assert.deepEqual(shown, [2, 4]);
});

test("a seek overtaken after it was loaded but before it was drawn is not drawn", async () => {
  const seeker = new Seeker();
  const staged: { k: number; id: number }[] = [];
  const drawn: number[] = [];
  // What the render loop does: draw what was staged only if its seek is still the latest.
  const draw = () => {
    for (const s of staged.splice(0)) if (seeker.current(s.id)) drawn.push(s.k);
  };
  const ready = new Map<number, ReturnType<typeof deferred<number>>>();
  const load = (k: number) => {
    const d = deferred<number>();
    ready.set(k, d);
    return d.promise;
  };
  const stage = (k: number, _value: number, id: number) => staged.push({ k, id });

  // Frame 1 is loaded and staged; a seek to 70 starts before the next drawing.
  const one = seeker.seek(1, load, stage);
  ready.get(1)!.resolve(1);
  assert.equal(await one, true);
  const seventy = seeker.seek(70, load, stage);
  draw();
  assert.deepEqual(drawn, []);
  ready.get(70)!.resolve(70);
  assert.equal(await seventy, true);
  draw();
  assert.deepEqual(drawn, [70]);

  // cancel() between staging and drawing (pause, another scene) drops the staged frame too.
  const two = seeker.seek(2, load, stage);
  ready.get(2)!.resolve(2);
  assert.equal(await two, true);
  seeker.cancel();
  draw();
  assert.deepEqual(drawn, [70]);
});

/** Records the frames taken out of the stream (by frame(), not by ready()). */
function recordTaken(stream: FrameStream): number[] {
  const taken: number[] = [];
  const frame = stream.frame.bind(stream);
  stream.frame = (k: number) => {
    taken.push(k);
    return frame(k);
  };
  return taken;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("ready() loads a frame's block into the cache and gives nothing of it", async () => {
  const natom = 1000; // 64 frames per block
  const server = fakeServer(natom, 128);
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 128, fetch: server.fetch });
  assert.equal(await stream.ready(70), undefined);
  assert.deepEqual(stream.cachedBlocks, [1]);
  assert.equal((await stream.frame(127))[0], 127);
  assert.equal(server.calls.length, 1);
  await assert.rejects(stream.ready(128), /trajectory md: frame 128 is not in 0\.\.127/);
});

test("a seek takes its frame only after its wait, from the cache, or again from the server if evicted", async () => {
  const natom = 1000; // 64 frames per block, one block in the budget
  const server = fakeServer(natom, 256);
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 256, fetch: server.fetch, budget: 64 * natom * 12 });
  const taken = recordTaken(stream);
  const waits: ReturnType<typeof deferred<void>>[] = [];
  const wait = () => {
    const d = deferred<void>();
    waits.push(d);
    return d.promise;
  };

  // Loaded and waiting (for its due time, an export): the frame is not taken yet.
  const first = seekFrame(stream, 3, () => true, wait);
  while (waits.length < 1) await tick();
  assert.deepEqual(stream.cachedBlocks, [0]);
  assert.deepEqual(taken, []);
  waits[0].resolve();
  assert.equal((await first)![0], 3);
  assert.deepEqual(taken, [3]);
  assert.equal(server.calls.length, 1);

  // Its block evicted while it waits (the seek kept nothing of it): fetched again once the wait ends.
  const second = seekFrame(stream, 5, () => true, wait);
  while (waits.length < 2) await tick();
  await stream.ready(64);
  assert.deepEqual(stream.cachedBlocks, [1]);
  waits[1].resolve();
  assert.equal((await second)![0], 5);
  assert.deepEqual(server.calls.map((c) => c.start), [0, 64, 0]);
});

test("a seek superseded while its block loads neither waits nor takes its frame", async () => {
  const gate = deferred<void>();
  const server = fakeServer(10, 100, async () => {
    await gate.promise;
    return undefined;
  });
  const stream = new FrameStream({ name: "md", atoms: 10, frames: 100, fetch: server.fetch });
  const taken = recordTaken(stream);
  let latest = true, waited = 0;
  const seek = seekFrame(stream, 70, () => latest, async () => void waited++);
  await tick();
  latest = false;
  gate.resolve();
  assert.equal(await seek, null);
  assert.equal(waited, 0);
  assert.deepEqual(taken, []);
  assert.deepEqual(stream.cachedBlocks, [1]); // the block came all the same, into the cache only
});

test("a seek superseded while it waits does not take its frame, nor fetch it again", async () => {
  const natom = 1000;
  const server = fakeServer(natom, 256);
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 256, fetch: server.fetch, budget: 64 * natom * 12 });
  const taken = recordTaken(stream);
  const exporting = deferred<void>();
  let latest = true, waiting = false;
  const seek = seekFrame(stream, 3, () => latest, () => {
    waiting = true;
    return exporting.promise;
  });
  while (!waiting) await tick();
  await stream.ready(200); // its block is evicted meanwhile
  latest = false;
  exporting.resolve();
  assert.equal(await seek, null);
  assert.deepEqual(taken, []);
  assert.deepEqual(server.calls.map((c) => c.start), [0, 192]);
});

test("seeks across many blocks during an export: only the latest takes its frame, once the export ends", async () => {
  const natom = 1000; // 64 frames per block
  const server = fakeServer(natom, 640);
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 640, fetch: server.fetch });
  const taken = recordTaken(stream);
  const seeker = new Seeker();
  const exporting = deferred<void>();
  let capturing: Promise<void> | null = exporting.promise;
  const shown: number[] = [];
  // As the view seeks: wait for the export while the seek is current, then take the frame if it still is.
  const seek = (k: number) => seeker.seek(k, (k, current) => seekFrame(stream, k, current, async () => {
    while (capturing && current()) await capturing;
  }), (k, positions) => shown.push(k + positions[0] * 1000));
  const seeks = [10, 100, 200, 300, 400, 500, 600].map(seek);
  while (server.calls.length < 7) await tick();
  await tick();
  assert.deepEqual(await Promise.all(seeks.slice(0, -1)), [false, false, false, false, false, false]);
  assert.deepEqual(taken, []); // no superseded seek took its frame, and the latest waits for the export
  capturing = null;
  exporting.resolve();
  assert.equal(await seeks[6], true);
  assert.deepEqual(taken, [600]);
  assert.deepEqual(shown, [600 + 600 * 1000]);
});

/** A stream of 200 frames whose blocks of 64 are too heavy to be asked for at once, each answer held until `answer(i)`,
 * or `answer(i, response)` in its place; aborted, a request fails as a fetch does. `asked` says what was asked for:
 * `START+COUNT`, and ` let go` if aborted. */
function heavyStream() {
  const natom = 2000, holds: ReturnType<typeof deferred<Response | undefined>>[] = [];
  const server = fakeServer(natom, 200, async (call) => {
    const held = deferred<Response | undefined>();
    holds.push(held);
    call.signal.addEventListener("abort", () => held.reject(new DOMException("aborted", "AbortError")));
    const { start } = call, m = Math.min(call.count, 200 - start);
    return await held.promise ?? new Response(frameBody(natom, start, m), { headers: { "X-Vitrall-Frames": String(m),
      "X-Vitrall-Times": timesOf(start, m).join(","), "X-Vitrall-Cells": cellsOf(start, m).join(",") } });
  });
  const stream = new FrameStream({ name: "md", atoms: natom, frames: 200, time: timeOf(0), cell: cellOf(0), fetch: server.fetch });
  const asked = () => server.calls.map((c) => `${c.start}+${c.count}${c.signal.aborted ? " let go" : ""}`);
  const answer = (i: number, response?: Response) => holds[i].resolve(response);
  /** Seek frame k, the request it makes answered. */
  const seek = async (k: number) => {
    const sought = stream.sought(k);
    answer(holds.length - 1);
    await sought;
  };
  return { stream, asked, answer, seek };
}
const refused = () => new Response("no", { status: 500 });
/** Long enough for what was answered to be read, the timers mocked or not. */
const read = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };

test("a frame sought by hand comes on its own, its time and cell kept for good, the last one's positions alone", async () => {
  const { stream, asked, seek } = heavyStream();
  assert.equal(stream.atHand(70), false);
  await seek(70);
  assert.deepEqual([asked(), stream.cachedBlocks], [["70+1"], []]);
  const frame = await stream.frame(70);
  assert.deepEqual([frame.length, frame[0], frame.at(-1)], [6000, 70, 70]);
  assert.deepEqual([stream.time(70), stream.cell(70)], [timeOf(70), cellOf(70)]);
  for (const k of [69, 71]) {
    assert.throws(() => stream.time(k), /has not come/);
    assert.throws(() => stream.cell(k), /has not come/);
  }
  await stream.sought(70); // it is there
  await seek(199);
  assert.deepEqual([stream.time(70), stream.cell(70), (await stream.frame(199))[0]], [timeOf(70), cellOf(70), 199]);
  stream.frame(70).catch(() => undefined); // its positions are not: its block is asked for
  assert.deepEqual(asked(), ["70+1", "199+1", "64+64"]);
  await assert.rejects(stream.sought(200), /trajectory md: frame 200 is not in 0\.\.199/);
  stream.dispose();
});

test("a frame sought by hand is at hand with its block cached, or where a block is small or a single frame", async () => {
  const { stream, asked, answer } = heavyStream();
  const block = stream.ready(130);
  assert.equal(stream.atHand(131), false); // on its way only
  answer(0);
  await block;
  await stream.sought(131);
  assert.deepEqual([stream.atHand(131), stream.atHand(127), asked()], [true, false, ["128+64"]]);
  const of = (atoms: number) => new FrameStream({ name: "md", atoms, frames: 200, fetch: fakeServer(atoms, 200).fetch });
  assert.deepEqual([1365, 1366, 1_398_101, 1_398_102].map((atoms) => of(atoms).atHand(9)), [true, false, false, true]);
  const small = of(1000);
  await small.sought(70);
  assert.deepEqual(small.cachedBlocks, [1]);
});

test("a frame asked for on its own is let go as another is sought, without an error; the same one is asked for once", async () => {
  const { stream, asked, answer } = heavyStream();
  const first = [stream.sought(10), stream.sought(10)];
  const second = stream.sought(100);
  assert.deepEqual(await Promise.all(first), [undefined, undefined]);
  assert.deepEqual(asked(), ["10+1 let go", "100+1"]);
  answer(1);
  await second;
  assert.throws(() => stream.time(10), /has not come/);
  const last = stream.sought(20);
  stream.dispose();
  await last; // let go too
  await assert.rejects(stream.sought(100), /the stream was closed/);
  assert.deepEqual(asked(), ["10+1 let go", "100+1", "20+1 let go"]);
});

test("the block follows once the seeks stayed in it and the frame sought is there; left, it is let go", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { stream, asked, answer, seek } = heavyStream();
  await seek(70);
  t.mock.timers.tick(STAY_MS - 1);
  const next = stream.sought(75); // the time counts from the first of them
  t.mock.timers.tick(1);
  assert.deepEqual(asked(), ["70+1", "75+1"]); // it would only delay the frame
  answer(1);
  await next;
  assert.deepEqual(asked().slice(2), ["64+64"]);
  await seek(10);
  assert.deepEqual(asked().slice(2), ["64+64 let go", "10+1"]);
  t.mock.timers.tick(STAY_MS - 1);
  await seek(80); // back, the time counts anew
  t.mock.timers.tick(STAY_MS - 1);
  assert.equal(asked().length, 5);
  t.mock.timers.tick(1);
  answer(5);
  await read();
  assert.deepEqual([asked().slice(4), stream.cachedBlocks], [["80+1", "64+64"], [1]]);
});

test("a block stayed in comes whole when anyone else wants it by the time it is left; else they get one of their own", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const want of ["frame", "ready", "prefetch"] as const) {
    const { stream, asked, answer, seek } = heavyStream();
    await seek(70);
    t.mock.timers.tick(STAY_MS);
    const wanted = stream[want](90);
    await seek(10);
    assert.deepEqual(asked(), ["70+1", "64+64", "10+1"], want);
    answer(1);
    await wanted;
    assert.equal((await stream.frame(90))[0], 90);
    assert.equal(asked().length, 3);
  }
  const { stream, asked, answer, seek } = heavyStream();
  await seek(70);
  t.mock.timers.tick(STAY_MS);
  await seek(10);
  const late = stream.frame(90);
  assert.deepEqual(asked(), ["70+1", "64+64 let go", "10+1", "64+64"]);
  answer(3);
  assert.equal((await late)[0], 90);
});

test("a frame sought whose block comes first is there with it, and is let go on its own; if one fails, the other brings it", async () => {
  const { stream, asked, answer } = heavyStream();
  stream.prefetch(64);
  const first = stream.sought(70);
  answer(0);
  await first;
  assert.deepEqual([asked(), stream.time(70), stream.cell(70)], [["64+64", "70+1 let go"], timeOf(70), cellOf(70)]);
  stream.prefetch(0);
  const second = stream.sought(5); // the frame on its own fails
  answer(3, refused());
  await read();
  answer(2);
  await second;
  assert.equal((await stream.frame(5))[0], 5);
  const block = stream.ready(128), third = stream.sought(130); // the block does
  answer(4, refused());
  await assert.rejects(block, /frames 128\.\.191: the server answered 500/);
  answer(5);
  await third;
  assert.equal((await stream.frame(130))[0], 130);
});

test("a frame that fails on its own is an error, and its block is not asked for; a block stayed in that fails is none", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { stream, asked, answer, seek } = heavyStream();
  const failed = stream.sought(70);
  answer(0, refused());
  await assert.rejects(failed, /trajectory md: frames 70\.\.70: the server answered 500/);
  t.mock.timers.tick(STAY_MS);
  assert.deepEqual(asked(), ["70+1"]);
  await seek(71);
  answer(2, refused());
  await read();
  await seek(72); // still on its own, and then the block again
  assert.deepEqual(asked(), ["70+1", "71+1", "64+64", "72+1", "64+64"]);
});
