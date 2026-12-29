import assert from "node:assert/strict";
import { test } from "node:test";
import { answerRemote, type RemoteAnswer } from "../src/app/remote_commands.ts";
import type { CommandResult } from "../src/session/commands.ts";
import { Superseded } from "../src/session/scene_commands.ts";

/** A post that records what it is given. */
function recorder() {
  const posts: [string, RemoteAnswer][] = [];
  const post = (path: string, body: RemoteAnswer) => {
    posts.push([path, body]);
    return Promise.resolve();
  };
  return { posts, post };
}

/** A run that records its lines and gives result, and the load the line started, if any. */
function runner(result: CommandResult | null, load: Promise<unknown> | null = null) {
  const lines: string[] = [];
  const run = (line: string) => {
    lines.push(line);
    return { result, load };
  };
  return { lines, run };
}

/** A promise, settled by hand. */
function held<T>() {
  let resolve: (value: T) => void = () => {}, reject: (reason: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => { [resolve, reject] = [yes, no]; });
  return { promise, resolve, reject };
}
/** Until every promise settled by now has been followed. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Lines whose first word is open, add or close, in any case. */
const OPENING = ["open path", "OPEN path", "  Open path", "add dna", "Add dna", "close path", "CLOSE path"];

test("answerRemote answers open, add and close once their load is done, with the text of the line", async () => {
  for (const line of OPENING) {
    const { posts, post } = recorder();
    const load = held<unknown>();
    const answered = answerRemote({ id: "abc", line }, runner({ ok: true, text: "opening path" }, load.promise).run, post);
    await settled();
    assert.deepEqual(posts, [], line); // nothing posted while it loads
    load.resolve(undefined);
    await answered;
    assert.deepEqual(posts, [["/api/command/abc", { ok: true, text: "opening path" }]], line);
  }
});

test("answerRemote answers open, add and close whose load fails with the error's message at 0, once", async () => {
  for (const line of OPENING) {
    const { posts, post } = recorder();
    const load = held<unknown>();
    const answered = answerRemote({ id: "abc", line }, runner({ ok: true, text: "opening path" }, load.promise).run, post);
    await settled();
    assert.deepEqual(posts, [], line);
    load.reject(new Error("path: geometry 1 is not whole"));
    await answered;
    assert.deepEqual(posts, [["/api/command/abc", { ok: false, position: 0, message: "path: geometry 1 is not whole" }]], line);
  }
});

/** The answer to a line whose load is ended by `end`, nothing being posted before. */
async function answered(line: string, text: string, end: (load: ReturnType<typeof held<unknown>>) => void) {
  const { posts, post } = recorder(), load = held<unknown>();
  const done = answerRemote({ id: "abc", line }, runner({ ok: true, text }, load.promise).run, post);
  await settled();
  assert.deepEqual(posts, [], line);
  end(load);
  await done;
  assert.equal(posts.length, 1);
  return posts[0][1];
}

test("answerRemote answers a pose, a frame and a step once they are shown, and fails them as they fail", async () => {
  for (const [line, text] of [["pose 4", "pose 4"], ["frame 200", "frame 200 / 1000"], ["step 20", "step 20"]]) {
    assert.deepEqual(await answered(line, text, (load) => load.resolve(3)), { ok: true, text });
    assert.deepEqual(await answered(line, text, (load) => load.reject(new Error("the server answered 500"))),
      { ok: false, position: 0, message: "the server answered 500" });
  }
});

test("answerRemote fails a pose or a frame that another took the place of, with the number the line came to", async () => {
  const overtaken = (line: string, text: string) => answered(line, text, (load) => load.resolve(null));
  const why = (message: string) => ({ ok: false, position: 0, message });
  assert.deepEqual(await overtaken("frame 12", "frame 12 / 400"), why("frame 12 was not shown"));
  assert.deepEqual(await overtaken("Pose next", "pose 3"), why("pose 3 was not shown"));
});

test("answerRemote says of an opening overtaken what it is", async () => {
  assert.deepEqual(await answered("open path", "opening path", (load) => load.reject(new Superseded("path"))),
    { ok: false, position: 0, message: "opening path was superseded" });
});

test("answerRemote answers at once a line that starts nothing: a step at an end of the run", async () => {
  const { posts, post } = recorder();
  await answerRemote({ id: "abc", line: "step 5" }, runner({ ok: true, text: "step 5" }).run, post);
  assert.deepEqual(posts, [["/api/command/abc", { ok: true, text: "step 5" }]]);
});

test("answerRemote says where in the line its later answer is refused", async () => {
  const { posts, post } = recorder();
  const later = Promise.resolve<CommandResult>({ ok: false, position: 13, message: "no engine" });
  await answerRemote({ id: "abc", line: "interactions resn UNL" }, runner({ ok: true, text: "asking…", later }).run, post);
  assert.deepEqual(posts, [["/api/command/abc", { ok: false, position: 13, message: "no engine" }]]);
});

test("answerRemote answers at once an open that is refused, or that starts no load", async () => {
  const { posts, post } = recorder();
  const refused: CommandResult = { ok: false, position: 5, message: "no scene 'nope'" };
  await answerRemote({ id: "a", line: "open nope" }, runner(refused, new Promise(() => undefined)).run, post);
  await answerRemote({ id: "b", line: "open 4G73" }, runner({ ok: true, text: "downloading 4G73" }).run, post);
  assert.deepEqual(posts, [["/api/command/a", refused], ["/api/command/b", { ok: true, text: "downloading 4G73" }]]);
});

test("answerRemote answers an open that waited its turn with its own answer, once its load is done", async () => {
  const { posts, post } = recorder();
  const later = held<CommandResult>(), load = held<unknown>();
  const { run } = runner({ ok: true, text: "waiting", later: later.promise }, load.promise);
  const answered = answerRemote({ id: "abc", line: "open path" }, run, post);
  later.resolve({ ok: true, text: "opening path" });
  await settled();
  assert.deepEqual(posts, []);
  load.resolve(undefined);
  await answered;
  assert.deepEqual(posts, [["/api/command/abc", { ok: true, text: "opening path" }]]);
});

test("answerRemote runs the line and posts an ok result's text", async () => {
  const { posts, post } = recorder();
  const { lines, run } = runner({ ok: true, text: "selected 12 atoms" });
  await answerRemote({ id: "abc", line: "select all" }, run, post);
  assert.deepEqual(lines, ["select all"]);
  assert.deepEqual(posts, [["/api/command/abc", { ok: true, text: "selected 12 atoms" }]]);
});

test("answerRemote posts a failed result with its position and message", async () => {
  const { posts, post } = recorder();
  const { run } = runner({ ok: false, position: 7, message: "unknown keyword 'foo'" });
  await answerRemote({ id: "abc", line: "select foo" }, run, post);
  assert.deepEqual(posts, [["/api/command/abc", { ok: false, position: 7, message: "unknown keyword 'foo'" }]]);
});

test("answerRemote answers a blank line (null) as an empty line at 0", async () => {
  const { posts, post } = recorder();
  const { lines, run } = runner(null);
  await answerRemote({ id: "abc", line: "   " }, run, post);
  assert.deepEqual(lines, ["   "]);
  assert.deepEqual(posts, [["/api/command/abc", { ok: false, position: 0, message: "empty line" }]]);
});

test("answerRemote answers a run that throws with the error's message at 0", async () => {
  const { posts, post } = recorder();
  const run = () => {
    throw new Error("no scene open");
  };
  await answerRemote({ id: "abc", line: "zoom all" }, run, post);
  assert.deepEqual(posts, [["/api/command/abc", { ok: false, position: 0, message: "no scene open" }]]);
});

test("answerRemote awaits a result's later answer and posts it, not the first one", async () => {
  const { posts, post } = recorder();
  let resolve: (result: CommandResult) => void = () => {};
  const later = new Promise<CommandResult>((r) => { resolve = r; });
  const { run } = runner({ ok: true, text: "png figure.png · 640×360 · saving…", later });
  const answered = answerRemote({ id: "abc", line: "png figure 640 360" }, run, post);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(posts, []); // nothing posted before the final answer
  resolve({ ok: true, text: "png figure.png · 640×360 · saved /inbox/figure.png" });
  await answered;
  assert.deepEqual(posts, [["/api/command/abc", { ok: true, text: "png figure.png · 640×360 · saved /inbox/figure.png" }]]);
});

test("answerRemote posts a later error as the answer, and a later that rejects as its message at 0", async () => {
  const { posts, post } = recorder();
  const failed = runner({ ok: true, text: "saving…",
    later: Promise.resolve({ ok: false, position: 0, message: "figure.png not saved: device lost" }) });
  await answerRemote({ id: "a", line: "png figure" }, failed.run, post);
  const rejected = runner({ ok: true, text: "saving…", later: Promise.reject(new Error("offline")) });
  await answerRemote({ id: "b", line: "png figure" }, rejected.run, post);
  assert.deepEqual(posts, [
    ["/api/command/a", { ok: false, position: 0, message: "figure.png not saved: device lost" }],
    ["/api/command/b", { ok: false, position: 0, message: "offline" }],
  ]);
});

test("answerRemote ignores an event that is not {id, line} with strings", async () => {
  const { posts, post } = recorder();
  const { lines, run } = runner({ ok: true, text: "" });
  for (const event of [null, undefined, "select all", 3, [], {}, { id: "abc" }, { line: "select all" },
    { id: 1, line: "select all" }, { id: "abc", line: 2 }, { id: null, line: "select all" }]) {
    await answerRemote(event, run, post);
  }
  assert.deepEqual(lines, []);
  assert.deepEqual(posts, []);
});

test("answerRemote percent-encodes the id in the path", async () => {
  const { posts, post } = recorder();
  const { run } = runner({ ok: true, text: "done" });
  await answerRemote({ id: "a/b ?#%é", line: "zoom all" }, run, post);
  assert.deepEqual(posts, [[`/api/command/${encodeURIComponent("a/b ?#%é")}`, { ok: true, text: "done" }]]);
  assert.equal(posts[0][0], "/api/command/a%2Fb%20%3F%23%25%C3%A9");
});

test("answerRemote logs a post that rejects and does not throw", async (t) => {
  const logged: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logged.push(...args); });
  const failure = new Error("POST /api/command/abc: 404");
  const { run } = runner({ ok: true, text: "done" });
  await answerRemote({ id: "abc", line: "zoom all" }, run, () => Promise.reject(failure));
  assert.deepEqual(logged, [failure]);
});

test("answerRemote logs a post that throws at once and does not throw", async (t) => {
  const logged: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logged.push(...args); });
  const failure = new Error("offline");
  const { run } = runner({ ok: true, text: "done" });
  await answerRemote({ id: "abc", line: "zoom all" }, run, () => {
    throw failure;
  });
  assert.deepEqual(logged, [failure]);
});
