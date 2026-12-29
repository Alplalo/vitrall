// The bonds of a structure's metals to other residues, which the core lists apart from the bonds (Scene.coordination):
// drawn with them, and read by nothing else (molecules, overlaps and the interactions engine read the bonds). And which of
// all the pairs drawn are a metal's, drawn as rods of glass: a solid stick is a covalent bond. Pure.
import { METALS } from "./overlaps.ts";
import type { Scene } from "./scene.ts";

/** The arrays sticksOf made, by the coordination and the bonds they are of. */
const STICKS = new WeakMap<Uint32Array, WeakMap<Uint32Array, Uint32Array>>();

/**
 * The pairs drawn as whole sticks, flat: the bonds, then the coordination. Without any, the bonds' own array; else the
 * same array each time while the scene's two are the same ones, so that another array says that the sticks changed.
 */
export function sticksOf(scene: Pick<Scene, "bonds" | "coordination">): Uint32Array {
  const { bonds, coordination } = scene;
  if (!coordination?.length) return bonds;
  let byBonds = STICKS.get(coordination);
  if (!byBonds) STICKS.set(coordination, byBonds = new WeakMap());
  let sticks = byBonds.get(bonds);
  if (!sticks) {
    sticks = new Uint32Array(bonds.length + coordination.length);
    sticks.set(bonds);
    sticks.set(coordination, bonds.length);
    byBonds.set(bonds, sticks);
  }
  return sticks;
}

/** What glassOf gave, by the sticks and the elements it is of. */
const GLASS = new WeakMap<Uint32Array, WeakMap<Uint8Array, { readonly glass: Uint8Array | null }>>();

/**
 * Which of the pairs sticksOf gives are drawn as rods of glass, whatever list each comes from: those with a metal, 1 in
 * their byte (one a pair). Null without any; the same array each time while the scene's arrays are the same ones.
 */
export function glassOf(scene: Pick<Scene, "bonds" | "coordination" | "elements">): Uint8Array | null {
  const sticks = sticksOf(scene), { elements } = scene;
  let byElements = GLASS.get(sticks);
  if (!byElements) GLASS.set(sticks, byElements = new WeakMap());
  const known = byElements.get(elements);
  if (known) return known.glass;
  let glass: Uint8Array | null = null;
  for (let k = 0; k < sticks.length; k += 2) {
    if (METALS.has(elements[sticks[k]]) || METALS.has(elements[sticks[k + 1]])) {
      (glass ??= new Uint8Array(sticks.length / 2))[k / 2] = 1;
    }
  }
  byElements.set(elements, { glass });
  return glass;
}

/**
 * The coordination of a scene made of others, as a field to spread into it (none without any): each part's pairs after
 * the previous part's, atom i of the k-th part being atom `at(k, i)` of the scene, or left out when that is negative,
 * and its pairs with it.
 */
export function coordinationOf(parts: readonly Pick<Scene, "coordination">[],
                               at: (part: number, atom: number) => number): Pick<Scene, "coordination"> {
  const pairs: number[] = [];
  parts.forEach(({ coordination }, k) => {
    for (let c = 0; coordination && c < coordination.length; c += 2) {
      const i = at(k, coordination[c]), j = at(k, coordination[c + 1]);
      if (i >= 0 && j >= 0) pairs.push(i, j);
    }
  });
  return pairs.length ? { coordination: new Uint32Array(pairs) } : {};
}
