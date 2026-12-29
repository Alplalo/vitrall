// How a session's file reads its residues' numbers (session/old_numbers.ts): the line translated, word by word; then the
// sessions saved before insertion codes were read, whose `resi 221` took 221 and 221A, opened through the view's own
// commands: every line runs, on the atoms it had, and the view saved again opens the same.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ownersIn } from "../src/core/layout.ts";
import { nameObject } from "../src/core/objects.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { Commands } from "../src/session/commands.ts";
import { registerLabelCommands } from "../src/session/label_commands.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import { holderNames } from "../src/session/moving.ts";
import { registerObjectCommands } from "../src/session/object_commands.ts";
import { letteredNumbers, LETTERS_READ, lettersTaken, readsLetters } from "../src/session/old_numbers.ts";
import type { Origin } from "../src/session/origin.ts";
import { registerSceneCommands } from "../src/session/scene_commands.ts";
import { chosen, registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands, sessionLines } from "../src/session/session_commands.ts";
import { registerThicknessCommand, registerViewCommands } from "../src/session/view_commands.ts";

// ---- the line -------------------------------------------------------------------------------------------------------

/** Each line translated where 221, 184 and -5 have letters, beside what it must be; the same when nothing is given. */
function translated(cases: readonly (readonly [line: string, to?: string])[]) {
  for (const [line, to = line] of cases) assert.equal(lettersTaken(line, new Set([221, 184, -5])), to);
}

test("each number alone after resi that has letters is written as its range, and no other", () => {
  translated([
    ["select resi 221", "select resi 221-221"],
    ["select resi 57 221 184-190 184 221A 222", "select resi 57 221-221 184-190 184-184 221A 222"],
    ["select resi -5 5", "select resi -5--5 5"],
    ["select not resi 221", "select not resi 221-221"],
    ["select byres (within 5 of (resi 221)) and not(resi 184 or resi 57)",
      "select byres (within 5 of (resi 221-221)) and not(resi 184-184 or resi 57)"],
    ["select chain A and resn ALA and resi 221 and name CA", "select chain A and resn ALA and resi 221-221 and name CA"],
    ["  SELECT  RESI 221   OR Resi 184  ", "  SELECT  RESI 221-221   OR Resi 184-184  "],
    ["select resi 57 222"], ["select resi 221-221"], ["select resi 180-230"], ["select protein"], ["select"], [""],
  ]);
  assert.equal(lettersTaken("select resi 221", new Set()), "select resi 221");
});

test("the values of the other fields stay, whatever they are", () => {
  translated([["select index 221 and chain 221 or resn 221"], ["select name resi 221"], ["select object resi 221"],
    ["select chain resi 221 and resi 221", "select chain resi 221 and resi 221-221"]]);
});

test("every command that takes a selection, with its commas and its '='", () => {
  for (const word of ["show", "hide", "zoom", "orient", "focus", "label", "surface", "clip", "interactions", "overlaps",
    "align", "center", "rmsd", "near", "list"]) translated([[`${word} resi 221`, `${word} resi 221-221`]]);
  translated([
    ["hide cartoon, resi 221", "hide cartoon, resi 221-221"],
    ["color #e0473c, resi 221, cartoon", "color #e0473c, resi 221-221, cartoon"],
    ["color chain,resi 221,atoms", "color chain,resi 221-221,atoms"],
    ["draw spacefill, resi 221", "draw spacefill, resi 221-221"],
    ["opacity 40, resi 221, surface", "opacity 40, resi 221-221, surface"],
    ["distance resi 221 and name CA, resi 184", "distance resi 221-221 and name CA, resi 184-184"],
    ["angle resi 221,resi 57,resi 184", "angle resi 221-221,resi 57,resi 184-184"],
    ["bond partial resi 221, index 184", "bond partial resi 221-221, index 184"],
    ["unbond index 221, resi 184", "unbond index 221, resi 184-184"],
    ["define site=resi 221", "define site=resi 221-221"],
    ["define site = resi 221", "define site = resi 221-221"],
    ["object w = resi 221, move", "object w = resi 221-221, move"],
    ["object chain = resi 221", "object chain = resi 221-221"],
    ["rule last = color red, resi 221", "rule last = color red, resi 221-221"],
    ["superpose tryp and resi 221 on chain 221 and resi 184, core, A=B",
      "superpose tryp and resi 221-221 on chain 221 and resi 184-184, core, A=B"],
    ["superpose chain A on resi 221", "superpose chain A on resi 221-221"],
  ]);
});

test("a command whose words are no selection stays as it is", () => {
  translated([["plate Fig. 1 · resi 221 and resi 184"], ["plate resi 221"], ["object resi off"], ["object w off"],
    ["rule 221 to 184"], ["place resi 221 0 0 0 0 0 1"], ["open resi 221"], ["add tryp as resi 221"], ["close resi 221"],
    ["surface color potential 8"], ["interactions partners off"], ["clip 5.25"], ["frame 221"], ["# select resi 221"],
    ["nonsense resi 221"]]);
});

test("the numbers with letters are the scene's; a file says that it reads them on its first line", () => {
  assert.deepEqual([...letteredNumbers(LIBRARY.tryp())], [221]);
  for (const none of [LIBRARY.plain(), null, undefined]) assert.equal(letteredNumbers(none).size, 0);
  assert.equal(LETTERS_READ, "# resi N: the residue without a letter");
  assert.equal(readsLetters([LETTERS_READ, "open tryp"]), true);
  assert.equal(readsLetters(["", "  ", `  ${LETTERS_READ} `, "open tryp"]), true);
  for (const lines of [[], [""], ["open tryp"], ["# mine", LETTERS_READ], ["open tryp", LETTERS_READ]]) {
    assert.equal(readsLetters(lines), false);
  }
});

// ---- the sessions ---------------------------------------------------------------------------------------------------

/** HIS 57, ALA 221A, GLN 221 and LYS 222 of chain A, as trypsin's: three atoms each (N, CA, C), 1.5 Å apart along x. */
function residues(name: string, insertions?: Uint8Array): Scene {
  const n = 12;
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: 4,
      bounds: [[0, 0, 0], [16.5, 0, 0]], box: null, categories: ["protein"],
      names: { atoms: ["N", "CA", "C"], residues: ["HIS", "ALA", "GLN", "LYS"], chains: ["A"] }, arrays: {} },
    positions: Float32Array.from({ length: n * 3 }, (_, k) => (k % 3 === 0 ? 1.5 * (k / 3) : 0)),
    elements: Uint8Array.from({ length: n }, (_, i) => (i % 3 === 0 ? 7 : 6)), radii: new Float32Array(n).fill(1.7),
    categories: new Uint8Array(n), residueIndex: Uint32Array.from({ length: n }, (_, i) => Math.floor(i / 3)),
    bonds: new Uint32Array(0), atomNames: Uint16Array.from({ length: n }, (_, i) => i % 3),
    residueNames: Uint16Array.from([0, 1, 2, 3]), residueChains: new Uint16Array(4),
    residueNumbers: Int32Array.from([57, 221, 221, 222]), ...(insertions ? { insertions } : {}),
  }, name);
}

/** The library: trypsin, and one of the same numbers whose file has no letters. */
const LIBRARY = { tryp: () => residues("tryp", Uint8Array.from([0, 65, 0, 0])), plain: () => residues("plain") };
const SCENES = Object.keys(LIBRARY);

/** A view of a real Session with the commands these sessions' lines run, its sessions in `files`. */
function view(files: Map<string, string>) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), none = () => undefined;
  session.followLibrary(() => SCENES);
  const part = (name: string, as = name) => ({ name: as, kind: "structure",
    scene: nameObject(LIBRARY[name as keyof typeof LIBRARY](), as), origin: { kind: "entry", entry: name } as Origin });
  registerSelectionCommands(commands, { session, addRule: (s, text, mask) => session.addRule(s, text, mask),
    removeRule: (k) => session.removeRule(k), resetRules: () => session.resetRules(), zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerSetCommands(commands, { session });
  const changeStyle = (style: typeof DEFAULT_STYLE) => session.setStyle(style);
  registerViewCommands(commands, { session, changeStyle, changeLook: (name) => session.setLook(name), looks: ["studio"] });
  registerThicknessCommand(commands, { session, changeStyle });
  registerSceneCommands(commands, { scenes: SCENES, error: none, get objects() { return session.objects; },
    open: (name, as) => {
      const p = part(name, as);
      session.install(p.scene, [], [p]);
    },
    playback: { trajectory: null, seekTo: () => Promise.resolve(null), step: none, setPlaying: none },
    poses: { browser: null, order: "file", start: none, add: () => Promise.reject(new Error("none")) },
    orbitals: () => null, chooseOrbital: none, chooseIso: none });
  registerObjectCommands(commands, { scenes: SCENES.map((name) => ({ name, kind: "structure" })),
    get objects() { return session.objects; }, add: (name, as) => session.add(part(name, as)),
    close: (name) => session.remove(name), rename: (name, to) => session.rename(name, to),
    setVisible: (name, visible) => session.setVisible(name, visible), frame: () => null, pose: () => null,
    choose: (selection) => chosen({ session }, selection), context: () => [],
    copy: async (name, mask, made) => session.copy(name, mask, made),
    holders: (mask, on) => holderNames(session.objects, ownersIn(on, session.objects), mask),
    move: async (name, pick) => {
      const { mask, made } = pick();
      return session.move(name, mask, made);
    } });
  const labels = registerLabelCommands(commands, { session }), measures = registerMeasureCommands(commands, { session });
  const nothing = () => [];
  const host = { session, docking: () => null, scenes: () => SCENES, lines: { interactions: nothing, surface: nothing,
    labels: () => labels.sessionLines(), measures: () => measures.sessionLines(), fit: nothing, box: nothing, view: nothing,
    clip: nothing } };
  registerSessionCommands(commands, { ...host, baseline: none,
    dispatch: (line) => ({ result: commands.dispatch(line, "console"), load: null }),
    save: async (name, text) => {
      files.set(name, text);
      return { saved: `/inbox/${name}.vitrall` };
    },
    read: async (name) => files.get(name) ?? null, list: async () => [...files.keys()] });
  /** Run a line: what it comes to. */
  const run = async (line: string) => {
    const result = commands.dispatch(line, "console");
    return result?.ok && result.later ? result.later : result;
  };
  const on = (mask: Uint8Array) => [...mask.keys()].filter((i) => mask[i]);
  /** The atoms each thing has, by index on the scene installed, and the objects' own. */
  const kept = () => ({
    objects: session.objects.map(({ name, scene }) => [name, scene.header.atoms, [...scene.positions]]),
    rules: session.rules.map((rule) => on(rule.mask)), sets: session.sets.map((set) => [set.name, on(set.mask)]),
    selection: session.selection && on(session.selection.mask), labels: labels.labels.map((l) => [l.anchor, l.text]),
    measures: measures.measures.map((m) => [m.masks.map(on), m.value]),
  });
  return { session, run, kept, lines: () => sessionLines(host) };
}

/** A file of these lines opened, which must run them all; then the view saved, and opened again in another: the same. */
async function opened(...lines: string[]) {
  const files = new Map([["old", `${lines.join("\n")}\n`]]), first = view(files);
  const count = lines.filter((line) => !line.startsWith("#")).length;
  assert.deepEqual(await first.run("session open old"), { ok: true, text: `session open · old · ${count} lines` });
  assert.equal((await first.run("session save new"))?.ok, true);
  const text = files.get("new")!, second = view(files);
  assert.deepEqual(text, `${[LETTERS_READ, ...first.lines()].join("\n")}\n`);
  const said = await second.run("session open new");
  assert.deepEqual(said, { ok: true, text: `session open · new · ${first.lines().length} lines` });
  assert.deepEqual([second.kept(), second.lines()], [first.kept(), first.lines()]);
  return { ...first.kept(), session: first.session, text };
}

/** The text a click on ALA 221A gave. */
const ALA = "chain A and resn ALA and resi 221";

test("a measure, a set, a rule and the selection of 221A have the atoms they had", async () => {
  const { measures, sets, rules, selection, text } = await opened("open tryp", `color #e0473c, ${ALA}`, "hide resi 221",
    `define site = ${ALA}`, `distance ${ALA} and name CA, resi 57 and name CA`, `select ${ALA}`);
  assert.deepEqual(measures, [[[[4], [1]], 4.5]]);
  assert.deepEqual([sets, rules, selection], [[["site", [3, 4, 5]]], [[3, 4, 5], [3, 4, 5, 6, 7, 8]], [3, 4, 5]]);
  // What is kept, and saved, is the translated text.
  for (const line of [`define site = ${ALA}-221`, "hide resi 221-221", `select ${ALA}-221`]) {
    assert.ok(text.split("\n").includes(line), `${line}:\n${text}`);
  }
});

test("a copy of both has both, and each index after it is the atom it was", async () => {
  const { objects, labels, measures, text } = await opened("open tryp", "object w = resi 221", "label index 12",
    "distance index 13, resi 57 and name CA", "distance index 16, resi 57 and name CA");
  assert.deepEqual(objects.map(([name, atoms]) => [name, atoms]), [["tryp", 12], ["w", 6]]);
  assert.deepEqual(labels, [[13, "Ala 221A"]]); // at its CA
  assert.deepEqual(measures, [[[[13], [1]], 4.5], [[[16], [1]], 9]]);
  assert.ok(text.includes("\nobject w = resi 221-221\n"), text);
});

test("a move of all but 221A leaves it, and the lines after it run", async () => {
  const { objects, selection, sets } = await opened("open tryp", `object rest = not (${ALA}), move`,
    "define gln = object rest and resi 221", "select resi 57");
  assert.deepEqual(objects.map(([name, atoms]) => [name, atoms]), [["tryp", 3], ["rest", 9]]);
  assert.deepEqual([sets, selection], [[["gln", [6, 7, 8]]], [0, 1, 2]]);
});

test("a file that says it reads the letters is run as written, any other, by hand too, translated", async () => {
  const taken = async (...lines: string[]) => (await opened(...lines)).selection;
  assert.deepEqual(await taken(LETTERS_READ, "open tryp", "select resi 221"), [6, 7, 8]);
  assert.deepEqual(await taken("open tryp", "select resi 221"), [3, 4, 5, 6, 7, 8]);
  assert.deepEqual(await taken("# mine", LETTERS_READ, "open tryp", "select resi 221"), [3, 4, 5, 6, 7, 8]);
  assert.deepEqual(await taken("open tryp", "select resi 221A"), [3, 4, 5]);
});

test("each line is read on the scene installed as it is about to run", async () => {
  const { session } = await opened("open plain", "define before = resi 221", "add tryp", "define both = resi 221",
    "close tryp", "select resi 221");
  assert.deepEqual(session.sets.map((set) => set.text), ["resi 221", "resi 221-221"]);
  assert.equal(session.selection?.text, "resi 221");
});

test("a line refused stops the session there, whatever it names", async () => {
  const stopped = async (message: string, ...lines: string[]) => {
    const { run, session } = view(new Map([["old", lines.join("\n")]]));
    assert.deepEqual(await run("session open old"), { ok: false, position: 0, message: `session open · old · ${message}` });
    assert.equal(session.selection, null);
  };
  await stopped("line 3: 'resn XYZ' selects no atoms", "open tryp", "object w = resi 221", "define x = resn XYZ", "select resi 57");
  await stopped("line 2: 'resn XYZ and resi 221-221' selects no atoms", "open tryp", "define x = resn XYZ and resi 221", "select all");
  await stopped(`line 3: '${ALA}' selects no atoms`, LETTERS_READ, "open tryp", `define x = ${ALA}`, "select all");
});
