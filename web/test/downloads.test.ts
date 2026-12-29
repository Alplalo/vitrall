// PDB codes asked for in a window (app/downloads.ts): what comes lands where it was asked for, or is only listed, its line
// failing with the words the status line shows; over a window that stands in for the view's, and over the real openings.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { createDownloads, type DownloadsHost } from "../src/app/downloads.ts";
import { cameraPart } from "../src/app/parked.ts";
import { answerRemote, type RemoteAnswer } from "../src/app/remote_commands.ts";
import { Camera } from "../src/core/camera.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import type { Entry } from "../src/session/joining.ts";
import { Playback } from "../src/session/playback.ts";
import type { Poses } from "../src/session/pose_browser.ts";
import { Superseded } from "../src/session/scene_commands.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";

// The opening imports the orbital's shader text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A window showing that scene (null: empty), whose entries come when the test says: `come(code)`, or `refuse(code)`
 * with the server's words. `scenes` is what each scene holds, `log` what was asked of the view, in order. */
function fakeWindow(first: string | null) {
  const log: string[] = [], scenes: Record<string, string[]> = first === null ? {} : { [first]: [first] };
  const status = { textContent: "" as string | null };
  const waiting = new Map<string, { come: (entry: Entry) => void; refuse: (e: Error) => void }>();
  let shown = first, openings = 0, pending = 0;
  /** Another scene asked for, by anyone, and shown: one left before as it was. */
  const open = async (name: string) => {
    log.push(`open ${name}`);
    openings++;
    pending++;
    await tick();
    pending--;
    scenes[name] ??= [name];
    shown = name;
    status.textContent = name;
  };
  const host: DownloadsHost = {
    status,
    post: (code) => new Promise((come, refuse) => { waiting.set(code, { come, refuse }); }),
    list: ({ name }) => { log.push(`list ${name}`); },
    shown: () => shown,
    empty: () => shown === null && pending === 0,
    idle: async () => { while (pending > 0) await tick(); },
    openings: () => openings,
    ask: () => { openings++; },
    open,
    add: async (name, stopped) => {
      if (stopped()) return false;
      await tick(); // its scene is fetched
      if (stopped()) return false;
      if (shown === null) throw new Error(`nothing is open to add ${name} to`);
      scenes[shown].push(name);
      status.textContent = `added ${name}`;
      return true;
    },
  };
  return { log, scenes, status, open, downloads: createDownloads(host), shown: () => shown,
    come: (code: string) => waiting.get(code)!.come({ name: code, kind: "structure" }),
    refuse: (code: string, why: string) => waiting.get(code)!.refuse(new Error(why)) };
}

const NOT_ADDED = "4G73 is here, but the scene it was for is no longer shown: add 4G73 puts it in this one";
const NOT_OPENED = "4G73 is here, but another scene was asked for meanwhile: open 4G73 shows it";

test("add CODE adds the entry to the scene its line was run on, once it comes, and lists it", async () => {
  const w = fakeWindow("dna"), adding = w.downloads.add("4G73");
  await tick();
  assert.deepEqual(w.log, []);
  w.come("4G73");
  await adding;
  assert.deepEqual([w.scenes, w.log, w.status.textContent], [{ dna: ["dna", "4G73"] }, ["list 4G73"], "added 4G73"]);
});

test("add CODE, another scene shown as it comes, adds nothing and says so; away and back, it is added", async () => {
  const away = fakeWindow("dna"), adding = away.downloads.add("4G73");
  await away.open("tryp");
  away.come("4G73");
  await assert.rejects(adding, { message: NOT_ADDED });
  assert.deepEqual([away.scenes, away.status.textContent], [{ dna: ["dna"], tryp: ["tryp"] }, NOT_ADDED]);
  assert.deepEqual(away.log, ["open tryp", "list 4G73"]);
  const back = fakeWindow("dna"), waiting = back.downloads.add("4G73");
  await back.open("tryp");
  await back.open("dna");
  back.come("4G73");
  await waiting;
  assert.deepEqual(back.scenes, { dna: ["dna", "4G73"], tryp: ["tryp"] });
  // Asked again just before it is installed: a scene opened as its own is fetched.
  const late = fakeWindow("dna"), last = late.downloads.add("4G73");
  const opening = late.open("tryp");
  late.come("4G73");
  await Promise.all([assert.rejects(last, { message: NOT_ADDED }), opening]);
  assert.deepEqual([late.scenes, late.status.textContent], [{ dna: ["dna"], tryp: ["tryp"] }, NOT_ADDED]);
});

test("add CODE in an empty window opens it; as the first scene opens, it is added to that one", async () => {
  const empty = fakeWindow(null), opened = empty.downloads.add("4G73");
  empty.come("4G73");
  await opened;
  assert.deepEqual([empty.scenes, empty.log], [{ "4G73": ["4G73"] }, ["list 4G73", "open 4G73"]]);
  const starting = fakeWindow(null), first = starting.open("dna"), added = starting.downloads.add("4G73");
  starting.come("4G73");
  await Promise.all([first, added]);
  assert.deepEqual(starting.scenes, { dna: ["dna", "4G73"] });
});

test("open CODE opens the entry once it comes, unless another scene was asked for since", async () => {
  const w = fakeWindow("dna"), opening = w.downloads.open("4G73");
  w.come("4G73");
  await opening;
  assert.deepEqual([w.shown(), w.log], ["4G73", ["list 4G73", "open 4G73"]]);
  const other = fakeWindow("dna"), overtaken = other.downloads.open("4G73");
  await other.open("tryp");
  other.come("4G73");
  await assert.rejects(overtaken, { message: NOT_OPENED });
  assert.deepEqual([other.shown(), other.status.textContent, other.log],
    ["tryp", NOT_OPENED, ["open tryp", "list 4G73"]]);
  // An entry to add asks for no other scene.
  const adding = fakeWindow("dna"), both = [adding.downloads.open("4G73"), adding.downloads.add("1L2Y")];
  adding.come("4G73");
  await both[0];
  adding.come("1L2Y");
  await assert.rejects(both[1], { message: NOT_ADDED.replaceAll("4G73", "1L2Y") });
  assert.deepEqual([adding.shown(), adding.scenes], ["4G73", { dna: ["dna"], "4G73": ["4G73"] }]);
});

test("of two codes opened one after the other, the last asked for is shown, whichever comes first", async () => {
  for (const order of [["4G73", "1L2Y"], ["1L2Y", "4G73"]]) {
    const w = fakeWindow("dna");
    const ended = Promise.allSettled([w.downloads.open("4G73"), w.downloads.open("1L2Y")]);
    for (const code of order) {
      w.come(code);
      await tick();
      await tick();
    }
    assert.deepEqual((await ended).map((o) => (o.status === "rejected" ? o.reason.message : null)), [NOT_OPENED, null]);
    assert.deepEqual([w.shown(), w.log.filter((line) => line.startsWith("open"))], ["1L2Y", ["open 1L2Y"]]);
    if (order[0] === "1L2Y") assert.equal(w.status.textContent, NOT_OPENED);
  }
});

test("a refusal fails the line with the server's words, and shows nothing", async () => {
  for (const [first, verb] of [["dna", "open"], ["dna", "add"], [null, "add"]] as const) {
    const w = fakeWindow(first), asked = w.downloads[verb]("9XYZ");
    w.refuse("9XYZ", "9XYZ: no such entry in the PDB");
    await assert.rejects(asked, { message: "9XYZ: no such entry in the PDB" });
    assert.deepEqual([w.log, w.shown(), w.status.textContent], [[], first, ""]);
  }
});

test("`vitrall cmd` is answered, for an entry come too late, with the words the status line shows", async () => {
  for (const [verb, said] of [["open", NOT_OPENED], ["add", NOT_ADDED]] as const) {
    const w = fakeWindow("dna"), answers: RemoteAnswer[] = [];
    const answered = answerRemote({ id: "a", line: `${verb} 4g73` },
      () => ({ result: { ok: true, text: "downloading 4G73 from the RCSB PDB" }, load: w.downloads[verb]("4G73") }),
      async (_path, answer) => { answers.push(answer); });
    await w.open("tryp");
    assert.deepEqual(answers, []);
    w.come("4G73");
    await answered;
    assert.deepEqual([answers, w.status.textContent], [[{ ok: false, position: 0, message: said }], said]);
  }
});

/** A structure of one carbon, as the server sends it. */
function encoded(title: string): ArrayBuffer {
  const arrays: [string, string, ArrayBufferView][] = [["positions", "f4", new Float32Array(3)],
    ["elements", "u1", new Uint8Array([6])], ["categories", "u1", new Uint8Array(1)], ["radii", "f4", new Float32Array([1.7])],
    ["residue_index", "u4", new Uint32Array(1)], ["bonds", "u4", new Uint32Array(0)], ["atom_names", "u2", new Uint16Array(1)],
    ["residue_names", "u2", new Uint16Array(1)], ["residue_chains", "u2", new Uint16Array(1)],
    ["residue_numbers", "i4", new Int32Array(1)]];
  const header = { format: "vitrall-scene", version: 2, title, atoms: 1, bonds: 0, residues: 1,
    bounds: [[-1, -1, -1], [1, 1, 1]], box: null, categories: ["ligand"],
    names: { atoms: ["C1"], residues: ["LIG"], chains: ["A"] }, arrays: {} as Scene["header"]["arrays"] };
  const buffer = new ArrayBuffer(4096), bytes = new Uint8Array(buffer), words = new DataView(buffer);
  let offset = 2048; // past the header
  for (const [name, dtype, array] of arrays) {
    bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
    header.arrays[name] = { offset, dtype, shape: [array.byteLength / Number(dtype[1])] };
    offset += Math.ceil(array.byteLength / 8) * 8;
  }
  const text = new TextEncoder().encode(JSON.stringify(header));
  bytes.set(new TextEncoder().encode("VTRL"));
  words.setUint32(4, 2, true);
  words.setUint32(8, text.length, true);
  bytes.set(text, 12);
  return buffer;
}

/** An empty window with the real openings and their queue, no GPU: `open` as `open NAME` does, and the downloads, whose
 * entries `come` or are refused (`refuse`) when the test says. Each scene fetched waits for its `release`; `fetching`
 * resolves once it is asked for. */
async function realWindow(t: TestContext) {
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "location"); });
  const held = new Map<string, () => void>();
  t.mock.method(globalThis, "fetch", (path: string) => new Promise<Response>((resolve) => {
    const name = path.slice("/api/scene/".length);
    held.set(name, () => resolve(new Response(encoded(name))));
  }));
  const { createAtoms } = await import("../src/app/atoms.ts");
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined, element = () => ({}) as unknown as HTMLElement;
  const renderer = new Proxy({ device: { queue: { onSubmittedWorkDone: async () => undefined } } },
    { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const camera = new Camera(), session = new Session({ ...DEFAULT_STYLE }, "studio"), stage = new Stage({ redraw: none });
  const atoms = createAtoms({ renderer, camera, session, aspect: () => 1, poseBrowser: () => null,
    loaded: () => null });
  const scenes: Entry[] = ["dna", "tryp"].map((name) => ({ name, kind: "structure" }));
  const status = { textContent: "" } as HTMLElement;
  const opening: import("../src/app/opening.ts").Opening = createOpening({ renderer: atoms.renderer, camera, session, stage,
    playback: new Playback({ capturing: () => null, fps: () => 1, error: none, showPositions: none }),
    poses: { browser: null, order: "file", drop: none } as unknown as Poses, aspect: () => 1, scenes, status,
    syncButtons: none, note: none, parts: () => [opening, session, cameraPart(camera)], resetDrawn: atoms.resetDrawn,
    restyle: atoms.restyle, redraws: () => atoms.redraws, framedBounds: atoms.framedBounds, orbitalPanel: element(),
    orbitalSelect: element() as HTMLSelectElement, isoInput: element() as HTMLInputElement });
  let openings = 0;
  const open = (name: string) => {
    openings++;
    return opening.open(name);
  };
  const waiting = new Map<string, { come: (entry: Entry) => void; refuse: (e: Error) => void }>();
  const downloads = createDownloads({ status, open, openings: () => openings,
    post: (code) => new Promise((come, refuse) => { waiting.set(code, { come, refuse }); }),
    list: (entry) => { scenes.push(entry); },
    shown: () => opening.shown, empty: () => opening.empty, idle: () => stage.enqueue(async () => undefined),
    ask: () => {
      opening.overtake();
      openings++;
    },
    add: async () => false });
  const fetching = async (name: string) => {
    for (let i = 0; i < 1000 && !held.has(name); i++) await tick();
    assert.ok(held.has(name), `${name} was never fetched`);
  };
  return { opening, session, status, open, downloads, fetching,
    release: async (name: string) => {
      await fetching(name);
      held.get(name)!();
      held.delete(name);
    },
    come: (code: string) => waiting.get(code)!.come({ name: code, kind: "structure" }),
    refuse: (code: string, why: string) => waiting.get(code)!.refuse(new Error(why)) };
}

test("a code asked for overtakes at once an opening whose scene is on its way, which installs nothing", async (t) => {
  const w = await realWindow(t), first = w.open("dna");
  await w.release("dna");
  await first;
  const { installed } = w.session, { installs } = w.opening;
  const still = () => assert.deepEqual([w.opening.shown, w.session.installed === installed, w.opening.installs],
    ["dna", true, installs]);
  // Its download ended, its scene still being fetched as another code is asked for.
  const overtaken = w.downloads.open("4G73");
  w.come("4G73");
  await w.fetching("4G73");
  const refused = w.downloads.open("9XYZ");
  await Promise.all([assert.rejects(overtaken, { message: NOT_OPENED }), w.release("4G73")]);
  still();
  assert.equal(w.status.textContent, NOT_OPENED);
  // An opening by name is overtaken alike; the code refused, what was shown stays.
  const named = w.open("tryp");
  await w.fetching("tryp");
  const last = w.downloads.open("1L2Y");
  await Promise.all([assert.rejects(named, Superseded), w.release("tryp")]);
  await Promise.all([assert.rejects(refused, { message: "no such entry" }), w.refuse("9XYZ", "no such entry")]);
  still();
  w.come("1L2Y");
  await w.release("1L2Y");
  await last;
  assert.equal(w.opening.shown, "1L2Y");
});

test("a code whose scene is on its way is overtaken by a scene opened by its name, and its line says so", async (t) => {
  const w = await realWindow(t), overtaken = w.downloads.open("4G73");
  w.come("4G73");
  await w.fetching("4G73");
  const named = w.open("tryp");
  await Promise.all([assert.rejects(overtaken, { message: NOT_OPENED }), w.release("4G73")]);
  await w.release("tryp");
  await named;
  assert.deepEqual([w.opening.shown, w.opening.installs, w.status.textContent], ["tryp", 1, "tryp · 1 atoms"]);
});
