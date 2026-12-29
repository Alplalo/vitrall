// PDB codes that no scene listed has, asked for in this window (`open CODE`, `add CODE`): the server downloads the entry
// and lists it in every window (its 'library' event), and this one alone shows it, by the answer of its own request.
// What was asked for may no longer be wanted once the entry comes: one to add is added to the scene its line was run on
// and to no other, and one to open is opened unless another scene was asked for since, until it is installed; the status
// line then says the entry is here, and the line that shows it, and the line that asked fails with those words (TooLate).
// It acts on the view through a host. No DOM and no GPU here.
import type { Entry } from "../session/joining.ts";
import { Superseded } from "../session/scene_commands.ts";

/** What showing the entries downloaded needs of the view. */
export interface DownloadsHost {
  /** The status line. */
  readonly status: { textContent: string | null };
  /** Have the server download the entry of that code: its name and kind; rejects with why it does not. */
  post(code: string): Promise<Entry>;
  /** List an entry in the scene list, as the server's events do, unless it is listed already. */
  list(entry: Entry): void;
  /** The key of the scene shown (Opening.shown); null with nothing open. */
  shown(): string | null;
  /** Whether nothing is open, nor being opened: `add` is then `open`. */
  empty(): boolean;
  /** Once the openings and the adds asked before have ended. */
  idle(): Promise<unknown>;
  /** How many openings were asked for so far, by anyone, those of codes still to come among them (`ask`). */
  openings(): number;
  /** The scene of that code, still to come, is asked for: one more of `openings`, which overtakes those asked before it
   * (Opening.overtake), as opening a scene listed does. */
  ask(code: string): void;
  /** Open the scene listed of that name; rejects with Superseded once overtaken. */
  open(name: string): Promise<unknown>;
  /** Add the scene listed of that name beside what is shown: `stopped` is asked as its turn comes, and before it is
   * installed; once it says true nothing is added, and it resolves with false. */
  add(name: string, stopped: () => boolean): Promise<boolean>;
}

/** What a line fails with when its entry came too late to be shown as it asked: the words the status line has already. */
export class TooLate extends Error {}

export interface Downloads {
  /** Download the entry, then open it, unless another scene was asked for since, another code among them; resolves once
   * it is open; rejects when it is refused, when its opening fails, and with TooLate when it is not to be opened. */
  open(code: string): Promise<void>;
  /** Download the entry, then add it to the scene shown now; in an empty window, `open`. Resolves once it is added;
   * rejects when it is refused, when it cannot be added, and with TooLate when it is not to be. */
  add(code: string): Promise<void>;
}

/** Create the showing of the entries downloaded. */
export function createDownloads(host: DownloadsHost): Downloads {
  /** The entry of that code, once the server has it: its name, listed here too. */
  const come = async (code: string): Promise<string> => {
    const entry = await host.post(code);
    host.list(entry);
    return entry.name;
  };

  /** Say on the status line why the entry is not shown: the error its line fails with. */
  const tooLate = (why: string): TooLate => {
    host.status.textContent = why;
    return new TooLate(why);
  };

  const open = async (code: string): Promise<void> => {
    host.ask(code);
    const since = host.openings();
    const name = await come(code);
    const overtaken = () =>
      tooLate(`${name} is here, but another scene was asked for meanwhile: open ${name} shows it`);
    if (host.openings() !== since) throw overtaken();
    try {
      await host.open(name);
    } catch (e) {
      throw e instanceof Superseded ? overtaken() : e;
    }
  };

  const add = async (code: string): Promise<void> => {
    if (host.empty()) return open(code);
    const coming = come(code);
    coming.catch(() => undefined); // told below, once the scene it is for is known
    let shown = host.shown();
    if (shown === null) { // the first scene is on its way: it is the one the line is run on
      await host.idle();
      shown = host.shown();
    }
    const name = await coming;
    if (!await host.add(name, () => host.shown() !== shown)) {
      throw tooLate(`${name} is here, but the scene it was for is no longer shown: add ${name} puts it in this one`);
    }
  };

  return { open, add };
}
