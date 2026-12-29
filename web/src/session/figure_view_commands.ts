// The command that makes the picture people make by hand of a ligand and what holds it, ready to save:
//
//   figure SEL [, clear | night | warm]
//
// As `focus`, it is a macro of ordinary lines with the origin `focus`, in the order figure_view.ts's figureLines gives them:
// each step is seen, changed or taken off, and all of it is one undo. Before them it takes off the rules of a `focus` or a
// `figure` before, and the labels and the measures there are (`label off`, `measures off`, each only when there are some).
// Its rules are focus's own (focus_rules.ts): `focus off` takes them off, a session keeps them, and what a person drew or
// coloured on those very atoms stays, as `focus` leaves it.
//
// Then what a picture's card counts says how much of what is to be seen is seen: under ENOUGH_SEEN, the ribbon of what covers
// is taken as faint, looked at LOOKED times at most. The last lines say how solid the ribbon is there and in the way
// (figure_ribbon.ts), and how much is seen is counted again after them, on what they leave.
//
// SEL in several places (residues more than 6 Å from one another: copies of a ligand) is the first of them, in the scene's
// order. It is refused as `focus` refuses, and a last word that is no look of a figure at it. No DOM here.
import type { Covered } from "../core/covered.ts";
import type { Commands } from "./commands.ts";
import { ENOUGH_SEEN, faintOf, lastLines, LOOKED } from "./figure_ribbon.ts";
import { aroundOf, figureAnswer, FIGURE_LOOKS, figureLines, placesOf, placeText } from "./figure_view.ts";
import { leftBy, type OwnRules, readSubject, type SubjectArgs, subjectOf } from "./focus_rules.ts";
import { CommandError } from "./grammar.ts";
import type { Session } from "./session.ts";

/** What `figure` needs of the view. */
export interface FigureViewHost {
  readonly session: Session;
  /** How many labels and how many measures there are. */
  labels(): number;
  measures(): number;
  /** The residues drawn as ribbons now, not 0 each; null for none. */
  ribbons(): ArrayLike<number> | null;
  /** What a picture taken now shows of these atoms, the ribbon of the residues `faint` hiding nothing; null for nothing. */
  covered(atoms: Uint8Array, faint: Uint8Array): Pick<Covered, "seen" | "by"> | null;
}

/** A figure line read. */
interface FigureArgs {
  readonly subject: SubjectArgs;
  readonly look: string;
}

const LOOKS = Object.keys(FIGURE_LOOKS);

/** Read 'figure SEL[, LOOK]': a selection holds no comma. */
export function parseFigureView(line: string): FigureArgs {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not a 'figure' command`);
  const end = word.index + word[0].length, comma = line.indexOf(",", end), to = comma < 0 ? line.length : comma;
  const text = line.slice(end, to).trim();
  if (!text) throw new CommandError("'figure' needs a selection", word.index);
  const subject = readSubject(text, end + line.slice(end).search(/\S/));
  if (comma < 0) return { subject, look: LOOKS[0] };
  const said = line.slice(comma + 1), look = said.trim().toLowerCase();
  if (LOOKS.includes(look)) return { subject, look };
  throw new CommandError(`a figure's look is ${LOOKS.slice(0, -1).join(", ")} or ${LOOKS.at(-1)}${look && `, not '${said.trim()}'`}`,
    look ? comma + 1 + said.search(/\S/) : line.length);
}

/** Register `figure SEL [, LOOK]`, its rules among `rules`, which are `focus`'s. */
export function registerFigureView(commands: Commands, host: FigureViewHost, rules: OwnRules): void {
  const { session } = host;
  commands.register<FigureArgs>({
    name: "figure",
    usage: `figure SEL[, ${LOOKS.join("|")}]`,
    summary: "Makes the picture of a ligand and what holds it, ready to save: for one, the line to start from. The ligand, its "
      + "polar contacts named and measured, its metal and what is bonded to it, over a pale ribbon, from the side it is best seen, "
      + "but as you coloured or drew them there. `focus off` takes its rules off; one `undo`, all of it.",
    parse: parseFigureView,
    run: ({ subject: args, look }) => {
      const subject = subjectOf(session, "figure", args), { scene, chosenNow } = subject, { hidden } = session;
      const places = placesOf(scene, subject.mask, hidden), all = placesOf(scene, subject.mask);
      if (places.length === 0) throw new CommandError(`'${args.text}' is hidden with its object`, args.position);
      // All that was given, or the residues of the first place, when there are others or some are hidden.
      const alone = places.length === 1 && places[0].length === all.flat().length;
      const text = alone ? args.text : placeText(scene, args.text, subject.mask, places[0]);
      const mask = alone ? subject.mask : chosenNow(text), around = aroundOf(scene, mask, hidden);
      rules.remove();
      if (host.labels() > 0) rules.run("label off");
      if (host.measures() > 0) rules.run("measures off");
      const own = new Set([...around.by.keys(), ...around.waters, ...around.metals.map(({ metal }) => scene.residueIndex[metal])]);
      const left = leftBy(session, subject, mask.map((v, i) => (v || own.has(scene.residueIndex[i]) ? 1 : 0)), text);
      const { lines, shown, labelled } = figureLines({ scene, text, mask, around, look, hydrogens: session.style.showHydrogens, left, chosenNow });
      let seen: ReturnType<FigureViewHost["covered"]> = null;
      rules.adding(() => {
        lines.forEach(rules.run);
        const ribbons = host.ribbons(), none = new Uint8Array(scene.header.residues), covers = new Map<number, number>();
        /** What a look shows, the most that each covers kept: one behind another covers once that is faint. */
        const looked = (faint: Uint8Array): typeof seen => {
          const now = host.covered(shown, faint);
          for (const { what, share } of now?.by ?? []) covers.set(what, Math.max(share, covers.get(what) ?? 0));
          return now;
        };
        let faint: Uint8Array = none;
        seen = looked(faint);
        for (let k = 0; k < LOOKED && ribbons && seen && seen.seen < ENOUGH_SEEN; k++) {
          const more = faintOf(scene, seen.by, ribbons, faint);
          if (!more) break;
          seen = looked(faint = more);
        }
        const last = ribbons ? lastLines(scene, { there: new Set(around.by.keys()), ribbons, faint, covers }) : [];
        last.forEach(rules.run);
        if (last.length > 0) seen = host.covered(shown, none);
      }, true);
      return figureAnswer({ scene, atoms: mask.reduce((n, v) => n + (v ? 1 : 0), 0), around, labelled,
        first: places.length > 1 ? { places: places.length, text } : null, seen: (seen as { seen: number } | null)?.seen ?? null });
    },
  });
}
