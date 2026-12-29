// The command that builds the view people make by hand around a ligand, and takes it off again:
//
//   focus SEL | off
//
// It is a macro: it runs ordinary console lines through the registry's dispatch, with the origin `focus` (the console
// logs them as it logs the panel's), so every step is visible, repeatable and removable (`remove N`, `focus off`). With S
// the selection's text and POCKET `byres within 5 of (S) and (protein or nucleic) and not (S)`, the residues and the
// nucleotides beside it, the rules, in this order (ruleLines):
//
//   style cartoon
//   draw licorice, POCKET
//   color #8d99a8, POCKET and elem C, atoms
//   draw licorice, S
//   draw ballstick, (S) and (elem Fe or ion)               (only when S holds metals or lone ions, on those alone)
//   color #12b5a5, (S) and elem C, atoms
//   hide (water or ion) and not within 5 of (S)
//
// then, whatever hid them, what is to be seen (showLines): `show S`, `show POCKET` and `show ion and byres within 5 of (S)
// and not (S)`, each only when the style and the rules leave out some atom of it. One of a hidden object does not count: it
// stays hidden. Nor do the hydrogens hidden on purpose, with `hydrogens off` or by a `hide` on hydrogens alone: the line is
// then `show (PART) and not elem H`. After a `hide` of that very part, whose `show` gives back what was there before it, the
// waters and the ions among its atoms have a line more, `show (PART) and (water or ion)`. Last, the view (viewLines):
//
//   orient S
//   zoom byres within 5 of (S)
//   clip byres within 5 of (S)
//   select S
//
// The two colours are no element's nor another ligand's, and name the part atoms: the cartoon's and the surface's colourings
// stay as they were. `orient S` turns the camera to look at S from its clearest side, with the fewest points drawn between
// the eye and S, so the zoom then frames the pocket from there; `zoom` itself keeps the direction. The front plane is set
// before the pocket, none of whose residues it cuts.
//
// What a person said there stays:
// - before: a rule on, not focus's, whose atoms are all S's or POCKET's says how those are (focus_rules.ts's leftBy)
// - since: focus again on the same atoms (givenLast) leaves its rules where they are, those a person removed gone, and runs
//   only `style cartoon`, the shows (its old ones removed first) and the view. On other atoms, all its rules go, and the new
//   ones come at the end; so do they after a `figure`, whose rules are focus's too (figure_view_commands.ts).
//
// focus knows its rules by identity (focus_rules.ts's OwnRules). `focus off` removes them all and the clipping plane there is,
// whoever put it (`clip off`), and leaves the rest: 'focus · off · N rules removed', N 0 when only a plane is there; or, with
// neither, 'focus · nothing to take off'. Nothing remembers whose the plane is.
//
// A line failing stops it there, and focus answers that line's error. Before any line runs, SEL is parsed and evaluated
// on the installed scene (`selected` names the saved selection and a set's name the set, as for any selection command;
// each line keeps the name, evaluated through chosen() as the set's atoms, and its rule holds the set's text: `focus
// lig` adds the rules `focus resn UNL` adds, lig being `resn UNL`): a selection that does not parse, or selects no
// atoms, dispatches nothing; nor does one of more than FOCUS_MAX_ATOMS atoms (focus is a ligand tool), refused with
// 'focus is for a ligand or a few residues: SEL selects N atoms (at most 300); use zoom'.
// The panel's Focus button and the f key dispatch this command, so they get the same answer. The answer is
// 'focus · A atoms · R residues within 5 Å': A the atoms of S, R the residues of POCKET; then what else is beside S (the
// ions, which the `show` line draws, and another ligand, a lipid or whatever is no water, left as they are), the nearest
// first, each by its atom nearest to S, a hydrogen too, drawn or not: the one distance that says whether it is within 5 Å,
// its place and the number written; BESIDE_NAMED at most: ' · with A:ZN 901 · ZN (2.23 Å)', ' and N more' (one with no atom
// drawn once the lines have run is not named: a hidden object's); last, the waters
// within 3.5 Å of S by their heavy atoms (nearResidues, as a picture's card counts them), those S holds too, but none of an
// object hidden, that are not drawn by then, the base style leaving them as they are: ' · 4 waters within 3.5 Å not
// drawn'. No DOM here.
import type { Camera } from "../core/camera.ts";
import { nearResidues, WATER_BESIDE, watersBeside } from "../core/near.ts";
import { METALS } from "../core/overlaps.ts";
import { shownAtoms } from "../core/palette.ts";
import { atomLabel, type Scene } from "../core/scene.ts";
import type { Rule } from "../core/style.ts";
import { selectionSummary, SYMBOLS } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { type Left, leftBy, meet, type OwnRules, ownRules, readSubject, type SubjectArgs, subjectOf } from "./focus_rules.ts";
import { CommandError } from "./grammar.ts";
import { sameAtoms } from "./kept_text.ts";
import type { Session } from "./session.ts";

export { FOCUS_MAX_ATOMS, type FocusRules } from "./focus_rules.ts";

/** What focus needs of the view: the installed scene, the saved selection and the rules. */
export interface FocusHost {
  readonly session: Session;
  /** The camera, whose clipping plane `focus off` takes off, with none of focus's rules left too. */
  readonly camera?: Pick<Camera, "front">;
  /** The scene's atoms as drawn now: four floats each, the fourth its radius (0 if hidden). Without it, those the style
   * and the rules show. */
  drawnAtoms?(scene: Scene): Float32Array;
}

/** The most ions, ligands and the rest beside that its answer names. */
export const BESIDE_NAMED = 3;
/** The colour of the pocket's carbons. */
export const POCKET_CARBON = "#8d99a8";
/** The colour of the carbons of what is focused on. */
export const SUBJECT_CARBON = "#12b5a5";

const HYDROGEN = 1;

/** The pocket around a selection's text: the residues of protein and the nucleotides within 5 Å of it, itself left out. */
export function pocketOf(s: string): string {
  return `byres within 5 of (${s}) and (protein or nucleic) and not (${s})`;
}

/** What else is within 5 Å of a selection's text, but water and its own residues: ions, ligands, lipids and the rest. */
export function besideOf(s: string): string {
  return `byres within 5 of (${s}) and not (protein or nucleic or water) and not byres (${s})`;
}

/** The ions beside a selection's text: those with an atom within 5 Å of it, itself left out. */
export function ionsOf(s: string): string {
  return `ion and byres within 5 of (${s}) and not (${s})`;
}

/** The waters within 3.5 Å of the mask's atoms, as residues, its own among them: one selected may be hidden too. */
function watersOf(scene: Scene, mask: Uint8Array, hidden: Uint8Array | null): Set<number> {
  const found = new Set(watersBeside(scene, nearResidues(scene, mask, WATER_BESIDE, { hidden })).map(({ residue }) => residue));
  const water = scene.header.categories.indexOf("water");
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] && scene.categories[i] === water && !hidden?.[i]) found.add(scene.residueIndex[i]);
  }
  return found;
}

/** The words for the metals and the lone ions among the mask's atoms, `elem Fe or ion` (an ion is one atom alone: the
 * server's kinds.py), which licorice would draw as dots; '' for none. */
export function metalsOf(scene: Scene, mask: Uint8Array): string {
  const symbols = new Set<string>(), ion = scene.header.categories.indexOf("ion");
  let ions = false;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    if (METALS.has(scene.elements[i])) symbols.add(SYMBOLS[scene.elements[i]]);
    else if (scene.categories[i] === ion) ions = true;
  }
  return [...(symbols.size > 0 ? [`elem ${[...symbols].join(" ")}`] : []), ...(ions ? ["ion"] : [])].join(" or ");
}

/** The lines of focus's rules on S, in order; `metals`, the words for those it holds. */
export function ruleLines(s: string, metals = "", left: Left = (part) => part): string[] {
  const pocket = pocketOf(s), lines = ["style cartoon"];
  const add = (by: "draw" | "color", value: string, part: string): void => {
    const text = left(part, by);
    if (text !== null) lines.push(`${by} ${value}, ${text}${by === "color" ? ", atoms" : ""}`);
  };
  add("draw", "licorice", pocket);
  add("color", POCKET_CARBON, `${pocket} and elem C`);
  add("draw", "licorice", s);
  if (metals) add("draw", "ballstick", `(${s}) and (${metals})`);
  add("color", SUBJECT_CARBON, `(${s}) and elem C`);
  lines.push(`hide (water or ion) and not within 5 of (${s})`);
  return lines;
}

/** The lines that look at S, in order, once it is drawn. */
export function viewLines(s: string): string[] {
  return [
    `orient ${s}`,
    `zoom byres within 5 of (${s})`,
    `clip byres within 5 of (${s})`,
    `select ${s}`,
  ];
}

/** The `show` lines for the parts, each a text and its atoms, of which the style and the rules leave some atom out: those
 * of a hidden object aside, and the hydrogens hidden on purpose. The `show` of a part a `hide` took whole gives back what was
 * there before it, so the waters and the ions in it are shown by a line of their own. */
function showLines({ style, rules, hidden }: Session, scene: Scene, parts: readonly (readonly [string, Uint8Array])[]): string[] {
  const shown = shownAtoms(scene, style, rules);
  const small = (i: number): boolean => ["water", "ion"].includes(scene.header.categories[scene.categories[i]]);
  const hydrogens = rules.filter((r) => !r.off && r.kind === "show" && !r.value
    && r.mask.every((v, i) => v === 0 || scene.elements[i] === HYDROGEN));
  return parts.flatMap(([part, mask]) => {
    const bare = !style.showHydrogens || hydrogens.some((r) => meet(r.mask, mask));
    // A point that is no atom (radius 0) is never drawn.
    const left = mask.some((v, i) => v !== 0 && shown[i] === 0 && !hidden?.[i] && scene.radii[i] > 0
      && !(bare && scene.elements[i] === HYDROGEN));
    if (!left) return [];
    const asked = bare ? mask.map((v, i) => (scene.elements[i] === HYDROGEN ? 0 : v)) : mask;
    const taken = asked.some((v, i) => v !== 0 && small(i)) && !asked.every((v, i) => v === 0 || small(i))
      && rules.some((r) => !r.off && r.kind === "show" && !r.value && sameAtoms(r.mask, asked));
    return [`show ${bare ? `(${part}) and not elem H` : part}`, ...(taken
      ? [`show (${part}) and (water or ion)${bare ? " and not elem H" : ""}`] : [])];
  });
}

/** A text that is pocketOf some other, whatever is left out of it after. */
const POCKET_TEXT = /^\(*byres within 5 of \((.+)\) and \(protein or nucleic\) and not \(\1\)/;

/** A rule's colour as the lines write it. */
const written = (rgb: readonly number[]): string => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** Whether one of focus's rules draws the pocket, not what focus was given: another colours its carbons as the pocket's;
 * or, that one removed, its text is a pocket's, and none of the others left names it as what focus was given. */
function drawsPocket(rule: Rule, own: readonly Rule[]): boolean {
  return own.some((r) => r.kind === "color" && meet(r.mask, rule.mask) && written(r.value) === POCKET_CARBON)
    || (own.length > 1 && POCKET_TEXT.test(rule.text) && !own.some(({ text }) => text.includes(`(${rule.text})`)));
}

/** Whether these atoms are those focus was given last: one of its rules draws exactly them as licorice, wherever it is in
 * the list and whichever others are left. Read from the rules, so that it is told in a session opened too. */
function givenLast(own: readonly Rule[], mask: Uint8Array): boolean {
  return own.some((r) => r.kind === "representation" && r.value === "licorice" && sameAtoms(r.mask, mask)
    && !drawsPocket(r, own));
}

/** The residues of a mask as the answer names them, the nearest to the atoms of `from` first (' · with A:ZN 901 · ZN
 * (2.23 Å)'), each by its nearest atom, drawn or not; one with no atom drawn is not named; '' for none. */
function besideText(scene: Scene, beside: Uint8Array, from: Uint8Array, drawn: (i: number) => boolean): string {
  const p = scene.positions, near = new Map<number, { atom: number; distance: number }>(), seen = new Set<number>();
  const centres = Array.from(from.keys()).filter((i) => from[i]);
  for (let i = 0; i < beside.length; i++) {
    if (!beside[i]) continue;
    const r = scene.residueIndex[i];
    if (drawn(i)) seen.add(r);
    let distance = near.get(r)?.distance ?? Infinity;
    for (const j of centres) {
      const d = Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]);
      if (d < distance) near.set(r, { atom: i, distance: distance = d });
    }
  }
  const sorted = [...near].filter(([r]) => seen.has(r)).map(([, nearest]) => nearest)
    .sort((a, b) => a.distance - b.distance || a.atom - b.atom);
  if (sorted.length === 0) return "";
  const named = sorted.slice(0, BESIDE_NAMED)
    .map(({ atom, distance }) => `${atomLabel(scene, atom)} (${distance.toFixed(2)} Å)`);
  const more = sorted.length - named.length;
  return ` · with ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** How many of these residues have none of their atoms drawn. */
function undrawnResidues(scene: Scene, residues: ReadonlySet<number>, drawn: (i: number) => boolean): number {
  const index = scene.residueIndex, left = new Set(residues);
  for (let i = 0; i < index.length; i++) if (left.has(index[i]) && drawn(i)) left.delete(index[i]);
  return left.size;
}

/** A focus line read: `off` (null), or what it is given. */
type FocusArgs = null | SubjectArgs;

/** Register `focus SEL | off`, dispatching its lines through `commands` with the origin `focus`; returns the rules that are
 * its own, for the sessions and for `figure`. */
export function registerFocusCommands(commands: Commands, host: FocusHost): OwnRules {
  const { session } = host, rules = ownRules(commands, session), { run, remove } = rules;
  /** Take its rules off, and the clipping plane there is, whoever put it. */
  const off = (): string => {
    const count = remove();
    if (count === 0 && (host.camera?.front ?? null) === null) return "focus · nothing to take off";
    run("clip off");
    return `focus · off · ${count} rules removed`;
  };
  commands.register<FocusArgs>({
    name: "focus",
    usage: "focus SEL | off",
    summary: "Focuses on a ligand or a few residues: draws them, their pocket (protein and nucleotides) and the ions beside, "
      + "whatever hid them, but as you coloured or drew them there; then turns, zooms and clips to the pocket; names the ions "
      + "and ligands beside and says how many waters there are not drawn. `off` takes its rules and the clipping plane off.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) throw new Error(`'${line}' is not a 'focus' command`);
      const end = word.index + word[0].length;
      const rest = line.slice(end);
      const text = rest.trim();
      if (!text) throw new CommandError("'focus' needs a selection", word.index);
      if (text.toLowerCase() === "off") return null;
      return readSubject(text, end + (rest.length - rest.trimStart().length));
    },
    run: (args) => {
      if (args === null) return off();
      const { text } = args, subject = subjectOf(session, "focus", args), { scene, mask, atoms, chosenNow } = subject;
      const pocket = chosenNow(pocketOf(text)), { residues } = selectionSummary(scene, pocket);
      const ions = chosenNow(ionsOf(text)), beside = chosenNow(besideOf(text)), waters = watersOf(scene, mask, session.hidden);
      const again = rules.figures().length === 0 && givenLast(rules.listed(), mask);
      remove(again ? (rule) => rule.kind === "show" && rule.value : undefined);
      const lines = again ? ["style cartoon"]
        : ruleLines(text, metalsOf(scene, mask), leftBy(session, subject, mask.map((v, i) => (v || pocket[i] ? 1 : 0)), text));
      rules.adding(() => {
        lines.forEach(run);
        showLines(session, scene, [[text, mask], [pocketOf(text), pocket], [ionsOf(text), ions]]).forEach(run);
        viewLines(text).forEach(run);
      });
      // As drawn once the lines have run, the interactions' partners too; else as the style and the rules show.
      const radii = host.drawnAtoms?.(scene);
      const shown = radii ? null : shownAtoms(scene, session.style, session.drawRules);
      const drawn = (i: number): boolean => (radii ? radii[i * 4 + 3] > 0 : shown![i] !== 0);
      const said = `focus · ${atoms} atoms · ${residues} residues within 5 Å${besideText(scene, beside, mask, drawn)}`;
      if (waters.size === 0) return said;
      const undrawn = undrawnResidues(scene, waters, drawn);
      return undrawn === 0 ? said : `${said} · ${undrawn} water${undrawn === 1 ? "" : "s"} within 3.5 Å not drawn`;
    },
  });
  return rules;
}
