// What corresponds to what in two structures (core/matching.ts), on chains made here: how they are told apart and named, their
// alignment, which goes with which, the fit, its core, and the time it takes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFit, type Fit, fitSums, joinSums, kabsch, pairSums, rmsd, squaresAfter } from "../src/core/fit.ts";
import { alignLetters, type Chain, chainsOf, compareChains, identityOf, inOrder, type Kind, measure, pairChains, pairingOf }
  from "../src/core/matching.ts";
import { AMINO_LETTERS } from "../src/core/residues.ts";
import type { Scene } from "../src/core/scene.ts";

const NAMES = new Map(Array.from(AMINO_LETTERS, ([name, letter]) => [letter, name] as const));

/** Numbers from 0 to 1, the same for the same seed. */
function random(seed: number): () => number {
  let state = seed * 7919 + 1;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

/** A sequence of n letters, of all the amino acids or of those given. */
function sequence(seed: number, n: number, letters = "ARNDCQEGHILKMFPSTWYV"): string {
  const next = random(seed);
  return Array.from({ length: n }, () => letters[Math.floor(next() * letters.length)]).join("");
}

/** Where the guide atoms of a fold are: one of its own for each seed, in no plane, around x. */
const fold = (seed: number, n: number, x = 0): number[] => Array.from({ length: n }, (_, k) =>
  [x + 9 * Math.sin(0.31 * k + seed), 9 * Math.cos(0.43 * k + 2 * seed), 8 * Math.sin(0.17 * k + seed * seed) + 0.05 * k]).flat();

const chain = (name: string, letters: string, at: ArrayLike<number>, kind: Kind = "protein"): Chain =>
  ({ name, lettered: true, kind, letters, numbers: Array.from(letters, (_, k) => k + 1), at: Float64Array.from(at) });

const TURN: Fit = { rotation: [0.36, 0.48, -0.8, -0.8, 0.6, 0, 0.48, 0.64, 0.6], translation: [40, -7, 12] };
/** The chain moved by TURN, under another name, less the residues of these places. */
function moved(from: Chain, name: string, without: readonly number[] = []): Chain {
  const kept = Array.from(from.letters, (_, k) => k).filter((k) => !without.includes(k)), at = applyFit(from.at, TURN);
  return chain(name, kept.map((k) => from.letters[k]).join(""), kept.flatMap((k) => [...at.subarray(k * 3, k * 3 + 3)]), from.kind);
}

const said = (pairs: readonly { a: Chain; b: Chain }[]) => pairs.map(({ a, b }) => `${a.name}=${b.name}`).join(" ");
const alike = (a: readonly Chain[], b: readonly Chain[]) => compareChains(a, b).filter((pair) => pair.alike);

// ---- the chains of a scene ------------------------------------------------------------------------------------------

/** One chain of a scene: its letter, its residues' names, where their guide atoms are, and its first number. */
interface Made { letter: string; names: string[]; at: number[]; first?: number; joined?: boolean }

/** A scene of these chains, three atoms a residue, each bonded to the next one's unless it says it is not. */
function sceneOf(chains: Made[]): Scene {
  const residues = chains.flatMap((c) => c.names.map((name, k) =>
    ({ name, letter: c.letter, number: (c.first ?? 1) + k, at: c.at.slice(k * 3, k * 3 + 3), follows: k > 0 && c.joined !== false })));
  const base = ({ name }: { name: string }) => /^[DR]?[ACGTU][35]?$/.test(name), n = residues.length * 3;
  const tables = { atoms: ["N", "CA", "C", "P", "C4'", "O3'"], residues: [...new Set(residues.map((r) => r.name))],
    chains: [...new Set(residues.map((r) => r.letter))] };
  const bonds = residues.flatMap((r, k) => (r.follows ? [k * 3 - 1, k * 3] : []));
  return {
    header: { format: "vitrall-scene", version: 2, title: "made", atoms: n, bonds: bonds.length / 2, residues: residues.length,
      bounds: [[0, 0, 0], [1, 1, 1]], box: null, categories: ["other", "protein", "nucleic"], names: tables, arrays: {} },
    positions: Float32Array.from(residues.flatMap(({ at: [x, y, z] }) => [x - 1.4, y, z, x, y, z, x + 1.5, y, z])),
    elements: new Uint8Array(n).fill(6), categories: Uint8Array.from(residues.flatMap((r) => Array(3).fill(base(r) ? 2 : 1))),
    radii: new Float32Array(n).fill(1.7), residueIndex: Uint32Array.from({ length: n }, (_, i) => Math.floor(i / 3)),
    bonds: Uint32Array.from(bonds), atomNames: Uint16Array.from(residues.flatMap((r) => (base(r) ? [3, 4, 5] : [0, 1, 2]))),
    residueNames: Uint16Array.from(residues, (r) => tables.residues.indexOf(r.name)),
    residueChains: Uint16Array.from(residues, (r) => tables.chains.indexOf(r.letter)),
    residueNumbers: Int32Array.from(residues, (r) => r.number),
  };
}

const named = (letters: string) => Array.from(letters, (letter) => NAMES.get(letter)!);
const all = (scene: Scene) => new Uint8Array(scene.header.atoms).fill(1);
const told = (scene: Scene, part = all(scene)) => chainsOf(scene, part).map((c) => `${c.name}:${c.letters}`).join(" ");

test("chains: by their letters, wherever their residues are; a residue's letter its parent's, a cap in none", () => {
  const scene = sceneOf([{ letter: "A", names: ["ACE", "NALA", "HIE", "CYX"], at: fold(1, 4) },
    { letter: "B", names: ["GLY", "ASH"], at: fold(2, 2, 40) }, { letter: "A", names: ["CLYS"], at: fold(1, 1, 80), first: 9 }]);
  assert.equal(told(scene), "A:AHCK B:GD");
  const [a] = chainsOf(scene, all(scene));
  assert.deepEqual([a.numbers, a.lettered, a.at.length], [[2, 3, 4, 9], true, 12]);
  assert.deepEqual([...a.at.slice(0, 3)], [...scene.positions.slice(3 * 4, 3 * 5)]); // NALA's CA
});

test("chains without letters part where nothing joins them and the numbers go back, or the next is far", () => {
  const [one, two] = [named("ARND"), named("GHIL")];
  const parts = (letter: string, second: Partial<Made> = {}, x = 10) => told(sceneOf([{ letter, names: one, at: fold(1, 4) },
    { letter, names: two, at: fold(1, 4, x), first: 5, ...second }]));
  assert.equal(parts(""), "1:ARNDGHIL"); // a loop that is not there: one chain, which has no letter
  assert.equal(parts("Q"), "Q:ARNDGHIL"); // one alone that has a letter keeps it
  assert.equal(parts("", {}, 60), "1:ARND 2:GHIL");
  assert.equal(parts("Q", {}, 60), "1:ARND 2:GHIL"); // one letter for all says nothing
  assert.equal(parts("", { first: 1 }), "1:ARND 2:GHIL");
  // Bonded, they are one chain however far, whatever its numbers.
  const bonded = sceneOf([{ letter: "", names: [...one, ...two], at: [...fold(1, 4), ...fold(1, 4, 60)] }]);
  bonded.residueNumbers.set([1, 2, 3, 4], 4);
  assert.equal(told(bonded), "1:ARNDGHIL");
  // Some with letters: those without part as such, under numbers no chain has for a letter.
  assert.equal(told(sceneOf([{ letter: "1", names: one, at: fold(1, 4) }, { letter: "", names: two, at: fold(1, 4) },
    { letter: "", names: one, at: fold(1, 4) }])), "1:ARND 2:GHIL 3:ARND");
});

test("nucleic acids are chains of their own, by their C4'; a part named keeps the names the whole gives", () => {
  const scene = sceneOf([{ letter: "", names: ["DA5", "DC", "DG3"], at: fold(1, 3) }, { letter: "", names: ["RA5", "RU"], at: fold(2, 2) },
    { letter: "", names: named("GHI"), at: fold(3, 3), first: 3 }]);
  assert.equal(told(scene), "1:ACG 2:AU 3:GHI");
  assert.deepEqual(chainsOf(scene, all(scene)).map((c) => c.kind), ["nucleic", "nucleic", "protein"]);
  const part = all(scene).fill(0, 0, 12); // the first four residues not in it
  assert.equal(told(scene, part), "2:U 3:GHI");
});

// ---- the alignment --------------------------------------------------------------------------------------------------

test("two sequences are aligned over their whole length: a gap, mutations, ends that are not there", () => {
  const whole = sequence(5, 120), cut = whole.slice(8, 40) + whole.slice(47, 110);
  const { a, b, identical } = alignLetters(cut, whole, "protein");
  assert.deepEqual([a.length, identical], [cut.length, cut.length]);
  a.forEach((x, k) => assert.equal(b[k], x < 32 ? x + 8 : x + 15));
  // The other way round, the same pairs.
  const back = alignLetters(whole, cut, "protein");
  assert.deepEqual([back.a, back.b], [b, a]);
  // Every fifth residue another: still each with its own.
  const mutated = Array.from(whole, (letter, k) => (k % 5 ? letter : letter === "G" ? "A" : "G")).join("");
  const found = alignLetters(mutated, whole, "protein");
  assert.deepEqual([found.a, found.identical], [found.b, 96]);
  assert.deepEqual(alignLetters("ACGTTGCA", "TTACGTAGCATT", "nucleic").b, [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(alignLetters("", "ARN", "protein"), { a: [], b: [], identical: 0 });
});

test("a gap costs 9 and 1 more for each residue: a pair worse than that is parted, one better is not", () => {
  // W with W is 11: two of them, a residue between in one only, are worth a gap of 10.
  assert.deepEqual(alignLetters("WWAWW", "WWWW", "protein").a, [0, 1, 3, 4]);
  // Inside, G over W (−2) is cheaper than two gaps.
  assert.deepEqual(alignLetters("WWGWW", "WWWWW", "protein").a, [0, 1, 2, 3, 4]);
});

test("alike: 20 pairs, or half of the shorter one's when that is fewer, and a fifth of it identical", () => {
  const whole = sequence(3, 200), at = fold(1, 200), like = (letters: string) => {
    const [pair] = compareChains([chain("A", letters, fold(1, letters.length))], [chain("B", whole, at)]);
    return pair.alike;
  };
  assert.ok(like(whole.slice(50, 150)));
  assert.ok(like(whole.slice(50, 60))); // a peptide of ten
  assert.ok(!alike([chain("A", sequence(1, 80, "AVLIG"), fold(1, 80))], [chain("B", sequence(2, 80, "DEKRN"), fold(1, 80))]).length);
  // The same two sequences once, in one call or in several that share what is known.
  const known = new Map(), [x, y] = [chain("A", whole, at), chain("B", whole.slice(9), at.slice(27))];
  const pairs = [...compareChains([x, { ...x, name: "C" }], [y], known), ...compareChains([x], [{ ...y, name: "D" }], known)];
  assert.deepEqual([known.size, new Set(pairs.map((pair) => pair.aligned)).size, pairs.length], [1, 1, 3]);
  // Of two kinds, never compared.
  assert.deepEqual(compareChains([chain("A", "ACGT", fold(1, 4), "nucleic")], [chain("B", "ACGT", fold(1, 4))]), []);
});

// ---- which goes with which ------------------------------------------------------------------------------------------

/** Four chains, two of each of two sequences alike, as a haemoglobin's: no two of one fold's place. */
function tetramer(): Chain[] {
  const alpha = sequence(11, 60), beta = Array.from(alpha, (letter, k) => (k % 3 ? letter : "G")).join("");
  return [chain("A", alpha, fold(1, 60)), chain("B", beta, fold(1.2, 60, 30)), chain("C", alpha, fold(1.1, 60, 70)),
    chain("D", beta, fold(1.3, 60, 120))];
}

test("chains under swapped letters, in another order, cut: each goes on the one it was, and all are back", () => {
  const b = tetramer(), a = [moved(b[2], "A"), moved(b[1], "D", [10, 11, 12, 13]), moved(b[3], "B"), moved(b[0], "C")];
  const { best, next } = pairChains(alike(a, b))!;
  assert.deepEqual([said(best.pairs), best.atoms, next], ["A=C D=B B=D C=A", 236, null]);
  assert.ok(best.deviation < 1e-4, `${best.deviation}`);
  const { within, residues, identical, lacking, core } = measure(best, false);
  assert.deepEqual([within, residues, identical, lacking, core], [236, 236, 236, 0, null]);
  // The motion is TURN's inverse: each point back.
  assert.ok(rmsd(b[0].at, applyFit(a[3].at, best.fit), new Uint8Array(60).fill(1)) < 1e-4);
});

test("a chain alone on four goes where it fits best; one that is left over stays alone", () => {
  const b = tetramer(), { best } = pairChains(alike([moved(b[3], "Q")], b))!;
  assert.deepEqual([said(best.pairs), best.deviation < 1e-4], ["Q=D", true]);
  const back = pairChains(alike([...b.map((c) => moved(c, c.name)), chain("E", b[0].letters, fold(9, 60, -60))], b))!.best;
  assert.equal(said(back.pairs), "A=A B=B C=C D=D");
});

test("a tie: another pairing that puts as many together nearly as well is given too", () => {
  // Two chains the same, half a turn about z from one another: laid either way.
  const letters = sequence(4, 50), one = fold(2, 50, 15), half = one.map((v, i) => (i % 3 === 2 ? v : -v));
  const wavy = half.map((v, i) => v + 0.1 * Math.sin(i));
  const b = [chain("1", letters, one), chain("2", letters, wavy)], a = [moved(b[0], "A"), moved(b[1], "B")];
  const { best, next } = pairChains(alike(a, b))!;
  assert.deepEqual([said(best.pairs), said(next!.pairs)], ["A=1 B=2", "A=2 B=1"]);
  assert.ok(best.deviation < 1e-4 && next!.deviation > 0.01 && next!.deviation < 0.5, `${next!.deviation}`);
});

test("chains too short to be fitted alone are, together: each on the one it was, by twos, by ones, or none", () => {
  const cut = (c: Chain, n: number, from = 0) => chain(c.name, c.letters.slice(from, from + n), c.at.slice(from * 3, (from + n) * 3));
  // Four of one sequence, no two folded as one another, each moved under another's name.
  const letters = sequence(11, 60), whole = [0, 1, 2, 3].map((k) => chain("ABCD"[k], letters, fold(1 + 0.7 * k, 60, [0, 31, 75, 140][k])));
  for (const n of [2, 1]) {
    const b = whole.map((c) => cut(c, n, 7)), a = [moved(b[2], "A"), moved(b[0], "B"), moved(b[3], "C"), moved(b[1], "D")];
    const { best } = pairChains(alike(a, b))!;
    assert.deepEqual([said(best.pairs), best.atoms, best.deviation < 1e-4], ["A=C B=A C=D D=B", 4 * n, true], `${n} each`);
  }
  const [one, two] = whole;
  assert.equal(pairChains(alike([moved(cut(one, 1), "A"), moved(cut(two, 1), "B")], [cut(one, 1), cut(two, 1)])), null); // two in all
  // Beside a long one.
  const b = [one, cut(two, 2)], { best } = pairChains(alike([moved(b[1], "Q"), moved(b[0], "P")], b))!;
  assert.deepEqual([said(best.pairs), best.atoms], ["Q=B P=A", 62]);
  // As many as 1AON has, all alike: too many ways to try them all, from each pair alone, and soon.
  const ring = Array.from({ length: 21 }, (_, k) => chain(`${k}`, "WY", fold(k * k, 2, 17 * k)));
  const from = performance.now(), all = pairChains(alike(ring.map((c) => moved(c, c.name)), ring))!.best;
  assert.deepEqual([all.pairs.length, all.deviation < 1e-3, performance.now() - from < 3000], [21, true, true]);
});

test("few chains: the best is the least deviation of all the pairings there are, the most chains paired", () => {
  const next = random(28), upTo = (n: number) => 1 + Math.floor(next() * n);
  // Of W alone, or some of G, not alike: then not all can be paired.
  const made = (names: string, n: number) => Array.from(names.slice(0, n), (name) => {
    const size = upTo(6);
    return chain(name, (next() < 0.8 ? "W" : "G").repeat(size), Array.from({ length: size * 3 }, () => 30 * next()));
  });
  for (let round = 0; round < 40; round++) {
    const a = made("ABCD", round ? upTo(4) : 4), b = made("12345", round ? upTo(5) : 5), like = alike(a, b);
    let [most, least] = [0, Infinity];
    const count = (k: number, pairs: typeof like) => {
      const fitted = k === a.length && pairs.length >= most ? pairingOf(pairs) : null;
      if (fitted) [most, least] = [pairs.length, Math.min(pairs.length > most ? Infinity : least, fitted.deviation)];
      if (k === a.length) return;
      count(k + 1, pairs);
      for (const pair of like) if (pair.a === a[k] && !pairs.some((p) => p.b === pair.b)) count(k + 1, [...pairs, pair]);
    };
    count(0, []);
    const best = pairChains(like)?.best, words = `${round}: ${best && said(best.pairs)}, ${best?.deviation}, not ${most}, ${least}`;
    assert.equal(best?.pairs.length ?? 0, most, words);
    assert.ok(!best || Math.abs(best.deviation - least) < 1e-3, words);
  }
});

test("seven chains on seven are all tried, and many that cannot all be paired, in under a second", () => {
  const letters = sequence(11, 60), b = Array.from({ length: 7 }, (_, k) => chain(`${k + 1}`, letters, fold(1 + 0.7 * k, 60, k * k * 9)));
  const a = b.map((_, k) => moved(b[(k * 3) % 7], "ABCDEFG"[k]));
  // Twenty more of another sequence, for one there is: each may be the one.
  const lone = chain("Z", sequence(12, 60, "DEKRN"), fold(9, 60, -50)), many = Array.from({ length: 20 }, (_, k) =>
    (k === 13 ? moved(lone, "z") : chain(`${k}`, lone.letters, fold(20 + k, 60))));
  let found = "";
  assert.ok(time(() => { found = said(pairChains(alike(a, b))!.best.pairs); }) < 1000);
  assert.equal(found, "A=1 B=4 C=7 D=3 E=6 F=2 G=5");
  assert.ok(time(() => { found = said(pairChains(alike([...a.slice(0, 4), ...many], [...b.slice(0, 1), ...b.slice(2, 4), b[6], lone]))!.best.pairs); }) < 1000);
  assert.equal(found, "A=1 B=4 C=7 D=3 z=Z");
});

test("nothing alike gives no pair; paired in order all the same, or by hand, with the identity it has", () => {
  const a = [chain("A", sequence(1, 40, "AVLIF"), fold(1, 40)), chain("B", sequence(2, 40, "KRDES"), fold(2, 40))];
  // Each residue one that is like it, none the same.
  const like: Record<string, string> = { A: "S", V: "I", L: "M", I: "V", F: "Y", K: "R", R: "K", D: "E", E: "D", S: "T" };
  const b = a.map((c, k) => chain("CD"[k], Array.from(c.letters, (letter) => like[letter]).join(""), c.at));
  assert.deepEqual([alike(a, b), pairChains([])], [[], null]);
  const pairs = inOrder(compareChains(a, b));
  assert.deepEqual([said(pairs), pairs.map(identityOf)], ["A=C B=D", [0, 0]]);
  assert.equal(pairingOf(pairs)!.pairs.length, 2);
  assert.equal(pairingOf(compareChains([chain("A", "WW", fold(1, 2))], [chain("B", "WW", fold(1, 2))])), null); // two pairs
});

test("nucleic acids go with nucleic acids, beside the proteins; an atom that is not there is counted, not fitted", () => {
  const [p, q] = tetramer(), dna = sequence(6, 30, "ACGT"), strand = chain("X", dna, fold(5, 30, 50), "nucleic");
  const b = [p, q, strand], a = [moved(strand, "K"), moved(p, "L")];
  a[1].at.fill(NaN, 6, 12);
  const { best } = pairChains(alike(a, b))!;
  assert.equal(said(best.pairs), "K=X L=A");
  const { lacking, residues, within } = measure(best, false);
  assert.deepEqual([best.atoms, lacking, residues, within], [88, 2, 90, 88]);
});

test("the core: the fit goes on with what agrees, and says how much of it there is", () => {
  const letters = sequence(8, 100), b = [chain("B", letters, fold(1, 100))];
  // The last 10 residues swung away, as a tail is.
  const a = moved(b[0], "A");
  for (let k = 90; k < 100; k++) a.at[k * 3 + 1] += 30;
  const { best } = pairChains(alike([a], b))!, whole = measure(best, false), core = measure(best, true);
  assert.ok(best.deviation > 4 && whole.core === null, `${best.deviation}`);
  assert.ok(core.core!.deviation < 1e-3 && core.core!.atoms <= 90 && core.core!.atoms > 40, JSON.stringify(core.core));
  assert.ok(rmsd(b[0].at.subarray(0, 270), applyFit(a.at.subarray(0, 270), core.fit), new Uint8Array(90).fill(1)) < 1e-3);
  assert.equal(core.within, whole.within); // of the fit of all
});

// ---- the sums, and the time -----------------------------------------------------------------------------------------

test("the sums of pairs give the fit kabsch gives, and the squares left, of one set or of several joined", () => {
  const reference = Float32Array.from(fold(1, 40)), moving = applyFit(fold(1.1, 40), TURN), mask = new Uint8Array(40).fill(1);
  const parts = [[0, 15], [15, 40]].map(([from, to]) =>
    pairSums(moving.subarray(from * 3, to * 3), reference.subarray(from * 3, to * 3)));
  const sums = joinSums(parts), fit = fitSums(sums), known = kabsch(reference, moving, mask);
  fit.rotation.forEach((v, k) => assert.ok(Math.abs(v - known.rotation[k]) < 1e-9));
  fit.translation.forEach((v, k) => assert.ok(Math.abs(v - known.translation[k]) < 1e-6));
  assert.ok(Math.abs(Math.sqrt(squaresAfter(sums, fit) / 40) - rmsd(reference, applyFit(moving, fit), mask)) < 1e-4);
  assert.equal(pairSums(moving, reference, mask.map((_, k) => k % 2)).n, 20);
});

/** The least time, in ms, of a few runs. */
const time = (run: () => void) => Math.min(...[0, 1, 2, 3].map(() => {
  const start = performance.now();
  run();
  return performance.now() - start;
}));

test("two chains of 1,000 residues are aligned in under 100 ms, and 21 chains laid on 21 of three sequences in under 1 s", () => {
  const one = sequence(1, 1000), two = Array.from(one, (letter, k) => (k % 4 ? letter : "A")).join("");
  assert.ok(time(() => alignLetters(one, two, "protein")) < 100);
  // Two rings of seven, their sequences a little apart, and seven small ones, as 1AON.
  const kinds = [sequence(2, 524), "", sequence(3, 97)];
  kinds[1] = Array.from(kinds[0], (letter, k) => (k % 9 ? letter : "A")).join("");
  const b = Array.from({ length: 21 }, (_, k) => {
    const letters = kinds[Math.floor(k / 7)], turn = (2 * Math.PI * k) / 7, at = fold(Math.floor(k / 7) + 1, letters.length, 45);
    return chain(String.fromCharCode(65 + k), letters, at.map((v, i) => [Math.cos(turn) * v - Math.sin(turn) * (at[i + 1] ?? 0),
      Math.sin(turn) * (at[i - 1] ?? 0) + Math.cos(turn) * v, v + 60 * Math.floor(k / 7)][i % 3]));
  });
  const a = b.map((c, k) => moved(b[(k * 8) % 21], c.name));
  let found = "";
  assert.ok(time(() => {
    const { best } = pairChains(alike(a, b))!;
    measure(best, true);
    found = `${best.pairs.length} ${best.deviation < 1e-3}`;
  }) < 1000);
  assert.equal(found, "21 true");
});
