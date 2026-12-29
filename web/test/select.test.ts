import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateSelection, parseSelection, SelectionError, selectAtoms, selectionSummary, SYMBOLS } from "../src/core/select.ts";
import type { Scene } from "../src/core/scene.ts";
import { composeScenes } from "../src/core/objects.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

interface AtomSpec {
  name: string;
  resn: string;
  resi: number;
  chain: string;
  elem: number;
  category: string;
  at: [number, number, number];
}

/** A scene of these atoms; consecutive atoms of the same residue name, number and chain make one residue. */
function sceneOf(atoms: AtomSpec[], categories = CATEGORIES): Scene {
  const n = atoms.length;
  const table = (values: string[]) => [...new Set(values)];
  const atomTable = table(atoms.map((a) => a.name));
  const residueTable = table(atoms.map((a) => a.resn));
  const chainTable = table(atoms.map((a) => a.chain));
  const residueIndex = new Uint32Array(n);
  const residues: AtomSpec[] = [];
  atoms.forEach((a, i) => {
    const last = residues[residues.length - 1];
    if (!last || last.resn !== a.resn || last.resi !== a.resi || last.chain !== a.chain) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  const positions = new Float32Array(atoms.flatMap((a) => a.at));
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions,
    elements: new Uint8Array(atoms.map((a) => a.elem)),
    categories: new Uint8Array(atoms.map((a) => categories.indexOf(a.category))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a.name))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r.resn))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r.chain))),
    residueNumbers: new Int32Array(residues.map((r) => r.resi)),
  };
}

const atom = (name: string, resn: string, resi: number, chain: string, elem: number, category: string,
  at: [number, number, number]): AtomSpec => ({ name, resn, resi, chain, elem, category, at });

/**
 *  0-3: ALA -5 (A), 4-6: GLY 3 (A), 7-8: LYS 4 (B), 9-11: WAT 1, 12: Na+ 2 (ion), 13-15: MOL 1 (ligand), 16: CA ion.
 */
function sample(): Scene {
  return sceneOf([
    atom("N", "ALA", -5, "A", 7, "protein", [0, 0, 0]),
    atom("CA", "ALA", -5, "A", 6, "protein", [1.5, 0, 0]),
    atom("C", "ALA", -5, "A", 6, "protein", [3, 0, 0]),
    atom("O", "ALA", -5, "A", 8, "protein", [3, 1.2, 0]),
    atom("N", "GLY", 3, "A", 7, "protein", [4.5, 0, 0]),
    atom("CA", "GLY", 3, "A", 6, "protein", [6, 0, 0]),
    atom("C2", "GLY", 3, "A", 6, "protein", [7.5, 0, 0]),
    atom("CA", "LYS", 4, "B", 6, "protein", [20, 0, 0]),
    atom("C21", "LYS", 4, "B", 6, "protein", [21.5, 0, 0]),
    atom("O", "WAT", 1, "", 8, "water", [10, 0, 0]),
    atom("H1", "WAT", 1, "", 1, "water", [10.9, 0.4, 0]),
    atom("H2", "WAT", 1, "", 1, "water", [9.1, 0.4, 0]),
    atom("Na+", "Na+", 2, "", 11, "ion", [30, 0, 0]),
    atom("C1", "MOL", 1, "", 6, "ligand", [14, 0, 0]),
    atom("CL1", "MOL", 1, "", 17, "ligand", [15.7, 0, 0]),
    atom("P", "MOL", 1, "", 15, "ligand", [14, 1.5, 0]),
    atom("CA", "CA", 3, "", 20, "ion", [40, 0, 0]),
  ]);
}

/** The indices a selection picks. */
const picks = (scene: Scene, text: string) => Array.from(selectAtoms(scene, text).entries())
  .filter(([, v]) => v).map(([i]) => i);

/** The error a text gives: its message and position. */
function failure(text: string): SelectionError {
  try {
    parseSelection(text);
  } catch (e) {
    assert.ok(e instanceof SelectionError, `${text}: ${e}`);
    return e;
  }
  assert.fail(`'${text}' parsed`);
}

test("the elements table is the core's: the index is the atomic number", () => {
  assert.equal(SYMBOLS[0], "X");
  assert.equal(SYMBOLS[1], "H");
  assert.equal(SYMBOLS[6], "C");
  assert.equal(SYMBOLS[15], "P");
  assert.equal(SYMBOLS[17], "Cl");
  assert.equal(SYMBOLS[20], "Ca");
  assert.equal(SYMBOLS[86], "Rn");
  assert.equal(SYMBOLS.length, 87);
});

test("all and none", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "all"), [...Array(17).keys()]);
  assert.deepEqual(picks(scene, "none"), []);
});

test("categories select the scene's molecule types", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "protein"), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(picks(scene, "water"), [9, 10, 11]);
  assert.deepEqual(picks(scene, "ion"), [12, 16]);
  assert.deepEqual(picks(scene, "ligand"), [13, 14, 15]);
  assert.deepEqual(picks(scene, "lipid"), []);
  assert.deepEqual(picks(scene, "nucleic"), []);
  assert.deepEqual(picks(scene, "other"), []);
});

test("a category the scene's header lacks selects nothing", () => {
  const atoms = [atom("O", "WAT", 1, "", 8, "water", [0, 0, 0])];
  const scene = sceneOf(atoms, ["water", "protein"]);
  assert.deepEqual(picks(scene, "water"), [0]);
  assert.deepEqual(picks(scene, "ligand"), []);
});

test("keywords, fields and categories are case-insensitive", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "PROTEIN AND NOT Name CA"), picks(scene, "protein and not name CA"));
  assert.deepEqual(picks(scene, "RESN WAT AND NAME O"), [9]);
  assert.deepEqual(picks(scene, "ALL"), picks(scene, "all"));
  assert.deepEqual(picks(scene, "None Or Water"), [9, 10, 11]);
  assert.deepEqual(picks(scene, "BYRES INDEX 1"), [0, 1, 2, 3]);
  assert.deepEqual(picks(scene, "WITHIN 1 OF INDEX 12"), [12]);
  assert.deepEqual(picks(scene, "ReSi 4 Or ElEm Na"), [7, 8, 12]);
  assert.deepEqual(picks(scene, "CHAIN B"), [7, 8]);
});

test("name, resn and chain match exactly and case-sensitively", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "name CA"), [1, 5, 7, 16]);
  assert.deepEqual(picks(scene, "name ca"), []);
  assert.deepEqual(picks(scene, "name C"), [2]);
  assert.deepEqual(picks(scene, "resn WAT"), [9, 10, 11]);
  assert.deepEqual(picks(scene, "resn wat"), []);
  assert.deepEqual(picks(scene, "resn Na+"), [12]);
  assert.deepEqual(picks(scene, "chain A"), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(picks(scene, "chain a"), []);
  assert.deepEqual(picks(scene, "name XX"), []);
});

test("a field takes every value up to 'and', 'or', ')' or the end", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "resn MOL WAT"), [9, 10, 11, 13, 14, 15]);
  assert.deepEqual(picks(scene, "name N O and chain A"), [0, 3, 4]);
  assert.deepEqual(picks(scene, "name N O or resn MOL"), [0, 3, 4, 9, 13, 14, 15]);
  assert.deepEqual(picks(scene, "(name N O) and chain A"), [0, 3, 4]);
  // A word of the language is no value after the first: 'and' lacks.
  assert.match(failure("resn WAT not").message, /'not' after 'resn WAT': write 'and' before it/);
  assert.deepEqual(picks(scene, "name O AND resn WAT"), [9]);
  assert.deepEqual(picks(scene, "name O Or resn MOL"), [3, 9, 13, 14, 15]);
});

test("a value ending in '*' matches every name that starts with what precedes it", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "name C2*"), [6, 8]);
  assert.deepEqual(picks(scene, "name C*"), [1, 2, 5, 6, 7, 8, 13, 14, 16]);
  assert.deepEqual(picks(scene, "name *"), [...Array(17).keys()]);
  assert.deepEqual(picks(scene, "resn N*"), [12]);
  assert.deepEqual(picks(scene, "resn n*"), []);
  assert.deepEqual(picks(scene, "chain *"), [...Array(17).keys()]);
  assert.deepEqual(picks(scene, "name H* CL*"), [10, 11, 14]);
});

test("elem matches element symbols case-insensitively, by atomic number", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "elem C"), [1, 2, 5, 6, 7, 8, 13]);
  assert.deepEqual(picks(scene, "elem c"), [1, 2, 5, 6, 7, 8, 13]);
  assert.deepEqual(picks(scene, "elem CA"), [16]);
  assert.deepEqual(picks(scene, "elem cl"), [14]);
  assert.deepEqual(picks(scene, "elem P"), [15]);
  assert.deepEqual(picks(scene, "elem N O"), [0, 3, 4, 9]);
  assert.deepEqual(picks(scene, "elem n"), [0, 4]);
  assert.deepEqual(picks(scene, "elem Xy"), []);
});

test("resi takes N or N-M, inclusive, negative numbers too", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "resi 3"), [4, 5, 6, 16]);
  assert.deepEqual(picks(scene, "resi -5"), [0, 1, 2, 3]);
  assert.deepEqual(picks(scene, "resi 1-3"), [4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16]);
  assert.deepEqual(picks(scene, "resi -5-3"), [0, 1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16]);
  assert.deepEqual(picks(scene, "resi -10--5"), [0, 1, 2, 3]);
  assert.deepEqual(picks(scene, "resi 4 -5"), [0, 1, 2, 3, 7, 8]);
  assert.deepEqual(picks(scene, "resi 4-4"), [7, 8]);
  assert.deepEqual(picks(scene, "resi 100-200"), []);
});

test("index takes 0-based atom indices, N or N-M, inclusive", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "index 0"), [0]);
  assert.deepEqual(picks(scene, "index 2-4"), [2, 3, 4]);
  assert.deepEqual(picks(scene, "index 15-100"), [15, 16]);
  assert.deepEqual(picks(scene, "index 0-1 16"), [0, 1, 16]);
  assert.deepEqual(picks(scene, "index -3-1"), [0, 1]);
  assert.deepEqual(picks(scene, "index 17-20"), []);
  assert.deepEqual(picks(scene, "index 0-2 or index 15-16"), [0, 1, 2, 15, 16]);
});

test("not, and, or: 'and' binds tighter than 'or', and parentheses group", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "not protein"), [9, 10, 11, 12, 13, 14, 15, 16]);
  assert.deepEqual(picks(scene, "not not water"), [9, 10, 11]);
  assert.deepEqual(picks(scene, "water or ion and elem Na"), [9, 10, 11, 12]);
  assert.deepEqual(picks(scene, "(water or ion) and elem Na"), [12]);
  assert.deepEqual(picks(scene, "not water and not protein"), [12, 13, 14, 15, 16]);
  assert.deepEqual(picks(scene, "not (water or protein)"), [12, 13, 14, 15, 16]);
  assert.deepEqual(picks(scene, "ligand or ion"), [12, 13, 14, 15, 16]);
  assert.deepEqual(picks(scene, "water and ion"), []);
  assert.deepEqual(picks(scene, "((water))"), [9, 10, 11]);
  assert.deepEqual(picks(scene, "(resn MOL)and(elem P)"), [15]);
  assert.deepEqual(picks(scene, "protein and chain A and name CA or index 16"), [1, 5, 16]);
});

test("byres takes every atom of each residue with an atom selected", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "byres name O"), [0, 1, 2, 3, 9, 10, 11]);
  assert.deepEqual(picks(scene, "byres index 14"), [13, 14, 15]);
  assert.deepEqual(picks(scene, "byres none"), []);
  // byres applies to the unary that follows it, so 'and' takes the result.
  assert.deepEqual(picks(scene, "byres name O and elem H"), [10, 11]);
  assert.deepEqual(picks(scene, "byres (name O and elem H)"), []);
});

test("within D of X: every atom at most D Å from an atom of X, X's own included", () => {
  const scene = sample();
  // WAT O at x = 10: its H are 0.98 away, GLY C2 (7.5) 2.5, GLY CA (6) and MOL C1 (14) 4, MOL P 4.27.
  assert.deepEqual(picks(scene, "within 2.5 of index 9"), [6, 9, 10, 11]);
  assert.deepEqual(picks(scene, "within 2.49 of index 9"), [9, 10, 11]);
  assert.deepEqual(picks(scene, "within 4 of index 9"), [5, 6, 9, 10, 11, 13]);
  assert.deepEqual(picks(scene, "within 0 of index 9"), [9]);
  assert.deepEqual(picks(scene, "within 0 of none"), []);
  assert.deepEqual(picks(scene, "within 1000 of index 0"), [...Array(17).keys()]);
  assert.deepEqual(picks(scene, "within 1.5 of resn MOL"), [13, 14, 15]);
  assert.deepEqual(picks(scene, "within 1.7 of resn MOL"), [13, 14, 15]);
  assert.deepEqual(picks(scene, "within .5 of name Na+"), [12]);
  assert.deepEqual(picks(scene, "within 5. of name Na+"), [12]);
  // 'within' takes the unary after 'of': here 'and' applies to its result.
  assert.deepEqual(picks(scene, "within 4 of index 9 and not water"), [5, 6, 13]);
  assert.deepEqual(picks(scene, "within 4 of (index 9 and not water)"), []);
  assert.deepEqual(picks(scene, "byres within 1 of index 9"), [9, 10, 11]);
  assert.deepEqual(picks(scene, "byres within 2.6 of index 9"), [4, 5, 6, 9, 10, 11]);
});

test("within uses the scene's current positions", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "within 3 of name Na+"), [12]);
  scene.positions.set([31, 0, 0], 16 * 3); // the CA ion moves next to the sodium
  assert.deepEqual(picks(scene, "within 3 of name Na+"), [12, 16]);
});

test("within finds the same atoms as all pairs, through its grid", () => {
  // Points on a jittered lattice spanning several cells, with sources scattered among them.
  const atoms: AtomSpec[] = [];
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 1500; i++) {
    const at: [number, number, number] = [random() * 40 - 20, random() * 30, random() * 12 + 100];
    atoms.push(atom(i % 50 === 0 ? "S" : "X", "RES", Math.floor(i / 5), "", 6, "other", at));
  }
  const scene = sceneOf(atoms);
  for (const d of [0.5, 1, 2.75, 6]) {
    const got = selectAtoms(scene, `within ${d} of name S`);
    const p = scene.positions;
    for (let i = 0; i < atoms.length; i++) {
      let near = 0;
      for (let j = 0; j < atoms.length && !near; j += 50) {
        const dx = p[i * 3] - p[j * 3], dy = p[i * 3 + 1] - p[j * 3 + 1], dz = p[i * 3 + 2] - p[j * 3 + 2];
        if (dx * dx + dy * dy + dz * dz <= d * d) near = 1;
      }
      assert.equal(got[i], near, `within ${d}: atom ${i}`);
    }
  }
});

test("selections ignore the style: every atom can be selected", () => {
  const scene = sample();
  // Hydrogens, water and ions are hidden by default; they are selected all the same.
  assert.deepEqual(picks(scene, "elem H"), [10, 11]);
  assert.deepEqual(picks(scene, "water or ion"), [9, 10, 11, 12, 16]);
});

test("evaluateSelection gives a mask of one byte per atom, and a parse can be evaluated on several scenes", () => {
  const parsed = parseSelection("resn WAT");
  const a = sample();
  const mask = evaluateSelection(parsed, a);
  assert.ok(mask instanceof Uint8Array);
  assert.equal(mask.length, 17);
  assert.deepEqual(Array.from(mask), [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0]);
  const b = sceneOf([atom("O", "WAT", 7, "", 8, "water", [0, 0, 0]), atom("C", "LIG", 8, "", 6, "ligand", [1, 0, 0])]);
  assert.deepEqual(Array.from(evaluateSelection(parsed, b)), [1, 0]);
});

test("the summary counts the atoms selected and the residues with a selected atom", () => {
  const scene = sample();
  assert.deepEqual(selectionSummary(scene, selectAtoms(scene, "name O")), { atoms: 2, residues: 2 });
  assert.deepEqual(selectionSummary(scene, selectAtoms(scene, "protein")), { atoms: 9, residues: 3 });
  assert.deepEqual(selectionSummary(scene, selectAtoms(scene, "all")), { atoms: 17, residues: 7 });
  assert.deepEqual(selectionSummary(scene, selectAtoms(scene, "none")), { atoms: 0, residues: 0 });
});

test("errors carry a message and the position of the offending token", () => {
  const cases: [string, number, RegExp][] = [
    ["", 0, /empty/],
    ["   ", 3, /empty/],
    ["and protein", 0, /unknown word 'and'/],
    ["of", 0, /unknown word 'of'/],
    ["resn", 4, /'resn' needs at least one value/],
    ["resn and water", 5, /needs at least one value/],
    ["(name) or water", 5, /needs at least one value/],
    ["water or NAME", 13, /'NAME' needs at least one value/],
    ["resi 1-x", 5, /'1-x' is not a number or a range/],
    ["resi x", 5, /not a number or a range/],
    ["index 1.5", 6, /not a number or a range/],
    ["resi 3-1", 5, /ends before it starts/],
    ["index 2 5-4", 8, /ends before it starts/],
    ["resi 9007199254740993-9007199254740992", 5, /ends before it starts/],
    ["within of protein", 7, /'of' is not a distance/],
    ["within -1 of protein", 7, /not a distance/],
    ["within 1e3 of protein", 7, /not a distance/],
    ["within", 6, /needs a distance/],
    ["within 5 protein", 9, /expected 'of'/],
    ["within 5", 8, /expected 'of'/],
    ["within 5 of", 11, /ends too soon/],
    ["(protein", 8, /unbalanced '\('/],
    ["((protein) or water", 19, /unbalanced '\('/],
    ["(protein water)", 9, /expected '\)', found 'water'/],
    ["protein )", 8, /unbalanced '\)'/],
    ["()", 1, /unknown word '\)'/],
    ["protein and", 11, /ends too soon/],
    ["not", 3, /ends too soon/],
    ["protein water", 8, /unexpected 'water' after a complete selection/],
    ["all none", 4, /unexpected 'none'/],
  ];
  for (const [text, position, message] of cases) {
    const e = failure(text);
    assert.equal(e.position, position, `'${text}': ${e.message} at ${e.position}`);
    assert.match(e.message, message, `'${text}'`);
  }
});

test("an unknown word parses as a set term; evaluated without that set, it gives the unknown word's error at it", () => {
  const scene = sample();
  assert.deepEqual(parseSelection("foo"), { kind: "set", name: "foo", position: 0 });
  assert.deepEqual(parseSelection("protein and foo"),
    { kind: "and", terms: [{ kind: "category", name: "protein" }, { kind: "set", name: "foo", position: 12 }] });
  for (const [text, position] of [["foo", 0], ["protein and foo", 12]] as [string, number][]) {
    assert.throws(() => selectAtoms(scene, text), (e: unknown) => e instanceof SelectionError && e.position === position
      && e.message === "unknown word 'foo' where a selection starts", text);
  }
});

test("set terms parse wherever a selection starts, keeping the name as written and where it starts", () => {
  assert.deepEqual(parseSelection("not Pocket"), { kind: "not", of: { kind: "set", name: "Pocket", position: 4 } });
  assert.deepEqual(parseSelection("byres within 5 of (lig_2)"),
    { kind: "byres", of: { kind: "within", distance: 5, of: { kind: "set", name: "lig_2", position: 19 } } });
  assert.deepEqual(parseSelection("a or b"),
    { kind: "or", terms: [{ kind: "set", name: "a", position: 0 }, { kind: "set", name: "b", position: 5 }] });
});

test("set terms evaluate to the context's masks, by name in any case; the masks are not changed", () => {
  const scene = sample();
  const site = new Uint8Array(17), lig = new Uint8Array(17);
  site.set([1, 1], 7); // atoms 7 and 8: chain B
  lig.set([1, 1, 1], 13); // the ligand
  const sets = new Map([["site", site], ["lig", lig]]);
  const picked = (text: string) => Array.from(evaluateSelection(parseSelection(text), scene, { sets }).entries())
    .filter(([, v]) => v).map(([i]) => i);
  assert.deepEqual(picked("site"), [7, 8]);
  assert.deepEqual(picked("SITE"), [7, 8]);
  assert.deepEqual(picked("Site or Lig"), [7, 8, 13, 14, 15]);
  assert.deepEqual(picked("site and name CA"), [7]);
  assert.deepEqual(picked("not lig and not protein"), [9, 10, 11, 12, 16]);
  const mask = evaluateSelection(parseSelection("site"), scene, { sets });
  assert.notEqual(mask, site);
  mask.fill(0);
  assert.deepEqual(picked("site"), [7, 8]);
  // With `selected` too.
  assert.deepEqual(Array.from(evaluateSelection(parseSelection("selected or lig"), scene, { selected: site, sets }))
    .flatMap((v, i) => (v ? [i] : [])), [7, 8, 13, 14, 15]);
});

test("a set term without that set, or with a mask of another length, is the unknown word's error at it", () => {
  const scene = sample();
  const cases: [string, number][] = [["site", 0], ["not site", 4], ["(index 1) or  Site", 14],
    ["protein and bymol (site)", 19], ["within 5 of site", 12]];
  for (const context of [undefined, {}, { sets: new Map() }, { sets: new Map([["other", new Uint8Array(17)]]) },
    { sets: new Map([["site", new Uint8Array(16)]]) }, { selected: new Uint8Array(17) }]) {
    for (const [text, position] of cases) {
      assert.throws(() => evaluateSelection(parseSelection(text), scene, context), (e: unknown) => {
        assert.ok(e instanceof SelectionError);
        assert.equal(e.position, position, text);
        assert.match(e.message, /^unknown word '(site|Site)' where a selection starts$/);
        return true;
      });
    }
  }
});

test("the language's words are no set terms: they are refused where they were", () => {
  const cases: [string, number, RegExp][] = [
    ["and", 0, /unknown word 'and'/],
    ["or protein", 0, /unknown word 'or'/],
    ["OF", 0, /unknown word 'OF'/],
    ["protein and )", 12, /unknown word '\)'/],
    ["resn", 4, /needs at least one value/],
    ["within", 6, /needs a distance/],
    ["not", 3, /ends too soon/],
    ["site lig", 5, /unexpected 'lig' after a complete selection/],
    ["site )", 5, /unbalanced '\)'/],
  ];
  for (const [text, position, message] of cases) {
    const e = failure(text);
    assert.equal(e.position, position, `'${text}': ${e.message} at ${e.position}`);
    assert.match(e.message, message, `'${text}'`);
  }
  // Every other word of the language parses as itself, never as a set.
  for (const word of ["all", "none", "selected", "protein", "water", "helix", "coil", "ALL"]) {
    assert.notEqual(parseSelection(word).kind, "set", word);
  }
});

test("selectAtoms throws the parse's SelectionError", () => {
  const scene = sample();
  assert.throws(() => selectAtoms(scene, "resi 1-x"), (e: unknown) => e instanceof SelectionError && e.position === 5);
});

/** 0-2: rec (ALA 1 A, protein), 3-4: dock_1 (MOL 1, ligand), 5-6: dock_2 (MOL 1, ligand), as three objects. */
function objects(): Scene {
  const rec = sceneOf([
    atom("N", "ALA", 1, "A", 7, "protein", [0, 0, 0]),
    atom("CA", "ALA", 1, "A", 6, "protein", [1.5, 0, 0]),
    atom("C", "ALA", 1, "A", 6, "protein", [3, 0, 0]),
  ]);
  const dock = (x: number) => sceneOf([
    atom("C1", "MOL", 1, "", 6, "ligand", [x, 0, 0]),
    atom("O1", "MOL", 1, "", 8, "ligand", [x + 1.2, 0, 0]),
  ]);
  return composeScenes([{ name: "rec", scene: rec }, { name: "dock_1", scene: dock(4) },
    { name: "dock_2", scene: dock(20) }]);
}

test("object selects the atoms of the objects named, exactly and case-sensitively", () => {
  const scene = objects();
  assert.deepEqual(picks(scene, "object rec"), [0, 1, 2]);
  assert.deepEqual(picks(scene, "object dock_1"), [3, 4]);
  assert.deepEqual(picks(scene, "object dock_2 rec"), [0, 1, 2, 5, 6]);
  assert.deepEqual(picks(scene, "OBJECT rec"), [0, 1, 2]);
  assert.deepEqual(picks(scene, "object Rec"), []);
  assert.deepEqual(picks(scene, "object dock"), []);
  assert.deepEqual(picks(scene, "object nothing"), []);
  assert.deepEqual(parseSelection("object dock* rec"), { kind: "object", values: ["dock*", "rec"] });
});

test("object takes '*' as names do", () => {
  const scene = objects();
  assert.deepEqual(picks(scene, "object dock*"), [3, 4, 5, 6]);
  assert.deepEqual(picks(scene, "object dock_2*"), [5, 6]);
  assert.deepEqual(picks(scene, "object *"), [...Array(7).keys()]);
  assert.deepEqual(picks(scene, "object Dock*"), []);
});

test("object combines with and, or, not, byres and within", () => {
  const scene = objects();
  assert.deepEqual(picks(scene, "object dock* and name O1"), [4, 6]);
  assert.deepEqual(picks(scene, "object rec or object dock_2"), [0, 1, 2, 5, 6]);
  assert.deepEqual(picks(scene, "not object rec"), [3, 4, 5, 6]);
  assert.deepEqual(picks(scene, "ligand and not object dock_1"), [5, 6]);
  assert.deepEqual(picks(scene, "byres index 3 and object dock*"), [3, 4]);
  // dock_1's C1 is 1 Å from rec's C; dock_2 is far from everything.
  assert.deepEqual(picks(scene, "within 1.5 of object rec"), [0, 1, 2, 3]);
  assert.deepEqual(picks(scene, "within 1.5 of object rec and not object rec"), [3]);
  assert.deepEqual(picks(scene, "within 3 of object dock_2 and not object dock_2"), []);
  assert.deepEqual(picks(scene, "(object dock_1 dock_2) and elem C"), [3, 5]);
});

test("object selects nothing on a scene without objects", () => {
  const scene = sample();
  assert.deepEqual(picks(scene, "object rec"), []);
  assert.deepEqual(picks(scene, "object *"), []);
  assert.deepEqual(picks(scene, "not object *"), [...Array(17).keys()]);
});

test("object needs at least one value", () => {
  const cases: [string, number][] = [["object", 6], ["object and protein", 7], ["(object) or water", 7],
    ["water or OBJECT", 15]];
  for (const [text, position] of cases) {
    const e = failure(text);
    assert.equal(e.position, position, `'${text}': ${e.message} at ${e.position}`);
    assert.match(e.message, /needs at least one value/, `'${text}'`);
  }
  assert.match(failure("object").message, /'object' needs at least one value/);
});

test("bychain, bymol and byobject parse as byres does, in any case", () => {
  assert.deepEqual(parseSelection("bychain index 1"), { kind: "bychain", of: { kind: "index", ranges: [[1, 1]] } });
  assert.deepEqual(parseSelection("BYMOL not all"), { kind: "bymol", of: { kind: "not", of: { kind: "all" } } });
  assert.deepEqual(parseSelection("byObject water or ion"),
    { kind: "or", terms: [{ kind: "byobject", of: { kind: "category", name: "water" } }, { kind: "category", name: "ion" }] });
  assert.deepEqual(parseSelection("bychain bymol byres none"),
    { kind: "bychain", of: { kind: "bymol", of: { kind: "byres", of: { kind: "none" } } } });
});

test("bychain takes every atom of each chain with an atom picked", () => {
  const scene = sample(); // chain A: 0-6, chain B: 7-8, no chain (''): 9-16
  assert.deepEqual(picks(scene, "bychain index 5"), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(picks(scene, "bychain index 8"), [7, 8]);
  assert.deepEqual(picks(scene, "bychain index 8 or index 0"), [0, 7, 8]); // bychain binds tighter than 'or'
  assert.deepEqual(picks(scene, "bychain (index 0 or index 7)"), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(picks(scene, "bychain resn WAT"), [9, 10, 11, 12, 13, 14, 15, 16]);
  assert.deepEqual(picks(scene, "bychain none"), []);
  assert.deepEqual(picks(scene, "not bychain chain A"), [7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
});

/** The sample with bonds: 0-1-2-3 and 4-5 (protein), 13-14-15 (the ligand); every other atom has no bond. */
function bonded(): Scene {
  const scene = sample();
  const bonds = new Uint32Array([1, 0, 2, 1, 2, 3, 5, 4, 14, 13, 15, 14]);
  return { ...scene, header: { ...scene.header, bonds: bonds.length / 2 }, bonds };
}

test("bymol takes every atom bonded to a picked atom, directly or through other atoms", () => {
  const scene = bonded();
  assert.deepEqual(picks(scene, "bymol index 3"), [0, 1, 2, 3]);
  assert.deepEqual(picks(scene, "bymol index 4"), [4, 5, 6]); // GLY 3's C2, unbonded, is of its residue's molecule
  assert.deepEqual(picks(scene, "bymol name CL1"), [13, 14, 15]);
  assert.deepEqual(picks(scene, "bymol index 12"), [12]); // a lone atom is its own molecule
  assert.deepEqual(picks(scene, "bymol (index 0 or index 15 or index 16)"), [0, 1, 2, 3, 13, 14, 15, 16]);
  assert.deepEqual(picks(scene, "bymol none"), []);
  // Evaluated again (its molecules cached), the same; another scene has its own molecules.
  assert.deepEqual(picks(scene, "bymol index 3"), [0, 1, 2, 3]);
  // Without bonds, each residue is still one molecule: ALA -5 (0-3), WAT 1 (9-11).
  assert.deepEqual(picks(sample(), "bymol index 3"), [0, 1, 2, 3]);
  assert.deepEqual(picks(sample(), "bymol index 10"), [9, 10, 11]);
  // Only the header's bonds are read: pairs after them (spare capacity) join nothing.
  const spare = { ...scene, bonds: new Uint32Array([...scene.bonds, 3, 4, 12, 13]) };
  assert.deepEqual(picks(spare, "bymol index 3"), [0, 1, 2, 3]);
  assert.deepEqual(picks(spare, "bymol index 12"), [12]);
});

/** A scene of these atoms with these bonds (pairs of atom indices). */
function withBonds(atoms: AtomSpec[], pairs: [number, number][]): Scene {
  const scene = sceneOf(atoms), bonds = new Uint32Array(pairs.flat());
  return { ...scene, header: { ...scene.header, bonds: pairs.length }, bonds };
}

test("bymol stops at the polymer's edge: a protein residue bonded to a ligand stays a molecule apart from it", () => {
  // 0-2: HIS 87 (A, protein), 3-5: CYS 88 (A, protein), 6-9: LIG 200 (A, ligand); the ligand's C1 bonded to CYS SG.
  const scene = withBonds([
    atom("N", "HIS", 87, "A", 7, "protein", [0, 0, 0]),
    atom("CA", "HIS", 87, "A", 6, "protein", [1.5, 0, 0]),
    atom("C", "HIS", 87, "A", 6, "protein", [3, 0, 0]),
    atom("N", "CYS", 88, "A", 7, "protein", [4.3, 0, 0]),
    atom("CA", "CYS", 88, "A", 6, "protein", [5.8, 0, 0]),
    atom("SG", "CYS", 88, "A", 16, "protein", [5.8, 1.8, 0]),
    atom("C1", "LIG", 200, "A", 6, "ligand", [5.8, 3.6, 0]),
    atom("C2", "LIG", 200, "A", 6, "ligand", [7.3, 3.6, 0]),
    atom("O1", "LIG", 200, "A", 8, "ligand", [8.5, 3.6, 0]),
    atom("N1", "LIG", 200, "A", 7, "ligand", [7.3, 5, 0]),
  ], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [7, 9]]);
  assert.deepEqual(picks(scene, "bymol index 6"), [6, 7, 8, 9]);
  assert.deepEqual(picks(scene, "bymol resn LIG"), [6, 7, 8, 9]);
  assert.deepEqual(picks(scene, "bymol index 5"), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(picks(scene, "bymol resn HIS"), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(picks(scene, "bymol (index 0 or index 9)"), [...Array(10).keys()]);
  // The bond is still the scene's: only the molecules change.
  assert.equal(scene.header.bonds, 9);
});

test("a metal ion bonded to two cysteines is its own molecule, and joins neither cysteine to the other", () => {
  // 0-1: CYS 10 (A), 2-3: CYS 40 (A), protein; 4: ZN 300 (ion), bonded to both SG.
  const scene = withBonds([
    atom("CA", "CYS", 10, "A", 6, "protein", [0, 0, 0]),
    atom("SG", "CYS", 10, "A", 16, "protein", [1.8, 0, 0]),
    atom("CA", "CYS", 40, "A", 6, "protein", [6, 0, 0]),
    atom("SG", "CYS", 40, "A", 16, "protein", [4.2, 0, 0]),
    atom("ZN", "ZN", 300, "A", 30, "ion", [3, 0, 0]),
  ], [[0, 1], [2, 3], [1, 4], [3, 4]]);
  assert.deepEqual(picks(scene, "bymol index 4"), [4]);
  assert.deepEqual(picks(scene, "bymol resn ZN"), [4]);
  assert.deepEqual(picks(scene, "bymol index 0"), [0, 1]);
  assert.deepEqual(picks(scene, "bymol index 3"), [2, 3]);
});

test("bonds between non-polymer atoms, and inside the polymer, join molecules as before", () => {
  // 0-1: NAG 1 and 2-3: NAG 2 (ligand), bonded together; 4: FE 3 (ion) bonded to NAG 2; 5-6: ALA 5 (protein) and
  // 7-8: DA 6 (nucleic), bonded together; 9: HOH 7 (water) bonded to the ion.
  const scene = withBonds([
    atom("C1", "NAG", 1, "B", 6, "ligand", [0, 0, 0]),
    atom("O4", "NAG", 1, "B", 8, "ligand", [1.4, 0, 0]),
    atom("C1", "NAG", 2, "B", 6, "ligand", [2.8, 0, 0]),
    atom("O1", "NAG", 2, "B", 8, "ligand", [4.2, 0, 0]),
    atom("FE", "FE", 3, "B", 26, "ion", [6, 0, 0]),
    atom("CA", "ALA", 5, "C", 6, "protein", [20, 0, 0]),
    atom("C", "ALA", 5, "C", 6, "protein", [21.5, 0, 0]),
    atom("P", "DA", 6, "C", 15, "nucleic", [23, 0, 0]),
    atom("OP1", "DA", 6, "C", 8, "nucleic", [24.5, 0, 0]),
    atom("O", "HOH", 7, "", 8, "water", [7.8, 0, 0]),
  ], [[0, 1], [1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [7, 8], [4, 9]]);
  assert.deepEqual(picks(scene, "bymol index 0"), [0, 1, 2, 3, 4, 9]);
  assert.deepEqual(picks(scene, "bymol (resn NAG and resi 2)"), [0, 1, 2, 3, 4, 9]);
  assert.deepEqual(picks(scene, "bymol index 5"), [5, 6, 7, 8]);
  assert.deepEqual(picks(scene, "bymol resn DA"), [5, 6, 7, 8]);
});

test("one residue is one molecule: a ligand whose atoms are in two pieces with no bond between them", () => {
  // 0-5: HEM 142 (A, ligand) in two pieces, 0-1-2-3 and 4-5, with no bond between them; 6: FE 143 (A, ion) bonded to
  // nothing; 7-8: HIS 87 (A, protein), its NE2 (8) bonded to the haem's 0.
  const scene = withBonds([
    atom("C1A", "HEM", 142, "A", 6, "ligand", [0, 0, 0]),
    atom("C2A", "HEM", 142, "A", 6, "ligand", [1.4, 0, 0]),
    atom("C3A", "HEM", 142, "A", 6, "ligand", [2.8, 0, 0]),
    atom("CAA", "HEM", 142, "A", 6, "ligand", [4.2, 0, 0]),
    atom("CBA", "HEM", 142, "A", 6, "ligand", [6.5, 0, 0]),
    atom("O1A", "HEM", 142, "A", 8, "ligand", [7.7, 0, 0]),
    atom("FE", "FE", 143, "A", 26, "ion", [0, 3, 0]),
    atom("CA", "HIS", 87, "A", 6, "protein", [0, -4, 0]),
    atom("NE2", "HIS", 87, "A", 7, "protein", [0, -2, 0]),
  ], [[0, 1], [1, 2], [2, 3], [4, 5], [7, 8], [8, 0]]);
  assert.deepEqual(picks(scene, "bymol index 0"), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(picks(scene, "bymol index 5"), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(picks(scene, "bymol resn HEM"), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(picks(scene, "bymol index 6"), [6]); // another residue, bonded to nothing: its own molecule
  assert.deepEqual(picks(scene, "bymol index 7"), [7, 8]);
});

test("byobject takes every atom of each object with an atom picked; on a scene without objects, every atom", () => {
  const scene = objects(); // rec: 0-2, dock_1: 3-4, dock_2: 5-6
  assert.deepEqual(picks(scene, "byobject index 4"), [3, 4]);
  assert.deepEqual(picks(scene, "byobject (index 0 or index 6)"), [0, 1, 2, 5, 6]);
  assert.deepEqual(picks(scene, "byobject within 1.5 of object rec"), [0, 1, 2, 3, 4]);
  assert.deepEqual(picks(scene, "byobject none"), []);
  assert.deepEqual(picks(sample(), "byobject index 0"), [...Array(17).keys()]);
  assert.deepEqual(picks(sample(), "byobject resn WAT"), [...Array(17).keys()]);
});

test("object and byobject read the owners: an atom is of the object that owns it, wherever its block is", () => {
  const scene = objects(); // rec: 0-2, dock_1: 3-4, dock_2: 5-6
  // dock_1's atoms owned by rec, as if moved to it: its block stays where it was.
  scene.atomOwners!.fill(0, 3, 5);
  scene.residueOwners!.fill(0, 1, 2);
  assert.deepEqual(picks(scene, "object rec"), [0, 1, 2, 3, 4]);
  assert.deepEqual(picks(scene, "object dock_1"), []);
  assert.deepEqual(picks(scene, "byobject index 4"), [0, 1, 2, 3, 4]);
  assert.deepEqual(picks(scene, "byobject index 6"), [5, 6]);
  assert.deepEqual(scene.header.blocks?.map((b) => b.start), [0, 3, 5]);
});

test("selected is the context's mask, combined as any term; it is not changed", () => {
  const scene = sample();
  const selected = new Uint8Array(17);
  selected.set([1, 1], 7); // atoms 7 and 8: chain B
  assert.deepEqual(parseSelection("not SELECTED"), { kind: "not", of: { kind: "selected", position: 4 } });
  const picked = (text: string) => Array.from(evaluateSelection(parseSelection(text), scene, { selected }).entries())
    .filter(([, v]) => v).map(([i]) => i);
  assert.deepEqual(picked("selected"), [7, 8]);
  assert.deepEqual(picked("selected or index 0"), [0, 7, 8]);
  assert.deepEqual(picked("selected and name CA"), [7]);
  assert.deepEqual(picked("not selected and protein"), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(picked("bychain (selected or resn GLY)"), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(picked("selected and not selected"), []);
  assert.deepEqual(Array.from(selected.entries()).filter(([, v]) => v).map(([i]) => i), [7, 8]);
  const mask = evaluateSelection(parseSelection("selected"), scene, { selected });
  assert.notEqual(mask, selected);
});

test("selected without a mask, or with one of another length, is an error at the word", () => {
  const scene = sample();
  const cases: [string, number][] = [["selected", 0], ["not selected", 4], ["(index 1) or  Selected", 14],
    ["protein and bymol (selected)", 19], ["within 5 of selected", 12]];
  for (const context of [undefined, {}, { selected: new Uint8Array(16) }, { selected: new Uint8Array(18) }]) {
    for (const [text, position] of cases) {
      assert.throws(() => evaluateSelection(parseSelection(text), scene, context), (e: unknown) => {
        assert.ok(e instanceof SelectionError, `${text}: ${e}`);
        assert.equal(e.message, "there is no selection", text);
        assert.equal(e.position, position, `${text}: at ${e.position}`);
        return true;
      });
    }
  }
  assert.throws(() => selectAtoms(scene, "selected or all"), (e: unknown) => e instanceof SelectionError && e.position === 0);
  // A selection without the term needs no mask.
  assert.deepEqual(picks(scene, "bychain index 8"), [7, 8]);
});

test("the new words' parse errors carry their position", () => {
  const cases: [string, number, RegExp][] = [
    ["bychain", 7, /'bychain' needs a selection after it/],
    ["protein and BYMOL", 17, /'BYMOL' needs a selection after it/],
    ["byobject", 8, /'byobject' needs a selection after it/],
    ["bymol (", 7, /ends too soon/],
    ["byobject )", 9, /unknown word '\)'/],
    ["selected protein", 9, /unexpected 'protein' after a complete selection/],
    ["(selected", 9, /unbalanced '\('/],
    ["selected selected", 9, /unexpected 'selected'/],
  ];
  for (const [text, position, message] of cases) {
    const e = failure(text);
    assert.equal(e.position, position, `'${text}': ${e.message} at ${e.position}`);
    assert.match(e.message, message, `'${text}'`);
  }
});

/**
 * Two antiparallel strands of six residues (N, CA, C, O each), 4.8 Å apart, C=O and N–H facing: 0-23 chain A
 * (residues 0-5), 24-47 chain B (residues 6-11); their residues 1-4 and 7-10 are sheet, the ends coil. Then 48-50 a
 * water by the sheet, 51-53 a water far from it.
 */
function strands(): Scene {
  const atoms: AtomSpec[] = [];
  const facing = (k: number) => (k % 2 === 0 ? 1 : -1);
  for (let k = 0; k < 6; k++) {
    const x = 3.4 * k, s = facing(k);
    atoms.push(atom("N", "ALA", k + 1, "A", 7, "protein", [x, 0, 0]),
      atom("CA", "ALA", k + 1, "A", 6, "protein", [x + 1.05, 0, 0.5 * s]),
      atom("C", "ALA", k + 1, "A", 6, "protein", [x + 2.1, 0, 0]),
      atom("O", "ALA", k + 1, "A", 8, "protein", [x + 2.1, 1.23 * s, 0]));
  }
  for (let m = 0; m < 6; m++) {
    const x = 3.4 * (5 - m), t = -facing(5 - m);
    atoms.push(atom("N", "ALA", m + 1, "B", 7, "protein", [x + 2.1, 4.8, 0]),
      atom("CA", "ALA", m + 1, "B", 6, "protein", [x + 1.05, 4.8, 0.5 * t]),
      atom("C", "ALA", m + 1, "B", 6, "protein", [x, 4.8, 0]),
      atom("O", "ALA", m + 1, "B", 8, "protein", [x, 4.8 + 1.23 * t, 0]));
  }
  for (const [resi, x] of [[1, 8.5], [2, 60]]) {
    atoms.push(atom("O", "WAT", resi, "", 8, "water", [x, 2.4, 3]),
      atom("H1", "WAT", resi, "", 1, "water", [x + 0.96, 2.4, 3]),
      atom("H2", "WAT", resi, "", 1, "water", [x - 0.24, 3.33, 3]));
  }
  return sceneOf(atoms);
}

const range = (from: number, to: number) => [...Array(to - from + 1).keys()].map((i) => i + from);

test("helix, sheet and coil parse as primaries, in any case; right after a field they are values", () => {
  assert.deepEqual(parseSelection("helix"), { kind: "helix" });
  assert.deepEqual(parseSelection("SHEET or Coil"), { kind: "or", terms: [{ kind: "sheet" }, { kind: "coil" }] });
  assert.deepEqual(parseSelection("helix and chain A"),
    { kind: "and", terms: [{ kind: "helix" }, { kind: "chain", values: ["A"] }] });
  assert.deepEqual(parseSelection("byres within 5 of sheet"),
    { kind: "byres", of: { kind: "within", distance: 5, of: { kind: "sheet" } } });
  assert.deepEqual(parseSelection("name helix CA"), { kind: "name", values: ["helix", "CA"] });
  assert.equal(failure("helix sheet").position, 6);
  assert.match(failure("coil coil").message, /unexpected 'coil'/);
});

test("helix, sheet and coil select every atom of the residues of that secondary structure", () => {
  const scene = strands();
  assert.deepEqual(picks(scene, "sheet"), [...range(4, 19), ...range(28, 43)]);
  assert.deepEqual(picks(scene, "coil"), [...range(0, 3), ...range(20, 27), ...range(44, 47)]);
  assert.deepEqual(picks(scene, "helix"), []);
  assert.deepEqual(picks(scene, "Sheet"), picks(scene, "sheet"));
  // Water is none of them.
  assert.deepEqual(picks(scene, "not (helix or sheet or coil)"), range(48, 53));
  assert.deepEqual(picks(scene, "helix and sheet"), []);
});

test("helix, sheet and coil combine as categories do", () => {
  const scene = strands();
  assert.deepEqual(picks(scene, "sheet and chain A"), range(4, 19));
  assert.deepEqual(picks(scene, "coil and chain B and name CA"), [25, 45]);
  assert.deepEqual(picks(scene, "protein and not sheet"), picks(scene, "coil"));
  assert.deepEqual(picks(scene, "byres within 5 of sheet and not protein"), range(48, 50));
  assert.deepEqual(picks(scene, "sheet or water"), [...range(4, 19), ...range(28, 43), ...range(48, 53)]);
  assert.deepEqual(picks(scene, "bychain sheet"), range(0, 47));
  // Another scene has its own residues' structures.
  assert.deepEqual(picks(sample(), "helix or sheet"), []);
  assert.deepEqual(picks(sample(), "coil"), [0, 1, 2, 3]);
});

test("numbers: NUMBER is a decimal >= 0, ranges are integers N or N-M with M >= N", () => {
  for (const text of ["within 3 of all", "within 3. of all", "within .5 of all", "within 0.25 of all", "within 0 of all"]) {
    assert.doesNotThrow(() => parseSelection(text), text);
  }
  for (const text of ["within . of all", "within 3.5.1 of all", "within +3 of all"]) {
    assert.throws(() => parseSelection(text), SelectionError, text);
  }
  assert.deepEqual(parseSelection("resi -5-3"), { kind: "resi", ranges: [[-5, 3]] });
  assert.deepEqual(parseSelection("index 7"), { kind: "index", ranges: [[7, 7]] });
  assert.deepEqual(parseSelection("resi -3--1 4"), { kind: "resi", ranges: [[-3, -1], [4, 4, 0]] });
  assert.deepEqual(parseSelection("within 2.5 of all"), { kind: "within", distance: 2.5, of: { kind: "all" } });
});
