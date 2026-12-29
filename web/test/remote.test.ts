import assert from "node:assert/strict";
import { test } from "node:test";
import { EventParser, type StreamEvent, subscribeEvents } from "../src/net/remote.ts";

/** What the server writes: its first comment, two 'library' events and a ping. */
const STREAM = ": vitrall\n\n" +
  'event: library\ndata: {"name":"lipid","kind":"structure"}\n\n' +
  ": ping\n\n" +
  'event: library\ndata: {"name":"dock","kind":"poses"}\n\n';
const EVENTS: StreamEvent[] = [
  { kind: "library", data: { name: "lipid", kind: "structure" } },
  { kind: "library", data: { name: "dock", kind: "poses" } },
];

test("EventParser reads an event's kind and its data as JSON", () => {
  const parser = new EventParser();
  assert.deepEqual(parser.push('event: library\ndata: {"name":"a","kind":"trajectory"}\n\n'),
    [{ kind: "library", data: { name: "a", kind: "trajectory" } }]);
});

test("EventParser returns each event once, when its blank line comes", () => {
  const parser = new EventParser();
  assert.deepEqual(parser.push('event: library\ndata: {"a":1}\n'), []);
  assert.deepEqual(parser.push("\n"), [{ kind: "library", data: { a: 1 } }]);
  assert.deepEqual(parser.push('data: 2\n\nevent: x\ndata: 3\n\n'), [{ kind: "message", data: 2 },
    { kind: "x", data: 3 }]);
  assert.deepEqual(parser.push(""), []);
});

test("EventParser reads text split anywhere", () => {
  for (let i = 0; i <= STREAM.length; i++) {
    const parser = new EventParser();
    assert.deepEqual([...parser.push(STREAM.slice(0, i)), ...parser.push(STREAM.slice(i))], EVENTS, `split at ${i}`);
  }
  const parser = new EventParser();
  assert.deepEqual(Array.from(STREAM).flatMap((c) => parser.push(c)), EVENTS);
});

test("EventParser reads CRLF line ends, also split between the CR and the LF", () => {
  const crlf = STREAM.replaceAll("\n", "\r\n");
  assert.deepEqual(new EventParser().push(crlf), EVENTS);
  for (let i = 0; i <= crlf.length; i++) {
    const parser = new EventParser();
    assert.deepEqual([...parser.push(crlf.slice(0, i)), ...parser.push(crlf.slice(i))], EVENTS, `split at ${i}`);
  }
  const mixed = 'event: library\r\ndata: {"a":1}\n\r\n';
  assert.deepEqual(new EventParser().push(mixed), [{ kind: "library", data: { a: 1 } }]);
});

test("EventParser skips comment lines, and counts them", () => {
  const parser = new EventParser();
  assert.equal(parser.comments, 0);
  assert.deepEqual(parser.push(": vitrall\n\n"), []);
  assert.equal(parser.comments, 1);
  assert.deepEqual(parser.push(': ping\n\n:\nevent: library\n: within an event\ndata: {"a":1}\n\n'),
    [{ kind: "library", data: { a: 1 } }]);
  assert.equal(parser.comments, 4);
});

test("EventParser joins several data lines with '\\n'", () => {
  assert.deepEqual(new EventParser().push("event: e\ndata: [1,\ndata: 2]\n\n"), [{ kind: "e", data: [1, 2] }]);
  // '1\n2' is not JSON (joined without the '\n', it would be 12)
  assert.deepEqual(new EventParser().push("data: 1\ndata: 2\n\n"), []);
});

test("EventParser drops one space after the colon, no more, and none is needed", () => {
  assert.deepEqual(new EventParser().push('event:library\ndata:{"a":1}\n\n'), [{ kind: "library", data: { a: 1 } }]);
  assert.deepEqual(new EventParser().push("event:  library\ndata: 1\n\n"), [{ kind: " library", data: 1 }]);
});

test("EventParser names an event without an 'event:' line 'message'", () => {
  assert.deepEqual(new EventParser().push('data: {"a":1}\n\n'), [{ kind: "message", data: { a: 1 } }]);
  // the kind belongs to one event only
  assert.deepEqual(new EventParser().push("event: library\ndata: 1\n\ndata: 2\n\n"),
    [{ kind: "library", data: 1 }, { kind: "message", data: 2 }]);
});

test("EventParser skips events whose data is not JSON, and those without data", () => {
  const parser = new EventParser();
  assert.deepEqual(parser.push('event: library\ndata: {"name":\n\nevent: library\ndata: not json\n\n' +
    "event: library\n\nevent: library\ndata: 1\n\n"), [{ kind: "library", data: 1 }]);
});

test("EventParser ignores other fields", () => {
  assert.deepEqual(new EventParser().push("id: 7\nretry: 100\nevent: e\nother\ndata: 1\n\n"), [{ kind: "e", data: 1 }]);
});

// subscribeEvents, with a fake fetch and a fake wait.

/** A promise settled from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let the promises waiting run until cond holds; fails if it never does. */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (cond()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("timed out");
}

/** Let the promises waiting run for a while. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** An answer's body the test writes to, ended or failed by the test; an aborted request errors it, as fetch does. */
interface Body {
  write(text: string | Uint8Array<ArrayBuffer>): void;
  end(): void;
  fail(e: unknown): void;
}

interface Request {
  path: string;
  signal: AbortSignal;
  /** Answer with a 200 whose body the test writes. */
  stream(): Body;
  /** Answer with a status and no stream. */
  refuse(status: number): void;
  /** Fail, as fetch does when the server cannot be reached. */
  fail(): void;
}

/** A fake fetch, recording its requests, and a fake wait, recording its delays; each settled by the test. */
function fakes() {
  const requests: Request[] = [];
  const fetch = (path: string, init?: RequestInit): Promise<Response> => {
    const answer = deferred<Response>();
    const signal = init?.signal;
    assert.ok(signal, "the request has a signal");
    signal.addEventListener("abort", () => answer.reject(signal.reason));
    requests.push({
      path,
      signal,
      stream: () => {
        let controller!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
        const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ start: (c) => { controller = c; } });
        signal.addEventListener("abort", () => controller.error(signal.reason));
        answer.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
        return {
          write: (text) => controller.enqueue(typeof text === "string" ? new TextEncoder().encode(text) : text),
          end: () => controller.close(),
          fail: (e) => controller.error(e),
        };
      },
      refuse: (status) => answer.resolve(new Response("refused", { status })),
      fail: () => answer.reject(new TypeError("fetch failed")),
    });
    return answer.promise;
  };
  const waits: { ms: number; done: () => void }[] = [];
  const wait = (ms: number) => new Promise<void>((resolve) => { waits.push({ ms, done: resolve }); });
  return { requests, fetch, waits, wait };
}

test("subscribeEvents gets /api/events and delivers its events in order, across chunks", async () => {
  const { requests, fetch, waits, wait } = fakes();
  const got: StreamEvent[] = [];
  const stop = subscribeEvents((e) => got.push(e), { fetch, wait });
  await until(() => requests.length === 1);
  assert.equal(requests[0].path, "/api/events");
  const body = requests[0].stream();
  body.write(": vitrall\n\nevent: libr");
  body.write('ary\ndata: {"name":"lip');
  body.write('id","kind":"structure"}\n');
  await settle();
  assert.deepEqual(got, []);
  body.write('\n: ping\n\nevent: library\ndata: {"name":"dock","kind":"poses"}\n\nevent: library\ndata: {"name":"');
  // a character of several bytes, split between chunks
  const bytes = new TextEncoder().encode('é","kind":"orbital"}\n\n');
  body.write(bytes.slice(0, 1));
  body.write(bytes.slice(1));
  await until(() => got.length === 3);
  assert.deepEqual(got, [...EVENTS, { kind: "library", data: { name: "é", kind: "orbital" } }]);
  assert.equal(waits.length, 0);
  assert.equal(requests.length, 1);
  stop();
});

test("subscribeEvents connects again after each delay, the last one repeated", async () => {
  const { requests, fetch, waits, wait } = fakes();
  const stop = subscribeEvents(() => undefined, { fetch, wait });
  const expected = [1000, 2000, 5000, 10000, 30000, 30000, 30000];
  for (let i = 0; i < expected.length; i++) {
    await until(() => requests.length === i + 1);
    if (i % 3 === 0) requests[i].fail(); // unreachable
    else if (i % 3 === 1) requests[i].stream().end(); // a stream that ends before its first comment
    else requests[i].stream().fail(new TypeError("network error")); // a stream that fails
    await until(() => waits.length === i + 1);
    assert.equal(waits[i].ms, expected[i]);
    await settle();
    assert.equal(requests.length, i + 1, "no request before the wait ends");
    waits[i].done();
  }
  stop();
});

test("subscribeEvents starts the delays again once a stream delivered its first comment", async () => {
  const { requests, fetch, waits, wait } = fakes();
  const stop = subscribeEvents(() => undefined, { fetch, wait, delays: [10, 20, 30] });
  const failNext = async (ms: number) => {
    await until(() => requests.length === waits.length + 1);
    requests[requests.length - 1].fail();
    await until(() => requests.length === waits.length);
    assert.equal(waits[waits.length - 1].ms, ms);
    waits[waits.length - 1].done();
  };
  await failNext(10);
  await failNext(20);
  await failNext(30);
  await failNext(30);
  // a stream that answers, with its first comment, then ends
  await until(() => requests.length === 5);
  const body = requests[4].stream();
  body.write(": vit");
  await settle();
  body.write("rall\n\n");
  await settle();
  assert.equal(waits.length, 4);
  body.end();
  await until(() => waits.length === 5);
  assert.equal(waits[4].ms, 10);
  waits[4].done();
  await failNext(20);
  // a stream failing after its first comment starts them again too
  await until(() => requests.length === 7);
  const failing = requests[6].stream();
  failing.write(": vitrall\n\n");
  await settle();
  failing.fail(new TypeError("network error"));
  await until(() => waits.length === 7);
  assert.equal(waits[6].ms, 10);
  stop();
});

test("subscribeEvents retries a refused answer (401)", async () => {
  const { requests, fetch, waits, wait } = fakes();
  const got: StreamEvent[] = [];
  const stop = subscribeEvents((e) => got.push(e), { fetch, wait });
  await until(() => requests.length === 1);
  requests[0].refuse(401);
  await until(() => waits.length === 1);
  assert.equal(waits[0].ms, 1000);
  waits[0].done();
  await until(() => requests.length === 2);
  assert.equal(requests[1].path, "/api/events");
  requests[1].stream().write(STREAM);
  await until(() => got.length === 2);
  assert.deepEqual(got, EVENTS);
  stop();
});

test("stop() during a stream aborts the request and ends the reconnections", async () => {
  const { requests, fetch, waits, wait } = fakes();
  const got: StreamEvent[] = [];
  const stop = subscribeEvents((e) => got.push(e), { fetch, wait });
  await until(() => requests.length === 1);
  const body = requests[0].stream();
  body.write(STREAM.slice(0, STREAM.indexOf(": ping"))); // the first comment and the first event
  await until(() => got.length === 1);
  assert.equal(requests[0].signal.aborted, false);
  stop();
  assert.equal(requests[0].signal.aborted, true);
  await settle();
  assert.deepEqual(got, EVENTS.slice(0, 1));
  assert.equal(waits.length, 0);
  assert.equal(requests.length, 1);
});

test("stop() while connecting aborts the request and ends the reconnections", async () => {
  const { requests, fetch, waits, wait } = fakes();
  const stop = subscribeEvents(() => undefined, { fetch, wait });
  await until(() => requests.length === 1);
  stop();
  assert.equal(requests[0].signal.aborted, true);
  await settle();
  assert.equal(waits.length, 0);
  assert.equal(requests.length, 1);
});

test("stop() during a wait ends the reconnections", async () => {
  const { requests, fetch, waits, wait } = fakes();
  const stop = subscribeEvents(() => undefined, { fetch, wait });
  await until(() => requests.length === 1);
  requests[0].fail();
  await until(() => waits.length === 1);
  stop();
  waits[0].done();
  await settle();
  assert.equal(requests.length, 1);
  assert.equal(waits.length, 1);
});

test("an onEvent that throws is logged, and the stream goes on", async (t) => {
  const logged: unknown[] = [];
  t.mock.method(console, "error", (e: unknown) => { logged.push(e); });
  const { requests, fetch, waits, wait } = fakes();
  const got: StreamEvent[] = [];
  const failure = new Error("onEvent failed");
  const stop = subscribeEvents((e) => {
    got.push(e);
    if (got.length === 1) throw failure;
  }, { fetch, wait });
  await until(() => requests.length === 1);
  const body = requests[0].stream();
  body.write(STREAM);
  await until(() => got.length === 2);
  assert.deepEqual(got, EVENTS);
  assert.deepEqual(logged, [failure]);
  body.write('data: {"more":true}\n\n');
  await until(() => got.length === 3);
  assert.deepEqual(got[2], { kind: "message", data: { more: true } });
  assert.equal(waits.length, 0);
  assert.equal(requests.length, 1);
  stop();
});
