// Two structures laid on one another (`superpose`, superpose_commands.ts), and what follows from it: they do not touch,
// so that what is of the other one is left out of the interactions and of the overlaps; and a session's `place` line says,
// at its end, what the object lies on.
//
// It is the place itself that says it (core/place.ts's `laid`: the other's id), so that it goes and comes back with the
// place, by undo too: an object lies on another while it has that place and the other is open. Any other `place` of
// either of the two drops it (object_list.ts's placesWith). No DOM and no GPU here.
import { ownersIn } from "../core/layout.ts";
import type { Place } from "../core/place.ts";
import type { Scene } from "../core/scene.ts";
import type { EngineEvent } from "../net/api.ts";
import type { SessionObject } from "./object_list.ts";
import { type MadeFrom, madeNow, type Origin } from "./origin.ts";

/** An object that may lie on another. */
interface Put {
  readonly name: string;
  readonly place?: Place;
}

/** What `superpose` answers, from the two names and what it found. */
export function superposed(over: { readonly name: string }, under: { readonly name: string }, found: string): string {
  return `superpose · ${over.name} on ${under.name} · ${found}`;
}

/** The object that this one lies on, among those open, with what `superpose` answered (none when a `place` line laid it
 * there), by their names now; null when it lies on none. */
export function laidOf<T extends { readonly id: number; readonly name: string }>(open: readonly T[], object: Put):
  { readonly on: T; readonly said?: string } | null {
  const laid = object.place?.laid, on = laid && open.find((o) => o.id === laid.on);
  if (!laid || !on) return null;
  return laid.said === undefined ? { on } : { on, said: superposed(object, on, laid.said) };
}

/** Two objects, one laid on the other. */
export interface LaidPair {
  readonly over: SessionObject;
  readonly under: SessionObject;
}

/** The objects open that lie on another, each with it. */
export function laidPairs({ objects }: { readonly objects: readonly SessionObject[] }): LaidPair[] {
  return objects.flatMap((over) => {
    const laid = laidOf(objects, over);
    return laid ? [{ over, under: laid.on }] : [];
  });
}

/** What an answer says of the objects left out. */
const saidOf = (names: readonly string[]): string => ` · ${[...new Set(names)].join(", ")} left out, superposed`;

/** Of these pairs, by their places in the list: `apart`, those of which the mask holds atoms of one alone, as [the one it
 * holds, the other]; `neither`, those it holds none of. `owners`: per atom, the object it is of. */
function parted(pairs: readonly LaidPair[], objects: readonly SessionObject[], owners: ArrayLike<number>,
  mask: ArrayLike<number>): { readonly apart: [number, number][]; readonly neither: [number, number][] } {
  const holds = new Uint8Array(objects.length), apart: [number, number][] = [], neither: [number, number][] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) holds[owners[i]] = 1;
  for (const { over, under } of pairs) {
    const a = objects.indexOf(over), b = objects.indexOf(under);
    if (holds[a] !== holds[b]) apart.push(holds[a] ? [a, b] : [b, a]);
    else if (!holds[a]) neither.push([a, b]);
  }
  return { apart, neither };
}

/** What an interaction joins: the residues of its two sides, the first the mask's, and the atoms of the waters between. */
export type Joined = Pick<EngineEvent, "ra" | "rb" | "agua" | "agua2">;

/** What the engine is asked for some of the mask's objects: which atoms are not there with them, and whether an
 * interaction it finds so (by the scene's indices) is one of theirs. */
export interface LeftOutFor {
  readonly without: Uint8Array;
  readonly theirs: (found: Joined) => boolean;
}

/**
 * What is left out of the interactions of the mask's atoms (on the scene installed): what is of an object laid on theirs,
 * or that theirs lies on, but of two that the mask holds atoms of; and what the answer says of it. Null for nothing. It
 * is left out for that object's own atoms alone: the mask's objects are parted by what is left out for each, one part
 * for each different, since another object of the mask does touch it. No water of one joins anything to the other, though
 * the mask holds atoms of neither: then all is asked, and nothing said, but what joins the two is not theirs.
 */
export function leftOut({ objects }: { readonly objects: readonly SessionObject[] }, scene: Scene, mask: Uint8Array):
  { readonly parts: readonly LeftOutFor[]; readonly said: string } | null {
  const pairs = laidPairs({ objects });
  if (pairs.length === 0) return null;
  const owners = ownersIn(scene, objects), { apart, neither } = parted(pairs, objects, owners, mask);
  const untouching = [...apart, ...neither];
  if (untouching.length === 0) return null;
  const held = new Set<number>(), ownerOf = new Int32Array(scene.header.residues).fill(-1); // per residue, its object
  owners.forEach((o: number, i: number) => {
    if (mask[i]) held.add(o);
    ownerOf[scene.residueIndex[i]] = o;
  });
  const parts = new Map<string, { readonly own: Set<number>; readonly out: readonly number[] }>();
  for (const o of held) {
    const out = apart.flatMap(([own, other]) => (own === o ? [other] : [])).sort((x, y) => x - y), key = out.join();
    const part = parts.get(key);
    if (part) part.own.add(o);
    else parts.set(key, { own: new Set([o]), out });
  }
  return { said: apart.length ? saidOf(apart.map(([, other]) => objects[other].name)) : "",
    parts: Array.from(parts.values(), ({ own, out }): LeftOutFor => ({
      without: Uint8Array.from(owners, (o) => (out.includes(o) ? 1 : 0)),
      theirs: ({ ra, rb, agua, agua2 }) => {
        const joined = [ownerOf[ra], ownerOf[rb], ...[agua, agua2].map((i) => (i === null ? -1 : owners[i]))];
        return own.has(joined[0]) && !untouching.some(([x, y]) => joined.includes(x) && joined.includes(y));
      },
    })) };
}

/** Whether two atoms (of the scene installed) are there together: not when one is of an object of these pairs and the other
 * of the one it is with, but for a pair that the mask holds atoms of both of (null: no mask, every pair counts). With what
 * the answer says of it; null when all are. */
export function keptApart(pairs: readonly LaidPair[], objects: readonly SessionObject[], scene: Scene,
  mask: Uint8Array | null): { readonly together: (i: number, j: number) => boolean; readonly said: string } | null {
  if (pairs.length === 0) return null;
  const owners = ownersIn(scene, objects), n = objects.length;
  const apart = mask ? parted(pairs, objects, owners, mask).apart
    : pairs.map(({ over, under }) => [objects.indexOf(over), objects.indexOf(under)]);
  if (apart.length === 0) return null;
  const out = new Uint8Array(n * n);
  for (const [a, b] of apart) out[a * n + b] = out[b * n + a] = 1;
  return { together: (i, j) => out[owners[i] * n + owners[j]] === 0,
    said: saidOf(mask ? apart.map(([, other]) => objects[other].name)
      : pairs.map(({ over, under }) => `${over.name} on ${under.name}`)) };
}

/** A `place` line that says what its object lies on: the line without it, then the other's name. */
export const LIES_ON = /^(place\s+\S+\s.*\S)\s+on\s+(\S+)$/;

/** What a copy was made from as the objects are named now: madeNow's, the names its `place` lines end with too. */
export function madeSaid(made: MadeFrom, objects: readonly { readonly id: number; readonly name: string }[]): MadeFrom {
  const now = madeNow(made, objects);
  if (now === made) return made;
  const named = (name: string) => now.before[made.before.findIndex((o) => o.name === name)]?.name ?? name;
  return { ...now, context: now.context.map((line) =>
    line.replace(LIES_ON, (_, place: string, name: string) => `${place} on ${named(name)}`)) };
}

/** The origin as the objects are named now: a copy's says them (madeSaid); any other is the very one. */
export function originSaid(origin: Origin, objects: readonly { readonly id: number; readonly name: string }[]): Origin {
  if (origin.kind !== "copy") return origin;
  const made = madeSaid(origin.made, objects);
  return made === origin.made ? origin : { ...origin, made };
}
