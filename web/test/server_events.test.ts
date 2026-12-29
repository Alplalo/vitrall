import assert from "node:assert/strict";
import { test } from "node:test";
import { followServer } from "../src/app/server_events.ts";

/** Let what was sent be read, and the promises that wait for it run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a command line waits until the files stand together, in its order; an entry added is shown at once", async (t) => {
  const through = globalThis.fetch, asked: [string, unknown][] = [], done: string[] = [];
  let stream!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  globalThis.fetch = (path, init) => {
    if (path === "/api/events") {
      return Promise.resolve(new Response(new ReadableStream({ start: (c) => { stream = c; } })));
    }
    if (path !== "/api/scenes") asked.push([String(path), JSON.parse(String(init?.body))]);
    return Promise.resolve(Response.json([]));
  };
  t.after(() => {
    globalThis.fetch = through;
    Reflect.deleteProperty(globalThis, "location");
  });
  const send = (kind: string, data: unknown) =>
    stream.enqueue(new TextEncoder().encode(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`));

  let stand: () => void = () => undefined;
  followServer({
    list: ({ name }) => { done.push(`list ${name}`); },
    show: (line) => { done.push(line); },
    run: (line) => {
      done.push(line);
      return { result: { ok: true, text: `ran ${line}` }, load: null };
    },
    together: new Promise<void>((resolve) => { stand = resolve; }),
  });
  await settle();
  send("command", { id: "a", line: "objects" });
  send("command", { id: "b", line: "select nucleic" });
  send("library", { name: "1BNA", kind: "structure", add: true });
  await settle();
  assert.deepEqual(done.splice(0), ["list 1BNA", "add 1BNA"]);
  assert.deepEqual(asked, []);

  stand();
  await settle();
  assert.deepEqual(done.splice(0), ["objects", "select nucleic"]);
  assert.deepEqual(asked.splice(0), [["/api/command/a", { ok: true, text: "ran objects" }],
    ["/api/command/b", { ok: true, text: "ran select nucleic" }]]);

  send("command", { id: "c", line: "zoom" }); // together by now
  await settle();
  assert.deepEqual(done, ["zoom"]);
  assert.deepEqual(asked, [["/api/command/c", { ok: true, text: "ran zoom" }]]);
});
