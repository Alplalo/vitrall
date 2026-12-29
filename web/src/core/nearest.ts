// The nearest atoms of two selections. Each selection's atoms are halved again and again along their longest side, each
// part with the box it fills; two parts whose boxes are no nearer than the best pair found so far are left out whole,
// the nearer parts looked at first, so that few pairs are measured wherever the two selections are: apart, side by side
// or one inside the other. Pure: no DOM, no GPU, no session.

/** The nearest atoms of two selections: the first one's, the second one's, and their distance (Å). */
export interface Nearest {
  readonly a: number;
  readonly b: number;
  readonly distance: number;
}

/** A part of at most this many atoms is not halved. */
export const LEAF = 12;

/** A selection's atoms in halves: part 0 holds all, part k's halves are 2k + 1 and 2k + 2, cut at (from + to) >> 1. */
export interface Halves {
  /** The atoms, those of a part together. */
  readonly atoms: Int32Array;
  /** Where they are (x, y, z each), in that order. */
  readonly places: Float64Array;
  /** Each part's box: its lowest x, y, z, then its highest. */
  readonly boxes: Float64Array;
}

/** Order atoms[from..to) along the axis so far that the one at `middle` has none beyond it before, nor any short of it after. */
function halve(atoms: Int32Array, positions: ArrayLike<number>, axis: number, from: number, to: number, middle: number): void {
  let lo = from, hi = to - 1;
  while (lo < hi) {
    const pivot = positions[atoms[(lo + hi) >> 1] * 3 + axis];
    let i = lo, j = hi;
    while (i <= j) {
      while (positions[atoms[i] * 3 + axis] < pivot) i++;
      while (positions[atoms[j] * 3 + axis] > pivot) j--;
      if (i > j) break;
      const atom = atoms[i];
      atoms[i++] = atoms[j];
      atoms[j--] = atom;
    }
    if (middle <= j) hi = j;
    else if (middle >= i) lo = i;
    else return;
  }
}

/** The atoms of the mask that are somewhere, in halves; null when there are none (core/near.ts looks in them too). */
export function halvesOf(positions: ArrayLike<number>, mask: ArrayLike<number>): Halves | null {
  const n = Math.min(mask.length, Math.floor(positions.length / 3));
  let count = 0;
  const all = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (mask[i] && Number.isFinite(positions[i * 3] + positions[i * 3 + 1] + positions[i * 3 + 2])) all[count++] = i;
  }
  if (count === 0) return null;
  const atoms = all.slice(0, count);
  let leaves = 1;
  while (count > leaves * LEAF) leaves *= 2;
  const boxes = new Float64Array(leaves * 2 * 6);
  const build = (part: number, from: number, to: number): void => {
    const box = part * 6;
    for (let d = 0; d < 3; d++) {
      let lo = Infinity, hi = -Infinity;
      for (let k = from; k < to; k++) {
        const v = positions[atoms[k] * 3 + d];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      boxes[box + d] = lo;
      boxes[box + 3 + d] = hi;
    }
    if (to - from <= LEAF) return;
    const side = (d: number) => boxes[box + 3 + d] - boxes[box + d];
    const axis = side(0) >= side(1) && side(0) >= side(2) ? 0 : side(1) >= side(2) ? 1 : 2;
    const middle = (from + to) >> 1;
    halve(atoms, positions, axis, from, to, middle);
    build(part * 2 + 1, from, middle);
    build(part * 2 + 2, middle, to);
  };
  build(0, 0, count);
  const places = new Float64Array(count * 3);
  for (let k = 0; k < count; k++) for (let d = 0; d < 3; d++) places[k * 3 + d] = positions[atoms[k] * 3 + d];
  return { atoms, places, boxes };
}

/**
 * The nearest atoms of the two masks at these positions (x, y, z per atom), one of each; null when the masks share an
 * atom, or when either has none that is somewhere. Of several pairs as near, one of them, always the same.
 */
export function nearestAtoms(positions: ArrayLike<number>, first: ArrayLike<number>,
                             second: ArrayLike<number>): Nearest | null {
  for (let i = Math.min(first.length, second.length) - 1; i >= 0; i--) if (first[i] && second[i]) return null;
  const one = halvesOf(positions, first), other = one && halvesOf(positions, second);
  if (!one || !other) return null;
  let best = Infinity, a = -1, b = -1; // `best` squared
  /** The distance between the boxes of part p of one and part q of the other, squared: 0 where they overlap. */
  const apart = (p: number, q: number): number => {
    let sum = 0;
    for (let d = 0; d < 3; d++) {
      const gap = Math.max(one.boxes[p * 6 + d] - other.boxes[q * 6 + 3 + d],
        other.boxes[q * 6 + d] - one.boxes[p * 6 + 3 + d], 0);
      sum += gap * gap;
    }
    return sum;
  };
  const measure = (from: number, to: number, start: number, end: number): void => {
    for (let i = from; i < to; i++) {
      const x = one.places[i * 3], y = one.places[i * 3 + 1], z = one.places[i * 3 + 2];
      for (let j = start; j < end; j++) {
        const dx = x - other.places[j * 3], dy = y - other.places[j * 3 + 1], dz = z - other.places[j * 3 + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < best) [best, a, b] = [d2, one.atoms[i], other.atoms[j]];
      }
    }
  };
  /** Part p of one, its atoms from..to, against part q of the other, its atoms start..end; `gap` their boxes'. */
  const look = (p: number, from: number, to: number, q: number, start: number, end: number, gap: number): void => {
    if (gap >= best) return;
    const n = to - from, m = end - start;
    if (n <= LEAF && m <= LEAF) return measure(from, to, start, end);
    if (n > LEAF && (m <= LEAF || n >= m)) {
      const middle = (from + to) >> 1, low = apart(p * 2 + 1, q), high = apart(p * 2 + 2, q);
      if (low <= high) look(p * 2 + 1, from, middle, q, start, end, low);
      look(p * 2 + 2, middle, to, q, start, end, high);
      if (low > high) look(p * 2 + 1, from, middle, q, start, end, low);
    } else {
      const middle = (start + end) >> 1, low = apart(p, q * 2 + 1), high = apart(p, q * 2 + 2);
      if (low <= high) look(p, from, to, q * 2 + 1, start, middle, low);
      look(p, from, to, q * 2 + 2, middle, end, high);
      if (low > high) look(p, from, to, q * 2 + 1, start, middle, low);
    }
  };
  look(0, 0, one.atoms.length, 0, 0, other.atoms.length, apart(0, 0));
  return a < 0 ? null : { a, b, distance: Math.sqrt(best) };
}
