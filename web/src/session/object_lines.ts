// The lines of a session that make its objects again: those open and those closed since that what is open still needs
// (Session.closed), the `close` lines, and the hiding of objects. session_commands.ts writes the rest after them.
//
// The objects are written in the order they were made, which their ids give, the closed ones among them, each by the
// line it would have open: `open SCENE` for the first (its entry, open still or not), `add SCENE` for each other object
// of an entry, `pose add N #rrggbb` for each kept pose with its colour, each with ` as NAME` when its object's name is
// not the one the line gives (never a `rename` line: names would cross on the way), an open pose's followed at once by
// `rule last off` when its own rule is off, by `remove K` when it is no longer listed (its `pose add` makes that rule
// last), a closed pose's always by `remove K` (its rule, if left, written among the others); and for each object
// copied from a selection, the lines that put back the pose and the frame it was made at (`pose N`; `align off`, the
// fit, `frame K`) then `object NAME = TEXT`, ending in `, move` for one atoms moved to (its origin says the objects
// they left), open or closed.
// `close NAME` is written where it was closed: just before the first object made after it was (its `made`, how many
// objects had been made then), else after the last object; so as each line runs, the objects open are those that were
// open as it first ran, less those nothing needs. Then `place NAME …` for each object open that is not where the lines so
// far leave it, and `object NAME off` for each hidden. Where objects are matters to a copy too: its context says the places
// there were as it was made, and before its line comes the `place` line of each object open that is not there by then,
// `place NAME off` for one that had none; a docking's line takes the poses kept from it along, as the command does. One
// that lies on another (laid.ts) has its line after the other's, whatever their order, ending in ` on OTHER`, under what
// `superpose` answered, as a comment.
// A closed object atoms moved to, renamed since because another object was given its name (ObjectList's `was`), is
// written under the name it was closed with: its `close` comes before the later one is made, so no line needs the
// other; unless an object whose line runs while it is open has that name (one renamed to it), or a scene of the
// library has taken it, when it keeps the name it has now (NAME-1). The copies' texts say the names written
// (originSaid).
// Refused, a CommandError at 0, writing nothing: a copy, or an object given a name of its own, open or closed, whose
// name a scene of the library took since (its line would be refused as it opens); and a copy made beside an object the
// state does not hold, a kept pose whose docking it does not hold, neither of which comes of a Session. No DOM and no
// GPU here.
import type { Place } from "../core/place.ts";
import { CommandError } from "./grammar.ts";
import { laidOf, LIES_ON, originSaid } from "./laid.ts";
import { dockingOf, entryOf, type Origin, PLACE_LINE } from "./origin.ts";
import { placeLine } from "./place_commands.ts";
import { keptPoseName } from "./pose_browser.ts";

/** An object open, as a session writes it (the Session's objects). */
export interface OpenObject {
  readonly id: number;
  readonly name: string;
  readonly visible: boolean;
  readonly origin: Origin;
  readonly renamed?: true;
  readonly place?: Place;
}

/** An object closed since the scene was opened that one open still needs (Session.closed). */
export interface ClosedObject {
  readonly id: number;
  readonly name: string;
  readonly origin: Origin;
  /** How many objects had been made when it was closed: those of greater ids were made after. */
  readonly made: number;
  readonly renamed?: true;
  /** The name it was closed with, when it was given another since (ObjectList). */
  readonly was?: string;
}

/** What the object lines are written from: the objects, the rules (a kept pose's own told by poseRuleOf). */
export interface SavedObjects<R> {
  /** The objects open, in order: the first is the first still open, in the order they were made, not always of the
   * entry opened, which may be among the closed ones. */
  readonly objects: readonly OpenObject[];
  /** The objects closed that those open need, in the order they were made; none when absent. */
  readonly closed?: readonly ClosedObject[];
  /** The rules, in order. */
  readonly rules: readonly R[];
  /** The id of the kept pose's object this very rule object is the own rule of, or null (Session.poseRuleOf). */
  poseRuleOf(rule: object): number | null;
}

/** The lines that make the objects, and what they give back. */
export interface ObjectLines<R> {
  readonly lines: string[];
  /** The rules the lines make and leave, in the order they come: the open kept poses' own, the very rules saved. */
  readonly rules: R[];
  /** Whether a copy's lines put back a trajectory's fit of their own. */
  readonly refitted: boolean;
}

/** An object written: open, or closed after the objects made before `made`. */
type Written = Omit<OpenObject, "visible"> & { readonly made?: number; readonly was?: string };

/**
 * The objects as they are written, in the order given (that of their ids): a closed one atoms moved to under the name
 * it was closed with (`was`), unless an object open as its line runs, or made before it is closed, has that name, or a
 * scene of the library (`scenes`) has taken it (its line would be refused: it keeps the name it has now); the copies'
 * texts saying the names written.
 */
function writtenAs(objects: readonly Written[], scenes: readonly string[]): Written[] {
  const out = [...objects];
  out.forEach((c, k) => {
    const { was, origin, made } = c;
    if (was === undefined || made === undefined || origin.kind !== "copy" || !origin.left) return;
    if (scenes.includes(was)) return;
    const beside = (o: Written) => o !== c && (o.id < c.id ? o.made === undefined || o.made >= c.id : o.id <= made);
    if (!out.some((o) => beside(o) && o.name === was)) out[k] = { ...c, name: was };
  });
  if (out.every((o, k) => o === objects[k])) return out;
  return out.map((o) => {
    const origin = originSaid(o.origin, out);
    return origin === o.origin ? o : { ...o, origin };
  });
}

/** The refusal of a kept pose whose docking is not held. */
export function dockingClosed(name: string): string {
  return `${name} was kept from a docking no longer open: open it again, or close ${name}`;
}

/**
 * ` as NAME` after the line that opens or adds this object of an entry, or adds this kept pose; nothing when it is the
 * name the line gives it anyway: the entry's, or keptPoseName's from the name its docking has in the file.
 */
function named(objects: readonly Written[], object: Written): string {
  const { name, origin } = object;
  if (origin.kind === "copy") return "";
  if (origin.kind === "entry") return name === origin.entry ? "" : ` as ${name}`;
  const docking = dockingOf(objects, object);
  return docking && name === keptPoseName(docking, origin.pose) ? "" : ` as ${name}`;
}

/** Whether the object's name is one a person gave it, which no scene of the library may have: a copy's, one its line
 * says after `as`, and that of a pose renamed to the very name its line gives. (An entry's object may have its own.) */
function ownName(objects: readonly Written[], o: Written): boolean {
  return o.origin.kind === "copy" || named(objects, o) !== "" || (o.origin.kind === "pose" && o.renamed === true);
}

/** Where a `place` line puts its object: what it says after the name, and the object of `open` it says it lies on there. */
function saidBy(line: string, open: readonly Written[]): { at: string; on: Written | null } {
  const lies = LIES_ON.exec(line);
  return { at: PLACE_LINE.exec(lies ? lies[1] : line)![3], on: (lies && open.find((w) => w.name === lies[2])) ?? null };
}

/** Where the objects written stand as the lines so far leave them: by its id, what the `place` line that put each there says
 * after its name (which may be another's later), and the id of what it lies on; none for one where its file has it. */
class Standing {
  readonly #at = new Map<number, { readonly at: string; readonly on: number | null }>();

  /** Whether the object is where this line puts it, on what it says, among those open. */
  is(o: Written, line: string, open: readonly Written[]): boolean {
    const { at, on } = this.#at.get(o.id) ?? { at: " off", on: null }, said = saidBy(line, open);
    return at === said.at && (open.some((w) => w.id === on) ? on : null) === (said.on?.id ?? null);
  }

  /** The line is written: the object is there, and the poses of `open` kept from it with it; what lay on any of them no
   * longer does. */
  put(o: Written, line: string, open: readonly Written[]): void {
    const { at, on } = saidBy(line, open), gone = open.filter((w) => w === o || dockingOf(open, w) === o);
    for (const [id, stood] of this.#at) if (gone.some((w) => w.id === stood.on)) this.#at.set(id, { at: stood.at, on: null });
    for (const w of gone) this.#at.set(w.id, { at, on: w === o && on ? on.id : null });
  }

  /** A pose is kept: it is where its docking is. */
  keep(pose: Written, docking: Written): void {
    const stood = this.#at.get(docking.id);
    if (stood) this.#at.set(pose.id, { at: stood.at, on: null });
  }
}

/** The objects in the order their places are written: a docking before the poses kept from it, which it takes along; what
 * another lies on (`under`) before it, whose line would else drop that. */
function inPlacing(open: readonly Written[], under: (o: Written) => Written | null): Written[] {
  const taken = new Set(open.map((o) => dockingOf(open, o))), out = new Set<Written>(), begun = new Set<Written>();
  const visit = (o: Written | null) => {
    if (!o || begun.has(o)) return;
    begun.add(o);
    visit(dockingOf(open, o));
    visit(under(o));
    out.add(o);
  };
  for (const o of [...open.filter((o) => taken.has(o)), ...open.filter((o) => !taken.has(o))]) visit(o);
  return [...out];
}

/**
 * The lines that make the objects open and those closed they need, in the order they were made, with their `close`
 * lines, their places and the hiding of objects; the rules they give back and whether a copy put back a fit. A CommandError at 0 when
 * one of them cannot be made again (above).
 */
export function objectLines<R extends { readonly off?: true }>(state: SavedObjects<R>, scenes: readonly string[]):
  ObjectLines<R> {
  const objects = writtenAs([...state.objects, ...(state.closed ?? [])].sort((a, b) => a.id - b.id), scenes);
  const lines: string[] = [];
  const rules: R[] = [];
  let refitted = false;
  /** The objects written and not closed yet, in order, and where they stand. */
  const open: Written[] = [], standing = new Standing();
  /** Close those written that were closed before the object of that id was made (all of them: Infinity), in the
   * order they were closed. */
  const closeBefore = (id: number) => {
    const due = open.filter((w) => w.made !== undefined && w.made < id).sort((a, b) => a.made! - b.made! || a.id - b.id);
    for (const c of due) {
      lines.push(`close ${c.name}`);
      open.splice(open.indexOf(c), 1);
    }
  };
  /** Where the object is now, as its line. */
  const placeOf = (o: Written) => placeLine(o.name, o.place, laidOf(open, o)?.on.name);
  /** Write the line that puts the object there, unless it is there: under what `superpose` answered, when that did. */
  const put = (o: Written, line: string) => {
    if (standing.is(o, line, open)) return;
    const laid = laidOf(open, o);
    if (laid?.said !== undefined && line === placeOf(o)) {
      lines.push(`# ${laid!.said}`);
    }
    lines.push(line);
    standing.put(o, line, open);
  };
  for (const o of objects) {
    const { origin } = o;
    closeBefore(o.id);
    // A copy, or an object given a name of its own, once a scene of the library took that name: the line that says it
    // would be refused as it opens.
    if (ownName(objects, o) && scenes.includes(o.name)) {
      throw new CommandError(`${o.name} cannot be saved: a scene of the library is named ${o.name} now`, 0);
    }
    if (origin.kind === "copy") {
      const missing = origin.made.before.find(({ id }) => !open.some((w) => w.id === id));
      if (missing) {
        throw new CommandError(`${o.name} cannot be saved: it was made beside ${missing.name}, which the session no `
          + "longer holds", 0);
      }
      const { context, text } = origin.made;
      const then = (w: Written) => context.find((l) => PLACE_LINE.exec(l)?.[2] === w.name) ?? placeLine(w.name, undefined);
      for (const w of inPlacing(open, (w) => saidBy(then(w), open).on)) put(w, then(w));
      lines.push(...context.filter((l) => !PLACE_LINE.test(l)), `object ${o.name} = ${text}${origin.left ? ", move" : ""}`);
      if (context.includes("align off")) refitted = true;
    } else if (origin.kind === "entry") {
      lines.push(`${lines.length === 0 ? "open" : "add"} ${entryOf(o)}${named(objects, o)}`);
    } else {
      const docking = dockingOf(objects, o);
      if (!docking || !open.includes(docking)) throw new CommandError(dockingClosed(o.name), 0);
      // Its colour: the one it was kept with, even when its rule was since removed (by `reset`, say).
      lines.push(`pose add ${origin.pose + 1} ${origin.colour}${named(objects, o)}`);
      standing.keep(o, docking);
      // Its `pose add` makes its own rule last: off when it is off; removed when it is no longer listed (removed,
      // reset or replaced by another rule, or no longer its own, on other atoms: then written among the other rules). A closed pose's never counts as given back: the name its line uses may have become
      // another's since (a `pose N` would then give the rule other atoms); its rule, if any is left, is written among
      // the others, through keptText.
      const own = o.made === undefined ? state.rules.find((r) => state.poseRuleOf(r) === o.id) : undefined;
      if (own) {
        rules.push(own);
        if (own.off) lines.push("rule last off");
      } else {
        lines.push(`remove ${rules.length + 1}`);
      }
    }
    open.push(o);
  }
  closeBefore(Infinity);
  for (const o of inPlacing(open, (w) => laidOf(open, w)?.on ?? null)) put(o, placeOf(o));
  for (const o of state.objects) if (!o.visible) lines.push(`object ${o.name} off`);
  return { lines, rules, refitted };
}
