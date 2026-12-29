// Where the atoms of a composition go in another: the one place that says it, for whatever keeps atoms (a mask, an
// index) while objects are opened, closed, or given another scene (a pose shown).
// A composition is a list of objects, laid out as core/layout.ts says (each atom placed by where it was first), as
// Session.objects is. An object is the same one by its id, never by its name. An atom is matched by where it was first,
// whichever object holds it in either list, through the layouts of both; but the atoms of an object whose scene was
// replaced (a pose shown: another scene, the object saying nothing of where its atoms were first, before as after, as
// one no move touched) are matched by identity or by place, as the caller asks. A move sets firstIn on every object it
// touches; a move is never inferred from a scene's size. No DOM, and nothing of the session here.
import { type FirstIn, type Layout, layoutOf } from "./layout.ts";
import type { Scene } from "./scene.ts";

/** An object of a composition: its id, its own while it is open and never another's, its own scene, and where its
 * atoms were first (none: its own, in order; core/layout.ts). */
export interface CarriedObject {
  readonly id: number;
  readonly scene: Scene;
  readonly firstIn?: FirstIn;
}

/**
 * How the atoms of an object whose scene was replaced are found in its new one: `atom`, the atom of the same identity
 * (chain, residue number with its insertion code, residue name, atom name and the k-th occurrence of those in the
 * object), dropped when it has no counterpart; `place`, the atom at the same index in the object, dropped past its end.
 */
export type CarryMatch = "atom" | "place";

/** Where the atoms of a composition are in another (carryBetween). */
export interface Carry {
  /** The atom's index there, or null when it is not there. */
  atom(i: number): number | null;
  /** The mask there, in a new array: 0 for what is not there. Throws unless it has one entry per atom here. */
  mask(mask: Uint8Array): Uint8Array;
  /** Whether the mask holds an atom held by none there, by where it was first: one of an object no longer open, or
   * given to one no longer open (not one of an object whose scene was replaced, without a counterpart in its new
   * scene). Throws as mask() does. */
  closed(mask: Uint8Array): boolean;
}

/** What the atoms of an object's scene are called, as numbers any two scenes share: its residue (number and insertion
 * code: 221A is not 221), and its names (chain, residue, atom). */
interface Called {
  readonly residues: Float64Array;
  readonly names: Float64Array;
}

/** A number for each name met, an atom's or a chain's and a residue's together, the same in every scene. */
const NAMES = new Map<string, number>();
const numberOf = (name: string): number => {
  const known = NAMES.get(name);
  if (known !== undefined) return known;
  NAMES.set(name, NAMES.size);
  return NAMES.size - 1;
};
/** More than there are names: two such numbers are told apart in one. */
const MANY = 2 ** 26;

/** What the atoms of each scene are called, computed once. */
const CALLED = new WeakMap<Scene, Called>();

function calledIn(scene: Scene): Called {
  const known = CALLED.get(scene);
  if (known) return known;
  const { atoms, residues: count, names: tables } = scene.header;
  const atomNames = tables.atoms.map(numberOf), numbers = new Float64Array(count), own = new Float64Array(count);
  for (let r = 0; r < count; r++) {
    numbers[r] = scene.residueNumbers[r] * 256 + (scene.insertions?.[r] ?? 0);
    own[r] = numberOf(`${tables.chains[scene.residueChains[r]]}\u0000${tables.residues[scene.residueNames[r]]}`) * MANY;
  }
  const residues = new Float64Array(atoms), names = new Float64Array(atoms);
  for (let i = 0; i < atoms; i++) {
    const r = scene.residueIndex[i];
    residues[i] = numbers[r];
    names[i] = own[r] + atomNames[scene.atomNames[i]];
  }
  const called = { residues, names };
  CALLED.set(scene, called);
  return called;
}

/** Where each atom of a scene is in another, by identity (-1: nowhere), for each two asked of, computed once. */
const MATCHED = new WeakMap<Scene, WeakMap<Scene, Int32Array>>();

/** Where each atom of `scene` is in `next`: the atom called as it is, the k-th for the k-th (repeated names, such as
 * pdbqt's polar hydrogens, all named H, are told apart by their order), or -1. The atoms both start with alike (a
 * receptor's, from pose to pose) are each other's: only those after them are looked for. */
function matchedIn(scene: Scene, next: Scene): Int32Array {
  let of = MATCHED.get(scene);
  if (!of) MATCHED.set(scene, of = new WeakMap());
  const known = of.get(next);
  if (known) return known;
  const a = calledIn(scene), b = calledIn(next), n = a.names.length, m = b.names.length;
  const at = new Int32Array(n).fill(-1);
  let alike = 0;
  while (alike < n && alike < m && a.names[alike] === b.names[alike] && a.residues[alike] === b.residues[alike]) {
    at[alike] = alike;
    alike++;
  }
  const key = (c: Called, i: number) => `${c.names[i]} ${c.residues[i]}`;
  const there = new Map<string, number[]>(), met = new Map<string, number>();
  for (let j = alike; alike < n && j < m; j++) {
    const k = key(b, j), list = there.get(k);
    if (list) list.push(j);
    else there.set(k, [j]);
  }
  for (let i = alike; i < n; i++) {
    const k = key(a, i), before = met.get(k) ?? 0;
    met.set(k, before + 1);
    at[i] = there.get(k)?.[before] ?? -1;
  }
  of.set(next, at);
  return at;
}

/** How an object of `from` carries its atoms: `gone`, its object closed (each atom found by where it was first, held
 * by another, or nowhere); `first`, by where each was first; `replaced`, by `match` in its object's new scene, the
 * k-th of `to`. */
type Piece =
  | { readonly how: "gone" | "first"; readonly object: CarriedObject }
  | { readonly how: "replaced"; readonly object: CarriedObject; readonly k: number; readonly next: Scene };

/** Where each atom of the composition `from` is in the composition `to`, those of an object whose scene was replaced
 * matched as asked. The identities of a scene are computed only when an atom that needs them is carried. */
export function carryBetween(from: readonly CarriedObject[], to: readonly CarriedObject[], match: CarryMatch): Carry {
  const here: Layout = layoutOf(from), there: Layout = layoutOf(to);
  const places = new Map(to.map((o, k) => [o.id, k] as const));
  const pieces = from.map((object): Piece => {
    const k = places.get(object.id);
    if (k === undefined) return { how: "gone", object };
    const next = to[k];
    // A move sets firstIn on every object it touches, never leaves it implicit: an object that says nothing in both
    // lists (or the very same thing) held its own atoms throughout, and another scene there was a replaced one (a pose
    // shown). Any other is carried by where its atoms were first; a move is never inferred from a scene's size.
    return next.scene !== object.scene && next.firstIn === object.firstIn
      ? { how: "replaced", object, k, next: next.scene } : { how: "first", object };
  });
  /** Where atom i of the j-th object of `from` was first, in `to`: the composed atom there, or null. */
  const first = (j: number, i: number): number | null => {
    const { firstIn, id } = pieces[j].object;
    return firstIn ? there.at(firstIn.ids[i], firstIn.indices[i]) : there.at(id, i);
  };
  /** Where atom i of the j-th object of `from` is in `to`, or null. */
  const carryOne = (j: number, i: number): number | null => {
    const piece = pieces[j];
    if (piece.how !== "replaced") return first(j, i);
    const k = match === "place" ? i : matchedIn(piece.object.scene, piece.next)[i];
    return k >= 0 && k < piece.next.header.atoms ? there.atomOf(piece.k, k) : null;
  };
  /** How many atoms of the j-th object of `from` are carried as a block, index by index, onto the object of its id in
   * `to`: both one run in their own order, and either the very scene, each holding its own atoms, or a scene replaced
   * matched by place; -1 when they are carried one by one. */
  const block = (j: number): number => {
    const piece = pieces[j], n = piece.object.scene.header.atoms;
    if (piece.how === "gone" || here.places[j].atomAt) return -1;
    const k = places.get(piece.object.id)!, next = to[k];
    if (there.places[k].atomAt) return -1;
    if (piece.how === "replaced") return match === "place" ? Math.min(n, piece.next.header.atoms) : -1;
    return !piece.object.firstIn && !next.firstIn && next.scene === piece.object.scene ? n : -1;
  };
  const check = (mask: Uint8Array): void => {
    if (mask.length !== here.atoms) {
      throw new Error(`the mask has ${mask.length} atoms, the objects it is on ${here.atoms}`);
    }
  };
  return {
    atom: (i) => {
      const held = here.holder(i);
      return held ? carryOne(held.object, held.atom) : null;
    },
    mask: (mask) => {
      check(mask);
      const out = new Uint8Array(there.atoms);
      pieces.forEach((piece, j) => {
        const n = block(j);
        if (n >= 0) {
          const start = here.places[j].atomStart;
          out.set(mask.subarray(start, start + n), there.places[places.get(piece.object.id)!].atomStart);
          return;
        }
        for (let i = 0; i < piece.object.scene.header.atoms; i++) {
          const value = mask[here.atomOf(j, i)];
          if (!value) continue;
          const c = carryOne(j, i);
          if (c !== null) out[c] = value;
        }
      });
      return out;
    },
    closed: (mask) => {
      check(mask);
      // An atom found by where it was first and held by none there: its object closed, or the one it was given to,
      // wherever it was first. One matched in its object's replaced scene, without a counterpart there, is dropped.
      return pieces.some((piece, j) => {
        if (piece.how === "replaced" || block(j) >= 0) return false;
        for (let i = 0; i < piece.object.scene.header.atoms; i++) {
          if (mask[here.atomOf(j, i)] !== 0 && carryOne(j, i) === null) return true;
        }
        return false;
      });
    },
  };
}
