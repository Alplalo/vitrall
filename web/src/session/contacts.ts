// Which pairs of polar atoms of a residue and a ligand are its contacts, for `figure` (figure_view.ts finds the pairs: an N, O
// or S each, near enough, but two sulphurs and two atoms within three covalent bonds).
//
// Out go two sure acceptors farther than ACCEPTORS_WITHIN, no hydrogen being between them, and two atoms that hold one same
// metal. Of what is left, the nearest first: the first always; another of an atom of the residue not used yet, with every
// angle at both ends (an atom bonded, no hydrogen and no metal – the end – the other end) of ANGLE or more; one of an atom
// used, within AGAIN_WITHIN alone and at AGAIN_ANGLE or more.
//
// A sure acceptor is an oxygen without hydrogen: of an amino acid, any but the hydroxyl of Ser, Thr and Tyr (one with
// a phosphate or anything else on it is no hydroxyl); of another molecule, one with two neighbours, or with one that is P or
// S, or a carbon that is within DOUBLE of it or has another oxygen of one neighbour. In doubt, it is none. Pure: no DOM, no
// GPU, no session.
import { SLACK } from "../core/near.ts";
import { METALS, type Neighbours } from "../core/overlaps.ts";
import { aminoAcid } from "../core/residues.ts";
import type { Scene } from "../core/scene.ts";

/** How near two sure acceptors are a contact all the same (Å): one has a hydrogen the file does not say. */
export const ACCEPTORS_WITHIN = 2.7;
/** The least angle of a second contact (degrees); of an atom of the residue used already, how near it is too (Å). */
export const ANGLE = 90, AGAIN_WITHIN = 3.2, AGAIN_ANGLE = 100;
/** How far a carbon is, at most, from an oxygen it has a double bond with (Å). */
export const DOUBLE = 1.3;
/** As SLACK, of an angle (degrees). */
const TURN = 1e-3;

const HYDROGEN = 1, CARBON = 6, OXYGEN = 8, PHOSPHORUS = 15, SULPHUR = 16;
/** The oxygen of an amino acid that has a hydrogen, whether the file has it or not, by its residue. */
const HYDROXYLS: ReadonlyMap<string, string> = new Map([["SER", "OG"], ["THR", "OG1"], ["TYR", "OH"]]);

/** Two polar atoms: the residue's, that of what the figure is of, and their distance (Å). */
export interface Pair {
  readonly atom: number;
  readonly own: number;
  readonly distance: number;
}

/** Which of the pairs of one residue are its contacts, the nearest first. `amino` says whether a residue is an amino acid,
 * `holds` gives the metals an atom holds. */
export function contactRule({ positions: p, elements, residueIndex, residueNames, atomNames, header: { names } }:
  Pick<Scene, "positions" | "elements" | "residueIndex" | "residueNames" | "atomNames" | "header">, { start, list }: Neighbours,
  amino: (residue: number) => boolean, holds: ReadonlyMap<number, ReadonlySet<number>>): <P extends Pair>(pairs: readonly P[]) => P[] {
  const between = (i: number, j: number): number[] => [0, 1, 2].map((k) => p[j * 3 + k] - p[i * 3 + k]);
  /** What an atom is bonded to, but the metals. */
  const bonded = (i: number): number[] => Array.from(list.subarray(start[i], start[i + 1])).filter((j) => !METALS.has(elements[j]));
  /** Whether an oxygen of an amino acid is a hydroxyl's: a phosphoserine's has none, nor one bonded to anything more. */
  const hydroxyl = (i: number): boolean => bonded(i).length < 2
    && HYDROXYLS.get(aminoAcid(names.residues[residueNames[residueIndex[i]]])) === names.atoms[atomNames[i]];
  const acceptor = (i: number): boolean => {
    const beside = bonded(i);
    if (elements[i] !== OXYGEN || beside.some((j) => elements[j] === HYDROGEN)) return false;
    if (amino(residueIndex[i])) return !hydroxyl(i);
    if (beside.length !== 1) return beside.length === 2;
    const [on] = beside;
    if (elements[on] !== CARBON) return elements[on] === PHOSPHORUS || elements[on] === SULPHUR;
    return Math.hypot(...between(i, on)) <= DOUBLE + SLACK
      || bonded(on).some((j) => j !== i && elements[j] === OXYGEN && bonded(j).length === 1);
  };
  /** The least of the angles at both ends; 180 when neither has any. */
  const angle = (i: number, j: number): number => {
    let least = 180;
    for (const [end, other] of [[i, j], [j, i]]) {
      const [x, y, z] = between(end, other);
      for (const c of bonded(end)) {
        if (elements[c] === HYDROGEN) continue;
        const [u, v, w] = between(end, c), cosine = (x * u + y * v + z * w) / (Math.hypot(x, y, z) * Math.hypot(u, v, w));
        least = Math.min(least, Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI);
      }
    }
    return least + TURN;
  };
  const oneMetal = (i: number, j: number): boolean => [...holds.get(i) ?? []].some((metal) => holds.get(j)?.has(metal));

  return (pairs) => {
    const kept: (typeof pairs)[number][] = [], used = new Set<number>();
    for (const pair of [...pairs].sort((a, b) => a.distance - b.distance || a.atom - b.atom || a.own - b.own)) {
      const { atom, own, distance } = pair;
      if (oneMetal(atom, own) || (distance > ACCEPTORS_WITHIN + SLACK && acceptor(atom) && acceptor(own))) continue;
      if (kept.length > 0 && (used.has(atom) ? distance > AGAIN_WITHIN + SLACK || angle(atom, own) < AGAIN_ANGLE : angle(atom, own) < ANGLE)) continue;
      used.add(atom);
      kept.push(pair);
    }
    return kept;
  };
}
