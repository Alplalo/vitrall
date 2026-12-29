// `label size N`, a modifier of the figure, and how the labels are drawn over a scene: their size, their weight, their ink.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createLabelOverlay, figureLabelOverlay, labelScene, type LabelScene } from "../src/app/loop.ts";
import { Camera } from "../src/core/camera.ts";
import { type Modifiers, NO_MODIFIERS, withLabelSize } from "../src/core/figure.ts";
import type { Point } from "../src/core/interaction_lines.ts";
import type { Label } from "../src/core/labels.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { defaultActions, findActions } from "../src/session/actions.ts";
import { Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerLabelCommands } from "../src/session/label_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands, sessionLines } from "../src/session/session_commands.ts";
import { registerPlateCommand, withPlate } from "../src/session/view_commands.ts";

/** SER 195 of chain A: its N, then its CA, side by side. */
function sample(): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: 2, bonds: 1, residues: 1, bounds: [[-1, 0, 0], [1, 0, 0]],
      box: null, categories: ["other", "protein"], names: { atoms: ["N", "CA"], residues: ["SER"], chains: ["A"] }, arrays: {} },
    positions: new Float32Array([-1, 0, 0, 1, 0, 0]), elements: new Uint8Array([7, 6]), categories: new Uint8Array([1, 1]),
    radii: new Float32Array([1.5, 1.7]), residueIndex: new Uint32Array(2), bonds: new Uint32Array([0, 1]),
    atomNames: new Uint16Array([0, 1]), residueNames: new Uint16Array(1), residueChains: new Uint16Array(1),
    residueNumbers: new Int32Array([195]),
  };
}

/** The commands `label` and `plate` over a session, with undo and sessions, each saved file kept by its name. */
function setUp() {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), changes: Modifiers[] = [];
  session.install(sample(), { name: "one", kind: "structure", origin: { kind: "entry", entry: "one" } } as never);
  const changeModifiers = (next: Modifiers) => {
    changes.push(next);
    session.setModifiers(next);
  };
  const labels = registerLabelCommands(commands, { session, changeModifiers });
  registerPlateCommand(commands, { session, changeModifiers });
  const history = new History({
    read: () => ({ style: session.style, look: session.look, modifiers: session.modifiers, rules: session.rules, labels: labels.labels,
      front: null }),
    apply: (state) => { if (state.modifiers && state.modifiers !== session.modifiers) changeModifiers(state.modifiers); },
  });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  return { session, commands, changes, run: (line: string) => commands.dispatch(line, "console") };
}

test("label size N sets it, one undo step; the same again changes nothing, 13 leaves its key out", () => {
  const { session, changes, run } = setUp();
  assert.deepEqual(run("label size 39"), { ok: true, text: "label · size 39" });
  assert.deepEqual(session.modifiers, { ...NO_MODIFIERS, labels: 39 });
  run("label size 39");
  assert.equal(changes.length, 1);
  assert.deepEqual(run("LABEL SIZE 6"), { ok: true, text: "label · size 6" });
  assert.deepEqual(run("undo"), { ok: true, text: "undo · LABEL SIZE 6" });
  assert.equal(session.modifiers.labels, 39);
  run("undo");
  assert.equal(session.modifiers, NO_MODIFIERS);
  run("redo");
  assert.equal(session.modifiers.labels, 39);
  run("label size 13");
  assert.deepEqual(session.modifiers, NO_MODIFIERS);
  assert.ok(!("labels" in session.modifiers));
  assert.deepEqual(run("label"), { ok: true, text: "label · none" });
});

test("any other size is refused, saying what it takes, at the word", () => {
  const { changes, run } = setUp();
  for (const given of ["5", "101", "big", "12.5", "-8", "20 30", "1e2"]) {
    assert.deepEqual(run(`label size ${given}`),
      { ok: false, position: 11, message: `the labels' size is a whole number from 6 to 100, not '${given}'` });
  }
  assert.deepEqual(run("label size"), { ok: false, position: 10, message: "the labels' size is a whole number from 6 to 100" });
  assert.equal(changes.length, 0);
});

test("with a set named size, a selection that starts with it is one; a size is still set, and a wrong one refused", () => {
  const { session, run } = setUp(), refused = "the labels' size is a whole number from 6 to 100, not ";
  assert.deepEqual(run("label size and resi 195"), { ok: false, position: 11, message: `${refused}'and resi 195'` }); // no such set
  session.defineSet("Size", { scene: session.installed!, mask: new Uint8Array([1, 1]), atoms: 2, residues: 1, text: "all" });
  for (const line of ["label size and resi 195", "label size", "label SIZE or name CA"]) {
    assert.deepEqual(run(line), { ok: true, text: "label · 1 residue" });
  }
  assert.equal(session.modifiers, NO_MODIFIERS);
  assert.deepEqual(run("label size 20"), { ok: true, text: "label · size 20" });
  assert.deepEqual(run("label size big"), { ok: false, position: 11, message: `${refused}'big'` });
});

test("the plate and the size keep each other, on and off", () => {
  const { session, run } = setUp();
  run("label size 20");
  run("plate Fig. 1");
  assert.deepEqual(session.modifiers, { ...NO_MODIFIERS, labels: 20, plate: "Fig. 1" });
  run("label size 30");
  assert.equal(session.modifiers.plate, "Fig. 1");
  run("plate off");
  assert.deepEqual(session.modifiers, { ...NO_MODIFIERS, labels: 30 });
  // As another scene opened takes the plate off (app/opening.ts).
  assert.deepEqual(withPlate({ ...NO_MODIFIERS, labels: 30, plate: "A" }, null), { ...NO_MODIFIERS, labels: 30 });
  assert.deepEqual(withLabelSize({ ...NO_MODIFIERS, outline: true, labels: 30 }, 13), { ...NO_MODIFIERS, outline: true });
});

test("a session writes the size, and one without it puts it back to 13", async () => {
  const none = () => [], lines = { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
    clip: none };
  const state = (modifiers: Modifiers) => ({ objects: [{ id: 1, name: "one", visible: true, origin: { kind: "entry", entry: "one" } }],
    style: DEFAULT_STYLE, rules: [], look: "studio", modifiers, selection: null, sets: [], poseRuleOf: () => null }) as never;
  const written = (modifiers: Modifiers) => sessionLines({ session: state(modifiers), docking: () => null, scenes: none, lines });
  const sized = written({ ...NO_MODIFIERS, plate: "Fig. 1", labels: 39 });
  assert.equal(sized[sized.indexOf("plate Fig. 1") + 1], "label size 39");
  assert.ok(!written(NO_MODIFIERS).some((line) => line.startsWith("label")));

  const { session, commands, run } = setUp(), files: Record<string, string> = { bare: "look studio\n", large: "label size 39\n" };
  registerSessionCommands(commands, { session, openings: () => 0, docking: () => null, scenes: none, lines, dispatch: (line: string) => ({
    result: commands.dispatch(line, "console"), started: null }), read: async (name: string) => files[name] ?? null,
  baseline: () => { if (Object.values(session.modifiers).some((v) => v !== null)) session.setModifiers(NO_MODIFIERS); } } as never);
  const open = async (name: string) => {
    run(`session open ${name}`);
    for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0));
  };
  await open("large");
  assert.equal(session.modifiers.labels, 39);
  await open("bare");
  assert.deepEqual(session.modifiers, NO_MODIFIERS);
});

test("help and the palette know the size", () => {
  const { commands } = setUp();
  assert.match(commands.describe("label") ?? "", /^label \[SEL\|off\|size N\]\n.*size/);
  const found = findActions(defaultActions({ looks: [], skins: [] }), "label size").map((a) => a.line);
  assert.ok(found.includes("label size 20") && found.includes("label size 13"), String(found));
});

/** For the test's length, a page whose fonts are the skin's. */
function page(t: TestContext): { element: Element; texts: string[] } {
  const texts: string[] = [];
  const context: Record<string, unknown> = { font: "", fillStyle: "", lineWidth: 0,
    fillText: (text: string) => { texts.push(`${text}|${context.font}|${context.fillStyle}|${context.lineWidth}`); },
    ...Object.fromEntries(["strokeText", "clearRect", "setTransform"].map((name) => [name, () => undefined])) };
  const element = { id: "", style: {}, width: 0, height: 0, offsetLeft: 0, offsetTop: 0, clientLeft: 0, clientTop: 0, clientWidth: 800,
    clientHeight: 900, setAttribute: () => undefined, after: () => undefined, getContext: () => context };
  const globals = { document: { createElement: () => element }, window: { devicePixelRatio: 1 },
    getComputedStyle: () => ({ getPropertyValue: () => "Sans" }) };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true });
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  return { element: element as unknown as Element, texts };
}

/** Red carbons, a blue nitrogen, both drawn. */
function drawnScene(over: Partial<LabelScene> = {}): LabelScene {
  const scene = sample();
  return { scene, radii: new Float32Array([-1, 0, 0, 0.3, 1, 0, 0, 0.3]), colors: new Uint32Array([0xffff0000, 0xff1e1ec8]), size: 20,
    dots: [], ...over };
}

test("a name is semibold, in its residue's first carbon's colour, darker where it must be; a number smaller, in grey", (t) => {
  const { element, texts } = page(t), camera = new Camera();
  const names: Label[] = [{ anchor: 1, text: "Ser 195" }], numbers: Label[] = [{ anchor: [0, 1], text: "2.00 Å" }];
  const drawn = (now: LabelScene, background: [number, number, number] = [1, 1, 1]) => {
    texts.length = 0;
    figureLabelOverlay([names, numbers], now.scene.positions, camera, background, element, null, undefined, now)!(
      element.ownerDocument as never ?? (element as unknown as HTMLCanvasElement).getContext("2d") as never, 900, 900);
    return texts.map((text) => text.split("|"));
  };
  const [number, name] = drawn(drawnScene());
  assert.deepEqual([number[0], number[1], number[2]], ["2.00 Å", `${20 * 0.82}px Sans`, "#5b616c"]);
  assert.deepEqual([name[0], name[1]], ["Ser 195", "600 20px Sans"]);
  assert.ok(Math.abs(Number(name[3]) - 60 / 13) < 1e-9 && Math.abs(Number(number[3]) - 0.82 * 60 / 13) < 1e-9); // the halo with it
  const channels = (hex: string) => [1, 3, 5].map((k) => Number.parseInt(hex.slice(k, k + 2), 16));
  const [r, g, b] = channels(name[2]);
  assert.ok(r > g + 60 && r > b + 60 && r < 0xc8, name[2]);
  // On a dark background, lighter; the number's grey too.
  const [onDark, nameOnDark] = drawn(drawnScene(), [0, 0, 0]);
  assert.equal(onDark[2], "#c8ccd4");
  assert.ok(channels(nameOnDark[2])[0] > 0xc8 && channels(nameOnDark[2])[1] > 0x1e, nameOnDark[2]);
  // Its carbon hidden, the first atom drawn is what it is named by: blue.
  const blue = channels(drawn(drawnScene({ radii: new Float32Array([-1, 0, 0, 0.3, 1, 0, 0, 0]) }))[1][2]);
  assert.ok(blue[2] > blue[0] + 60, String(blue));
});

test("the view's overlay draws the labels again as their size, what is drawn or its colours change", (t) => {
  const { element, texts } = page(t), camera = new Camera(), now = drawnScene();
  const overlay = createLabelOverlay(element as HTMLCanvasElement), lists: Label[][] = [[{ anchor: 1, text: "Ser 195" }]];
  const draws = (next: LabelScene) => {
    texts.length = 0;
    overlay.draw(lists, now.scene.positions, camera, [1, 1, 1], null, next);
    return texts.length;
  };
  assert.equal(draws(now), 1);
  assert.equal(draws({ ...now }), 0);
  assert.equal(draws({ ...now, size: 30 }), 1);
  assert.ok(texts[0].includes("600 30px"));
  assert.equal(draws({ ...now, size: 30, radii: now.radii.slice() }), 1);
  assert.equal(draws({ ...now, colors: now.colors!.slice() }), 1);
  assert.equal(draws({ ...now, dots: [{ type: "measure", a: [-1, 0, 0], b: [1, 0, 0] }] }), 1);
});

test("labelScene: what the labels are over, with the colours uploaded while they are the scene's", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), radii = new Float32Array(8), colors = new Uint32Array(2);
  const dots = [{ type: "measure", a: [0, 0, 0] as Point, b: [1, 0, 0] as Point }];
  const over = (uploaded: Uint32Array | null) => labelScene(session, () => radii,
    { uploaded: () => (uploaded ? { atoms: radii, colors: uploaded, sticks: radii } : null) }, dots);
  assert.equal(over(colors), null);
  const scene = sample();
  session.install(scene);
  assert.deepEqual(over(colors), { scene, radii, colors, size: 13, dots });
  session.setModifiers({ ...NO_MODIFIERS, labels: 39 });
  assert.deepEqual([over(null)!.colors, over(new Uint32Array(3))!.colors, over(colors)!.size], [null, null, 39]);
});
