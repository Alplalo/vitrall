// What `figure SEL` says and draws of a ligand (its command: figure_view_commands.ts; how solid the ribbon is:
// figure_ribbon.ts): what is around it, the lines of its picture, and its answer.
//
// Around it, at the positions shown, nothing of a hidden object:
// - the metals it holds or touches (coordination.ts's rods), with all that they hold, the rest of its own residue too (a haem
//   whose iron alone is given); the atoms bonded to it
// - its polar contacts: an N, O or S of it and one of another residue within CONTACT, but two sulphurs, a water on either side,
//   or two at most three covalent bonds apart; of those of each residue, the ones contacts.ts keeps. The nearest MOST residues,
//   and those a metal of those holds or that are bonded, there already, which take no place of the MOST; the rest are left out
//
// Of each residue there, what shows the atoms it is there by: an amino acid's side chain from its CA, or the half of its
// backbone the atom is of, and then, when it is there by its backbone alone, its side chain too, paler; any other whole. An
// amino acid is one by its name (core/residues.ts) and its N, CA and C: one of a ligand too. The ribbon would replace the
// backbone of what is drawn whole (core/resolve.ts): a line of its own names that of what the figure is of, of a nucleotide and
// of a link of a protein of another name, as one does each half. Pure: no DOM, no GPU, no session.
import { glassOf, sticksOf } from "../core/coordination.ts";
import { type Label,residueText, withChain } from "../core/labels.ts";
import { SLACK } from "../core/near.ts";
import { METALS, type Neighbours, neighbours } from "../core/overlaps.ts";
import { AMINO_LETTERS, parentAminoAcid } from "../core/residues.ts";
import { NUCLEIC_BACKBONE, RIBBON_BACKBONE } from "../core/resolve.ts";
import type { Scene } from "../core/scene.ts";
import { evaluateSelection, SYMBOLS } from "../core/select.ts";
import { contactRule, type Pair } from "./contacts.ts";
import { anyOf, bandLines, RIBBONS } from "./figure_ribbon.ts";
import { metalsOf } from "./focus_commands.ts";
import type { Left } from "./focus_rules.ts";
import { indexText, sameAtoms } from "./kept_text.ts";
import { residueSelections, writableName } from "./ligands.ts";

/** How near two polar atoms are in contact (Å), and the most residues drawn for their contacts alone. */
export const CONTACT = 3.5;
export const MOST = 6;
/** Residues farther than this from one another (Å) are in two places. */
export const APART = 6;

/** The colours of a figure: its ribbon, the carbons of what it is of and of what is around, the side chains of what is there
 * by its backbone alone, the hydrogens. */
interface Colours {
  readonly ribbon: string;
  readonly subject: string;
  readonly around: string;
  readonly pale: string;
  readonly hydrogen: string;
}

/** Those of each look a figure has, the first when none is said. */
export const FIGURE_LOOKS: Readonly<Record<string, Colours>> = {
  clear: { ribbon: "#d3dae5", subject: "#a8437f", around: "#4f7396", pale: "#a0b6ce", hydrogen: "#b4bfcd" },
  night: { ribbon: "#3d4a61", subject: "#ffb454", around: "#7fc4c0", pale: "#466b6e", hydrogen: "#dfe5ee" },
  warm: { ribbon: "#e3d5bf", subject: "#1f7a78", around: "#b5623f", pale: "#d3a183", hydrogen: "#b4bfcd" },
};

const HYDROGEN = 1, CARBON = 6, SULPHUR = 16;
const POLAR: ReadonlySet<number> = new Set([7, 8, SULPHUR]);
/** CHARMM's oxygens of a chain's end: of the backbone, but no ribbon replaces them (core/resolve.ts). */
const ENDS: readonly string[] = ["OT1", "OT2"], BACKBONE = [...RIBBON_BACKBONE, ...ENDS];
/** An amino acid's backbone by its halves, each with its CA. */
const NITROGEN_HALF = ["N", "CA", "H", "HN", "H1", "H2", "H3"], OXYGEN_HALF = ["CA", "C", "O", "OXT", ...ENDS];
/** The polymers, and of each the atoms a ribbon replaces. */
const POLYMERS = [["protein", RIBBON_BACKBONE], ["nucleic", NUCLEIC_BACKBONE]] as const;
/** How far a hydrogen is from its carbon, at most, by the words (Å). */
const BOUND = 1.3;

/** A contact, and the residue it is of. */
export interface Contact extends Pair {
  readonly residue: number;
}

/** A metal, the residues that hold it, and how many waters do. */
export interface HeldMetal {
  readonly metal: number;
  readonly by: readonly number[];
  readonly waters: number;
}

/** What is around, each list in the scene's order but the contacts: the residues by their nearest, those of each together, the
 * nearest first. */
export interface Around {
  readonly contacts: readonly Contact[];
  /** Those of the residues left out. */
  readonly beyond: readonly Contact[];
  readonly metals: readonly HeldMetal[];
  /** The waters the metals hold, as residues. */
  readonly waters: readonly number[];
  /** The residues bonded to it. */
  readonly bonded: readonly number[];
  /** Each residue there but the waters, and the metals alone in theirs, by the atoms it is there by. */
  readonly by: ReadonlyMap<number, ReadonlySet<number>>;
}

const inOrder = (values: Iterable<number>): number[] => [...new Set(values)].sort((a, b) => a - b);

/** Whether two atoms are at most three covalent bonds apart: none goes through a metal. */
function nearInBonds({ elements }: Pick<Scene, "elements">, { start, list }: Neighbours, i: number, j: number): boolean {
  let ends = [i];
  for (let bonds = 0; bonds < 3; bonds++) {
    ends = ends.flatMap((a) => Array.from(list.subarray(start[a], start[a + 1])).filter((b) => !METALS.has(elements[b])));
    if (ends.includes(j)) return true;
  }
  return false;
}

/** Which residues are amino acids: by their names, and their N, CA and C. */
function aminoOf({ header: { names, residues }, atomNames, residueIndex, residueNames }: Scene): (residue: number) => boolean {
  const bit = names.atoms.map((name) => [0, 1, 2, 4][["N", "CA", "C"].indexOf(name) + 1]), has = new Uint8Array(residues);
  for (let i = 0; i < atomNames.length; i++) has[residueIndex[i]] |= bit[atomNames[i]];
  return (r) => has[r] === 7 && AMINO_LETTERS.has(parentAminoAcid(names.residues[residueNames[r]]));
}

/** What is around the atoms of the mask. */
export function aroundOf(scene: Scene, mask: Uint8Array, hidden: ArrayLike<number> | null = null): Around {
  const { elements, residueIndex, categories, positions: p, radii } = scene, n = scene.header.atoms;
  const water = scene.header.categories.indexOf("water"), own = new Uint8Array(scene.header.residues);
  for (let i = 0; i < n; i++) if (mask[i]) own[residueIndex[i]] = 1;
  const pairs = sticksOf(scene), glass = glassOf(scene), covalent: [number, number][] = [], rods: [number, number][] = [];
  const metals = new Set<number>(), by = new Map<number, Set<number>>();
  const there = (i: number): void => {
    const r = residueIndex[i];
    by.set(r, (by.get(r) ?? new Set<number>()).add(i));
  };
  for (let k = 0; k + 1 < pairs.length; k += 2) {
    const i = pairs[k], j = pairs[k + 1];
    if (!glass?.[k >> 1] && mask[i] === mask[j]) continue; // most of them
    if (hidden?.[i] || hidden?.[j]) continue;
    for (const [a, b] of [[i, j], [j, i]]) {
      if (!glass?.[k >> 1]) {
        if (mask[a] && !own[residueIndex[b]]) covalent.push([a, b]);
      } else if (METALS.has(elements[a])) {
        rods.push([a, b]);
        if (mask[a] || mask[b]) metals.add(a);
      }
    }
  }
  const bonded = covalent.filter(([, b]) => categories[b] !== water).map(([, b]) => b);
  bonded.forEach(there);
  const waters: number[] = [], held = inOrder(metals).map((metal): HeldMetal => {
    const holders = rods.filter(([a, b]) => a === metal && !mask[b]).map(([, b]) => b);
    const wet = inOrder(holders.filter((b) => categories[b] === water).map((b) => residueIndex[b]));
    waters.push(...wet);
    const others = holders.filter((b) => categories[b] !== water && !metals.has(b));
    others.forEach(there);
    return { metal, by: inOrder(others.map((b) => residueIndex[b])), waters: wet.length };
  });
  const holds = new Map<number, Set<number>>(); // by atom, its metals
  for (const [metal, b] of rods) holds.set(b, (holds.get(b) ?? new Set<number>()).add(metal));
  const counted = (i: number): boolean => POLAR.has(elements[i]) && categories[i] !== water && !hidden?.[i] && radii[i] > 0;
  const mine: number[] = [], polar = new Uint8Array(n), pairsOf = new Map<number, Contact[]>(), reach = CONTACT + SLACK;
  const beside = neighbours(scene.bonds, n);
  for (let i = 0; i < n; i++) {
    if (!mask[i] || !counted(i)) continue;
    mine.push(i);
    polar[i] = 1;
  }
  // By the cells `within` uses, then each atom found against those few.
  const near = evaluateSelection({ kind: "within", distance: reach, of: { kind: "selected", position: 0 } }, scene, { selected: polar });
  for (let i = 0; i < n; i++) {
    const residue = residueIndex[i];
    if (!near[i] || own[residue] || !counted(i)) continue;
    for (const j of mine) {
      const distance = Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]);
      if (distance > reach || (elements[i] === SULPHUR && elements[j] === SULPHUR) || nearInBonds(scene, beside, i, j)) continue;
      if (!pairsOf.has(residue)) pairsOf.set(residue, []);
      pairsOf.get(residue)!.push({ residue, atom: i, own: j, distance });
    }
  }
  const kept = contactRule(scene, beside, aminoOf(scene), holds), contacts: Contact[] = [], beyond: Contact[] = [];
  const found = [...pairsOf.values()].map((pairs) => kept(pairs)).filter((pairs) => pairs.length > 0);
  let places = MOST;
  for (const pairs of found.sort(([a], [b]) => a.distance - b.distance || a.atom - b.atom)) {
    if (!by.has(pairs[0].residue) && places-- <= 0) { // those there already take none
      beyond.push(...pairs);
      continue;
    }
    contacts.push(...pairs);
    pairs.forEach(({ atom }) => there(atom));
  }
  return { contacts, beyond, metals: held, waters: inOrder(waters), bonded: inOrder(bonded.map((b) => residueIndex[b])), by };
}

/** The residues of the mask by the places they are in, each and all in the scene's order: two within APART of one another
 * are in one. No atom of a hidden object is anywhere. */
export function placesOf({ positions: p, residueIndex }: Pick<Scene, "positions" | "residueIndex">, mask: Uint8Array,
  hidden: ArrayLike<number> | null = null): number[][] {
  const atoms = new Map<number, number[]>();
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] && !hidden?.[i]) atoms.set(residueIndex[i], [...(atoms.get(residueIndex[i]) ?? []), i]);
  }
  const beside = (a: number, b: number): boolean => atoms.get(a)!.some((i) => atoms.get(b)!.some((j) =>
    Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]) <= APART + SLACK));
  const left = new Set(inOrder(atoms.keys())), places: number[][] = [];
  for (const first of left) {
    const place = [first];
    left.delete(first);
    for (const r of place) { // it grows as it is gone through
      for (const other of left) {
        if (!beside(r, other)) continue;
        left.delete(other);
        place.push(other);
      }
    }
    places.push(inOrder(place));
  }
  return places;
}

/** What the line is given, only of these residues: by their names when it is of all their atoms. */
export function placeText(scene: Scene, text: string, mask: Uint8Array, residues: readonly number[]): string {
  const said = anyOf(residueSelections(scene, residues)), wanted = new Set(residues);
  const whole = mask.every((v, i) => v !== 0 || !wanted.has(scene.residueIndex[i]));
  return whole ? said : `(${text}) and (${said})`;
}

/** What the lines are made for. */
export interface FigureOf {
  readonly scene: Scene;
  /** The text of what the figure is of, and its atoms. */
  readonly text: string;
  readonly mask: Uint8Array;
  readonly around: Around;
  readonly look: string;
  /** Whether hydrogens are on: with `hydrogens off`, a line of its own shows those of the figure. */
  readonly hydrogens: boolean;
  /** What a person's rules leave to draw or colour of a part. */
  readonly left: Left;
  /** The atoms of a text, as the line began. */
  readonly chosenNow: (text: string) => Uint8Array;
}

/** The lines of a figure, but the ribbon's last ones; the atoms they show, and the residues they label. */
export function figureLines({ scene, text, mask, around, look, hydrogens, left, chosenNow }: FigureOf):
  { lines: string[]; shown: Uint8Array; labelled: number[] } {
  const colours = FIGURE_LOOKS[look], { names, categories } = scene.header, { residueIndex, atomNames, elements } = scene;
  const lines = [`look ${look}`, "style cartoon", "hide all"], { by, waters, metals } = around;
  const say = (kind: "draw" | "color", value: string, part: string): void => {
    const rest = left(part, kind);
    if (rest !== null) lines.push(`${kind} ${value}, ${rest}${kind === "color" ? ", atoms" : ""}`);
  };
  const polymer = POLYMERS.map(([kind]) => categories.indexOf(kind));
  if (scene.categories.some((c) => polymer.includes(c))) {
    lines.push(`show cartoon, ${RIBBONS}`, `color ${colours.ribbon}, ${RIBBONS}, cartoon`, ...bandLines(text));
  }
  // Each residue named once, and each of its atoms by its name, or by its place when that is not its alone.
  const wanted = inOrder([...by.keys(), ...waters, ...metals.map(({ metal }) => residueIndex[metal]),
    ...around.contacts.map(({ own }) => residueIndex[own])]);
  const said = new Map(residueSelections(scene, wanted).map((s, k) => [wanted[k], s] as const));
  const atomsOf = new Map(wanted.map((r) => [r, [] as number[]] as const));
  residueIndex.forEach((r, i) => { atomsOf.get(r)?.push(i); });
  const nameOf = (i: number): string => names.atoms[atomNames[i]];
  const atomText = (i: number): string => {
    const r = residueIndex[i], alone = atomsOf.get(r)!.filter((j) => atomNames[j] === atomNames[i]).length === 1;
    return alone && writableName(nameOf(i)) ? `${said.get(r)} and name ${nameOf(i)}` : `index ${i}`;
  };
  /** These residues' atoms of these names: those alone that some atom has. */
  const named = (residues: readonly number[], which: readonly string[], not = ""): string =>
    `(${anyOf(residues.map((r) => said.get(r)!))}) and ${not}name ${which.filter((name) => names.atoms.includes(name)).join(" ")}`;
  /** Of a part drawn whole, the backbone a ribbon would replace, in words of its own for each polymer. */
  const spines = (part: string): string[] => {
    const held = chosenNow(part);
    return POLYMERS.flatMap(([kind, which], k) => {
      const wanted = held.map((v, i) => (v !== 0 && scene.categories[i] === polymer[k] && which.includes(nameOf(i)) ? 1 : 0));
      if (!wanted.includes(1)) return [];
      const written = which.filter((name) => names.atoms.includes(name) && writableName(name)); // not an old file's O5*
      const words = `(${part}) and ${kind} and name ${written.join(" ")}`;
      return [written.length > 0 && sameAtoms(chosenNow(words), wanted) ? words : indexText(wanted)];
    });
  };
  // What of each residue shows the atoms it is there by.
  const whole: number[] = [], sides: number[] = [], links: number[] = []; // links: those whole whose backbone a ribbon replaces
  const pale: number[] = [], amino = aminoOf(scene); // pale: the amino acids there by their backbone alone, with a side chain
  const halves: [readonly string[], number[]][] = [[NITROGEN_HALF, []], [OXYGEN_HALF, []]];
  for (const r of inOrder(by.keys())) {
    if (!amino(r)) {
      const has = atomsOf.get(r)!.map(nameOf), category = scene.categories[atomsOf.get(r)![0]];
      whole.push(r);
      if (category === polymer[1] || (category === polymer[0] && ["N", "CA", "C"].every((name) => has.includes(name)))) links.push(r);
      continue;
    }
    const parts = [...by.get(r)!].map((i) => halves.find(([which]) => nameOf(i) !== "CA" && which.includes(nameOf(i)))?.[1] ?? sides);
    parts.forEach((part) => part.push(r));
    const side = atomsOf.get(r)!.some((i) => elements[i] !== HYDROGEN && nameOf(i) !== "CA" && !BACKBONE.includes(nameOf(i)));
    if (side && !parts.includes(sides)) pale.push(r);
  }
  const strong = [...(whole.length > 0 ? [anyOf(whole.map((r) => said.get(r)!))] : []),
    ...(sides.length > 0 ? [named(inOrder(sides), BACKBONE, "not ")] : [])];
  const paler = pale.length > 0 ? named(pale, BACKBONE, "not ") : null, licorice = [...strong, ...(paler ? [paler] : [])];
  const there = halves.filter(([, residues]) => residues.length > 0).map(([which, residues]) => [which, inOrder(residues)] as const);
  const backs = there.map(([which, residues]) => named(residues, which));
  // Drawn by a line each; the ENDS by another, or the ribbon would replace the C that a line names along with them.
  const backLines = there.flatMap(([which, residues]) => {
    const ended = which === OXYGEN_HALF ? residues.filter((r) => atomsOf.get(r)!.some((i) => ENDS.includes(nameOf(i)))) : [];
    return [named(residues, which.filter((name) => !ENDS.includes(name))), ...(ended.length > 0 ? [named(ended, ENDS)] : [])];
  });
  const mineMetals = metalsOf(scene, mask), others = metals.map(({ metal }) => metal).filter((i) => !mask[i]);
  const outside = [...others.map(atomText), ...waters.map((r) => said.get(r)!)];
  const all = anyOf([text, ...licorice, ...backs, ...outside]), shown = chosenNow(all);

  lines.push(`show ${text}`);
  say("draw", "licorice", text);
  for (const spine of spines(text)) say("draw", "licorice", spine);
  say("color", colours.subject, `(${text}) and elem C`);
  if (licorice.length > 0) {
    lines.push(`show ${anyOf(licorice)}`);
    say("draw", "licorice", `(${anyOf(licorice)})`);
  }
  if (links.length > 0) for (const spine of spines(anyOf(links.map((r) => said.get(r)!)))) say("draw", "licorice", spine);
  if (backs.length > 0) {
    lines.push(`show ${anyOf(backs)}`);
    for (const back of backLines) say("draw", "licorice", back); // one each: the two of a glycine are the whole of it
  }
  // What the figure is of keeps its colour, and is not named, where the rest of its residue is there too.
  const own = new Set(Array.from(residueIndex).filter((_, i) => mask[i]));
  const but = [...by.keys()].some((r) => own.has(r)) ? ` and not (${text})` : "";
  if (by.size > 0) say("color", colours.around, `(${anyOf([...strong, ...backs])}) and elem C${but}`);
  const balls = [...(mineMetals ? [`(${text}) and (${mineMetals})`] : []), ...outside];
  if (balls.length > 0) {
    lines.push(`show ${anyOf(balls)}`);
    say("draw", "ballstick", `(${anyOf(balls)})`);
  }
  // The hydrogens: those on a carbon, in words when they name the very ones shown, else by their places.
  const { start, list } = neighbours(scene.bonds, scene.header.atoms);
  const onCarbon = shown.map((v, i) => (v !== 0 && elements[i] === HYDROGEN
    && list.subarray(start[i], start[i + 1]).some((j) => elements[j] === CARBON) ? 1 : 0));
  let framed = all; // what is drawn: all but those, unless there is nothing else
  if (shown.some((v, i) => v !== 0 && elements[i] === HYDROGEN)) {
    // `show` gives a hydrogen among other atoms back to its switch; hydrogens alone, it shows (core/resolve.ts).
    if (!hydrogens && shown.some((v, i) => v !== 0 && elements[i] === HYDROGEN && !onCarbon[i])) lines.push(`show (${all}) and elem H`);
    say("color", colours.hydrogen, `(${all}) and elem H`);
    const words = `elem H and within ${BOUND} of elem C`, read = chosenNow(words);
    if (onCarbon.includes(1)) {
      const those = shown.every((v, i) => v === 0 || read[i] === onCarbon[i]) ? words : indexText(onCarbon);
      lines.push(`hide ${those}`);
      if (!sameAtoms(shown, onCarbon)) framed = `(${all}) and not (${those})`;
    }
  }
  // After the hydrogens: the whole of a pale side chain is of one colour.
  if (paler) say("color", colours.pale, `(${paler}) and not name CA${but}`);
  for (const { own, atom } of around.contacts) lines.push(`distance ${atomText(own)}, ${atomText(atom)}, short`);
  const labelled = inOrder([...by.keys(), ...others.map((i) => residueIndex[i])]).filter((r) => !own.has(r));
  if (labelled.length > 0) lines.push(`label ${anyOf(labelled.map((r) => said.get(r)!))}`);
  lines.push("label size 36", `orient ${metals.length > 0 ? framed : text}`, `zoom ${framed}`, `clip ${framed}`, `select ${text}`, "marks off");
  return { lines, shown, labelled };
}

/** What the answer is written from. */
export interface FigureSaid {
  readonly scene: Scene;
  readonly atoms: number;
  readonly around: Around;
  /** The residues its picture labels. */
  readonly labelled: readonly number[];
  /** How many places it is in, and the words of the first; null when it is in one. */
  readonly first: { readonly places: number; readonly text: string } | null;
  /** The share seen of what is to be seen; null when it is not known. */
  readonly seen: number | null;
}

/** Where the atom of an amino acid is, in the answer: its backbone's by these words, any other of its side chain. */
const WHERE: Readonly<Record<string, string>> = { N: "NH", O: "C=O", OXT: "C=O", OT1: "C=O", OT2: "C=O" };
const SIDE = "side chain";

/** `figure · 9 atoms · Gly 219 C=O 2.8, Asp 189 2.9 2.9 Å · 99% seen`: the residues as their labels say them, with their chains
 * when those labelled are of more than one, a metal's too when it is labelled; those left out, which no label names, also when
 * they are of another. Of an amino acid there by its backbone, where each contact is, once while it does not change. */
export function figureAnswer({ scene, atoms, around, labelled, first, seen }: FigureSaid): string {
  const { residueChains, residueIndex } = scene, firsts = new Map<number, number>(), { by, contacts, beyond, metals, bonded } = around;
  const out = new Set(beyond.map(({ residue }) => residue)), amino = aminoOf(scene), atomNames = scene.header.names.atoms;
  residueIndex.forEach((r, i) => { if ((by.has(r) || out.has(r)) && !firsts.has(r)) firsts.set(r, i); });
  const several = (residues: readonly number[]): boolean => new Set(residues.map((r) => residueChains[r])).size > 1;
  const chains = several(labelled), chainsOut = several([...labelled, ...out]);
  const saidOf = (label: Label, chained = chains): string => (chained ? withChain(scene, label) : label).text;
  const named = (r: number, chained = chains): string =>
    saidOf({ anchor: firsts.get(r)!, text: residueText(scene, r, firsts.get(r)!) }, chained);
  const distances = (of: readonly Contact[], chained: boolean): string => {
    const residues = [...new Set(of.map(({ residue }) => residue))];
    return `${residues.map((r) => {
      const own = of.filter(({ residue }) => residue === r), where = own.map(({ atom }) => WHERE[atomNames[scene.atomNames[atom]]] ?? SIDE);
      const told = amino(r) && where.some((place) => place !== SIDE);
      return [named(r, chained), ...own.map(({ distance }, k) =>
        `${told && where[k] !== where[k - 1] ? `${where[k]} ` : ""}${distance.toFixed(1)}`)].join(" ");
    }).join(", ")} Å`;
  };
  const holds = metals.flatMap(({ metal, by: holders, waters }) => {
    const said = [...holders.map((r) => named(r)), ...(waters > 0 ? [waters === 1 ? "water" : `${waters} waters`] : [])];
    const symbol = SYMBOLS[scene.elements[metal]];
    const its = labelled.includes(residueIndex[metal]) ? saidOf({ anchor: metal, text: symbol }) : symbol;
    return said.length > 0 ? [`${its} held by ${said.join(", ")}`] : [];
  });
  return ["figure", ...(first ? [`the first of ${first.places}: ${first.text}`] : []), `${atoms} atom${atoms === 1 ? "" : "s"}`,
    contacts.length > 0 ? distances(contacts, chains) : "no polar contacts",
    ...(beyond.length > 0 ? [`left out ${distances(beyond, chainsOut)}`] : []),
    ...holds, ...(bonded.length > 0 ? [`bonded to ${bonded.map((r) => named(r)).join(", ")}`] : []),
    ...(seen === null ? [] : [`${Math.round(seen * 100)}% seen`])].join(" · ");
}
