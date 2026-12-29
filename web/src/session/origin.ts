// Where an object came from, kept apart from its name: an entry of the library, a pose kept from a docking, or a copy of
// a selection (its atoms moved, when it says the objects they left). An object's name is what a person sees and types; what it is fetched, saved and styled by is read here.
// The questions asked of an origin are the functions below: nobody else takes one apart to answer them; among them,
// which objects closed since the scene was opened what is open still needs (neededClosed). No DOM and no GPU here.
import { renameObjects } from "../core/rename_objects.ts";

/** What an object copied from a selection was made from (`object NAME = SEL`): what a session writes to make it again. */
export interface MadeFrom {
  /** The selection's text, holding no name of a set nor `selected`. */
  readonly text: string;
  /** The objects open when it was made, in order, among which the texts here are read: each one's id (SessionObject.id),
   * by which it is looked for, and its name, the last it had once it is closed. */
  readonly before: readonly { readonly id: number; readonly name: string }[];
  /** The lines that put back what its positions were taken at: `place NAME …` for each object that had a place (one it
   * says nothing of had none), the pose, and the frame with its fit. */
  readonly context: readonly string[];
}

/** Where an object came from, fixed when it is made. */
export type Origin =
  /** An entry of the library, by its name there. */
  | { readonly kind: "entry"; readonly entry: string }
  /** A pose kept (`pose add N`): its docking's entry, its file index, and the colour (#rrggbb) its carbons were given. */
  | { readonly kind: "pose"; readonly docking: string; readonly pose: number; readonly colour: string }
  /** A copy of a selection; with `left`, its atoms moved (Session.move): the ids of the objects they left, in order. */
  | { readonly kind: "copy"; readonly made: MadeFrom; readonly left?: readonly number[] };

/** What has an origin: an object of the session. */
interface Originated {
  readonly origin: Origin;
}

/** A line of a copy's context that puts back its fit: the command, then its selection. */
const FIT_LINE = /^((?:align|center)\s+)(.+)$/;
/** A line of a copy's context that says where an object was: the command, the object's name, then its place. */
export const PLACE_LINE = /^(place\s+)(\S+)(\s.+)$/;

/**
 * What a copy was made from, as the objects open are named now: the names of those it was made beside, and its texts
 * (its own, the selections of the lines that put back its fit, and the names of those that say a place) saying them
 * (renameObjects). One closed since keeps its name. The very one given when no name changed.
 */
export function madeNow(made: MadeFrom, objects: readonly { readonly id: number; readonly name: string }[]): MadeFrom {
  const before = made.before.map(({ id, name }) => ({ id, name: objects.find((o) => o.id === id)?.name ?? name }));
  if (before.every((o, k) => o.name === made.before[k].name)) return made;
  const names = made.before.map(({ name }, k) => ({ name, becomes: [before[k].name] }));
  const rewrite = (text: string) => renameObjects(text, names);
  const named = (name: string) => names.find((n) => n.name === name)?.becomes[0] ?? name;
  return { text: rewrite(made.text), before, context: made.context.map((line) => line
    .replace(FIT_LINE, (_, command: string, text: string) => command + rewrite(text))
    .replace(PLACE_LINE, (_, command: string, name: string, place: string) => command + named(name) + place)) };
}

/** The origin as the objects open are named now: a copy's says them (madeNow); any other is the very one. */
export function originNow(origin: Origin, objects: readonly { readonly id: number; readonly name: string }[]): Origin {
  if (origin.kind !== "copy") return origin;
  const made = madeNow(origin.made, objects);
  return made === origin.made ? origin : { ...origin, made };
}

/** The library entry the object is of; null for a pose kept or a copy, which are of none, and for no object. */
export function entryOf(object: Originated | undefined): string | null {
  return object?.origin.kind === "entry" ? object.origin.entry : null;
}

/** The object a kept pose was kept from among these: the first of its docking's entry; null for any other object, or
 * when none is. */
export function dockingOf<T extends Originated>(objects: readonly T[], { origin }: Originated): T | null {
  return origin.kind === "pose" ? objects.find((o) => entryOf(o) === origin.docking) ?? null : null;
}

/**
 * The objects closed that the objects open still need, in the order given: one in the `before` of a copy open or needed
 * itself, the docking of a kept pose open or needed (dockingOf, while none of its entry is open), one atoms moved to
 * while an object they left is open or needed (without it, that one would have them back). The others none needs.
 */
export function neededClosed<T extends Originated & { readonly id: number }>(
  open: readonly (Originated & { readonly id: number })[], closed: readonly T[]): T[] {
  const needed = new Set<T>();
  const asked: (Originated & { readonly id: number })[] = [...open];
  for (let object = asked.pop(); object; object = asked.pop()) {
    const { origin, id: asking } = object;
    const wanted: (T | null)[] = origin.kind === "copy" ? closed.filter(({ id }) => origin.made.before.some((b) => b.id === id))
      : !dockingOf(open, object) ? [dockingOf(closed, object)] : [];
    wanted.push(...closed.filter((c) => c.origin.kind === "copy" && c.origin.left?.includes(asking)));
    for (const c of wanted) {
      if (c && !needed.has(c)) {
        needed.add(c);
        asked.push(c);
      }
    }
  }
  return closed.filter((c) => needed.has(c));
}

/** The object that holds pose k (a file index) of the docking of that entry, whatever its name; null when none does. */
export function poseHolder<T extends Originated>(objects: readonly T[], docking: string, k: number): T | null {
  return objects.find(({ origin }) => origin.kind === "pose" && origin.docking === docking && origin.pose === k) ?? null;
}
