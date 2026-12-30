// The sequence of what is open, as a table (ui/sequence_strip.ts draws it): a row for each chain, in bands, a column of a
// band for each residue number, the same number in the same column in every row of it.
//
// - A chain is in the first band that has half its numbers, or that has half of its own in it; else in one of its own. So
//   the copies of a protein are one under another, and where the numbers go on from a chain to the next (Amber's) each
//   starts at the left.
// - A row is a chain (chains.ts), a residue without a letter (a cap, one modified) in it too; then, in it, the ligands of its
//   letter, after its last residue. The ligands of no such row have one of their own, at the end, for each object and letter.
// - The rows' numbers are merged in order, each row's kept: a number (with its insertion code) that the columns have further
//   on goes there, any other gets a column of its own. Numbers may go back: the order is the file's.
// - A residue is missing where the backbone is broken and the numbers jump, by up to MOST_MISSING: a jump alone is how the
//   file counts (trypsin has no 35, and lacks nothing). A run of columns where no row has a residue is at most WIDEST long.
// Pure: no DOM, nothing of the session here.
import { chainsIn, type Kind } from "./chains.ts";
import { residueNumber, type Scene } from "./scene.ts";

/** What a cell holds that no residue does: nothing, or a residue that the structure lacks. */
export const EMPTY = -1, MISSING = -2;
/** The most residues that a break lacks: with more the number is only where the next piece starts. */
const MOST_MISSING = 500;
/** The most columns in a run where no row has a residue. */
const WIDEST = 12;
/** The columns a ligand takes: those of its words, by the width of a letter over a column's, and the gap before it. */
const LETTER = 0.7, BEFORE = 1;

/** A ligand of a row: its residue, how it is said (`RAL 600`), and the columns it takes. */
export interface LigandCell {
  readonly residue: number;
  readonly words: string;
  readonly column: number;
  readonly width: number;
}

export interface SequenceRow {
  /** The index of its band. */
  readonly band: number;
  /** The index of its object in the scene's, 0 for a scene without objects. */
  readonly object: number;
  /** Its chain's letter, or its number in order; for the ligands of no chain, their letter or nothing. */
  readonly name: string;
  /** Whether the name is the letter the file gives it. */
  readonly lettered: boolean;
  readonly kind: Kind | null;
  /** Per column, its residue, MISSING or EMPTY. */
  readonly cells: Int32Array;
  readonly ligands: readonly LigandCell[];
}

export interface Sequence {
  readonly rows: readonly SequenceRow[];
  /** Per band, per column of its residues, its number: none for the ligands of no chain. The rows of a band follow each
   * other. */
  readonly bands: readonly Int32Array[];
  /** The columns of the widest row, with its ligands. */
  readonly width: number;
  /** Per residue of a row, its letter: X for one that has none. */
  readonly letters: readonly string[];
  /** Per residue in the table, the atom whose colour is its own: its guide atom, else its first carbon, else its first. */
  readonly guide: Int32Array;
}

/** A column while the rows are merged: its number and code, and its index once they are all in. */
interface Column {
  readonly number: number;
  readonly code: number;
  /** Whether some row has a residue there. */
  held: boolean;
  index: number;
}

/** The columns with a row's in them, in both orders, and the row's own. */
function merged(columns: readonly Column[], wanted: readonly { number: number; code: number }[]):
  { columns: Column[]; own: Column[] } {
  const where = new Map<string, number[]>(), key = (c: { number: number; code: number }) => `${c.number} ${c.code}`;
  columns.forEach((c, k) => { (where.get(key(c)) ?? where.set(key(c), []).get(key(c))!).push(k); });
  const out: Column[] = [], own: Column[] = [];
  let i = 0;
  const upTo = (end: number) => { while (i < end) out.push(columns[i++]); };
  for (const { number, code } of wanted) {
    const there = where.get(`${number} ${code}`)?.find((k) => k >= i);
    if (there !== undefined) upTo(there + 1);
    else {
      while (i < columns.length && columns[i].number < number) out.push(columns[i++]);
      out.push({ number, code, held: false, index: -1 });
    }
    own.push(out[out.length - 1]);
  }
  upTo(columns.length);
  return { columns: out, own };
}

/** The table of the scene's objects that `shown` says (by their index; every one when not given). */
export function sequenceOf(scene: Scene, shown: (object: number) => boolean = () => true): Sequence {
  const { residues: R, atoms, categories, names, objects } = scene.header, numbers = scene.residueNumbers;
  const first = new Int32Array(R).fill(-1), carbon = new Int32Array(R).fill(-1);
  for (let i = 0; i < atoms; i++) {
    const r = scene.residueIndex[i];
    if (first[r] < 0) first[r] = i;
    if (carbon[r] < 0 && scene.elements[i] === 6) carbon[r] = i;
  }
  const guide = Int32Array.from(first, (i, r) => (carbon[r] >= 0 ? carbon[r] : i));
  const letters = new Array<string>(R).fill("");
  const owner = (r: number) => scene.residueOwners?.[r] ?? 0;
  const chainOf = (r: number) => names.chains[scene.residueChains[r]].trim();

  interface Band { columns: Column[]; rows: Making[] }
  interface Making { object: number; name: string; lettered: boolean; kind: Kind | null; letter: string | null; own: Column[];
    held: number[]; ligands: number[] }
  const bands: Band[] = [];
  for (let k = 0; k < (objects?.length ?? 1); k++) {
    if (!shown(k)) continue;
    const { chains, letters: said, guide: at, before } = chainsIn(scene, { unlettered: true, of: (r) => owner(r) === k });
    for (const { name, lettered, kind, residues } of chains) {
      const wanted: { number: number; code: number }[] = [], held: number[] = [];
      residues.forEach((r, j) => {
        letters[r] = said[r] ?? "X";
        if (at[r] >= 0) guide[r] = at[r];
        const last = j > 0 ? residues[j - 1] : r, lacking = numbers[r] - numbers[last] - 1;
        if (lacking > 0 && lacking <= MOST_MISSING && before[r] !== last) {
          for (let n = numbers[last] + 1; n < numbers[r]; n++) {
            wanted.push({ number: n, code: 0 });
            held.push(MISSING);
          }
        }
        wanted.push({ number: numbers[r], code: scene.insertions?.[r] ?? 0 });
        held.push(r);
      });
      const mine = new Set(residues.map((r) => numbers[r]));
      let band = bands.find(({ columns }) => {
        const there = new Set(columns.filter((c) => c.held).map((c) => c.number));
        let both = 0;
        for (const n of mine) if (there.has(n)) both++;
        return both * 2 >= Math.min(mine.size, there.size);
      });
      if (!band) bands.push(band = { columns: [], rows: [] });
      const { columns, own } = merged(band.columns, wanted);
      band.columns = columns;
      own.forEach((c, j) => { if (held[j] >= 0) c.held = true; });
      band.rows.push({ object: k, name, lettered, kind, letter: lettered || chains.length === 1 ? chainOf(residues[0]) : null,
        own, held, ligands: [] });
    }
  }
  // The columns numbered, but those past the longest run that no row has a residue in.
  for (const band of bands) {
    let empty = 0, count = 0;
    band.columns = band.columns.filter((c) => {
      empty = c.held ? 0 : empty + 1;
      if (empty > WIDEST) return false;
      c.index = count++;
      return true;
    });
  }
  const alone: Band = { columns: [], rows: [] };
  const ligand = categories.indexOf("ligand");
  for (let r = 0; r < R; r++) {
    if (first[r] < 0 || scene.categories[first[r]] !== ligand || !shown(owner(r))) continue;
    const object = owner(r), letter = chainOf(r);
    let row = [...bands, alone].flatMap(({ rows }) => rows).find((m) => m.object === object && m.letter === letter);
    if (!row) alone.rows.push(row = { object, name: letter, lettered: letter !== "", kind: null, letter, own: [], held: [], ligands: [] });
    row.ligands.push(r);
  }
  if (alone.rows.length > 0) bands.push(alone);
  let width = 0;
  const rows = bands.flatMap((band, b) => band.rows.map(({ object, name, lettered, kind, own, held, ligands }): SequenceRow => {
    const cells = new Int32Array(band.columns.length).fill(EMPTY);
    let end = 0;
    own.forEach((c, j) => {
      if (c.index < 0) return;
      cells[c.index] = held[j];
      end = Math.max(end, c.index + 1);
    });
    const placed = ligands.map((residue): LigandCell => {
      const words = `${names.residues[scene.residueNames[residue]]} ${residueNumber(scene, residue)}`;
      const column = end + (end > 0 ? BEFORE : 0), wide = Math.ceil(words.length * LETTER) + 1;
      end = column + wide;
      return { residue, words, column, width: wide };
    });
    width = Math.max(width, end);
    return { band: b, object, name, lettered, kind, cells, ligands: placed };
  }));
  return { rows, bands: bands.map(({ columns }) => Int32Array.from(columns, (c) => c.number)), width, letters, guide };
}

/** The columns whose number the ruler says: every tenth number, but one nearer than `room` columns to the one before. */
export function ruled(numbers: ArrayLike<number>, room = 4): number[] {
  const out: number[] = [];
  for (let c = 0; c < numbers.length; c++) {
    if (numbers[c] % 10 === 0 && (out.length === 0 || c - out[out.length - 1] >= room)) out.push(c);
  }
  return out;
}

/** What a row has at a column: a residue (a ligand's too), MISSING or EMPTY. */
export function cellAt(row: SequenceRow, column: number): number {
  if (column < 0) return EMPTY;
  if (column < row.cells.length && row.cells[column] !== EMPTY) return row.cells[column];
  return row.ligands.find((l) => column >= l.column && column < l.column + l.width)?.residue ?? EMPTY;
}

/** Where a residue is: its row and column, or null (for what is no residue, EMPTY, too). */
export function placeOf({ rows }: Sequence, residue: number): { row: number; column: number } | null {
  if (residue < 0) return null;
  for (const [row, { cells, ligands }] of rows.entries()) {
    const column = cells.indexOf(residue);
    if (column >= 0) return { row, column };
    const ligand = ligands.find((l) => l.residue === residue);
    if (ligand) return { row, column: ligand.column };
  }
  return null;
}

/** The residues from one place to another of the same band, both in: in one row those between them, in two those of every row
 * from one to the other, between the two columns. */
export function between({ rows }: Sequence, a: { row: number; column: number }, b: { row: number; column: number }): number[] {
  const [top, bottom] = a.row < b.row ? [a.row, b.row] : [b.row, a.row], from = Math.min(a.column, b.column);
  const to = Math.max(a.column, b.column), out: number[] = [];
  for (const { cells, ligands } of rows.slice(top, bottom + 1)) {
    for (let c = from; c <= Math.min(to, cells.length - 1); c++) if (cells[c] >= 0) out.push(cells[c]);
    for (const l of ligands) if (l.column + l.width > from && l.column <= to) out.push(l.residue);
  }
  return out;
}
