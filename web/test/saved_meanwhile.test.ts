// A session saved while a scene is being installed (app/opening.ts), its atoms on their way to the GPU: what is loaded is
// still the scene before, and the lines saved are all of the one installed, the lobes' look (app/levels.ts) among them, so
// that they open again.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { createLevels } from "../src/app/levels.ts";
import { Camera } from "../src/core/camera.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { Commands } from "../src/session/commands.ts";
import type { Playback } from "../src/session/playback.ts";
import type { Poses } from "../src/session/pose_browser.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands } from "../src/session/session_commands.ts";
import { Stage } from "../src/session/stage.ts";

// The opening imports the orbital's shader text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

/** Anything a GPU object is asked for: callable, each property another such (never a promise). */
function inert(): unknown {
  return new Proxy(() => inert(), { get: (_target, key) => (key === "then" ? undefined : inert()) });
}

/** The calculation `mol`, with one orbital. */
const ORBITAL = JSON.stringify({
  title: "", grid: { origin: [0, 0, 0], spacing: 0.5, shape: [2, 2, 2] },
  orbitals: [{ label: "HOMO", index: 0, energy: -0.5, occupation: 2, terms: [0, 0, 0, 0, 0, 0, 1, 1] }],
  electrons: { alpha: 1, beta: 1 },
  atoms: { positions: [0, 0, 0, 1.2, 0, 0], elements: [6, 8], bonds: [0, 1], radii: [1.7, 1.52], names: ["C1", "O1"] },
});

/** The structure `lig` as the server sends it: one atom, a ligand. */
function structure(): ArrayBuffer {
  const arrays: [string, string, number[], ArrayBufferView][] = [["positions", "f4", [1, 3], new Float32Array(3)],
    ["elements", "u1", [1], Uint8Array.of(6)], ["categories", "u1", [1], Uint8Array.of(1)],
    ["radii", "f4", [1], Float32Array.of(1.7)], ["residue_index", "u4", [1], new Uint32Array(1)],
    ["bonds", "u4", [0, 2], new Uint32Array(0)], ["atom_names", "u2", [1], new Uint16Array(1)],
    ["residue_names", "u2", [1], new Uint16Array(1)], ["residue_chains", "u2", [1], new Uint16Array(1)],
    ["residue_numbers", "i4", [1], Int32Array.of(1)]];
  const specs: Record<string, unknown> = {}, buffer = new ArrayBuffer(4096), bytes = new Uint8Array(buffer);
  let offset = 2048; // past the header
  for (const [name, dtype, shape, array] of arrays) {
    specs[name] = { offset, dtype, shape };
    bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
    offset += 16;
  }
  const text = new TextEncoder().encode(JSON.stringify({ format: "vitrall-scene", version: 2, title: "", atoms: 1, bonds: 0,
    residues: 1, bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: ["other", "ligand"],
    names: { atoms: ["C1"], residues: ["LIG"], chains: ["A"] }, arrays: specs }));
  bytes.set(new TextEncoder().encode("VTRL"));
  new DataView(buffer).setUint32(4, 2, true);
  new DataView(buffer).setUint32(8, text.length, true);
  bytes.set(text, 12);
  return buffer;
}

/** The view's opening with no GPU nor page, on a server with `mol` and `lig`, its lobes and its sessions wired as the app
 * wires them. `installing(name)` opens that scene, up to its installation, the GPU not done with it until `done` is called;
 * `say` runs a line to its end; `saved` gives the lines of a session. */
async function view(t: TestContext) {
  const none = () => undefined;
  const element = () => Object.assign(new EventTarget(), { textContent: "", title: "", value: "", hidden: false, checked: false,
    disabled: false, parentElement: { title: "" }, setAttribute: none, replaceChildren: none }) as unknown;
  const globals: Record<string, unknown> = {
    location: { hash: "" }, Option: function Option(text: string, value: string) { return { text, value }; },
    document: { getElementById: element },
    ...Object.fromEntries(["GPUBufferUsage", "GPUShaderStage", "GPUMapMode"].map((name) =>
      [name, new Proxy({}, { get: () => 0 })])),
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  t.mock.method(globalThis, "fetch", async (path: string) => new Response(path.endsWith("/mol") ? ORBITAL : structure()));
  const { createOpening } = await import("../src/app/opening.ts");
  let uploading = Promise.resolve();
  const device = {
    queue: { writeBuffer: none, submit: none, onSubmittedWorkDone: () => uploading },
    createBuffer: ({ size }: { size: number }) => ({ size, mapAsync: async () => undefined,
      getMappedRange: () => new ArrayBuffer(size), unmap: none, destroy: none }),
  };
  const renderer = new Proxy({
    device: new Proxy(device, { get: (target, key) => Reflect.get(target, key) ?? (() => inert()) }), lobes: [],
  }, { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), stage = new Stage({ redraw: none }), commands = new Commands();
  const scenes = [{ name: "mol", kind: "orbital" }, { name: "lig", kind: "structure" }];
  const opening = createOpening({ renderer, camera: new Camera(), session, aspect: () => 1, parts: () => [], resetDrawn: none,
    restyle: none, redraws: () => 0, framedBounds: (_scene, _style, _rules, bounds) => bounds, stage,
    playback: { setPlaying: none, close: none } as unknown as Playback, poses: { drop: none } as unknown as Poses,
    status: element() as HTMLElement, scenes, orbitalPanel: element() as HTMLElement,
    orbitalSelect: element() as HTMLSelectElement, isoInput: element() as HTMLInputElement, syncButtons: none, note: none });
  const { lobes } = createLevels({ commands, opening, session, stage, dispatch: none, family: () => "Sans" });
  for (const name of ["open", "style", "scheme", "thickness", "water", "ions", "hydrogens", "look"]) {
    commands.register({ name, usage: name, summary: name, parse: () => null, run: () => name });
  }
  const files = new Map<string, string>(), nothing = () => [];
  registerSessionCommands(commands, { session, docking: () => null, scenes: () => scenes.map(({ name }) => name),
    lines: { calculation: () => [...opening.bondLines(), ...lobes.sessionLines()], interactions: nothing, surface: nothing,
      labels: nothing, measures: nothing, fit: nothing, box: nothing, view: nothing, clip: nothing },
    dispatch: (line, _turn, scene) => ({ result: commands.dispatch(line, "console"),
      load: scene ? opening.open(line.split(" ")[1], scene) : null }),
    openings: () => opening.installs, baseline: () => lobes.reset(),
    save: async (name, text) => {
      files.set(name, text);
      return { saved: name };
    },
    read: async (name) => files.get(name) ?? null, list: async () => [...files.keys()] });
  const say = async (line: string) => {
    const answer = commands.dispatch(line, "console");
    assert.ok(answer?.ok, `${line}: ${JSON.stringify(answer)}`);
    const later = await answer.later;
    assert.ok(!later || later.ok, `${line}: ${JSON.stringify(later)}`);
  };
  const installing = async (name: string) => {
    let done = none as () => void;
    uploading = new Promise((resolve) => { done = resolve; });
    const opened = opening.open(name), before = opening.installs;
    for (let i = 0; i < 1000 && opening.installs === before; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual([stage.installing, session.objects.map((object) => object.name)], [true, [name]]);
    return () => {
      done();
      return opened;
    };
  };
  return { opening, session, lobes, say, installing, saved: (name: string) => files.get(name)!.split("\n") };
}

test("saved while a structure takes the place of an orbital, a session has no line of its lobes, and opens again", async (t) => {
  const { opening, session, lobes, say, installing, saved } = await view(t);
  await opening.open("mol");
  await say("lobes opacity 40");
  assert.equal(lobes.now()?.opacity, 0.4);
  const done = await installing("lig");
  assert.ok(opening.loaded?.orbital); // still the scene before
  await say("session save s1");
  assert.equal(lobes.now(), null);
  await done();
  assert.deepEqual(saved("s1").filter((line) => /^(open|lobes)/.test(line)), ["open lig"]);
  await say("session open s1");
  assert.deepEqual([opening.shown, session.objects[0].name], ["s1.vitrall", "lig"]);
});

test("saved while an orbital takes the place of a structure, it has the look its lobes will be drawn in", async (t) => {
  const { opening, lobes, say, installing, saved } = await view(t);
  await opening.open("mol");
  await say("lobes opacity 40");
  await opening.open("lig");
  assert.deepEqual([lobes.now(), lobes.sessionLines()], [null, []]);
  const done = await installing("mol");
  assert.equal(opening.loaded?.orbital, undefined);
  await say("session save s2");
  await done();
  assert.deepEqual(saved("s2").filter((line) => /^(open|lobes)/.test(line)), ["open mol", "lobes opacity 40"]);
  await say("lobes opacity 100");
  await say("session open s2");
  assert.deepEqual([opening.shown, opening.lobes.opacity], ["s2.vitrall", 0.4]);
});
