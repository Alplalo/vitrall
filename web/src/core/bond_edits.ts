// What a calculation is drawn with between two atoms: a whole stick, a dashed one (a bond half made or half broken) or
// nothing. The core's lists say it (`atoms.bonds`, `metal_metal` and `partial`), and the person's own word on a pair
// goes over them, in every geometry the calculation has, though the lists may change from one to another (`steps.bonds`).
// Pure: the opening (app/opening.ts) keeps the words with their scene, the commands `bond` and `unbond`
// (session/bond_edit_commands.ts) give them.
import { atomInfo, type Scene } from "./scene.ts";

/** What is drawn between two atoms. */
export type BondWord = "whole" | "partial" | "none";

/** The person's words on some pairs of atoms, by their key (pairKey). */
export type BondEdits = ReadonlyMap<string, BondWord>;

/** No word on any pair. */
export const NO_EDITS: BondEdits = new Map();

/** The pairs of a calculation as the core lists them, each list flat: its bonds, its pairs of metals side by side and its
 * partial bonds, these two absent when there are none. */
export interface BondedAtoms {
  readonly bonds: ArrayLike<number>;
  readonly metal_metal?: ArrayLike<number>;
  readonly partial?: ArrayLike<number>;
}

/** The lists of a calculation of several geometries, where they change: the first geometry, from 0, that each are of, and
 * the lists, the first geometry's first. The core sends them only when they are not the same all along. */
export type BondRuns = readonly (readonly [number, BondedAtoms])[];

/** The lists of geometry `frame` (from 0): `atoms`' own without runs. The same object for all the geometries they are of. */
export function bondsAt(atoms: BondedAtoms, runs: BondRuns | undefined, frame: number): BondedAtoms {
  let at = atoms;
  for (const [first, lists] of runs ?? []) {
    if (first > frame) break;
    at = lists;
  }
  return at;
}

/** The lists of all the geometries, once each time they change. */
export function allBonds(atoms: BondedAtoms, runs: BondRuns | undefined): readonly BondedAtoms[] {
  return runs?.map(([, lists]) => lists) ?? [atoms];
}

/** What a calculation is drawn with, each list flat. */
export interface DrawnBonds {
  /** The whole sticks: the bonds, the pairs of metals when they are drawn, then those the person asked for. */
  readonly whole: readonly number[];
  /** The dashed ones: the core's, then those the person asked for. */
  readonly partial: readonly number[];
  /** Those of both lists the person asked for: drawn however far apart their atoms are. */
  readonly asked: readonly number[];
  /** The pairs of metals, drawn or not, but those with a word of their own. */
  readonly contacts: readonly number[];
}

/** A pair's key among the words, the same in either order of its atoms. */
export function pairKey(i: number, j: number): string {
  return `${Math.min(i, j)}-${Math.max(i, j)}`;
}

/** The pairs of a flat list that have no word of their own. */
function unsaid(pairs: ArrayLike<number> | undefined, edits: BondEdits): number[] {
  const out: number[] = [];
  for (let k = 0; pairs && k + 1 < pairs.length; k += 2) {
    if (!edits.has(pairKey(pairs[k], pairs[k + 1]))) out.push(pairs[k], pairs[k + 1]);
  }
  return out;
}

/** The pairs the person said this of. */
function said(edits: BondEdits, word: BondWord): number[] {
  return [...edits].flatMap(([key, own]) => (own === word ? key.split("-").map(Number) : []));
}

/** The lists a calculation is drawn with: the core's, its pairs of metals among the whole ones when `metalMetal`, and
 * over them the person's words. */
export function drawnBonds(atoms: BondedAtoms, metalMetal: boolean, edits: BondEdits): DrawnBonds {
  const contacts = unsaid(atoms.metal_metal, edits);
  const whole = said(edits, "whole"), partial = said(edits, "partial");
  return {
    whole: [...unsaid(atoms.bonds, edits), ...(metalMetal ? contacts : []), ...whole],
    partial: [...unsaid(atoms.partial, edits), ...partial],
    asked: [...whole, ...partial],
    contacts,
  };
}

/** The words that change something in one of these geometries, given by their lists: one that says in all of them what there
 * would be without it is forgotten. The same object when none is. */
export function heldEdits(geometries: readonly BondedAtoms[], metalMetal: boolean, edits: BondEdits): BondEdits {
  const held = new Set<string>();
  for (const atoms of geometries) {
    if (held.size === edits.size) break; // all of them do already
    const { whole, partial } = drawnBonds(atoms, metalMetal, NO_EDITS);
    const without = new Map<string, BondWord>();
    for (let k = 0; k < whole.length; k += 2) without.set(pairKey(whole[k], whole[k + 1]), "whole");
    for (let k = 0; k < partial.length; k += 2) without.set(pairKey(partial[k], partial[k + 1]), "partial");
    for (const [key, word] of edits) if (word !== (without.get(key) ?? "none")) held.add(key);
  }
  return held.size === edits.size ? edits : new Map([...edits].filter(([key]) => held.has(key)));
}

/** What follows from the lists of a geometry, the metals' switch and the person's words. */
export interface FollowingBonds {
  /** The words that change something at that geometry (heldEdits). */
  readonly here: BondEdits;
  /** Its pairs of metals, drawn or not, but those with a word of their own. */
  readonly contacts: readonly number[];
}

/** What follows from them, worked out once: kept while they are the same lists, the same words and the same switch. */
export function keptBonds(): (lists: BondedAtoms, metalMetal: boolean, edits: BondEdits) => FollowingBonds {
  const kept = new WeakMap<BondedAtoms, FollowingBonds & { readonly metalMetal: boolean; readonly edits: BondEdits }>();
  return (lists, metalMetal, edits) => {
    const last = kept.get(lists);
    if (last && last.metalMetal === metalMetal && last.edits === edits) return last;
    const here = heldEdits([lists], metalMetal, edits);
    const made = { metalMetal, edits, here, contacts: drawnBonds(lists, metalMetal, here).contacts };
    kept.set(lists, made);
    return made;
  };
}

/** The words once the person says this of atoms i and j, over what they said of them before, in a calculation of these
 * geometries. */
export function withWord(geometries: readonly BondedAtoms[], metalMetal: boolean, edits: BondEdits, i: number, j: number,
  word: BondWord): BondEdits {
  return heldEdits(geometries, metalMetal, new Map(edits).set(pairKey(i, j), word));
}

/** Whether both say the same words of the same pairs. */
export function sameEdits(a: BondEdits, b: BondEdits): boolean {
  return a === b || (a.size === b.size && [...a].every(([key, word]) => b.get(key) === word));
}

/** How the command that gives a word starts. */
const GIVES: Readonly<Record<BondWord, string>> = { whole: "bond", partial: "bond partial", none: "unbond" };

/** The lines that give the metals' switch and the words again, in a session: `bonds metal-metal on` while it is on, then
 * `bond index 0, index 1`, `bond partial …` or `unbond …` for each word. */
export function bondLines(metalMetal: boolean, edits: BondEdits): string[] {
  return [...(metalMetal ? ["bonds metal-metal on"] : []),
    ...[...edits].map(([key, word]) => `${GIVES[word]} ${key.split("-").map((atom) => `index ${atom}`).join(", ")}`)];
}

/** A pair of a scene's atoms by their names, `N1-H2`, in the order given. */
export function pairName(scene: Scene, i: number, j: number): string {
  return `${atomInfo(scene, i).atom}-${atomInfo(scene, j).atom}`;
}
