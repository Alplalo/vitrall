// The list of a session's objects: those open, in order, and those closed since the scene was opened that one open
// still needs (origin.ts's neededClosed), with the ids they were given and how many were made. It is a value: each
// change answers a new list, its arrays new, the records it leaves the very ones; it emits nothing, the Session that
// keeps it saying what changed. It composes no scene, and carries no mask: the Session does, from one list to the next.
// No DOM and no GPU here.
import type { FirstIn } from "../core/layout.ts";
import { type Place, samePlace, unlaid } from "../core/place.ts";
import type { Scene } from "../core/scene.ts";
import { originSaid } from "./laid.ts";
import { dockingOf, neededClosed, type Origin } from "./origin.ts";

/** A scene to open as a named object, with its kind, where it came from (without one, the entry of its name), the objects
 * its atoms were copied from and its place (none: where the scene has it). */
export interface ObjectPart {
  name: string;
  kind: string;
  scene: Scene;
  origin?: Origin;
  from?: readonly number[];
  place?: Place;
}

/** An object open: its id, its name, its kind, its own scene, and whether it is drawn. */
export interface SessionObject {
  /** Its own while it is open, whatever its scene becomes; the session never gives it to another (core/carry.ts). */
  readonly id: number;
  /** What a person sees and types, and nothing else: no other fact is read out of it. */
  readonly name: string;
  readonly kind: string;
  readonly scene: Scene;
  readonly visible: boolean;
  /** Where it came from, fixed when it is made (origin.ts), but for the names its texts say. */
  readonly origin: Origin;
  /** The ids of the objects its atoms were copied from; absent for any but a copy. */
  readonly from?: readonly number[];
  /** Set once `rename` gave it a name. */
  readonly renamed?: true;
  /** Where each of its atoms and residues was first (core/layout.ts); absent while it holds its own atoms, in order: set
   * by a move (moving) on every object it touches. Kept with its scene by withScene. */
  readonly firstIn?: FirstIn;
  /** Where it is put, its scene's positions its own still (core/place.ts); absent while it is where they have it. Kept
   * whatever its scene becomes. */
  readonly place?: Place;
}

/** Where the objects that have a place are, by their ids. */
export type Places = ReadonlyMap<number, Place>;

/** The places of these objects: the very ones given last while they are the same. */
export function placesOf(objects: readonly SessionObject[], last: Places): Places {
  const now = new Map(objects.flatMap((o) => (o.place ? [[o.id, o.place] as const] : [])));
  return now.size === last.size && [...now].every(([id, place]) => samePlace(place, last.get(id))) ? last : now;
}

/** The places of these objects once that of the object of this id is the one given (null: none), and, with a docking's,
 * that of every pose kept from it. Only the object itself lies on what the place says (session/laid.ts), when that does not
 * go with it; what lay on one that is placed no longer does. */
export function placesWith(objects: readonly SessionObject[], id: number, place: Place | null): Places {
  const goes = new Set(objects.filter((o) => {
    const docking = dockingOf(objects, o);
    return o.id === id || (docking?.kind === "poses" && docking.id === id);
  }).map((o) => o.id));
  return new Map(objects.flatMap((o) => {
    const at = goes.has(o.id) ? place : o.place;
    if (!at) return [];
    const lies = at.laid && !goes.has(at.laid.on) && (o.id === id || !goes.has(o.id));
    return [[o.id, lies ? at : unlaid(at)] as const];
  }));
}

/** An object closed since the scene was opened that one open still needs (neededClosed): never its scene nor atoms. */
export interface ClosedObject {
  readonly id: number;
  readonly name: string;
  readonly kind: string;
  readonly origin: Origin;
  /** How many objects had been made when it was closed: a session closes it before the first made after. */
  readonly made: number;
  /** Kept from the object open (SessionObject.renamed). */
  readonly renamed?: true;
  /** The name it was closed with, once #freed gave it another (an object open taking that one). */
  readonly was?: string;
}

/** The part as a visible object of that id; given no origin, it is of the entry of its name. A place given is another's (a
 * pose kept takes its docking's), which alone lies on what that says. */
function opened({ name, kind, scene, origin = { kind: "entry", entry: name }, from, place }: ObjectPart,
  id: number): SessionObject {
  return { id, name, kind, scene, visible: true, origin, ...(from ? { from } : {}), ...(place ? { place: unlaid(place) } : {}) };
}

/** Whether the objects open are the same ones, in order, but for which of them are drawn and where they are put: what
 * `object NAME on|off` and `place` change, and nothing else does (an object added, closed, renamed, moved to or given
 * another scene is another list). */
export function onlyShown(before: readonly SessionObject[], now: readonly SessionObject[]): boolean {
  return before.length === now.length && before.every((o, k) => {
    const n = now[k];
    return o === n || (o.id === n.id && o.name === n.name && o.kind === n.kind && o.scene === n.scene
      && o.origin === n.origin && o.renamed === n.renamed && o.firstIn === n.firstIn);
  });
}

export class ObjectList {
  /** The objects open, in order (their atoms follow each other in the scene the Session installs). */
  readonly objects: readonly SessionObject[];
  /** The objects closed that those open still need, in the order they were made, a copy's texts said by the names now,
   * none with an open one's name (#freed). */
  readonly closed: readonly ClosedObject[];
  /** How many objects have been made, open or closed since: the next one opened has the id after it. */
  readonly made: number;

  /** These objects open, these closed, that many made: none, by default. */
  constructor(objects: readonly SessionObject[] = [], closed: readonly ClosedObject[] = [], made = 0) {
    this.objects = objects;
    this.closed = closed;
    this.made = made;
  }

  /** The object open of that name, or null. */
  named(name: string): SessionObject | null {
    return this.objects.find((o) => o.name === name) ?? null;
  }

  /** The object open of that id, or null. */
  withId(id: number): SessionObject | null {
    return this.objects.find((o) => o.id === id) ?? null;
  }

  /** Whether an object open has that name. */
  isOpen(name: string): boolean {
    return this.objects.some((o) => o.name === name);
  }

  /**
   * The parts open, in order, each visible with an id of its own (the next ones), and none closed: what an install
   * opens. Throws when a name is given twice.
   */
  opening(parts: readonly ObjectPart[]): ObjectList {
    const names = new Set<string>();
    for (const { name } of parts) {
      if (names.has(name)) throw new Error(`the object name '${name}' is given twice`);
      names.add(name);
    }
    return new ObjectList(parts.map((p, k) => opened(p, this.made + 1 + k)), [], this.made + parts.length);
  }

  /**
   * The part open after the others, visible, with the next id; a closed one of its name renamed first (#freed), the
   * names of the library's scenes not taken. Throws when an object of that name is open.
   */
  adding(part: ObjectPart, library: readonly string[]): ObjectList {
    if (this.isOpen(part.name)) throw new Error(`'${part.name}' is already open`);
    const { objects, closed } = this.#freed(part.name, library);
    return new ObjectList([...objects, opened(part, this.made + 1)], closed, this.made + 1);
  }

  /**
   * The object of that name closed (throws when none is open): the closed ones become those the objects left need
   * (neededClosed), in the order they were made, this one among them while they do, with how many had been made.
   */
  closing(name: string): ObjectList {
    const gone = this.named(name);
    if (!gone) throw new Error(`no object is named '${name}'`);
    const objects = this.objects.filter((o) => o !== gone);
    const { id, kind, origin, renamed } = gone;
    const closed: ClosedObject = { id, name, kind, origin, made: this.made, ...(renamed ? { renamed } : {}) };
    return new ObjectList(objects, neededClosed(objects, [...this.closed, closed].sort((a, b) => a.id - b.id)),
      this.made);
  }

  /**
   * The list after a move (session/moving.ts): each object of an id in `left` given that scene and where its atoms and
   * residues were first, all else kept, in its place; the part open after the others, visible, with the next id and
   * where its atoms were first; a closed one of its name renamed first (#freed). Closed later, the part is kept as
   * needed while an object its atoms left is open or needed (neededClosed: its origin says them). Throws when an object
   * of the part's name is open.
   */
  moving(left: ReadonlyMap<number, { readonly scene: Scene; readonly firstIn: FirstIn }>,
    part: ObjectPart & { readonly firstIn: FirstIn }, library: readonly string[]): ObjectList {
    if (this.isOpen(part.name)) throw new Error(`'${part.name}' is already open`);
    const { objects, closed } = this.#freed(part.name, library);
    const kept = objects.map((o) => {
      const now = left.get(o.id);
      return now ? { ...o, scene: now.scene, firstIn: now.firstIn } : o;
    });
    return new ObjectList([...kept, { ...opened(part, this.made + 1), firstIn: part.firstIn }], closed, this.made + 1);
  }

  /** The list with the closed one named `name`, if any, renamed first as an object taking that name renames it
   * (#freed): what `rename` shows while it is told to the modules. The very list when none is. */
  freeing(name: string, library: readonly string[]): ObjectList {
    return this.#freed(name, library);
  }

  /** The object of that name given this scene, all else kept (throws when none is open). */
  withScene(name: string, scene: Scene): ObjectList {
    return this.#changed(name, (o) => ({ ...o, scene }));
  }

  /** The object of that name shown or hidden (throws when none is open). */
  showing(name: string, visible: boolean): ObjectList {
    return this.#changed(name, (o) => ({ ...o, visible }));
  }

  /** Each object open put where `places` says, by its id, or where its scene has it when that says nothing of it: the
   * very list when each is there already. */
  placing(places: Places): ObjectList {
    const objects = this.objects.map((o) => {
      const place = places.get(o.id), { place: before, ...rest } = o;
      return samePlace(before, place) ? o : { ...rest, ...(place ? { place } : {}) };
    });
    return objects.every((o, k) => o === this.objects[k]) ? this : new ObjectList(objects, this.closed, this.made);
  }

  /**
   * The object of that name named `to` and marked renamed, the texts of what the copies, open or closed, were made from
   * saying the names now (originSaid); a closed one named `to` renamed first (#freed). Throws when no object of that
   * name is open, or one named `to` is.
   */
  renaming(name: string, to: string, library: readonly string[]): ObjectList {
    const object = this.named(name);
    if (!object) throw new Error(`no object is named '${name}'`);
    if (this.isOpen(to)) throw new Error(`'${to}' is already open`);
    const freed = this.#freed(to, library);
    const renamed = freed.objects.map((o) => (o.id === object.id ? { ...o, name: to, renamed: true as const } : o));
    return new ObjectList(renamed.map((o) => ({ ...o, origin: originSaid(o.origin, renamed) })),
      freed.closed.map((c) => ({ ...c, origin: originSaid(c.origin, renamed) })), this.made); // as an open copy's
  }

  /** These very objects, open and closed, the next one's id after those of `made` objects at least: a list put back once
   * other scenes made theirs, so that no id is given twice. The very list when it made as many. */
  after(made: number): ObjectList {
    return made <= this.made ? this : new ObjectList(this.objects, this.closed, made);
  }

  /** The object of that name as `change` gives it, in its place (throws when none is open). */
  #changed(name: string, change: (object: SessionObject) => SessionObject): ObjectList {
    if (!this.isOpen(name)) throw new Error(`no object is named '${name}'`);
    return new ObjectList(this.objects.map((o) => (o.name === name ? change(o) : o)), this.closed, this.made);
  }

  /**
   * Before an object takes this name, the closed one that has it, if any, renamed to the first of NAME-1, NAME-2, …
   * that no object, open or closed, and no scene of the library has (the name it was closed with kept: `was`), and
   * marked renamed as `rename` marks it, the
   * copies' texts that said it saying that (originSaid): a closed one and an open one never have one name. The very list
   * when none closed has it.
   */
  #freed(name: string, library: readonly string[]): ObjectList {
    const closed = this.closed.find((c) => c.name === name);
    if (!closed) return this;
    const taken = (n: string) => [...this.objects, ...this.closed].some((o) => o.name === n) || library.includes(n);
    let k = 1;
    while (taken(`${name}-${k}`)) k++;
    const named = this.closed.map((c) => (c === closed
      ? { ...c, name: `${name}-${k}`, renamed: true as const, was: c.was ?? c.name } : c));
    const now = [...this.objects, ...named];
    const said = <T extends { readonly origin: Origin }>(o: T): T => {
      const origin = originSaid(o.origin, now);
      return origin === o.origin ? o : { ...o, origin };
    };
    return new ObjectList(this.objects.map(said), named.map(said), this.made);
  }
}
