// What a scene opened does not take from the one before (app/opening.ts): it is seen from the front, without a caption (the
// plate), whatever was open; one that comes back has its own; an opening that installs nothing changes neither; and one
// that a saved session opens has what the session says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { cameraPart } from "../src/app/parked.ts";
import { Camera, FIRST_ROTATION } from "../src/core/camera.ts";
import { type Modifiers, NO_MODIFIERS } from "../src/core/figure.ts";
import type { Quat } from "../src/core/math.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { Commands } from "../src/session/commands.ts";
import type { Playback } from "../src/session/playback.ts";
import type { Poses } from "../src/session/pose_browser.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands, type SessionHost } from "../src/session/session_commands.ts";
import { Stage } from "../src/session/stage.ts";
import { registerPlateCommand } from "../src/session/view_commands.ts";
import { registerViewLine } from "../src/session/view_line.ts";

// The opening imports the orbital's shader text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});

/** A structure as the server sends it: two atoms, a ligand. */
function structure(): ArrayBuffer {
  const arrays: [string, string, number[], ArrayBufferView][] = [["positions", "f4", [2, 3], Float32Array.of(0, 0, 0, 1.4, 0, 0)],
    ["elements", "u1", [2], Uint8Array.of(6, 8)], ["categories", "u1", [2], Uint8Array.of(1, 1)],
    ["radii", "f4", [2], Float32Array.of(1.7, 1.5)], ["residue_index", "u4", [2], Uint32Array.of(0, 0)],
    ["bonds", "u4", [1, 2], Uint32Array.of(0, 1)], ["atom_names", "u2", [2], Uint16Array.of(0, 1)],
    ["residue_names", "u2", [1], Uint16Array.of(0)], ["residue_chains", "u2", [1], Uint16Array.of(0)],
    ["residue_numbers", "i4", [1], Int32Array.of(1)]];
  const specs: Record<string, unknown> = {}, buffer = new ArrayBuffer(4096), bytes = new Uint8Array(buffer);
  let offset = 2048; // past the header
  for (const [name, dtype, shape, array] of arrays) {
    specs[name] = { offset, dtype, shape };
    bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
    offset += Math.ceil(array.byteLength / 8) * 8;
  }
  const text = new TextEncoder().encode(JSON.stringify({ format: "vitrall-scene", version: 2, title: "", atoms: 2, bonds: 1,
    residues: 1, bounds: [[0, 0, 0], [1.4, 0, 0]], box: null, categories: ["other", "ligand"],
    names: { atoms: ["C1", "O1"], residues: ["LIG"], chains: ["A"] }, arrays: specs }));
  bytes.set(new TextEncoder().encode("VTRL"));
  new DataView(buffer).setUint32(4, 2, true);
  new DataView(buffer).setUint32(8, text.length, true);
  bytes.set(text, 12);
  return buffer;
}

/** A calculation of geometries alone as the server sends it. */
const CALCULATION = JSON.stringify({ title: "", atoms: { positions: [0, 0, 0, 1.2, 0, 0], elements: [6, 8], bonds: [0, 1],
  radii: [1.7, 1.52], names: ["C1", "O1"] } });

const TURNED: Quat = [0.5, 0.5, 0.5, 0.5], AGAIN: Quat = [0, 1, 0, 0];
const FIGURE: Modifiers = { background: [0, 0, 0], outline: false, shadows: null, plate: "Fig. 1" };

/** The view's opening with no GPU, on a server with the structures `a` and `b` and the calculation `mol`, which fails those
 * of `failing`. `looks`: the camera's rotation, and the caption. */
async function view(t: TestContext) {
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "location"); });
  const failing = new Set<string>();
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const name = path.split("/").at(-1)!;
    if (failing.has(name)) return new Response("", { status: 500 });
    return new Response(name === "mol" ? CALCULATION : structure());
  });
  const { createOpening } = await import("../src/app/opening.ts");
  const none = () => undefined, element = () => ({ textContent: "", hidden: true, value: "" }) as unknown;
  const renderer = new Proxy({ device: { queue: { onSubmittedWorkDone: async () => undefined } } },
    { get: (target, key) => Reflect.get(target, key) ?? none }) as unknown as Renderer;
  const camera = new Camera(), session = new Session({ ...DEFAULT_STYLE }, "studio");
  const opening: import("../src/app/opening.ts").Opening = createOpening({ renderer, camera, session, aspect: () => 1,
    parts: () => [opening, session, cameraPart(camera)], resetDrawn: none, restyle: none, redraws: () => 0,
    framedBounds: (_scene, _style, _rules, bounds) => bounds, stage: new Stage({ redraw: none }),
    playback: { setPlaying: none, close: none } as unknown as Playback, poses: { drop: none } as unknown as Poses,
    status: element() as HTMLElement, orbitalPanel: element() as HTMLElement, orbitalSelect: element() as HTMLSelectElement,
    isoInput: element() as HTMLInputElement, syncButtons: none, note: none,
    scenes: [{ name: "a", kind: "structure" }, { name: "b", kind: "structure" }, { name: "mol", kind: "orbital" }] });
  /** What a person does to the scene shown. */
  const turn = (rotation: Quat, modifiers: Modifiers) => {
    camera.setRotation(rotation);
    session.setModifiers(modifiers);
  };
  return { opening, camera, session, failing, turn, looks: () => [camera.rotation, session.modifiers.plate] };
}

test("a scene opened is seen from the front, without a caption, the rest of the look as it was; one come back to has its own", async (t) => {
  const { opening, session, turn, looks } = await view(t);
  await opening.open("a");
  assert.deepEqual(looks(), [FIRST_ROTATION, undefined]);
  session.setLook("flat");
  turn(TURNED, FIGURE);
  await opening.open("b");
  assert.deepEqual(looks(), [FIRST_ROTATION, undefined]);
  assert.deepEqual([session.look, session.modifiers], ["flat", { background: [0, 0, 0], outline: false, shadows: null }]);
  turn(AGAIN, { ...FIGURE, plate: "Fig. 2" });
  await opening.open("a");
  assert.deepEqual(looks(), [TURNED, "Fig. 1"]);
  assert.equal(session.modifiers, FIGURE);
  await opening.open("a"); // on itself: as it is
  assert.deepEqual(looks(), [TURNED, "Fig. 1"]);
  await opening.open("b");
  assert.deepEqual(looks(), [AGAIN, "Fig. 2"]);
  await opening.open("a", { fresh: true });
  assert.deepEqual(looks(), [FIRST_ROTATION, undefined]);
  // Without a caption to take off, the modifiers stay the very ones.
  const { modifiers } = session;
  await opening.open("b", { fresh: true });
  assert.equal(session.modifiers, modifiers);
});

test("a calculation, opened afresh each time, is seen from the front too, and gives nothing to the next", async (t) => {
  const { opening, turn, looks } = await view(t);
  for (const name of ["mol", "a", "mol"]) {
    await opening.open(name);
    assert.deepEqual(looks(), [FIRST_ROTATION, undefined], name);
    turn(TURNED, FIGURE);
  }
});

test("an opening that fails, is refused or is overtaken changes neither", async (t) => {
  const { opening, camera, session, failing, turn, looks } = await view(t);
  await opening.open("a");
  turn(TURNED, FIGURE);
  const { rotation } = camera;
  const same = (what: string) => {
    assert.deepEqual(looks(), [TURNED, "Fig. 1"], what);
    assert.ok(camera.rotation === rotation && session.modifiers === FIGURE, what);
  };
  failing.add("b");
  await assert.rejects(opening.open("b"), /500/);
  same("failed");
  failing.clear();
  await assert.rejects(opening.open("b", { as: "a" }), /names a scene of the library/);
  same("refused once fetched");
  const overtaken = opening.open("b");
  opening.overtake();
  await assert.rejects(overtaken, /superseded/);
  same("overtaken before its turn");
  const fetched = opening.open("b");
  await Promise.resolve(); // its turn has come: it is on its way
  await Promise.all([assert.rejects(fetched, /superseded/), opening.open("a")]);
  same("overtaken by the scene shown");
});

test("a saved session opened has the caption and the side its lines say, else none and the front", async (t) => {
  const { opening, camera, session, turn, looks } = await view(t);
  const commands = new Commands(), changeModifiers = (next: Modifiers) => session.setModifiers(next);
  registerPlateCommand(commands, { session, changeModifiers });
  registerViewLine(commands, { camera, reach: () => 0 });
  const files: Record<string, string> = { said: "open a\nplate Saved\nview 0 0 0 0 1 0 0 40\n", bare: "open a\nview\n" };
  registerSessionCommands(commands, { session, openings: () => opening.installs, baseline: () => changeModifiers(NO_MODIFIERS),
    read: async (name) => files[name] ?? null,
    dispatch: (line, _turn, scene) => (scene ? { result: { ok: true, text: line }, load: opening.open("a", scene) }
      : { result: commands.dispatch(line, "console"), load: null }) } as Partial<SessionHost> as SessionHost);
  const run = async (name: string) => {
    const result = commands.dispatch(`session open ${name}`, "console");
    assert.ok(result?.ok);
    const later = await result.later;
    assert.ok(later?.ok, JSON.stringify(later));
  };
  await opening.open("b");
  turn(TURNED, FIGURE);
  await run("said");
  assert.deepEqual(looks(), [AGAIN, "Saved"]);
  await run("bare");
  assert.deepEqual(looks(), [FIRST_ROTATION, undefined]);
  await opening.open("b");
  assert.deepEqual(looks(), [TURNED, "Fig. 1"]);
});
