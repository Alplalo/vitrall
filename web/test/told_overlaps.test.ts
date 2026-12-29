// `overlaps` while on: what is drawn and said is what the same line would find now, at each pose, frame and style, and a
// run too fast for it goes on without.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InteractionSegment } from "../src/core/interaction_lines.ts";
import { findOverlaps } from "../src/core/overlaps.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import { Commands } from "../src/session/commands.ts";
import { registerOverlapCommands } from "../src/session/overlap_commands.ts";
import { Session } from "../src/session/session.ts";

/** Carbons along x, each its own residue, by its name. */
function sceneOf(atoms: [name: string, x: number][]): Scene {
  const n = atoms.length, names = [...new Set(atoms.map(([name]) => name))];
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: n, bounds: [[0, 0, 0], [9, 0, 0]],
      box: null, categories: ["other", "ligand"], names: { atoms: ["C"], residues: names, chains: ["A"] }, arrays: {} },
    positions: new Float32Array(atoms.flatMap(([, x]) => [x, 0, 0])), elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(n).fill(1), radii: new Float32Array(n).fill(1.7),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => i), bonds: new Uint32Array(0), atomNames: new Uint16Array(n),
    residueNames: new Uint16Array(atoms.map(([name]) => names.indexOf(name))), residueChains: new Uint16Array(n),
    residueNumbers: Int32Array.from({ length: n }, (_, i) => i + 1),
  };
}

/** LIG 2.6 Å from ALA (0.8 Å of overlap); GLY `at` x. */
const sample = (at = 20) => sceneOf([["LIG", 0], ["ALA", 2.6], ["GLY", at]]);

/** The command over a session with this scene, as the view drives it: the atoms drawn all but those `hide` last took, and
 * how many times they were looked at slowly (`slow` ms each). */
function setUp(scene = sample()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
  session.install(scene);
  const drawn: InteractionSegment[][] = [], logged: string[] = [];
  const at: { pose: number | null; frame: number | null; pace: number | null } = { pose: 1, frame: null, pace: null };
  let hidden: readonly number[] = [], radii = new Map<Scene, Float32Array>();
  const lines = registerOverlapCommands(commands, { session,
    drawnAtoms: (s) => {
      const known = radii.get(s) ?? new Float32Array(s.header.atoms * 4).fill(1.7);
      for (const i of hidden) known[i * 4 + 3] = 0;
      radii.set(s, known);
      return known;
    },
    draw: (segments) => { drawn.push(segments); }, shownAt: (cause) => at[cause], log: (line) => { logged.push(line); },
    pace: () => at.pace });
  const run = (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    return result.text;
  };
  return { session, lines, drawn, logged, at, run,
    hide: (...atoms: number[]) => { [hidden, radii] = [atoms, new Map()]; },
    pose: (k: number, next: Scene) => {
      session.replace(session.objects[0].name, next, () => []);
      at.pose = k;
      lines.shown("pose");
    },
    frame: (k: number, positions: number[]) => {
      session.installed!.positions.set(positions);
      lines.follow();
      at.frame = k;
      lines.shown("frame");
    } };
}

/** The pairs drawn, as the same line finds them asked again. */
function asAsked(view: ReturnType<typeof setUp>, line: string): void {
  view.lines.fresh();
  const followed = view.drawn.at(-1);
  view.run(line);
  assert.deepEqual(followed, view.lines.segments);
}

test("at each pose the pairs are those there are, and one line says how many, with the number shown then", () => {
  const view = setUp(), { logged, run, pose, lines } = view;
  assert.equal(run("overlaps resn LIG").split("\n")[0], "overlaps · 1 pair (0 severe) · worst A:LIG 1 C – A:ALA 2 C 2.60 Å, overlap 0.80 Å");
  pose(2, sample(-2));
  pose(2, sample(-2)); // the same line is not said twice
  assert.deepEqual(logged, ["overlaps · pose 2 · 2 pairs (1 severe)"]);
  asAsked(view, "overlaps resn LIG");
  pose(3, sceneOf([["LIG", 0], ["ALA", 9], ["GLY", 20]]));
  assert.equal(logged.at(-1), "overlaps · pose 3 · none");
  assert.deepEqual([lines.on, lines.pairs.length], [true, 0]);
  // A pose without SEL's atoms: no pair, and they stay on.
  pose(4, sceneOf([["ALA", 0], ["GLY", 2]]));
  assert.equal(logged.at(-1), "overlaps · pose 4 · none");
  assert.deepEqual([lines.on, lines.sessionLines()], [true, []]);
  pose(5, sample());
  assert.equal(logged.at(-1), "overlaps · pose 5 · 1 pair (0 severe)");
  run("overlaps off");
  pose(6, sample());
  assert.equal(logged.length, 4);
});

test("at each frame too, a selection read again: what comes near is of it, what `selected` named stays", () => {
  const view = setUp(), { session, logged, run, frame, lines } = view;
  run("overlaps within 3 of resn LIG");
  frame(2, [0, 0, 0, 9, 0, 0, 2, 0, 0]); // ALA goes, GLY comes
  assert.deepEqual(logged, ["overlaps · frame 2 · 1 pair (1 severe)"]);
  asAsked(view, "overlaps within 3 of resn LIG");
  const scene = session.installed!, mask = selectAtoms(scene, "resn GLY");
  session.setSelection({ scene, mask, ...selectionSummary(scene, mask), text: "resn GLY" });
  run("overlaps selected");
  session.setSelection({ scene, mask: selectAtoms(scene, "resn ALA"), atoms: 1, residues: 1, text: "resn ALA" });
  frame(3, [0, 0, 0, 2.6, 0, 0, 20, 0, 0]);
  assert.equal(logged.at(-1), "overlaps · frame 3 · none");
  frame(4, [0, 0, 0, 2.6, 0, 0, 22, 0, 0]);
  assert.deepEqual([lines.on, lines.sessionLines()], [true, ["overlaps index 2"]]);
});

test("a style, a rule or a hidden object: the pairs are those of the atoms drawn, found once and before the drawing", () => {
  const { lines, drawn, logged, run, hide, pose } = setUp(sample(-2));
  run("overlaps");
  const { length } = drawn;
  lines.fresh();
  assert.equal(drawn.length, length); // nothing changed: nothing found nor drawn again
  hide(1);
  lines.fresh();
  assert.deepEqual([drawn.length, drawn.at(-1)!.length], [length + 1, 1]);
  pose(2, sample(-2));
  assert.deepEqual(logged, ["overlaps · pose 2 · 1 pair (1 severe) · 1 more with hidden atoms"]);
  hide();
  assert.equal(lines.pairs.length, 2);
});

test("SEL's text follows an object renamed and those closed: another given such a name later is not of it", () => {
  const { session, lines, run } = setUp();
  session.add({ name: "a", kind: "structure", scene: sceneOf([["XYZ", 0.5]]) });
  session.add({ name: "b", kind: "structure", scene: sceneOf([["XYZ", 0.7]]) });
  run("overlaps object a b");
  session.rename("a", "water");
  assert.deepEqual(lines.sessionLines(), ["overlaps object water b"]);
  const pairs = lines.pairs.length;
  assert.ok(pairs > 0);
  session.remove("water");
  assert.ok(lines.on && lines.pairs.length > 0 && lines.pairs.length < pairs);
  session.remove("b");
  session.add({ name: "b", kind: "structure", scene: sceneOf([["XYZ", 0.7]]) });
  assert.deepEqual([lines.on, lines.pairs, lines.segments, lines.sessionLines()], [true, [], [], []]);
});

test("SEL's atoms moved to an object of their own and it closed: no pair; a text then takes others like them, atoms kept do not", () => {
  // `selected`, a set and `index`, anywhere in SEL, keep the atoms they had; any other is its text alone.
  for (const [sel, kept] of [["resn LIG", false], ["index 0", true], ["selected", true], ["mine", true],
    ["resn LIG and byres index 0-1", true], ["resn LIG and not mine or mine", true]] as const) {
    const { session, lines, drawn, run } = setUp(sceneOf([["LIG", 0], ["ALA", 2.6], ["GLY", 4.6]]));
    const scene = session.installed!, mask = selectAtoms(scene, "resn LIG");
    const held = { scene, mask, ...selectionSummary(scene, mask), text: "resn LIG" };
    session.setSelection(held);
    session.defineSet("mine", held);
    run(`overlaps ${sel}`);
    const [{ id, name }] = session.objects;
    session.move("lig", mask, { text: "resn LIG", before: [{ id, name }], context: [] });
    assert.deepEqual([lines.pairs.length, lines.sessionLines().length], [1, 1], sel);
    session.remove("lig"); // ALA has the index 0 now, 2 Å from GLY
    assert.deepEqual([lines.on, lines.pairs, drawn.at(-1), lines.sessionLines()], [true, [], [], []], sel);
    session.add({ name: "other", kind: "structure", scene: sceneOf([["LIG", 50], ["ALA", 52]]) });
    assert.deepEqual([lines.segments.length, lines.sessionLines()], kept ? [0, []] : [1, [`overlaps ${sel}`]], sel);
  }
});

test("a session read again: atoms kept are still those alone, a text still takes others like them", () => {
  for (const [sel, line] of [["selected", "index 0"], ["mine", "index 0"], ["mine and resn LIG", "index 0"],
    ["resn LIG", "resn LIG"]]) {
    const before = setUp(), scene = before.session.installed!, mask = selectAtoms(scene, "resn LIG");
    const held = { scene, mask, ...selectionSummary(scene, mask), text: "resn LIG" };
    before.session.setSelection(held);
    before.session.defineSet("mine", held);
    before.run(`overlaps ${sel}`);
    const saved = before.lines.sessionLines();
    assert.deepEqual(saved, [`overlaps ${line}`]);
    const { session, lines, drawn, run } = setUp();
    run(saved[0]);
    assert.deepEqual([lines.pairs, lines.sessionLines()], [before.lines.pairs, saved], sel);
    // Another LIG added, 2 Å from its ALA, and the object of the first closed.
    const [{ name }] = session.objects;
    session.add({ name: "other", kind: "structure", scene: sceneOf([["LIG", 50], ["ALA", 52]]) });
    session.remove(name);
    lines.fresh();
    const text = sel === line;
    assert.deepEqual([lines.on, drawn.at(-1)!.length, lines.sessionLines()], [true, text ? 1 : 0, text ? saved : []], sel);
  }
});

test("`index` at a pose: the atoms it had, not another with their index", () => {
  const { lines, run, pose } = setUp();
  run("overlaps index 0"); // LIG 1
  pose(2, sceneOf([["GLY", 0], ["ALA", 2.6]]));
  assert.deepEqual([lines.on, lines.pairs, lines.sessionLines()], [true, [], []]);
  pose(3, sceneOf([["LIG", 0], ["GLY", 20], ["ALA", 2.6]]));
  assert.deepEqual([lines.pairs.length, lines.sessionLines()], [1, ["overlaps index 0"]]);
});

test("a film too fast for them: none drawn, none said until it stops, then those of the frame it stops at", () => {
  const { lines, drawn, logged, at, run, frame } = setUp();
  run("overlaps");
  at.pace = 1e6; // time enough: they follow, saying nothing
  lines.paced();
  frame(2, [0, 0, 0, 2.6, 0, 0, -2, 0, 0]);
  assert.deepEqual([lines.pairs.length, lines.away, logged], [2, false, []]);
  at.pace = 0; // none at all
  frame(3, [0, 0, 0, 2.6, 0, 0, 20, 0, 0]);
  lines.fresh();
  assert.deepEqual([lines.away, lines.on, drawn.at(-1), lines.pairs], [true, true, [], []]);
  const { length } = drawn;
  frame(4, [0, 0, 0, 2, 0, 0, 20, 0, 0]);
  lines.fresh();
  assert.deepEqual([drawn.length, logged], [length, []]); // not looked for again
  at.pace = null;
  lines.paced();
  assert.deepEqual([lines.away, lines.segments.length, drawn.at(-1)!.length], [false, 1, 1]);
  assert.deepEqual(logged, ["overlaps · frame 4 · 1 pair (1 severe)"]);
  // Asked for as it plays, the answer comes all the same.
  at.pace = 0;
  assert.match(run("overlaps"), /^overlaps · 1 pair \(1 severe\) · worst /);
  assert.equal(lines.away, true);
});

test("the pairs of a few atoms are those of the whole scene that hold one, wherever they are", () => {
  // A cloud of atoms by a fixed sequence, 1 to 6 Å apart.
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const n = 600, scene = sceneOf(Array.from({ length: n }, () => ["XYZ", 0]));
  for (let i = 0; i < 3 * n; i++) scene.positions[i] = next() * 24;
  const all = findOverlaps(scene);
  assert.ok(all.length > 500);
  for (const own of [[0], [3, 4, 599], Array.from({ length: 200 }, (_, k) => 3 * k), []]) {
    const mask = new Uint8Array(n);
    for (const i of own) mask[i] = 1;
    assert.deepEqual(findOverlaps(scene, mask), all.filter((p) => mask[p.a] || mask[p.b]));
  }
});
