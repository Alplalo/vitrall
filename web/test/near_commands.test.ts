// `near` and `list` over the real Session and its objects: what they answer, what they refuse and where, that they change
// nothing, and how long they take in 500,000 atoms.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import { placeOf } from "../src/core/place.ts";
import { atomLabel, residueLabel, type Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import { Commands } from "../src/session/commands.ts";
import { ligandsOf } from "../src/session/ligands.ts";
import { parseNear, registerNearCommands } from "../src/session/near_commands.ts";
import { placesWith } from "../src/session/object_list.ts";
import { Session, type SessionEvent } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "water", "ligand"];
type Atom = [name: string, element: number, x: number, y?: number];
/** A residue: its name, its chain, its number, its category and its atoms. */
type Residue = [name: string, chain: string, number: number, category: string, atoms: Atom[]];

function structure(residues: readonly Residue[], name = "tryp"): Scene {
  const atoms = residues.flatMap(([, , , , own], r) => own.map((atom) => ({ r, atom }))), n = atoms.length;
  const table = (of: readonly string[]) => [...new Set(of)];
  const names = { atoms: table(atoms.map(({ atom }) => atom[0])), residues: table(residues.map((r) => r[0])),
    chains: table(residues.map((r) => r[1])) };
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: residues.length,
      bounds: [[-9, -9, -9], [9, 9, 9]], box: null, categories: CATEGORIES, names, arrays: {} },
    positions: Float32Array.from(atoms.flatMap(({ atom: [, , x, y = 0] }) => [x, y, 0])),
    elements: Uint8Array.from(atoms, ({ atom }) => atom[1]), radii: Float32Array.from(atoms, ({ atom }) => (atom[0] === "EP" ? 0 : 1.7)),
    categories: Uint8Array.from(atoms, ({ r }) => CATEGORIES.indexOf(residues[r][3])),
    residueIndex: Uint32Array.from(atoms, ({ r }) => r), bonds: new Uint32Array(0),
    atomNames: Uint16Array.from(atoms, ({ atom }) => names.atoms.indexOf(atom[0])),
    residueNames: Uint16Array.from(residues, (r) => names.residues.indexOf(r[0])),
    residueChains: Uint16Array.from(residues, (r) => names.chains.indexOf(r[1])),
    residueNumbers: Int32Array.from(residues, (r) => r[2]),
  }, name);
}

/** A ligand at the origin, with a hydrogen; an aspartate at its limit, a water nearer, a serine whose hydrogen is near. */
const POCKET: Residue[] = [["BEN", "A", 1, "ligand", [["N1", 7, 0], ["H1", 1, 1]]],
  ["ASP", "A", 189, "protein", [["OD1", 8, 4], ["CG", 6, 5]]], ["HOH", "A", 401, "water", [["O", 8, -2.874]]],
  ["SER", "B", 190, "protein", [["OG", 8, 0, 4.5], ["HG", 1, 0, 3.5]]]];
const HEAD = "near · 2 residues within 4 Å of 2 atoms, by their heavy atoms";
const WATER = "A:HOH 401 · 2.87 Å · O (O) to N1 (N)", ASP = "A:ASP 189 · 4.00 Å · OD1 (O) to N1 (N)";

/** A session with this scene and the two commands on it, the atoms drawn as its style and its rules have them, and as
 * ribbons the residues given. */
function opened(scene = structure(POCKET), ribbons: number[] = []) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), log: SessionEvent[] = [];
  session.install(scene, [], [{ name: scene.header.objects![0], kind: "structure", scene }]);
  for (const event of ["objects", "scene", "pick", "selection", "rules", "sets", "style"] as const) session.on(event, () => log.push(event));
  registerNearCommands(commands, { session, drawnAtoms: (of) => build(of, session.style, session.drawRules).atoms,
    drawnRibbons: (of) => Uint8Array.from({ length: of.header.residues }, (_, r) => (ribbons.includes(r) ? 1 : 0)) });
  const run = (line: string): string[] => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
    return result.text.split("\n");
  };
  const refused = (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result && !result.ok, line);
    return [result.position, result.message];
  };
  return { session, commands, log, run, refused };
}

test("near: the first line, then each residue with its nearest pair, the nearest first; hydrogens when asked for", () => {
  const { session, run } = opened();
  session.setStyle({ ...session.style, representation: "licorice", showWater: true });
  assert.deepEqual(run("near resn BEN"), [HEAD, WATER, ASP]);
  assert.deepEqual(run("NEAR  resn BEN ,4.0"), [HEAD, WATER, ASP]);
  assert.deepEqual(run("near resn BEN, 3.6"), ["near · 1 residue within 3.6 Å of 2 atoms, by their heavy atoms", WATER]);
  assert.deepEqual(run("near name N1, 3.5, Hydrogens"), ["near · 3 residues within 3.5 Å of 1 atom, hydrogens too",
    "A:BEN 1 · 1.00 Å · H1 (H) to N1 (N)", WATER, "B:SER 190 · 3.50 Å · HG (H) to N1 (N)"]);
  assert.deepEqual(run("near resn BEN, 2"), ["near · no residue within 2 Å of 2 atoms, by their heavy atoms"]);
  // Of several residues, the one of SEL's atom is named.
  assert.deepEqual(run("near resn BEN HOH, 4"), ["near · 1 residue within 4 Å of 3 atoms, by their heavy atoms",
    "A:ASP 189 · 4.00 Å · OD1 (O) to A:BEN 1 N1 (N)"]);
});

test("near: the EP of a four-point water is no atom, on either side; a ligand's atom of no element is one, (X)", () => {
  const { session, run } = opened(structure([["LIG", "A", 1, "ligand", [["C1", 6, 0]]],
    ["HOH", "W", 1, "water", [["O", 8, 4.1], ["H1", 1, 4.7, 0.76], ["H2", 1, 4.7, -0.76], ["EP", 0, 3.95]]],
    ["DUM", "A", 2, "ligand", [["X1", 0, -3]]]]));
  session.setStyle({ ...session.style, representation: "licorice", showWater: true });
  const dummy = "A:DUM 2 · 3.00 Å · X1 (X) to C1 (C)", water = "W:HOH 1 · 4.10 Å · O (O) to C1 (C)";
  assert.deepEqual(run("near resn LIG"), ["near · 1 residue within 4 Å of 1 atom, by their heavy atoms", dummy]);
  assert.deepEqual(run("near resn LIG, 4, hydrogens"), ["near · 1 residue within 4 Å of 1 atom, hydrogens too", dummy]);
  assert.deepEqual(run("near resn LIG, 4.1").slice(1), [dummy, water]);
  assert.deepEqual(run("near water, 4, hydrogens"), ["near · no residue within 4 Å of 3 atoms, hydrogens too"]);
  assert.deepEqual(run("near name EP"), ["near · no residue within 4 Å of 0 atoms, by their heavy atoms"]);
  assert.deepEqual(run("near resn DUM"), ["near · 1 residue within 4 Å of 1 atom, by their heavy atoms",
    "A:LIG 1 · 3.00 Å · C1 (C) to X1 (X)"]);
});

test("near: a residue is not drawn when neither an atom nor its ribbon is; it is there all the same", () => {
  const without = opened(), { session } = without;
  session.setStyle({ ...session.style, representation: "licorice", showWater: false });
  assert.deepEqual(without.run("near resn BEN"), [HEAD, `${WATER} · not drawn`, ASP]);
  session.addRule({ kind: "show", value: false }, "resn ASP", selectAtoms(session.installed!, "resn ASP"));
  assert.deepEqual(without.run("near resn BEN"), [HEAD, `${WATER} · not drawn`, `${ASP} · not drawn`]);
  session.addRule({ kind: "show", value: true }, "name CG", selectAtoms(session.installed!, "name CG"));
  assert.deepEqual(without.run("near resn BEN"), [HEAD, `${WATER} · not drawn`, ASP]); // an atom of it is
  const ribbon = opened(structure(POCKET), [1]);
  ribbon.session.setStyle({ ...session.style, showWater: true });
  ribbon.session.addRule({ kind: "show", value: false }, "resn ASP", selectAtoms(ribbon.session.installed!, "resn ASP"));
  assert.deepEqual(ribbon.run("near resn BEN"), [HEAD, WATER, ASP]);
});

test("several objects: each residue with its own; one hidden is left out on both sides, one moved is where it is put", () => {
  const { session, run } = opened();
  session.setStyle({ ...session.style, representation: "licorice", showWater: true });
  session.add({ name: "mine", kind: "structure", scene: structure([["LIG", "A", 1, "ligand", [["C1", 6, 0, -3]]]], "mine") });
  const three = "near · 3 residues within 4 Å of 2 atoms, by their heavy atoms", lig = "mine/A:LIG 1 · 3.00 Å · C1 (C) to N1 (N)";
  assert.deepEqual(run("near resn BEN"), [three, `tryp/${WATER}`, lig, `tryp/${ASP}`]);
  assert.deepEqual(run("near ligand, 3").slice(1), ["tryp/A:HOH 401 · 2.87 Å · O (O) to tryp/A:BEN 1 N1 (N)"]);
  assert.deepEqual(run("list ligand"), ["list · 2 residues · 3 atoms",
    "tryp/A:BEN 1 · 2 atoms · ligand · resn BEN and chain A and resi 1 and object tryp",
    "mine/A:LIG 1 · 1 atom · ligand · resn LIG and chain A and resi 1 and object mine"]);
  session.setVisible("mine", false);
  assert.deepEqual(run("near resn BEN"), [HEAD, `tryp/${WATER}`, `tryp/${ASP}`]);
  assert.deepEqual(run("near ligand"), [HEAD, `tryp/${WATER}`, `tryp/${ASP}`]); // its atoms of SEL neither
  assert.deepEqual(run("near object mine"), ["near · no residue within 4 Å of 0 atoms, by their heavy atoms"]);
  session.setVisible("mine", true);
  const mine = session.objects.find(({ name }) => name === "mine")!;
  session.setPlaces(placesWith(session.objects, mine.id, placeOf([0, 1.5, 0], [0, 0, 0, 1])!));
  assert.equal(run("near resn BEN")[1], "mine/A:LIG 1 · 1.50 Å · C1 (C) to N1 (N)");
  session.setPlaces(placesWith(session.objects, mine.id, placeOf([0, -9, 0], [0, 0, 0, 1])!));
  assert.deepEqual(run("near resn BEN"), [HEAD, `tryp/${WATER}`, `tryp/${ASP}`]);
});

test("the positions are those of the frame shown", () => {
  const { session, run } = opened();
  session.installed!.positions.set([3.25, 0, 0], 6); // OD1, as a frame puts it
  assert.match(run("near resn BEN")[2], /^A:ASP 189 · 3\.25 Å · OD1 \(O\) to N1 \(N\)/);
});

test("list: each residue in the scene's order, its atoms selected, its kind and a selection of it whole and alone", () => {
  const { session, run } = opened();
  assert.deepEqual(run("list all"), ["list · 4 residues · 7 atoms",
    "A:BEN 1 · 2 atoms · ligand · resn BEN and chain A and resi 1", "A:ASP 189 · 2 atoms · protein · resn ASP and chain A and resi 189",
    "A:HOH 401 · 1 atom · water · resn HOH and chain A and resi 401", "B:SER 190 · 2 atoms · protein · resn SER and chain B and resi 190"]);
  assert.deepEqual(run("list name CG"), ["list · 1 residue · 1 atom", "A:ASP 189 · 1 atom · protein · resn ASP and chain A and resi 189"]);
  const scene = session.installed!, mask = selectAtoms(scene, "water");
  session.setSelection({ scene, mask, ...selectionSummary(scene, mask), text: "water" });
  assert.equal(run("list selected")[1], run("list water")[1]);
});

test("a residue whose name cannot be written, or that is not the only one so called, is selected by an atom of it", () => {
  const X: Atom[] = [["X", 6, 0], ["Y", 6, 1]];
  const scene = structure([["A*", "A", 1, "ligand", X], ["OR", "A", 2, "ligand", X], ["LIG", "", 3, "ligand", X], ["LIG", "B", 4, "ligand", X],
    ["LIG", "B", 4, "other", X], ["L,G", "B", 5, "ligand", X], ["LIG", "B", 6, "ligand", X], ["LIG", "B b", 6, "ligand", X]]);
  const { run } = opened(scene), selections = run("list name Y").slice(1).map((row) => row.split(" · ")[3]);
  assert.deepEqual(selections, ["byres index 0", "byres index 2", "byres index 4", "byres index 6", "byres index 8",
    "byres index 10", "resn LIG and chain B and resi 6", "byres index 14"]);
  selections.forEach((text, r) => {
    assert.deepEqual([...selectAtoms(scene, text)], [...scene.residueIndex].map((of) => (of === r ? 1 : 0)), text);
    assert.equal(run(`list ${text}`).length, 2);
  });
  // The left panel's are the same ones.
  assert.deepEqual(ligandsOf(scene).map(({ selection }) => selection), selections.filter((_, r) => r !== 4));
});

test("a residue has one name in the answers, the one its atoms begin with", () => {
  const scene = structure(POCKET);
  for (let i = 0; i < scene.header.atoms; i++) assert.ok(atomLabel(scene, i).startsWith(`${residueLabel(scene, i)} · `));
});

test("at most 100 rows, then how many more", () => {
  const waters = (n: number) => opened(structure([["LIG", "A", 1, "ligand", [["C", 6, 0]]], ...Array.from({ length: n },
    (_, k): Residue => ["HOH", "W", k + 1, "water", [["O", 8, 1 + k / 100]]])]));
  for (const [n, last] of [[100, "W:HOH 100"], [101, "and 1 more"], [130, "and 30 more"]] as const) {
    const near = waters(n).run("near resn LIG"), list = waters(n).run("list water");
    assert.deepEqual([near[0], list[0]], [`near · ${n} residues within 4 Å of 1 atom, by their heavy atoms`, `list · ${n} residues · ${n} atoms`]);
    for (const lines of [near, list]) {
      assert.equal(lines.length, n > 100 ? 102 : 101);
      assert.ok(lines.at(-1)!.startsWith(last), lines.at(-1));
      assert.match(lines[100], /^W:HOH 100 /);
    }
  }
});

test("a line that is wrong is refused at what is wrong in it", () => {
  const { refused } = opened(), usage = "near SEL[, D[, hydrogens]]";
  const distance = `the distance is a number above 0 and at most 20 Å: ${usage}`, after = `after the distance only 'hydrogens' may come: ${usage}`;
  assert.deepEqual(refused(" near"), [1, `'near' needs a selection: ${usage}`]);
  assert.deepEqual(refused("near , 4"), [0, `'near' needs a selection: ${usage}`]);
  for (const d of ["0", "0.0", "21", "20.01", "-1", "1e1", "x", "4 Å", "hydrogens"]) assert.deepEqual(refused(`near all, ${d}`), [10, distance], d);
  assert.deepEqual(refused("near all,"), [9, distance]);
  for (const word of ["water", "5"]) assert.deepEqual(refused(`near all, 4, ${word}`), [13, after]);
  assert.deepEqual(refused("near all, 4, hydrogens, 5"), [24, `'near' takes nothing after 'hydrogens': ${usage}`]);
  assert.deepEqual(refused("near resn XYZ, 4"), [5, "'resn XYZ' selects no atoms"]);
  assert.deepEqual(refused("near resn BEN or, 4")[0], 16);
  assert.deepEqual(refused("near selected"), [5, "there is no selection"]);
  assert.deepEqual(refused("list"), [0, "'list' needs a selection: list SEL"]);
  assert.deepEqual(refused("list  resn XYZ"), [6, "'resn XYZ' selects no atoms"]);
  assert.deepEqual(refused("list resi x")[0], 10);
  for (const d of [20, 0.5]) assert.equal(parseNear(`near all, ${d}`).distance, d);
  assert.equal(parseNear("near all, .5").distance, 0.5);
});

test("neither changes anything", () => {
  const { session, log, run } = opened(), scene = session.installed!, mask = selectAtoms(scene, "resn BEN");
  session.setSelection({ scene, mask, ...selectionSummary(scene, mask), text: "resn BEN" });
  session.addRule({ kind: "show", value: false }, "water", selectAtoms(scene, "water"));
  const state = () => [session.installed, session.selection, session.rules, session.style, session.objects, session.sets, session.picked];
  const before = state(), places = scene.positions.slice(), kept = mask.slice();
  log.length = 0;
  for (const line of ["near selected", "near selected, 20, hydrogens", "list selected", "list all"]) run(line);
  assert.deepEqual(log, []);
  state().forEach((now, k) => assert.equal(now, before[k]));
  assert.deepEqual([scene.positions, mask], [places, kept]);
});

test("a pocket in 500,000 atoms, and the list of them all, take 0.3 s at most", () => {
  const side = 55, waters = side ** 3, n = 3 * waters + 9; // 499,134 atoms
  const small = structure([["BEN", "A", 1, "ligand", [["C", 6, 0]]], ["HOH", "W", 1, "water", [["O", 8, 0], ["H", 1, 0]]]]);
  const positions = new Float32Array(3 * n), { header } = small;
  for (let i = 0; i < n; i++) {
    const w = Math.floor((i - 9) / 3), third = (i % 3) * 0.7;
    if (i < 9) positions.set([85 + i % 3, 85 + Math.floor(i / 3), 86], i * 3);
    else positions.set([3.1 * (w % side) + third, 3.1 * (Math.floor(w / side) % side), 3.1 * Math.floor(w / side / side)], i * 3);
  }
  const of = (i: number, ligand: number, oxygen: number, hydrogen = oxygen) => (i < 9 ? ligand : i % 3 === 0 ? oxygen : hydrogen);
  const residue = (r: number) => (r === 0 ? 0 : 1);
  const scene: Scene = { ...small, header: { ...header, atoms: n, residues: waters + 1 }, positions,
    elements: Uint8Array.from({ length: n }, (_, i) => of(i, 6, 8, 1)), categories: Uint8Array.from({ length: n }, (_, i) => of(i, 3, 2)),
    radii: new Float32Array(n).fill(1.5), residueIndex: Uint32Array.from({ length: n }, (_, i) => (i < 9 ? 0 : Math.floor(i / 3) - 2)),
    atomNames: Uint16Array.from({ length: n }, (_, i) => of(i, 0, 1, 2)), residueNames: Uint16Array.from({ length: waters + 1 }, (_, r) => residue(r)),
    residueChains: Uint16Array.from({ length: waters + 1 }, (_, r) => residue(r)),
    residueNumbers: Int32Array.from({ length: waters + 1 }, (_, r) => (r === 0 ? 1 : r % 10000)), atomOwners: new Uint16Array(n), residueOwners: new Uint16Array(waters + 1) };
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), atoms = new Float32Array(4 * n).fill(1);
  session.install(scene);
  registerNearCommands(commands, { session, drawnAtoms: () => atoms, drawnRibbons: () => null });
  for (const [line, head] of [["near resn BEN, 5", /^near · \d\d residues within 5 Å of 9 atoms/],
    ["list all", new RegExp(`^list · ${waters + 1} residues · ${n} atoms`)]] as const) {
    const took = [1, 2, 3].map(() => {
      const from = performance.now(), result = commands.dispatch(line, "console");
      assert.ok(result?.ok && head.test(result.text), `${line}: ${JSON.stringify(result)?.slice(0, 200)}`);
      return performance.now() - from;
    });
    assert.ok(Math.min(...took) < 300, `${line}: ${took.map(Math.round).join(", ")} ms`);
  }
});
