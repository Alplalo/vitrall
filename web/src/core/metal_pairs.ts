// The pairs of metals side by side in a calculation, which the core lists apart from its bonds (`atoms.metal_metal`):
// how many, of what and how far apart, and the texts that say so. Pure: the command `bonds` (session/bond_commands.ts)
// and the panel's box (ui/metal_pairs.ts) say them.
import { SYMBOLS } from "./select.ts";

/** What is told of a calculation's metal pairs. */
export interface MetalPairs {
  readonly count: number;
  /** The two symbols in alphabetical order, `Fe-Fe`, or `metal-metal` when the pairs are of different elements. */
  readonly of: string;
  /** The shortest and the longest distance (Å). */
  readonly shortest: number;
  readonly longest: number;
}

/** The atoms at the geometry shown: their positions (Å, x, y, z each), their atomic numbers and the pairs, flat, absent
 * when there are none. */
export interface PairedAtoms {
  readonly positions: ArrayLike<number>;
  readonly elements: ArrayLike<number>;
  readonly metal_metal?: ArrayLike<number>;
}

/** What is told of these atoms' metal pairs, null when there are none. */
export function metalPairs({ positions, elements, metal_metal: pairs }: PairedAtoms): MetalPairs | null {
  if (!pairs?.length) return null;
  const kinds = new Set<string>();
  let shortest = Infinity, longest = 0;
  for (let k = 0; k < pairs.length; k += 2) {
    const i = pairs[k], j = pairs[k + 1];
    kinds.add([SYMBOLS[elements[i]], SYMBOLS[elements[j]]].sort().join("-"));
    const distance = Math.hypot(...[0, 1, 2].map((axis) => positions[i * 3 + axis] - positions[j * 3 + axis]));
    shortest = Math.min(shortest, distance);
    longest = Math.max(longest, distance);
  }
  const [kind] = kinds;
  return { count: pairs.length / 2, of: kinds.size === 1 ? kind : "metal-metal", shortest, longest };
}

/** `6 Fe-Fe contacts`, `1 Fe-Fe contact`. */
export function contactsText({ count, of }: MetalPairs): string {
  return `${count} ${of} contact${count === 1 ? "" : "s"}`;
}

/** `2.68-2.88 Å`, or `2.70 Å` when both read the same. */
export function distancesText({ shortest, longest }: MetalPairs): string {
  const [from, to] = [shortest, longest].map((distance) => distance.toFixed(2));
  return `${from === to ? from : `${from}-${to}`} Å`;
}
