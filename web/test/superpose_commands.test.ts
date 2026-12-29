// `superpose A on B`, over the real Session: what the line takes, answers and refuses, undo, a docking's poses, what a session
// writes and reads back, and what the interactions and the overlaps leave out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nameObject } from "../src/core/objects.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { placed, placeOf } from "../src/core/place.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import type { EngineEvent, InteractionsPayload } from "../src/net/api.ts";
import { registerAlignCommands } from "../src/session/align_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { systemAround } from "../src/session/interaction_texts.ts";
import { laidOf, laidPairs, leftOut } from "../src/session/laid.ts";
import { placesWith } from "../src/session/object_list.ts";
import { objectLines } from "../src/session/object_lines.ts";
import { registerOverlapCommands } from "../src/session/overlap_commands.ts";
import { placeLine, registerPlaceCommand } from "../src/session/place_commands.ts";
import { registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { parseSuperpose, registerSuperposeCommand } from "../src/session/superpose_commands.ts";

const AWAY = placeOf([40, -7, 12], [0.1, -0.7, 0.1, 0.7])!;
/** Sequences of 30 residues, each residue of one like that of the others there, none the same. */
const [X, Y, Z] = ["AVLIFW", "SIMVYF", "TLIMWY"].map((letters) => Array.from("041532201453205134425031254103", (k) =>
  ({ A: "ALA", V: "VAL", L: "LEU", I: "ILE", F: "PHE", W: "TRP", S: "SER", M: "MET", Y: "TYR", T: "THR" })[letters[Number(k)]]!));

/** A chain: its letter, its residues, which fold it has and where it is along x. */
type Made = [letter: string, residues: readonly string[], seed: number, x: number];

/** A structure of these chains, N, CA and C a residue, and a ligand BEN of one atom; `away`: moved by AWAY. */
function structure(name: string, chains: readonly Made[], { away = false, last = "BEN" } = {}): Scene {
  const residues = [...chains.flatMap(([letter, names, seed, x]) => names.map((residue, k) => ({ residue, letter, number: k + 1,
    at: [x + 9 * Math.sin(0.31 * k + seed), 9 * Math.cos(0.43 * k + 2 * seed), 8 * Math.sin(0.17 * k + seed) + 0.1 * k] }))),
  { residue: last, letter: "", number: 900, at: [0, 0, 0] }];
  const atoms = residues.flatMap(({ residue, at: [x, y, z] }, r) => (residue === last ? [{ r, atom: "C1", at: [x, y, z] }]
    : [["N", -0.7], ["CA", 0], ["C", 0.7]].map(([atom, d]) => ({ r, atom: atom as string, at: [x + (d as number), y, z] }))));
  const n = atoms.length, table = (of: string[]) => [...new Set(of)];
  const names = { atoms: ["N", "CA", "C", "C1"], residues: table(residues.map((r) => r.residue)), chains: table(residues.map((r) => r.letter)) };
  const positions = Float32Array.from(atoms.flatMap((a) => a.at));
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: residues.length,
      bounds: [[-99, -99, -99], [99, 99, 99]], box: null, categories: ["protein", "ligand"], names, arrays: {} },
    positions: away ? placed(positions, AWAY) : positions, elements: new Uint8Array(n).fill(6),
    categories: Uint8Array.from(atoms, (a) => (a.atom === "C1" ? 1 : 0)), radii: new Float32Array(n).fill(1.7),
    residueIndex: Uint32Array.from(atoms, (a) => a.r), bonds: new Uint32Array(0),
    atomNames: Uint16Array.from(atoms, (a) => names.atoms.indexOf(a.atom)),
    residueNames: Uint16Array.from(residues, (r) => names.residues.indexOf(r.residue)),
    residueChains: Uint16Array.from(residues, (r) => names.chains.indexOf(r.letter)),
    residueNumbers: Int32Array.from(residues, (r) => r.number),
  }, name);
}

const mio = () => structure("mio", [["", X, 1, 0], ["", Y, 2, 40]]);
const other = (name = "4G73") => structure(name, [["B", Y, 2, 40], ["A", X, 1, 0]], { away: true });

/** A session with these scenes open, of their kinds, and its commands. */
function opened(scenes: readonly Scene[], kinds: Record<string, string> = {}) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), shown = { frame: null as number | null };
  scenes.forEach((scene, k) => {
    const name = scene.header.objects![0], origin = { kind: "entry" as const, entry: name };
    const part = { name, kind: kinds[name] ?? "structure", scene, origin };
    if (k) session.add(part);
    else session.install(scene, [], [part]);
  });
  const place = (id: number, at: Parameters<typeof placesWith>[2]) => { session.setPlaces(placesWith(session.objects, id, at)); };
  const history = new History({
    read: () => ({ style: session.style, look: session.look, rules: session.rules, places: session.places, front: null }),
    apply: (state) => { session.setPlaces(state.places!); } });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  registerPlaceCommand(commands, { get objects() { return session.objects; }, place });
  registerSuperposeCommand(commands, { session, place, frame: () => shown.frame });
  registerSetCommands(commands, { session });
  const dispatch = (line: string) => commands.dispatch(line, "console")!;
  const run = (line: string) => {
    const result = dispatch(line);
    assert.ok(result.ok, `${line}: ${JSON.stringify(result)}`);
    return result.text;
  };
  const refused = (line: string, position: number, words: RegExp) => {
    const result = dispatch(line);
    assert.ok(!result.ok, line);
    assert.match(result.message, words);
    assert.equal(result.position, position, `${line}: ${result.message}`);
  };
  /** Where the atoms of an object are drawn. */
  const drawn = (name: string) => {
    const mask = selectAtoms(session.installed!, `object ${name}`);
    return Array.from(session.installed!.positions).filter((_, i) => mask[Math.floor(i / 3)]);
  };
  const context = () => session.objects.flatMap((o) =>
    (o.place ? [placeLine(o.name, o.place, laidOf(session.objects, o)?.on.name)] : []));
  const copy = (name: string, text: string) => session.copy(name, selectAtoms(session.installed!, text),
    { text, before: session.objects.map(({ id, name }) => ({ id, name })), context: context() });
  const lines = () => objectLines({ objects: session.objects, closed: session.closed, rules: session.rules,
    poseRuleOf: (rule) => session.poseRuleOf(rule) }, []).lines;
  const laid = () => laidPairs(session).map(({ over, under }) => `${over.name} on ${under.name}`);
  return { session, commands, history, shown, dispatch, run, refused, drawn, copy, lines, laid };
}

const FOUND = "B on 2, A on 1 · 0.00 Å over 60 CA, 100 % identical · 60 within 2 Å";

test("the line: split at ` on `, then core and the pairs of chains, in any order", () => {
  const { a, b, core, chains } = parseSuperpose("superpose object x and resi 1 on mio, A=2 B=1 , CORE");
  assert.deepEqual([a, b, core], [{ text: "object x and resi 1", position: 10 }, { text: "mio", position: 33 }, true]);
  assert.deepEqual(chains, [{ x: "A", y: "2", position: 38 }, { x: "B", y: "1", position: 42 }]);
  for (const [line, position] of [["superpose", 9], ["superpose x", 11], ["superpose on y", 9], ["superpose x on", 14],
    ["superpose x on y,", 17], ["superpose x on y, near", 18], ["superpose x on y, A=1 A=2", 22], ["superpose x on y, A=1 B=1", 22]] as const) {
    assert.throws(() => parseSuperpose(line), { name: "CommandError", position }, line);
  }
});

test("the whole of A lies on B, which stays, and it says what went where; again, the very same place", () => {
  const { session, run, drawn, laid } = opened([mio(), other()]), before = drawn("mio"), scene = session.installed;
  assert.equal(run("superpose 4G73 on mio"), `superpose · 4G73 on mio · ${FOUND}`);
  assert.deepEqual([drawn("mio"), session.installed === scene, laid()], [before, true, ["4G73 on mio"]]);
  const [b, a] = [drawn("mio"), drawn("4G73")]; // Y then X, and the ligand
  [...a.slice(270, 540), ...a.slice(0, 270)].forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-3, `${i}`));
  const { places } = session;
  run("superpose 4G73 on mio");
  assert.equal(session.places, places);
  // B where it is drawn, not where its file has it.
  run("place mio 5 6 7 0 0 0 1");
  assert.deepEqual(laid(), []);
  run("superpose 4G73 on mio");
  assert.ok(Math.abs(drawn("4G73")[270] - drawn("mio")[0]) < 1e-3);
});

test("a name wins over a word of the language, and it says so; a selection of one object's atoms is a side too", () => {
  const { run, refused } = opened([mio(), other("protein")]);
  assert.equal(run("superpose protein on mio"), `superpose · protein on mio · ${FOUND} · protein read as the object of that name`);
  assert.equal(run("superpose object protein and chain A on object mio and resi 5-25"),
    "superpose · protein on mio · A on 1 · 0.00 Å over 21 CA, 100 % identical · 21 within 2 Å");
  run("define half = object mio and index 0-89");
  assert.match(run("superpose protein on half, core"), /A on 1 · 0\.00 Å over 30 CA, .* · core 0\.00 Å over \d+ · B alone/);
  // A set in parentheses is the set.
  assert.match(run("superpose protein on (half)"), /A on 1 · 0\.00 Å over 30 CA, .* · B alone/);
  refused("superpose protein on (nobody)", 21, /^no object 'nobody' is open: mio or protein$/);
  // Two residues of each chain: neither is enough alone, together they are.
  assert.equal(run("superpose object protein and resi 1-2 on object mio and resi 1-2"),
    "superpose · protein on mio · B on 2, A on 1 · 0.00 Å over 4 CA, 100 % identical · 4 within 2 Å");
});

test("an object named `on` is either side", () => {
  const { run, refused } = opened([mio(), other("on")]);
  assert.equal(run("superpose on on mio"), `superpose · on on mio · ${FOUND}`);
  assert.equal(run("superpose mio on on"), "superpose · mio on on · 1 on A, 2 on B · 0.00 Å over 60 CA, 100 % identical · 60 within 2 Å");
  refused("superpose on mio", 9, /^'superpose' needs an object or a selection before 'on'/);
});

test("a chain of two residues beside a longer one goes where it fits best of the two there are", () => {
  const u = ["ASP", ...Y.slice(1)], numbered = (scene: Scene) => {
    const { names } = scene.header; // all but A, and the ligand, lack their first four residues
    scene.residueChains.forEach((c, r) => { if (["B", "C"].includes(names.chains[c])) scene.residueNumbers[r] += 4; });
    return scene;
  };
  const { run } = opened([numbered(structure("ref", [["A", X, 1, 0], ["B", u, 2, 25], ["C", u, 5, 50]])),
    numbered(structure("model", [["A", X, 1, 0], ["B", u, 5, 35]]))]);
  assert.match(run("superpose object model and resi 1-6 on object ref and resi 1-6"),
    /^superpose · model on ref · A on A, B on B · 1\.00 Å over 8 CA, 100 % identical · 8 within 2 Å/);
});

test("chains named are paired as they are named, and no others", () => {
  const { run, refused } = opened([mio(), other()]);
  assert.equal(run("superpose 4G73 on mio, A=1"),
    "superpose · 4G73 on mio · A on 1 · 0.00 Å over 30 CA, 100 % identical · 30 within 2 Å · B alone");
  assert.match(run("superpose 4G73 on mio, B=1 A=2"), / · B on 1, A on 2 · .* 0 % identical/);
  refused("superpose 4G73 on mio, X=1", 23, /^4G73 has no chain X: B, A$/);
  refused("superpose 4G73 on mio, A=1 B=3", 27, /^mio has no chain 3: 1, 2$/);
});

test("nearly the same: another pairing, with its line, which gives it", () => {
  // The same chain twice, a little apart from one half turn of the other.
  const pair = (name: string, letters: string[], away = false) => {
    const scene = structure(name, [[letters[0], X, 1, 15], [letters[1], X, 1, 15]], { away: false });
    for (let i = 90; i < 180; i++) for (let d = 0; d < 2; d++) scene.positions[i * 3 + d] *= -1;
    for (let i = 90; i < 180; i++) scene.positions[i * 3 + 2] += 0.2 * Math.sin(i);
    return away ? { ...scene, positions: placed(scene.positions, AWAY) } : scene;
  };
  const { run } = opened([pair("mio", ["1", "2"]), pair("x", ["A", "B"], true)]);
  const said = run("superpose x on mio"), line = /nearly the same, 0\.\d\d Å: (superpose x on mio, A=2 B=1)$/.exec(said);
  assert.ok(line && said.includes(" · A on 1, B on 2 · 0.00 Å"), said);
  assert.match(run(line[1]), / · A on 2, B on 1 · 0\.[0-4]\d Å over 60 CA/);
});

test("refused, nothing moving: each at the side it is of, saying why", () => {
  const { session, run, refused, dispatch } = opened([mio(), other(), structure("tryp", [["A", Y.map(() => "GLY"), 3, 0]])]);
  refused("superpose nobody on mio", 10, /^no object 'nobody' is open: mio, 4G73 or tryp$/);
  refused("superpose resi 5 on mio", 10, /^'resi 5' has atoms of mio, 4G73 and tryp: /);
  refused("superpose resi 999 on mio", 10, /selects no atoms/);
  refused("superpose tryp on object tryp and resi 1", 18, /^both are of tryp/);
  refused("superpose tryp on object mio and resn BEN", 18, /^superpose needs protein or nucleic acid on both sides$/);
  refused("superpose object 4G73 and chain A and resi 1-2 on mio", 10, /under 3 pairs of CA/);
  assert.equal(session.places.size, 0);
  session.add({ name: "odd", kind: "structure", scene: structure("odd", [["A", Z, 3, 0]]) });
  refused("superpose odd on tryp", 10, /^odd and tryp have no chain alike, the nearest \d+ % identical: name the parts that are equal/);
  const none = /^odd and 4G73 have no chain alike, the nearest 0 % identical: name the parts that are equal, (superpose object odd and chain A and resi \d+-\d+ on object 4G73 and chain [AB] and resi \d+-\d+)$/;
  const told = dispatch("superpose odd on 4G73");
  assert.ok(!told.ok && none.test(told.message), JSON.stringify(told));
  assert.equal(session.places.size, 0);
  // The parts it names are laid, however unlike.
  assert.match(run(none.exec(told.message)![1]), / on [AB] · .* Å over \d+ CA, 0 % identical/);
  const benzene = opened([structure("benzene", [["A", X, 1, 0]])], { benzene: "orbital" });
  benzene.refused("superpose benzene on benzene", 10, /^benzene is a calculation: its orbitals are where it was calculated$/);
});

test("align with two objects' names is refused with the line to type; with any other text, as before", () => {
  const { session, commands, refused } = opened([mio(), other()]);
  registerAlignCommands(commands, { session, trajectory: () => null, frame: () => Promise.reject(new Error()), redraw: () => {} });
  refused("align 4G73, mio", 6, /^align holds a run's frames; this puts one on the other: superpose 4G73 on mio$/);
  refused("align protein", 0, /^align needs a trajectory open$/);
  refused("center 4G73, mio", 7, /unknown word '4G73,'/);
});

test("a run says at which frame; a copy made from A stays, and is named", () => {
  const { shown, run, copy, drawn } = opened([mio(), other()], { "4G73": "trajectory" });
  shown.frame = 12;
  assert.equal(run("superpose 4G73 on mio"), `superpose · 4G73 on mio · ${FOUND} · at frame 12`);
  copy("lig", "object 4G73 and resn BEN");
  copy("own", "object mio and resn BEN");
  const at = drawn("lig");
  run("place 4G73 off");
  assert.equal(run("superpose 4G73 on mio"), `superpose · 4G73 on mio · ${FOUND} · at frame 12 · not moved: lig`);
  assert.deepEqual(drawn("lig"), at);
});

test("one step of undo, which takes it off and gives it back, lying on the other as it was", () => {
  const { session, history, run, laid } = opened([mio(), other()]);
  history.clear();
  run("superpose 4G73 on mio");
  const { places } = session;
  assert.equal(run("undo"), "undo · superpose 4G73 on mio");
  assert.deepEqual([session.places.size, laid()], [0, []]);
  run("redo");
  assert.deepEqual([session.places, laid()], [places, ["4G73 on mio"]]);
  // Any other place of either drops it; undone, it is there again. The same numbers by hand are another place.
  for (const line of ["place mio 1 0 0 0 0 0 1", "place mio off", placeLine("4G73", session.objects[1].place), "place 4G73 off"]) {
    run(line);
    assert.deepEqual(laid(), [], line);
    run("undo");
    assert.deepEqual(laid(), ["4G73 on mio"], line);
  }
});

test("a docking takes the poses kept from it along, which do not lie on the other; it is not laid on one of them", () => {
  const { session, run, refused, laid, lines } = opened([other("dock"), mio()], { dock: "poses" });
  session.add({ name: "dock-1", kind: "pose", scene: structure("dock-1", [["A", X, 1, 0]]),
    origin: { kind: "pose", docking: "dock", pose: 0, colour: "#238c8c" } });
  run("superpose dock on mio");
  const [dock, , pose] = session.objects;
  assert.deepEqual([laid(), pose.place], [["dock on mio"], { translation: dock.place!.translation, rotation: dock.place!.rotation }]);
  // One line for both, under one answer.
  assert.deepEqual(lines().slice(-2), [laidOf(session.objects, dock)!.said!.replace(/^/, "# "), placeLine("dock", dock.place, "mio")]);
  refused("superpose dock on dock-1", 18, /^dock-1 was kept from dock and goes with it: superpose dock-1 on dock$/);
  run("superpose dock-1 on dock");
  assert.deepEqual(laid(), ["dock on mio", "dock-1 on dock"]);
  run("place dock off");
  assert.deepEqual(laid(), []);
});

// ---- a session's lines ----------------------------------------------------------------------------------------------

test("a session says the answer over the line it made, after that of what it lies on, by the names now; read back, it lies there", () => {
  const { session, run, lines, copy } = opened([other(), mio()]);
  run("place mio 5 6 7 0 0 0 1");
  run("superpose 4G73 on mio");
  const line = placeLine("4G73", session.objects[0].place, "mio"), comment = `# superpose · 4G73 on mio · ${FOUND}`;
  assert.deepEqual(lines(), ["open 4G73", "add mio", "place mio 5 6 7 0 0 0 1", comment, line]);
  // Before a copy made then, once; renamed, all say the new names.
  copy("lig", "object 4G73 and resn BEN");
  session.rename("mio", "ref");
  const [renamed, said] = [line, comment].map((text) => text.replace("on mio", "on ref"));
  assert.deepEqual(lines(), ["open 4G73", "add mio as ref", "place ref 5 6 7 0 0 0 1", said, renamed, "object lig = object 4G73 and resn BEN"]);
  // Put back since: the copy's lines still say what there was.
  run("place 4G73 off");
  assert.deepEqual(lines().slice(3), [renamed, "object lig = object 4G73 and resn BEN", "place 4G73 off"]);
  const again = opened([other(), mio()]);
  again.run("place mio 5 6 7 0 0 0 1");
  again.run(line);
  assert.deepEqual([again.laid(), again.lines().slice(2)], [["4G73 on mio"], ["place mio 5 6 7 0 0 0 1", line]]);
  again.refused(line.replace("on mio", "on nobody"), line.length - 3, /^no object 'nobody' is open/);
  again.refused(line.replace("on mio", "on 4G73"), line.length - 3, /^4G73 does not lie on itself$/);
  again.refused(line.replace(" on mio", " on"), line.length - 4, /^'on' needs the name/);
  // What it lay on closed: it lies on nothing.
  again.session.remove("mio");
  assert.deepEqual([again.laid(), again.lines().at(-1)], [[], placeLine("4G73", again.session.objects[0].place)]);
});

// ---- what they leave out --------------------------------------------------------------------------------------------

test("overlaps: laid on one another they do not touch, but when both are asked for, or one is moved since", () => {
  const { session, commands, run } = opened([mio(), other(), structure("far", [["A", Y, 5, 300]])]);
  registerOverlapCommands(commands, { session });
  const count = (line: string) => Number(/^overlaps · (\d+) pair/.exec(run(line))?.[1] ?? 0);
  run("superpose 4G73 on mio");
  const own = count("overlaps object mio");
  assert.match(run("overlaps object mio").split("\n")[0], / · 4G73 left out, superposed$/);
  assert.match(run("overlaps object 4G73").split("\n")[0], / · mio left out, superposed$/);
  assert.match(run("overlaps").split("\n")[0], / · 4G73 on mio left out, superposed$/);
  assert.doesNotMatch(run("overlaps object far"), /left out/);
  const both = "overlaps object mio or object 4G73";
  assert.doesNotMatch(run(both), /left out/);
  assert.ok(count(both) > count("overlaps") + 100, `${count(both)}, ${own}`);
  run("place mio off");
  assert.doesNotMatch(run("overlaps object mio"), /left out/);
  assert.ok(count("overlaps object mio") > own + 100);
});

test("overlaps found before: those between the two are not drawn while one lies on the other, and are again once undone", () => {
  const chains: Made[] = [["A", X, 1, 0], ["B", Y, 2, 40]], { session, commands, run } = opened([mio(), structure("near", chains)]);
  const lines = registerOverlapCommands(commands, { session }), all = session.installed!.atomOwners!;
  const across = () => lines.pairs.filter((p) => all[p.a] !== all[p.b]).length;
  for (const [line, kept] of [["overlaps", false], ["overlaps object near", false], ["overlaps object mio or object near", true]] as const) {
    run(line);
    const found = [lines.pairs.length, across()], { segments } = lines;
    assert.ok(found[1] > 100 && found[0] > found[1] && segments.length === found[0], `${line}: ${found}`);
    run("superpose near on mio");
    lines.follow(); // as the view does once an object is put somewhere
    assert.deepEqual([lines.pairs.length, across()], kept ? found : [found[0] - found[1], 0], line);
    assert.equal(lines.segments.length, lines.pairs.length);
    run("undo");
    lines.follow();
    assert.deepEqual([lines.pairs.length, across(), lines.segments], [...found, segments], line);
  }
});

test("interactions of one laid and of another object: each has all of its own, asked apart, in one answer", async () => {
  const { session, commands, run } = opened([mio(), other(), structure("lig", [])]), asked: InteractionsPayload[] = [];
  // Every residue of A with every other one that has an atom within 8 Å.
  registerInteractionCommands(commands, { session, ask: async (payload) => {
    asked.push(payload);
    const { atoms, positions, a } = payload, events = new Map<string, EngineEvent>();
    atoms.forEach(({ residue: ra }, i) => atoms.forEach(({ residue: rb }, j) => {
      const d = Math.hypot(...[0, 1, 2].map((k) => positions[i][k] - positions[j][k]));
      if (a.includes(ra) && !a.includes(rb) && d < 8 && !events.has(`${ra} ${rb}`)) {
        events.set(`${ra} ${rb}`, { type: "contact", sense: "", cumple: 1, d, d2: null, ang: null, ang2: null, at_a: i, at_b: j,
          agua: null, agua2: null, atoms_a: [], atoms_b: [], ra, rb });
      }
    }));
    return { events: [...events.values()] };
  } });
  /** What an answer says of what is left out, and the residues it finds together. */
  const found = async (sel: string) => {
    const result = commands.dispatch(`interactions ${sel}`, "console")!;
    assert.ok(result.ok && result.later, sel);
    const last = await result.later;
    assert.ok(last.ok, sel);
    return { said: / · [^·]* left out, superposed(?= · no hydrogens |$)/.exec(last.text.split("\n")[0])?.[0] ?? "",
      pairs: session.interactions!.events.map((e) => `${e.ra} ${e.rb}`).sort() };
  };
  run("superpose 4G73 on mio");
  const part = "object 4G73 and resi 5-25", scene = session.installed!, owners = scene.atomOwners!;
  const [lig, laid] = [await found("object lig"), await found(part)], once = asked.length;
  const own = new Set(Array.from(selectAtoms(scene, part)).flatMap((v, i) => (v ? [scene.residueIndex[i]] : [])));
  const of = (k: number) => new Set(Array.from(owners).flatMap((o, i) => (o === k ? [scene.residueIndex[i]] : [])));
  const [mios, ligs] = [of(0), of(2)], sides = (pair: string) => pair.split(" ").map(Number);
  assert.ok(lig.pairs.some((pair) => mios.has(sides(pair)[1])) && laid.pairs.length > 0);
  // Those of one alone and of the other alone, but between the two, both asked for; none of 4G73's with mio.
  const both = await found(`object lig or (${part})`);
  assert.equal(asked.length, once + 2);
  assert.deepEqual(both, { said: " · mio left out, superposed", pairs: [...lig.pairs.filter((pair) => !own.has(sides(pair)[1])),
    ...laid.pairs.filter((pair) => !ligs.has(sides(pair)[1]))].sort() });
  assert.ok(!both.pairs.some((pair) => own.has(sides(pair)[0]) && mios.has(sides(pair)[1])));
  // A water of one joins nothing to the other; one of a third does.
  const { parts } = leftOut(session, scene, selectAtoms(scene, `object lig or (${part})`))!;
  const [atomOf, rb] = [(k: number) => owners.indexOf(k), [...mios][0]], ra = [...ligs][0];
  const joins = (agua: number | null) => parts.filter(({ theirs }) => theirs({ ra, rb, agua, agua2: null })).length;
  assert.deepEqual([joins(null), joins(atomOf(0)), joins(atomOf(2)), joins(atomOf(1))], [1, 1, 1, 0]);
});

test("interactions of a third object: what joins the two laid is dropped, by a water too; its own with each are kept", async () => {
  const { session, commands, run } = opened([mio(), other(), structure("lig", [])]), asked: InteractionsPayload[] = [];
  /** All there is around these atoms, nothing taken from it, as it is sent. */
  const around = (sel: string) => systemAround(session.installed!, selectAtoms(session.installed!, sel));
  let sel = "object lig";
  // Of lig with each of the two (0: mio, 1: 4G73), alone or through waters of theirs.
  const BRIDGES: [on: number, ...waters: number[]][] = [[0], [1], [0, 1], [1, 0], [0, 0], [2, 0, 1]];
  registerInteractionCommands(commands, { session, ask: async (payload) => {
    asked.push(payload);
    const { atoms } = around(sel), owners = session.installed!.atomOwners!;
    const atomOf = (o: number | undefined) => (o === undefined ? null : atoms.findIndex((i) => owners[i] === o));
    const residueOf = (o: number) => payload.atoms[atomOf(o)!].residue;
    return { events: BRIDGES.map(([on, first, second], d): EngineEvent => ({
      type: "water_bridge", sense: "", cumple: 1, d, d2: null, ang: null, ang2: null, at_a: null, at_b: null,
      agua: atomOf(first), agua2: atomOf(second), atoms_a: [], atoms_b: [], ra: residueOf(2), rb: residueOf(on) })) };
  } });
  /** Which of those it keeps, and the answer's first line. */
  const found = async () => {
    const result = commands.dispatch(`interactions ${sel}`, "console")!;
    assert.ok(result.ok && result.later, sel);
    const last = await result.later;
    assert.ok(last.ok, sel);
    return [session.interactions!.events.map((e) => BRIDGES[e.d!]), last.text.split("\n")[0].split(" · no hydrogens ")[0]];
  };
  run("superpose 4G73 on mio");
  assert.deepEqual(await found(), [[[0], [1], [0, 0]], "interactions · 3 (3 water_bridge)"]);
  assert.deepEqual(asked, [around(sel).payload]);
  sel = "object lig or object mio or object 4G73"; // both asked for
  assert.deepEqual((await found())[0], BRIDGES);
});

test("interactions: what is of the other one is not sent, and it says so; asked again as it is laid", async () => {
  const { session, commands, run } = opened([mio(), other()]), asked: InteractionsPayload[] = [];
  const lines = registerInteractionCommands(commands, { session, ask: async (payload) => {
    asked.push(payload);
    return { events: [] };
  } });
  const answer = async (line: string) => {
    const result = commands.dispatch(line, "console")!, last = result.ok && result.later ? await result.later : result;
    assert.ok(last.ok, line);
    return last.text.split(" · no hydrogens ")[0]; // what is lacking comes last
  };
  const sel = "interactions object mio and resn BEN";
  run("superpose 4G73 on mio");
  assert.equal(await answer(sel), "interactions · 0 · 4G73 left out, superposed");
  const alone = asked.at(-1)!.residues.length;
  assert.equal(await answer("interactions resn BEN"), "interactions · 0"); // both ligands
  assert.equal(asked.at(-1)!.residues.length, 2 * alone);
  await answer(sel);
  run("place mio off"); // no longer laid: the lines followed are asked again, with both
  lines.follow();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked.at(-1)!.residues.length, 2 * alone);
  run("undo");
  lines.follow();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked.at(-1)!.residues.length, alone);
});
