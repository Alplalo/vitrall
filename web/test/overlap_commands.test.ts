import assert from "node:assert/strict";
import { test } from "node:test";
import { type InteractionSegment, OVERLAP, OVERLAP_SEVERE } from "../src/core/interaction_lines.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import { Commands } from "../src/session/commands.ts";
import { overlapAnswer, overlapSegments, parseOverlaps, registerOverlapCommands }
  from "../src/session/overlap_commands.ts";
import { Session } from "../src/session/session.ts";

type Row = [name: string, residue: string, number: number, element: number, position: [number, number, number]];

const RADII: Record<number, number> = { 1: 1.10, 6: 1.70, 7: 1.55, 8: 1.52 };

/** A scene of these atoms on chain A; a residue is a run of atoms with one name and number. */
function sceneOf(rows: Row[], bonds: [number, number][] = []): Scene {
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
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: bonds.length, residues: residues.length,
      bounds: [[0, 0, 0], [12, 4, 0]], box: null, categories: ["other", "protein"],
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(rows.flatMap((a) => a[4])),
    elements: new Uint8Array(rows.map((a) => a[3])),
    categories: new Uint8Array(n).fill(1),
    radii: new Float32Array(rows.map((a) => RADII[a[3]])),
    residueIndex,
    bonds: new Uint32Array(bonds.flat()),
    atomNames: new Uint16Array(rows.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r[1]))),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues.map((r) => r[2])),
  };
}

/** ALA 1 CB at the origin and LIG 2 C1 2.6 Å from it (overlap 0.8 Å); LIG 2 C2, bonded to C1, 2.0 Å from GLY 3 CA
 * (overlap 1.4 Å, severe). `swapped` lists LIG's two atoms the other way round. */
function sample(swapped = false): Scene {
  const c1: Row = ["C1", "LIG", 2, 6, [2.6, 0, 0]], c2: Row = ["C2", "LIG", 2, 6, [10, 0, 0]];
  return sceneOf([["CB", "ALA", 1, 6, [0, 0, 0]], ...(swapped ? [c2, c1] : [c1, c2]),
    ["CA", "GLY", 3, 6, [10, 2, 0]]], [[1, 2]]);
}

/** The overlap commands over a Session with this scene installed (none with null), the segments drawn recorded; the
 * atoms drawn all those of the scene asked about but the indices in `hidden`. */
function setUp(scene: Scene | null = sample()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  if (scene) session.install(scene);
  const commands = new Commands();
  const drawn: InteractionSegment[][] = [];
  const hidden = new Set<number>();
  const drawnAtoms = (s: Scene) => {
    const radii = new Float32Array(s.header.atoms * 4);
    for (let i = 0; i < s.header.atoms; i++) radii[i * 4 + 3] = hidden.has(i) ? 0 : 1;
    return radii;
  };
  const lines = registerOverlapCommands(commands, { session, drawnAtoms,
    draw: (segments) => { drawn.push(segments); } });
  return { session, lines, drawn, hidden, run: (line: string) => commands.dispatch(line, "console") };
}

const WORST = "A:LIG 2 C2 – A:GLY 3 CA 2.00 Å, overlap 1.40 Å";
const NEXT = "A:ALA 1 CB – A:LIG 2 C1 2.60 Å, overlap 0.80 Å";

test("parseOverlaps: the whole scene, off, or a selection at its place", () => {
  assert.deepEqual(parseOverlaps("overlaps"), { kind: "all" });
  assert.deepEqual(parseOverlaps("  overlaps  OFF "), { kind: "off" });
  const args = parseOverlaps("overlaps  resn LIG");
  assert.equal(args.kind, "selection");
  if (args.kind === "selection") assert.deepEqual([args.selection.text, args.selection.position], ["resn LIG", 10]);
  assert.throws(() => parseOverlaps("overlaps resi ("), { name: "CommandError" });
});

test("overlaps: the count, the severe ones and the worst pair; drawn from atom to atom in their colours", () => {
  const { run, lines, drawn } = setUp();
  assert.deepEqual(run("overlaps"), { ok: true, text: `overlaps · 2 pairs (1 severe) · worst ${WORST}\n${NEXT}` });
  assert.equal(lines.on, true);
  assert.deepEqual(lines.pairs.map((p) => [p.a, p.b, p.severe]), [[2, 3, true], [0, 1, false]]);
  assert.deepEqual(drawn.at(-1), [
    { type: OVERLAP_SEVERE, a: [10, 0, 0], b: [10, 2, 0] },
    { type: OVERLAP, a: [0, 0, 0], b: [2.5999999046325684, 0, 0] },
  ]);
  assert.deepEqual(lines.segments, drawn.at(-1));
});

test("the answer: the worst, then the next four worst, one per line; none", () => {
  // Six pairs of carbons, each pair its own two residues, 2.0 to 2.6 Å apart.
  const rows: Row[] = [];
  for (let k = 0; k < 6; k++) {
    rows.push(["C", "AAA", 2 * k + 1, 6, [20 * k, 0, 0]], ["C", "BBB", 2 * k + 2, 6, [20 * k + 2 + 0.12 * k, 0, 0]]);
  }
  const scene = sceneOf(rows);
  const { run } = setUp(scene);
  const result = run("overlaps");
  assert.ok(result?.ok);
  const answer = result.text.split("\n");
  assert.equal(answer.length, 5);
  assert.equal(answer[0], "overlaps · 6 pairs (4 severe) · worst A:AAA 1 C – A:BBB 2 C 2.00 Å, overlap 1.40 Å");
  assert.equal(answer[1], "A:AAA 3 C – A:BBB 4 C 2.12 Å, overlap 1.28 Å");
  assert.equal(answer[4], "A:AAA 9 C – A:BBB 10 C 2.48 Å, overlap 0.92 Å");
  assert.equal(overlapAnswer(scene, []), "overlaps · none");
  const far = setUp(sceneOf([["CB", "ALA", 1, 6, [0, 0, 0]], ["C1", "LIG", 2, 6, [3.1, 0, 0]]]));
  assert.deepEqual(far.run("overlaps"), { ok: true, text: "overlaps · none" });
  assert.deepEqual(far.drawn, []);
});

test("overlaps SEL: the pairs with an atom in SEL; one selecting nothing refused; none shown refused", () => {
  const { run, drawn } = setUp();
  assert.deepEqual(run("overlaps resn ALA"), { ok: true, text: `overlaps · 1 pair (0 severe) · worst ${NEXT}` });
  assert.equal(drawn.at(-1)?.length, 1);
  assert.deepEqual(run("overlaps resn GLY"), { ok: true, text: `overlaps · 1 pair (1 severe) · worst ${WORST}` });
  assert.deepEqual(run("overlaps resn TRP"), { ok: false, position: 9, message: "'resn TRP' selects no atoms" });
  assert.deepEqual(setUp(null).run("overlaps"), { ok: false, position: 0, message: "no scene is shown" });
});

test("only the atoms shown: a pair with a hidden atom left out, and counted; hidden or shown later, gone or found", () => {
  const { run, lines, drawn, hidden } = setUp();
  hidden.add(3); // GLY 3 CA
  assert.deepEqual(run("overlaps"),
    { ok: true, text: `overlaps · 1 pair (0 severe) · worst ${NEXT} · 1 more with hidden atoms` });
  assert.deepEqual(lines.pairs.map((p) => [p.a, p.b]), [[0, 1]]);
  assert.equal(drawn.at(-1)?.length, 1); // no line joins the hidden atom
  // SEL among the atoms shown: GLY's only pair is with its hidden atom.
  assert.deepEqual(run("overlaps resn GLY"), { ok: true, text: "overlaps · none · 1 more with hidden atoms" });
  assert.deepEqual(run("overlaps resn ALA"), { ok: true, text: `overlaps · 1 pair (0 severe) · worst ${NEXT}` });
  hidden.add(0);
  assert.deepEqual(run("overlaps"), { ok: true, text: "overlaps · none · 2 more with hidden atoms" });
  // Shown again, and hidden: the pairs drawn are those there are then.
  hidden.clear();
  lines.fresh();
  assert.equal(drawn.at(-1)?.length, 2);
  run("overlaps resn ALA");
  hidden.add(1);
  lines.fresh();
  assert.deepEqual([lines.pairs.length, drawn.at(-1)?.length], [0, 0]);
  hidden.clear();
  lines.fresh();
  assert.equal(drawn.at(-1)?.length, 1);
  assert.deepEqual(run("overlaps"), { ok: true, text: `overlaps · 2 pairs (1 severe) · worst ${WORST}\n${NEXT}` });
});

test("overlaps off takes the lines away; again, they are found anew", () => {
  const { run, lines, drawn } = setUp();
  run("overlaps");
  assert.deepEqual(run("overlaps off"), { ok: true, text: "overlaps · off" });
  assert.equal(lines.on, false);
  assert.deepEqual(drawn.at(-1), []);
  assert.deepEqual(lines.segments, []);
  assert.deepEqual(lines.sessionLines(), []);
  const count = drawn.length;
  assert.deepEqual(run("overlaps off"), { ok: true, text: "overlaps · off" });
  assert.equal(drawn.length, count); // none drawn, none again: nothing drawn
  run("overlaps");
  assert.equal(drawn.at(-1)?.length, 2);
  // remove() (another scene opened) takes them away too.
  lines.remove();
  assert.deepEqual(drawn.at(-1), []);
  assert.equal(lines.on, false);
});

test("the session line: overlaps, or overlaps SEL as it was given; for `selected`, the atoms it had, by their indices", () => {
  const { run, lines, session } = setUp();
  run("overlaps");
  assert.deepEqual(lines.sessionLines(), ["overlaps"]);
  run("overlaps resn ALA");
  assert.deepEqual(lines.sessionLines(), ["overlaps resn ALA"]);
  // `selected` keeps its atoms: written by their indices, as its text may take others later.
  const scene = session.installed!, select = (text: string) => {
    const mask = selectAtoms(scene, text);
    session.setSelection({ scene, mask, ...selectionSummary(scene, mask), text });
  };
  select("resn ALA");
  run("overlaps selected");
  assert.deepEqual(lines.sessionLines(), ["overlaps index 0"]);
  select("within 3 of index 1");
  run("overlaps selected");
  assert.deepEqual(lines.sessionLines(), ["overlaps index 0-1"]);
  // A text whose atoms depend on positions is read again at each frame, as its line will be.
  run("overlaps within 3 of resn LIG");
  scene.positions.set([-5, 0, 0], 0);
  lines.follow();
  assert.deepEqual(lines.sessionLines(), ["overlaps within 3 of resn LIG"]);
  // One that names `index` keeps its atoms as well: ALA, away again, is still of it.
  scene.positions.set([0, 0, 0], 0);
  run("overlaps within 3 of index 1");
  scene.positions.set([-5, 0, 0], 0);
  lines.follow();
  assert.deepEqual(lines.sessionLines(), ["overlaps index 0-1"]);
});

test("the session line read again: the same pairs found", () => {
  const { run, lines } = setUp();
  run("overlaps resn LIG");
  const saved = lines.sessionLines();
  const again = setUp();
  for (const line of saved) assert.equal(again.run(line)?.ok, true);
  assert.deepEqual(again.lines.pairs, lines.pairs);
});

test("SEL's object closed: they stay on, with no pair, nothing drawn and no session line to be refused", () => {
  const { run, lines, session, drawn } = setUp();
  // A ligand of its own, its C9 2.6 Å from ALA 1 CB (overlap 0.8 Å).
  session.add({ name: "lig", kind: "structure", scene: sceneOf([["C9", "UNL", 5, 6, [0, 2.6, 0]]]) });
  assert.equal(run("overlaps object lig")?.ok, true);
  assert.equal(lines.pairs.length, 1);
  assert.deepEqual(lines.sessionLines(), ["overlaps object lig"]);
  session.remove("lig");
  assert.equal(lines.on, true);
  assert.deepEqual(lines.pairs, []);
  assert.deepEqual(drawn.at(-1), []);
  assert.deepEqual(lines.sessionLines(), []);
  // The whole scene's overlaps stay as an object closes: those of the atoms left.
  session.add({ name: "lig", kind: "structure", scene: sceneOf([["C9", "UNL", 5, 6, [0, 2.6, 0]]]) });
  run("overlaps");
  assert.equal(lines.pairs.length, 3);
  session.remove("lig");
  assert.equal(lines.on, true);
  assert.equal(lines.pairs.length, 2);
  assert.deepEqual(lines.sessionLines(), ["overlaps"]);
  // The last object closed takes them away.
  session.remove(session.objects[0].name);
  assert.deepEqual([lines.on, drawn.at(-1), lines.sessionLines()], [false, [], []]);
});

test("a pose without SEL's atoms: no session line while it is shown; they come back with them", () => {
  const { run, lines, session } = setUp();
  run("overlaps resn LIG");
  const name = session.objects[0].name;
  // A pose without the ligand: its pairs are not there, and a line read again would select no atoms.
  session.replace(name, sceneOf([["CB", "ALA", 1, 6, [0, 0, 0]], ["CA", "GLY", 3, 6, [10, 2, 0]]]), () => []);
  assert.equal(lines.on, true);
  assert.deepEqual(lines.pairs, []);
  assert.deepEqual(lines.sessionLines(), []);
  session.replace(name, sample(), () => []);
  assert.equal(lines.pairs.length, 2);
  const saved = lines.sessionLines();
  assert.deepEqual(saved, ["overlaps resn LIG"]);
  assert.equal(setUp().run(saved[0])?.ok, true);
});

test("SEL's atoms only absent for now from an open pose object, another of its objects closed: the pairs kept", () => {
  // OV1-004: SEL of two objects, a pose without its atoms in the first, the second closed; the first still open.
  const { run, lines, session } = setUp();
  const name = session.objects[0].name;
  session.add({ name: "lig", kind: "structure", scene: sceneOf([["C9", "UNL", 5, 6, [0, 2.6, 0]]]) });
  assert.equal(run("overlaps resn LIG or resn UNL")?.ok, true);
  assert.equal(lines.pairs.length, 3);
  session.replace(name, sceneOf([["CB", "ALA", 1, 6, [0, 0, 0]], ["CA", "GLY", 3, 6, [10, 2, 0]]]), () => []);
  assert.equal(lines.pairs.length, 1); // ALA 1 CB – UNL 5 C9
  session.remove("lig");
  assert.equal(lines.on, true);
  assert.deepEqual(lines.pairs, []);
  assert.deepEqual(lines.sessionLines(), []);
  // The pose with them again: their pairs come back.
  session.replace(name, sample(), () => []);
  assert.equal(lines.pairs.length, 2);
  assert.deepEqual(lines.sessionLines(), ["overlaps resn LIG or resn UNL"]);
});

test("a frame shown: the pairs are those there are at its positions, once drawn", () => {
  const { run, lines, session, drawn } = setUp();
  run("overlaps");
  // A trajectory frame: the scene's positions move (GLY CA to (10, 3.5, 0), apart now), then follow().
  session.installed!.positions.set([10, 3.5, 0], 9);
  lines.follow();
  lines.fresh();
  assert.deepEqual(drawn.at(-1), [{ type: OVERLAP, a: [0, 0, 0], b: [2.5999999046325684, 0, 0] }]);
  assert.deepEqual(lines.pairs.map((p) => [p.a, p.b]), [[0, 1]]);
  assert.deepEqual(run("overlaps"), { ok: true, text: `overlaps · 1 pair (0 severe) · worst ${NEXT}` });
});

test("a pose in another atom order: the lines follow their atoms, not their indices", () => {
  const { run, lines, session } = setUp();
  run("overlaps");
  session.replace(session.objects[0].name, sample(true), () => []);
  assert.deepEqual(lines.pairs.map((p) => [p.a, p.b]), [[1, 3], [0, 2]]);
  assert.deepEqual(lines.segments.map((s) => [s.a, s.b]), [[[10, 0, 0], [10, 2, 0]], [[0, 0, 0],
    [2.5999999046325684, 0, 0]]]);
  assert.deepEqual(overlapSegments([], new Float32Array(0)), []);
});
