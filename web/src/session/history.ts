// Undo and redo. A step is one dispatched line, from any origin but `focus`, that changed the base style (by
// identity), the look, the figure's modifiers (by identity), the style rules (by identity), the labels (by identity),
// where the objects are put (`place`, by identity), the front clipping plane or what one of the host's parts holds (by
// identity: a HistoryPart, whose state is its own module's); `focus SEL`'s own lines (origin
// `focus`) are not steps: the `focus` line is one step holding all they changed. A line whose only change is the
// clipping plane going to null (a new framing removes it), and which is neither `clip` nor `focus` (`focus off`, with none
// of its rules left), records nothing. A selection, a pick, the camera, the marks, the dock, a pose or a frame are not part of a step.
//
//   undo     puts back the state before the last step, answering 'undo · LINE'
//   redo     puts back the state after the last step undone, answering 'redo · LINE'
//
// Each is refused, 'nothing to undo' or 'nothing to redo', when there is none; neither is a step. A new step empties
// the redo stack; at most HISTORY_LIMIT steps are kept, the oldest dropped; `clear` (the app calls it on the session's
// `objects` event: a scene opened, an object added, closed, copied, moved to or renamed, a pose changed; not one hidden,
// shown or placed) empties both. The steps are their scene's: `keep` gives them back with it. The state is read and
// applied through the host the app gives. No DOM and no GPU here.
import type { Modifiers } from "../core/figure.ts";
import type { Label } from "../core/labels.ts";
import type { Rule, Style } from "../core/style.ts";
import type { CommandOrigin, CommandResult, Commands } from "./commands.ts";
import { CommandError } from "./grammar.ts";
import type { Places } from "./object_list.ts";

/** What another module holds that a step changes and undo puts back. */
export interface HistoryPart<S = unknown> {
  /** Its state now: the same object until a line changes it. */
  now(): S;
  /** Put back a state `now` gave, and draw it. */
  put(state: S): void;
}

/** What a step changes: the base style, the look, the modifiers, the rules, the labels, the objects' places, the front
 * clipping plane and the parts. */
export interface HistoryState {
  readonly style: Style;
  readonly look: string;
  /** The figure's modifiers over the look (`background`, `outline`, `shadows`), by identity; absent where a host has
   * none. */
  readonly modifiers?: Modifiers;
  readonly rules: readonly Rule[];
  /** The residue labels shown (`label`), by identity; absent where a host has none. */
  readonly labels?: readonly Label[];
  /** Where the objects are put (`place`), by their ids: Session.places, by identity; absent where a host has none. */
  readonly places?: Places;
  readonly front: number | null;
  /** The states of the host's parts, in the order of its list, each by identity; absent where a host has none. */
  readonly parts?: readonly unknown[];
}

/** One step: the state before its line, the state after it, and the line's text. */
export interface Step {
  readonly before: HistoryState;
  readonly after: HistoryState;
  readonly line: string;
}

/** How the history reads the state now, and puts a state back: all of it but the parts, which it reads and puts itself. */
export interface HistoryHost {
  read(): HistoryState;
  apply(state: HistoryState): void;
  /** What other modules hold, always in the same order: put back in it, after the rest. */
  parts?(): readonly HistoryPart[];
}

/** The most steps kept. */
export const HISTORY_LIMIT = 100;

/** The commands that are never steps themselves. */
const OWN = new Set(["undo", "redo"]);

/** The first word of a line, in lower case ('' for a blank line). */
function commandName(line: string): string {
  return (/\S+/.exec(line)?.[0] ?? "").toLowerCase();
}

/**
 * Whether the line, taking the state from `before` to `after`, is a step: it changed the style, the look, the
 * modifiers, the rules, the labels, where the objects are put or a part's state, or the clipping plane, unless the plane's
 * only change is its going to null on a line that is neither `clip` nor `focus`.
 */
export function isStep(line: string, before: HistoryState, after: HistoryState): boolean {
  if (before.style !== after.style || before.look !== after.look || before.modifiers !== after.modifiers
    || before.rules !== after.rules || before.labels !== after.labels || before.places !== after.places) return true;
  if (after.parts?.some((state, k) => state !== before.parts?.[k])) return true;
  if (before.front === after.front) return false;
  return after.front !== null || ["clip", "focus"].includes(commandName(line));
}

export class History {
  readonly #host: HistoryHost;
  #undo: readonly Step[] = [];
  #redo: readonly Step[] = [];
  /** How many lines are running now, one inside another (`focus`'s inside it). */
  #depth = 0;
  /** Bumped by each clear: a line during which the history was cleared records nothing. */
  #clears = 0;

  constructor(host: HistoryHost) {
    this.#host = host;
  }

  /** The steps that can be undone, the last one last. */
  get undoSteps(): readonly Step[] {
    return this.#undo;
  }

  /** The steps that can be redone, the next one last. */
  get redoSteps(): readonly Step[] {
    return this.#redo;
  }

  /**
   * Run a dispatched line (`dispatch` runs it) and return its result: a line run by no other, from any origin but
   * `focus`, and not undo or redo, is recorded as a step when it changed the state (isStep), unless the history was
   * cleared while it ran.
   */
  run(line: string, origin: CommandOrigin, dispatch: () => CommandResult | null): CommandResult | null {
    const recorded = this.#depth === 0 && origin !== "focus" && !OWN.has(commandName(line));
    const before = recorded ? this.#read() : null;
    const clears = this.#clears;
    this.#depth++;
    try {
      return dispatch();
    } finally {
      this.#depth--;
      if (before && clears === this.#clears) this.record(line, before, this.#read());
    }
  }

  /** The state now, the parts' in it. */
  #read(): HistoryState {
    const state = this.#host.read(), parts = this.#host.parts?.();
    return parts ? { ...state, parts: parts.map((part) => part.now()) } : state;
  }

  /** Put a state back: the parts last, those alone whose state is another. */
  #apply(state: HistoryState): void {
    this.#host.apply(state);
    const { parts } = state;
    if (parts) this.#host.parts?.().forEach((part, k) => { if (part.now() !== parts[k]) part.put(parts[k]); });
  }

  /** Keep the line as a step when it is one (isStep): the redo stack emptied, the oldest dropped past the limit. */
  record(line: string, before: HistoryState, after: HistoryState): void {
    if (!isStep(line, before, after)) return;
    this.#undo = [...this.#undo, { before, after, line: line.trim() }].slice(-HISTORY_LIMIT);
    this.#redo = [];
  }

  /** Empty both stacks. */
  clear(): void {
    this.#undo = [];
    this.#redo = [];
    this.#clears++;
  }

  /** Both stacks as they are: the function returned puts them back, on the scene whose states they hold, shown again (a
   * line under way then records nothing). */
  keep(): () => void {
    const undo = this.#undo, redo = this.#redo;
    return () => {
      this.#undo = undo;
      this.#redo = redo;
      this.#clears++;
    };
  }

  /** Put back the state before the last step and return its line; null, changing nothing, when there is none. */
  undo(): string | null {
    const step = this.#undo.at(-1);
    if (!step) return null;
    this.#undo = this.#undo.slice(0, -1);
    this.#redo = [...this.#redo, step];
    this.#apply(step.before);
    return step.line;
  }

  /** Put back the state after the last step undone and return its line; null, changing nothing, when there is none. */
  redo(): string | null {
    const step = this.#redo.at(-1);
    if (!step) return null;
    this.#redo = this.#redo.slice(0, -1);
    this.#undo = [...this.#undo, step];
    this.#apply(step.after);
    return step.line;
  }
}

/** Run every line dispatched on `commands` through the history, so that each step is recorded. */
export function recordSteps(commands: Commands, history: History): void {
  const dispatch = commands.dispatch.bind(commands);
  commands.dispatch = (line, origin) => history.run(line, origin, () => dispatch(line, origin));
}

/** The words of a line, each with where it starts. */
function words(line: string): { text: string; at: number }[] {
  return Array.from(line.matchAll(/\S+/g), (m) => ({ text: m[0], at: m.index ?? 0 }));
}

/** Register `undo` and `redo` on the history: each refused when there is nothing to undo or redo. */
export function registerHistoryCommands(commands: Commands, history: History): void {
  for (const name of ["undo", "redo"] as const) {
    commands.register<number>({
      name,
      usage: name,
      summary: name === "undo" ? "Undoes the last change to the view." : "Redoes the last change undone.",
      parse: (line) => {
        const [first, extra] = words(line);
        if (extra) throw new CommandError(`'${name}' takes nothing after it`, extra.at);
        return first ? first.at : 0;
      },
      run: (at) => {
        const line = name === "undo" ? history.undo() : history.redo();
        if (line === null) throw new CommandError(`nothing to ${name}`, at);
        return `${name} · ${line}`;
      },
    });
  }
}
