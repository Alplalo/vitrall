import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { renameObjects } from "../src/core/rename_objects.ts";
import { selectAtoms } from "../src/core/select.ts";
import { CommandError } from "../src/session/grammar.ts";
import { addRefusal } from "../src/session/joining.ts";
import { asName, entryName, nameRefusal, restOf } from "../src/session/object_names.ts";
import { reopenedStyling, type SceneStyling } from "../src/session/scene_state.ts";

const OPEN = [{ name: "tryp" }, { name: "wt" }];
const SCENES = [{ name: "tryp" }, { name: "cage" }];

test("nameRefusal: what an object cannot be named, in order", () => {
  const ask = (name: string, entry?: string | null) => nameRefusal(name, { objects: OPEN, scenes: SCENES, entry });
  for (const name of ["a b", "a\tb", "a(b", "a)", ""]) {
    assert.equal(ask(name), `'${name}' cannot name an object: no whitespace, '(' or ')'`);
  }
  for (const name of ["and", "AND", "or", "Or", "not", "of", "Within", "byres", "bychain", "bymol", "byObject", "x*", "*", "a*b",
    "a=b", "a,b"]) {
    assert.equal(ask(name), `'${name}' cannot name an object`);
  }
  assert.equal(ask("wt"), "'wt' is already open");
  assert.equal(ask("tryp", "tryp"), "'tryp' is already open");
  assert.equal(ask("cage"), "'cage' names a scene of the library: choose another name");
  assert.equal(ask("cage", "tryp"), "'cage' names a scene of the library: choose another name");
  assert.equal(ask("cage", "cage"), null);
  for (const name of ["ref", "android", "water", "object", "d-4", "2", "ñu", "Cage"]) assert.equal(ask(name), null, name);
});

test("a name that can be given is one the selection language can say after `object`", () => {
  // What nameRefusal lets through, read back; what it refuses as words of the language is not.
  for (const name of ["ref", "android", "water", "object", "d-4", "2", "ALL"]) {
    assert.equal(nameRefusal(name, { objects: [], scenes: [] }), null);
    const said = rename("object A and resn BEN", ["A", [name]]);
    assert.equal(said, `object ${name} and resn BEN`);
    assert.equal(rename(said, [name, ["back"]]), "object back and resn BEN", name);
  }
});

test("entryName: an entry's own name, but for a word that names no object, numbered past the scenes listed", () => {
  for (const name of ["cage", "water", "ALL", "OF_2", "android"]) assert.equal(entryName(name, SCENES), name);
  for (const name of ["OF", "or", "And", "not", "within", "byres", "bychain", "bymol", "byobject"]) {
    const own = entryName(name, SCENES);
    assert.equal(own, `${name}-1`);
    assert.equal(nameRefusal(own, { objects: OPEN, scenes: [...SCENES, { name }], entry: name }), null);
  }
  assert.equal(entryName("OF", [{ name: "OF" }, { name: "OF-1" }, { name: "OF-2" }]), "OF-3");
});

test("restOf and asName read what follows a place in the line", () => {
  assert.deepEqual(restOf("open  wt  ", 4), { text: "wt", position: 6 });
  assert.deepEqual(restOf("open   ", 4), { text: "", position: 7 });
  assert.deepEqual(asName("add tryp as ref", 8), { text: "ref", position: 12 });
  assert.deepEqual(asName("add tryp  AS  a b ", 8), { text: "a b", position: 14 });
  for (const line of ["add tryp", "add tryp  ", "add tryp asx", "add tryp x as y"]) assert.equal(asName(line, 8), null, line);
  for (const line of ["add tryp as", "add tryp as  "]) {
    assert.throws(() => asName(line, 8), (e: unknown) => e instanceof CommandError && e.position === line.length
      && e.message === "'as' needs a name after it", line);
  }
});

test("addRefusal is about the name the entry would take; its other refusals stay", () => {
  const open = [{ name: "tryp", kind: "structure" }, { name: "md", kind: "trajectory" }];
  const tryp = { name: "tryp", kind: "structure" };
  assert.deepEqual(addRefusal(open, tryp), { message: "'tryp' is already open", at: "name" });
  assert.equal(addRefusal(open, tryp, "ref"), null);
  assert.deepEqual(addRefusal(open, tryp, "md"), { message: "'md' is already open", at: "name" });
  assert.notEqual(addRefusal(open, { name: "md2", kind: "trajectory" }, "other"), null);
  assert.notEqual(addRefusal(open, { name: "vina", kind: "poses" }, "other"), null);
});

const rename = (text: string, ...pairs: [string, string[]][]) =>
  renameObjects(text, pairs.map(([name, becomes]) => ({ name, becomes })));

test("renameObjects changes only the names after `object`, the rest letter by letter", () => {
  const wt: [string, string[]] = ["tryp", ["wt"]];
  for (const [text, becomes] of [
    ["object tryp", "object wt"],
    ["  OBJECT   tryp  AND ( resn tryp )", "  OBJECT   wt  AND ( resn tryp )"],
    ["object cage tryp cage", "object cage wt cage"],
    ["not object tryp and within 5 of (object tryp and resn BEN)", "not object wt and within 5 of (object wt and resn BEN)"],
    ["object Tryp or object tryp2", "object Tryp or object tryp2"],
    ["chain tryp or name tryp", "chain tryp or name tryp"],
    ["byres object tryp", "byres object wt"],
    // Not a selection: as it is.
    ["object tryp and", "object tryp and"],
    ["off", "off"],
    ["", ""],
  ]) assert.equal(rename(text, wt), becomes, text);
});

test("renameObjects: a name can become several, and several names change at once", () => {
  assert.equal(rename("object A and elem C", ["A", ["A", "B"]]), "object A B and elem C");
  // Each name is read once: two names swapped do not chain.
  assert.equal(rename("object a b or object b", ["a", ["b"]], ["b", ["a"]]), "object b a or object a");
});

test("renameObjects: a wildcard stays while it matches only names wanted, the others added beside it", () => {
  assert.equal(rename("object tr* and resn BEN", ["tryp", ["wt"]]), "object tr* wt and resn BEN");
  assert.equal(rename("object tr*", ["tryp", ["trp2"]]), "object tr*");
  assert.equal(rename("object *", ["tryp", ["wt"]], ["cage", ["cage"]]), "object *");
  assert.equal(rename("object c*", ["tryp", ["wt"]]), "object c*");
  // Added once, after the values written.
  assert.equal(rename("object tr* tryp", ["tryp", ["wt"]]), "object tr* wt");
  assert.equal(rename("object t* tr*", ["tryp", ["wt"]]), "object t* tr* wt");
  assert.equal(rename("object tr*", ["tryp", ["tryp", "lig"]]), "object tr* lig");
});

test("renameObjects: a wildcard that would come to match another object is written as the names it matched", () => {
  const ref2: [string, string[]] = ["wt", ["ref2"]];
  assert.equal(rename("object ref* and resn BEN", ["ref", ["ref"]], ref2), "object ref and resn BEN");
  assert.equal(rename("not object  ref*  c*", ["ref", ["ref"]], ref2, ["cage", ["cage"]]), "not object  ref  c*");
  assert.equal(rename("object ref*", ["ref", ["ref"]], ["ref1", ["x", "ref1"]], ref2), "object ref x ref1");
  // One that matched nothing is left out beside another name.
  assert.equal(rename("object ref* cage", ref2, ["cage", ["cage"]]), "object cage");
});

test("renameObjects: a name no object had is left out once one takes it, and a field left with none is `none`", () => {
  assert.equal(rename("object ref and resn BEN", ["wt", ["ref"]]), "none and resn BEN");
  assert.equal(rename("byres (OBJECT ref*  ref)", ["wt", ["ref"]]), "byres (none)");
  assert.equal(rename("object ref  cage", ["wt", ["ref"]], ["cage", ["cage"]]), "object  cage");
  assert.equal(rename("object other and resn BEN", ["wt", ["ref"]]), "object other and resn BEN");
  // Gone: an object closed since.
  assert.equal(rename("object cage or object wt cage", ["wt", ["wt"]], ["cage", []]), "none or object wt");
  assert.equal(rename("object c*", ["cage", []]), "none");
  assert.equal(rename("object *", ["wt", ["back"]], ["cage", []]), "object *");
});

test("renameObjects: a name that is a word of the language has an `object` of its own after another", () => {
  assert.equal(rename("object tryp dna", ["tryp", ["tryp"]], ["dna", ["water"]]), "(object tryp or object water)");
  assert.equal(rename("not object tryp dna and elem C", ["tryp", ["ligand"]], ["dna", ["Water"]]),
    "not (object ligand or object Water) and elem C");
  assert.equal(rename("OBJECT a b c", ["a", ["x"]], ["b", ["all"]], ["c", ["y"]]), "(OBJECT x y or OBJECT all)");
  assert.equal(rename("object a", ["a", ["water"]]), "object water");
  assert.equal(rename("object w*", ["wt", ["wt", "ion"]], ["wood", ["mine"]]), "(object w* mine or object ion)");
  assert.equal(rename("object a not*", ["a", ["a"]], ["not", ["not"]], ["wt", ["note"]]), "(object a not* and not object note)");
});

test("renameObjects: an entry named as a word that ends the values is said with a '*', and nothing else selected", () => {
  assert.equal(rename("object wt and elem C", ["wt", ["Within"]]), "object Within* and elem C");
  assert.equal(rename("object wt and elem C", ["wt", ["OR"]]), "object OR* and elem C");
  assert.equal(rename("object O*", ["OR", ["OR"]], ["wt", ["O2"]]), "object OR*");
  assert.equal(rename("not object O*", ["OR", ["OR"]], ["wt", ["OR2"]]), "not (object OR* and not object OR2)");
});

test("renameObjects: whatever is renamed, each text selects the objects it selected", () => {
  const names = ["ref", "ref1", "wt", "OR"], texts = ["object ref", "object ref*", "object ref1 wt", "object r* w*",
    "object *", "object ref2", "object O*", "not object ref* and object wt ref2", "object x wt*"];
  const scene = (list: readonly string[]): Scene => ({ header: { atoms: list.length, residues: list.length,
    objects: [...list], blocks: list.map((_, k) => ({ start: k, atoms: 1, residueStart: k, residues: 1 })) },
  atomOwners: new Uint16Array(list.map((_, k) => k)), residueOwners: new Uint16Array(list.map((_, k) => k)) }) as unknown as Scene;
  for (let k = 0; k < names.length; k++) {
    for (const to of ["ref2", "r", "w", "x", "ORx", "ref10"]) {
      const after = names.map((name, j) => (j === k ? to : name));
      for (const text of texts) {
        const said = rename(text, ...names.map((name, j): [string, string[]] => [name, [after[j]]]));
        assert.deepEqual(selectAtoms(scene(after), said), selectAtoms(scene(names), text), `${names[k]} → ${to}: ${text} → ${said}`);
      }
    }
  }
});

test("reopenedStyling writes the rules, the selection and the sets for the name opened with, the others gone", () => {
  const styling: SceneStyling = { style: { ...DEFAULT_STYLE }, front: 3, selection: "object wt",
    rules: [{ kind: "show", value: false, text: "object wt and resn BEN", off: true },
      { kind: "show", value: false, text: "object lyso*" }],
    sets: [{ name: "wt", text: "object wt or object lyso" }], objects: [{ name: "wt", own: true }, { name: "lyso", own: false }] };
  assert.deepEqual(reopenedStyling(styling, "lyso"), { ...styling, selection: "object lyso",
    rules: [{ ...styling.rules[0], text: "object lyso and resn BEN" }, { ...styling.rules[1], text: "none" }],
    sets: [{ name: "wt", text: "object lyso or none" }] });
  assert.equal(reopenedStyling({ ...styling, selection: null }, "lyso").selection, null);
});
