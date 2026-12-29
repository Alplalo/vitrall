// How solid the ribbon of a `figure` is, in ordinary `opacity` lines (figure_view_commands.ts runs them).
//
// First by how far it is from the ligand (bandLines): the nearer, the more solid. Then, at the end (lastLines), that of the
// residues there, solid, so that none floats off it, but one that by itself covers MUCH of what is to be seen; and that of the
// others in the way (faintOf), FAINT, but one that covers less than that beside a residue there in its chain, in steps, so that
// the ribbon does not break off next to it. Pure: no DOM, no GPU, no session.
import type { Covered } from "../core/covered.ts";
import type { Scene } from "../core/scene.ts";
import { selectAtoms } from "../core/select.ts";
import { indexText } from "./kept_text.ts";
import { writableName } from "./ligands.ts";

/** What has a ribbon, in words. */
export const RIBBONS = "protein or nucleic";
/** The ribbon's opacity within so many Å of the ligand, the farthest first, and beyond them all: percents. */
export const BANDS: readonly (readonly [within: number, percent: number])[] = [[14, 45], [10, 65], [6, 80]];
export const BEYOND = 25;
/** How much of what is to be seen is to be seen, for the ribbon to be left as it is; and how many times it is looked at. */
export const ENOUGH_SEEN = 0.93;
export const LOOKED = 3;
/** The share of what is to be seen from which on one that covers it covers much. */
export const MUCH = 0.02;
/** The opacity of a residue there, and of one there that covers much: percents. */
export const HELD = 95, HELD_COVERS = 40;
/** That of what is in the way; and, covering little, that of the first and the second from a residue there. */
export const FAINT = 12, STEPS: readonly number[] = [60, 35];
/** How many residues more, each side of one that covers, are in the way too. */
const BESIDE = 2;

/** One of any of these texts. */
export const anyOf = (texts: readonly string[]): string => (texts.length === 1 ? texts[0] : texts.map((t) => `(${t})`).join(" or "));

/** The lines that make the ribbon fainter the farther it is from the atoms of the text. */
export function bandLines(text: string): string[] {
  return [`opacity ${BEYOND}, ${RIBBONS}, cartoon`,
    ...BANDS.map(([within, percent]) => `opacity ${percent}, (${RIBBONS}) and byres within ${within} of (${text}), cartoon`)];
}

/** Whether two residues are of one chain, of one object. */
const together = ({ residueChains, residueOwners }: Pick<Scene, "residueChains" | "residueOwners">, a: number, b: number): boolean =>
  residueChains[a] === residueChains[b] && residueOwners?.[a] === residueOwners?.[b];

/** The residues whose ribbon is in the way: those there are, and those that cover, with BESIDE more each side in their
 * chain; null when none is to be added. `ribbons`, the residues drawn as ribbons. */
export function faintOf(scene: Scene, by: Covered["by"], ribbons: ArrayLike<number>, faint: Uint8Array): Uint8Array | null {
  const out = faint.slice();
  for (const { what } of by) {
    if (what < 0 || !ribbons[what]) continue;
    for (let r = Math.max(0, what - BESIDE); r <= Math.min(scene.header.residues - 1, what + BESIDE); r++) {
      if (ribbons[r] && together(scene, r, what)) out[r] = 1;
    }
  }
  return out.some((v, r) => v !== faint[r]) ? out : null;
}

/** What the last lines are made from, each by residue. */
export interface InTheWay {
  /** The residues there: in contact, bonded, or that a metal holds. */
  readonly there: ReadonlySet<number>;
  /** Those drawn as ribbons, and of them those in the way, not 0 each. */
  readonly ribbons: ArrayLike<number>;
  readonly faint: ArrayLike<number>;
  /** The share of what is to be seen that each covers, the most it was found to; none for one that covers nothing. */
  readonly covers: ReadonlyMap<number, number>;
}

/** The lines of the end: those in the way, the steps beside the residues there, then these. */
export function lastLines(scene: Scene, { there, ribbons, faint, covers }: InTheWay): string[] {
  const { residues } = scene.header, levels = new Map<number, Uint8Array>();
  const step = (r: number): number | undefined =>
    STEPS.find((_, k) => [r - k - 1, r + k + 1].some((other) => there.has(other) && together(scene, r, other)));
  for (let r = 0; r < residues; r++) {
    if (!ribbons[r] || !(there.has(r) || faint[r])) continue;
    const much = (covers.get(r) ?? 0) >= MUCH;
    const percent = there.has(r) ? (much ? HELD_COVERS : HELD) : (much ? undefined : step(r)) ?? FAINT;
    if (!levels.has(percent)) levels.set(percent, new Uint8Array(residues));
    levels.get(percent)![r] = 1;
  }
  return [FAINT, ...[...STEPS].reverse(), HELD_COVERS, HELD].flatMap((percent) => {
    const those = levels.get(percent);
    return those ? [`opacity ${percent}, ${ribbonText(scene, those)}, cartoon`] : [];
  });
}

/** The words for these residues of the polymers: by their chains and numbers when those name no other of them. */
export function ribbonText(scene: Scene, those: Uint8Array): string {
  const { header, residueChains, residueNumbers, residueOwners, residueIndex, categories } = scene;
  const groups = new Map<string, number[]>(), several = (header.objects?.length ?? 0) > 1;
  let written = true;
  those.forEach((v, r) => {
    if (v === 0) return;
    const chain = header.names.chains[residueChains[r]], object = several ? header.objects![residueOwners![r]] : null;
    written &&= writableName(chain) && (object === null || writableName(object));
    const of = `chain ${chain}${object === null ? "" : ` and object ${object}`}`;
    groups.set(of, [...(groups.get(of) ?? []), residueNumbers[r]]);
  });
  const words = anyOf([...groups].map(([of, numbers]) => {
    const ranges: [number, number][] = [];
    for (const k of [...new Set(numbers)].sort((a, b) => a - b)) {
      const last = ranges.at(-1);
      if (last && k === last[1] + 1) last[1] = k;
      else ranges.push([k, k]);
    }
    return `${of} and resi ${ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(" ")}`;
  }));
  const polymer = ["protein", "nucleic"].map((kind) => header.categories.indexOf(kind)), firsts = new Uint8Array(header.atoms);
  residueIndex.forEach((r, i) => { if (those[r] && residueIndex[i - 1] !== r) firsts[i] = 1; });
  if (!written) return `byres ${indexText(firsts)}`;
  const read = selectAtoms(scene, words);
  return read.every((v, i) => !polymer.includes(categories[i]) || v === those[residueIndex[i]]) ? words : `byres ${indexText(firsts)}`;
}
