// Atoms of different residues that sit too close: the van der Waals spheres of two atoms (the scene's `radii`, the
// radii the server sends) overlapping by r_i + r_j − d ≥ 0.4 Å. Left out: two atoms of one residue; two at most three
// bonds apart along the scene's bonds (bonded, 1-3, 1-4: a peptide's O(i) and N(i+1) are not an overlap); any pair
// with a metal (coordination, not a clash: the metals as the server's bond rules name them, src/vitrall/bonds.py) or
// with an atom of the category ion (ionic contacts or coordination); a hydrogen-bond pair, a polar hydrogen (bonded to
// N or O) with an N, O, F, Cl or Br, counts only from 1.2 Å of overlap, and two atoms each N or O only from 1.0 Å. An
// overlap of 1.0 Å or more is severe. Found with a cell list whose occupied cells a map indexes, each cell's
// neighbours looked up directly: linear in the atoms, then the pairs found sorted. With a mask, only the atoms near its
// own are put in cells, and only the cells with one of its own compared with those beside, so a few atoms cost little in a
// large scene, however far apart; the bonds are listed by atom once for each scene's bonds. Pure: no DOM, no GPU, no session.
import type { Scene } from "./scene.ts";

/** The least overlap counted (Å). */
export const MIN_OVERLAP = 0.4;
/** The least overlap counted for a hydrogen-bond pair: a polar hydrogen with an N, O, F, Cl or Br (Å). */
export const HBOND_OVERLAP = 1.2;
/** The least overlap counted for two atoms each N or O (Å). */
export const POLAR_OVERLAP = 1.0;
/** The overlap from which a pair is severe (Å). */
export const SEVERE_OVERLAP = 1.0;

/** The metals' atomic numbers, as src/vitrall/bonds.py names them: alkali and alkaline-earth metals, Al, the
 * transition metals (groups 3 to 12, La to Lu counted in group 3) and the metals of the p block. */
export const METALS: ReadonlySet<number> = new Set([
  3, 11, 19, 37, 55, 4, 12, 20, 38, 56, 13,
  ...Array.from({ length: 10 }, (_, k) => 21 + k), ...Array.from({ length: 10 }, (_, k) => 39 + k),
  ...Array.from({ length: 24 }, (_, k) => 57 + k), 31, 49, 50, 81, 82, 83, 84,
]);

/** The atoms a polar hydrogen makes a hydrogen-bond pair with: N, O, F, Cl and Br. */
export const ACCEPTORS: ReadonlySet<number> = new Set([7, 8, 9, 17, 35]);

/** The category whose atoms are in no pair. */
export const ION = "ion";

/** One pair of atoms that overlap: their indices (a < b), their distance and their overlap (Å), and whether it is
 * severe. */
export interface Overlap {
  readonly a: number;
  readonly b: number;
  readonly distance: number;
  readonly overlap: number;
  readonly severe: boolean;
}

/** What the finder reads of a scene: with the atoms' categories and the header naming them, the ions are known. */
export type OverlapAtoms = Pick<Scene, "positions" | "radii" | "elements" | "residueIndex" | "bonds">
  & { readonly categories?: ArrayLike<number>; readonly header?: { readonly categories: readonly string[] } };

const HYDROGEN = 1, NITROGEN = 7, OXYGEN = 8;

/** The most cells along an axis: a cell's key, (x · AXIS + y) · AXIS + z, stays an exact integer (below 2^51). */
const AXIS = 1 << 17;

/** Each atom's bonded atoms, as a compressed list: atom i's are list[start[i]] to list[start[i + 1] - 1]. */
export interface Neighbours {
  readonly start: Int32Array;
  readonly list: Int32Array;
}

/** The neighbours by each list of bonds: a scene's is replaced, never changed, and a run's frames share it. */
const NEIGHBOURS = new WeakMap<ArrayLike<number>, Neighbours>();

/** The atoms bonded to each of the `n` atoms, listed once for each list of bonds. */
export function neighbours(bonds: ArrayLike<number>, n: number): Neighbours {
  const known = NEIGHBOURS.get(bonds);
  if (known && known.start.length === n + 1) return known;
  const start = new Int32Array(n + 1);
  const valid = (k: number) => bonds[k] < n && bonds[k + 1] < n && bonds[k] !== bonds[k + 1];
  for (let k = 0; k + 1 < bonds.length; k += 2) {
    if (!valid(k)) continue;
    start[bonds[k] + 1]++;
    start[bonds[k + 1] + 1]++;
  }
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const list = new Int32Array(start[n]);
  const fill = start.slice(0, n);
  for (let k = 0; k + 1 < bonds.length; k += 2) {
    if (!valid(k)) continue;
    list[fill[bonds[k]]++] = bonds[k + 1];
    list[fill[bonds[k + 1]]++] = bonds[k];
  }
  NEIGHBOURS.set(bonds, { start, list });
  return { start, list };
}

/**
 * Every pair of atoms of different residues whose spheres overlap by MIN_OVERLAP or more (HBOND_OVERLAP for a polar
 * hydrogen with an N, O, F, Cl or Br, POLAR_OVERLAP for two atoms each N or O), at the positions given, but pairs at
 * most three bonds apart and pairs with a metal or an ion; with a mask, only the pairs with at least one atom on it; with
 * `together`, only those of which it says that the two atoms are there together (two structures laid on one another are
 * not: session/laid.ts). Sorted worst first (the largest overlap; ties by their atoms).
 */
export function findOverlaps(scene: OverlapAtoms, mask: ArrayLike<number> | null = null,
  together?: (i: number, j: number) => boolean): Overlap[] {
  const { positions, radii, elements, residueIndex } = scene;
  const n = Math.min(Math.floor(positions.length / 3), radii.length, elements.length, residueIndex.length);
  const { start, list } = neighbours(scene.bonds, n);
  const categories = scene.categories;
  const ion = categories && scene.header ? scene.header.categories.indexOf(ION) : -1;
  /** Whether atom i takes part: placed, of a radius, neither a metal nor an ion. */
  const counted = (i: number) => Number.isFinite(positions[i * 3]) && Number.isFinite(positions[i * 3 + 1])
    && Number.isFinite(positions[i * 3 + 2]) && radii[i] > 0 && !METALS.has(elements[i])
    && !(ion >= 0 && i < categories!.length && categories![i] === ion);
  let largest = 0;
  // The bounds of the atoms that count, with a mask of its own.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let atoms: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!counted(i)) continue;
    atoms.push(i);
    if (radii[i] > largest) largest = radii[i];
    if (mask && !mask[i]) continue;
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], positions[i * 3 + d]);
      hi[d] = Math.max(hi[d], positions[i * 3 + d]);
    }
  }
  const reach = 2 * largest - MIN_OVERLAP; // no pair farther apart overlaps enough
  if (atoms.length < 2 || !(reach > 0) || lo[0] > hi[0]) return [];
  if (mask) { // only what is within reach of them
    for (let d = 0; d < 3; d++) {
      lo[d] -= reach;
      hi[d] += reach;
    }
    const inside = (v: number, d: number) => v >= lo[d] && v <= hi[d];
    atoms = atoms.filter((i) => inside(positions[i * 3], 0) && inside(positions[i * 3 + 1], 1) && inside(positions[i * 3 + 2], 2));
  }
  // Cells `reach` wide, so a pair close enough is in one cell or two neighbouring ones. Only the cells holding atoms
  // are kept, indexed by their key in a map, so the empty space between distant atoms costs nothing; widened only
  // where an axis would take AXIS cells or more, so that the keys stay exact.
  let size = reach;
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  while (span / size >= AXIS - 1) size *= 2;
  const cellOf = (i: number, d: number) => Math.floor((positions[i * 3 + d] - lo[d]) / size);
  const keyOf = (x: number, y: number, z: number) => (x * AXIS + y) * AXIS + z;
  if (mask) { // few cells of its own, maybe far apart: only the atoms in them and in those beside
    const own = new Map<number, number>(); // each cell of its own, by one atom there
    for (const i of atoms) if (mask[i]) own.set(keyOf(cellOf(i, 0), cellOf(i, 1), cellOf(i, 2)), i);
    if (own.size * 27 < atoms.length) {
      const beside = new Set<number>();
      for (const i of own.values()) {
        const x = cellOf(i, 0), y = cellOf(i, 1), z = cellOf(i, 2);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
          beside.add(keyOf(x + dx, y + dy, z + dz));
        }
      }
      atoms = atoms.filter((i) => beside.has(keyOf(cellOf(i, 0), cellOf(i, 1), cellOf(i, 2))));
    }
  }
  const m = atoms.length;
  /** Each occupied cell's index, by its key; each cell's place along each axis; each atom's cell. */
  const cellIndex = new Map<number, number>();
  const cx = new Int32Array(m), cy = new Int32Array(m), cz = new Int32Array(m);
  const atomCell = new Int32Array(m);
  let cells = 0;
  for (let k = 0; k < m; k++) {
    const i = atoms[k], x = cellOf(i, 0), y = cellOf(i, 1), z = cellOf(i, 2), key = keyOf(x, y, z);
    let c = cellIndex.get(key);
    if (c === undefined) {
      c = cells++;
      cellIndex.set(key, c);
      cx[c] = x;
      cy[c] = y;
      cz[c] = z;
    }
    atomCell[k] = c;
  }
  /** The atoms by cell: cell c's are members[first[c]] to members[first[c + 1] - 1]. */
  const first = new Int32Array(cells + 1);
  for (let k = 0; k < m; k++) first[atomCell[k] + 1]++;
  for (let c = 0; c < cells; c++) first[c + 1] += first[c];
  const members = new Int32Array(m), fill = first.slice(0, cells);
  for (let k = 0; k < m; k++) members[fill[atomCell[k]]++] = atoms[k];
  /** Whether each cell holds an atom of the mask (without one, any atom does). */
  const asked = new Uint8Array(cells);
  for (let k = 0; k < m; k++) if (!mask || mask[atoms[k]]) asked[atomCell[k]] = 1;

  /** Whether atom i is bonded to an N or an O. */
  const polarHydrogen = (i: number) => {
    if (elements[i] !== HYDROGEN) return false;
    for (let k = start[i]; k < start[i + 1]; k++) {
      const e = elements[list[k]];
      if (e === NITROGEN || e === OXYGEN) return true;
    }
    return false;
  };
  const nitrogenOrOxygen = (i: number) => elements[i] === NITROGEN || elements[i] === OXYGEN;
  /** A polar hydrogen with an N, O, F, Cl or Br. */
  const hbondPair = (i: number, j: number) => (polarHydrogen(i) && ACCEPTORS.has(elements[j]))
    || (polarHydrogen(j) && ACCEPTORS.has(elements[i]));
  /** Whether j is at most three bonds from i. */
  const nearInBonds = (i: number, j: number) => {
    for (let a = start[i]; a < start[i + 1]; a++) {
      const one = list[a];
      if (one === j) return true;
      for (let b = start[one]; b < start[one + 1]; b++) {
        const two = list[b];
        if (two === j) return true;
        for (let c = start[two]; c < start[two + 1]; c++) if (list[c] === j) return true;
      }
    }
    return false;
  };

  const found: Overlap[] = [];
  /** Atoms i and j (of two cells, or of one with i before j), a pair when they overlap enough. */
  const consider = (i: number, j: number) => {
    if (residueIndex[i] === residueIndex[j]) return;
    if (mask && !mask[i] && !mask[j]) return;
    const ex = positions[j * 3] - positions[i * 3], ey = positions[j * 3 + 1] - positions[i * 3 + 1];
    const ez = positions[j * 3 + 2] - positions[i * 3 + 2];
    const sum = radii[i] + radii[j];
    const squared = ex * ex + ey * ey + ez * ez;
    if (squared > sum * sum) return;
    const distance = Math.sqrt(squared);
    const overlap = sum - distance;
    if (overlap < MIN_OVERLAP) return;
    if (together && !together(i, j)) return;
    if (overlap < POLAR_OVERLAP && nitrogenOrOxygen(i) && nitrogenOrOxygen(j)) return;
    if (overlap < HBOND_OVERLAP && hbondPair(i, j)) return;
    if (nearInBonds(i, j)) return;
    const a = Math.min(i, j), b = Math.max(i, j);
    found.push({ a, b, distance, overlap, severe: overlap >= SEVERE_OVERLAP });
  };
  for (let c = 0; c < cells; c++) {
    if (!asked[c]) continue;
    // The cell's own pairs, then those with each neighbouring cell, but one asked before it (each pair of cells once).
    for (let p = first[c]; p < first[c + 1]; p++) {
      for (let q = p + 1; q < first[c + 1]; q++) consider(members[p], members[q]);
    }
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const x = cx[c] + dx, y = cy[c] + dy, z = cz[c] + dz;
      if (x < 0 || y < 0 || z < 0 || x >= AXIS || y >= AXIS || z >= AXIS) continue;
      const d = cellIndex.get(keyOf(x, y, z));
      if (d === undefined || d === c || (d < c && asked[d])) continue;
      for (let p = first[c]; p < first[c + 1]; p++) {
        for (let q = first[d]; q < first[d + 1]; q++) consider(members[p], members[q]);
      }
    }
  }
  return found.sort((p, q) => q.overlap - p.overlap || p.a - q.a || p.b - q.b);
}
