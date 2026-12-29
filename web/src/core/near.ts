// The residues near some atoms, each by its nearest pair: an atom of its own and one of those. Those atoms are halved into
// boxes (core/nearest.ts), and each other atom looks for its nearest among them no farther than the limit, or than the
// nearest its residue has: what is far is left out at the first box. Pure: no DOM, no GPU, no session.
import { halvesOf, LEAF } from "./nearest.ts";
import type { Scene } from "./scene.ts";

const HYDROGEN = 1;

/** How far past the limit a distance is still at it (Å): the positions are in single precision, so that two atoms which
 * their file puts at 4 Å may be a little more apart here. */
export const SLACK = 1e-4;

/** A residue near the atoms asked about: its nearest pair, and their distance (Å). */
export interface Near {
  readonly residue: number;
  /** The residue's atom. */
  readonly atom: number;
  /** The one of those asked about. */
  readonly own: number;
  readonly distance: number;
}

/** How near a water is counted as beside a selection (Å), by `focus` and by a picture's card. */
export const WATER_BESIDE = 3.5;

/** Of the residues found near, the waters at most WATER_BESIDE away, those nearResidues finds within that limit. */
export function watersBeside(scene: Pick<Scene, "header" | "categories">, found: readonly Near[]): Near[] {
  const water = scene.header.categories.indexOf("water");
  return found.filter(({ atom, distance }) => scene.categories[atom] === water && distance <= WATER_BESIDE + SLACK);
}

/** Whether an atom of the scene is a virtual site, a point its file has and which is no atom (the EP of a four-point water, a
 * halogen's), marked by its radius, 0: near nothing, in any residue. An atom of no element that has a radius is an atom. */
export function virtualSites({ radii }: Pick<Scene, "radii">): (i: number) => boolean {
  return (i) => radii[i] === 0;
}

/** What counts. */
export interface NearOptions {
  /** Hydrogens too, on both sides; without it, heavy atoms alone. Virtual sites never (virtualSites). */
  readonly hydrogens?: boolean;
  /** Atoms left out, on both sides, 1 each. */
  readonly hidden?: ArrayLike<number> | null;
}

/**
 * The residues with an atom at most `limit` Å from an atom of the mask, the mask's own atoms aside, at the scene's
 * positions: the nearest first, those as near in the scene's order. Of a residue's pairs as near, the one of its first
 * atom, then of the mask's first.
 */
export function nearResidues(scene: Pick<Scene, "header" | "positions" | "elements" | "radii" | "residueIndex">,
  mask: ArrayLike<number>, limit: number, { hydrogens = false, hidden = null }: NearOptions = {}): Near[] {
  const { positions, residueIndex } = scene, n = scene.header.atoms, residues = scene.header.residues;
  const virtual = virtualSites(scene);
  const counted = (i: number): boolean => (hydrogens || scene.elements[i] !== HYDROGEN) && !hidden?.[i] && !virtual(i);
  const asked = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (mask[i] && counted(i)) asked[i] = 1;
  const halves = halvesOf(positions, asked);
  if (!halves) return [];
  const { atoms, places, boxes } = halves, reach = limit + SLACK;
  /** Each residue's nearest pair so far: its distance squared (before any, a hair past the limit's), and its atoms. */
  const squares = new Float64Array(residues).fill(reach * reach * 1.000001);
  const theirs = new Int32Array(residues).fill(-1), owns = new Int32Array(residues);
  let x = 0, y = 0, z = 0; // the atom that looks
  let best = 0, own = -1; // the nearest it has found, `best` squared
  /** How far the atom is from the box of a part, squared: 0 inside it. */
  const apart = (part: number): number => {
    const b = part * 6;
    const dx = Math.max(boxes[b] - x, x - boxes[b + 3], 0), dy = Math.max(boxes[b + 1] - y, y - boxes[b + 4], 0);
    const dz = Math.max(boxes[b + 2] - z, z - boxes[b + 5], 0);
    return dx * dx + dy * dy + dz * dz;
  };
  /** Look in a part, its atoms from..to, `gap` away. */
  const look = (part: number, from: number, to: number, gap: number): void => {
    if (gap > best) return;
    if (to - from <= LEAF) {
      for (let k = from; k < to; k++) {
        const dx = x - places[k * 3], dy = y - places[k * 3 + 1], dz = z - places[k * 3 + 2];
        const square = dx * dx + dy * dy + dz * dz;
        if (square < best || (square === best && own >= 0 && atoms[k] < own)) {
          best = square;
          own = atoms[k];
        }
      }
      return;
    }
    const middle = (from + to) >> 1, low = apart(part * 2 + 1), high = apart(part * 2 + 2);
    if (low <= high) look(part * 2 + 1, from, middle, low);
    look(part * 2 + 2, middle, to, high);
    if (low > high) look(part * 2 + 1, from, middle, low);
  };
  for (let i = 0; i < n; i++) {
    if (mask[i] || !counted(i)) continue;
    x = positions[i * 3];
    y = positions[i * 3 + 1];
    z = positions[i * 3 + 2];
    if (!Number.isFinite(x + y + z)) continue;
    const r = residueIndex[i];
    best = squares[r];
    own = -1;
    look(0, 0, atoms.length, apart(0));
    if (own < 0) continue;
    const distance = Math.sqrt(best);
    if (distance <= reach) {
      squares[r] = best;
      theirs[r] = i;
      owns[r] = own;
    }
  }
  const found: Near[] = [];
  for (let r = 0; r < residues; r++) {
    if (theirs[r] >= 0) found.push({ residue: r, atom: theirs[r], own: owns[r], distance: Math.sqrt(squares[r]) });
  }
  return found.sort((a, b) => a.distance - b.distance || a.residue - b.residue);
}
