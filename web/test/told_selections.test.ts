// A selection whose `and` is missing: refused at the word that is no value, with how to write it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NEVER_VALUES, parseSelection, SELECTION_WORDS, SelectionError } from "../src/core/select.ts";
import { Commands } from "../src/session/commands.ts";
import { writableName } from "../src/session/ligands.ts";
import { type ObjectsHost, registerObjectCommands } from "../src/session/object_commands.ts";
import { registerSceneCommands, type SceneHost } from "../src/session/scene_commands.ts";

/** The error of a text that is no selection: where, and what it says. */
function refused(text: string): [number, string] {
  try {
    parseSelection(text);
  } catch (e) {
    if (e instanceof SelectionError) return [e.position, e.message];
    throw e;
  }
  throw new Error(`'${text}' parses`);
}

test("after a value, a word of the language or a parenthesis is refused at it: the `and` is said", () => {
  for (const [text, position, message] of [
    ["name CA within 5 of ligand", 8, "'within' after 'name CA': write 'and' before it"],
    ["chain A  not water", 9, "'not' after 'chain A': write 'and' before it"],
    ["elem C N BYRES ligand", 9, "'BYRES' after 'elem C N': write 'and' before it"],
    ["resi 1-20 name CA", 10, "'name' after 'resi 1-20': write 'and' before it"],
    ["index 3 (ligand)", 8, "'(' after 'index 3': write 'and' before it"],
    ["Chain A of ligand", 8, "'of' after 'Chain A': write 'and' in its place"],
    ["elem C water", 7, "'water' after 'elem C': write 'and' before it"],
    ["resi 10 helix", 8, "'helix' after 'resi 10': write 'and' before it"],
    // A whole term alone, after a field of names: it may be one of them.
    ["chain A Ligand", 8, "'Ligand' after 'chain A': write 'and' before it, or 'or chain Ligand' if it is a value"],
    ["RESN GLC ALL", 9, "'ALL' after 'RESN GLC': write 'and' before it, or 'or RESN ALL' if it is a value"],
    ["name CA selected", 8, "'selected' after 'name CA': write 'and' before it, or 'or name selected' if it is a value"],
    ["object a b sheet", 11, "'sheet' after 'object a b': write 'and' before it, or 'or object sheet' if it is a value"],
    ["not (resn SER HIS none)", 18, "'none' after 'resn SER HIS': write 'and' before it, or 'or resn none' if it is a value"],
  ] as [string, number, string][]) assert.deepEqual(refused(text), [position, message], text);
  for (const word of SELECTION_WORDS) {
    if (word !== "and" && word !== "or") assert.match(refused(`name CA ${word}`)[1], /^'\w+' after 'name CA': write 'and' /, word);
  }
});

test("a scene called by a word that names no object is opened and added under another, and the answer says it", () => {
  const commands = new Commands(), asked: unknown[] = [], none = () => undefined;
  const scenes = ["OF", "OF-1", "cage"], objects: object[] = [{ name: "cage", origin: { kind: "entry", entry: "cage" } }];
  registerSceneCommands(commands, { scenes, open: (...as: unknown[]) => { asked.push(as); }, objects: [],
    returning: (name: string) => (name === "OF" && objects.length > 1 ? objects : null),
    playback: { trajectory: null, seekTo: () => Promise.resolve(null), step: none, setPlaying: none },
    poses: { browser: null, order: "file", start: none, add: () => Promise.reject(new Error("none")) },
    orbitals: () => null, chooseOrbital: none, chooseIso: none, error: none } as unknown as SceneHost);
  registerObjectCommands(commands, { scenes: scenes.map((name) => ({ name, kind: "structure" })), objects,
    add: (...as: unknown[]) => { asked.push(as); }, close: none, rename: none, setVisible: none, frame: () => null,
    pose: () => null } as unknown as ObjectsHost);
  const run = (line: string) => commands.dispatch(line, "console");
  assert.deepEqual([run("open OF"), run("add OF"), run("open cage")],
    ["opening OF as OF-2", "adding OF as OF-2", "opening cage"].map((text) => ({ ok: true, text })));
  assert.deepEqual(asked, [["OF", undefined, false], ["OF", undefined], ["cage", undefined, false]]);
  objects.push({ name: "OF-2" });
  assert.deepEqual(run("add OF"), { ok: false, position: 4, message: "'OF-2' is already open" });
  assert.deepEqual(run("open OF"), { ok: true, text: "opening OF" }); // it comes back as it was left, whatever its name
  assert.deepEqual(run("open OF as OF"), { ok: false, position: 11, message: "'OF' cannot name an object" });
});

test("as a first value only the words that join or widen are refused; any other name holds", () => {
  assert.deepEqual([...NEVER_VALUES].sort(),
    ["and", "bychain", "bymol", "byobject", "byres", "not", "of", "or", "within"]);
  for (const word of NEVER_VALUES) {
    for (const said of [word, word.toUpperCase()]) {
      assert.deepEqual(refused(`resn ${said} 5`), [5, "'resn' needs at least one value"], said);
      assert.equal(writableName(said), false);
    }
  }
  for (const word of SELECTION_WORDS.filter((w) => !NEVER_VALUES.includes(w))) {
    assert.deepEqual(parseSelection(`object ${word}`), { kind: "object", values: [word] });
    assert.equal(writableName(word), true);
  }
  assert.deepEqual(parseSelection("resn ALL or resn BEN"), { kind: "or",
    terms: [{ kind: "resn", values: ["ALL"] }, { kind: "resn", values: ["BEN"] }] });
  // Words that only start as one of the language's, or are a prefix of others, are values.
  assert.deepEqual(parseSelection("resn BEN WATER* andy"), { kind: "resn", values: ["BEN", "WATER*", "andy"] });
});
