// The selection language: a text that picks atoms of a scene by name, residue, number, chain, element, index,
// molecule type, secondary structure, distance, residue and object.
//
//   selection := or
//   or        := and ('or' and)*
//   and       := unary ('and' unary)*
//   unary     := 'not' unary | 'byres' unary | 'bychain' unary | 'bymol' unary | 'byobject' unary
//              | 'within' NUMBER 'of' unary | primary
//   primary   := '(' or ')' | 'all' | 'none' | 'selected' | CATEGORY | STRUCTURE | FIELD value+ | SET
//   STRUCTURE := helix | sheet | coil
//   FIELD     := name | resn | chain | elem | resi | index | object
//   SET       := any other word shaped as a set's name (SET_NAME: a letter, then letters, digits or '_')
//
// A word where a selection starts that is none of the language's words (SELECTION_WORDS: all, none, selected, and, or,
// not, of, within, byres, bychain, bymol, byobject, the categories, the structures and the fields) and has a name's
// shape is a set term: the name of a set, matched in any case. It parses whether or not such a set exists; evaluating
// it gives the mask of the context's set of that name, and with none (or one whose length is not the scene's atom
// count) throws "unknown word 'X' where a selection starts" at the word, so a typo is still refused there. Any other
// word ('blue,', '3x') is refused while parsing, as before.
//
// A field's first value may be any word but those that join or widen (NEVER_VALUES). After it, another word of the
// language, or '(', is a forgotten 'and', and refused at it ('name CA within 5 of ligand'); so is, in what a person
// writes, a set's name that nothing in the scene has as a value ('chain A site': swallowedSet).
// helix, sheet and coil select every atom of the protein residues of that secondary structure (core/secondary.ts:
// DSSP, computed once per scene); they combine as categories do ('helix and chain A', 'byres within 5 of sheet'), but
// they are not categories.
// A value of 'resi' names a residue as its file does: '221' the one of that number without an insertion code, '221A' the
// one with it (upper and lower case are two); a range, '184-221', every residue of those numbers, whatever their codes.
// A range with a letter is refused.
// 'object' selects the atoms of the objects of a composed scene (core/objects.ts) by name, matched as names are;
// on a scene without objects it selects nothing. 'selected' is the mask the caller gives (evaluateSelection's
// context); without one it is an error. byres, bychain, bymol and byobject widen to every atom of each residue, chain,
// molecule (atoms joined by bonds, directly or not) and object that has a picked atom; byobject, on a scene without
// objects, picks every atom.
// A molecule stops at the polymer's edge: a bond between an atom of a polymer residue (the categories protein and
// nucleic) and an atom of a non-polymer residue (ligand, ion, water, lipid, other) is drawn, but does not join their
// molecules. So a haem bonded to its globin's histidine, or a covalent inhibitor bonded to a cysteine, is a molecule of
// its own; bonds inside the polymer, and bonds between non-polymer atoms, join molecules. One residue is one molecule:
// its atoms belong to one molecule whether or not the bonds found join them (a haem's propionate ends too far from the
// rest for a bond); categories are per residue, so this never crosses the polymer's edge.
import type { Scene } from "./scene.ts";
import { SS_COIL, SS_HELIX, SS_SHEET, secondaryStructure } from "./secondary.ts";

/** A copy of src/vitrall/elements.py's SYMBOLS: the index is the atomic number. */
export const SYMBOLS = ("X H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As " +
  "Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb " +
  "Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn").split(" ");

/** The molecule types a selection can name (a scene's header.categories are among them). */
export const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** The secondary structures a selection can name, and their codes in secondaryStructure. */
const STRUCTURES = { helix: SS_HELIX, sheet: SS_SHEET, coil: SS_COIL } as const;
type Structure = keyof typeof STRUCTURES;

export const FIELDS = ["name", "resn", "chain", "elem", "resi", "index", "object"] as const;
type Field = (typeof FIELDS)[number];

/** The words that join or widen selections, in lower case: never a field's value, so no object is named by one. */
export const NEVER_VALUES: readonly string[] = ["and", "or", "not", "of", "within", "byres", "bychain", "bymol", "byobject"];
const TERMS: readonly string[] = ["all", "none", "selected", ...CATEGORIES, ...Object.keys(STRUCTURES)]; // whole selections

/** The words of the selection language, in lower case: no set is named by one. */
export const SELECTION_WORDS: readonly string[] = [...TERMS, ...NEVER_VALUES, ...FIELDS];

/** The shape of a set's name: a letter, then letters, digits or '_' (session/set_names.ts caps its length). */
export const SET_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** The error of a word where a selection starts that is neither a word of the language nor a set's name. */
function unknownWord(word: string, position: number): SelectionError {
  return new SelectionError(`unknown word '${word}' where a selection starts`, position);
}

/** The numbers from one to another, both in. With `own`, of a residue named alone, only those whose insertion code is that
 * character's (0: those without one); an index never has it. */
export type NumberRange = [from: number, to: number, own?: number];

/** A parsed selection. */
export type Selection =
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "not"; of: Selection }
  | { kind: "selected"; position: number }
  /** A set's name as written, and where it starts in the text. */
  | { kind: "set"; name: string; position: number }
  | { kind: "byres" | "bychain" | "bymol" | "byobject"; of: Selection }
  | { kind: "within"; distance: number; of: Selection }
  | { kind: "and"; terms: Selection[] }
  | { kind: "or"; terms: Selection[] }
  | { kind: "category"; name: string }
  | { kind: Structure }
  | { kind: "name" | "resn" | "chain" | "object"; values: string[] }
  | { kind: "elem"; values: string[] }
  | { kind: "resi" | "index"; ranges: NumberRange[] };

/** A selection that cannot be parsed: what is wrong, and the character position of the offending token. */
export class SelectionError extends Error {
  /** Where the offending token starts in the text; the text's length when the text ended too soon. */
  position: number;

  constructor(message: string, position: number) {
    super(message);
    this.name = "SelectionError";
    this.position = position;
  }
}

export interface Token {
  text: string;
  position: number;
}

/** '(' and ')' are tokens on their own; the rest of the text is split on whitespace. */
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let start = -1;
  const end = (i: number) => {
    if (start >= 0) tokens.push({ text: text.slice(start, i), position: start });
    start = -1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === ")") {
      end(i);
      tokens.push({ text: c, position: i });
    } else if (/\s/.test(c)) {
      end(i);
    } else if (start < 0) {
      start = i;
    }
  }
  end(text.length);
  return tokens;
}

/** N or N-M, each number with the letter after it. */
const RANGE = /^(-?\d+)([A-Za-z]?)(?:-(-?\d+)([A-Za-z]?))?$/;
const NUMBER = /^(\d+(\.\d*)?|\.\d+)$/;

/** A value of `resi` or `index`; only a residue named alone may have a letter. */
function rangeOf(field: "resi" | "index", { text, position }: Token): NumberRange {
  const [, from, letter, to, last] = RANGE.exec(text) ?? [];
  if (from === undefined || (field === "index" && (letter || last))) {
    throw new SelectionError(`'${text}' is not a number or a range N-M`, position);
  }
  if (to === undefined) return field === "index" ? [Number(from), Number(from)]
    : [Number(from), Number(from), letter ? letter.charCodeAt(0) : 0];
  // The endpoints are compared exactly (as integers of any size), before they become numbers.
  const back = BigInt(to) < BigInt(from);
  if (letter || last) { // said first, with the range to write in order: what is written then is one
    throw new SelectionError(`the range '${text}' has a letter: write ${back ? `${to}-${from}` : `${from}-${to}`}, which takes `
      + "every residue of those numbers, whatever its letter", position);
  }
  if (back) throw new SelectionError(`the range '${text}' ends before it starts`, position);
  return [Number(from), Number(to)];
}

/** Parse a selection's text; throws a SelectionError if it is not one. */
export function parseSelection(text: string): Selection {
  return parse(text);
}

/** parseSelection, telling `onField` each field as it is read, in order: its word and its values. */
export function parse(text: string, onField?: (field: Token, values: readonly Token[]) => void): Selection {
  const tokens = tokenize(text);
  let k = 0;
  const peek = (): Token | undefined => tokens[k];
  const word = (t: Token | undefined) => t?.text.toLowerCase();
  const at = (t: Token | undefined) => (t ? t.position : text.length);

  if (tokens.length === 0) throw new SelectionError("empty selection", text.length);

  const or = (): Selection => {
    const terms = [and()];
    while (word(peek()) === "or") {
      k++;
      terms.push(and());
    }
    return terms.length === 1 ? terms[0] : { kind: "or", terms };
  };

  const and = (): Selection => {
    const terms = [unary()];
    while (word(peek()) === "and") {
      k++;
      terms.push(unary());
    }
    return terms.length === 1 ? terms[0] : { kind: "and", terms };
  };

  const unary = (): Selection => {
    const w = word(peek());
    if (w === "not" || w === "byres" || w === "bychain" || w === "bymol" || w === "byobject") {
      const t = peek()!;
      k++;
      if (!peek() && w !== "not" && w !== "byres") {
        throw new SelectionError(`'${t.text}' needs a selection after it`, text.length);
      }
      return { kind: w, of: unary() };
    }
    if (w === "within") {
      k++;
      const number = peek();
      if (!number) throw new SelectionError("'within' needs a distance", text.length);
      if (!NUMBER.test(number.text)) throw new SelectionError(`'${number.text}' is not a distance`, number.position);
      k++;
      const of = peek();
      if (word(of) !== "of") {
        throw new SelectionError(`expected 'of' after 'within ${number.text}'${of ? `, found '${of.text}'` : ""}`, at(of));
      }
      k++;
      return { kind: "within", distance: Number(number.text), of: unary() };
    }
    return primary();
  };

  const primary = (): Selection => {
    const t = peek();
    if (!t) throw new SelectionError("the selection ends too soon", text.length);
    if (t.text === "(") {
      k++;
      const inner = or();
      const close = peek();
      if (!close) throw new SelectionError("unbalanced '(': missing ')'", text.length);
      if (close.text !== ")") throw new SelectionError(`expected ')', found '${close.text}'`, close.position);
      k++;
      return inner;
    }
    const w = t.text.toLowerCase();
    if (w === "all" || w === "none") {
      k++;
      return { kind: w };
    }
    if (w === "selected") {
      k++;
      return { kind: "selected", position: t.position };
    }
    if (CATEGORIES.includes(w)) {
      k++;
      return { kind: "category", name: w };
    }
    if (Object.hasOwn(STRUCTURES, w)) {
      k++;
      return { kind: w as Structure };
    }
    if ((FIELDS as readonly string[]).includes(w)) {
      k++;
      return field(w as Field, t);
    }
    // The language's other words (and, or, of: not, within and the by-words are read before) and any word not shaped as
    // a set's name (')' among them) are refused.
    if (!SET_NAME.test(t.text) || SELECTION_WORDS.includes(w)) throw unknownWord(t.text, t.position);
    k++;
    return { kind: "set", name: t.text, position: t.position };
  };

  /** A field's values: the tokens that follow it, up to the next 'and' or 'or', ')' or the end; at least one. */
  const field = (f: Field, token: Token): Selection => {
    const values: Token[] = [];
    for (let t = peek(); t && t.text !== ")" && word(t) !== "and" && word(t) !== "or"; t = peek()) {
      const w = word(t)!;
      if (values.length === 0 && NEVER_VALUES.includes(w)) break;
      if (values.length > 0 && (w === "(" || SELECTION_WORDS.includes(w))) {
        const named = f === "name" || f === "resn" || f === "chain" || f === "object";
        throw new SelectionError(`'${t.text}' after '${[token, ...values].map((v) => v.text).join(" ")}': write 'and' ${
          w === "of" ? "in its place" : "before it"}${
          named && TERMS.includes(w) ? `, or 'or ${token.text} ${t.text}' if it is a value` : ""}`, t.position);
      }
      values.push(t);
      k++;
    }
    if (values.length === 0) throw new SelectionError(`'${token.text}' needs at least one value`, at(peek()));
    onField?.(token, values);
    if (f === "resi" || f === "index") return { kind: f, ranges: values.map((v) => rangeOf(f, v)) };
    return { kind: f, values: values.map((v) => v.text) };
  };

  const selection = or();
  const left = peek();
  if (left) {
    throw new SelectionError(left.text === ")" ? "unbalanced ')'" : `unexpected '${left.text}' after a complete selection`,
      left.position);
  }
  return selection;
}

/**
 * What is wrong with a set's name read as one more value of a field, which would drop it: in name, resn, chain, elem and
 * object, a value after the first that is the name of one of the sets (in any case; `sets` by names in lower case) and
 * that nothing in the scene has. The error is at the word; null when there is none, or the text is not a selection. For a
 * text a person writes: one kept with its atoms, or a session's line, was read before the sets there are now.
 */
export function swallowedSet(text: string, scene: Scene, sets: { has(name: string): boolean }): SelectionError | null {
  const fields: [Token, readonly Token[]][] = [];
  try {
    parse(text, (field, values) => fields.push([field, values]));
  } catch {
    return null;
  }
  for (const [field, values] of fields) {
    const kind = field.text.toLowerCase();
    if (kind === "resi" || kind === "index") continue;
    for (let k = 1; k < values.length; k++) {
      const { text: value, position } = values[k];
      if (!sets.has(value.toLowerCase())) continue;
      if (evaluateSelection({ kind, values: [value] } as Selection, scene).includes(1)) continue;
      const before = [field, ...values.slice(0, k)].map((t) => t.text).join(" ");
      return new SelectionError(`'${value}' after '${before}' is a set: write 'and' before it`, position);
    }
  }
  return null;
}

/** Which entries of a name table match the values: exactly, case-sensitively, or by prefix for a value ending in '*'. */
export function matchTable(table: readonly string[], values: readonly string[]): Uint8Array {
  const out = new Uint8Array(table.length);
  for (const v of values) {
    if (v.endsWith("*")) {
      const prefix = v.slice(0, -1);
      for (let j = 0; j < table.length; j++) if (table[j].startsWith(prefix)) out[j] = 1;
    } else {
      for (let j = 0; j < table.length; j++) if (table[j] === v) out[j] = 1;
    }
  }
  return out;
}

/** The residues of these numbers, marked. */
function residuesNumbered(scene: Scene, ranges: readonly NumberRange[]): Uint8Array {
  const marked = new Uint8Array(scene.header.residues), numbers = scene.residueNumbers;
  const codes = scene.insertions ?? new Uint8Array(marked.length);
  for (let n = 0; n < marked.length; n++) {
    for (const [from, to, own] of ranges) {
      if (numbers[n] >= from && numbers[n] <= to && (own === undefined || codes[n] === own)) {
        marked[n] = 1;
        break;
      }
    }
  }
  return marked;
}

/** Each atom of each residue marked. */
function atomsOfResidues(scene: Scene, residues: Uint8Array): Uint8Array {
  const n = scene.header.atoms, out = new Uint8Array(n), index = scene.residueIndex;
  for (let i = 0; i < n; i++) out[i] = residues[index[i]];
  return out;
}

/** Cells of the grid of within at most this many: a larger grid gets larger cells. */
const MAX_CELLS = 1 << 21;

/** Every atom at most d Å from an atom of the source (its own atoms included), through a uniform grid of the sources. */
function within(scene: Scene, source: Uint8Array, d: number): Uint8Array {
  const n = scene.header.atoms, p = scene.positions;
  const out = new Uint8Array(n);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (!source[i]) continue;
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    count++;
    lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y); lo[2] = Math.min(lo[2], z);
    hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y); hi[2] = Math.max(hi[2], z);
  }
  // Cells of about d (at least 1 Å), a hair wider so that a source within d is always in a neighbouring cell.
  let cell = Math.max(d, 1) * (1 + 1e-6);
  const dims = () => [0, 1, 2].map((k) => Math.floor((hi[k] - lo[k]) / cell) + 1);
  let [nx, ny, nz] = count ? dims() : [0, 0, 0];
  while (nx * ny * nz > MAX_CELLS) {
    cell *= 1.25;
    [nx, ny, nz] = dims();
  }
  const cellOf = (v: number, k: number) => Math.floor((v - lo[k]) / cell);
  // The sources sorted by cell (a counting sort): cell c holds coords[start[c] .. start[c + 1]).
  const start = new Int32Array(nx * ny * nz + 1);
  const cells = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!source[i]) continue;
    out[i] = 1;
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const c = (cellOf(x, 0) * ny + cellOf(y, 1)) * nz + cellOf(z, 2);
    cells[i] = c;
    start[c + 1]++;
  }
  if (count === 0) return out;
  for (let c = 0; c < nx * ny * nz; c++) start[c + 1] += start[c];
  const fill = start.slice(0, -1);
  const coords = new Float64Array(count * 3);
  for (let i = 0; i < n; i++) {
    const c = cells[i];
    if (c < 0) continue;
    const j = fill[c]++ * 3;
    coords[j] = p[i * 3];
    coords[j + 1] = p[i * 3 + 1];
    coords[j + 2] = p[i * 3 + 2];
  }
  const d2 = d * d;
  for (let i = 0; i < n; i++) {
    if (out[i]) continue;
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    // Outside the sources' bounds grown by d (or not a number): nothing is near enough.
    if (!(x >= lo[0] - d && x <= hi[0] + d && y >= lo[1] - d && y <= hi[1] + d && z >= lo[2] - d && z <= hi[2] + d)) {
      continue;
    }
    const cx = cellOf(x, 0), cy = cellOf(y, 1), cz = cellOf(z, 2);
    const x0 = Math.max(cx - 1, 0), x1 = Math.min(cx + 1, nx - 1);
    const y0 = Math.max(cy - 1, 0), y1 = Math.min(cy + 1, ny - 1);
    const z0 = Math.max(cz - 1, 0), z1 = Math.min(cz + 1, nz - 1);
    search: for (let a = x0; a <= x1; a++) {
      for (let b = y0; b <= y1; b++) {
        const row = (a * ny + b) * nz;
        for (let j = start[row + z0] * 3, e = start[row + z1 + 1] * 3; j < e; j += 3) {
          const dx = x - coords[j], dy = y - coords[j + 1], dz = z - coords[j + 2];
          if (dx * dx + dy * dy + dz * dz <= d2) {
            out[i] = 1;
            break search;
          }
        }
      }
    }
  }
  return out;
}

/** A scene's molecules: for each atom the number of its molecule (from 0), and how many molecules there are. */
interface Molecules {
  of: Int32Array;
  count: number;
}

/** The molecules of each scene evaluated with bymol, computed once per scene. */
const MOLECULES = new WeakMap<Scene, Molecules>();

/** The categories of polymer residues; every other category is a non-polymer's. */
const POLYMERS = ["protein", "nucleic"];

/**
 * The scene's molecules: the connected components of its bonds, an atom with no bond its own molecule. A bond between
 * an atom of a polymer residue (protein, nucleic) and an atom of a non-polymer residue (ligand, ion, water, lipid,
 * other) joins nothing: molecules stop at the polymer's edge (the bond is still drawn). One residue is one molecule:
 * the atoms of one residue (residueIndex) are joined whether or not the bonds found join them.
 */
function molecules(scene: Scene): Molecules {
  const cached = MOLECULES.get(scene);
  if (cached) return cached;
  // Only the header's bonds are read: the array may have spare capacity after them.
  const n = scene.header.atoms, bonds = scene.bonds, pairs = Math.min(scene.header.bonds, bonds.length >> 1);
  // Whether each category code (an index into the header's categories) is a polymer's.
  const categories = scene.categories, polymer = new Uint8Array(256);
  scene.header.categories.forEach((name, k) => {
    if (k < polymer.length && POLYMERS.includes(name)) polymer[k] = 1;
  });
  // Union-find, by size and with path halving.
  const parent = new Int32Array(n), size = new Int32Array(n).fill(1);
  for (let i = 0; i < n; i++) parent[i] = i;
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const join = (i: number, j: number): void => {
    let a = root(i), c = root(j);
    if (a === c) return;
    if (size[a] < size[c]) [a, c] = [c, a];
    parent[c] = a;
    size[a] += size[c];
  };
  for (let b = 0; b < pairs; b++) {
    const i = bonds[b * 2], j = bonds[b * 2 + 1];
    if (i >= n || j >= n) continue;
    if (polymer[categories[i]] !== polymer[categories[j]]) continue; // the polymer's edge
    join(i, j);
  }
  // One residue is one molecule: each atom joins the first atom of its residue.
  const residues = scene.header.residues, first = new Int32Array(residues).fill(-1), residueIndex = scene.residueIndex;
  for (let i = 0; i < n; i++) {
    const r = residueIndex[i];
    if (r >= residues) continue;
    if (first[r] < 0) first[r] = i;
    else join(first[r], i);
  }
  const label = new Int32Array(n).fill(-1), of = new Int32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const r = root(i);
    if (label[r] < 0) label[r] = count++;
    of[i] = label[r];
  }
  const result = { of, count };
  MOLECULES.set(scene, result);
  return result;
}

/** What a selection is evaluated with: the masks of the term `selected` and of the sets, one byte per atom each. */
export interface SelectionContext {
  selected?: Uint8Array;
  /** The sets' masks, by name in lower case. */
  sets?: ReadonlyMap<string, Uint8Array>;
}

/**
 * The atoms of the scene a parsed selection picks: 1 for each atom selected. Hidden atoms count as any other. The term
 * `selected` is the context's mask; with none (or one whose length is not the scene's atom count) it throws a
 * SelectionError "there is no selection" at the word. A set term is the mask of the context's set of that name, in any
 * case; with none (or one whose length is not the scene's atom count) it throws a SelectionError "unknown word 'X'
 * where a selection starts" at the word.
 */
export function evaluateSelection(selection: Selection, scene: Scene, context: SelectionContext = {}): Uint8Array {
  const n = scene.header.atoms, residues = scene.header.residues;
  const evaluate = (s: Selection): Uint8Array => {
    switch (s.kind) {
      case "all":
        return new Uint8Array(n).fill(1);
      case "none":
        return new Uint8Array(n);
      case "not": {
        const m = evaluate(s.of);
        for (let i = 0; i < n; i++) m[i] ^= 1;
        return m;
      }
      case "and":
      case "or": {
        const m = evaluate(s.terms[0]);
        for (const term of s.terms.slice(1)) {
          const t = evaluate(term);
          if (s.kind === "and") for (let i = 0; i < n; i++) m[i] &= t[i];
          else for (let i = 0; i < n; i++) m[i] |= t[i];
        }
        return m;
      }
      case "byres": {
        const m = evaluate(s.of), marked = new Uint8Array(residues), index = scene.residueIndex;
        for (let i = 0; i < n; i++) if (m[i]) marked[index[i]] = 1;
        return atomsOfResidues(scene, marked);
      }
      case "bychain": {
        const m = evaluate(s.of), index = scene.residueIndex, chains = scene.residueChains;
        const marked = new Uint8Array(scene.header.names.chains.length), picked = new Uint8Array(residues);
        for (let i = 0; i < n; i++) if (m[i]) marked[chains[index[i]]] = 1;
        for (let r = 0; r < residues; r++) picked[r] = marked[chains[r]];
        return atomsOfResidues(scene, picked);
      }
      case "bymol": {
        const m = evaluate(s.of), { of, count } = molecules(scene), marked = new Uint8Array(count);
        for (let i = 0; i < n; i++) if (m[i]) marked[of[i]] = 1;
        for (let i = 0; i < n; i++) m[i] = marked[of[i]];
        return m;
      }
      case "byobject": {
        const m = evaluate(s.of), objects = scene.header.objects, owners = scene.atomOwners;
        if (!objects || objects.length === 0 || !owners) return m.fill(1); // a scene without objects: every atom
        // Each object an atom of m is of (its owner), then every atom of those.
        const marked = new Uint8Array(objects.length);
        for (let i = 0; i < n; i++) if (m[i]) marked[owners[i]] = 1;
        for (let i = 0; i < n; i++) m[i] = marked[owners[i]];
        return m;
      }
      case "selected": {
        const mask = context.selected;
        if (!mask || mask.length !== n) throw new SelectionError("there is no selection", s.position);
        return mask.slice();
      }
      case "set": {
        const mask = context.sets?.get(s.name.toLowerCase());
        if (!mask || mask.length !== n) throw unknownWord(s.name, s.position);
        return mask.slice();
      }
      case "within":
        return within(scene, evaluate(s.of), s.distance);
      case "category": {
        const k = scene.header.categories.indexOf(s.name), m = new Uint8Array(n), categories = scene.categories;
        if (k >= 0) for (let i = 0; i < n; i++) m[i] = categories[i] === k ? 1 : 0;
        return m;
      }
      case "helix":
      case "sheet":
      case "coil": {
        const codes = secondaryStructure(scene), code = STRUCTURES[s.kind], marked = new Uint8Array(residues);
        for (let r = 0; r < residues; r++) marked[r] = codes[r] === code ? 1 : 0;
        return atomsOfResidues(scene, marked);
      }
      case "name": {
        const table = matchTable(scene.header.names.atoms, s.values), m = new Uint8Array(n), names = scene.atomNames;
        for (let i = 0; i < n; i++) m[i] = table[names[i]];
        return m;
      }
      case "resn":
      case "chain": {
        const [names, perResidue] = s.kind === "resn"
          ? [scene.header.names.residues, scene.residueNames]
          : [scene.header.names.chains, scene.residueChains];
        const table = matchTable(names, s.values), marked = new Uint8Array(residues);
        for (let r = 0; r < residues; r++) marked[r] = table[perResidue[r]];
        return atomsOfResidues(scene, marked);
      }
      case "object": {
        // The atoms each object matched owns, in one pass over the owners (none in a scene without objects).
        const objects = scene.header.objects ?? [], m = new Uint8Array(n), owners = scene.atomOwners;
        const table = matchTable(objects, s.values);
        if (owners && objects.length > 0) for (let i = 0; i < n; i++) m[i] = table[owners[i]] ?? 0;
        return m;
      }
      case "elem": {
        const wanted = new Uint8Array(256);
        for (const v of s.values) {
          const z = SYMBOLS.findIndex((symbol) => symbol.toUpperCase() === v.toUpperCase());
          if (z >= 0) wanted[z] = 1; // an unknown symbol matches no atom
        }
        const m = new Uint8Array(n), elements = scene.elements;
        for (let i = 0; i < n; i++) m[i] = wanted[elements[i]];
        return m;
      }
      case "resi":
        return atomsOfResidues(scene, residuesNumbered(scene, s.ranges));
      case "index": {
        const m = new Uint8Array(n);
        for (const [a, b] of s.ranges) {
          const from = Math.max(a, 0), to = Math.min(b, n - 1);
          if (from <= to) m.fill(1, from, to + 1);
        }
        return m;
      }
    }
  };
  return evaluate(selection);
}

/** The atoms of the scene the text selects (see evaluateSelection); throws a SelectionError if it is not a selection. */
export function selectAtoms(scene: Scene, text: string): Uint8Array {
  return evaluateSelection(parseSelection(text), scene);
}

/** How many atoms are selected, and how many residues have a selected atom. */
export function selectionSummary(scene: Scene, mask: Uint8Array): { atoms: number; residues: number } {
  const n = scene.header.atoms, marked = new Uint8Array(scene.header.residues), index = scene.residueIndex;
  let atoms = 0, residues = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    atoms++;
    const r = index[i];
    if (!marked[r]) {
      marked[r] = 1;
      residues++;
    }
  }
  return { atoms, residues };
}
