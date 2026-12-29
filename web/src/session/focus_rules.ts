// What the two macros that look at a ligand share, `focus` (focus_commands.ts) and `figure` (figure_view_commands.ts): how
// what they are given is read and refused; which of the rules listed are theirs; and what a person said of those very atoms,
// which their lines leave as it is.
//
// Their rules are known by identity: those their lines added, and the copies made of them (Session.firstOf: an object
// renamed, added or closed, atoms moved, a pose shown). An undo that gives back earlier ones gives back the same objects.
// One is removed by `remove N`, highest N first, with the origin `focus`. Which of them a `figure` made is known the same way,
// whatever their atoms and colours are by then: `focus` starts afresh after one. A session writes the numbers of both and
// gives them back (FocusRules, session_commands.ts).
//
// A rule on, not theirs, whose atoms are all of the place drawn says how those are. One that draws them keeps them out of
// their `draw` lines, one that colours the atoms out of their `color` lines, by ` and not ((TEXT) or (TEXT))`, in the words
// that name them now (kept_text.ts's keptText; their indices, when a set's name is among those words' values); a line so left
// with no atoms is not sent. One on more than that place (`color white, protein`) does not count. No DOM here.
import type { Scene } from "../core/scene.ts";
import { evaluateSelection, parseSelection, type Selection, SelectionError, selectionSummary, swallowedSet }
  from "../core/select.ts";
import type { Rule } from "../core/style.ts";
import type { Commands } from "./commands.ts";
import { CommandError } from "./grammar.ts";
import { indexText, keptText } from "./kept_text.ts";
import { refuseSwallowed, selectionContext, setsOn } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** The most atoms they take: a ligand or a few residues; more is refused (use zoom). */
export const FOCUS_MAX_ATOMS = 300;

/** Which of the rules listed are theirs: what a session writes, and gives back once it has made them again. */
export interface FocusRules {
  /** Their numbers, from 1, in the order listed. */
  numbers(): number[];
  /** Of those, the numbers of the ones a `figure` made. */
  figures(): number[];
  /** Take the rules of these numbers for theirs, or for a `figure`'s; a number of no rule is passed over. */
  take(numbers: readonly number[], figure?: boolean): void;
}

/** Their rules, as the two add and remove them. */
export interface OwnRules extends FocusRules {
  /** Those listed now, in order. */
  listed(): Rule[];
  /** Dispatch a line with the origin `focus`; its failure stops the macro with its error. */
  run(line: string): void;
  /** Remove those listed (or some of them); how many they were. */
  remove(which?: (rule: Rule) => boolean): number;
  /** Take for theirs, or for a `figure`'s, the rules added while this runs, also when it fails. */
  adding(make: () => void, figure?: boolean): void;
}

/** The rules of `focus` and `figure`, none yet. */
export function ownRules(commands: Commands, session: Session): OwnRules {
  /** Each as the first of its copies: nothing is told by its place in the list. */
  const added = new WeakSet<object>(), figures = new WeakSet<object>();
  const own = (rule: Rule): boolean => added.has(session.firstOf(rule));
  const mark = (rule: Rule, figure: boolean): void => {
    const first = session.firstOf(rule);
    added.add(first);
    if (figure) figures.add(first);
  };
  const run = (line: string): void => {
    const result = commands.dispatch(line, "focus");
    if (result && !result.ok) throw new CommandError(result.message, result.position);
  };
  return {
    run,
    listed: () => session.rules.filter(own),
    remove: (which = () => true) => {
      const { rules } = session;
      let count = 0;
      for (let k = rules.length - 1; k >= 0; k--) { // the highest first, so that each number still names its rule
        if (!own(rules[k]) || !which(rules[k])) continue;
        run(`remove ${k + 1}`);
        count++;
      }
      return count;
    },
    adding: (make, figure = false) => {
      const before = new Set<Rule>(session.rules);
      try {
        make();
      } finally {
        for (const rule of session.rules) if (!before.has(rule)) mark(rule, figure);
      }
    },
    numbers: () => session.rules.flatMap((rule, k) => (own(rule) ? [k + 1] : [])),
    figures: () => session.rules.flatMap((rule, k) => (figures.has(session.firstOf(rule)) ? [k + 1] : [])),
    take: (numbers, figure = false) => {
      for (const n of numbers) {
        const rule = session.rules[n - 1];
        if (rule) mark(rule, figure);
      }
    },
  };
}

/** What a line is given: the selection's text (trimmed), where it starts, and what it parses to (null for `selected`). */
export interface SubjectArgs {
  readonly text: string;
  readonly position: number;
  readonly parsed: Selection | null;
}

/** Read a selection's text at its place in the line; a CommandError there when it does not parse. */
export function readSubject(text: string, position: number): SubjectArgs {
  if (text.toLowerCase() === "selected") return { text, position, parsed: null };
  try {
    return { text, position, parsed: parseSelection(text) };
  } catch (e) {
    if (e instanceof SelectionError) throw new CommandError(e.message, position + e.position);
    throw e;
  }
}

/** Whether a parsed selection holds a term `selected`, and where the first one starts in its text. */
function firstSelected(selection: Selection): number | null {
  let first: number | null = null;
  const walk = (s: Selection): void => {
    if (s.kind === "selected") first = first === null ? s.position : Math.min(first, s.position);
    else if (s.kind === "and" || s.kind === "or") s.terms.forEach(walk);
    else if ("of" in s) walk(s.of);
  };
  walk(selection);
  return first;
}

/** What a line is given, on the scene installed. */
export interface Subject {
  readonly scene: Scene;
  readonly mask: Uint8Array;
  readonly atoms: number;
  /** The atoms of a text, `selected` and the sets being what they were as the line began. */
  readonly chosenNow: (text: string) => Uint8Array;
}

/** The atoms the line `name` is given; a CommandError, before any line runs, when there are none or too many. */
export function subjectOf(session: Session, name: string, { text, position, parsed }: SubjectArgs): Subject {
  const scene = session.installed, saved = session.selection;
  const current = saved && scene && saved.scene === scene ? saved : null;
  if (parsed === null && !current) throw new CommandError("there is no selection", position);
  if (!scene) {
    const at = parsed === null ? null : firstSelected(parsed);
    if (at !== null) throw new CommandError("there is no selection", position + at);
    throw new CommandError("no scene is shown", 0);
  }
  // `selected` the saved selection's mask, a set's name the set's (the lines, through chosen(), keep their texts).
  const context = selectionContext(session, scene);
  if (parsed !== null) refuseSwallowed(session, scene, text, position);
  let mask: Uint8Array;
  try {
    mask = parsed === null ? current!.mask : evaluateSelection(parsed, scene, context);
  } catch (e) {
    if (e instanceof SelectionError) throw new CommandError(e.message, position + e.position);
    throw e;
  }
  const { atoms } = selectionSummary(scene, mask);
  if (atoms === 0) throw new CommandError(`'${text}' selects no atoms`, position);
  if (atoms > FOCUS_MAX_ATOMS) {
    throw new CommandError(`${name} is for a ligand or a few residues: ${text} selects ${atoms} atoms (at most `
      + `${FOCUS_MAX_ATOMS}); use zoom`, position);
  }
  return { scene, mask, atoms, chosenNow: (s) => evaluateSelection(parseSelection(s), scene, context) };
}

/** Whether two masks share an atom. */
export const meet = (a: Uint8Array, b: Uint8Array): boolean => a.some((v, i) => v !== 0 && b[i] !== 0);

/** Whether a rule says how atoms are drawn, or how they are coloured (no part, or the part atoms). */
function says(rule: Rule, by: "draw" | "color"): boolean {
  if (by === "draw") return rule.kind === "representation";
  return (rule.kind === "color" || rule.kind === "scheme") && (rule.part === undefined || rule.part === "atoms");
}

/** What is left to draw or colour of a part, once what a person's rules say of it is out; null: nothing. */
export type Left = (part: string, by: "draw" | "color") => string | null;

/**
 * What the rules listed, those on and on atoms of the place alone, leave to the macro's lines. A part is a text to which
 * ` and not (...)` can be added as it is, but `loose`, what the line is given, which is put in parentheses first.
 */
export function leftBy(session: Session, { scene, chosenNow }: Subject, place: Uint8Array, loose: string): Left {
  const there = session.rules.filter(({ mask, off }) => !off && mask.some((v) => v !== 0)
    && mask.every((v, i) => v === 0 || place[i] !== 0));
  return (part, by) => {
    const saying = there.filter((rule) => says(rule, by));
    if (saying.length === 0) return part;
    const wanted = chosenNow(part), out = saying.filter((rule) => meet(rule.mask, wanted));
    if (out.length === 0) return part;
    if (wanted.every((v, i) => v === 0 || out.some((rule) => rule.mask[i] !== 0))) return null;
    const words = new Set(out.map((rule) => {
      const kept = keptText(scene, rule.text, rule.mask);
      // A value in them may be the name of a set defined since, at which the line would be refused.
      return `(${swallowedSet(kept, scene, setsOn(session, scene)) ? indexText(rule.mask) : kept})`;
    }));
    return `${part === loose ? `(${part})` : part} and not (${[...words].join(" or ")})`;
  };
}
