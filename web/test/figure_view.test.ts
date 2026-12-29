// `figure` (session/figure_view.ts, session/figure_view_commands.ts): what is around a ligand, on small scenes and on time; its
// lines in each look, what it makes faint and its answer; what a person said there, a session, undo and copies.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { registerClipCommands } from "../src/session/clip_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { APART, aroundOf, FIGURE_LOOKS, placesOf } from "../src/session/figure_view.ts";
import { registerFigureView } from "../src/session/figure_view_commands.ts";
import { registerFocusCommands } from "../src/session/focus_commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerLabelCommands } from "../src/session/label_commands.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import { registerOrientCommand, registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands, ruleSessionLine } from "../src/session/session_commands.ts";
import { registerMarksCommand, registerThicknessCommand, registerViewCommands } from "../src/session/view_commands.ts";
import { type Atom, CATEGORIES, type Pair, type Residue, sceneOf } from "./small_scene.ts";

/** 0-5: SER 10, by its OG; 6-9: GLY 11, by its O; 10-14: ALA 12, by its N; 15-17: LEU 40, far; 18: a water; 19-22: LIG 30. */
const SITE: Residue[] = [
  ["SER", 10, "protein", ["N", "N", 7, 1.4], ["CA", "C", 7, 0], ["C", "C", 7, -1.4], ["O", "O", 8, -2], ["CB", "C", 5.6, 0], ["OG", "O", 4.2, 0]],
  ["GLY", 11, "protein", ["N", "N", -7, 1.4], ["CA", "C", -7, 0], ["C", "C", -5.6, 0], ["O", "O", -4.4, 0]],
  ["ALA", 12, "protein", ["N", "N", -1.4, 3.3], ["CA", "C", -1.4, 4.7], ["C", "C", -1.4, 6.1], ["O", "O", -1.4, 7.3], ["CB", "C", -2.8, 4.7]],
  ["LEU", 40, "protein", ["N", "N", 40, 0], ["CA", "C", 41.4, 0], ["C", "C", 42.8, 0]],
  ["WAT", 20, "water", ["O", "O", 1.4, -2.8]],
  ["LIG", 30, "ligand", ["C1", "C", 0, 0], ["O1", "O", 1.4, 0], ["N1", "N", -1.4, 0], ["HL", "H", 0, 0, 1]],
];
const BONDS: Pair[] = [[0, 1], [1, 2], [2, 3], [1, 4], [4, 5], [6, 7], [7, 8], [8, 9], [10, 11], [11, 12], [12, 13], [11, 14],
  [15, 16], [16, 17], [19, 20], [19, 21], [19, 22]];
const SER = "resn SER and chain A and resi 10", GLY = "resn GLY and chain A and resi 11", ALA = "resn ALA and chain A and resi 12";

/** The atoms of the residues of a name. */
const maskOf = (scene: Scene, name: string): Uint8Array =>
  Uint8Array.from(scene.residueIndex, (r) => (scene.header.names.residues[scene.residueNames[r]] === name ? 1 : 0));

/** What is around the residue LIG of a scene, its contacts as `NAME distance`. */
function found(scene: Scene, hidden: Uint8Array | null = null) {
  const name = (r: number) => scene.header.names.residues[scene.residueNames[r]];
  const { contacts, metals, waters, bonded } = aroundOf(scene, maskOf(scene, "LIG"), hidden);
  return { contacts: contacts.map(({ residue, distance }) => `${name(residue)} ${distance.toFixed(2)}`),
    metals: metals.map(({ by, waters: wet }) => [by.map(name), wet]), waters: waters.length, bonded: bonded.map(name) };
}

const NONE = { contacts: [], metals: [], waters: 0, bonded: [] };

test("the contacts: the nearest first, no water, nothing of a hidden object", () => {
  const site = sceneOf(SITE, BONDS);
  assert.deepEqual(found(site), { ...NONE, contacts: ["SER 2.80", "GLY 3.00", "ALA 3.30"] });
  assert.deepEqual(found(site, maskOf(site, "GLY")).contacts, ["SER 2.80", "ALA 3.30"]);
  assert.deepEqual(aroundOf(site, maskOf(site, "LIG")).contacts.map(({ own, atom }) => [own, atom]), [[20, 5], [21, 9], [21, 10]]);
});

test("a contact is of N, O or S at 3.5 Å or less, of which two sulphurs are none; the six nearest", () => {
  const near = (own: string, ...others: [string, number][]) => found(sceneOf([["LIG", 1, "ligand", ["X", own, 0, 0]],
    ...others.map(([element, x], k): Residue => [`R${k}`, k + 2, "ligand", ["Y", element, x, 0]])])).contacts;
  assert.deepEqual(near("O", ["N", 3.5], ["O", -3.51], ["C", 3]), ["R0 3.50"]);
  assert.deepEqual(near("S", ["S", 3.2], ["O", -3.3]), ["R1 3.30"]);
  assert.deepEqual(near("C", ["O", 3]), []);
  assert.deepEqual(near("N", ["O", 3.4], ["O", 3.3], ["O", 3.2], ["O", -3.1], ["O", -3], ["O", -2.9], ["O", 2.8]),
    ["R6 2.80", "R5 2.90", "R4 3.00", "R3 3.10", "R2 3.20", "R1 3.30"]);
});

/** A ligand with a nitrogen every 10 Å, and residues each with atoms so far from one of its own of those, given in order: an
 * amino acid has a backbone too, far from it all. The ligand's iron is held by the residues of `held`, by an atom more. */
function row(residues: readonly { name: string; at: [name: string, distance: number][]; held?: boolean }[], chains: readonly string[] = []): Scene {
  let k = 0;
  const others = residues.map(({ name, at, held }, r): Residue => {
    const own = at.map(([atom, distance]): Atom => [atom, atom[0], 10 * k++, distance]);
    const rest = name === "XYZ" ? [] : (["N", "CA", "C", "O", "CB"] as const).filter((atom) => !at.some(([other]) => other === atom))
      .map((atom, j): Atom => [atom, atom[0], 10 * r + j, 30]);
    return [name, r + 2, name === "XYZ" ? "ligand" : "protein", ...own, ...rest, ...(held ? [["NE2", "N", 0, 2, 50] as Atom] : [])];
  });
  const lig: Residue = ["LIG", 1, "ligand", ["FE", "Fe", 0, 0, 50], ...Array.from({ length: k }, (_, j): Atom => [`N${j}`, "N", 10 * j, 0])];
  const scene = sceneOf([lig, ...others], [], [], ["A", ...chains]), rods: Pair[] = [];
  scene.atomNames.forEach((name, i) => { if (scene.header.names.atoms[name] === "NE2") rods.push([0, i]); });
  return rods.length > 0 ? { ...scene, coordination: Uint32Array.from(rods.flat()) } : scene;
}

test("all the contacts of a residue, together, the residues by their nearest", () => {
  const { contacts, beyond, by } = aroundOf(row([{ name: "GLU", at: [["O", 3], ["OE1", 3.4]] }, { name: "ARG", at: [["NH1", 3.2], ["NH2", 2.8], ["N", 3.3]] }]), Uint8Array.from({ length: 30 }, (_, i) => (i < 6 ? 1 : 0)));
  assert.deepEqual(contacts.map(({ residue, distance }) => [residue, distance.toFixed(1)]), [[2, "2.8"], [2, "3.2"], [2, "3.3"], [1, "3.0"], [1, "3.4"]]);
  assert.deepEqual([beyond.length, [...by.keys()].sort(), by.get(1)!.size, by.get(2)!.size], [0, [1, 2], 2, 3]);
});

test("the six nearest residues, those left out, and one held by a metal, near or far, that takes no place", () => {
  const eight = Array.from({ length: 8 }, (_, k) => ({ name: "GLU", at: [["OE1", 2.6 + k / 10], ["OE2", 3.4]] as [string, number][] }));
  for (const distance of [2.5, 3.5]) {
    const scene = row([...eight, { name: "HIS", at: [["N", distance]], held: true }]);
    const { contacts, beyond, metals, by } = aroundOf(scene, maskOf(scene, "LIG"));
    const residues = [...new Set(contacts.map(({ residue }) => residue))];
    assert.deepEqual(residues, distance < 3 ? [9, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 9]);
    assert.deepEqual(beyond.map(({ residue, distance: far }) => [residue, far.toFixed(1)]), [[7, "3.2"], [7, "3.4"], [8, "3.3"], [8, "3.4"]]);
    assert.deepEqual([metals[0].by, by.has(7), by.get(9)!.size], [[9], false, 2]);
  }
});

test("the answer says where: once while it does not change, a side chain only beside a backbone, nothing of no amino acid", () => {
  const said = (name: string, ...at: [string, number][]) => /atoms · (.*) Å · 99% seen$/.exec(view(row([{ name, at }])).run("figure resn LIG"))?.[1];
  assert.equal(said("GLU", ["O", 2.8], ["N", 3], ["OE1", 3.4]), "Glu 2 C=O 2.8 NH 3.0 side chain 3.4");
  assert.equal(said("GLU", ["O", 2.8], ["OXT", 3]), "Glu 2 C=O 2.8 3.0");
  assert.equal(said("GLU", ["OE1", 2.8], ["OE2", 3]), "Glu 2 2.8 3.0");
  assert.equal(said("GLU", ["OE1", 2.8], ["N", 3], ["OE2", 3.1]), "Glu 2 side chain 2.8 NH 3.0 side chain 3.1");
  assert.equal(said("GLU", ["N", 2.8], ["OE1", 3], ["OE2", 3.1]), "Glu 2 NH 2.8 side chain 3.0 3.1");
  assert.equal(said("XYZ", ["O", 2.8], ["N", 3]), "XYZ 2 2.8 3.0");
});

test("the answer says who is left out, with its chain when it is of another; the picture draws and names none of them", () => {
  const seven = Array.from({ length: 7 }, (_, k) => ({ name: "PHE", at: [["O", 2.5 + k / 10]] as [string, number][] }));
  const six = "Phe 2 C=O 2.5, Phe 3 C=O 2.6, Phe 4 C=O 2.7, Phe 5 C=O 2.8, Phe 6 C=O 2.9, Phe 7 C=O 3.0 Å", one = view(row(seven));
  assert.equal(one.run("figure resn LIG"), `figure · 8 atoms · ${six} · left out Phe 8 C=O 3.1 Å · 99% seen`);
  assert.deepEqual([one.measures.measures.length, one.labels.labels.map(({ text }) => text)], [6, [2, 3, 4, 5, 6, 7].map((k) => `Phe ${k}`)]);
  assert.ok(!one.told.some((line) => /resi 8\b/.test(line)), one.told.join("\n"));
  const other = view(row(seven, ["A", "A", "A", "A", "A", "A", "B"]));
  assert.equal(other.run("figure resn LIG"), `figure · 8 atoms · ${six} · left out Phe 8 (B) C=O 3.1 Å · 99% seen`);
});

test("two atoms three covalent bonds apart or fewer are none, four bonds apart are; what is bonded is told", () => {
  // O - C | C - ... - O, the bar between the two residues; a third residue after it.
  const chain = (between: number) => {
    const next: Residue = ["NXT", 2, "ligand", ["C0", "C", 1, 1]], far: Residue = ["FAR", 3, "ligand",
      ...Array.from({ length: between }, (_, k): [string, string, number, number] => [`C${k}`, "C", 2, k]), ["O", "O", 3, 0]];
    const bonds: Pair[] = Array.from({ length: between + 2 }, (_, k): Pair => [k, k + 1]);
    return found(sceneOf([["LIG", 1, "ligand", ["O", "O", 0, 0]], next, far], bonds));
  };
  assert.deepEqual(chain(1), { ...NONE, bonded: ["NXT"] });
  assert.deepEqual(chain(2), { ...NONE, contacts: ["FAR 3.00"], bonded: ["NXT"] });
  const bound = found(sceneOf([["LIG", 1, "ligand", ["C", "C", 0, 0], ["O", "O", 0, 1.2]], ["CYS", 2, "protein", ["SG", "S", 1.8, 0], ["N", "N", 0, 4]]], [[0, 1], [0, 2]]));
  assert.deepEqual(bound, { ...NONE, contacts: ["CYS 2.80"], bonded: ["CYS"] }); // by its nitrogen, no bond near
});

test("the metals it holds or touches, with all that they hold, no contact by the atoms that do; none by bonds through a metal", () => {
  const his: Residue = ["HIS", 2, "protein", ["NE2", "N", 0, 2]], glu: Residue = ["GLU", 3, "protein", ["OE1", "O", 0, -2]];
  const water: Residue = ["WAT", 4, "water", ["O", "O", 2, 0]], ser: Residue = ["SER", 5, "protein", ["OG", "O", -2, 3]];
  const held = found(sceneOf([["LIG", 1, "ligand", ["FE", "Fe", 0, 0], ["N", "N", -2, 0]], his, glu, water, ser], [], [[0, 1], [0, 2], [0, 3], [0, 4]]));
  assert.deepEqual(held, { ...NONE, contacts: ["SER 3.00"], metals: [[["HIS", "GLU"], 1]], waters: 1 });
  const touched = found(sceneOf([["LIG", 1, "ligand", ["O", "O", -2, 0]], ["FE", 9, "ion", ["FE", "Fe", 0, 0]], his, glu, water], [], [[0, 1], [1, 2], [1, 3], [1, 4]]));
  assert.deepEqual(touched, { ...NONE, metals: [[["HIS", "GLU"], 1]], waters: 1 });
});

test("a water given with the ligand makes no contact, as one around it makes none", () => {
  const scene = sceneOf([["LIG", 1, "ligand", ["N", "N", 0, 0]], ["WAT", 2, "water", ["O", "O", 0, 3]], ["SER", 3, "protein", ["OG", "O", 0, 6]],
    ["THR", 4, "protein", ["OG1", "O", 3.2, 0]]]);
  const { contacts } = aroundOf(scene, Uint8Array.of(1, 1, 0, 0));
  assert.deepEqual(contacts.map(({ own, atom }) => [own, atom]), [[0, 3]]);
});

test("a metal given alone keeps all that it holds, the atoms of its own residue too, which is neither named by a label nor recoloured", () => {
  const scene = sceneOf([["LIG", 1, "ligand", ["FE", "Fe", 0, 0], ["N1", "N", 2, 0], ["N2", "N", -2, 0], ["C1", "C", 3, 1]],
    ["HIS", 2, "protein", ["NE2", "N", 0, 2]]], [[1, 3]], [[0, 1], [0, 2], [0, 4]]);
  const { metals, by } = aroundOf(scene, Uint8Array.of(1, 0, 0, 0, 0));
  assert.deepEqual(metals, [{ metal: 0, by: [0, 1], waters: 0 }]);
  assert.deepEqual([...by].map(([r, atoms]) => [r, [...atoms]]), [[0, [1, 2]], [1, [4]]]);
  const lig = "resn LIG and chain A and resi 1", his = "resn HIS and chain A and resi 2";
  for (const text of ["elem Fe", "elem Fe C"]) {
    const { run, told, session } = view(scene);
    assert.match(run(`figure ${text}`), /no polar contacts · Fe held by LIG 1, His 2 · 99% seen$/);
    assert.ok(told.includes(`label ${his}`), told.join("\n"));
    assert.ok(told.includes(`color ${FIGURE_LOOKS.clear.around}, ((${lig}) or (${his})) and elem C and not (${text}), atoms`), told.join("\n"));
    assert.deepEqual(drawnIn(session), [0, 1, 2, 3, 4]);
  }
});

test("what is around is worked out in 5 ms at most on 100,000 atoms", (t) => {
  const side = 22, residues: Residue[] = [], bonds: Pair[] = [];
  for (let r = 0; r < 10_000; r++) {
    const x = (r % side) * 5, y = (Math.floor(r / side) % side) * 5, z = Math.floor(r / side / side) * 5;
    residues.push([r === 5_000 ? "LIG" : "GLN", r, r === 5_000 ? "ligand" : "protein", ...Array.from({ length: 10 }, (_, k): [string, string, number, number, number] =>
      [`A${k}`, ["N", "C", "C", "O", "C"][k % 5], x + (k % 3) * 1.4, y + (Math.floor(k / 3) % 3) * 1.4, z + Math.floor(k / 9) * 1.4])]);
    for (let k = 0; k < 9; k++) bonds.push([r * 10 + k, r * 10 + k + 1]);
  }
  const scene = sceneOf(residues, bonds), mask = maskOf(scene, "LIG");
  assert.equal(scene.header.atoms, 100_000);
  const timed = (): number => {
    const start = performance.now();
    assert.ok(aroundOf(scene, mask).contacts.length > 0);
    return performance.now() - start;
  };
  // The first runs, which list the scene's bonds and compile the code, are told apart; of those after, the middle one.
  const cold = Array.from({ length: 8 }, timed), times = Array.from({ length: 21 }, timed).sort((a, b) => a - b);
  const said = `first ${cold[0].toFixed(2)} ms; then ${times.map((ms) => ms.toFixed(2)).join(" ")} ms`;
  t.diagnostic(said);
  assert.ok(times[10] <= 5, said);
});

test("the places: residues within 6 Å are in one, by others between them too; hidden atoms in none", () => {
  const at = (...x: number[]) => sceneOf(x.map((v, k): Residue => ["LIG", k + 1, "ligand", ["C", "C", v, 0]]));
  const all = (scene: Scene) => new Uint8Array(scene.header.atoms).fill(1);
  const row = at(0, 30, APART, 2 * APART, 30 + APART + 0.1);
  assert.deepEqual(placesOf(row, all(row)), [[0, 2, 3], [1], [4]]);
  assert.deepEqual(placesOf(row, all(row), Uint8Array.of(1, 0, 0, 0, 0)), [[1], [2, 3], [4]]);
});

/** What a picture shows, asked again and again: the last stays. */
type Looks = { seen: number; by: { what: number; share: number }[] }[];

/** The commands over a session with this scene open, their history, and the sessions saved in `files`. */
function view(scene: Scene = sceneOf(SITE, BONDS), looks: Looks = [{ seen: 0.994, by: [] }], files = new Map<string, string>()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), camera = new Camera();
  let marks = true;
  const open = () => {
    const named = nameObject(scene, "site");
    session.install(named, [], [{ name: "site", kind: "structure", scene: named, origin: { kind: "entry", entry: "site" } }]);
  };
  open();
  const drawnAtoms = (s: Scene) => build(s, session.style, session.drawRules).atoms;
  const changeStyle = (style: typeof DEFAULT_STYLE) => session.setStyle(style);
  const labels = registerLabelCommands(commands, { session }), measures = registerMeasureCommands(commands, { session });
  const history = new History({ parts: () => [measures],
    read: () => ({ style: session.style, look: session.look, modifiers: session.modifiers, rules: session.rules, labels: labels.labels, front: camera.front }),
    apply: (state) => {
      session.setRules(state.rules);
      session.setStyle(state.style);
      session.setLook(state.look);
      if (state.modifiers) session.setModifiers(state.modifiers);
      if (state.labels) labels.set(state.labels);
      camera.setFront(state.front);
    } });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  registerSelectionCommands(commands, { session, camera, changeStyle,
    addRule: (setting, text, mask) => session.addRule(setting, text, mask), removeRule: (k) => session.removeRule(k),
    resetRules: () => session.resetRules(), zoomTo: () => undefined, drawnAtoms, describeSetting: (setting) => setting.kind });
  registerSetCommands(commands, { session });
  registerViewCommands(commands, { session, changeStyle, changeLook: (look) => session.setLook(look), looks: ["studio", ...Object.keys(FIGURE_LOOKS)] });
  registerThicknessCommand(commands, { session, changeStyle });
  registerMarksCommand(commands, { marks: () => marks, setMarks: (on) => { marks = on; } });
  registerOrientCommand(commands, { session, camera, occluders: () => new Float32Array(0) });
  registerClipCommands(commands, { session, camera, drawnAtoms });
  const focus = registerFocusCommands(commands, { session, camera, drawnAtoms }), asked: { atoms: number[]; faint: number[] }[] = [];
  const ones = (mask: Uint8Array) => Array.from(mask.keys()).filter((i) => mask[i]);
  registerFigureView(commands, { session, labels: () => labels.labels.length, measures: () => measures.measures.length,
    ribbons: () => {
      const out = new Uint8Array(scene.header.residues);
      scene.residueIndex.forEach((r, i) => { if (CATEGORIES[scene.categories[i]] === "protein") out[r] = 1; });
      return out;
    },
    covered: (atoms, faint) => {
      asked.push({ atoms: ones(atoms), faint: ones(faint) });
      return looks[Math.min(asked.length, looks.length) - 1];
    } }, focus);
  const none = () => [];
  registerSessionCommands(commands, { session, focus, docking: () => null, scenes: none, baseline: () => undefined,
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none, clip: none },
    dispatch: (line) => ({ result: commands.dispatch(line, "console"), load: null }),
    save: async (name, text) => {
      files.set(name, text);
      return { saved: name };
    },
    read: async (name) => files.get(name) ?? null, list: async () => [...files.keys()] });
  commands.register({ name: "open", usage: "open", summary: "open", parse: () => null, run: () => {
    open();
    return "open";
  } });
  const told: string[] = [];
  commands.onDispatch((line, origin) => {
    if (origin === "focus") told.push(line);
  });
  /** Run the lines, each once the one before has ended; what the last one said. */
  const run = (...lines: string[]): string => {
    let said = "";
    for (const line of lines) {
      const result = commands.dispatch(line, "console");
      assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
      said = result.text;
    }
    return said;
  };
  const wait = async (line: string): Promise<void> => {
    const result = commands.dispatch(line, "console"), last = result?.ok && result.later ? await result.later : result;
    assert.ok(last?.ok, `${line}: ${JSON.stringify(last)}`);
  };
  /** What refuses a line: its message, nothing having been dispatched. */
  const refused = (line: string): string => {
    const before = told.length, result = commands.dispatch(line, "console");
    assert.ok(result && !result.ok, line);
    assert.equal(told.length, before, line);
    return result.message;
  };
  return { session, camera, run, wait, refused, told, files, asked, labels, measures, marks: () => marks, rules: () => session.rules.map(ruleSessionLine) };
}

/** The atoms drawn, the ribbon taking the place of those it replaces. */
function drawnIn(session: Session): number[] {
  const { atoms } = build(session.installed!, session.style, session.drawRules);
  return Array.from({ length: atoms.length / 4 }, (_, i) => i).filter((i) => atoms[i * 4 + 3] > 0);
}

/** The lines of `figure resn LIG` on the site, in a look. */
function linesOf(look: string): string[] {
  const { ribbon, subject, around, pale, hydrogen } = FIGURE_LOOKS[look], side = `(${SER}) and not name N C O`, paler = `(${ALA}) and not name N C O`;
  const halves = `((${ALA}) and name N CA) or ((${GLY}) and name CA C O)`;
  const all = `(resn LIG) or (${side}) or (${paler}) or ((${ALA}) and name N CA) or ((${GLY}) and name CA C O)`;
  const drawn = `(${all}) and not (elem H and within 1.3 of elem C)`, near = "(protein or nucleic) and byres within";
  return [`look ${look}`, "style cartoon", "hide all", "show cartoon, protein or nucleic", `color ${ribbon}, protein or nucleic, cartoon`,
    "opacity 25, protein or nucleic, cartoon", `opacity 45, ${near} 14 of (resn LIG), cartoon`, `opacity 65, ${near} 10 of (resn LIG), cartoon`,
    `opacity 80, ${near} 6 of (resn LIG), cartoon`, "show resn LIG", "draw licorice, resn LIG", `color ${subject}, (resn LIG) and elem C, atoms`,
    `show (${side}) or (${paler})`, `draw licorice, ((${side}) or (${paler}))`, `show ${halves}`, `draw licorice, (${ALA}) and name N CA`, `draw licorice, (${GLY}) and name CA C O`,
    `color ${around}, ((${side}) or ${halves}) and elem C, atoms`, `color ${hydrogen}, (${all}) and elem H, atoms`,
    "hide elem H and within 1.3 of elem C", `color ${pale}, (${paler}) and not name CA, atoms`,
    `distance resn LIG and chain A and resi 30 and name O1, ${SER} and name OG, short`,
    `distance resn LIG and chain A and resi 30 and name N1, ${GLY} and name O, short`, `distance resn LIG and chain A and resi 30 and name N1, ${ALA} and name N, short`,
    `label (${SER}) or (${GLY}) or (${ALA})`, "label size 36", "orient resn LIG", `zoom ${drawn}`, `clip ${drawn}`, "select resn LIG", "marks off",
    "opacity 95, chain A and resi 10-12, cartoon"];
}

test("its lines, in order, in each look, clear when none is said, and what they leave drawn", () => {
  for (const look of ["clear", "night", "warm"]) {
    const { run, told, session, labels, measures, marks, asked } = view();
    assert.equal(run(look === "clear" ? "figure resn LIG" : `figure resn LIG, ${look.toUpperCase()}`),
      "figure · 4 atoms · Ser 10 2.8, Gly 11 C=O 3.0, Ala 12 NH 3.3 Å · 99% seen");
    assert.deepEqual(told, linesOf(look));
    assert.deepEqual([session.look, labels.labels.length, measures.measures.length, marks()], [look, 3, 3, false]);
    assert.deepEqual([...session.selection!.mask].flatMap((v, i) => (v ? [i] : [])), [19, 20, 21, 22]);
    assert.deepEqual(drawnIn(session), [1, 4, 5, 7, 8, 9, 10, 11, 14, 19, 20, 21]);
    const drawn = { atoms: [1, 4, 5, 7, 8, 9, 10, 11, 14, 19, 20, 21, 22], faint: [] };
    assert.deepEqual(asked, [drawn, drawn]); // before the ribbon's last lines, and after them
  }
});

test("an amino acid there by its backbone alone has its side chain too, whole, paler; one there by both, of the colour of the rest", () => {
  // LIG 0-1; SER 2-8, its hydroxyl's hydrogen the last.
  const ser = (...at: Atom[]) => sceneOf([["LIG", 1, "ligand", ["N1", "N", 0, 0], ["N2", "N", 20, 0]],
    ["SER", 2, "protein", ["N", "N", 0, 6], ["CA", "C", 0, 5], ["C", "C", 0, 4], ["O", "O", 0, 3], ["CB", "C", 1.5, 5], ...at]],
    [[2, 3], [3, 4], [4, 5], [3, 6], [6, 7], [7, 8]]);
  const { pale, around, hydrogen } = FIGURE_LOOKS.clear, SER2 = "resn SER and chain A and resi 2", paler = `(${SER2}) and not name N C O`;
  const alone = view(ser(["OG", "O", 2.5, 5], ["HG", "H", 3.4, 5]));
  assert.match(alone.run("figure resn LIG"), /· Ser 2 C=O 3\.0 Å/);
  assert.ok(alone.told.includes(`color ${around}, ((${SER2}) and name CA C O) and elem C, atoms`), alone.told.join("\n"));
  assert.deepEqual(drawnIn(alone.session), [0, 1, 3, 4, 5, 6, 7, 8]);
  // Of one colour, its hydrogen too: that line is after theirs.
  const [last, before] = [`color ${pale}, `, `color ${hydrogen}, `].map((start) => alone.told.findIndex((line) => line.startsWith(start)));
  assert.ok(last > before && before > 0, alone.told.join("\n"));
  assert.equal(alone.told[last], `color ${pale}, (${paler}) and not name CA, atoms`);
  const both = view(ser(["OG", "O", 20, 3.2], ["HG", "H", 20, 4]));
  assert.match(both.run("figure resn LIG"), /· Ser 2 C=O 3\.0 side chain 3\.2 Å/);
  assert.ok(!both.told.some((line) => line.includes(pale)), both.told.join("\n"));
  assert.deepEqual(drawnIn(both.session), [0, 1, 3, 4, 5, 6, 7, 8]);
  // A glycine has none, its hydrogens apart; and what a person coloured or drew of one stays.
  const gly = view(sceneOf([["LIG", 1, "ligand", ["N1", "N", 0, 0]], ["GLY", 2, "protein", ["N", "N", 0, 6], ["CA", "C", 0, 5], ["C", "C", 0, 4], ["O", "O", 0, 3],
    ["HA2", "H", 1, 5]]], [[1, 2], [2, 3], [3, 4], [2, 5]]));
  gly.run("figure resn LIG");
  assert.ok(!gly.told.some((line) => line.includes(pale)), gly.told.join("\n"));
  assert.deepEqual(drawnIn(gly.session), [0, 2, 3, 4]);
  const person = view(ser(["OG", "O", 2.5, 5], ["HG", "H", 3.4, 5]));
  person.run("color #20b020, resn SER and name CB", "draw spacefill, resn SER and name OG", "figure resn LIG");
  assert.ok(person.told.includes(`color ${pale}, (${paler}) and not name CA and not ((resn SER and name CB)), atoms`), person.told.join("\n"));
  assert.ok(person.told.includes(`draw licorice, (${paler}) and not ((resn SER and name OG))`), person.told.join("\n"));
});

test("CHARMM's oxygens of a chain's end are of the backbone: said, drawn with their carbon, and never as a side chain", () => {
  // LIG 0; the residue 1-6: N, CA, C, OT1, OT2 and, but for a glycine, CB.
  const end = (name: string, y: number, ...side: Atom[]) => view(sceneOf([["LIG", 1, "ligand", ["N1", "N", 0, 0]],
    [name, 2, "protein", ["N", "N", 0, y + 3], ["CA", "C", 0, y + 2], ["C", "C", 0, y + 1], ["OT1", "O", 0, y], ["OT2", "O", 1.2, y + 1.4], ...side]],
  [[1, 2], [2, 3], [3, 4], [3, 5], ...side.map((_, k): Pair => [k > 0 ? 5 + k : 2, 6 + k])]));
  const { pale, around } = FIGURE_LOOKS.clear, ALA2 = "resn ALA and chain A and resi 2", paler = `(${ALA2}) and not name N C OT1 OT2`;
  const ala = end("ALA", 3, ["CB", "C", 1.5, 5]);
  assert.match(ala.run("figure resn LIG"), /· Ala 2 C=O 3\.0 Å/);
  for (const line of [`draw licorice, (${ALA2}) and name CA C`, `draw licorice, (${ALA2}) and name OT1 OT2`, `color ${pale}, (${paler}) and not name CA, atoms`,
    `color ${around}, ((${ALA2}) and name CA C OT1 OT2) and elem C, atoms`]) assert.ok(ala.told.includes(line), `${line}\n${ala.told.join("\n")}`);
  assert.deepEqual(drawnIn(ala.session), [0, 2, 3, 4, 5, 6]);
  const gly = end("GLY", 3);
  gly.run("figure resn LIG");
  assert.ok(!gly.told.some((line) => line.includes(pale)), gly.told.join("\n"));
  assert.deepEqual(drawnIn(gly.session), [0, 2, 3, 4, 5]);
  // There by its side chain alone, its backbone is the ribbon's.
  const ser = end("SER", 10, ["CB", "C", 0, 4.4], ["OG", "O", 0, 3]);
  assert.match(ser.run("figure resn LIG"), /· Ser 2 3\.0 Å/);
  assert.deepEqual(drawnIn(ser.session), [0, 2, 6, 7]);
});

test("the ribbon replaces no atom of what the figure is of, nor of a nucleotide around, nor of a glycine there by both its halves", () => {
  // A residue of the protein, whole: its backbone is named by a line of its own, but for what a person drew there.
  const spine = "draw licorice, (resn GLY) and protein and name N C O", gly = view();
  assert.match(gly.run("figure resn GLY"), /^figure · 4 atoms · LIG 30 3\.0 Å/);
  assert.ok(gly.told.includes(spine), gly.told.join("\n"));
  assert.deepEqual(drawnIn(gly.session), [6, 7, 8, 9, 19, 20, 21]);
  const person = view();
  person.run("draw spacefill, resn GLY and name O", "figure resn GLY");
  assert.ok(person.told.includes(`${spine} and not ((resn GLY and name O))`), person.told.join("\n"));
  // A nucleotide there by its base, in the names of now and in those of old files, which no words name alone.
  for (const [prime, line] of [["'", "draw licorice, (resn DA and chain A and resi 2) and nucleic and name P O5' C5'"], ["*", "draw licorice, index 1-3"]]) {
    const { run, told, session } = view(sceneOf([["LIG", 1, "ligand", ["O", "O", 0, 0]], ["DA", 2, "nucleic", ["P", "P", 9, 0], [`O5${prime}`, "O", 8, 0],
      [`C5${prime}`, "C", 7, 0], [`C4${prime}`, "C", 6, 0], ["C5", "C", 4.2, 0], ["N6", "N", 3, 0]]]));
    assert.match(run("figure resn LIG"), /· A2 3\.0 Å/);
    assert.ok(told.includes(line), told.join("\n"));
    assert.deepEqual(drawnIn(session), [0, 1, 2, 3, 4, 5, 6]);
  }
  const held = view(sceneOf([["LIG", 1, "ligand", ["FE", "Fe", 0, 0]],
    ["GLY", 2, "protein", ["N", "N", 0, 2], ["CA", "C", 1.4, 2], ["C", "C", 2, 1.2], ["O", "O", 2, 0]]], [[1, 2], [2, 3], [3, 4]], [[0, 1], [0, 4]]));
  held.run("figure resn LIG");
  assert.deepEqual(drawnIn(held.session), [0, 1, 2, 3, 4]);
});

test("an amino acid is one by its name and its backbone, in a ligand too: the half bonded and its side chain; a link of another name is whole", () => {
  const link = (name: string, category: string): Residue => [name, 2, category, ["N", "N", 0, 7], ["CA", "C", 0, 6], ["C", "C", 0, 4.5], ["O", "O", 0, 3], ["CB", "C", 1.5, 6]];
  const bonds: Pair[] = [[1, 2], [2, 3], [3, 4], [2, 5]], lig: Residue = ["LIG", 1, "ligand", ["O1", "O", 0, 0]];
  const said = (name: string) => `(resn ${name} and chain A and resi 2)`;
  for (const [name, category] of [["LEU", "ligand"], ["LEU", "protein"], ["NHIE", "ligand"]]) {
    const { run, told, session } = view(sceneOf([lig, link(name, category)], bonds));
    run("figure resn LIG");
    assert.ok(told.includes(`draw licorice, ${said(name)} and name CA C O`), told.join("\n"));
    assert.deepEqual(drawnIn(session), [0, 2, 3, 4, 5]);
  }
  for (const category of ["ligand", "protein"]) {
    const { run, told, session } = view(sceneOf([lig, link("KCX", category)], bonds));
    run("figure resn LIG");
    assert.equal(told.includes(`draw licorice, ${said("KCX")} and protein and name N C O`), category === "protein");
    assert.deepEqual(drawnIn(session), [0, 1, 2, 3, 4, 5]);
  }
  // Bonded, as Leu 4 of 6LU7's inhibitor is.
  const bonded = view(sceneOf([["LIG", 1, "ligand", ["C1", "C", 0, 3.2]], link("LEU", "ligand")], [...bonds, [0, 3]]));
  assert.match(bonded.run("figure resn LIG"), /· bonded to Leu 2 ·/);
  assert.deepEqual(drawnIn(bonded.session), [0, 2, 3, 4, 5]);
});

test("the hydrogens on carbon count for no frame, no plane, nor the side of all that is drawn", () => {
  const views = (told: readonly string[]) => told.filter((line) => /^(orient|zoom|clip|select) /.test(line));
  const metal = view(sceneOf([["LIG", 1, "ligand", ["FE", "Fe", 0, 0], ["C1", "C", 3, 0], ["HC", "H", 4, 0]]], [[1, 2]], [[0, 1]]));
  metal.run("figure resn LIG");
  const drawn = "(resn LIG) and not (elem H and within 1.3 of elem C)";
  assert.deepEqual(views(metal.told), [`orient ${drawn}`, `zoom ${drawn}`, `clip ${drawn}`, "select resn LIG"]);
  // One on a nitrogen as near to a carbon: those hidden are said by their places.
  const near = view(sceneOf([["LIG", 1, "ligand", ["C1", "C", 0, 0], ["N1", "N", 1.4, 0], ["HN", "H", 1, 0.7], ["HC", "H", -1, 0]]], [[0, 1], [1, 2], [0, 3]]));
  near.run("figure resn LIG");
  assert.deepEqual(views(near.told), ["orient resn LIG", "zoom (resn LIG) and not (index 3)", "clip (resn LIG) and not (index 3)", "select resn LIG"]);
  // Without any, and of nothing else, the lines are of all.
  for (const text of ["resn LIG and elem C", "name HC"]) {
    const { run, told } = view(sceneOf([["LIG", 1, "ligand", ["C1", "C", 0, 0], ["HC", "H", -1, 0]]], [[0, 1]]));
    run(`figure ${text}`);
    assert.deepEqual(views(told), ["orient", "zoom", "clip", "select"].map((word) => `${word} ${text}`));
  }
});

test("the answer says the chains when the labels do, a metal's too; what the figure is of does not count", () => {
  const his: Residue = ["HIS", 2, "protein", ["NE2", "N", 4, 0]], iron: Residue = ["FE", 9, "ion", ["FE", "Fe", 2, 0]], lig: Residue = ["LIG", 1, "ligand", ["O1", "O", 0, 0]];
  const held = (...chains: string[]) => view(sceneOf([lig, iron, his], [], [[0, 1], [1, 2]], chains)).run("figure resn LIG");
  assert.equal(held("A", "B", "A"), "figure · 1 atom · no polar contacts · Fe (B) held by His 2 (A) · 99% seen");
  assert.equal(held("B", "A", "A"), "figure · 1 atom · no polar contacts · Fe held by His 2 · 99% seen");
  const alone = view(sceneOf([["LIG", 1, "ligand", ["FE", "Fe", 0, 0], ["N1", "N", 2, 0]], ["HIS", 2, "protein", ["NE2", "N", 0, 2]]], [], [[0, 1], [0, 2]], ["B", "A"]));
  assert.match(alone.run("figure elem Fe"), /Fe held by LIG 1, His 2 ·/);
});

test("the size of the labels is given without a neighbour to label too: the measures of after have it", () => {
  const { run, told, session } = view(sceneOf([["LIG", 1, "ligand", ["C1", "C", 0, 0], ["O1", "O", 1.4, 0]]], [[0, 1]]));
  run("figure resn LIG");
  assert.deepEqual(told.filter((line) => line.startsWith("label")), ["label size 36"]);
  assert.equal(session.modifiers.labels, 36);
});

test("with the hydrogens off, those of the figure on no carbon are shown by a line of their own", () => {
  const scene = sceneOf([["LIG", 1, "ligand", ["C1", "C", 0, 0], ["O1", "O", 1.4, 0], ["HO", "H", 1.8, 0.9], ["HC", "H", -1, 0]]], [[0, 1], [1, 2], [0, 3]]);
  const show = "show (resn LIG) and elem H";
  for (const off of [true, false]) {
    const { run, told, session } = view(scene);
    run(`hydrogens ${off ? "off" : "on"}`, "figure resn LIG");
    assert.equal(told.includes(show), off);
    assert.deepEqual(drawnIn(session), [0, 1, 2]);
  }
});

test("a metal and the waters it holds are balls, and what is drawn is looked at whole; bonded and held are told", () => {
  const scene = sceneOf([["HIS", 2, "protein", ["N", "N", 0, 6], ["CA", "C", 0, 5], ["C", "C", 1, 6], ["NE2", "N", 0, 2]], ["CYS", 3, "protein", ["SG", "S", -5, 0]],
    ["WAT", 4, "water", ["O", "O", 2, 0]], ["LIG", 1, "ligand", ["FE", "Fe", 0, 0], ["C1", "C", -3.2, 0]]], [[4, 7]], [[6, 3], [6, 5]], ["A", "A", "A", "B"]);
  const { run, told } = view(scene), water = "resn WAT and chain A and resi 4", all = `(resn LIG) or (resn CYS and chain A and resi 3) or ((resn HIS and chain A and resi 2) and not name N C O) or (${water})`;
  assert.equal(run("figure resn LIG"), "figure · 2 atoms · no polar contacts · Fe held by His 2, water · bonded to Cys 3 · 99% seen");
  assert.ok(told.includes(`draw ballstick, (((resn LIG) and (elem Fe)) or (${water}))`), told.join("\n"));
  assert.ok(told.includes(`orient ${all}`), told.join("\n"));
  assert.ok(told.includes("label (resn HIS and chain A and resi 2) or (resn CYS and chain A and resi 3)"));
  assert.ok(!told.some((line) => /elem H\b|^distance/.test(line)));
});

test("under 93 % seen, the ribbon of what covers is taken as faint, looked at three times at most; what is seen is counted after the last lines", () => {
  const by = (what: number) => [{ what, share: 0.2 }], line = (text: string) => `opacity 12, ${text}, cartoon`;
  // SER, there, covers once LEU is faint: it is less solid than the other two.
  const once = view(undefined, [{ seen: 0.92, by: by(3) }, { seen: 0.93, by: by(0) }, { seen: 0.91, by: [] }]);
  assert.match(once.run("figure resn LIG"), /· 91% seen$/);
  assert.deepEqual(once.told.slice(-4), ["marks off", line("chain A and resi 40"), "opacity 40, chain A and resi 10, cartoon", "opacity 95, chain A and resi 11-12, cartoon"]);
  assert.deepEqual(once.asked.map(({ faint }) => faint), [[], [1, 2, 3], []]);
  const never = view(sceneOf([...Array.from({ length: 30 }, (_, k): Residue => ["GLY", k + 1, "protein", ["CA", "C", 20 + k * 4, 0]]), SITE[5]]),
    [{ seen: 0.5, by: by(2) }, { seen: 0.5, by: by(10) }, { seen: 0.5, by: by(20) }, { seen: 0.5, by: by(27) }]);
  assert.match(never.run("figure resn LIG"), /· 50% seen$/);
  assert.equal(never.told.at(-1), line("chain A and resi 1-5 9-13 19-23"));
  assert.equal(never.told.filter((said) => said.startsWith("opacity 12,")).length, 1);
  assert.deepEqual(never.asked.map(({ faint }) => faint.length), [0, 5, 10, 15, 0]);
});

test("copies: the first place, in the scene's order, and its words; two residues together are one", () => {
  const copy = (number: number, x: number): Residue => ["LIG", number, "ligand", ["C1", "C", x, 0], ["O1", "O", x, 1.2]];
  const { run, told, session } = view(sceneOf([copy(1, 0), copy(2, 20), copy(3, 40)]));
  assert.equal(run("figure resn LIG"), "figure · the first of 3: resn LIG and chain A and resi 1 · 2 atoms · no polar contacts · 99% seen");
  assert.ok(told.includes("draw licorice, resn LIG and chain A and resi 1") && told.includes("select resn LIG and chain A and resi 1"));
  assert.deepEqual([...session.selection!.mask], [1, 1, 0, 0, 0, 0]);
  assert.match(run("figure resn LIG and elem C"), /first of 3: \(resn LIG and elem C\) and \(resn LIG and chain A and resi 1\) · 1 atom ·/);
  assert.equal(view(sceneOf([copy(1, 0), copy(2, 5)])).run("figure resn LIG"), "figure · 4 atoms · no polar contacts · 99% seen");
});

test("the labels and the measures there were go, by lines sent only when there are some; a second figure takes the first's place", () => {
  const { run, told, rules, labels, measures } = view();
  run("label resn LEU", "distance resn LEU, resn LIG", "figure resn LIG");
  assert.deepEqual(told.slice(0, 3), ["label off", "measures off", "look clear"]);
  const first = rules();
  told.length = 0;
  run("figure resn LIG");
  assert.deepEqual([rules(), labels.labels.length, measures.measures.length], [first, 3, 3]);
  assert.ok(told[0].startsWith("remove ") && told.includes("label off") && told.includes("measures off"));
});

test("what a person coloured and drew on those very atoms stays; what was said of more gives way", () => {
  const { run, told, rules } = view(), carbons = "resn SER and elem C", oxygen = "resn LIG and name O1";
  run("color #f0f0f0, protein", `color #20b020, ${carbons}`, `draw spacefill, ${oxygen}`, "figure resn LIG");
  assert.ok(told.includes(`draw licorice, (resn LIG) and not ((${oxygen}))`), told.join("\n"));
  assert.ok(told.some((line) => line.startsWith(`color ${FIGURE_LOOKS.clear.around}, `) && line.includes(`and not ((${carbons}))`)), told.join("\n"));
  assert.ok(!told.some((line) => line.includes("not ((protein))")));
  assert.deepEqual(rules().slice(0, 3), ["color #f0f0f0, protein", `color #20b020, ${carbons}`, `draw spacefill, ${oxygen}`]);
  assert.match(run("focus off"), /^focus · off · \d+ rules removed$/);
  assert.equal(rules().length, 3);
});

test("one undo gives back the rules, the labels, the measures and the look; redo, the figure", () => {
  const { run, rules, session, labels, measures } = view();
  run("draw licorice, resn LEU", "label resn LEU", "distance resn LEU, resn LIG");
  const now = () => [rules(), session.look, session.modifiers, session.style, labels.labels.map(({ text }) => text), measures.measures.length];
  const before = now();
  run("figure resn LIG, night");
  const after = now();
  assert.match(run("undo"), /figure resn LIG, night/);
  assert.deepEqual(now(), before);
  run("redo");
  assert.deepEqual(now(), after);
});

test("focus after it starts afresh, and it after focus; in a session opened too, which knows its rules", async () => {
  const alone = view();
  alone.run("focus resn LIG");
  const { run, rules } = view();
  run("figure resn LIG", "focus resn LIG");
  assert.deepEqual(rules(), alone.rules());
  const figure = view();
  figure.run("figure resn LIG");
  run("figure resn LIG");
  assert.deepEqual(rules(), figure.rules());

  await figure.wait("session save fig");
  const text = figure.files.get("fig")!;
  assert.match(text, /^# focus: rules 1 2 3 /m);
  const opened = view(undefined, undefined, figure.files);
  await opened.wait("session open fig");
  assert.deepEqual(opened.rules(), figure.rules());
  opened.run("focus resn LIG");
  assert.deepEqual(opened.rules(), alone.rules());
  opened.run("focus off");
  assert.deepEqual(opened.rules(), []);
});

test("focus starts afresh after a figure of a ligand alone, once its receptor is added, in a session opened too", async () => {
  const ligand = () => sceneOf([["LIG", 30, "ligand", ["C1", "C", 0, 0], ["O1", "O", 1.4, 0]]], [[0, 1]]);
  const receptor = () => ({ name: "rec", kind: "structure" as const, scene: nameObject(sceneOf(SITE.slice(0, 4), BONDS.slice(0, 13)), "rec") });
  const said = "color #20b020, resn LIG and elem C", first = view(ligand());
  first.run(said, "figure ligand");
  await first.wait("session save fig");
  assert.match(first.files.get("fig")!, /^# focus: rules 2 3 4\n# figure: rules 2 3 4$/m);
  const opened = view(ligand(), undefined, first.files);
  await opened.wait("session open fig");
  for (const { session, run, rules } of [first, opened]) {
    session.add(receptor());
    run("focus selected");
    assert.ok(!rules().includes("hide all"), rules().join("\n"));
    assert.ok(rules().some((line) => line.startsWith("draw licorice, byres within 5 of (")), rules().join("\n"));
    assert.equal(rules()[0], said);
    // It is focus's own from here: again on the same atoms, its rules stay where they are.
    const { rules: own } = session;
    run("focus selected");
    assert.deepEqual([...session.rules], [...own]);
  }
});

test("it is refused as focus refuses, with nothing done, and for a word that is no look, naming the three", () => {
  const { refused, run, session } = view();
  assert.match(refused("figure"), /needs a selection/);
  assert.match(refused("figure , night"), /needs a selection/);
  assert.match(refused("figure resn XYZ"), /selects no atoms/);
  assert.match(refused("figure selected"), /there is no selection/);
  for (const line of ["figure resn LIG, sepia", "figure resn LIG,", "figure resn LIG, night, warm"]) assert.match(refused(line), /clear, night or warm/);
  run("define lig = resn LIG");
  assert.match(refused("figure name O1 lig"), /lig/);
  const many = view(sceneOf([["LIG", 1, "ligand", ...Array.from({ length: 301 }, (_, k): [string, string, number, number] => ["C", "C", k, 0])]]));
  assert.match(many.refused("figure resn LIG"), /figure is for a ligand or a few residues: resn LIG selects 301 atoms \(at most 300\)/);
  assert.equal(session.rules.length, 0);
});
