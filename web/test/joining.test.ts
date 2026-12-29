import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createAtoms } from "../src/app/atoms.ts";
import type { Loaded } from "../src/app/content.ts";
import { Camera } from "../src/core/camera.ts";
import { nameObject } from "../src/core/objects.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { combineScenes } from "../src/core/poses.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { registerClipCommands } from "../src/session/clip_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { addRefusal, type Bounds, centreOf, type Entry, insideShown, joinAll, joinStopped, planJoin, shownBox,
  waitingText } from "../src/session/joining.ts";
import type { Origin } from "../src/session/origin.ts";
import { Poses } from "../src/session/pose_browser.ts";
import { zoomDrawn } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";

const entry = (name: string, kind: string): Entry => ({ name, kind });
const lyso = entry("lyso", "structure"), cage = entry("cage", "structure");
const md = entry("md", "trajectory"), membrane = entry("membrane", "trajectory");
const vina = entry("vina", "poses"), water = entry("water", "orbital");

test("addRefusal lets structures and one trajectory stand beside structures, a trajectory and a docking", () => {
  for (const objects of [[], [lyso], [md], [vina], [vina, lyso, md]]) assert.equal(addRefusal(objects, cage), null);
  for (const objects of [[], [lyso], [vina], [vina, lyso]]) assert.equal(addRefusal(objects, md), null);
});

test("addRefusal says the four refusals of add, and where a command places them", () => {
  assert.deepEqual(addRefusal([lyso, cage], cage), { message: "'cage' is already open", at: "name" });
  assert.deepEqual(addRefusal([lyso], vina),
    { message: "only structures and trajectories can be added for now; 'vina' is a poses", at: "name" });
  assert.deepEqual(addRefusal([lyso], water),
    { message: "only structures and trajectories can be added for now; 'water' is a orbital", at: "name" });
  assert.deepEqual(addRefusal([lyso, membrane], md),
    { message: "only one trajectory can be open at a time; 'membrane' is open", at: "name" });
  assert.deepEqual(addRefusal([water], lyso),
    { message: "objects cannot be added to an orbital for now; 'water' is one", at: "line" });
});

test("addRefusal gives the first that applies: the name, the kind, the trajectory, the orbital", () => {
  assert.deepEqual(addRefusal([water], water), { message: "'water' is already open", at: "name" });
  assert.deepEqual(addRefusal([md], md), { message: "'md' is already open", at: "name" });
  assert.deepEqual(addRefusal([water], vina),
    { message: "only structures and trajectories can be added for now; 'vina' is a poses", at: "name" });
  assert.deepEqual(addRefusal([water, membrane], md),
    { message: "only one trajectory can be open at a time; 'membrane' is open", at: "name" });
});

test("planJoin adds to a docking, and nothing to an orbital", () => {
  assert.deepEqual(planJoin([vina], [lyso, md]), { add: [lyso, md], wait: [] });
  assert.deepEqual(planJoin([water], [lyso, md, vina]), { add: [], wait: [lyso, md, vina] });
  assert.deepEqual(planJoin([lyso], []), { add: [], wait: [] });
});

test("planJoin leaves waiting what cannot stand beside those before it, and goes on with the next", () => {
  assert.deepEqual(planJoin([lyso], [md, membrane, cage]), { add: [md, cage], wait: [membrane] });
  assert.deepEqual(planJoin([md], [membrane, cage]), { add: [cage], wait: [membrane] });
  assert.deepEqual(planJoin([lyso], [vina, cage, water, md]), { add: [cage, md], wait: [vina, water] });
  assert.deepEqual(planJoin([lyso], [cage, cage, lyso]), { add: [cage], wait: [cage, lyso] });
});

test("planJoin leaves the objects and the entries as they were", () => {
  const objects = [lyso], entries = [cage, vina];
  planJoin(objects, entries);
  assert.deepEqual(objects, [lyso]);
  assert.deepEqual(entries, [cage, vina]);
});

test("joinStopped: another scene asked for since, or the first object no longer of the entry first opened", () => {
  const of = (entry: string): { origin: Origin } => ({ origin: { kind: "entry", entry } });
  const copy: { origin: Origin } = { origin: { kind: "copy", made: { text: "all", before: [], context: [] } } };
  const asked = { first: "lyso", openings: 1 };
  assert.equal(joinStopped(asked, { objects: [of("lyso")], openings: 1 }), false);
  assert.equal(joinStopped(asked, { objects: [of("lyso"), of("cage")], openings: 1 }), false);
  // Another scene asked for, not open yet: the first is still there.
  assert.equal(joinStopped(asked, { objects: [of("lyso")], openings: 2 }), true);
  // The first closed: another entry, a copy, or nothing is first now.
  for (const objects of [[of("cage"), of("lyso")], [copy], []]) {
    assert.equal(joinStopped(asked, { objects, openings: 1 }), true);
  }
});

test("joinAll frames once those that could be added are in, for the host that asks it alone", async () => {
  const log: string[] = [];
  const host = { status: { textContent: "" }, stopped: () => false, error: () => { log.push("error"); },
    add: async ({ length }: string) => {
      if (length === 2) throw new Error("no");
      log.push("added");
      return true;
    }, summary: () => "all" };
  await joinAll({ add: [lyso, cage], wait: [vina] }, { ...host, frame: () => { log.push("frame"); } });
  assert.deepEqual(log.splice(0), ["added", "added", "frame"]);
  assert.equal(host.status.textContent, "all · vina (poses) waits in the scenes' menu, in the title bar");
  await joinAll({ add: [lyso, md], wait: [] }, { ...host, frame: () => { log.push("frame"); } });
  assert.deepEqual(log.splice(0), ["added", "error", "frame", "error"]); // its error is the last status
  await joinAll({ add: [md], wait: [] }, { ...host, frame: () => { log.push("frame"); } });
  assert.deepEqual(log.splice(0), ["error", "error"]); // nothing came
  await joinAll({ add: [lyso], wait: [] }, host);
  assert.deepEqual(log, ["added"]);
});

/** A docking file's atoms (the first model's), in a scene of one residue of that name. */
function docked(file: string, residue: string): Scene {
  const text = readFileSync(new URL(`../../tests/data/poses/${file}`, import.meta.url), "utf8").split("ENDMDL")[0];
  const atoms = text.split("\n").filter((line) => /^(ATOM|HETATM)/.test(line))
    .map((line) => [30, 38, 46].map((at) => Number(line.slice(at, at + 8))));
  const n = atoms.length, side = (of: (...values: number[]) => number) =>
    [0, 1, 2].map((k) => of(...atoms.map((p) => p[k]))) as [number, number, number];
  return {
    header: { format: "vitrall-scene", version: 2, title: file, atoms: n, bonds: 0, residues: 1, bounds: [side(Math.min), side(Math.max)],
      box: null, categories: ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"],
      names: { atoms: ["C"], residues: [residue], chains: ["A"] }, arrays: {} },
    positions: new Float32Array(atoms.flat()), elements: new Uint8Array(n).fill(6), categories: new Uint8Array(n).fill(6),
    radii: new Float32Array(n).fill(1.7), residueIndex: new Uint32Array(n), bonds: new Uint32Array(0), atomNames: new Uint16Array(n),
    residueNames: new Uint16Array(1), residueChains: new Uint16Array(1), residueNumbers: new Int32Array([1]),
  };
}

test("a docking opens in `vitrall shot`'s page as in a window: on its pose, from the same target, `clip SEL` the same plane", async () => {
  // What the page takes of ?shot= is its layout and its proportions, and nothing else of it depends on that.
  const source = readFileSync(new URL("../src/app/index.ts", import.meta.url), "utf8");
  assert.deepEqual(source.split("\n").filter((line) => line.includes("shotSize")).map((line) => line.trim().split("; //")[0]), [
    "const shotSize = pictureSize(params)", 'if (shotSize) dock.setLayout("clear");',
    "const view = createCanvasView(renderer, canvas, shotSize);", "aspect: shotSize ? aspect : () => canvas.width / canvas.height,"]);
  assert.equal(source.split("pictureSize(").length, 2);
  assert.doesNotMatch(source, /"shot"/);
  const receptor = docked("3PTB_receptor.pdbqt", "REC"), pose = docked("benzamidine_vina_out.pdbqt", "UNL");
  const opened: unknown[] = [];
  const scene = nameObject(combineScenes(receptor, pose), "dock"), radii = new Float32Array(scene.header.atoms * 4).fill(1);
  const renderer = { setAtoms: () => undefined, updateAtoms: () => undefined, setCartoon: () => undefined,
    setSelected: () => undefined } as unknown as Renderer;
  for (const aspect of [1.3, 16 / 9, 0.5]) { // a window's, and those of two pictures
    const session = new Session({ ...DEFAULT_STYLE }, "studio"), camera = new Camera();
    const atoms = createAtoms({ renderer, camera, session, aspect: () => aspect,
      poseBrowser: () => null, loaded: () => null });
    const never = (): never => { throw new Error("not asked for"); };
    const poses = new Poses({ stage: new Stage({ redraw: () => undefined }), session, camera, aspect: () => aspect, fetchPose: never,
      drawAtoms: never, keepDrawn: never, frame: never, status: never, error: never });
    session.install(scene, [], [{ name: "dock", kind: "poses", scene, origin: { kind: "entry", entry: "dock" } }]);
    poses.open({ name: "dock", receptor, scenes: new Map([[0, pose]]), requested: 0, shown: 0,
      list: { name: "dock", count: 1, receptor: true, poses: [{ index: 0, title: "", score: null, atoms: pose.header.atoms, properties: {} }] },
      loaded: { scene, style: session.style, atomBounds: scene.header.bounds, bounds: scene.header.bounds, reach: 0, timings: {} } as Loaded });
    poses.frame();
    await joinAll({ add: [], wait: [] }, { status: { textContent: "" }, stopped: () => false, add: never, error: never, summary: never,
      frame: never }); // nothing beside it: it stays on the pose
    const sees = () => camera.sees(scene.positions, radii, aspect);
    assert.equal(sees(), false);
    const commands = new Commands();
    registerClipCommands(commands, { session, camera, drawnAtoms: atoms.zoomAtoms });
    const clip = () => {
      assert.equal(commands.dispatch("clip resn UNL", "remote")?.ok, true);
      return camera.front;
    };
    const front = clip();
    opened.push([camera.target, camera.rotation, front]);
    zoomDrawn({ session, zoomTo: atoms.zoomTo, drawnAtoms: atoms.zoomAtoms }); // as `-c zoom`: the receptor too
    assert.equal(sees(), true);
    assert.notEqual(clip(), front); // which goes by the target
  }
  assert.deepEqual(opened, [opened[0], opened[0], opened[0]]);
});

test("waitingText names what waits, with its kind", () => {
  const out = entry("out", "poses");
  assert.equal(waitingText([]), "");
  assert.equal(waitingText([out]), "out (poses) waits in the scenes' menu, in the title bar");
  assert.equal(waitingText([out, water]), "out (poses) and water (orbital) wait in the scenes' menu, in the title bar");
  assert.equal(waitingText([out, water, md]),
    "out (poses), water (orbital) and md (trajectory) wait in the scenes' menu, in the title bar");
});

test("insideShown: every centre within the box shown, grown by 5 Å on every side", () => {
  const box: Bounds = [[0, 0, 0], [10, 20, 30]];
  assert.equal(insideShown(box, [[5, 5, 5]]), true);
  assert.equal(insideShown(box, [[-5, 25, 35], [15, -5, -5]]), true);
  for (let k = 0; k < 3; k++) {
    const under: [number, number, number] = [5, 5, 5], over: [number, number, number] = [5, 5, 5];
    under[k] = box[0][k] - 5.1;
    over[k] = box[1][k] + 5.1;
    assert.equal(insideShown(box, [under]), false);
    assert.equal(insideShown(box, [[5, 5, 5], over]), false);
  }
  // Nothing was shown (every object hidden): nothing lies inside it.
  assert.equal(insideShown(shownBox([], []), [[0, 0, 0]]), false);
});

test("shownBox takes the atoms drawn alone, by their centres; centreOf is their mean", () => {
  const positions = [1, 2, 3, -4, 5, 6, 100, 100, 100], radii = [0, 0, 0, 1.5, 0, 0, 0, 2, 0, 0, 0, 0];
  assert.deepEqual(shownBox(positions, radii), [[-4, 2, 3], [1, 5, 6]]);
  assert.deepEqual(centreOf([1, 2, 3, 3, 6, -3]), [2, 4, 0]);
});
