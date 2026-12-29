// Files taken from the person, dropped on the window or chosen in it (ui/drop_zone.ts): sent to the server
// (net/api.ts postDrop), and the entries they make shown, added beside what is open, or opened when nothing they bring
// can be added. Each opening and adding is a command with the origin `panel`, so that the console shows it; the colour of
// what is added, and the camera, are the add's own (app/objects.ts). It acts on the view through a host. No DOM and no GPU here.
import type { CommandResult } from "../session/commands.ts";
import { type Entry, joinAll, planJoin } from "../session/joining.ts";

/** What taking files needs of the view. */
export interface DropsHost {
  /** The status line. */
  readonly status: { textContent: string | null };
  /** The objects open, in order, hidden ones included. */
  objects(): readonly Entry[];
  /** Send the files to the server: the entries they make; rejects with why it takes none of them. */
  post(files: readonly File[]): Promise<readonly Entry[]>;
  /** List an entry in the scene list, as the server's events do, unless it is listed already. */
  list(entry: Entry): void;
  /** Once the openings and the adds asked before have ended. */
  idle(): Promise<unknown>;
  /** How many openings were asked for so far, by anyone. */
  openings(): number;
  /** Dispatch a line as the panel: its result, and the load it started, if any. An add asks `stopped` as its turn
   * comes and before it draws: once it says true nothing is added, and its load resolves with false. */
  dispatch(line: string, stopped: () => boolean): { result: CommandResult | null; load: Promise<unknown> | null };
  /** Show an error on the status line. */
  error(e: unknown): void;
  /** 'N atoms in K objects', of what is shown. */
  summary(): string;
}

export interface Drops {
  /** Take the files, once those taken before are in; resolves once they are in, or refused. `since` is what opened()
   * was as the person gave them, when that was before now: what they opened since stays. */
  take(files: readonly File[], since?: number): Promise<void>;
  /** How many openings were asked for so far, the drops' own left out. */
  opened(): number;
  /** Where files dropped now would go, as the veil says it. */
  what(): string;
  /** Once the files taken so far are in, or refused. */
  readonly ended: Promise<void>;
}

/** Where files dropped go, given the objects open: 'Drop to open', 'Drop to add beside NAME' (the first object), or
 * 'Drop to open in place of NAME' (an orbital: nothing is added to one). */
export function dropText(objects: readonly Entry[]): string {
  const orbital = objects.find((o) => o.kind === "orbital");
  if (orbital) return `Drop to open in place of ${orbital.name}`;
  return objects.length > 0 ? `Drop to add beside ${objects[0].name}` : "Drop to open";
}

/**
 * What to do with the entries of a drop, given the objects open: added beside them, those that can be; with no object
 * open, or an orbital, or when none of them can be added, the first opens in place of what is shown, and the others
 * join it as they can.
 */
export function planDrop(objects: readonly Entry[], entries: readonly Entry[]):
  { open: Entry | null; add: Entry[]; wait: Entry[] } {
  if (entries.length === 0) return { open: null, add: [], wait: [] };
  if (objects.length > 0 && !objects.some((o) => o.kind === "orbital")) {
    const beside = planJoin(objects, entries);
    if (beside.add.length > 0) return { open: null, ...beside };
  }
  const [first, ...others] = entries;
  return { open: first, ...planJoin([first], others) };
}

/** Create the taking of files. */
export function createDrops(host: DropsHost): Drops {
  const { status } = host;

  /** Run a line and wait for the load it started: what that comes to. Rejects with the load's error, or with the text
   * of a line refused, as the panel says it. */
  const run = async (line: string, stopped: () => boolean): Promise<unknown> => {
    const { result, load } = host.dispatch(line, stopped);
    if (result && !result.ok) throw `error at ${result.position}: ${result.message}`;
    return load;
  };

  /** How many of the openings asked for were the drops' own. */
  let own = 0;
  /** How many openings were asked for so far, the drops' own left out. */
  const others = () => host.openings() - own;

  /** Show the entries: the one to open, if any, then those to add. It stops once the person opens something else. */
  const show = async (entries: readonly Entry[], stopped: () => boolean): Promise<void> => {
    let left = entries;
    let opened = false;
    let failure: { error: unknown } | null = null;
    let plan = planDrop(host.objects(), left);
    while (plan.open && !opened) {
      try {
        const asked = host.openings();
        const opening = run(`open ${plan.open.name}`, stopped);
        own += host.openings() - asked;
        await opening;
        opened = true;
      } catch (error) {
        if (stopped()) return; // the status is another scene's now
        failure = { error };
        host.error(error);
        // What was shown is still there: those left, as if they had come without it.
        left = left.slice(1);
        plan = planDrop(host.objects(), left);
      }
    }
    if (stopped()) return;
    await joinAll(plan, {
      status,
      stopped,
      add: async (name) => (await run(`add ${name}`, stopped)) !== false,
      error: host.error,
      summary: host.summary,
    }, failure);
  };

  /** Take the files, their turn come. What the person opened since they gave them (`stopped`) stays: the entries are
   * then only listed, and the status is that scene's, unless the files are refused. */
  const takeNow = async (files: readonly File[], stopped: () => boolean): Promise<void> => {
    if (!stopped()) status.textContent = `taking ${files.length === 1 ? files[0].name : `${files.length} files`}…`;
    let entries: readonly Entry[];
    try {
      entries = await host.post(files);
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : String(e);
      return;
    }
    for (const entry of entries) host.list(entry);
    await host.idle(); // what an opening in progress brings is what they stand beside
    if (!stopped()) await show(entries, stopped);
  };

  let ended: Promise<void> = Promise.resolve();
  return {
    // `since` as they are given: the drops before this one, and the upload, take their time.
    take: (files, since = others()) =>
      (ended = ended.then(() => takeNow(files, () => others() !== since)).catch(host.error)),
    opened: others,
    what: () => dropText(host.objects()),
    get ended() { return ended; },
  };
}
