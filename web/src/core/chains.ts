// The polymer chains of a structure, told apart alike for `superpose` (matching.ts) and for the sequence (sequence.ts).
//
// A chain is the residues of a polymer (protein, or nucleic acid) under one chain letter. Without letters, or with one
// letter for all, they part where no backbone bond joins two residues and either the numbering goes back or their guide
// atoms are over APART: such chains are called 1, 2, 3… in order; a chain alone that has a letter keeps it.
// All that is told by the residues that have a letter of their own (GLY's G), and by them alone. The others (a cap, UNK),
// asked for (`unlettered`), then go to those chains, which stay as they are, by name too: to the one of their chain letter;
// where chains part by place, to the one they are bonded to, else to the one beside them that they go on from, or that goes
// on from them. Those of none are chains of their own, told apart in the same way and called after the rest.
// Pure, on arrays: no DOM, nothing of the session here.
import { AMINO_LETTERS, nucleotideLetter, parentAminoAcid } from "./residues.ts";
import type { Scene } from "./scene.ts";

/** Two residues without a letter whose guide atoms are farther apart (Å), no bond joining them, are of two chains. */
const APART = 25;

/** What a chain is made of. */
export type Kind = "protein" | "nucleic";

/** A chain by its residues, in the file's order. */
export interface ChainResidues {
  /** Its letter, or its number in order (1, 2, 3…) when it has none of its own. */
  readonly name: string;
  /** Whether its name is the letter the file gives it. */
  readonly lettered: boolean;
  readonly kind: Kind;
  readonly residues: readonly number[];
}

/** The chains of a structure, and what telling them apart found of each residue. */
export interface Chains {
  readonly chains: readonly ChainResidues[];
  /** Per residue of a polymer, its one letter, its parent's; undefined for one that has none (a cap: ACE, NME). */
  readonly letters: readonly (string | undefined)[];
  /** Per residue, its guide atom (CA, C4'), −1 without one. */
  readonly guide: Int32Array;
  /** Per residue, the one its backbone goes on from (C–N, O3'–P), −1 for none. */
  readonly before: Int32Array;
}

/** What chainsIn may be told. */
export interface ChainsAsked {
  /** Where the atoms are (x, y, z each): the structure's own positions when not given. */
  readonly at?: ArrayLike<number>;
  /** Whether a residue of a polymer that has no letter of its own is in its chain too (else it is in none). */
  readonly unlettered?: boolean;
  /** The residues that are of the structure: every one when not given. */
  readonly of?: (residue: number) => boolean;
}

/** The letter of a residue of this name, undefined without one. */
function letterOf(written: string, kind: Kind): string | undefined {
  const name = written.trim().toUpperCase();
  return kind === "protein" ? AMINO_LETTERS.get(parentAminoAcid(name)) : nucleotideLetter(name);
}

/** The residues of a chain as they are gathered; `loose`: told from the next by where it is, not by its letter. */
interface Gathered {
  readonly kind: Kind;
  readonly letter: string;
  readonly loose: boolean;
  readonly residues: number[];
  /** The guide atom of its last residue that has one, −1 before any. */
  guide: number;
}

/** What each chain is called, those of `first` before the `rest`: its letter, or a number that is none's letter. */
function called(first: readonly Gathered[], rest: readonly Gathered[]): Map<Gathered, { name: string; lettered: boolean }> {
  const names = new Map<Gathered, { name: string; lettered: boolean }>(), used = new Set<string>();
  let number = 0;
  for (const those of [first, rest]) {
    const alone = (letter: string) => !used.has(letter) && those.filter((g) => g.letter === letter).length === 1;
    const keep = those.filter(({ letter, loose }) => letter !== "" && (!loose || alone(letter)));
    for (const g of keep) {
      names.set(g, { name: g.letter, lettered: true });
      used.add(g.letter);
    }
    for (const g of those) {
      if (names.has(g)) continue;
      do number++; while (used.has(String(number)));
      names.set(g, { name: String(number), lettered: false });
      used.add(String(number));
    }
  }
  return names;
}

/** The chains of a structure, in the order of their first residues. */
export function chainsIn(scene: Scene, { at = scene.positions, unlettered = false, of }: ChainsAsked = {}): Chains {
  const { names, categories, residues: R, atoms, bonds } = scene.header, { residueIndex, atomNames } = scene;
  const named = (...wanted: string[]) => Uint8Array.from(names.atoms, (name) => (wanted.includes(name) ? 1 : 0));
  const protein = categories.indexOf("protein"), nucleic = categories.indexOf("nucleic");
  const guides = { protein: named("CA"), nucleic: named("C4'", "C4*") };
  const kinds = new Array<Kind | undefined>(R).fill(undefined), guide = new Int32Array(R).fill(-1);
  const first = new Int32Array(R).fill(-1);
  for (let i = 0; i < atoms; i++) {
    const r = residueIndex[i], category = scene.categories[i];
    if (of && !of(r)) continue;
    if (first[r] < 0) first[r] = i;
    const kind = kinds[r] ??= category === protein ? "protein" : category === nucleic ? "nucleic" : undefined;
    if (kind && guide[r] < 0 && guides[kind][atomNames[i]]) guide[r] = i;
  }
  // Per residue, the one its backbone goes on from: C–N, O3'–P.
  const before = new Int32Array(R).fill(-1), ends = [named("C"), named("O3'", "O3*")], starts = [named("N"), named("P")];
  const joins = (i: number, j: number) => {
    const from = residueIndex[i], to = residueIndex[j];
    if (from !== to && ends.some((end, k) => end[atomNames[i]] && starts[k][atomNames[j]])) before[to] = from;
  };
  for (let k = 0; k < Math.min(bonds, scene.bonds.length >> 1); k++) {
    joins(scene.bonds[k * 2], scene.bonds[k * 2 + 1]);
    joins(scene.bonds[k * 2 + 1], scene.bonds[k * 2]);
  }
  const letters = kinds.map((kind, r) => kind && letterOf(names.residues[scene.residueNames[r]], kind));
  const chainOf = (r: number) => names.chains[scene.residueChains[r]].trim(), numbers = scene.residueNumbers;
  const all = new Set<string>();
  for (let r = 0; r < R; r++) if (letters[r]) all.add(chainOf(r));
  const far = (i: number, j: number) => i >= 0 && j >= 0
    && Math.hypot(at[i * 3] - at[j * 3], at[i * 3 + 1] - at[j * 3 + 1], at[i * 3 + 2] - at[j * 3 + 2]) > APART;
  /** Whether residue r may follow p, before it in the file, in one chain, the atoms i of p's and j of r's saying where. */
  const goesOn = (p: number, r: number, i: number, j: number) =>
    before[r] === p || before[p] === r || !(numbers[r] < numbers[p] || far(i, j));
  /** The atom that says where a residue is: its guide atom; for one without a letter that has none (a cap), its first. */
  const spot = (r: number) => (guide[r] >= 0 || letters[r] ? guide[r] : first[r]);

  const gathered: Gathered[] = [], byLetter = new Map<string, Gathered>();
  const chainWith = new Array<Gathered | undefined>(R).fill(undefined);
  /** Gather in chains, by the rule above, the residues of these that are in none yet. */
  const gather = (these: (r: number) => boolean) => {
    let last: Gathered | null = null; // the loose one gathered last
    for (let r = 0; r < R; r++) {
      const kind = kinds[r];
      if (!kind || chainWith[r] || !these(r)) continue;
      const letter = chainOf(r), loose = letter === "" || all.size === 1, key = `${kind} ${letter}`;
      let chain: Gathered | null = loose ? last : byLetter.get(key) ?? null;
      if (loose && chain && (chain.kind !== kind || chain.letter !== letter
        || !goesOn(chain.residues[chain.residues.length - 1], r, chain.guide, spot(r)))) chain = null;
      if (!chain) {
        gathered.push(chain = { kind, letter, loose, residues: [], guide: -1 });
        if (!loose) byLetter.set(key, chain);
      }
      if (loose) last = chain;
      chain.residues.push(r);
      chainWith[r] = chain;
      if (spot(r) >= 0) chain.guide = spot(r);
    }
  };
  /** Put in the loose chains there are the residues without a letter that go with them: the bonded first, then the near. */
  const attach = () => {
    const after = new Int32Array(R).fill(-1), polymer = Array.from(kinds.keys()).filter((r) => kinds[r]);
    before.forEach((from, r) => { if (from >= 0) after[from] = r; });
    const put = (r: number, beside: number, near: boolean) => {
      const chain = beside >= 0 ? chainWith[beside] : undefined;
      if (chainWith[r] || !chain?.loose || chain.kind !== kinds[r] || chain.letter !== chainOf(r)) return;
      const p = Math.min(r, beside), q = Math.max(r, beside);
      if (near && !goesOn(p, q, spot(p), spot(q))) return;
      chain.residues.push(r);
      chainWith[r] = chain;
    };
    for (const near of [false, true]) {
      for (let k = 0; k < polymer.length; k++) put(polymer[k], near ? polymer[k - 1] ?? -1 : before[polymer[k]], near);
      for (let k = polymer.length - 1; k >= 0; k--) put(polymer[k], near ? polymer[k + 1] ?? -1 : after[polymer[k]], near);
    }
  };

  gather((r) => Boolean(letters[r]));
  const told = gathered.length;
  if (unlettered) {
    attach();
    gather(() => true);
  }
  const calls = called(gathered.slice(0, told), gathered.slice(told));
  for (const { residues } of gathered) residues.sort((a, b) => a - b);
  gathered.sort((a, b) => a.residues[0] - b.residues[0]);
  const chains = gathered.map((g): ChainResidues => ({ ...calls.get(g)!, kind: g.kind, residues: g.residues }));
  return { chains, letters, guide, before };
}
