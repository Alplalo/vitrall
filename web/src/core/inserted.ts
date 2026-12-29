// What `resi 60` leaves out: it is the residue 60 without an insertion code (core/select.ts), not 60A nor 60B. A selection
// that takes nothing is told when only a letter is missing. Pure.
import { residueNumber, type Scene } from "./scene.ts";
import { evaluateSelection, type Selection, type SelectionContext } from "./select.ts";

/** The name of the set of a number's residues with a letter: no name a set of a person's can have. */
const setOf = (number: number) => ` ${number}`;

/** The selection with each residue named alone without a letter, those numbers added to `alone`, taking the set of its
 * number too. */
function widened(s: Selection, alone: Set<number>): Selection {
  if (s.kind === "and" || s.kind === "or") return { ...s, terms: s.terms.map((term) => widened(term, alone)) };
  if (s.kind === "resi") {
    const numbers = s.ranges.filter(([, , own]) => own === 0).map(([number]) => number);
    for (const number of numbers) alone.add(number);
    return { kind: "or", terms: [s, ...numbers.map((number) => ({ kind: "set" as const, name: setOf(number), position: 0 }))] };
  }
  return "of" in s ? { ...s, of: widened(s.of, alone) } : s;
}

/** The residues with a letter of each number the selection names alone without one, and what it takes when these of them
 * are taken with their numbers; null when there are none. */
function leftOut(selection: Selection, scene: Scene, context: SelectionContext):
  { alone: number[]; lettered: number[]; taking(residues: readonly number[]): Uint8Array } | null {
  const { insertions, residueNumbers, residueIndex, header } = scene;
  const alone = new Set<number>(), wider = widened(selection, alone), lettered: number[] = [];
  for (let r = 0; insertions && r < header.residues; r++) if (insertions[r] && alone.has(residueNumbers[r])) lettered.push(r);
  if (lettered.length === 0) return null;
  const taking = (residues: readonly number[]) => {
    const those = new Set(residues), own = new Map([...alone].map((n) => [setOf(n), new Uint8Array(header.atoms)] as const));
    for (let i = 0; i < header.atoms; i++) {
      const r = residueIndex[i];
      if (those.has(r)) own.get(setOf(residueNumbers[r]))![i] = 1;
    }
    return evaluateSelection(wider, scene, { ...context, sets: new Map([...(context.sets ?? []), ...own]) });
  };
  return { alone: [...alone], lettered, taking };
}

/**
 * For a selection that takes no atom of the scene: when it would take some were each `resi N` of it any N, whatever its
 * letter, the residues there are of each such number, 'resi 60: here only 60A, 60B', in the order of the scene; empty
 * when that is not why. They are those through which it would take some atom, its own or (`water and within 3 of resi 60`)
 * another's, whatever else it asks holding; but none of a chain that has the residue without a letter too: there the
 * letter is not what is missing.
 */
export function onlyInserted(selection: Selection, scene: Scene, context: SelectionContext = {}): string[] {
  const left = leftOut(selection, scene, context);
  if (!left || !left.taking(left.lettered).some((v) => v !== 0)) return [];
  const { insertions, residueNumbers, residueChains, residueOwners, header } = scene;
  const chainOf = (r: number) => `${residueOwners?.[r] ?? 0} ${residueChains[r]}`;
  return left.alone.flatMap((number) => {
    const plain = new Set<string>();
    for (let r = 0; r < header.residues; r++) if (residueNumbers[r] === number && !insertions![r]) plain.add(chainOf(r));
    // What the other numbers' take without this one's is not taken through them.
    const others = left.lettered.filter((r) => residueNumbers[r] !== number), without = left.taking(others);
    const there = left.lettered.filter((r) => residueNumbers[r] === number && !plain.has(chainOf(r))
      && left.taking([...others, r]).some((v, i) => v !== 0 && !without[i]));
    const names = [...new Set(there.map((r) => residueNumber(scene, r)))];
    return names.length > 0 ? [`resi ${number}: here only ${names.join(", ")}`] : [];
  });
}
