// What is beside a selection, and what a selection has, by name:
//
//   near SEL[, D[, hydrogens]]   the residues with an atom within D Å of an atom of SEL (4 without it, above 0 and at most
//                                20, the limit itself counted), SEL's own atoms aside:
//                                'near · 13 residues within 4 Å of 9 atoms, by their heavy atoms', then a row for each, the
//                                nearest first, 'A:ASP 189 · 2.87 Å · OD2 (O) to N2 (N)'
//   list SEL                     the residues of SEL: 'list · 4 residues · 172 atoms', then a row for each, in the scene's
//                                order, 'A:HEM 142 · 43 atoms · ligand · resn HEM and chain A and resi 142'
//
// `near` counts heavy atoms alone on both sides, unless `hydrogens` is written ('hydrogens too' in the first line), at the
// positions shown, and neither side has atoms of an object hidden; what a style or a rule does not draw counts, and a
// residue of which nothing is drawn, neither atoms nor ribbon, says ' · not drawn'. A row gives its nearest pair, its atom
// and SEL's, whose residue is named when SEL has several ('to B:BEN 1 N1 (N)'). It is a distance, never said to be more.
// A virtual site (a radius of 0: a four-point water's EP) is no atom here; any other of no element is one, written '(X)'.
// `list` gives of each residue its atoms in SEL, its kind (the scene's category) and a selection that takes it whole and
// alone (ligands.ts). Both write ROWS rows at most, then 'and N more'.
//
// SEL is read as the other commands read it: refused at its place when it does not parse, or selects no atoms. Neither
// changes anything. No DOM here.
import { type Near, nearResidues, virtualSites } from "../core/near.ts";
import { atomInfo, residueLabel, type Scene } from "../core/scene.ts";
import { selectionSummary, SYMBOLS } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { CommandError, type CommandSelection, selectionOf, trimmed } from "./grammar.ts";
import { drawnResidues } from "./label_commands.ts";
import { residueSelections } from "./ligands.ts";
import { type Chosen, chosen } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** What the two commands read of the view. */
export interface NearHost {
  /** The installed scene, the saved selection and the objects hidden. */
  readonly session: Session;
  /** The scene's atoms as drawn now: four floats each, the fourth its radius (0 if hidden). */
  drawnAtoms(scene: Scene): Float32Array;
  /** Its residues drawn as ribbons now, one byte each, null for none. */
  drawnRibbons(scene: Scene): Uint8Array | null;
}

/** The distance without one given, and the largest (Å). */
export const NEAR = 4;
export const NEAR_MOST = 20;
/** The most rows an answer has. */
export const ROWS = 100;

/** A `near` line read. */
export interface NearArgs {
  readonly selection: CommandSelection;
  readonly distance: number;
  readonly hydrogens: boolean;
}

/** The parts of a line after its word, between its commas, each trimmed, and where the word starts. */
function partsOf(line: string): { word: number; parts: { text: string; position: number }[] } {
  const word = /\S+/.exec(line);
  if (!word) throw new Error("a blank line is no command");
  const parts: { text: string; position: number }[] = [];
  for (let from = word.index + word[0].length; from <= line.length;) {
    const comma = line.indexOf(",", from), to = comma < 0 ? line.length : comma;
    parts.push(trimmed(line, from, to));
    from = to + 1;
  }
  return { word: word.index, parts };
}

/** Read 'near SEL[, D[, hydrogens]]': a CommandError at the word without a selection, else at the part that is wrong. */
export function parseNear(line: string): NearArgs {
  const { word, parts: [sel, distance, hydrogens, more] } = partsOf(line), usage = "near SEL[, D[, hydrogens]]";
  if (!sel.text) throw new CommandError(`'near' needs a selection: ${usage}`, word);
  const selection = selectionOf(sel), d = Number(distance?.text);
  if (distance && !(/^(\d+\.?\d*|\.\d+)$/.test(distance.text) && d > 0 && d <= NEAR_MOST)) {
    throw new CommandError(`the distance is a number above 0 and at most ${NEAR_MOST} Å: ${usage}`, distance.position);
  }
  if (hydrogens && hydrogens.text.toLowerCase() !== "hydrogens") {
    throw new CommandError(`after the distance only 'hydrogens' may come: ${usage}`, hydrogens.position);
  }
  if (more) throw new CommandError(`'near' takes nothing after 'hydrogens': ${usage}`, more.position);
  return { selection, distance: distance ? d : NEAR, hydrogens: hydrogens !== undefined };
}

/** Read 'list SEL': a CommandError at the word without a selection, else where SEL does not parse. */
export function parseList(line: string): CommandSelection {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not a 'list' command`);
  const selection = trimmed(line, word.index + word[0].length);
  if (!selection.text) throw new CommandError("'list' needs a selection: list SEL", word.index);
  return selectionOf(selection);
}

/** '1 atom', '9 atoms'. */
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

/** An answer: its first line, the rows of the first ROWS of what it found, and how many more there are. */
function answer<T>(head: string, found: readonly T[], rows: (some: readonly T[]) => string[]): string {
  const more = found.length - ROWS;
  return [head, ...rows(found.slice(0, ROWS)), ...(more > 0 ? [`and ${more} more`] : [])].join("\n");
}

/** The atoms a line's selection picks; a CommandError at it when there are none. */
function someAtoms(host: NearHost, selection: CommandSelection): Chosen {
  const got = chosen(host, selection);
  if (got.atoms === 0) throw new CommandError(`'${selection.text}' selects no atoms`, selection.position);
  return got;
}

/** What `near` answers. */
function nearAnswer(host: NearHost, { selection, distance, hydrogens }: NearArgs): string {
  const { scene, mask } = someAtoms(host, selection), { hidden } = host.session;
  const found = nearResidues(scene, mask, distance, { hydrogens, hidden });
  const virtual = virtualSites(scene);
  const { atoms, residues } = selectionSummary(scene, mask.map((on, i) => (hidden?.[i] || virtual(i) ? 0 : on)));
  const head = `near · ${found.length === 0 ? "no residue" : count(found.length, "residue")} within ${distance} Å of ${
    count(atoms, "atom")}, ${hydrogens ? "hydrogens too" : "by their heavy atoms"}`;
  if (found.length === 0) return head;
  const drawn = drawnResidues(scene, host.drawnAtoms(scene), host.drawnRibbons(scene));
  const atom = (i: number) => `${atomInfo(scene, i).atom} (${SYMBOLS[scene.elements[i]] ?? SYMBOLS[0]})`;
  const row = (near: Near) => `${residueLabel(scene, near.atom)} · ${near.distance.toFixed(2)} Å · ${atom(near.atom)} to ${
    residues > 1 ? `${residueLabel(scene, near.own)} ` : ""}${atom(near.own)}${drawn[near.residue] ? "" : " · not drawn"}`;
  return answer(head, found, (some) => some.map(row));
}

/** What `list` answers. */
function listAnswer({ scene, mask, atoms }: Chosen): string {
  const { header, residueIndex } = scene, held = new Uint32Array(header.residues), firsts = new Uint32Array(header.residues);
  for (let i = 0; i < header.atoms; i++) if (mask[i] && held[residueIndex[i]]++ === 0) firsts[residueIndex[i]] = i;
  const found: number[] = [];
  for (let r = 0; r < header.residues; r++) if (held[r] > 0) found.push(r);
  return answer(`list · ${count(found.length, "residue")} · ${count(atoms, "atom")}`, found, (some) => {
    const selections = residueSelections(scene, some);
    return some.map((r, k) => [residueLabel(scene, firsts[r]), count(held[r], "atom"),
      header.categories[scene.categories[firsts[r]]], selections[k]].join(" · "));
  });
}

/** Register `near SEL[, D[, hydrogens]]` and `list SEL`. */
export function registerNearCommands(commands: Commands, host: NearHost): void {
  commands.register<NearArgs>({
    name: "near",
    usage: "near SEL[, D[, hydrogens]]",
    summary: `Names the residues within D Å of the selection (${NEAR} unless given, at most ${NEAR_MOST}), the nearest `
      + "first, each with its nearest atoms: the heavy ones, or hydrogens too.",
    parse: parseNear,
    run: (args) => nearAnswer(host, args),
  });
  commands.register<CommandSelection>({
    name: "list",
    usage: "list SEL",
    summary: "Names the selection's residues, each with its atoms selected, its kind and a selection that takes it alone.",
    parse: parseList,
    run: (selection) => listAnswer(someAtoms(host, selection)),
  });
}
