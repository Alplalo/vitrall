import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE, surfaceChainColors } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { blendColors, SURFACE, type SurfaceMesh } from "../src/core/surface.ts";
import {
  atomCharges, atomHydrophobicity, chargeColors, groupCharges, hydrophobicityColors, potentialColors,
  surfacePotentials, valueRange,
} from "../src/core/surface_color.ts";
import { Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSurfaceCommands } from "../src/session/surface_commands.ts";

type Row = [name: string, residue: string, number: number, chain: string];

/** A scene of these atoms, along x one ångström apart; a residue is a run of atoms with one name, number and chain. */
function sceneOf(rows: Row[]): Scene {
  const n = rows.length;
  const atomTable = [...new Set(rows.map((a) => a[0]))];
  const residueTable = [...new Set(rows.map((a) => a[1]))];
  const chainTable = [...new Set(rows.map((a) => a[3]))];
  const residues: Row[] = [];
  const residueIndex = new Uint32Array(n);
  rows.forEach((a, i) => {
    const last = residues[residues.length - 1];
    if (!last || last[1] !== a[1] || last[2] !== a[2] || last[3] !== a[3]) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [Math.max(1, n - 1), 0, 0]], box: null, categories: ["other", "protein"],
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(rows.flatMap((_, i) => [i, 0, 0])),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(n).fill(1),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(rows.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r[1]))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r[3]))),
    residueNumbers: new Int32Array(residues.map((r) => r[2])),
  };
}

/** Chain A: HIS 57 (N, CA), SER 195 (CA, OG), HIS 40 (CA); `atoms` of them. */
function sample(atoms = 5): Scene {
  const rows: Row[] = [["N", "HIS", 57, "A"], ["CA", "HIS", 57, "A"], ["CA", "SER", 195, "A"], ["OG", "SER", 195, "A"],
    ["CA", "HIS", 40, "A"]];
  return sceneOf(rows.slice(0, atoms));
}

/** A ligand of `atoms` atoms in one residue BEN 1 on chain A. */
function ligand(atoms: number): Scene {
  return sceneOf(Array.from({ length: atoms }, (_, i): Row => [`C${i + 1}`, "BEN", 1, "A"]));
}

/**
 * The surface command over a Session with this scene installed, with a fake host: each atom's colour is `paint` plus
 * its index; every mesh drawn (or null) is kept. zoom is registered too, to compare refusals with; every line runs
 * through a history, as in the app.
 */
function setUp(scene: Scene = sample()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(scene);
  const commands = new Commands();
  const host = {
    paint: 0xff000000,
    draws: [] as (SurfaceMesh | null)[],
    colorCalls: 0,
  };
  const shown = registerSurfaceCommands(commands, { session,
    colors: (s) => {
      host.colorCalls++;
      return Uint32Array.from({ length: s.header.atoms }, (_, i) => (host.paint + i) >>> 0);
    },
    draw: (mesh) => { host.draws.push(mesh); } });
  const none = () => undefined;
  registerSelectionCommands(commands, { session, addRule: none, removeRule: none, resetRules: none, zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  const history = new History({
    read: () => ({ style: session.style, look: session.look, rules: session.rules, front: null }),
    apply: none,
  });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  return { session, shown, host, run: (line: string) => commands.dispatch(line, "console") };
}

const vertices = (mesh: SurfaceMesh | null) => mesh?.colors.length ?? 0;

/** The fake host's atom colours: `paint` plus each atom's index. */
const painted = (paint: number, atoms: number) => Uint32Array.from({ length: atoms }, (_, i) => (paint + i) >>> 0);

test("surface SEL draws the surface of SEL's atoms and answers its vertices; alone it answers the same", () => {
  const { run, shown, host } = setUp();
  assert.deepEqual(run("surface"), { ok: true, text: "surface · off" });
  const said = run("surface resn SER");
  const mesh = shown.mesh;
  assert.ok(mesh && vertices(mesh) > 0);
  assert.deepEqual(said, { ok: true, text: `surface · resn SER · ${vertices(mesh)} vertices` });
  assert.equal(host.draws.at(-1), mesh);
  // Only SER 195's atoms (2 and 3): every vertex takes its residue from one of them and blends only them.
  assert.ok([...mesh.nearest].every((a) => a === 2 || a === 3));
  assert.ok([...mesh.blendAtoms].every((a) => a === 2 || a === 3));
  // By chain, the default: chain A's one colour everywhere.
  const chain = surfaceChainColors(sample())[2];
  assert.ok([...mesh.colors].every((c) => c === chain));
  assert.deepEqual(run("surface"), said);
  assert.deepEqual(run("  SURFACE  "), said);
});

test("surface color chain is the default: one chain one colour, two chains two; the rules on top, the scheme not", () => {
  const two = sceneOf([["CA", "ALA", 1, "A"], ["CA", "ALA", 2, "A"], ["CA", "GLY", 1, "B"], ["CA", "GLY", 2, "B"]]);
  for (let i = 0; i < 4; i++) two.positions[3 * i] = [0, 1, 6, 7][i];
  const { run, session, shown, host } = setUp(two);
  session.setStyle({ ...session.style, color: "ss" });
  run("surface all");
  const mesh = shown.mesh;
  assert.ok(mesh);
  const expected = surfaceChainColors(two);
  assert.notEqual(expected[0], expected[2]);
  // Chain A's vertices (far from B) chain A's colour, chain B's B's; the host's atoms' colours never asked.
  const colorsOf = (m: SurfaceMesh, atom: number) => [...m.colors].filter((_, v) => m.nearest[v] === atom);
  assert.ok(colorsOf(mesh, 0).length > 0 && colorsOf(mesh, 0).every((c) => c === expected[0]));
  assert.ok(colorsOf(mesh, 3).length > 0 && colorsOf(mesh, 3).every((c) => c === expected[2]));
  assert.equal(host.colorCalls, 0);
  // A new style (a scheme) does not recolour it; a colour rule on chain B does, nothing remeshed.
  const draws = host.draws.length;
  session.setStyle({ ...session.style, color: "element" });
  assert.equal(shown.mesh, mesh);
  assert.equal(host.draws.length, draws);
  const onB = Uint8Array.from([0, 0, 1, 1]);
  session.setRules([{ kind: "color", value: [208, 48, 48], text: "chain B", mask: onB }]);
  const red = shown.mesh;
  assert.ok(red && red !== mesh);
  assert.equal(red.positions, mesh.positions);
  assert.deepEqual([...red.colors], [...blendColors(mesh, surfaceChainColors(two, session.rules))]);
  assert.ok(colorsOf(red, 0).every((c) => c === expected[0]));
  assert.ok(colorsOf(red, 3).every((c) => c === 0xff3030d0));
  // `surface color chain` answers it, and `surface` alone names no colouring under it.
  assert.deepEqual(run("surface color chain"), { ok: true, text: "surface · color chain" });
  assert.deepEqual(run("surface"), { ok: true, text: `surface · all · ${vertices(mesh)} vertices` });
});

test("surface color atoms gives the atoms' colours, blended; surface alone then ends · color atoms", () => {
  const { run, shown, host } = setUp();
  run("surface all");
  const mesh = shown.mesh;
  assert.ok(mesh);
  assert.deepEqual(run("surface color atoms"), { ok: true, text: "surface · color atoms" });
  const atoms = shown.mesh;
  assert.ok(atoms && atoms.positions === mesh.positions);
  assert.deepEqual([...atoms.colors], [...blendColors(mesh, painted(host.paint, 5))]);
  assert.deepEqual(run("surface"), { ok: true, text: `surface · all · ${vertices(mesh)} vertices · color atoms` });
});

test("a new surface SEL replaces the one drawn; surface off removes it", () => {
  const { run, shown, host } = setUp();
  run("surface resn SER");
  const first = shown.mesh;
  const said = run("surface all");
  assert.ok(said?.ok);
  assert.notEqual(shown.mesh, first);
  assert.ok(vertices(shown.mesh) > vertices(first));
  assert.equal(said.text, `surface · all · ${vertices(shown.mesh)} vertices`);
  assert.deepEqual(run("surface off"), { ok: true, text: "surface · off" });
  assert.equal(shown.mesh, null);
  assert.equal(host.draws.at(-1), null);
  assert.deepEqual(run("surface"), { ok: true, text: "surface · off" });
  // Off again: nothing to remove, the same answer.
  const draws = host.draws.length;
  assert.deepEqual(run("surface OFF"), { ok: true, text: "surface · off" });
  assert.equal(host.draws.length, draws);
});

test("SEL that does not parse is refused at its position, as zoom refuses it", () => {
  const { run, host } = setUp();
  for (const text of ["(resn SER", "resn", "resi x", "within of all"]) {
    const zoom = run(`zoom ${text}`), surface = run(`surface ${text}`);
    assert.ok(zoom && !zoom.ok && surface && !surface.ok, text);
    assert.equal(surface.message, zoom.message, text);
    assert.equal(surface.position - "surface".length, zoom.position - "zoom".length, text);
  }
  assert.equal(host.draws.length, 0);
});

test("SEL selecting no atoms, or more than SURFACE.maxAtoms, is refused before any work", () => {
  const { run, shown, host } = setUp();
  run("surface resn SER");
  const mesh = shown.mesh;
  const draws = host.draws.length;
  assert.deepEqual(run("surface resn XYZ"), { ok: false, position: 8, message: "'resn XYZ' selects no atoms" });
  assert.deepEqual(run("surface selected"), { ok: false, position: 8, message: "there is no selection" });
  // The surface drawn stays.
  assert.equal(shown.mesh, mesh);
  assert.equal(host.draws.length, draws);

  const big = setUp(sceneOf(Array.from({ length: SURFACE.maxAtoms + 1 }, (): Row => ["CA", "ALA", 1, "A"])));
  assert.deepEqual(big.run("surface all"), { ok: false, position: 8,
    message: `surface is for up to 50000 atoms: all selects ${SURFACE.maxAtoms + 1}` });
  assert.equal(big.host.draws.length, 0);
  assert.equal(big.host.colorCalls, 0);
});

test("under atoms a new style or new rules recolour the surface, nothing remeshed", () => {
  const { run, session, shown, host } = setUp();
  run("surface all");
  run("surface color atoms");
  const mesh = shown.mesh;
  assert.ok(mesh);
  host.paint = 0xff100000;
  session.setStyle({ ...session.style });
  const restyled = shown.mesh;
  assert.ok(restyled && restyled !== mesh);
  assert.equal(host.draws.at(-1), restyled);
  assert.equal(restyled.positions, mesh.positions);
  assert.deepEqual([...restyled.colors], [...blendColors(mesh, painted(0xff100000, 5))]);
  host.paint = 0xff200000;
  session.setRules([]);
  assert.deepEqual([...(shown.mesh?.colors ?? [])], [...blendColors(mesh, painted(0xff200000, 5))]);
  assert.equal(shown.mesh?.positions, mesh.positions);
});

test("a frame shown recomputes the surface at the positions shown", () => {
  const { run, session, shown, host } = setUp();
  run("surface all");
  const before = shown.mesh;
  assert.ok(before);
  const scene = session.installed;
  assert.ok(scene);
  for (let i = 0; i < scene.header.atoms; i++) scene.positions[3 * i + 1] += 10;
  shown.follow();
  const after = shown.mesh;
  assert.ok(after && after !== before);
  assert.equal(host.draws.at(-1), after);
  const meanY = (m: SurfaceMesh) => {
    let y = 0;
    for (let v = 0; v < m.colors.length; v++) y += m.positions[3 * v + 1];
    return y / m.colors.length;
  };
  assert.ok(Math.abs(meanY(after) - meanY(before) - 10) < 0.5);
  // With no surface, a frame draws nothing.
  run("surface off");
  const draws = host.draws.length;
  shown.follow();
  assert.equal(host.draws.length, draws);
});

test("a new installed scene recomputes the surface on SEL's atoms, kept; one that leaves it none removes it", () => {
  const { run, session, shown, host } = setUp();
  run("surface resn HIS");
  const his = vertices(shown.mesh);
  // A pose: the object's scene replaced, without HIS 40.
  session.replace("scene", sample(4), () => []);
  assert.ok(shown.mesh);
  assert.equal(host.draws.at(-1), shown.mesh);
  assert.ok(vertices(shown.mesh) < his);
  assert.deepEqual(run("surface"), { ok: true, text: `surface · resn HIS · ${vertices(shown.mesh)} vertices` });
  // An object added: the surface stays on its atoms; asked for again, it takes the new ones.
  run("surface all");
  const all = vertices(shown.mesh);
  session.add({ name: "lig", kind: "structure", scene: ligand(3) });
  assert.equal(vertices(shown.mesh), all);
  assert.deepEqual(shown.sessionLines(), ["surface (all) and object scene"]);
  assert.equal(shown.mesh?.drawn.length, session.installed?.header.residues);
  run("surface all");
  assert.ok(vertices(shown.mesh) > all);
  // Closed again.
  session.remove("lig");
  assert.equal(vertices(shown.mesh), all);
  // A pose where the text selects nothing removes the surface.
  run("surface resn SER");
  session.replace("scene", sample(2), () => []);
  assert.equal(shown.mesh, null);
  assert.equal(host.draws.at(-1), null);
  assert.deepEqual(run("surface"), { ok: true, text: "surface · off" });
});

test("another scene opened removes the surface; closing the last object does too", () => {
  const { run, session, shown, host } = setUp();
  run("surface all");
  // The opening's resetDrawn, then the session's install.
  shown.remove();
  session.install(sample(3));
  assert.equal(shown.mesh, null);
  assert.equal(host.draws.at(-1), null);
  assert.deepEqual(run("surface"), { ok: true, text: "surface · off" });
  run("surface all");
  session.remove("scene");
  assert.equal(shown.mesh, null);
  assert.equal(host.draws.at(-1), null);
});

test("an object hidden leaves its atoms out of the surface; all hidden draws none until one is shown again", () => {
  const { run, session, shown, host } = setUp();
  run("surface all");
  const alone = vertices(shown.mesh);
  session.add({ name: "lig", kind: "structure", scene: ligand(3) });
  run("surface all"); // the ligand's atoms too
  const both = shown.mesh;
  assert.ok(vertices(both) > alone);
  // The ligand hidden: only the first object's atoms meshed.
  session.setVisible("lig", false);
  assert.equal(vertices(shown.mesh), alone);
  assert.equal(host.draws.at(-1), shown.mesh);
  assert.ok([...(shown.mesh?.nearest ?? [])].every((a) => a < 5));
  // The same visibility again: nothing drawn again.
  let draws = host.draws.length;
  session.setVisible("lig", false);
  assert.equal(host.draws.length, draws);
  // Every object hidden: nothing drawn or pickable, the answer 0 vertices, nothing drawn on a frame or a recolour.
  session.setVisible("scene", false);
  assert.equal(shown.mesh, null);
  assert.equal(host.draws.at(-1), null);
  assert.deepEqual(run("surface"), { ok: true, text: "surface · all · 0 vertices" });
  draws = host.draws.length;
  shown.follow();
  session.setRules([]);
  assert.equal(host.draws.length, draws);
  assert.equal(shown.mesh, null);
  // Shown again: the surface comes back.
  session.setVisible("scene", true);
  session.setVisible("lig", true);
  assert.equal(vertices(shown.mesh), vertices(both));
  assert.equal(host.draws.at(-1), shown.mesh);
  // A new surface while an object is hidden leaves its atoms out too.
  session.setVisible("lig", false);
  assert.deepEqual(run("surface all"), { ok: true, text: `surface · all · ${alone} vertices` });
  // Removed while all is hidden: nothing to take away from the renderer.
  session.setVisible("scene", false);
  draws = host.draws.length;
  assert.deepEqual(run("surface off"), { ok: true, text: "surface · off" });
  assert.equal(host.draws.length, draws);
});

test("undo's part is the surface asked for: another as a line draws, colours or removes it, not as it is drawn again", () => {
  const { run, session, shown } = setUp();
  assert.equal(shown.now(), null);
  run("surface off");
  assert.equal(shown.now(), null);
  run("surface resn HIS");
  let asked = shown.now();
  assert.deepEqual([asked?.label, asked?.text, asked?.coloring.mode], ["resn HIS", "resn HIS", "chain"]);
  const same = (what: string) => assert.equal(shown.now(), asked, what);
  for (const line of ["surface", "surface resn HIS", "surface color chain", "surface color red"]) {
    run(line);
    same(line);
  }
  session.setRules([{ kind: "color", value: [208, 48, 48], text: "all", mask: new Uint8Array(5).fill(1) }]);
  same("a rule's colour");
  shown.follow();
  same("a frame");
  session.setVisible("scene", false);
  session.setVisible("scene", true);
  same("an object hidden, then shown");
  for (const line of ["surface color atoms", "surface color potential 5", "surface color potential 8", "surface all"]) {
    run(line);
    assert.notEqual(shown.now(), asked, line);
    asked = shown.now();
  }
  // Kept with a scene and shown again, it is the very same.
  const back = shown.keep();
  shown.remove();
  assert.equal(shown.now(), null);
  back();
  same("kept");
  // A new scene: it follows its atoms there.
  session.replace("scene", sample(4), () => []);
  assert.deepEqual([shown.now()?.mask.length, shown.now()?.coloring.range], [4, 8]);
  run("surface off");
  assert.equal(shown.now(), null);
});

test("the surface put back is drawn at the positions shown in the rules' colours then; the same atoms, only recoloured", () => {
  const { run, session, shown, host } = setUp();
  run("surface resn SER");
  const chain = shown.now(), mesh = shown.mesh;
  run("surface color charge");
  shown.put(chain);
  assert.equal(shown.now(), chain);
  assert.equal(shown.mesh?.positions, mesh?.positions); // nothing meshed again
  assert.deepEqual([...shown.mesh!.colors], [...mesh!.colors]);
  assert.equal(host.draws.at(-1), shown.mesh);
  run("surface off");
  const scene = session.installed!;
  for (let i = 0; i < scene.header.atoms; i++) scene.positions[3 * i + 1] += 10;
  session.setRules([{ kind: "color", value: [208, 48, 48], text: "all", mask: new Uint8Array(5).fill(1) }]);
  shown.put(chain);
  assert.equal(shown.now(), chain);
  assert.deepEqual(shown.sessionLines(), ["surface resn SER"]);
  assert.ok(shown.mesh!.positions[1] > mesh!.positions[1] + 5);
  assert.notEqual(shown.mesh!.colors[0], mesh!.colors[0]);
  shown.put(null);
  assert.deepEqual([shown.mesh, shown.now(), host.draws.at(-1)], [null, null, null]);
});

/** Chain A: LYS 1 (N, NZ), ASP 2 (CA, OD1, OD2): the N-terminus +1, NZ +1, the carboxylate −1; `atoms` of them. */
function charged(atoms = 5): Scene {
  const rows: Row[] = [["N", "LYS", 1, "A"], ["NZ", "LYS", 1, "A"], ["CA", "ASP", 2, "A"], ["OD1", "ASP", 2, "A"],
    ["OD2", "ASP", 2, "A"]];
  return sceneOf(rows.slice(0, atoms));
}

test("surface color: the answers, and the surface coloured by each property", () => {
  const { run, session, shown, host } = setUp(charged());
  run("surface all");
  const scene = session.installed;
  assert.ok(scene);
  const atomsMesh = shown.mesh;
  assert.ok(atomsMesh);
  const mask = new Uint8Array(scene.header.atoms).fill(1);
  assert.deepEqual(run("surface color charge"),
    { ok: true, text: "surface · color charge · 4 charged atoms, net +1" });
  let mesh = shown.mesh;
  assert.ok(mesh && mesh !== atomsMesh);
  assert.equal(host.draws.at(-1), mesh);
  assert.equal(mesh.positions, atomsMesh.positions);
  assert.deepEqual([...mesh.colors], [...chargeColors(mesh, groupCharges(scene, mask))]);
  assert.deepEqual(run("surface"),
    { ok: true, text: `surface · all · ${vertices(mesh)} vertices · color charge` });

  const said = run("surface color potential");
  assert.ok(said?.ok);
  mesh = shown.mesh;
  assert.ok(mesh);
  const potentials = surfacePotentials(mesh, scene.positions, atomCharges(scene, mask));
  const [lo, hi] = valueRange(potentials);
  const one = (v: number) => (Math.abs(v).toFixed(1) === "0.0" ? "0.0" : `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(1)}`);
  assert.equal(said.text, `surface · color potential · ±10 kT/e · from ${one(lo)} to ${one(hi)}`);
  assert.deepEqual([...mesh.colors], [...potentialColors(potentials, 10)]);
  const ranged = run("surface color potential 2.5");
  assert.ok(ranged?.ok && ranged.text.startsWith("surface · color potential · ±2.5 kT/e · from "));
  assert.deepEqual([...(shown.mesh?.colors ?? [])], [...potentialColors(potentials, 2.5)]);
  assert.deepEqual(run("surface"),
    { ok: true, text: `surface · all · ${vertices(mesh)} vertices · color potential` });

  assert.deepEqual(run("surface color hydrophobicity"),
    { ok: true, text: "surface · color hydrophobicity · Kyte–Doolittle" });
  assert.deepEqual([...(shown.mesh?.colors ?? [])], [...hydrophobicityColors(mesh, atomHydrophobicity(scene))]);

  assert.deepEqual(run("surface color atoms"), { ok: true, text: "surface · color atoms" });
  assert.deepEqual([...(shown.mesh?.colors ?? [])], [...blendColors(atomsMesh, painted(host.paint, 5))]);
  assert.deepEqual(run("surface color chain"), { ok: true, text: "surface · color chain" });
  assert.deepEqual([...(shown.mesh?.colors ?? [])], [...atomsMesh.colors]);
  assert.deepEqual(run("Surface  COLOR  Charge"),
    { ok: true, text: "surface · color charge · 4 charged atoms, net +1" });
  // Net charge signed: without the lysine's NZ and the N-terminus, −1.
  run("surface resn ASP");
  assert.deepEqual(run("surface color charge"),
    { ok: true, text: "surface · color charge · 2 charged atoms, net −1" });
});

test("surface color: refused without a surface, for a colouring not known and for R not a positive number", () => {
  const { run, shown, host } = setUp(charged());
  assert.deepEqual(run("surface color charge"),
    { ok: false, position: 8, message: "no surface: `surface SEL` draws one" });
  run("surface all");
  const mesh = shown.mesh;
  const draws = host.draws.length;
  assert.deepEqual(run("surface color plaid"), { ok: false, position: 14,
    message: "plaid is not a colouring: chain, atoms, charge, potential or hydrophobicity" });
  for (const r of ["-3", "0", "ten", ".", "+"]) {
    const refused = run(`surface color potential ${r}`);
    assert.ok(refused && !refused.ok, r);
    assert.equal(refused.position, 24, r);
  }
  const extra = run("surface color charge 5");
  assert.ok(extra && !extra.ok);
  assert.equal(extra.position, 21);
  const bare = run("surface color");
  assert.ok(bare && !bare.ok);
  // Nothing changed.
  assert.equal(shown.mesh, mesh);
  assert.equal(host.draws.length, draws);
  assert.deepEqual(run("surface"), { ok: true, text: `surface · all · ${vertices(mesh)} vertices` });
});

test("the colouring is kept across a recomputation and a new surface SEL, until another colouring or off", () => {
  const { run, session, shown, host } = setUp(charged());
  run("surface all");
  run("surface color hydrophobicity");
  const hydro = (m: SurfaceMesh | null) => {
    const scene = session.installed;
    assert.ok(m && scene);
    return [...hydrophobicityColors(m, atomHydrophobicity(scene))];
  };
  // A frame shown.
  const scene = session.installed;
  assert.ok(scene);
  for (let i = 0; i < scene.header.atoms; i++) scene.positions[3 * i + 1] += 5;
  shown.follow();
  assert.deepEqual([...(shown.mesh?.colors ?? [])], hydro(shown.mesh));
  assert.equal(host.draws.at(-1), shown.mesh);
  // A new installed scene (a pose without the last atom).
  session.replace("scene", charged(4), () => []);
  assert.deepEqual([...(shown.mesh?.colors ?? [])], hydro(shown.mesh));
  // A new surface SEL.
  const said = run("surface resn LYS");
  assert.ok(said?.ok && said.text.endsWith(" · color hydrophobicity"));
  assert.ok([...(shown.mesh?.nearest ?? [])].every((a) => a < 2));
  assert.deepEqual([...(shown.mesh?.colors ?? [])], hydro(shown.mesh));
  // Off, then a new surface: by chain again.
  run("surface off");
  run("surface all");
  const mesh = shown.mesh;
  const installed = session.installed;
  assert.ok(mesh && installed);
  assert.deepEqual([...mesh.colors], [...blendColors(mesh, surfaceChainColors(installed))]);
  assert.equal((run("surface") as { text: string }).text, `surface · all · ${vertices(mesh)} vertices`);
  // Atoms is kept the same way.
  run("surface color atoms");
  for (let i = 0; i < installed.header.atoms; i++) installed.positions[3 * i + 1] += 5;
  shown.follow();
  const moved = shown.mesh;
  assert.ok(moved && moved !== mesh);
  assert.deepEqual([...moved.colors], [...blendColors(moved, painted(host.paint, 4))]);
});

test("in a property's colouring style and rules do not recolour the surface; in the atoms' they do", () => {
  const { run, session, shown, host } = setUp(charged());
  run("surface all");
  run("surface color charge");
  const mesh = shown.mesh;
  const draws = host.draws.length;
  host.paint = 0xff100000;
  session.setStyle({ ...session.style });
  session.setRules([]);
  assert.equal(shown.mesh, mesh);
  assert.equal(host.draws.length, draws);
  // Back to the atoms: their colours as they are now.
  assert.ok(mesh);
  run("surface color atoms");
  assert.deepEqual([...(shown.mesh?.colors ?? [])], [...blendColors(mesh, painted(0xff100000, 5))]);
  host.paint = 0xff200000;
  session.setRules([]);
  assert.deepEqual([...(shown.mesh?.colors ?? [])], [...blendColors(mesh, painted(0xff200000, 5))]);
});

test("sessionLines: surface SEL, then surface color MODE [R] when not chain", () => {
  const { run, shown } = setUp(charged());
  assert.deepEqual(shown.sessionLines(), []);
  run("surface resn LYS or resn ASP");
  assert.deepEqual(shown.sessionLines(), ["surface resn LYS or resn ASP"]);
  run("surface color charge");
  assert.deepEqual(shown.sessionLines(), ["surface resn LYS or resn ASP", "surface color charge"]);
  run("surface color potential");
  assert.deepEqual(shown.sessionLines(), ["surface resn LYS or resn ASP", "surface color potential"]);
  run("surface color potential 8");
  assert.deepEqual(shown.sessionLines(), ["surface resn LYS or resn ASP", "surface color potential 8"]);
  run("surface color atoms");
  assert.deepEqual(shown.sessionLines(), ["surface resn LYS or resn ASP", "surface color atoms"]);
  run("surface color chain");
  assert.deepEqual(shown.sessionLines(), ["surface resn LYS or resn ASP"]);
  // The lines read back in the colouring they say; a surface line alone (a session before SF1) opens in chain.
  run("surface color atoms");
  run("surface off");
  assert.deepEqual(shown.sessionLines(), []);
  run("surface resn LYS or resn ASP");
  assert.deepEqual(run("surface"), { ok: true, text: `surface · resn LYS or resn ASP · ${vertices(shown.mesh)} vertices` });
  run("surface color atoms");
  assert.equal((run("surface") as { text: string }).text.endsWith(" · color atoms"), true);
  run("surface off");
  assert.deepEqual(shown.sessionLines(), []);
});

test("sessionLines: a range far from 10 written in decimals, so the line reads back", () => {
  const { run, shown } = setUp(charged());
  run("surface all");
  for (const [typed, written] of [["0.0000001", "0.0000001"], ["1000000000000000000000000", "1" + "0".repeat(24)],
    ["0.00000125", "0.00000125"], ["2.5", "2.5"]]) {
    const said = run(`surface color potential ${typed}`);
    assert.ok(said?.ok && said.text.startsWith(`surface · color potential · ±${written} kT/e · from `), typed);
    const lines = shown.sessionLines();
    assert.deepEqual(lines, ["surface all", `surface color potential ${written}`]);
    // Dispatched again, it is read and gives the same line.
    const again = run(lines[1]);
    assert.ok(again?.ok, lines[1]);
    assert.deepEqual(shown.sessionLines(), lines);
  }
});
