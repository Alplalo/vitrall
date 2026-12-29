// The layout of a composition: where the atoms and residues of its objects go in it. An atom is placed by where it was
// first: the id of the object it was first in and its index there (firstIn); an object that says it of its atoms says
// it of its residues too, each residue's id and residue index there. An object that says nothing holds its own atoms and
// residues, first in itself, in order. The composition is one block per id atoms were first in, in the order of the
// ids (below), or several where an object says its atoms were several blocks there (FirstIn.breaks: a composed scene
// installed as one object, which a move keeps); each block its atoms in their first order, whoever holds them now, and their residues in their first
// order, whoever holds them: by where each residue was first, never by the order of its atoms (a residue's atoms need
// not follow each other, as Open Babel writes hydrogens after their residues).
// With every object holding its own atoms, block k is object k and its atoms follow the previous object's: the
// objects concatenated. Pure: no DOM, nothing of the session here.
// A residue is never shared by two objects (the move refuses it): the layout assumes it, a residue in the block of its
// atoms. Were it, each holder's part would be a residue of its own, in the block where its first atom met is.
import { type Place, placed } from "./place.ts";
import { type Block, indexArray, type Scene } from "./scene.ts";

/** Where each atom and residue of an object was first: per atom of its scene, the id of the object it was first in and
 * its index there; per residue of its scene (`residues`), the id and the residue index there. */
export interface FirstIn {
  readonly ids: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly residues: { readonly ids: ArrayLike<number>; readonly indices: ArrayLike<number> };
  /** Per id, where a block of the composition began among the atoms first there, after their first block: the index
   * there of its first atom. Absent, or no id: the atoms first in an object are one block. */
  readonly breaks?: ReadonlyMap<number, readonly number[]>;
}

/** An object of a composition: its id (its own while it is open), its own scene, where its atoms were first (none: its
 * own, in order), and its place (core/place.ts; none: where its own scene has it). */
export interface LaidObject {
  readonly id: number;
  readonly scene: Scene;
  readonly firstIn?: FirstIn;
  readonly place?: Place;
}

/** A block of the layout: one per id atoms were first in (or per block among them, FirstIn.breaks), saying which. */
export type LaidBlock = Block & { readonly id: number };

/** Where an object's atoms and residues are in the composition. */
export interface Placement {
  /** Its atoms as a run in their own order: atom i at atomStart + i; -1 when they are not (atomAt says). */
  readonly atomStart: number;
  /** Where each of its atoms is, when they are no run; null otherwise. */
  readonly atomAt: Uint32Array | null;
  /** Its residues as a run in their own order: residue r at residueStart + r; -1 when they are not (residueAt says). */
  readonly residueStart: number;
  /** Where each of its residues is (NONE for one with no atom), when they are no run; null otherwise. */
  readonly residueAt: Uint32Array | null;
}

/** In Placement.residueAt: a residue of no atom, placed nowhere. */
export const NONE = 0xffffffff;

/** While laying out: a residue met, not yet placed. */
const MET = 0xfffffffe;

/** The atoms first in a block: their first indices in order, or null when they are offset, offset + 1, … (dense). */
interface Firsts {
  readonly block: LaidBlock;
  readonly firsts: Uint32Array | null;
  readonly offset: number;
}

/**
 * The layout of a list of objects (layoutOf): how many atoms and residues the composition has, its blocks, and where
 * each object's atoms and residues are; the owners of the composed atoms and residues (the index of the object holding
 * each, in the list), computed when first asked.
 */
export class Layout {
  readonly atoms: number;
  readonly residues: number;
  /** One per id atoms were first in (or per block among them), in the order of the ids, each following the previous. */
  readonly blocks: readonly LaidBlock[];
  /** Per object, in the list's order. */
  readonly places: readonly Placement[];
  readonly #objects: readonly LaidObject[];
  readonly #byId: ReadonlyMap<number, readonly Firsts[]>;
  #atomOwners: Uint16Array | Uint32Array | null = null;
  #residueOwners: Uint16Array | Uint32Array | null = null;
  /** Per composed atom, its index in the object holding it, when some object's atoms are no run. */
  #own: Uint32Array | null = null;

  constructor(objects: readonly LaidObject[], atoms: number, residues: number, blocks: readonly LaidBlock[],
              places: readonly Placement[], byId: ReadonlyMap<number, readonly Firsts[]>) {
    this.#objects = objects;
    this.atoms = atoms;
    this.residues = residues;
    this.blocks = blocks;
    this.places = places;
    this.#byId = byId;
  }

  /** The index in the composition of atom i of the k-th object. */
  atomOf(k: number, i: number): number {
    const p = this.places[k];
    return p.atomAt ? p.atomAt[i] : p.atomStart + i;
  }

  /** The index in the composition of residue r of the k-th object (NONE for one of no atom). */
  residueOf(k: number, r: number): number {
    const p = this.places[k];
    return p.residueAt ? p.residueAt[r] : p.residueStart + r;
  }

  /** Per composed atom, the index in the list of the object holding it. */
  get atomOwners(): Uint16Array | Uint32Array {
    if (!this.#atomOwners) {
      const owners = indexArray(this.places.length, this.atoms);
      this.places.forEach((p, k) => {
        if (!p.atomAt) owners.fill(k, p.atomStart, p.atomStart + this.#objects[k].scene.header.atoms);
        else for (const c of p.atomAt) owners[c] = k;
      });
      this.#atomOwners = owners;
    }
    return this.#atomOwners;
  }

  /** Per composed residue, the index in the list of the object holding it. */
  get residueOwners(): Uint16Array | Uint32Array {
    if (!this.#residueOwners) {
      const owners = indexArray(this.places.length, this.residues);
      this.places.forEach((p, k) => {
        if (!p.residueAt) owners.fill(k, p.residueStart, p.residueStart + this.#objects[k].scene.header.residues);
        else for (const c of p.residueAt) if (c !== NONE) owners[c] = k;
      });
      this.#residueOwners = owners;
    }
    return this.#residueOwners;
  }

  /** The composed atom first at that index of the object of that id, or null when none is. */
  at(id: number, index: number): number | null {
    const entries = this.#byId.get(id);
    if (!entries || !Number.isInteger(index) || index < 0) return null;
    for (const { block, firsts, offset } of entries) {
      if (!firsts) {
        if (index >= offset && index < offset + block.atoms) return block.start + index - offset;
        continue;
      }
      let lo = 0, hi = firsts.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (firsts[mid] < index) lo = mid + 1;
        else hi = mid;
      }
      if (lo < firsts.length && firsts[lo] === index) return block.start + lo;
    }
    return null;
  }

  /** The object holding composed atom c (its index in the list) and the atom's index in it; null for no atom. */
  holder(c: number): { object: number; atom: number } | null {
    if (!Number.isInteger(c) || c < 0 || c >= this.atoms) return null;
    if (this.places.every((p) => !p.atomAt)) {
      const k = this.places.findIndex((p, j) => c >= p.atomStart && c < p.atomStart + this.#objects[j].scene.header.atoms);
      return k < 0 ? null : { object: k, atom: c - this.places[k].atomStart };
    }
    if (!this.#own) {
      const own = new Uint32Array(this.atoms);
      this.places.forEach((p, k) => {
        const n = this.#objects[k].scene.header.atoms;
        for (let i = 0; i < n; i++) own[p.atomAt ? p.atomAt[i] : p.atomStart + i] = i;
      });
      this.#own = own;
    }
    return { object: this.atomOwners[c], atom: this.#own[c] };
  }
}

/** Where atom i of the object was first: [id, index]. */
function firstOf(o: LaidObject, i: number): [number, number] {
  return o.firstIn ? [o.firstIn.ids[i], o.firstIn.indices[i]] : [o.id, i];
}

/** Where residue r of the object was first: [id, residue index]. */
function firstResidueOf(o: LaidObject, r: number): [number, number] {
  return o.firstIn ? [o.firstIn.residues.ids[r], o.firstIn.residues.indices[r]] : [o.id, r];
}

/**
 * The order of the ids atoms were first in: an id of an object listed where that object is; any other (an object no
 * longer open) before the first object listed after it with a greater id, those by number. The objects of a session,
 * listed in the order they were made, give the ids in ascending order: the order the atoms were first placed in.
 */
function idOrder(objects: readonly LaidObject[], ids: Iterable<number>): number[] {
  const listed = new Set(objects.map((o) => o.id)), all = new Set(ids);
  const others = [...all].filter((id) => !listed.has(id)).sort((a, b) => a - b);
  const order: number[] = [];
  let next = 0;
  for (const { id } of objects) {
    while (next < others.length && others[next] < id) order.push(others[next++]);
    if (all.has(id)) order.push(id);
  }
  while (next < others.length) order.push(others[next++]);
  return order;
}

/**
 * The layout of the objects' composition, in their order. Throws when an id is given twice, when an object's firstIn
 * has not one entry per atom and one per residue of its scene, when an atom or a residue was first at no index, or when
 * two atoms say they were first at the same place.
 */
export function layoutOf(objects: readonly LaidObject[]): Layout {
  const ids = new Set<number>();
  for (const { id } of objects) {
    if (ids.has(id)) throw new Error(`the object id ${id} is given twice`);
    ids.add(id);
  }
  // Every object holding its own atoms: the objects concatenated, block k object k's.
  if (!objects.some((o) => o.firstIn)) {
    const blocks: LaidBlock[] = [], places: Placement[] = [], byId = new Map<number, Firsts[]>();
    let atoms = 0, residues = 0;
    for (const { id, scene: { header: h } } of objects) {
      const block = { start: atoms, atoms: h.atoms, residueStart: residues, residues: h.residues, id };
      blocks.push(block);
      places.push({ atomStart: atoms, atomAt: null, residueStart: residues, residueAt: null });
      byId.set(id, [{ block, firsts: null, offset: 0 }]);
      atoms += h.atoms;
      residues += h.residues;
    }
    return new Layout(objects, atoms, residues, blocks, places, byId);
  }

  // How many atoms were first in each id; an object holding its own atoms has its block, even of none.
  const counts = new Map<number, number>();
  for (const o of objects) {
    const n = o.scene.header.atoms;
    if (!o.firstIn) {
      counts.set(o.id, (counts.get(o.id) ?? 0) + n);
      continue;
    }
    if (o.firstIn.ids.length !== n || o.firstIn.indices.length !== n) {
      throw new Error(`object ${o.id} says where ${o.firstIn.ids.length} atoms were first, its scene has ${n}`);
    }
    const { residues } = o.firstIn, m = o.scene.header.residues;
    if (residues.ids.length !== m || residues.indices.length !== m) {
      throw new Error(`object ${o.id} says where ${residues.ids.length} residues were first, its scene has ${m}`);
    }
    for (let r = 0; r < m; r++) {
      const index = residues.indices[r];
      if (!Number.isInteger(index) || index < 0) throw new Error(`residue ${r} of object ${o.id} was first at ${index}`);
    }
    for (let i = 0; i < n; i++) counts.set(o.firstIn.ids[i], (counts.get(o.firstIn.ids[i]) ?? 0) + 1);
  }
  // Each id's atoms: their first index, the object holding them and their index there, in the order met.
  const entries = new Map<number, { firsts: Float64Array; holders: Uint32Array; own: Uint32Array; n: number }>();
  for (const [id, n] of counts) {
    entries.set(id, { firsts: new Float64Array(n), holders: new Uint32Array(n), own: new Uint32Array(n), n: 0 });
  }
  objects.forEach((o, k) => {
    for (let i = 0; i < o.scene.header.atoms; i++) {
      const [id, index] = firstOf(o, i);
      if (!Number.isInteger(index) || index < 0) throw new Error(`atom ${i} of object ${o.id} was first at ${index}`);
      const e = entries.get(id)!;
      e.firsts[e.n] = index;
      e.holders[e.n] = k;
      e.own[e.n++] = i;
    }
  });

  const atomAt = objects.map((o) => new Uint32Array(o.scene.header.atoms));
  const residueAt = objects.map((o) => new Uint32Array(o.scene.header.residues).fill(NONE));
  // Per id, where a block began among the atoms first there after their first one, as any object says it.
  const breaks = new Map<number, Set<number>>();
  for (const o of objects) {
    for (const [id, at] of o.firstIn?.breaks ?? []) {
      const all = breaks.get(id) ?? new Set<number>();
      for (const index of at) all.add(index);
      breaks.set(id, all);
    }
  }
  const blocks: LaidBlock[] = [], byId = new Map<number, Firsts[]>();
  let atoms = 0, residues = 0;
  for (const id of idOrder(objects, counts.keys())) {
    const e = entries.get(id)!;
    const order = new Uint32Array(e.n).map((_, j) => j).sort((a, b) => e.firsts[a] - e.firsts[b]);
    const firsts = new Uint32Array(e.n);
    order.forEach((j, rank) => {
      const index = e.firsts[j];
      if (rank > 0 && firsts[rank - 1] === index) throw new Error(`two atoms were first at ${index} of object ${id}`);
      firsts[rank] = index;
    });
    // The ranks its blocks end at: one block, cut where a break falls between two of its atoms.
    const cuts = [...(breaks.get(id) ?? [])].sort((a, b) => a - b), ends: number[] = [];
    for (let rank = 1, c = 0; rank < e.n; rank++) {
      while (c < cuts.length && cuts[c] <= firsts[rank - 1]) c++;
      if (c < cuts.length && firsts[rank] >= cuts[c]) ends.push(rank);
    }
    ends.push(e.n);
    const entry: Firsts[] = [];
    let from = 0;
    for (const to of ends) {
      const start = atoms, residueStart = residues, offset = from < to ? firsts[from] : 0;
      let dense = true;
      // The residues met in this block: [object holding it, its residue there, where it was first: id, residue index].
      const met: [number, number, number, number][] = [];
      for (let rank = from; rank < to; rank++) {
        if (firsts[rank] !== offset + rank - from) dense = false;
        const j = order[rank], k = e.holders[j], i = e.own[j], scene = objects[k].scene;
        atomAt[k][i] = atoms++;
        const r = scene.residueIndex[i];
        if (residueAt[k][r] !== NONE) continue;
        residueAt[k][r] = MET;
        met.push([k, r, ...firstResidueOf(objects[k], r)]);
      }
      // The residues in their first order, by where each was first, never by the order of their atoms (a residue's
      // atoms need not follow each other); one object holding its own: its residues in its own order.
      met.sort((a, b) => a[3] - b[3] || a[2] - b[2] || a[0] - b[0] || a[1] - b[1]);
      for (const [k, r] of met) residueAt[k][r] = residues++;
      const block = { start, atoms: to - from, residueStart, residues: residues - residueStart, id };
      blocks.push(block);
      entry.push({ block, firsts: dense ? null : firsts.slice(from, to), offset });
      from = to;
    }
    byId.set(id, entry);
  }
  /** The start of the run the places are, or -1 (an empty object's: 0). */
  const runOf = (at: Uint32Array): number => {
    if (at.length === 0) return 0;
    for (let i = 1; i < at.length; i++) if (at[i] !== at[0] + i) return -1;
    return at[0];
  };
  const places = objects.map((_, k): Placement => {
    const a = runOf(atomAt[k]), r = runOf(residueAt[k]);
    return { atomStart: a, atomAt: a < 0 ? atomAt[k] : null, residueStart: r, residueAt: r < 0 ? residueAt[k] : null };
  });
  return new Layout(objects, atoms, residues, blocks, places, byId);
}

/**
 * Per atom of the scene installed for these objects, the index of the object it is of: its owner when the scene is a
 * composition of the objects, one object of it each; else, a scene installed as it came, the one their layout places
 * it in.
 */
export function ownersIn(scene: Scene, objects: readonly LaidObject[]): Uint16Array | Uint32Array {
  if (scene.atomOwners && scene.header.objects?.length === objects.length) return scene.atomOwners;
  return layoutOf(objects).atomOwners;
}

/** Where each atom and residue of the objects' composition was first, per composed atom and per composed residue (its
 * layout given, or theirs): what a move gives the atoms it leaves and those it takes (session/moving.ts). */
export function composedFirsts(objects: readonly LaidObject[], layout: Layout = layoutOf(objects)): FirstIn {
  const ids = new Uint32Array(layout.atoms), indices = new Uint32Array(layout.atoms);
  const residues = { ids: new Uint32Array(layout.residues), indices: new Uint32Array(layout.residues) };
  objects.forEach((o, k) => {
    for (let i = 0; i < o.scene.header.atoms; i++) {
      const c = layout.atomOf(k, i);
      [ids[c], indices[c]] = firstOf(o, i);
    }
    for (let r = 0; r < o.scene.header.residues; r++) {
      const c = layout.residueOf(k, r);
      if (c !== NONE) [residues.ids[c], residues.indices[c]] = firstResidueOf(o, r);
    }
  });
  return { ids, indices, residues };
}

/**
 * The scene installed as the objects' own, in place: when its blocks are one per object, each object holding its own
 * atoms, block k as many atoms as object k, each block says the id of its object (a scene composed of parts of no id,
 * or a single object's own scene, nameObject's), so that ownBlock finds it. The blocks a new array.
 */
export function blocksWithIds(scene: Scene, objects: readonly LaidObject[]): void {
  const blocks = scene.header.blocks;
  if (!blocks || blocks.length !== objects.length || objects.some((o) => o.firstIn)) return;
  if (blocks.some((b, k) => b.atoms !== objects[k].scene.header.atoms)) return;
  if (blocks.every((b, k) => b.id === objects[k].id)) return;
  scene.header.blocks = blocks.map((b, k) => ({ ...b, id: objects[k].id }));
}

/** The block of a composed scene whose atoms were first in the object of that id, or null (none, or a scene composed
 * of objects of no known id). */
export function ownBlock(scene: Scene, id: number): Block | null {
  return scene.header.blocks?.find((b) => b.id === id) ?? null;
}

/**
 * Write an object's own positions (a trajectory's frame), where its place puts them, into the composed scene's, at its
 * own block: the object of that id holds its own atoms, all of them in its block, as a trajectory, which never gives
 * atoms away, does. The others' positions stay. Throws when the scene has no block of that id, or fewer positions than
 * its atoms (those past them are not read).
 */
export function placeFrame(scene: Scene, id: number, own: Float32Array, place?: Place): void {
  const block = ownBlock(scene, id);
  if (!block) throw new Error(`the installed scene has no atoms of object ${id}`);
  const n = block.atoms * 3;
  if (own.length < n) throw new Error(`the frame has ${own.length / 3} atoms, object ${id} ${block.atoms}`);
  const positions = placed(own, place);
  scene.positions.set(positions.length === n ? positions : positions.subarray(0, n), block.start * 3);
}

/**
 * Write the positions of the objects of these indices in the list, each where its place puts its own, into those of the
 * scene, the objects' composition, wherever the layout has its atoms (a move may have scattered them): what a place given
 * or taken away changes. The others' positions stay.
 */
export function placeObjects(scene: Scene, objects: readonly LaidObject[], which: readonly number[]): void {
  const { places } = layoutOf(objects);
  for (const k of which) {
    const { scene: own, place } = objects[k], { atomAt, atomStart } = places[k], n = own.header.atoms * 3;
    const at = placed(own.positions, place).subarray(0, n);
    if (!atomAt) scene.positions.set(at, atomStart * 3);
    else atomAt.forEach((c, i) => { for (let d = 0; d < 3; d++) scene.positions[c * 3 + d] = at[i * 3 + d]; });
  }
}
