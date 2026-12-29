// A partial bond on the GPU: entries of the bonds' buffer after the whole ones, one for each of its dashes, the dash's
// number (from 1) in the four high bits of its first index, 0 on a whole bond's and ROD on a metal's, drawn as a rod of
// glass. Its odd dashes lie on the first atom's half and its even ones on the second's, from the middle outward;
// shaders/cylinders.wgsl (`dashSpan`, `halvesOf`) places them and leaves out those that fall beyond their atom. The
// entries of a bond the person put by hand, whole or partial, have the high bit of their second index set: the shader
// draws them however long they are. Pure.
import { pairKey } from "../core/bond_edits.ts";

/** How many dashes a partial bond has, seven on each half. */
export const DASHES = 14;

/** The number of a whole bond drawn as a rod of glass, where a dash has its own (cylinders.wgsl's ROD). */
export const ROD = 15;

/** Where the dash's number starts in an entry's first index (cylinders.wgsl's DASH_BITS). */
export const DASH_BITS = 28;

/** The bit of an entry's second index set when the person put the bond by hand (cylinders.wgsl's ASKED_BIT). */
export const ASKED_BIT = 31;

/** The bonds' buffer: the whole bonds (atom pairs, flat) as they are, those of `glass` (a byte a pair, not 0) numbered
 * ROD, then each partial one's dashes; those of the pairs `asked` for by hand marked. Without partial bonds, pairs asked
 * for or rods, the very array given. */
export function bondEntries(bonds: Uint32Array, partial: Uint32Array | null | undefined,
  asked: Uint32Array | null | undefined = null, glass: Uint8Array | null = null): Uint32Array {
  if (!partial?.length && !asked?.length && !glass) return bonds;
  const byHand = new Set<string>();
  for (let k = 0; asked && k < asked.length; k += 2) byHand.add(pairKey(asked[k], asked[k + 1]));
  const second = (i: number, j: number) => (byHand.has(pairKey(i, j)) ? (j | (1 << ASKED_BIT)) >>> 0 : j);
  const numbered = (i: number, number: number) => (i | (number << DASH_BITS)) >>> 0;
  const out = new Uint32Array(bonds.length + (partial?.length ?? 0) * DASHES);
  out.set(bonds);
  if (byHand.size) for (let k = 0; k < bonds.length; k += 2) out[k + 1] = second(bonds[k], bonds[k + 1]);
  if (glass) for (let k = 0; k < bonds.length; k += 2) if (glass[k / 2]) out[k] = numbered(bonds[k], ROD);
  let at = bonds.length;
  for (let k = 0; partial && k < partial.length; k += 2) {
    const last = second(partial[k], partial[k + 1]);
    for (let dash = 1; dash <= DASHES; dash++) {
      out[at++] = numbered(partial[k], dash);
      out[at++] = last;
    }
  }
  return out;
}
