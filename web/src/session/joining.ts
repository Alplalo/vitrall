// Which scenes can stand beside the objects open: the refusals of `add NAME`, the plan of the files that
// `vitrall FILE FILE...` shows together and of those dropped on the window, how they are added one after another
// (joinAll) and when the first ones stop being added (joinStopped), whether what was added lies about what was shown
// (insideShown), and what the status line says of those left waiting. No DOM and no GPU here.
import { entryOf, type Origin } from "./origin.ts";

/** A scene of the library, or an object open: its name and its kind. */
export interface Entry {
  name: string;
  kind: string;
}

/**
 * Why the entry cannot be added to these objects now under the name `as` (its own unless given), or null when it can.
 * `at` is where a command line places the error: at the entry's name, or at the line's start.
 */
export function addRefusal(objects: readonly Entry[], entry: Entry, as = entry.name):
  { message: string; at: "name" | "line" } | null {
  const { name, kind } = entry;
  if (objects.some((o) => o.name === as)) return { message: `'${as}' is already open`, at: "name" };
  if (kind !== "structure" && kind !== "trajectory") {
    return { message: `only structures and trajectories can be added for now; '${name}' is a ${kind}`, at: "name" };
  }
  const trajectory = objects.find((o) => o.kind === "trajectory");
  if (kind === "trajectory" && trajectory) {
    return { message: `only one trajectory can be open at a time; '${trajectory.name}' is open`, at: "name" };
  }
  const orbital = objects.find((o) => o.kind === "orbital");
  if (orbital) return { message: `objects cannot be added to an orbital for now; '${orbital.name}' is one`, at: "line" };
  return null;
}

/** The entries, in order, that can be added one after another to the objects (each beside those added before it), and
 * those left waiting. */
export function planJoin(objects: readonly Entry[], entries: readonly Entry[]): { add: Entry[]; wait: Entry[] } {
  const open = [...objects], add: Entry[] = [], wait: Entry[] = [];
  for (const entry of entries) {
    if (addRefusal(open, entry)) {
      wait.push(entry);
    } else {
      add.push(entry);
      open.push(entry);
    }
  }
  return { add, wait };
}

/** 'a (K) waits in the scenes' menu, in the title bar', 'a (K) and b (K) wait in …', 'a (K), b (K) and c (K) wait in …';
 * '' when none waits. */
export function waitingText(wait: readonly Entry[]): string {
  const names = wait.map(({ name, kind }) => `${name} (${kind})`), where = "in the scenes' menu, in the title bar";
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} waits ${where}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} wait ${where}`;
}

/**
 * Whether the files of `vitrall FILE FILE...` are no longer to be added beside the first (joinAll's `stopped`), of the
 * entry `first`, opened when `openings` scenes had been asked for: another was asked for since (`openings` now is not
 * that many), or the first of the objects open now is no longer of that entry, whatever its name.
 */
export function joinStopped(asked: { readonly first: string; readonly openings: number },
  now: { readonly objects: readonly { readonly origin: Origin }[]; readonly openings: number }): boolean {
  return now.openings !== asked.openings || entryOf(now.objects[0]) !== asked.first;
}

/** What adding entries one after another needs of the view. */
export interface JoinHost {
  /** The status line. */
  readonly status: { textContent: string | null };
  /** Whether they are no longer to be added: the person opened something else meanwhile. */
  stopped(): boolean;
  /** Add the scene `name`: resolves once it is drawn, with false when stopped() held before that; rejects if refused
   * or failed. */
  add(name: string): Promise<boolean>;
  /** Show an error on the status line. */
  error(e: unknown): void;
  /** Frame everything drawn, called once those that could be added are in (one at least): for a window just opened,
   * where nobody has chosen a view yet. Not given, the camera is where each add left it. */
  frame?(): void;
  /** 'N atoms in K objects', of what is shown. */
  summary(): string;
}

/**
 * Add a plan's entries (planJoin's) one after another, frame them when the host does, then say on the status line what
 * is shown and what waits; with none to add, what waits follows the status as it is. One that fails stops nothing: its error is the
 * last status. So is `failure`, that of an entry opened before them, unless one of theirs comes after it. Once
 * stopped() holds, nothing more is done: the camera and the status are another scene's.
 */
export async function joinAll({ add, wait }: { readonly add: readonly Entry[]; readonly wait: readonly Entry[] },
  host: JoinHost, failure: { error: unknown } | null = null): Promise<void> {
  if (host.stopped()) return;
  const waiting = wait.length > 0 ? ` · ${waitingText(wait)}` : "";
  let added = false;
  for (const { name } of add) {
    if (host.stopped()) return;
    try {
      if (!await host.add(name)) return;
      added = true;
    } catch (error) {
      if (host.stopped()) return; // the status is another scene's now
      failure = { error };
      host.error(error);
    }
  }
  if (host.stopped()) return;
  if (added) host.frame?.();
  if (failure) host.error(failure.error);
  else if (add.length > 0) host.status.textContent = `${host.summary()}${waiting}`;
  else if (waiting) host.status.textContent += waiting; // after the status the opening left
}

/** A point, or a box's corner. */
type Point = readonly [number, number, number];

/** A box: its least and its greatest corner; the least above the greatest for a box of nothing. */
export type Bounds = readonly [Point, Point];

/** How far (Å) beyond the box of what was shown an object added may have its centre and lie about it. */
export const NEAR_SHOWN = 5;

/**
 * Whether objects added lie about what was shown: the centre of each is within the box of the atoms that were shown,
 * grown by NEAR_SHOWN on every side (a ligand or a pose of the same protein). Never when nothing was shown.
 */
export function insideShown([lo, hi]: Bounds, centres: readonly Point[]): boolean {
  if (!(lo[0] <= hi[0])) return false;
  return centres.every((c) => c.every((v, k) => v >= lo[k] - NEAR_SHOWN && v <= hi[k] + NEAR_SHOWN));
}

/** The box of the atoms shown, by their centres: those whose radius (the 4th of x, y, z, r in `radii`) is above 0, at
 * their positions (x, y, z each). */
export function shownBox(positions: ArrayLike<number>, radii: ArrayLike<number>): Bounds {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i * 3 + 2 < positions.length; i++) {
    if (!(radii[i * 4 + 3] > 0)) continue;
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], positions[i * 3 + k]);
      hi[k] = Math.max(hi[k], positions[i * 3 + k]);
    }
  }
  return [lo, hi];
}

/** The centre of atoms (the mean of their positions, x, y, z each); there must be one. */
export function centreOf(positions: ArrayLike<number>): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0];
  const atoms = Math.floor(positions.length / 3);
  for (let i = 0; i < atoms; i++) for (let k = 0; k < 3; k++) sum[k] += positions[i * 3 + k];
  return [sum[0] / atoms, sum[1] / atoms, sum[2] / atoms];
}
