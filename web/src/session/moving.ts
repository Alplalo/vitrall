// What a move computes (Session.move): the atoms of a mask given to a new object of their own, with no atom nor residue
// of the composition changing its place (core/layout.ts keeps each where it was first), so that only their owners
// change. The objects they left, each its scene less them; the new object's scene; and where the atoms and residues of
// each were first (firstIn, explicit on all of them, never implicit). With the refusals, each a question of its own.
// Pure: no DOM, no GPU, and nothing of the Session's state here.
import { composedFirsts, type FirstIn, type LaidObject, type Layout, layoutOf } from "../core/layout.ts";
import { nameObject, subScene } from "../core/objects.ts";
import { residueNumber, type Scene } from "../core/scene.ts";
import type { ObjectList, SessionObject } from "./object_list.ts";

/** What a move gives an object it leaves: its scene less the atoms taken, and where each of its atoms was first. */
export interface LeftObject {
  readonly scene: Scene;
  readonly firstIn: FirstIn;
}

/** What a move computes (moveOut). */
export interface MoveOut {
  /** The objects the atoms left, by id, in the order of the objects. */
  readonly left: ReadonlyMap<number, LeftObject>;
  /** The new object's own scene, named, its atoms in the composition's order, and where each was first. */
  readonly scene: Scene;
  readonly firstIn: FirstIn;
  /** The names of the objects the atoms left, in order. */
  readonly from: string[];
}

/** The number of atoms of the mask, on the scene; throws when the mask is not one entry per atom of it. */
export function maskAtoms(scene: Scene, mask: Uint8Array): number {
  if (mask.length !== scene.header.atoms) {
    throw new Error(`the mask has ${mask.length} atoms, the scene ${scene.header.atoms}`);
  }
  let count = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) count++;
  return count;
}

/** The names of the objects that hold atoms of the mask (`owners`: the index of each atom's object), in order. */
export function holderNames(objects: readonly { readonly name: string }[], owners: ArrayLike<number>,
  mask: Uint8Array): string[] {
  const of = new Uint8Array(objects.length);
  for (let i = 0; i < mask.length; i++) if (mask[i]) of[owners[i]] = 1;
  return objects.filter((_, k) => of[k]).map((o) => o.name);
}

/** The refusal of a selection of no atoms. */
export function noAtomsRefusal(text: string): string {
  return `'${text}' selects no atoms`;
}

/**
 * The refusal of a line `object NAME = SEL, move` whose atoms (selected by `text`) are of two objects or more, `from`
 * their names in order ('a and b', 'a, b and c'): moved together, `object A` would say A's own and those of the others
 * moved with them; null for those of one object (or none).
 */
export function oneObjectRefusal(text: string, from: readonly string[]): string | null {
  if (from.length <= 1) return null;
  const names = `${from.slice(0, -1).join(", ")} and ${from[from.length - 1]}`;
  return `'${text}' takes atoms of ${names}: move them one object at a time`;
}

/** The refusal of atoms of a docking or of a trajectory, whose next pose or frame would bring them back, told by the
 * object's kind or by its scene's header (a trajectory, poses or a pose: a scene installed without parts is of kind
 * 'structure'); null for any other object, and for a pose kept (kind 'pose'), which no pose replaces. */
export function kindRefusal({ name, kind, scene }: { readonly name: string; readonly kind: string;
  readonly scene?: Scene }): string | null {
  const h = kind === "pose" ? undefined : scene?.header;
  const what = kind === "poses" ? "a docking: the next pose" : kind === "trajectory" ? "a trajectory: the next frame"
    : h?.trajectory ? "a trajectory: the next frame" : h?.poses || h?.pose ? "a docking: the next pose" : null;
  return what && `'${name}' is ${what} would bring its atoms back; copy them, without ', move'`;
}

/** The refusal of every atom of an object (`taken` of them), which the move would leave empty; null when some stay. */
export function wholeRefusal(object: { readonly name: string; readonly scene: Scene }, taken: number,
  name: string): string | null {
  if (taken < object.scene.header.atoms) return null;
  return `nothing would be left of '${object.name}': to give it another name, rename ${object.name}, ${name}`;
}

/** The refusal of a mask that takes part of a residue of the scene (the first such), not all its atoms; null when it
 * takes whole residues. */
export function residueRefusal(scene: Scene, mask: Uint8Array, text: string): string | null {
  const all = new Uint32Array(scene.header.residues), held = new Uint32Array(scene.header.residues);
  for (let i = 0; i < scene.header.atoms; i++) {
    all[scene.residueIndex[i]]++;
    if (mask[i]) held[scene.residueIndex[i]]++;
  }
  const r = held.findIndex((n, s) => n > 0 && n < all[s]);
  if (r < 0) return null;
  const { names } = scene.header, chain = names.chains[scene.residueChains[r]];
  const residue = `${chain ? `${chain}:` : ""}${names.residues[scene.residueNames[r]]} ${residueNumber(scene, r)}`;
  return `'${text}' takes part of ${residue}: move whole residues (byres ${text})`;
}

/**
 * Why the mask's atoms (on the scene, the composition of the objects), selected by `text`, cannot move to an object
 * named `name`, the first refusal met: no atom, atoms of a docking or of a trajectory, every atom of an object, part of
 * a residue; null when they can. `taken`: how many of the atoms are of each object, in order.
 */
export function moveRefusal(objects: readonly SessionObject[], taken: readonly number[], scene: Scene,
  mask: Uint8Array, text: string, name: string): string | null {
  if (taken.every((n) => n === 0)) return noAtomsRefusal(text);
  const of = objects.flatMap((object, k) => (taken[k] > 0 ? [{ object, n: taken[k] }] : []));
  return of.map(({ object }) => kindRefusal(object)).find((r) => r !== null)
    ?? of.map(({ object, n }) => wholeRefusal(object, n, name)).find((r) => r !== null)
    ?? residueRefusal(scene, mask, text);
}

/** The firsts of these composed atoms and residues, in the order given, with the composition's breaks (none: absent). */
function picked(firsts: FirstIn, atoms: readonly number[], residues: readonly number[],
  breaks: ReadonlyMap<number, readonly number[]>): FirstIn {
  return {
    ids: Uint32Array.from(atoms, (c) => firsts.ids[c]), indices: Uint32Array.from(atoms, (c) => firsts.indices[c]),
    residues: { ids: Uint32Array.from(residues, (c) => firsts.residues.ids[c]),
      indices: Uint32Array.from(residues, (c) => firsts.residues.indices[c]) },
    ...(breaks.size > 0 ? { breaks } : {}),
  };
}

/**
 * Per id, where a block of the installed scene begins among the atoms first there after their first block (the index
 * there of its first atom), with those the objects say already (FirstIn.breaks): what every firstIn a move gives says,
 * so that the composition keeps each block it had, a composed scene installed as one object's included. `firsts`: per
 * composed atom of the objects' layout, where it was first.
 */
export function breaksOf(objects: readonly LaidObject[], installed: Scene, layout: Layout,
  firsts: FirstIn): Map<number, number[]> {
  const all = new Map<number, Set<number>>();
  const add = (id: number, index: number) => all.set(id, (all.get(id) ?? new Set<number>()).add(index));
  for (const o of objects) for (const [id, at] of o.firstIn?.breaks ?? []) for (const index of at) add(id, index);
  const starts = new Set(layout.blocks.map((b) => b.start));
  for (const { start, atoms } of installed.header.blocks ?? []) {
    if (atoms > 0 && start < layout.atoms && !starts.has(start)) add(firsts.ids[start], firsts.indices[start]);
  }
  return new Map([...all].map(([id, at]) => [id, [...at].sort((a, b) => a - b)]));
}

/**
 * The move of the mask's atoms (on `installed`, the composition of the list's objects, selected by `text`) to a new
 * object named `name`: each object they left, its scene those of its atoms that stay (subScene: in order, its bonds
 * between them, the others gone) named as it is, its title and periodic cell kept; the new object's scene, `taken` (the
 * mask's atoms as subScene gave them on this very scene earlier) or the mask's atoms now; where the atoms and residues
 * of each were first, as they were. Throws, changing nothing (but `taken`, named), when the mask is not the scene's size,
 * for moveRefusal's refusals, when `taken` has another number of atoms, when an object of that name is open, or for a
 * name that is no object's (nameObject).
 */
export function moveOut(list: ObjectList, installed: Scene, name: string, mask: Uint8Array, text: string,
  taken?: Scene): MoveOut {
  const count = maskAtoms(installed, mask), objects = list.objects;
  const layout = layoutOf(objects), owners = layout.atomOwners, counts = objects.map(() => 0);
  for (let c = 0; c < mask.length; c++) if (mask[c]) counts[owners[c]]++;
  const refusal = moveRefusal(objects, counts, installed, mask, text, name);
  if (refusal) throw new Error(refusal);
  const own = taken ?? subScene(installed, mask);
  if (own.header.atoms !== count) throw new Error(`the atoms taken are ${own.header.atoms}, the mask's ${count}`);
  if (list.isOpen(name)) throw new Error(`'${name}' is already open`);
  const scene = nameObject(own, name), firsts = composedFirsts(objects, layout);
  const breaks = breaksOf(objects, installed, layout, firsts), left = new Map<number, LeftObject>();
  objects.forEach((o, k) => {
    if (counts[k] === 0) return;
    const n = o.scene.header.atoms, keep = new Uint8Array(n), atoms: number[] = [];
    const kept = new Uint8Array(o.scene.header.residues);
    for (let i = 0; i < n; i++) {
      if (mask[layout.atomOf(k, i)]) continue;
      keep[i] = kept[o.scene.residueIndex[i]] = 1;
      atoms.push(layout.atomOf(k, i));
    }
    const residues: number[] = [];
    kept.forEach((v, r) => { if (v) residues.push(layout.residueOf(k, r)); });
    const less = nameObject(subScene(o.scene, keep), o.name);
    less.header.box = o.scene.header.box && [...o.scene.header.box]; // its periodic cell, which subScene leaves out
    left.set(o.id, { scene: less, firstIn: picked(firsts, atoms, residues, breaks) });
  });
  // Its atoms and residues in the composition's order, as subScene takes them.
  const atoms: number[] = [], held = new Uint8Array(installed.header.residues), residues: number[] = [];
  for (let c = 0; c < mask.length; c++) {
    if (!mask[c]) continue;
    atoms.push(c);
    held[installed.residueIndex[c]] = 1;
  }
  held.forEach((v, r) => { if (v) residues.push(r); });
  const from = objects.filter((_, k) => counts[k] > 0).map((o) => o.name);
  return { left, scene, firstIn: picked(firsts, atoms, residues, breaks), from };
}
