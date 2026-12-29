// What was chosen stays chosen as a pose is shown (session/kept_text.ts's keptAcrossScenes, and the session that keeps
// the selection, the sets and the rules by it), and what is said of it names its atoms, or says that it does not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScenes } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import { placeOf } from "../src/core/place.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import { type CommandOrigin, Commands } from "../src/session/commands.ts";
import { registerFocusCommands } from "../src/session/focus_commands.ts";
import { keptAcrossScenes, saidText, unsaid, wordsFor, wordsOnce } from "../src/session/kept_text.ts";
import { placesWith } from "../src/session/object_list.ts";
import { registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { sessionLines } from "../src/session/session_commands.ts";
import { rowWords } from "../src/ui/rules_list.ts";
import { fieldSelection, fieldTexts } from "../src/ui/select_panel.ts";

const CATEGORIES = ["protein", "ligand"];
const bits = (...mask: number[]) => Uint8Array.from(mask);

/** An atom: its name (its first letter its element), its residue's name and number, and its x. */
type Atom = readonly [name: string, residue: string, number: number, x: number];

/** A structure of these atoms, in chain A; a residue is a run of one name and number, UNL a ligand. */
function structure(title: string, atoms: readonly Atom[]): Scene {
  const n = atoms.length, residues: Atom[] = [], residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    const last = residues.at(-1);
    if (!last || last[1] !== a[1] || last[2] !== a[2]) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  const names = { atoms: [...new Set(atoms.map((a) => a[0]))], residues: [...new Set(atoms.map((a) => a[1]))], chains: ["A"] };
  return {
    header: { format: "vitrall-scene", version: 2, title, atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [100, 0, 0]], box: null, categories: CATEGORIES, names, arrays: {} },
    positions: Float32Array.from(atoms.flatMap((a) => [a[3], 0, 0])),
    elements: Uint8Array.from(atoms, (a) => ({ N: 7, O: 8 })[a[0][0]] ?? 6),
    categories: Uint8Array.from(atoms, (a) => (a[1] === "UNL" ? 1 : 0)),
    radii: new Float32Array(n).fill(1.7), residueIndex, bonds: new Uint32Array(0),
    atomNames: Uint16Array.from(atoms, (a) => names.atoms.indexOf(a[0])),
    residueNames: Uint16Array.from(residues, (r) => names.residues.indexOf(r[1])),
    residueChains: new Uint16Array(residues.length), residueNumbers: Int32Array.from(residues, (r) => r[2]),
  };
}

/** Three poses: a carbon and an oxygen; three atoms, elsewhere; the first's atoms, the oxygen first. */
const FIRST = structure("pose 1", [["C1", "UNL", 1, 0], ["O1", "UNL", 1, 1]]);
const LARGER = structure("pose 2", [["C1", "UNL", 1, 20], ["N1", "UNL", 1, 21], ["O1", "UNL", 1, 22]]);
const TURNED = structure("pose 3", [["O1", "UNL", 1, 1], ["C1", "UNL", 1, 0]]);
/** ALA 1 beside the first pose, GLY 2 beside the second; two atoms each. */
const RECEPTOR = structure("receptor", [["N", "ALA", 1, 2], ["CA", "ALA", 1, 3], ["N", "GLY", 2, 18], ["CA", "GLY", 2, 17]]);

/** Objects by name, each with its scene, before and after `dock` is given another; what keptAcrossScenes keeps then. */
function replaced(objects: readonly (readonly [name: string, scene: Scene])[], next: Scene) {
  const made = objects.map(([name, scene], k) => ({ id: k + 1, name, scene }));
  const after = made.map((o) => (o.name === "dock" ? { ...o, scene: next } : o));
  const was = composeScenes(made), now = composeScenes(after);
  const keep = keptAcrossScenes(was, made, now, after);
  return { was, now, keep, kept: (text: string, mask: Uint8Array) => {
    const { mask: held, again } = keep(text, mask);
    return [[...held], again];
  } };
}

test("where a text named exactly the atoms held it is read again, elsewhere they are carried: a pose kept beside", () => {
  const { was, kept } = replaced([["dock", FIRST], ["K", FIRST]], LARGER);
  // Given before K came: the docking's ligand, of another size, and none of K's.
  assert.deepEqual(kept("ligand", bits(1, 1, 0, 0)), [[1, 1, 1, 0, 0], false]);
  // Given to both, read again on both; to K alone, as its words say, and as they do not.
  assert.deepEqual(kept("ligand", bits(1, 1, 1, 1)), [[1, 1, 1, 1, 1], true]);
  assert.deepEqual(kept("object K", selectAtoms(was, "object K")), [[0, 0, 0, 1, 1], true]);
  assert.deepEqual(kept("ligand", bits(0, 0, 1, 1)), [[0, 0, 0, 1, 1], false]);
  // Any mark but 0 is one.
  assert.deepEqual(kept("ligand", bits(1, 255, 0, 0)), [[1, 1, 1, 0, 0], false]);
});

test("a text that named none of an object's atoms, and held none, is read again there", () => {
  const { kept } = replaced([["dock", FIRST], ["K", FIRST]], LARGER);
  assert.deepEqual(kept("name N1", bits(0, 0, 0, 0)), [[0, 1, 0, 0, 0], true]);
  assert.deepEqual(kept("name N1", bits(0, 0, 1, 0)), [[0, 1, 0, 1, 0], false]);
});

test("a pocket follows its ligand, in the receptor of another object; in one that held others, it stays", () => {
  const pocket = "byres within 3 of (object dock and ligand) and object rec";
  const { was, now, kept } = replaced([["dock", FIRST], ["rec", RECEPTOR]], LARGER);
  const beside = selectAtoms(was, pocket);
  assert.deepEqual([...beside], [0, 0, 1, 1, 0, 0]);
  assert.deepEqual(kept(pocket, beside), [[0, 0, 0, 0, 0, 1, 1], true]);
  assert.deepEqual([...selectAtoms(now, pocket)], [0, 0, 0, 0, 0, 1, 1]);
  assert.deepEqual(kept(pocket, bits(0, 0, 1, 0, 0, 0)), [[0, 0, 0, 1, 0, 0, 0], false]);
});

test("atoms are carried by what they are, not by their place", () => {
  const { kept } = replaced([["dock", FIRST], ["K", FIRST]], TURNED);
  // The carbon alone, which `ligand` does not say: the second atom of the pose now.
  assert.deepEqual(kept("ligand", bits(1, 0, 0, 0)), [[0, 1, 0, 0], false]);
  assert.deepEqual(kept("ligand", bits(0, 1, 0, 0)), [[1, 0, 0, 0], false]);
});

test("an `index` names places: carried by place, read again only in the one object that holds its atoms and stays put", () => {
  // Beside the docking, its number would name another atom: the residue stays that residue.
  const beside = replaced([["dock", FIRST], ["rec", RECEPTOR]], LARGER);
  assert.deepEqual(beside.kept("byres index 4", bits(0, 0, 0, 0, 1, 1)), [[0, 0, 0, 0, 0, 1, 1], false]);
  // In the docking, which starts where it did: its words again, there alone.
  assert.deepEqual(beside.kept("byres index 0", bits(1, 1, 0, 0, 0, 0)), [[1, 1, 1, 0, 0, 0, 0], false]);
  const behind = replaced([["rec", RECEPTOR], ["dock", FIRST]], LARGER);
  assert.deepEqual(behind.kept("byres index 4", bits(0, 0, 0, 0, 1, 1)), [[0, 0, 0, 0, 1, 1, 1], false]);
  // Alone, every object was read again.
  assert.deepEqual(replaced([["dock", FIRST]], LARGER).kept("byres index 0", bits(1, 1)), [[1, 1, 1], true]);
  // In two objects, or on others than its words say: each atom by its place, whatever atom is there now.
  const turned = replaced([["dock", FIRST], ["K", FIRST]], TURNED);
  assert.deepEqual(turned.kept("index 0 2", bits(1, 0, 1, 0)), [[1, 0, 1, 0], false]);
  assert.deepEqual(turned.kept("index 3", bits(1, 0, 0, 0)), [[1, 0, 0, 0], false]);
  // On no atom, it holds none.
  assert.deepEqual(replaced([["dock", FIRST]], LARGER).kept("index 2", bits(0, 0)), [[0, 0, 0], false]);
});

test("a text that cannot be read is carried, never dropped", () => {
  const { kept } = replaced([["dock", FIRST], ["K", FIRST]], TURNED);
  for (const text of ["(", "", "selected", "pocket and ligand"]) {
    assert.deepEqual(kept(text, bits(1, 0, 0, 1)), [[0, 1, 0, 1], false], text);
  }
});

/** A docking `dock` at its first pose, with `beside` added since, if any. */
function docking(beside: Scene | null = null) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(composeScenes([{ name: "dock", scene: FIRST }]), [], [{ name: "dock", kind: "poses", scene: FIRST }]);
  const chosen = (text: string, mask = selectAtoms(session.installed!, text)) =>
    ({ scene: session.installed!, text, mask, ...selectionSummary(session.installed!, mask) });
  const add = () => { if (beside) session.add({ name: "K", kind: "structure", scene: beside }); };
  return { session, chosen, add };
}

test("the session keeps the selection, the sets and, through its callback, the rules: a set left with no atoms goes", () => {
  const { session, chosen, add } = docking(FIRST);
  session.setSelection(chosen("ligand"));
  session.defineSet("lig", chosen("ligand"));
  session.defineSet("oxygen", chosen("name O1"));
  session.addRule({ kind: "show", value: true }, "ligand", bits(1, 1));
  add();
  const ALONE = structure("pose 4", [["C1", "UNL", 1, 0]]);
  session.replace("dock", ALONE, (installed, keep) => session.rules.map((rule) => {
    assert.equal(installed.header.atoms, 3);
    return { ...rule, mask: keep(rule.text, rule.mask).mask };
  }));
  assert.deepEqual([session.selection!.text, [...session.selection!.mask]], ["ligand", [1, 0, 0]]);
  assert.deepEqual(session.sets.map((s) => [s.name, [...s.mask], s.atoms]), [["lig", [1, 0, 0], 1]]);
  assert.deepEqual([...session.rules[0].mask], [1, 0, 0]);
  // A selection left with none stays, on none, and is read again on the next pose.
  session.setSelection(chosen("name O1 and object dock"));
  assert.equal(session.selection?.atoms, 0);
  session.replace("dock", LARGER, () => []);
  assert.deepEqual([...session.selection!.mask], [0, 0, 1, 0, 0]);
});

test("what was all read again is fixed at the frame shown; what was carried keeps its frame", () => {
  const { session, chosen, add } = docking(FIRST);
  session.followFrames(() => 7);
  const near = "within 1.5 of name C1";
  add();
  session.defineSet("before", { ...chosen(near, bits(1, 1, 0, 0)), frame: 3 });
  session.defineSet("all", { ...chosen(near), frame: 3 });
  session.replace("dock", LARGER, () => []);
  assert.deepEqual(session.sets.map((s) => [s.name, [...s.mask], s.frame]),
    [["before", [1, 1, 0, 0, 0], 3], ["all", [1, 1, 0, 1, 1], 7]]);
});

test("keptFrom gives what follows a scene its atoms while the change is told, and nothing after", () => {
  const { session } = docking(FIRST);
  const was = session.installed!, kept: unknown[] = [];
  session.on("scene", () => {
    const keep = session.keptFrom(was);
    kept.push(keep && [...keep("ligand", bits(1, 1)).mask]);
  });
  session.add({ name: "K", kind: "structure", scene: FIRST }); // carried: none of K's
  assert.deepEqual(kept, [[1, 1, 0, 0]]);
  assert.equal(session.keptFrom(was), null);
  session.install(LARGER);
  assert.equal(kept[1], null); // another scene opened: nothing of the one before
});

test("the words that name the atoms held: the text, the text in the objects that hold them, or none", () => {
  const scene = composeScenes([{ name: "one", scene: FIRST }, { name: "two", scene: FIRST }, { name: "three", scene: RECEPTOR }]);
  const mask = (text: string) => selectAtoms(scene, text);
  assert.equal(wordsFor(scene, "ligand", mask("ligand")), "ligand");
  assert.equal(wordsFor(scene, "ligand", mask("ligand and object one")), "(ligand) and object one");
  assert.equal(wordsFor(scene, "ligand or protein", mask("object one three")), "(ligand or protein) and object one three");
  for (const [text, held] of [["ligand", "name C1"], ["index 5", "index 1"], ["(", "all"], ["ligand", "protein"], ["ligand", "none"]]) {
    assert.equal(wordsFor(scene, text, mask(held)), null, text);
    assert.equal(saidText(scene, { text, mask: mask(held) }), `${text} (its words name other atoms now)`);
  }
  // Whatever words are said name those very atoms.
  for (const text of ["ligand", "ligand or protein", "byres name C1 N"]) {
    for (const held of ["object one", "object one two", "object three"]) {
      const words = wordsFor(scene, text, mask(`(${text}) and ${held}`));
      if (text === "ligand" && held === "object three") assert.equal(words, null); // no object holds any
      else assert.deepEqual(mask(words!), mask(`(${text}) and ${held}`), words!);
    }
  }
  // One fixed at a frame says its text: its frame is said beside it.
  assert.equal(saidText(scene, { text: "ligand", mask: mask("name C1"), frame: 3 }), "ligand");
  assert.equal(unsaid("ligand (its words name other atoms now)"), "ligand");
  assert.equal(unsaid("(ligand) and object one"), "(ligand) and object one");
  // An object whose name the language reads as its own word: no words name it.
  const word = composeScenes([{ name: "OR", scene: FIRST }, { name: "two", scene: FIRST }]);
  assert.equal(wordsFor(word, "ligand", bits(1, 1, 0, 0)), null);
});

test("wordsOnce reads a text once for each mask and scene, by the names the objects have as it is asked", () => {
  const scene = composeScenes([{ name: "one", scene: FIRST }, { name: "two", scene: FIRST }]), { categories } = scene;
  let reads = 0;
  Object.defineProperty(scene, "categories", { get: () => {
    reads++;
    return categories;
  } });
  const mask = bits(1, 1, 0, 0);
  assert.equal(wordsOnce(scene, "ligand", mask), "(ligand) and object one");
  const once = reads;
  assert.ok(once > 0);
  for (let k = 0; k < 5; k++) wordsOnce(scene, "ligand", mask);
  assert.equal(reads, once);
  scene.header.objects![0] = "first";
  assert.equal(wordsOnce(scene, "ligand", mask), "(ligand) and object first");
  assert.equal(reads, once);
  wordsOnce(scene, "ligand", bits(1, 1, 0, 0)); // another mask: read
  assert.ok(reads > once);
});

test("an object put elsewhere: a text using `within` is read again for the panel, there and back; no other is", () => {
  const { session, chosen, add } = docking(RECEPTOR);
  add();
  const scene = session.installed!, { categories } = scene, pocket = "within 3 of object dock and object K";
  session.setSelection(chosen(pocket));
  session.addRule({ kind: "show", value: true }, pocket, chosen(pocket).mask);
  session.addRule({ kind: "show", value: true }, "protein or ligand", chosen("all").mask);
  assert.deepEqual([...session.selection!.mask], [0, 0, 1, 1, 0, 0]);
  let reads = 0;
  Object.defineProperty(scene, "categories", { get: () => {
    reads++;
    return categories;
  } });
  const said = () => [fieldTexts(session).field, ...session.rules.map((rule) => rowWords(rule, session.installed))];
  assert.deepEqual(said(), [pocket, pocket, "protein or ligand"]);
  const once = reads;
  assert.ok(once > 0);
  const place = (x: number | null) =>
    session.setPlaces(placesWith(session.objects, session.objects[0].id, x === null ? null : placeOf([x, 0, 0], [0, 0, 0, 1])));
  for (const x of [100, 16]) { // beside nothing, then beside the other residue
    assert.equal(place(x), true);
    assert.equal(session.installed, scene);
    assert.deepEqual(said(), [`${pocket} (its words name other atoms now)`, null, "protein or ligand"]);
  }
  place(null);
  assert.deepEqual(said(), [pocket, pocket, "protein or ligand"]);
  assert.equal(reads, once);
});

test("a rule a pose left on no atoms is saved so that it holds none: its text while that selects none, else `none`", () => {
  const { session, add } = docking(FIRST);
  const { run } = commanded(session);
  const pose = (scene: Scene) => session.replace("dock", scene, (_installed, keep) =>
    session.rules.map((rule) => ({ ...rule, mask: keep(rule.text, rule.mask).mask })));
  pose(LARGER);
  add();
  for (const line of ["hide byres index 2 and object dock", "hide index 2", "hide name N1"]) run(line);
  pose(FIRST);
  assert.deepEqual(session.rules.map((rule) => [...rule.mask]), [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  assert.deepEqual([...selectAtoms(session.installed!, "index 2")], [0, 0, 1, 0]); // an atom of K's now
  const none = () => [];
  const lines = sessionLines({ session, docking: () => null, scenes: none, lines: { interactions: none, surface: none,
    labels: none, measures: none, fit: none, box: none, view: none, clip: none } }).filter((line) => /^hide /.test(line));
  assert.deepEqual(lines, ["hide byres index 2 and object dock", "hide none", "hide name N1"]);
  // Opened again on the same objects: the same rules, on no atoms.
  const again = docking(FIRST);
  again.add();
  const opened = commanded(again.session);
  for (const line of lines) opened.run(line, "session");
  assert.deepEqual(again.session.rules.map((rule) => [...rule.mask]), lines.map(() => [0, 0, 0, 0]));
});

/** The selection, set and focus commands on a session. */
function commanded(session: Session) {
  const commands = new Commands();
  registerSelectionCommands(commands, { session,
    addRule: (setting, text, mask) => session.addRule(setting, text, mask), removeRule: (k) => session.removeRule(k),
    resetRules: () => session.resetRules(), zoomTo: () => undefined,
    drawnAtoms: (s) => build(s, session.style, session.rules).atoms, describeSetting: (setting) => setting.kind });
  registerSetCommands(commands, { session });
  registerFocusCommands(commands, { session });
  const run = (line: string, origin: string = "console") => {
    const result = commands.dispatch(line, origin as CommandOrigin);
    return result?.ok ? result.text : `${result?.position}: ${result?.message}`;
  };
  return { commands, run };
}

test("`selection`, `rules`, `sets` and the panel's field say the words that name their atoms, or that they do not", () => {
  const { session, chosen, add } = docking(FIRST);
  const { run } = commanded(session);
  for (const line of ["select ligand", "define lig = ligand", "hide ligand", "define first = index 0", "rule last off"]) run(line);
  assert.equal(run("selection"), "selection · ligand · 2 atoms · 1 residues");
  assert.equal(run("rules"), "rules · 1 show ligand (off)");
  assert.equal(run("sets"), "sets · lig 2 · first 1");
  add();
  assert.equal(run("selection"), "selection · (ligand) and object dock · 2 atoms · 1 residues");
  assert.equal(run("rules"), "rules · 1 show (ligand) and object dock (off)");
  assert.equal(run("sets"), "sets · lig 2 (ligand) and object dock · first 1");
  assert.equal(session.selection!.text, "ligand"); // what is kept is not rewritten
  assert.equal(fieldTexts(session).field, "(ligand) and object dock");
  run("select index 3");
  run("hide index 3");
  session.remove("dock");
  const other = "index 3 (its words name other atoms now)";
  assert.equal(run("selection"), `selection · ${other} · 1 atoms · 1 residues`);
  assert.equal(run("rules"), `rules · 1 show ${other}`);
  // The field says it too, and entered again reads the text without it.
  assert.equal(fieldTexts(session).field, other);
  assert.equal(fieldSelection(other).text, "index 3");
  // One fixed at a frame says its frame alone.
  session.defineSet("near", { ...chosen("within 1.5 of index 0", bits(1, 0)), frame: 3 });
  assert.equal(run("sets"), "sets · near 1 (fixed at frame 3)");
  session.setSelection({ ...chosen("within 1.5 of index 0", bits(1, 0)), frame: 3 });
  assert.equal(run("selection"), "selection · within 1.5 of index 0 · 1 atoms · 1 residues · fixed at frame 3");
});

test("a set's name after a value is refused at the word, unless something in the scene has it, or a session says it", () => {
  const { session } = docking();
  const { run } = commanded(session);
  for (const line of ["define site = name C1", "define o1 = name C1", "define two = all"]) run(line);
  const refused = (word: string, before: string) => `'${word}' after '${before}' is a set: write 'and' before it`;
  assert.equal(run("select chain A site"), `15: ${refused("site", "chain A")}`);
  assert.equal(run("color red, name C1 SITE"), `19: ${refused("SITE", "name C1")}`);
  assert.equal(run("focus resn UNL site"), `15: ${refused("site", "resn UNL")}`);
  assert.equal(run("select all and (elem C O site)"), `25: ${refused("site", "elem C O")}`);
  assert.equal(run("select object dock two"), `19: ${refused("two", "object dock")}`);
  assert.equal(session.rules.length, 0);
  // After `and`, the set; a first value, or one that atoms have, a value; and none is refused without such a set.
  assert.equal(run("select chain A and site"), "select · 1 atoms · 1 residues");
  assert.equal(run("select chain site"), "select · 0 atoms · 0 residues");
  assert.equal(run("select name C1 O1"), "select · 2 atoms · 1 residues");
  assert.equal(run("select chain A nosuch"),"select · 2 atoms · 1 residues");
  // A saved session's lines read as they did.
  assert.equal(run("select chain A site", "session"), "select · 2 atoms · 1 residues");
  assert.equal(run("select chain A site"), `15: ${refused("site", "chain A")}`);
});

test("no set takes the name of a part, but those of a session saved before", () => {
  const { session } = docking();
  const { run } = commanded(session);
  for (const word of ["atoms", "Surface"]) {
    const why = `7: '${word}' cannot name a set: a command reads it in place of a selection`;
    assert.equal(run(`define ${word} = all`), why);
    assert.equal(run(`define ${word} = all`, "session"), `define ${word} · 2 atoms · 1 residues`);
    assert.equal(run(`define ${word} = all`), why);
  }
  assert.match(run("define cartoon = all", "session"), /cannot name a set/);
  assert.deepEqual(session.sets.map((s) => s.name), ["atoms", "Surface"]);
});

test("with 300,000 atoms and 20 rules, a pose change spends under half a second on texts", (t) => {
  /** A receptor of 30,000 residues of ten atoms, and a ligand of `atoms` beside it, as a pose's scene. */
  const large = (atoms: number, x: number): Scene => {
    const rows: Atom[] = [];
    for (let r = 0; r < 30_000; r++) for (let k = 0; k < 10; k++) rows.push([`C${k}`, r % 2 ? "ALA" : "GLY", r + 1, r * 5 + k * 0.4]);
    for (let k = 0; k < atoms; k++) rows.push([`C${k}`, "UNL", 1, x + k]);
    return structure("large", rows);
  };
  const texts = ["byres within 5 of ligand", "resn ALA", "ligand", "protein", "index 299000-300005",
    ...Array.from({ length: 15 }, (_, k) => `resi ${k + 1}-${k * 900 + 40} and name C1 C2`)];
  // The best of three, each on scenes of its own, of which nothing is known yet: the other tests run beside this one.
  const spent = [0, 1, 2].map((round) => {
    const { was, now, keep } = replaced([["dock", large(10 + round, 100)], ["K", FIRST]], large(13 - round, 5000));
    const held = texts.map((text, k) => {
      const mask = selectAtoms(was, text);
      mask[k % 2 ? 0 : mask.length - 1] ^= 1; // an object that held others, the large one or K: carried there
      return mask;
    });
    const start = performance.now();
    // Kept, and said once by the panel's row.
    const kept = texts.map((text, k) => keep(text, held[k]).mask);
    const said = texts.map((text, k) => wordsOnce(now, text, kept[k]));
    const spent = Math.round(performance.now() - start);
    assert.deepEqual(said, texts.map((text, k) => wordsFor(now, text, kept[k])));
    return spent;
  });
  t.diagnostic(`${spent.join(" ms, ")} ms`);
  assert.ok(Math.min(...spent) < 500, `${spent.join(" ms, ")} ms`);
});
