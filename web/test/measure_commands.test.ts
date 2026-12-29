import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { type InteractionSegment, MEASURE } from "../src/core/interaction_lines.ts";
import { linesAmong } from "../src/core/lines_seen.ts";
import { screenAxes } from "../src/core/orient.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { Commands } from "../src/session/commands.ts";
import { angleAt, centreOf, distanceBetween, measureLabels, measureSegments, measureSessionLines,
  measuresList, parseMeasure, registerMeasureCommands, valueText } from "../src/session/measure_commands.ts";
import { registerOrientCommand } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";

type Row = [name: string, residue: string, number: number, position: [number, number, number]];

/** A scene of these atoms on chain A; a residue is a run of atoms with one name and number. */
function sceneOf(rows: Row[]): Scene {
  const n = rows.length;
  const atomTable = [...new Set(rows.map((a) => a[0]))];
  const residueTable = [...new Set(rows.map((a) => a[1]))];
  const residues: Row[] = [];
  const residueIndex = new Uint32Array(n);
  rows.forEach((a, i) => {
    const last = residues[residues.length - 1];
    if (!last || last[1] !== a[1] || last[2] !== a[2]) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [12, 4, 0]], box: null, categories: ["other", "protein"],
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(rows.flatMap((a) => a[3])),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(n).fill(1),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(rows.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r[1]))),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues.map((r) => r[2])),
  };
}

/**
 * HIS 57 NE2 at the origin, SER 195 OG at (3, 4, 0) (5 Å from it), ASP 102 OD1 at (2, 0, 0) (the angle OG–NE2–OD1 is
 * acos(0.6), 53.13°), and BEN 1, two atoms whose centre is (11, 0, 0). `og` moves OG.
 */
function sample(og: [number, number, number] = [3, 4, 0]): Scene {
  return sceneOf([["NE2", "HIS", 57, [0, 0, 0]], ["OG", "SER", 195, og], ["OD1", "ASP", 102, [2, 0, 0]],
    ["C1", "BEN", 1, [10, 0, 0]], ["C2", "BEN", 1, [12, 0, 0]]]);
}

/** The measure commands over a Session with this scene installed (none with null), the segments drawn recorded. */
function setUp(scene: Scene | null = sample()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  if (scene) session.install(scene);
  const commands = new Commands();
  const drawn: InteractionSegment[][] = [];
  const lines = registerMeasureCommands(commands, { session, draw: (segments) => { drawn.push(segments); } });
  return { session, lines, drawn, run: (line: string) => commands.dispatch(line, "console") };
}

/** The answer to a distance from HIS 57 to BEN 1's centre, its C1 the nearer atom. */
const TO_BEN = "distance · 11.00 Å between centres · nearest atoms 10.00 Å: A:HIS 57 · NE2 – A:BEN 1 · C1";

const DISTANCE = "distance resi 57, resi 195";
const ANGLE = "angle resi 195, resi 57, resi 102";

test("the values on known points: centres, distances and angles", () => {
  assert.deepEqual(centreOf([1, 0, 1], [0, 0, 0, 5, 5, 5, 2, 4, 6]), [1, 2, 3]);
  assert.equal(centreOf([0, 0, 0], [0, 0, 0, 1, 1, 1, 2, 2, 2]), null);
  assert.equal(distanceBetween([0, 0, 0], [3, 4, 0]), 5);
  assert.equal(distanceBetween([1, 1, 1], [1, 1, 1]), 0);
  assert.ok(Math.abs(angleAt([1, 0, 0], [0, 0, 0], [0, 1, 0]) - 90) < 1e-12);
  assert.ok(Math.abs(angleAt([1, 0, 0], [0, 0, 0], [-2, 0, 0]) - 180) < 1e-12);
  assert.ok(Math.abs(angleAt([1, 0, 0], [0, 0, 0], [3, 0, 0])) < 1e-12);
  assert.ok(Math.abs(angleAt([3, 4, 0], [0, 0, 0], [2, 0, 0]) - Math.acos(0.6) * 180 / Math.PI) < 1e-12);
  assert.ok(Number.isNaN(angleAt([0, 0, 0], [0, 0, 0], [1, 0, 0])));
  assert.equal(valueText("distance", 3.046), "3.05 Å");
  assert.equal(valueText("angle", 112.44), "112.4°");
  assert.equal(valueText("angle", NaN), "?°");
});

test("distance and angle answer the value at the positions shown, between the selections' centres", () => {
  const { run, session } = setUp();
  assert.deepEqual(run(DISTANCE), { ok: true, text: "distance · 5.00 Å" });
  assert.deepEqual(run(ANGLE), { ok: true, text: "angle · 53.1°" });
  // A selection of several atoms counts at its centre: BEN 1's is (11, 0, 0).
  assert.deepEqual(run("distance resi 57, resn BEN"), { ok: true, text: TO_BEN });
  assert.deepEqual(run("angle resn BEN, resi 57, resi 195"), { ok: true, text: "angle · 53.1° between centres" });
  // `selected` is the saved selection.
  run("distance resi 57, resi 195");
  session.setSelection({ scene: session.installed!, mask: new Uint8Array([0, 0, 1, 0, 0]), atoms: 1, residues: 1,
    text: "resi 102" });
  assert.deepEqual(run("distance resi 57, selected"), { ok: true, text: "distance · 2.00 Å" });
  // No rule is added.
  assert.equal(session.rules.length, 0);
});

test("between centres, a distance gives the nearest atoms too, S1's first, at the positions shown; none when they share one", () => {
  const { run, session, lines } = setUp();
  assert.deepEqual(run("distance resn BEN, resi 57 195"), { ok: true,
    text: "distance · 9.71 Å between centres · nearest atoms 8.06 Å: A:BEN 1 · C1 – A:SER 195 · OG" });
  session.installed!.positions.set([-3, 4, 0], 3); // a frame: OG goes to the other side
  lines.follow();
  assert.deepEqual(run("distance resn BEN, resi 57 195"), { ok: true,
    text: "distance · 12.66 Å between centres · nearest atoms 10.00 Å: A:BEN 1 · C1 – A:HIS 57 · NE2" });
  assert.deepEqual(run("distance resn BEN, resn BEN and name C1"), { ok: true, text: "distance · 1.00 Å between centres" });
  assert.deepEqual(run("distance resi 57, resi 57"), { ok: true, text: "distance · 0.00 Å" }); // one atom, twice
  // Said in the list as in the answer, without the nearest.
  assert.deepEqual(run("measures"), { ok: true, text: ["1 · distance 12.66 Å between centres · resn BEN, resi 57 195",
    "2 · distance 12.66 Å between centres · resn BEN, resi 57 195",
    "3 · distance 1.00 Å between centres · resn BEN, resn BEN and name C1", "4 · distance 0.00 Å · resi 57, resi 57"].join("\n") });
});

test("session lines: 'distance …' and 'angle …' in order, a `selected` operand self-contained, given again alike", () => {
  const { run, lines, session } = setUp();
  assert.deepEqual(lines.sessionLines(), []);
  run(DISTANCE);
  // `selected` alone: the saved selection's text, as it is; inside a selection: '(SAVED TEXT)' in its place.
  session.setSelection({ scene: session.installed!, mask: new Uint8Array([0, 0, 1, 0, 0]), atoms: 1, residues: 1,
    text: "resi 102" });
  assert.deepEqual(run("distance resi 57, selected"), { ok: true, text: "distance · 2.00 Å" });
  session.setSelection({ scene: session.installed!, mask: new Uint8Array([0, 1, 0, 0, 0]), atoms: 1, residues: 1,
    text: "resn SER" });
  assert.deepEqual(run("angle selected and name OG, resi 57, resi 102"), { ok: true, text: "angle · 53.1°" });
  const written = ["distance resi 57, resi 195", "distance resi 57, resi 102",
    "angle (resn SER) and name OG, resi 57, resi 102"];
  assert.deepEqual(lines.sessionLines(), written);
  // Another selection saved later changes nothing written: the lines never depend on the selection of the moment.
  session.setSelection({ scene: session.installed!, mask: new Uint8Array([0, 0, 0, 1, 1]), atoms: 2, residues: 1,
    text: "resn BEN" });
  assert.deepEqual(lines.sessionLines(), written);
  // The lines given again, with no selection at all, measure the same.
  const again = setUp();
  assert.deepEqual(written.map((line) => again.run(line)), [{ ok: true, text: "distance · 5.00 Å" },
    { ok: true, text: "distance · 2.00 Å" }, { ok: true, text: "angle · 53.1°" }]);
  assert.deepEqual(again.lines.sessionLines(), written);
  assert.deepEqual(measureSessionLines([{ kind: "angle", texts: ["a", "b", "c"] }]), ["angle a, b, c"]);
  // Cleared: none.
  run("measures off");
  assert.deepEqual(lines.sessionLines(), []);
});

test("session lines: each selection's text while it selects its atoms on the scene shown, else their index ranges", () => {
  const { run, lines, session } = setUp();
  const first = session.objects[0].name;
  session.add({ name: "b", kind: "structure", scene: sample([0, 3, 0]) });
  // On `index` numbers of the second object (its atoms are 5-9), and on a text that goes on selecting its atom.
  assert.deepEqual(run("distance index 5, index 8-9"), { ok: true,
    text: "distance · 11.00 Å between centres · nearest atoms 10.00 Å: b/A:HIS 57 · NE2 – b/A:BEN 1 · C1" });
  assert.deepEqual(run("angle index 6, object b and resi 57, index 7"), { ok: true, text: "angle · 90.0°" });
  assert.deepEqual(lines.sessionLines(),
    ["distance index 5, index 8-9", "angle index 6, object b and resi 57, index 7"]);
  session.remove(first);
  const written = ["distance index 0, index 3-4", "angle index 1, object b and resi 57, index 2"];
  assert.deepEqual(lines.sessionLines(), written);
  // What `measures` lists is what was given; the lines written measure the same.
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 11.00 Å between centres · index 5, index 8-9\n"
    + "2 · angle 90.0° · index 6, object b and resi 57, index 7" });
  run("measures off");
  assert.deepEqual(written.map((line) => run(line)),
    [{ ok: true, text: TO_BEN }, { ok: true, text: "angle · 90.0°" }]);
  // A frame that moves atoms out of a `within`: the atoms it was given on.
  run("measures off");
  assert.equal(run("distance index 3, within 2.5 of index 0")?.ok, true);
  assert.deepEqual(lines.sessionLines(), ["distance index 3, within 2.5 of index 0"]);
  session.installed!.positions.set([9, 9, 9], 2 * 3);
  lines.follow();
  assert.deepEqual(lines.sessionLines(), ["distance index 3, index 0 2"]);
});

test("session lines: a measure not measured on the scene shown keeps the text of the selection with no atoms there", () => {
  const { run, lines, session } = setUp();
  run("distance index 0, index 1");
  // A pose without SER 195, HIS 57 last: `index 1` would name HIS now.
  session.replace(session.objects[0].name, sceneOf([["OD1", "ASP", 102, [2, 0, 0]], ["NE2", "HIS", 57, [0, 0, 0]]]),
    () => []);
  assert.equal(lines.measures[0].measured, false);
  assert.deepEqual(lines.sessionLines(), ["distance index 1, index 1"]);
});

test("refusals: a selection of no atoms at its position, a wrong number of selections at the word", () => {
  const { run, lines } = setUp();
  assert.deepEqual(run("distance resn XYZ, resi 57"), { ok: false, position: 9,
    message: "'resn XYZ' selects no atoms" });
  assert.deepEqual(run("distance resi 57, resn XYZ"), { ok: false, position: 18,
    message: "'resn XYZ' selects no atoms" });
  assert.deepEqual(run("angle resi 195,  resi 57,resn XYZ"), { ok: false, position: 25,
    message: "'resn XYZ' selects no atoms" });
  const two = "'distance' needs two selections: distance S1, S2";
  const three = "'angle' needs three selections: angle S1, S2, S3";
  assert.deepEqual(run("distance"), { ok: false, position: 0, message: two });
  assert.deepEqual(run("distance resi 57"), { ok: false, position: 0, message: two });
  assert.deepEqual(run("distance resi 57, "), { ok: false, position: 0, message: two });
  assert.deepEqual(run("  distance resi 57, resi 195, resi 102"), { ok: false, position: 2, message: two });
  assert.deepEqual(run("angle resi 195, resi 57"), { ok: false, position: 0, message: three });
  assert.deepEqual(run("angle resi 195, , resi 102"), { ok: false, position: 0, message: three });
  // A selection that does not parse is refused in it.
  const bad = run("distance resi 57, resi (");
  assert.ok(bad && !bad.ok && bad.position >= 18, JSON.stringify(bad));
  // `selected` with no saved selection, at the word `selected`.
  assert.deepEqual(run("distance resi 57, selected"), { ok: false, position: 18, message: "there is no selection" });
  // An angle with an arm of no length has no value.
  assert.deepEqual(run("angle resi 57, resi 57, resi 195"), { ok: false, position: 0,
    message: "no angle: S1's or S3's centre is S2's" });
  assert.deepEqual(run("measures on"), { ok: false, position: 9, message: "'measures' takes nothing, or off" });
  // Nothing refused is kept.
  assert.equal(lines.measures.length, 0);
  assert.deepEqual(run("measures"), { ok: true, text: "no measures" });
  // No scene shown.
  assert.deepEqual(setUp(null).run(DISTANCE), { ok: false, position: 0, message: "no scene is shown" });
});

test("parseMeasure: the selections and their positions", () => {
  const args = parseMeasure("angle", "angle resi 195 ,resi 57,  selected");
  assert.deepEqual(args.selections.map((s) => [s.text, s.position, s.current]),
    [["resi 195", 6, false], ["resi 57", 16, false], ["selected", 26, true]]);
  assert.equal(args.word, 0);
});

test("measures lists the measures kept, one per line, in the order given", () => {
  const { run } = setUp();
  assert.deepEqual(run("measures"), { ok: true, text: "no measures" });
  run(DISTANCE);
  run(ANGLE);
  run("distance resi 57, resn BEN");
  assert.deepEqual(run("measures"), { ok: true, text: [
    "1 · distance 5.00 Å · resi 57, resi 195",
    "2 · angle 53.1° · resi 195, resi 57, resi 102",
    "3 · distance 11.00 Å between centres · resi 57, resn BEN",
  ].join("\n") });
  assert.equal(measuresList([]), "no measures");
  assert.equal(measuresList([{ kind: "angle", value: NaN, texts: ["a", "b", "c"], measured: false }]),
    "1 · angle – · a, b, c");
});

test("measures off clears them, their segments and their labels", () => {
  const { run, lines, drawn } = setUp();
  // Off with none drawn draws nothing.
  assert.deepEqual(run("measures off"), { ok: true, text: "measures · off" });
  assert.equal(drawn.length, 0);
  run(DISTANCE);
  run(ANGLE);
  assert.equal(drawn.at(-1)?.length, 3);
  assert.deepEqual(run("measures off"), { ok: true, text: "measures · off" });
  assert.deepEqual(drawn.at(-1), []);
  assert.deepEqual(run("measures"), { ok: true, text: "no measures" });
  assert.deepEqual(lines.segments, []);
  assert.deepEqual(lines.labels, []);
  // Another scene opened (remove()) clears them too.
  run(DISTANCE);
  lines.remove();
  assert.deepEqual(drawn.at(-1), []);
  assert.deepEqual(run("measures"), { ok: true, text: "no measures" });
  const count = drawn.length;
  lines.remove();
  assert.equal(drawn.length, count);
});

test("a frame or a pose recomputes them from the positions shown, with the masks kept", () => {
  const { run, lines, session, drawn } = setUp();
  run(DISTANCE);
  run(ANGLE);
  const labels = lines.labels;
  // A trajectory frame: the scene's positions move (OG to (6, 8, 0)), then follow().
  session.installed!.positions.set([6, 8, 0], 3);
  lines.follow();
  assert.deepEqual(run("measures"), { ok: true,
    text: "1 · distance 10.00 Å · resi 57, resi 195\n2 · angle 53.1° · resi 195, resi 57, resi 102" });
  assert.deepEqual(drawn.at(-1)?.[0], { type: MEASURE, a: [0, 0, 0], b: [6, 8, 0] });
  assert.notEqual(lines.labels, labels); // a new list, so the overlay draws it again
  assert.deepEqual(lines.labels.map((l) => l.text), ["10.00 Å", "53.1°"]);
  // A pose shown (a new installed scene, the session's `scene` event): OG at (0, 3, 0).
  session.replace(session.objects[0].name, sample([0, 3, 0]), () => []);
  assert.deepEqual(run("measures"), { ok: true,
    text: "1 · distance 3.00 Å · resi 57, resi 195\n2 · angle 90.0° · resi 195, resi 57, resi 102" });
  assert.equal(lines.measures[0].scene, session.installed);
});

test("a pose without an endpoint's atoms: listed with –, not drawn, then measured again when they come back", () => {
  const { run, lines, session, drawn } = setUp();
  run(DISTANCE);
  run("distance resi 57, resi 102");
  const name = session.objects[0].name;
  // A pose without SER 195: the measure naming it is kept, not measured; the other is still drawn and labelled.
  session.replace(name, sceneOf([["NE2", "HIS", 57, [0, 0, 0]], ["OD1", "ASP", 102, [2, 0, 0]]]), () => []);
  assert.deepEqual(run("measures"), { ok: true,
    text: "1 · distance – · resi 57, resi 195\n2 · distance 2.00 Å · resi 57, resi 102" });
  assert.deepEqual(drawn.at(-1), [{ type: MEASURE, a: [0, 0, 0], b: [2, 0, 0] }]);
  assert.deepEqual(lines.labels, [{ anchor: [0, 1], text: "2.00 Å" }]);
  // Alone and not measured: nothing drawn, no label.
  run("measures off");
  run(DISTANCE.replace("195", "102"));
  session.replace(name, sceneOf([["NE2", "HIS", 57, [0, 0, 0]]]), () => []);
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance – · resi 57, resi 102" });
  assert.deepEqual(drawn.at(-1), []);
  assert.deepEqual(lines.segments, []);
  assert.deepEqual(lines.labels, []);
  // A pose holding ASP 102 again (at (0, 4, 0)): measured, drawn and labelled again.
  session.replace(name, sceneOf([["OD1", "ASP", 102, [0, 4, 0]], ["NE2", "HIS", 57, [0, 0, 0]]]), () => []);
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 4.00 Å · resi 57, resi 102" });
  assert.deepEqual(drawn.at(-1), [{ type: MEASURE, a: [0, 0, 0], b: [0, 4, 0] }]);
  assert.deepEqual(lines.labels, [{ anchor: [1, 0], text: "4.00 Å" }]);
});

test("a multi-atom endpoint loses an atom on one pose and gets it back on the first: value and label come back", () => {
  const { run, lines, session } = setUp();
  const first = session.installed!;
  const name = session.objects[0].name;
  assert.deepEqual(run("distance resi 57, resn BEN"), { ok: true, text: TO_BEN });
  assert.deepEqual(lines.labels, []); // BEN 1 has two atoms: no label
  // A pose holding only BEN's C1: measured on it, one atom each, so labelled.
  session.replace(name, sceneOf([["NE2", "HIS", 57, [0, 0, 0]], ["C1", "BEN", 1, [10, 0, 0]]]), () => []);
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 10.00 Å · resi 57, resn BEN" });
  assert.deepEqual(lines.labels, [{ anchor: [0, 1], text: "10.00 Å" }]);
  // Back on the first pose: C2 comes back from the measure's origin, as the same command gives it.
  session.replace(name, first, () => []);
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 11.00 Å between centres · resi 57, resn BEN" });
  assert.deepEqual(lines.labels, []);
  assert.deepEqual(lines.segments, [{ type: MEASURE, a: [0, 0, 0], b: [11, 0, 0] }]);
  // A new scene object of the same atoms (another fetch of that pose): the same, by atom identity.
  session.replace(name, sceneOf([["NE2", "HIS", 57, [0, 0, 0]], ["C1", "BEN", 1, [10, 0, 0]]]), () => []);
  session.replace(name, sample(), () => []);
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 11.00 Å between centres · resi 57, resn BEN" });
  assert.deepEqual(run("distance resi 57, resn BEN"), { ok: true, text: TO_BEN });
});

test("the segments: one from S1's centre to S2's for a distance, two from S2's for an angle", () => {
  const { run, lines, drawn } = setUp();
  run("distance resi 57, resn BEN");
  assert.deepEqual(drawn.at(-1), [{ type: MEASURE, a: [0, 0, 0], b: [11, 0, 0] }]);
  run(ANGLE);
  const expected = [
    { type: MEASURE, a: [0, 0, 0], b: [11, 0, 0] },
    { type: MEASURE, a: [0, 0, 0], b: [3, 4, 0] },
    { type: MEASURE, a: [0, 0, 0], b: [2, 0, 0] },
  ];
  assert.deepEqual(drawn.at(-1), expected);
  assert.deepEqual(lines.segments, expected);
  assert.deepEqual(measureSegments([{ kind: "angle", centres: [[1, 0, 0], [0, 0, 0], [0, 1, 0]] }]),
    [{ type: MEASURE, a: [0, 0, 0], b: [1, 0, 0] }, { type: MEASURE, a: [0, 0, 0], b: [0, 1, 0] }]);
  assert.deepEqual(measureSegments([{ kind: "distance", centres: [] }]), []);
});

test("the labels: one-atom selections get one (a distance's at its midpoint, an angle's at S2), centres none", () => {
  const { run, lines } = setUp();
  assert.deepEqual(lines.labels, []);
  run("distance resi 57, resn BEN"); // BEN 1 has two atoms: no label
  assert.deepEqual(lines.labels, []);
  run(DISTANCE);
  run(ANGLE);
  run("angle resn BEN, resi 57, resi 195"); // no label either
  assert.deepEqual(lines.labels, [{ anchor: [0, 1], text: "5.00 Å" }, { anchor: 0, text: "53.1°" }]);
  assert.deepEqual(measureLabels([{ kind: "angle", atoms: [4, 2, 7], value: 104.52 }]), [{ anchor: 2, text: "104.5°" }]);
  assert.deepEqual(measureLabels([{ kind: "distance", atoms: [3, -1], value: 2 }]), []);
  assert.deepEqual(measureLabels([{ kind: "distance", atoms: [], value: NaN }]), []);
});

test("`distance S1, S2, short`: answered and listed whole, its label short, wherever it is measured again", () => {
  const { run, lines, session } = setUp(), short = `${DISTANCE}, short`, label = { anchor: [0, 1], text: "5.0", short: true };
  assert.deepEqual(run(short), { ok: true, text: "distance · 5.00 Å" });
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 5.00 Å · resi 57, resi 195" });
  assert.deepEqual(lines.labels, [label]);
  assert.deepEqual(lines.sessionLines(), [short]);
  assert.deepEqual(measureLabels([{ kind: "distance", atoms: [3, 4], value: 2.849, short: true }]), [{ anchor: [3, 4], text: "2.8", short: true }]);
  // On a frame, a pose, with an object renamed, taken off and put back.
  session.installed!.positions.set([6, 8, 0], 3);
  lines.follow();
  assert.deepEqual(lines.labels, [{ ...label, text: "10.0" }]);
  session.replace(session.objects[0].name, sample([0, 3, 0]), () => []);
  assert.deepEqual(lines.labels, [{ ...label, text: "3.0" }]);
  session.rename(session.objects[0].name, "wt");
  const asked = lines.now();
  run("measures off");
  assert.equal(lines.labels.length, 0);
  lines.put(asked);
  assert.deepEqual(lines.labels, [{ ...label, text: "3.0" }]);
  // Beside a plain one, each is its own; the line a session writes makes it again.
  run(DISTANCE);
  assert.deepEqual(lines.labels.map((l) => [l.text, l.short]), [["3.0", true], ["3.00 Å", undefined]]);
  const written = lines.sessionLines(), again = setUp();
  assert.deepEqual(written, [short, DISTANCE]);
  for (const line of written) again.run(line);
  assert.deepEqual(again.lines.sessionLines(), written);
});

test("`short`, in any case, is a third part of `distance` alone: anything else is refused as a third selection", () => {
  const { run, lines } = setUp(), two = "'distance' needs two selections: distance S1, S2";
  assert.equal(parseMeasure("distance", "distance resi 57, resi 195 ,  SHORT ").short, true);
  assert.equal(parseMeasure("distance", DISTANCE).short, false);
  assert.equal(parseMeasure("distance", "distance resi 57, resi 195, Short").selections.length, 2);
  for (const line of [`${DISTANCE}, long`, `${DISTANCE}, `, `${DISTANCE}, short, short`, `${DISTANCE}, resi 102, short`, "distance resi 57, , short",
    `${DISTANCE}, shorter`]) {
    assert.deepEqual(run(line), { ok: false, position: 0, message: two }, line);
  }
  assert.equal(run("distance resi 57, short")?.ok, false); // a second selection, which it is not
  const three = "'angle' needs three selections: angle S1, S2, S3";
  assert.deepEqual(run(`${ANGLE}, short`), { ok: false, position: 0, message: three });
  assert.equal(run("angle resi 195, resi 57, short")?.ok, false);
  assert.equal(lines.measures.length, 0);
});

test("the lines that end on a mask, of an angle each arm by its own two ends; `orient` looks from where they are read", () => {
  const { run, lines, session } = setUp(sample([0, 0, 5])), on = (...atoms: number[]) =>
    lines.linesOn(Uint8Array.from({ length: 5 }, (_, i) => (atoms.includes(i) ? 1 : 0))).map(({ b }) => b);
  run(DISTANCE);
  run("angle resi 195, resi 57, resi 102");
  run("distance resi 102, resn BEN");
  assert.deepEqual(on(1), [[0, 0, 5], [0, 0, 5]]); // the distance, and the angle's arm to it
  assert.deepEqual(on(0), [[0, 0, 5], [0, 0, 5], [2, 0, 0]]);
  assert.deepEqual(on(4), [[11, 0, 0]]); // one of the atoms of a centre
  assert.deepEqual(on(), []);
  run("measures off");
  const camera = new Camera(), commands = new Commands(), scene = session.installed!;
  registerOrientCommand(commands, { session, camera, occluders: () => new Float32Array(0), lines: (s, mask) =>
    linesAmong(lines.linesOn(mask), s.positions, s.bonds, () => assert.fail("a scene without bonds draws no stick") ) });
  const looks = () => {
    camera.setRotation([0, 0, 0, 1]);
    assert.equal(commands.dispatch("orient resi 57", "console")?.ok, true);
    return screenAxes(camera.rotation).back;
  };
  const today = looks();
  assert.deepEqual(today.map((v) => Math.round(v * 1e6) / 1e6 + 0), [0, 0, 1]);
  // Its line to SER 195 goes along the view: it turns until it is read.
  const radii = new Float32Array(scene.header.atoms * 4).fill(1), other = new Commands();
  registerOrientCommand(other, { session, camera, occluders: () => new Float32Array(0), lines: (s, mask) =>
    linesAmong(lines.linesOn(mask), s.positions, s.bonds, () => radii) });
  run(DISTANCE);
  camera.setRotation([0, 0, 0, 1]);
  assert.deepEqual(other.dispatch("orient resi 57", "console"), { ok: true, text: "orient · 1 atoms · 0 in front" });
  assert.ok(5 * Math.sqrt(1 - screenAxes(camera.rotation).back[2] ** 2) >= 0.9, String(camera.rotation));
  run("measures off");
  assert.deepEqual(looks(), today);
});

/** C1 at the origin, C2 at (0, 0, 4), O1 at (3, 4, 0): C1–O1 5 Å, C2–O1 √41 Å; `swapped` lists C2 before C1. */
function ligand(swapped = false, shift = 0): Scene {
  const c1: Row = ["C1", "LIG", 1, [0, 0, 0]], c2: Row = ["C2", "LIG", 1, [0, 0, 4]];
  const o1: Row = ["O1", "LIG", 1, [3, 4 + shift, 0]];
  return sceneOf(swapped ? [c2, c1, o1] : [c1, c2, o1]);
}

test("a pose of the same size in another atom order: the measures follow their atoms, not their indices", () => {
  const { run, session, lines } = setUp(ligand());
  assert.deepEqual(run("distance name C1, name O1"), { ok: true, text: "distance · 5.00 Å" });
  session.replace(session.objects[0].name, ligand(true), () => []);
  // Kept, it gives what the same command gives on the new pose, its label at C1's new index.
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 5.00 Å · name C1, name O1" });
  assert.deepEqual(run("distance name C1, name O1"), { ok: true, text: "distance · 5.00 Å" });
  assert.deepEqual(lines.labels[0], { anchor: [1, 2], text: "5.00 Å" });
});

test("an object hidden takes the measures that end on it and their labels, listed still; shown, they come back", () => {
  const { run, session, lines, drawn } = setUp(ligand());
  session.add({ name: "b", kind: "structure", scene: ligand(false, 2) });
  const a = session.objects[0].name;
  run(`distance object ${a} and name C1, object ${a} and name O1`);
  run(`distance object ${a} and name C1, object b and name O1`);
  run(`angle object b and name C1, object ${a} and name O1, object ${a} and name C1`);
  run(`distance object ${a} and name C1, name C2`); // a centre between both
  const { segments, labels } = lines, listed = run("measures"), draws = drawn.length;
  assert.deepEqual([segments.length, labels.length], [5, 3]);
  session.setVisible("b", false);
  assert.deepEqual(lines.segments, [{ type: MEASURE, a: [0, 0, 0], b: [3, 4, 0] }]);
  assert.deepEqual(drawn.at(-1), lines.segments);
  assert.deepEqual(lines.labels, [{ anchor: [0, 2], text: "5.00 Å" }]);
  assert.deepEqual(run("measures"), listed);
  assert.deepEqual(lines.linesOn(new Uint8Array(6).fill(1)), lines.segments); // nor does `orient` look at the others
  // Renamed, nothing is drawn again; one given meanwhile waits too.
  session.rename("b", "c");
  assert.equal(drawn.length, draws + 1);
  assert.deepEqual(run("distance object c and name C1, object c and name O1"), { ok: true, text: "distance · 6.71 Å" });
  assert.equal(lines.segments.length, 1);
  session.setVisible("c", true);
  assert.deepEqual(lines.segments.slice(0, 5), segments);
  assert.deepEqual(lines.labels.map((l) => l.text), [...labels.map((l) => l.text), "6.71 Å"]);
  // Put back as they were while one is hidden, they follow it still.
  session.setVisible("c", false);
  const back = lines.keep();
  lines.remove();
  back();
  assert.deepEqual([drawn.at(-1)?.length, lines.labels.length], [1, 1]);
  session.setVisible("c", true);
  assert.deepEqual([drawn.at(-1)?.length, lines.labels.length], [6, 4]);
});

test("undo's part is the list as the lines left it, whatever it is worth since; put back, it is measured where things are", () => {
  const { run, session, lines, drawn } = setUp();
  const none = lines.now();
  for (const line of ["measures", "measures off", "distance resi 57, resi 900"]) {
    run(line);
    assert.equal(lines.now(), none, line);
  }
  run(DISTANCE);
  const one = lines.now();
  assert.notEqual(one, none);
  session.installed!.positions.set([0, 7, 0], 3); // a frame: OG is moved
  lines.follow();
  assert.equal(lines.now(), one);
  run("measures off");
  const off = lines.now();
  assert.ok(off !== one && off.length === 0);
  lines.put(one);
  assert.equal(lines.now(), one);
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 7.00 Å · resi 57, resi 195" });
  assert.deepEqual([drawn.at(-1)?.length, lines.labels], [1, [{ anchor: [0, 1], text: "7.00 Å" }]]);
  // Kept with a scene and shown again, it is the very list.
  const back = lines.keep();
  lines.remove();
  assert.equal(lines.measures.length, 0);
  back();
  assert.equal(lines.now(), one);
  lines.put(none);
  assert.deepEqual([lines.measures, lines.labels, drawn.at(-1)], [[], [], []]);
});

test("a measure put back with an atom of an object closed is dropped, the others measured", () => {
  const { run, session, lines } = setUp(ligand());
  session.add({ name: "b", kind: "structure", scene: ligand(false, 2) });
  const first = session.objects[0].name;
  run("distance object b and name C1, object b and name O1");
  run(`distance object ${first} and name C1, object b and name O1`);
  const both = lines.now();
  run("measures off");
  session.remove(first);
  lines.put(both);
  assert.deepEqual(run("measures"), { ok: true,
    text: "1 · distance 6.71 Å · object b and name C1, object b and name O1" });
});

test("an object closed: the measures on it go, those on the others stay on their own atoms", () => {
  const { run, session, lines } = setUp(ligand());
  session.add({ name: "b", kind: "structure", scene: ligand(false, 2) });
  const first = session.objects[0].name;
  assert.deepEqual(run(`distance object ${first} and name C1, object ${first} and name O1`),
    { ok: true, text: "distance · 5.00 Å" });
  // In b, O1 is at (3, 6, 0): C1–O1 is √45.
  assert.deepEqual(run("distance object b and name C1, object b and name O1"),
    { ok: true, text: "distance · 6.71 Å" });
  session.remove(first);
  assert.deepEqual(run("measures"), { ok: true,
    text: "1 · distance 6.71 Å · object b and name C1, object b and name O1" });
  assert.deepEqual(lines.labels, [{ anchor: [0, 2], text: "6.71 Å" }]);
  // One measured between both objects goes as either closes, though an object of that name is opened again.
  session.add({ name: "c", kind: "structure", scene: ligand() });
  run("distance object b and name C1, object c and name C1");
  assert.equal(lines.measures.length, 2);
  session.remove("c");
  session.add({ name: "c", kind: "structure", scene: ligand() });
  assert.deepEqual(run("measures"), { ok: true,
    text: "1 · distance 6.71 Å · object b and name C1, object b and name O1" });
});
