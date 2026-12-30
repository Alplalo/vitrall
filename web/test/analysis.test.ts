// What is found and measured on the atoms, over the real commands, playback and frame shown: what follows a frame, what
// goes with a scene and what a session keeps.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createAnalysis } from "../src/app/analysis.ts";
import { createFacts } from "../src/app/facts.ts";
import { createFrameShown } from "../src/app/frame_shown.ts";
import { type FetchLike, FrameStream } from "../src/core/frames.ts";
import type { InteractionSegment } from "../src/core/interaction_lines.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import type { Cell } from "../src/core/wrap.ts";
import type { EngineEvent } from "../src/net/api.ts";
import { Commands } from "../src/session/commands.ts";
import { Playback } from "../src/session/playback.ts";
import { Session } from "../src/session/session.ts";

/** A stand-in for an element of the page. */
class Element extends EventTarget {
  textContent = "";
  className = "";
  title = "";
  hidden = false;
  disabled = false;
  checked = false;
  scrollTop = 0;
  clientHeight = 0;
  scrollHeight = 0;
  parentElement = null;
  children: Element[] = [];
  style = { setProperty() {} };
  setAttribute() {}
  closest() { return null; }
  querySelector() { return null; }
  append(...added: Element[]) { this.children.push(...added); }
  replaceChildren(...now: Element[]) { this.children = now; }
}

const CELL: Cell = [40, 41, 42, 90, 90, 90];
/** A chain of four CA, in no plane, and two waters' oxygens, the first 2.2 Å from the last CA: an overlap. */
const PLACES = [0, 0, 0, 3, 0, 0, 3, 3, 0, 3, 3, 3, 3, 3, 5.2, 0, 9, 4];
const N = PLACES.length / 3;

function sample(): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: N, bonds: 3, residues: N,
      bounds: [[0, 0, 0], [3, 9, 6]], box: [...CELL],
      categories: ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"],
      names: { atoms: ["CA", "O"], residues: ["ALA", "WAT"], chains: ["A"] }, arrays: {} },
    positions: Float32Array.from(PLACES), elements: new Uint8Array([6, 6, 6, 6, 8, 8]),
    categories: new Uint8Array([1, 1, 1, 1, 4, 4]), radii: new Float32Array(N).fill(1.5),
    residueIndex: new Uint32Array([0, 1, 2, 3, 4, 5]), bonds: new Uint32Array([0, 1, 1, 2, 2, 3]),
    atomNames: new Uint16Array([0, 0, 0, 0, 1, 1]), residueNames: new Uint16Array([0, 0, 0, 0, 1, 1]),
    residueChains: new Uint16Array(N), residueNumbers: new Int32Array([1, 2, 3, 4, 5, 6]),
  };
}

/** The engine's one event: between the first two atoms of the system. */
const EVENT: EngineEvent = { type: "hbond", sense: "", cumple: 1, d: 3, d2: null, ang: 160, ang2: null, at_a: 0, at_b: 1,
  agua: null, agua2: null, atoms_a: ["CA"], atoms_b: ["CA"], ra: 0, rb: 1 };

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The analysis of a trajectory of three equal frames; `drawn` holds each list of dashes given to the renderer. */
function setUp(t: TestContext) {
  const page = new Map<string, Element>();
  const element = (id: string) => page.get(id) ?? page.set(id, new Element()).get(id)!;
  Object.defineProperty(globalThis, "document", { configurable: true,
    value: { getElementById: element, createElement: () => new Element() } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), scene = sample();
  session.install(scene, [], [{ name: "md", kind: "trajectory", scene }]);
  const fetch: FetchLike = async (url) => {
    const query = new URL(url, "http://localhost").searchParams, start = Number(query.get("start"));
    const some = [0, 1, 2].slice(start, start + Number(query.get("count")));
    return new Response(new Float32Array(some.flatMap(() => PLACES)).buffer, { headers: {
      "X-Vitrall-Frames": String(some.length), "X-Vitrall-Times": some.join(","),
      "X-Vitrall-Cells": some.flatMap(() => CELL).join(",") } });
  };
  const stream = new FrameStream({ name: "md", atoms: N, frames: 3, time: 0, cell: CELL, fetch });
  const drawn: (readonly InteractionSegment[])[] = [], camera = { version: 0 };
  let uploads = 0;
  const radii = new Float32Array(4 * 2 * N).fill(1.5); // of as many as two objects
  const playback = new Playback({ showPositions: (p, k) => frameShown.show(p, k), capturing: () => null, fps: () => 1000,
    error: (e) => { throw e; } });
  const frameShown = createFrameShown({ playback, session, renderer: { setPositions: () => { uploads++; } },
    wrapping: () => analysis.wrap.wrapping(), motion: (p) => analysis.align.motion(p),
    follow: (again) => analysis.follow(again) });
  const commands = new Commands();
  const analysis = createAnalysis(commands, { session, playback, frameShown, camera,
    renderer: { setInteractions: (segments) => { drawn.push(segments ?? []); } },
    atoms: { setPartners: () => {}, drawnRibbons: () => null, drawnAtoms: () => radii },
    poses: { browser: null, on: () => () => undefined }, dispatch: (line) => { commands.dispatch(line, "panel"); }, fps: () => 1000,
    ask: async () => ({ events: [EVENT] }) });
  playback.open({ stream, scene, requested: 0, shown: 0, pending: Promise.resolve(null) });
  /** Run a line, and wait for its later answer, if any. */
  const run = async (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    const last = await result.later;
    assert.ok(!last || last.ok, `${line}: ${JSON.stringify(last)}`);
  };
  /** Everything on: the wrapping, the fit, the box, a measure, the overlaps and the interactions. */
  const all = async () => {
    for (const line of ["wrap on", "align protein", "box on", "distance index 0, index 3", "overlaps",
      "interactions index 0"]) await run(line);
  };
  return { session, playback, scene, commands, analysis, drawn, camera, element, run, all, uploads: () => uploads };
}

/** The types drawn, each once, in the order drawn. */
const types = (segments: readonly InteractionSegment[]) => [...new Set(segments.map((s) => s.type))];

/** The types whose segments of `next` are not those of `before`. */
function changed(before: readonly InteractionSegment[], next: readonly InteractionSegment[]): string[] {
  const of = (list: readonly InteractionSegment[], type: string) => list.filter((s) => s.type === type);
  return types([...before, ...next]).filter((type) => {
    const a = of(before, type), b = of(next, type);
    return a.length !== b.length || a.some((s, i) => s !== b[i]);
  });
}

test("the commands are registered in the order `help` lists them", (t) => {
  const { commands } = setUp(t);
  assert.deepEqual(commands.usages().map((usage) => usage.split(" ")[0]), ["interactions", "distance", "angle",
    "measures", "near", "list", "overlaps", "align", "center", "rmsd", "wrap", "box"]);
});

test("the list of actions offers a fit on the very selections `align`, `center` and `rmsd` take", (t) => {
  const { session, playback, commands, analysis } = setUp(t);
  const facts = createFacts(() => ({ session, playback, analysis, poses: { browser: null }, surface: { used: [] },
    labels: { labels: [] }, history: { undoSteps: [], redoSteps: [] }, camera: { front: null }, marks: false,
    level: "auto", sequence: false, page: { left: true, right: true, console: false, clear: false } }));
  const fits = (text: string) => {
    const installed = session.installed!, mask = selectAtoms(installed, text);
    session.setSelection({ scene: installed, mask, ...selectionSummary(installed, mask), text });
    const taken = ["align", "center", "rmsd"].map((name) => commands.dispatch(`${name} selected`, "console")?.ok);
    assert.deepEqual(taken, Array(3).fill(facts.has("fit")), text);
    return taken[0];
  };
  assert.deepEqual(["protein", "index 0", "index 0-1", "index 0-2","water"].map(fits),
    [true, false, false, true, false]);
  // Beside it, a structure: its atoms are none of the trajectory's.
  session.add({ name: "other", kind: "structure", scene: sample() });
  assert.deepEqual(analysis.ownAtoms(), { start: 0, atoms: N });
  assert.deepEqual(["all", "object other", "object md", "index 4-8"].map(fits), [true, false, true, false]);
});

test("the dashes are drawn together, each change counted and the occlusion restarted", async (t) => {
  const { analysis, drawn, camera, run, all } = setUp(t);
  await run("box off");
  assert.deepEqual([drawn.length, analysis.draws, camera.version], [0, 0, 0]); // none drawn, then none again
  await all();
  assert.deepEqual(types(drawn.at(-1)!), ["hbond", "measure", "box", "overlap"]);
  assert.deepEqual([analysis.draws, camera.version], [drawn.length, drawn.length]);
  // Those the labels are placed among: with a number or not, never the box's; the same list until one changes.
  const { dots } = analysis;
  assert.deepEqual(types(dots), ["hbond", "measure", "overlap"]);
  await run("interactions distances off");
  assert.equal(analysis.dots, dots);
  await run("measures off");
  assert.deepEqual(types(analysis.dots), ["hbond", "overlap"]);
});

test("forget() leaves no dashes, no measure, no fit, no wrapping and no box", async (t) => {
  const { session, analysis, drawn, all, uploads } = setUp(t);
  await all();
  assert.ok(analysis.interactions.following && analysis.interactions.distances.length === 1 && session.interactions);
  assert.ok(analysis.measures.measures.length === 1 && analysis.measures.labels.length === 1 && analysis.overlaps.on);
  assert.ok(analysis.align.alignment && analysis.wrap.wrapping() && analysis.box.on);
  const before = analysis.draws, uploaded = uploads();
  analysis.forget();
  assert.deepEqual(drawn.at(-1), []);
  assert.equal(analysis.draws, before + 4); // the interactions, the measure, the overlaps and the box, once each
  assert.equal(uploads(), uploaded); // the frame shown is not drawn again: its scene is leaving
  assert.deepEqual([analysis.interactions.following, analysis.interactions.distances.length, session.interactions],
    [false, 0, undefined]);
  assert.deepEqual([analysis.measures.measures.length, analysis.measures.labels.length, analysis.overlaps.on],
    [0, 0, false]);
  assert.deepEqual([analysis.align.alignment, analysis.align.centring, analysis.wrap.wrapping()], [null, null, null]);
  assert.deepEqual([analysis.box.on, analysis.box.corners], [false, null]);
  const { interactions, measures, fit, box } = analysis.lines;
  assert.deepEqual([interactions(), measures(), fit(), box()], [[], [], ["frame 1"], []]);
  analysis.follow(true);
  analysis.forget();
  await tick();
  assert.equal(analysis.draws, before + 4); // nothing is left to follow, nor to forget
});

test("`lines` gives the interactions', the measures', the wrapping before the fit, and the box before the overlaps",
  async (t) => {
    const { analysis, run, all } = setUp(t);
    await all();
    await run("interactions partners off");
    assert.deepEqual(Object.entries(analysis.lines).map(([name, lines]) => [name, lines()]), [
      ["interactions", ["interactions index 0", "interactions partners off"]],
      ["measures", ["distance index 0, index 3"]],
      ["fit", ["wrap on", "frame 1", "align protein", "frame 1"]],
      ["box", ["box on", "overlaps"]],
    ]);
  });

test("`follow`: the interactions, the measures, then the box when the same frame is drawn again; the overlaps once drawn",
  async (t) => {
    const { analysis, drawn, element, all } = setUp(t);
    await all();
    for (const again of [false, true]) {
      const from = drawn.length;
      analysis.follow(again);
      const { draws } = analysis; // a figure's first look: they are found again, once
      assert.equal(analysis.draws, draws);
      const steps = drawn.slice(from).map((segments, k) => changed(drawn[from + k - 1], segments));
      assert.deepEqual(steps, [["hbond"], ["measure"], ...(again ? [["box"]] : []), ["overlap"]]);
      const log = element("console-log").children;
      const logged = log.length;
      await tick();
      // The engine, asked again, has answered: drawn, and said in the Console's log.
      assert.deepEqual(changed(drawn.at(-2)!, drawn.at(-1)!), ["hbond"]);
      assert.deepEqual(log.slice(logged).map((line) => [line.className, line.textContent]),
        [["console-response", "interactions · frame 1 · 1 (1 hbond)"]]);
    }
  });
