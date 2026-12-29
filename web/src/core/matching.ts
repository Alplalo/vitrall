// What of one structure corresponds to what of another: the chains of each, their alignment by sequence, which chain goes
// with which, and the fit of one on the other by all the residues so paired (`superpose`, session/superpose_commands.ts).
//
// - A chain is the residues of a polymer (protein, or nucleic acid) under one chain letter. Without letters, or with one
//   letter for all, they part where no backbone bond joins two residues and either the numbering goes back or their
//   guide atoms are over APART: such chains are called 1, 2, 3… in order; a chain alone that has a letter keeps it. A
//   residue with no letter of its own (a cap: ACE, NME) is in none.
// - Two chains of one kind are aligned over their whole length, the gaps at the ends free (Gotoh's algorithm): BLOSUM62
//   for proteins, 5 and −4 for nucleic acids, a gap 9 and 1 more for each residue of it. Once for each pair of sequences
//   that differ, whatever the chains that have them.
// - They are alike (LIKE) with 20 pairs, or half of the shorter one's residues when that is fewer, and 20 % of the shorter
//   one's residues identical.
// - The pairing: every way of pairing the most chains one to one, each with one alike, is fitted (waysOf). Only when there
//   are too many (WAYS) is it guessed (waysFromStarts): each alike pair is a start, whose fit is applied; the others take,
//   nearest first (the mean square of their pairs' distances), an alike chain each; two partners are exchanged while that
//   lowers the sum of the squares; then all are fitted together. The best pairs the most chains, then deviates the least.
// - What is fitted are the guide atoms (CA, C4') of all the pairs that have both, by least squares (fit.ts). The pairing is
//   worked out on sums (PairSums), never through the atoms again, so that so many are tried.
// Pure, on arrays: no DOM, nothing of the session here.
import { fitSums, joinSums, pairSums, type PairSums, squaresAfter, type TurnedFit } from "./fit.ts";
import { AMINO_LETTERS, nucleotideLetter, parentAminoAcid } from "./residues.ts";
import type { Scene } from "./scene.ts";

/** When two chains are alike: how many pairs of residues, and which part of the shorter one's identical. */
const LIKE = { pairs: 20, identity: 0.2 };
/** Two residues without a letter whose guide atoms are farther apart (Å), no bond joining them, are of two chains. */
const APART = 25;
/** What a gap costs, and what each of its residues adds. */
const GAP = 9, MORE = 1;
/** The fewest pairs a fit takes. */
export const FEWEST_PAIRS = 3;
/** Another pairing whose deviation is within this of the best's (Å) is nearly the same. */
export const NEARLY = 0.5;
/** Two guide atoms this close (Å) once fitted are said to be together. */
export const TOGETHER = 2;
/** The most rounds of a fit on the core. */
const ROUNDS = 10;
/** The most ways of pairing the chains that are all tried, seven on seven, and the most steps taken to list them. */
const WAYS = 5040, STEPS = 200_000;

/** What a chain is made of. */
export type Kind = "protein" | "nucleic";

/** A chain: its name, its residues' letters and numbers, in order, and where their guide atoms are. */
export interface Chain {
  /** Its letter, or its number in order (1, 2, 3…) when it has none of its own. */
  readonly name: string;
  /** Whether its name is the letter the file gives it. */
  readonly lettered: boolean;
  readonly kind: Kind;
  /** One letter a residue: its parent's. */
  readonly letters: string;
  /** As a range of `resi` takes them, without their insertion codes: the order is the file's (trypsin's 184A is before
   * its 184), and two of one number, whatever their codes, do not go back. */
  readonly numbers: readonly number[];
  /** Per residue, its guide atom's x, y, z: not numbers without one. */
  readonly at: Float64Array;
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

/**
 * The chains of a structure, in the order of their first residues, each with those of its residues that have an atom in
 * `part` (a mask of its atoms), a chain with none left out; the chains are told apart on the whole structure. `at`: where
 * its atoms are (x, y, z each), its own positions when not given.
 */
export function chainsOf(scene: Scene, part: ArrayLike<number>, at: ArrayLike<number> = scene.positions): Chain[] {
  const { names, categories, residues: R, atoms, bonds } = scene.header, { residueIndex, atomNames } = scene;
  const named = (...wanted: string[]) => Uint8Array.from(names.atoms, (name) => (wanted.includes(name) ? 1 : 0));
  const protein = categories.indexOf("protein"), nucleic = categories.indexOf("nucleic");
  const guides = { protein: named("CA"), nucleic: named("C4'", "C4*") };
  const kinds = new Array<Kind | undefined>(R), guide = new Int32Array(R).fill(-1), taken = new Uint8Array(R);
  for (let i = 0; i < atoms; i++) {
    const r = residueIndex[i], category = scene.categories[i];
    if (part[i]) taken[r] = 1;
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

  const gathered: Gathered[] = [], byLetter = new Map<string, Gathered>();
  let last: Gathered | null = null; // the loose one gathered last
  for (let r = 0; r < R; r++) {
    const kind = kinds[r];
    if (!kind || !letters[r]) continue;
    const letter = chainOf(r), loose = letter === "" || all.size === 1, key = `${kind} ${letter}`;
    let chain: Gathered | null = loose ? last : byLetter.get(key) ?? null;
    if (loose && chain) {
      const previous = chain.residues[chain.residues.length - 1];
      const joined = before[r] === previous || before[previous] === r;
      const parts = !joined && (numbers[r] < numbers[previous] || far(chain.guide, guide[r]));
      if (chain.kind !== kind || parts) chain = null;
    }
    if (!chain) {
      gathered.push(chain = { kind, letter, loose, residues: [], guide: -1 });
      if (!loose) byLetter.set(key, chain);
    }
    if (loose) last = chain;
    chain.residues.push(r);
    if (guide[r] >= 0) chain.guide = guide[r];
  }

  let number = 0;
  const alone = gathered.length === 1, used = new Set(gathered.flatMap((g) => (g.loose ? [] : [g.letter])));
  return gathered.flatMap(({ kind, letter, loose, residues }): Chain[] => {
    const lettered = letter !== "" && (!loose || alone);
    if (!lettered) do number++; while (used.has(String(number)));
    const own = residues.filter((r) => taken[r]);
    if (own.length === 0) return [];
    return [{ name: lettered ? letter : String(number), lettered, kind, letters: own.map((r) => letters[r]).join(""),
      numbers: own.map((r) => numbers[r]),
      at: Float64Array.from({ length: own.length * 3 }, (_, k) => {
        const i = guide[own[Math.floor(k / 3)]];
        return i < 0 ? NaN : at[i * 3 + (k % 3)];
      }) }];
  });
}

// ---- the alignment of two sequences ---------------------------------------------------------------------------------

/** The amino acids, in the order of BLOSUM62's rows. */
const AMINO = "ARNDCQEGHILKMFPSTWYV";
/** BLOSUM62 (Henikoff & Henikoff, 1992): each row up to its diagonal. */
const BLOSUM62 = ["4", "-1 5", "-2 0 6", "-2 -2 1 6", "0 -3 -3 -3 9", "-1 1 0 0 -3 5", "-1 0 0 2 -4 2 5",
  "0 -2 0 -1 -3 -2 -2 6", "-2 0 1 -1 -3 0 0 -2 8", "-1 -3 -3 -3 -1 -3 -3 -4 -3 4", "-1 -2 -3 -4 -1 -2 -3 -4 -3 2 4",
  "-1 2 0 -1 -3 1 1 -2 -1 -3 -2 5", "-1 -1 -2 -3 -1 0 -2 -3 -2 1 2 -1 5", "-2 -3 -3 -3 -2 -3 -3 -3 -1 0 0 -3 0 6",
  "-1 -2 -2 -1 -3 -1 -1 -2 -2 -3 -3 -1 -2 -4 7", "1 -1 1 0 -1 0 0 0 -1 -2 -2 0 -1 -2 -1 4",
  "0 -1 0 -1 -1 -1 -1 -2 -2 -1 -1 -1 -1 -2 -1 1 5", "-3 -3 -4 -4 -2 -2 -3 -2 -2 -3 -2 -3 -1 1 -4 -3 -2 11",
  "-2 -2 -2 -3 -2 -1 -2 -3 2 -1 -1 -2 -1 3 -3 -2 -2 2 7", "0 -3 -3 -3 -1 -2 -2 -3 -3 3 1 -2 1 -1 -2 -2 0 -3 -1 4"]
  .map((row) => row.split(" ").map(Number));
const BASES = "ACGTU";

/** Each kind's letters, and what two of them score, by their places among those. */
const SCORES: Readonly<Record<Kind, { readonly letters: string; readonly scores: Int8Array }>> = {
  protein: { letters: AMINO, scores: Int8Array.from({ length: AMINO.length ** 2 }, (_, k) => {
    const i = Math.floor(k / AMINO.length), j = k % AMINO.length;
    return i >= j ? BLOSUM62[i][j] : BLOSUM62[j][i];
  }) },
  nucleic: { letters: BASES, scores: Int8Array.from({ length: BASES.length ** 2 }, (_, k) =>
    (Math.floor(k / BASES.length) === k % BASES.length ? 5 : -4)) },
};

/** Two sequences aligned: the residues paired, the k-th of `a` with the k-th of `b`, and how many are the same. */
export interface Aligned {
  readonly a: readonly number[];
  readonly b: readonly number[];
  readonly identical: number;
}

/** How a cell of the alignment was come to: by a gap in one or the other (else by a pair), and whether that gap goes on. */
const IN_B = 1, IN_A = 2, B_ON = 4, A_ON = 8;
/** Less than any alignment scores, and far from what 32 bits hold. */
const NEVER = -(2 ** 30);

/** The best alignment of two sequences of this kind over their whole length, the gaps at the ends free. */
export function alignLetters(a: string, b: string, kind: Kind): Aligned {
  const { letters, scores } = SCORES[kind], size = letters.length, m = a.length, n = b.length, width = n + 1;
  const codes = (text: string) => Int32Array.from(text, (letter) => letters.indexOf(letter));
  const first = codes(a), second = codes(b), trace = new Uint8Array((m + 1) * width);
  // Of the row before: the best score at each cell, and the best that ends with a gap in b.
  const best = new Int32Array(width), inB = new Int32Array(width).fill(NEVER);
  let score = NEVER, i = 0, j = 0;
  for (let p = 1; p <= m; p++) {
    const row = first[p - 1] * size;
    let corner = 0, here = 0, inA = NEVER;
    for (let q = 1; q <= n; q++) {
      let how = 0, gap = best[q] - GAP - MORE, on = inB[q] - MORE;
      if (on > gap) how |= B_ON;
      const down = inB[q] = Math.max(gap, on);
      gap = here - GAP - MORE;
      on = inA - MORE;
      if (on > gap) how |= A_ON;
      inA = Math.max(gap, on);
      here = corner + scores[row + second[q - 1]];
      if (down > here || inA > here) {
        how |= inA > down ? IN_A : IN_B;
        here = Math.max(down, inA);
      }
      trace[p * width + q] = how;
      corner = best[q];
      best[q] = here;
    }
    // Either may end first: b here, a in the last row.
    if (n > 0 && here >= score) [score, i, j] = [here, p, n];
  }
  for (let q = n - 1; q > 0; q--) if (m > 0 && best[q] > score) [score, i, j] = [best[q], m, q];
  const pairs: [number, number][] = [];
  for (let gap = 0; i > 0 && j > 0;) {
    const how = trace[i * width + j];
    if (gap === 0 && !(how & (IN_A | IN_B))) pairs.push([--i, --j]);
    else if (gap === 0) gap = how & (IN_A | IN_B);
    else if (gap === IN_B) {
      if (!(how & B_ON)) gap = 0;
      i--;
    } else {
      if (!(how & A_ON)) gap = 0;
      j--;
    }
  }
  pairs.reverse();
  return { a: pairs.map(([x]) => x), b: pairs.map(([, y]) => y), identical: pairs.filter(([x, y]) => a[x] === b[y]).length };
}

// ---- which chain goes with which ------------------------------------------------------------------------------------

/** A chain of one structure with one of the other, aligned. */
export interface ChainPair {
  readonly a: Chain;
  readonly b: Chain;
  readonly aligned: Aligned;
  readonly alike: boolean;
}

/** Which part of the shorter one's residues are the same in the other. */
export function identityOf({ a, b, aligned }: ChainPair): number {
  return aligned.identical / Math.min(a.letters.length, b.letters.length);
}

/** Every chain of `a` with every one of `b` of its kind, in their order. `known`: the alignments made, by their sequences,
 * for several calls to share. */
export function compareChains(a: readonly Chain[], b: readonly Chain[], known = new Map<string, Aligned>()): ChainPair[] {
  return a.flatMap((x) => b.filter((y) => y.kind === x.kind).map((y): ChainPair => {
    const key = `${x.kind} ${x.letters} ${y.letters}`;
    let aligned = known.get(key);
    if (!aligned) known.set(key, aligned = alignLetters(x.letters, y.letters, x.kind));
    const shorter = Math.min(x.letters.length, y.letters.length), pair = { a: x, b: y, aligned, alike: false };
    const alike = aligned.a.length >= Math.min(LIKE.pairs, shorter / 2) && identityOf(pair) >= LIKE.identity;
    return { ...pair, alike };
  }));
}

/** The chains paired in order, the first of a kind with the first, whatever their likeness (of compareChains's pairs). */
export function inOrder(pairs: readonly ChainPair[]): ChainPair[] {
  const a = new Set<Chain>(), b = new Set<Chain>();
  return pairs.filter((pair) => {
    if (a.has(pair.a) || b.has(pair.b)) return false;
    a.add(pair.a);
    b.add(pair.b);
    return true;
  });
}

/** The guide atoms of these chains' pairs of residues, where both have one: those that move, and those they go onto (x, y,
 * z each); and how many pairs lack one. */
function pointsOf(pairs: readonly ChainPair[]): { moving: Float64Array; reference: Float64Array; lacking: number } {
  const moving: number[] = [], reference: number[] = [];
  let lacking = 0;
  for (const { a, b, aligned } of pairs) {
    aligned.a.forEach((x, k) => {
      const from = a.at.subarray(x * 3, x * 3 + 3), y = aligned.b[k], to = b.at.subarray(y * 3, y * 3 + 3);
      if (from.every(Number.isFinite) && to.every(Number.isFinite)) {
        moving.push(from[0], from[1], from[2]);
        reference.push(to[0], to[1], to[2]);
      } else lacking++;
    });
  }
  return { moving: Float64Array.from(moving), reference: Float64Array.from(reference), lacking };
}

/** Chains paired one to one, in the order of the first structure's, the motion that brings those of `a` onto those of
 * `b`, and the deviation (Å, root mean square) of the guide atoms fitted, `atoms` of them. */
export interface Pairing {
  readonly pairs: readonly ChainPair[];
  readonly fit: TurnedFit;
  readonly deviation: number;
  readonly atoms: number;
}

/** These chains fitted together, their sums given or worked out; null with too few pairs of guide atoms for a fit. */
export function pairingOf(pairs: readonly ChainPair[], sums: readonly PairSums[] = pairs.map(sumsOf)): Pairing | null {
  const all = joinSums(sums);
  if (all.n < FEWEST_PAIRS) return null;
  const fit = fitSums(all);
  return { pairs, fit, deviation: Math.sqrt(squaresAfter(all, fit) / all.n), atoms: all.n };
}

/** The sums of a pair of chains' guide atoms. */
function sumsOf(pair: ChainPair): PairSums {
  const { moving, reference } = pointsOf([pair]);
  return pairSums(moving, reference);
}

/**
 * Every way of pairing the most chains one to one, in their order, as places among these pairs, each with a guide atom at
 * least, whose sums are given: as few of `a`'s are left alone as can be, one more only when no way with fewer has the
 * guide atoms a fit takes. Null when they are over WAYS, or took over STEPS to list.
 */
function waysOf(like: readonly ChainPair[], sums: readonly PairSums[]): number[][] | null {
  const own = new Map<Chain, number[]>(); // per chain of `a`, its pairs
  like.forEach(({ a }, k) => own.set(a, [...(own.get(a) ?? []), k]));
  const chains = [...own.values()], n = chains.length;
  // The fewest left alone of the chains from each one on: the most that can be paired at once, by augmenting paths.
  const holder = new Map<Chain, number>(), fewest = new Array<number>(n + 1).fill(0);
  const finds = (c: number, seen: Set<Chain>): boolean => chains[c].some((k) => {
    const { b } = like[k];
    if (seen.has(b)) return false;
    seen.add(b);
    const other = holder.get(b);
    if (other !== undefined && !finds(other, seen)) return false;
    holder.set(b, c);
    return true;
  });
  for (let c = n - 1; c >= 0; c--) fewest[c] = fewest[c + 1] + (finds(c, new Set()) ? 0 : 1);

  const ways: number[][] = [], way: number[] = [], taken = new Set<Chain>();
  let steps = 0;
  /** Go on with the chains from this one, `alone` of them to be left alone, the pairs so far having `atoms` guide atoms. */
  const pair = (c: number, alone: number, atoms: number) => {
    if (alone < fewest[c] || ways.length > WAYS || ++steps > STEPS) return;
    if (c === n) {
      if (alone === 0 && atoms >= FEWEST_PAIRS) ways.push([...way]);
      return;
    }
    for (const k of chains[c]) {
      const { b } = like[k];
      if (taken.has(b)) continue;
      taken.add(b);
      way.push(k);
      pair(c + 1, alone, atoms + sums[k].n);
      way.pop();
      taken.delete(b);
    }
    pair(c + 1, alone - 1, atoms);
  };
  for (let alone = fewest[0]; alone < n && ways.length === 0 && steps <= STEPS; alone++) pair(0, alone, 0);
  return ways.length > WAYS || steps > STEPS ? null : ways;
}

/** Ways of pairing chains too many for waysOf, as it gives them: one from each pair, whose fit says which are near. */
function waysFromStarts(like: readonly ChainPair[], sums: readonly PairSums[]): number[][] {
  const found = new Map<string, number[]>(), index = new Map<Chain, Map<Chain, number>>();
  like.forEach(({ a, b }, k) => index.set(a, (index.get(a) ?? new Map<Chain, number>()).set(b, k)));
  for (let start = 0; start < like.length; start++) {
    const fit = fitSums(sums[start]), squares = sums.map((s) => squaresAfter(s, fit));
    const near = squares.map((s, k) => (k === start ? -1 : s / sums[k].n)); // the start itself first
    const order = like.map((_, k) => k).sort((x, y) => near[x] - near[y]);
    const pairs = inOrder(order.map((k) => like[k])).map(({ a, b }) => index.get(a)!.get(b)!);
    for (let lower = true; lower;) {
      lower = false;
      for (let p = 0; p < pairs.length; p++) {
        for (let q = p + 1; q < pairs.length; q++) {
          const x = index.get(like[pairs[p]].a)!.get(like[pairs[q]].b), y = index.get(like[pairs[q]].a)!.get(like[pairs[p]].b);
          if (x === undefined || y === undefined) continue;
          if (!(squares[x] + squares[y] < squares[pairs[p]] + squares[pairs[q]] - 1e-6)) continue;
          [pairs[p], pairs[q], lower] = [x, y, true];
        }
      }
    }
    pairs.sort((x, y) => x - y);
    found.set(pairs.join(), pairs);
  }
  return [...found.values()];
}

/** The pairing of these alike pairs of chains that is best, and the next best when it pairs as many within NEARLY of it;
 * null when no such pairs, one to one, have together the guide atoms a fit takes. */
export function pairChains(like: readonly ChainPair[]): { best: Pairing; next: Pairing | null } | null {
  const measured = like.map((pair) => ({ pair, sums: sumsOf(pair) })).filter(({ sums }) => sums.n > 0);
  const usable = measured.map(({ pair }) => pair), sums = measured.map((m) => m.sums);
  const all = (waysOf(usable, sums) ?? waysFromStarts(usable, sums)).flatMap((way) =>
    pairingOf(way.map((k) => usable[k]), way.map((k) => sums[k])) ?? []);
  // Of two the same to the last digits, the one found first: the chains in their order.
  const better = (x: Pairing, y: Pairing) => x.pairs.length > y.pairs.length
    || (x.pairs.length === y.pairs.length && x.deviation < y.deviation - 1e-4);
  const least = (of: readonly Pairing[]) => of.reduce<Pairing | null>((best, x) => (!best || better(x, best) ? x : best), null);
  const best = least(all);
  if (!best) return null;
  const next = least(all.filter((x) => x !== best));
  return { best, next: next && next.pairs.length === best.pairs.length && next.deviation <= best.deviation + NEARLY
    ? next : null };
}

// ---- what it comes to -----------------------------------------------------------------------------------------------

/** A pairing measured. */
export interface Measured {
  /** The motion to apply: the pairing's, or that of its core. */
  readonly fit: TurnedFit;
  /** How many of the guide atoms fitted are within TOGETHER of theirs, by the pairing's fit. */
  readonly within: number;
  /** With a core: how many guide atoms it kept, and their deviation (Å). */
  readonly core: { readonly deviation: number; readonly atoms: number } | null;
  /** How many pairs of residues lack a guide atom, and are not fitted. */
  readonly lacking: number;
  /** How many pairs of residues there are, and how many are the same. */
  readonly residues: number;
  readonly identical: number;
}

/** How far each point moving is from its own once this motion is applied. */
function distances(moving: Float64Array, reference: Float64Array, { rotation: r, translation: t }: TurnedFit): Float64Array {
  return Float64Array.from({ length: moving.length / 3 }, (_, k) => {
    const [x, y, z] = moving.subarray(k * 3, k * 3 + 3);
    return Math.hypot(...[0, 1, 2].map((a) =>
      r[a * 3] * x + r[a * 3 + 1] * y + r[a * 3 + 2] * z + t[a] - reference[k * 3 + a]));
  });
}

/** What the pairing comes to; with `core`, fitted again on the pairs under twice the deviation until they stay the same,
 * at most ROUNDS times. */
export function measure(pairing: Pairing, core: boolean): Measured {
  const { moving, reference, lacking } = pointsOf(pairing.pairs);
  let { fit, deviation } = pairing, atoms = moving.length / 3, kept = new Uint8Array(atoms).fill(1);
  let away = distances(moving, reference, fit);
  const within = away.reduce((n, d) => n + (d <= TOGETHER ? 1 : 0), 0);
  for (let round = 0; core && round < ROUNDS; round++) {
    const next = Uint8Array.from(away, (d) => (d < 2 * deviation ? 1 : 0));
    const n = next.reduce((sum, v) => sum + v, 0);
    if (n < FEWEST_PAIRS || next.every((v, k) => v === kept[k])) break;
    [kept, atoms, fit] = [next, n, fitSums(pairSums(moving, reference, next))];
    away = distances(moving, reference, fit);
    deviation = Math.sqrt(away.reduce((sum, d, k) => sum + (next[k] ? d * d : 0), 0) / n);
  }
  const sum = (of: (aligned: Aligned) => number) => pairing.pairs.reduce((n, { aligned }) => n + of(aligned), 0);
  return { fit, within, core: core ? { deviation, atoms } : null, lacking, residues: sum((x) => x.a.length),
    identical: sum((x) => x.identical) };
}
