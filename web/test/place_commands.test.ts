// `place`, over the real Session: what the line takes and answers, where every way of writing positions leaves each object
// (its own, placed, bit for bit), what stays the very same, the box, a docking's kept poses, and a session's lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { shapeDrawn } from "../src/core/cell_shape.ts";
import { layoutOf } from "../src/core/layout.ts";
import { nameObject } from "../src/core/objects.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { type Place, placed, placeOf } from "../src/core/place.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import { movedCorners, registerBoxCommands } from "../src/session/box_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { onlyShown, placesWith } from "../src/session/object_list.ts";
import { objectLines, type OpenObject } from "../src/session/object_lines.ts";
import { type MadeFrom, madeNow } from "../src/session/origin.ts";
import { placeAnswer, placeLine, registerPlaceCommand } from "../src/session/place_commands.ts";
import { keepPose, type PoseBrowser } from "../src/session/pose_browser.ts";
import { Session, type SessionEvent } from "../src/session/session.ts";

const THERE = placeOf([31.25, -12.5, 7.75], [0.36, -0.48, 0.48, 0.64])!, BACK = placeOf([0, 3, 0], [0, 0, 1, 0])!;
const MOVE = "31.25 -12.5 7.75 0.36 -0.48 0.48 0.64", CELL = [30, 31, 32, 90, 90, 90];

/** A structure of these residues, two atoms each, from x on, named so. */
function structure(name: string, x: number, residues: string[], box: number[] | null = null): Scene {
  const m = residues.length, n = 2 * m, table = [...new Set(residues)];
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: m,
      bounds: [[x, 0, 0], [x + n, 1, 1]], box, categories: ["protein", "ligand"],
      names: { atoms: ["CA", "O"], residues: table, chains: ["A"] }, arrays: {} },
    positions: Float32Array.from({ length: 3 * n }, (_, i) => [x + 1.3 * Math.floor(i / 3), Math.sin(i), i / 7][i % 3]),
    elements: Uint8Array.from({ length: n }, (_, i) => [6, 8][i % 2]),
    categories: Uint8Array.from({ length: n }, (_, i) => (residues[i >> 1] === "ALA" ? 0 : 1)),
    radii: new Float32Array(n).fill(1.7), residueIndex: Uint32Array.from({ length: n }, (_, i) => i >> 1),
    bonds: new Uint32Array(0), atomNames: Uint16Array.from({ length: n }, (_, i) => i % 2),
    residueNames: Uint16Array.from(residues, (r) => table.indexOf(r)), residueChains: new Uint16Array(m),
    residueNumbers: Int32Array.from({ length: m }, (_, i) => i + 1),
  }, name);
}

const tryp = () => structure("tryp", 0, ["ALA", "ALA", "BEN", "HOH"], CELL);
const cage = () => structure("cage", 40, ["ALA", "GLY"]);

/** A session with `tryp` alone, or a scene and its kind, and its commands. */
function opened(scene = tryp(), kind = "structure") {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), log: SessionEvent[] = [];
  const name = scene.header.objects![0];
  session.install(scene, [], [{ name, kind, scene, origin: { kind: "entry", entry: name } }]);
  for (const event of ["objects", "scene", "pick", "selection", "rules", "sets"] as const) {
    session.on(event, () => log.push(event));
  }
  registerPlaceCommand(commands, { get objects() { return session.objects; },
    place: (id, place) => { session.setPlaces(placesWith(session.objects, id, place)); } });
  const dispatch = (line: string) => commands.dispatch(line, "console")!;
  const run = (line: string) => {
    const result = dispatch(line);
    assert.ok(result.ok, `${line}: ${JSON.stringify(result)}`);
    return result.text;
  };
  return { session, commands, log, dispatch, run };
}

const made = (session: Session, text: string, context: string[] = []): MadeFrom =>
  ({ text, before: session.objects.map(({ id, name }) => ({ id, name })), context });

/** Each object of the session is where its place puts its own positions, bit for bit. */
function assertPlaced(session: Session, what: string): void {
  const layout = layoutOf(session.objects), at = new Float32Array(session.installed!.positions.length);
  session.objects.forEach((o, k) => {
    const own = placed(o.scene.positions, o.place);
    for (let i = 0; i < o.scene.header.atoms; i++) at.set(own.subarray(i * 3, i * 3 + 3), layout.atomOf(k, i) * 3);
  });
  assert.deepEqual(session.installed!.positions, at, what);
}

test("place NAME puts it there, answers where it is as `view` writes it, and off puts it back", () => {
  const { session, run } = opened(), own = session.installed!.positions.slice();
  assert.equal(run("place tryp"), "place · tryp · where its file has it");
  const there = "place · tryp · 31.250 -12.500 7.750 · 0.36000 -0.48000 0.48000 0.64000";
  assert.equal(run(`place tryp ${MOVE}`), there);
  assert.equal(run("place tryp"), there);
  assertPlaced(session, "placed");
  assert.deepEqual(session.objects[0].scene.positions, own);
  assert.equal(run("place tryp -0.0001 1e2 .5 0 0 0 -3"), "place · tryp · 0.000 100.000 0.500 · 0.00000 0.00000 0.00000 1.00000");
  assert.equal(run("place tryp OFF"), "place · tryp · where its file has it");
  assert.deepEqual(session.installed!.positions, own);
  assert.equal("place" in session.objects[0], false);
});

test("refused: no name, no such object, no number, too few or many, no length, a calculation", () => {
  const { session, dispatch } = opened(), takes = "'place' takes X Y Z QX QY QZ QW after the name, off, or nothing";
  for (const [line, message, position] of [
    ["place", "'place' needs an object name", 5], ["place nobody", "no object 'nobody' is open: tryp", 6],
    ["place tryp 1 2 3", takes, 16], ["place tryp 1 2 three 0 0 0 1", takes, 15], ["place tryp 1 2 1e999 0 0 0 1", takes, 15],
    ["place tryp 1 2 0x10 0 0 0 1", takes, 15], ["place tryp 1 2 Infinity 0 0 0 1", takes, 15],
    ["place tryp 1 2 3 0 0 0 1 9", takes, 25], ["place tryp off now", takes, 11], ["place tryp back", takes, 11],
    ["place tryp 1 2 3 0 0 0 0", "a rotation of zero length", 17]] as const) {
    assert.deepEqual(dispatch(line), { ok: false, position, message }, line);
  }
  assert.equal(session.places.size, 0);
  const benzene = opened(structure("benzene", 0, ["UNL"]), "orbital");
  for (const line of ["place benzene", `place benzene ${MOVE}`, "place benzene off"]) {
    assert.deepEqual(benzene.dispatch(line), { ok: false, position: 6,
      message: "benzene is a calculation: its orbitals are where it was calculated" }, line);
  }
});

test("a lone object first placed: an installed scene of its own, its atoms, indices, rules and masks the very ones", () => {
  const { session, log, run } = opened(), before = session.installed!, own = before.positions.slice();
  const mask = selectAtoms(before, "resn BEN"), summary = selectionSummary(before, mask);
  session.addRule({ kind: "color", value: [1, 2, 3] }, "resn BEN", mask);
  session.setSelection({ scene: before, mask, ...summary, text: "resn BEN" });
  session.setSelection({ scene: before, mask: mask.slice(), ...summary, text: "not not resn BEN" });
  session.defineSet("lig", session.selection!);
  session.setPick(4);
  const { rules, selection, sets, history } = session;
  log.length = 0;
  run(`place tryp ${MOVE}`);
  const { installed } = session;
  assert.deepEqual([installed === before, session.keepsAtomsOf(before), session.objects[0].scene === before], [false, true, true]);
  assert.deepEqual([before.positions, session.objects[0].scene.positions], [own, own]);
  for (const key of Object.keys(before) as (keyof Scene)[]) {
    if (key !== "header" && key !== "positions") assert.equal(installed![key], before[key], key);
  }
  assert.deepEqual([session.rules === rules, session.picked], [true, 4]);
  assert.deepEqual([session.selection!.scene === installed, session.selection!.mask === selection!.mask,
    session.sets[0].scene === installed, session.sets[0].mask === sets[0].mask,
    session.history.at(-1)!.scene === installed, session.history.at(-1)!.mask === history.at(-1)!.mask], Array(6).fill(true));
  assert.deepEqual(log, ["objects", "scene", "pick", "selection", "rules", "sets"]);
  // From then on in place: the very scene, whatever place it is given.
  log.length = 0;
  run("place tryp 1 2 3 0 0 0 1");
  run("place tryp off");
  assert.deepEqual([session.installed === installed, installed!.positions, log], [true, own, ["objects", "objects"]]);
  assert.deepEqual(installed!.header.bounds, before.header.bounds);
  run("place tryp off"); // where it is already: nothing changes, nothing is said to
  assert.equal(log.length, 2);
});

test("every way positions are written leaves each object at its place: add, copy, move, close, a scene replaced, off", () => {
  const { session, run } = opened();
  run(`place tryp ${MOVE}`);
  const add = cage();
  session.add({ name: "cage", kind: "structure", scene: add });
  assertPlaced(session, "add");
  run("place cage 0 3 0 0 0 1 0");
  assertPlaced(session, "a second place");
  const where = (text: string) => {
    const mask = selectAtoms(session.installed!, text);
    return Array.from(session.installed!.positions).filter((_, i) => mask[Math.floor(i / 3)]);
  };
  const waters = where("resn HOH"), ligand = where("resn BEN");
  session.copy("w", selectAtoms(session.installed!, "resn HOH"), made(session, "resn HOH"));
  assertPlaced(session, "copy");
  assert.deepEqual([where("object w"), session.objects[2].place], [waters, undefined]); // where they were drawn
  session.move("lig", selectAtoms(session.installed!, "resn BEN"), made(session, "resn BEN"));
  assertPlaced(session, "move");
  assert.deepEqual([where("object lig"), session.objects[3].place, session.objects[0].place], [ligand, undefined, THERE]);
  run("place tryp 5 0 0 0 0 0 1"); // its atoms no run any more; those moved out of it stay
  assertPlaced(session, "a place among atoms moved");
  assert.deepEqual([where("object lig"), where("object w")], [ligand, waters]);
  run("place lig 1 1 1 1 0 0 0");
  assertPlaced(session, "atoms moved, placed");
  session.replace("cage", structure("cage", 60, ["ALA", "ALA", "GLY"]), () => []);
  assertPlaced(session, "replace");
  assert.deepEqual(session.objects[1].place, BACK);
  session.remove("tryp");
  assertPlaced(session, "close");
  for (const name of ["lig", "w"]) session.remove(name);
  assertPlaced(session, "one left, with a place");
  session.replace("cage", structure("cage", 70, ["ALA"]), () => []);
  assertPlaced(session, "a lone one replaced, with a place");
  run("place cage off");
  assertPlaced(session, "off");
});

test("the places come back with their scene, and are the very same map until one is put elsewhere", () => {
  const { session, run } = opened();
  run(`place tryp ${MOVE}`);
  const { places, installed } = session, positions = installed!.positions.slice(), back = session.keep();
  session.setVisible("tryp", false);
  run(`place tryp ${MOVE}`);
  assert.equal(session.places, places);
  const other = cage();
  session.install(other, [], [{ name: "cage", kind: "structure", scene: other }]);
  assert.equal(session.places.size, 0);
  back();
  assert.deepEqual([session.installed === installed, installed!.positions, [...session.places.values()]], [true, positions, [THERE]]);
});

test("onlyShown: an object put elsewhere is the same one", () => {
  const { session, run } = opened(), before = session.objects;
  run(`place tryp ${MOVE}`);
  assert.equal(onlyShown(before, session.objects), true);
  session.rename("tryp", "ref");
  assert.equal(onlyShown(before, session.objects), false);
  assertPlaced(session, "renamed");
  assert.deepEqual(session.objects[0].place, THERE);
});

test("the box is where the place of its object puts it, after its fit; another object's place leaves it", () => {
  const { session, commands, run } = opened();
  const shift = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] as [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [1, 2, 3] as [1, 2, 3] };
  const box = registerBoxCommands(commands, { session, trajectory: () => null, motion: () => shift });
  session.add({ name: "cage", kind: "structure", scene: cage() });
  run("box on");
  const fitted = movedCorners(shapeDrawn(CELL, null), shift);
  assert.deepEqual(box.corners, fitted);
  run(`place cage ${MOVE}`);
  box.follow();
  assert.deepEqual(box.corners, fitted);
  run(`place tryp ${MOVE}`);
  box.follow();
  assert.deepEqual(box.corners, placed(fitted, THERE));
  assert.deepEqual(box.segments[0].a, [...(box.corners as Float32Array).slice(0, 3)]);
});

/** A docking open, its pose 1 shown, and the browser it is kept from. */
function docking() {
  const view = opened(structure("dock", 0, ["ALA", "UNL"]), "poses");
  const keep = (k: number, as?: string) => keepPose(view.session, { name: "dock" } as PoseBrowser, k,
    structure("pose", 5 + k, ["UNL"]), "#238c8c", as);
  return { ...view, keep, places: () => view.session.objects.map((o) => o.place) };
}

test("a pose kept takes its docking's place, and a docking takes the poses kept from it along; a pose alone goes alone", () => {
  const { session, run, keep, places } = docking();
  keep(0);
  assert.equal("place" in session.objects[1], false);
  run(`place dock ${MOVE}`);
  keep(1);
  session.add({ name: "cage", kind: "structure", scene: cage() });
  assert.deepEqual(places(), [THERE, THERE, THERE, undefined]);
  assertPlaced(session, "poses kept");
  run("place dock-1 0 3 0 0 0 1 0");
  assert.deepEqual(places(), [THERE, BACK, THERE, undefined]);
  run("place dock off");
  assert.deepEqual(places(), [undefined, undefined, undefined, undefined]);
  assertPlaced(session, "off");
});

// ---- a session's lines ----------------------------------------------------------------------------------------------

const written = (session: Session) => objectLines({ objects: session.objects, closed: session.closed, rules: session.rules,
  poseRuleOf: (rule) => session.poseRuleOf(rule) }, []).lines;

test("placeLine: the numbers in full, without an exponent, which read again are the very same place", () => {
  const { session, run } = opened();
  for (let k = 1; k < 200; k++) {
    const place = placeOf([Math.sin(k) * 1e-7, Math.exp(k / 9), -k / 3], [Math.sin(k), Math.cos(k * 7), 1e-9 * k, -Math.sin(k * 3)])!;
    const line = placeLine("tryp", place);
    assert.doesNotMatch(line, /\de/);
    run(line);
    assert.deepEqual(session.objects[0].place, place);
  }
  assert.equal(placeLine("tryp", undefined), "place tryp off");
  assert.equal(placeAnswer("tryp", undefined), "place · tryp · where its file has it");
});

test("a session says where each object is after the lines that make them, before the hiding", () => {
  const { session, run } = opened();
  session.add({ name: "cage", kind: "structure", scene: cage() });
  assert.deepEqual(written(session), ["open tryp", "add cage"]);
  run(`place cage ${MOVE}`);
  session.setVisible("cage", false);
  assert.deepEqual(written(session), ["open tryp", "add cage", placeLine("cage", THERE), "object cage off"]);
});

test("a copy's lines say the places there were as it was made, once each, and the last say where things are", () => {
  const { session, run } = opened();
  const copy = (name: string, text: string) => session.copy(name, selectAtoms(session.installed!, text), made(session, text,
    session.objects.flatMap((o) => (o.place ? [placeLine(o.name, o.place)] : []))));
  session.add({ name: "cage", kind: "structure", scene: cage() });
  run(`place cage ${MOVE}`);
  copy("a", "object cage and resi 1");
  copy("b", "object cage and resi 2"); // cage is there already
  run("place cage 5 0 0 0 0 0 1");
  copy("c", "object cage and resi 1");
  run("place cage off");
  copy("d", "object cage and resi 2");
  run("place tryp 0 3 0 0 0 1 0");
  run("place a 1 0 0 0 0 0 1");
  const lines = ["open tryp", "add cage", placeLine("cage", THERE), "object a = object cage and resi 1",
    "object b = object cage and resi 2", "place cage 5 0 0 0 0 0 1", "object c = object cage and resi 1", "place cage off",
    "object d = object cage and resi 2", "place tryp 0 3 0 0 0 1 0", "place a 1 0 0 0 0 0 1"];
  assert.deepEqual(written(session), lines);
  // Renamed, the lines before the copies say its new name; closed, those are the ones there are.
  session.rename("cage", "host");
  const renamed = lines.map((l) => l.replace("add cage", "add cage as host").replace(/^(place|object . = object) cage/, "$1 host"));
  assert.deepEqual(written(session), renamed);
  session.remove("host");
  assert.deepEqual(written(session), [...renamed.slice(0, 9), "close host", ...renamed.slice(9)]);
});

test("a docking's line takes the poses kept along: only one that is elsewhere has a line of its own, after it", () => {
  const { session, run, keep } = docking();
  keep(0);
  run(`place dock ${MOVE}`);
  keep(1);
  assert.deepEqual(written(session), ["open dock", "pose add 1 #238c8c", "pose add 2 #238c8c", placeLine("dock", THERE)]);
  run("place dock-1 0 3 0 0 0 1 0");
  run("place dock-2 off");
  assert.deepEqual(written(session).slice(3), [placeLine("dock", THERE), "place dock-1 0 3 0 0 0 1 0", "place dock-2 off"]);
  // A pose kept after a copy's lines put its docking elsewhere is there as it comes.
  const dock: OpenObject = { id: 1, name: "dock", visible: true, origin: { kind: "entry", entry: "dock" } };
  const pose: OpenObject = { id: 3, name: "dock-1", visible: true,
    origin: { kind: "pose", docking: "dock", pose: 0, colour: "#238c8c" } };
  const lig: OpenObject = { id: 2, name: "lig", visible: true, origin: { kind: "copy",
    made: { text: "resn UNL", before: [{ id: 1, name: "dock" }], context: [placeLine("dock", THERE), "pose 1"] } } };
  const lines = (place?: Place) => objectLines({ objects: [dock, lig, { ...pose, ...(place ? { place } : {}) }], rules: [],
    poseRuleOf: () => null }, []).lines;
  const start = ["open dock", placeLine("dock", THERE), "pose 1", "object lig = resn UNL", "pose add 1 #238c8c", "remove 1"];
  assert.deepEqual(lines(), [...start, "place dock off"]); // the pose goes back with it
  assert.deepEqual(lines(THERE), [...start, "place dock off", placeLine("dock-1", THERE)]);
});

test("madeNow writes the names in a copy's place lines, two swapped too, as in its fit's", () => {
  const before = [{ id: 1, name: "a" }, { id: 2, name: "b" }];
  const from: MadeFrom = { text: "object a", before, context: ["place a 1 2 3 0 0 0 1", "place b 4 5 6 0 0 0 1", "pose 3",
    "align object b", "frame 2"] };
  assert.deepEqual(madeNow(from, [{ id: 1, name: "b" }, { id: 2, name: "a" }]).context,
    ["place b 1 2 3 0 0 0 1", "place a 4 5 6 0 0 0 1", "pose 3", "align object a", "frame 2"]);
  assert.equal(madeNow(from, before), from);
});
