// The command registry: every command is registered by name, and a line of text runs the one its first word names.
// No DOM and no GPU here: commands act on the view through what they were given when registered.
//
// A line waits while the frame shown is without its water (core/parts.ts), which it could read: it answers WAITING, its
// answer to come, and is run once the water is there, on the very frame it was dispatched at; the lines dispatched after it
// wait too, and are run in their order. Only the commands of READS_NONE run at once. Without water to wait for, a line runs
// as it is dispatched. What waits is of the trajectory it began to wait on: once that is closed it fails, never run on
// what comes after.
import { CommandError } from "./grammar.ts";

/** Where a line came from: recorded, and given to the dispatch listeners (the console echoes the panel's, the keys'
 * and focus's: `focus` is a line that `focus SEL` dispatched). */
export type CommandOrigin = "console" | "panel" | "key" | "check" | "remote" | "focus";

/** The commands that read no position, which run whatever the frame shown is without: those of the playback, help and those
 * of the look. One that is not here waits. */
export const READS_NONE: ReadonlySet<string> = new Set([
  "play", "pause", "step", "frame", "help", "look", "background", "outline", "shadows", "plate", "marks", "ui"]);

/** What a line that waits answers meanwhile. */
export const WAITING = "waiting for the water of the frame shown…";

/** A command: its name (the line's first word, in any case), its usage, its summary, how it reads a line and what it
 * does. */
export interface CommandSpec<A> {
  name: string;
  usage: string;
  /** One sentence saying what the command does, e.g. 'Saves the view as a PNG through the server, in results/.'. */
  summary: string;
  /** The command's arguments, from the whole line; throws a CommandError placed in the line if it is not one. */
  parse(line: string): A;
  /** Do it, and return the response (or a first response with the final one to come); throws a CommandError if it
   * cannot. */
  run(args: A): string | LaterAnswer;
}

/** A first response, given at once, and the final answer, to come (png answers 'saving…', then where it saved). */
export interface LaterAnswer {
  text: string;
  later: Promise<CommandResult>;
}

/**
 * What a dispatched line came to: its response, or what is wrong and the position in the line it names. A response
 * may carry `later`, the final answer to come (png's, or that of a line that waits: WAITING); but for a line that waits,
 * it has run when dispatch returns.
 */
export type CommandResult = { ok: true; text: string; later?: Promise<CommandResult> }
  | { ok: false; position: number; message: string };

/** The last line run, and where it came from. */
export interface Dispatched {
  line: string;
  origin: CommandOrigin;
}

/** Told of each line dispatched, once it has run: the line, its origin and its result (null for a blank line). */
export type DispatchListener = (line: string, origin: CommandOrigin, result: CommandResult | null) => void;

interface Entry {
  name: string;
  usage: string;
  summary: string;
  /** Parse the line and run it. */
  invoke(line: string): string | LaterAnswer;
}

/** Why what waited for the water of the frame shown was not run: it did not come. */
export class NoWater extends Error {
  constructor(cause: unknown) {
    super(`the water of the frame shown did not come: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** What waits for its turn: run in it, or told why it is not. It is of the trajectory shown as it began to wait. */
interface Turn {
  readonly on: unknown;
  readonly asked: unknown;
  run(): void;
  fail(e: NoWater): void;
}

/** What a line answers while it waits, `ran` being what it comes to once run: its final answer to come, or why it was not
 * run. */
export function waitingAnswer(ran: Promise<CommandResult | null>): CommandResult {
  const later = ran.then((result): CommandResult | Promise<CommandResult> => {
    if (result === null) return { ok: true, text: "" };
    return result.ok && result.later ? result.later : result;
  }, (e: unknown): CommandResult => {
    if (!(e instanceof NoWater)) throw e;
    return { ok: false, position: 0, message: e.message };
  });
  return { ok: true, text: WAITING, later };
}

export class Commands {
  readonly #entries = new Map<string, Entry>();
  #last: Dispatched | null = null;
  /** The origin of the line running now; null while none runs. */
  #origin: CommandOrigin | null = null;
  readonly #listeners = new Set<DispatchListener>();
  /** Holds the frame shown until it has its water (Playback.hold); null when it has it. */
  #hold: () => Promise<void> | null = () => null;
  /** The trajectory shown now, by which one is told from another. */
  #shown: () => unknown = () => null;
  /** The frame asked for now, and what it was as the line now run in its turn began to wait. */
  #frame: () => unknown = () => undefined;
  #asked: unknown = undefined;
  /** What waits, in order, the first being waited for or run. */
  readonly #turns: Turn[] = [];
  /** How many lines are running now, one inside another (`focus`'s inside it): none of those within waits. */
  #running = 0;

  /** Register a command; its name must not be taken already (in any case). */
  register<A>(spec: CommandSpec<A>): void {
    const key = spec.name.toLowerCase();
    if (this.#entries.has(key)) throw new Error(`the command '${spec.name}' is already registered`);
    this.#entries.set(key, { name: spec.name, usage: spec.usage, summary: spec.summary,
      invoke: (line) => spec.run(spec.parse(line)) });
  }

  /** The names registered, in the order they were registered. */
  names(): string[] {
    return Array.from(this.#entries.values(), (entry) => entry.name);
  }

  /** Every command's usage, in the order they were registered. */
  usages(): string[] {
    return Array.from(this.#entries.values(), (entry) => entry.usage);
  }

  /** The named command's usage, then on a second line its summary; null for a name not registered (in any case). */
  describe(name: string): string | null {
    const entry = this.#entries.get(name.toLowerCase());
    return entry ? `${entry.usage}\n${entry.summary}` : null;
  }

  /** The last line run and its origin, or null before any. */
  get last(): Dispatched | null {
    return this.#last;
  }

  /** Whether the line running now is one of a session being opened. */
  get replaying(): boolean {
    return (this.#origin as string | null) === "session";
  }

  /**
   * Tell `listener` of every line dispatched from now on, once it has run, with its origin and its result (a line
   * whose command throws an error other than a CommandError is not told of; one whose water did not come is, with that);
   * returns its unsubscribe.
   */
  onDispatch(listener: DispatchListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** From now on lines wait for what `hold` gives: the frame shown held until it has its water, or null when it has it.
   * `shown` is the trajectory shown (null: none): what waits on one is never run on another. `frame` is the frame asked for,
   * which `asked` gives. */
  waitFor(hold: () => Promise<void> | null, shown: () => unknown, frame: () => unknown = () => undefined): void {
    this.#hold = hold;
    this.#shown = shown;
    this.#frame = frame;
  }

  /** The frame asked for as the line running was dispatched, when it waited since (`frame` lines do not, and may have asked
   * for another meanwhile); undefined for a line that did not wait. */
  get asked(): unknown {
    return this.#asked;
  }

  /**
   * Run a line: null for a blank line; else the command's response, or a CommandError's message and position (an
   * unknown first word is one, at its start). Any other error propagates. The listeners are told, in the order they
   * subscribed, before it returns. A line that waits answers WAITING, and all that happens in its turn.
   */
  dispatch(line: string, origin: CommandOrigin): CommandResult | null {
    // In its turn, through this.dispatch: what wraps it (the history) sees the line run.
    const ran = this.turnOf(line, () => this.dispatch(line, origin));
    if (ran) {
      const answer = waitingAnswer(ran);
      ran.catch((e: unknown) => {
        if (e instanceof NoWater) this.#tell(line, origin, { ok: false, position: 0, message: e.message });
      });
      return answer;
    }
    this.#last = { line, origin };
    this.#running++;
    const outer = this.#origin;
    this.#origin = origin;
    try {
      const result = this.#run(line);
      this.#tell(line, origin, result);
      return result;
    } finally {
      this.#origin = outer;
      this.#running--;
    }
  }

  /** Run what a line does in its turn: null, `run` not called, when the line does not wait. */
  turnOf<T>(line: string, run: () => T): Promise<T> | null {
    const word = /\S+/.exec(line)?.[0].toLowerCase();
    return word === undefined || READS_NONE.has(word) ? null : this.inTurn(run);
  }

  /**
   * Run what reads the positions shown in its turn: once the frame shown has its water, after what waits already. What it
   * comes to; rejects with a NoWater, `run` not called, when that water does not come, or the trajectory was closed
   * meanwhile. Null, `run` not called, when there is nothing to wait for.
   */
  inTurn<T>(run: () => T): Promise<T> | null {
    if (this.#running > 0) return null; // within a line that is running, whose frame has its water
    const first = this.#turns.length === 0, water = first ? this.#hold() : null;
    if (first && !water) return null;
    return new Promise<T>((resolve, reject) => {
      this.#turns.push({ on: this.#shown(), asked: this.#frame(), fail: reject, run: () => {
        try {
          resolve(run());
        } catch (e) {
          reject(e);
        }
      } });
      if (water) void this.#goThrough(water);
    });
  }

  /** Go through what waits, in order, until nothing does: no frame is drawn from when the water comes until then. After a
   * failure the next asks for it again; but once their trajectory is closed all fail, and none asks for another's. */
  async #goThrough(coming: Promise<void>): Promise<void> {
    let water: Promise<void> | null = coming;
    while (this.#turns.length > 0) {
      const [turn] = this.#turns, here = () => turn.on === this.#shown();
      let failed: NoWater | null = null;
      try {
        for (; here() && (water ??= this.#hold()); water = null) await water;
      } catch (e) {
        failed = new NoWater(e);
      }
      water = null;
      if (!here()) failed = new NoWater("the trajectory was closed");
      this.#running++;
      this.#asked = turn.asked;
      if (failed) turn.fail(failed);
      else turn.run();
      this.#asked = undefined;
      this.#running--;
      if (failed) await null; // the listeners are told of it before the next is run
      this.#turns.shift();
    }
  }

  #tell(line: string, origin: CommandOrigin, result: CommandResult | null): void {
    for (const listener of [...this.#listeners]) listener(line, origin, result);
  }

  /** The line's result, as dispatch returns it. */
  #run(line: string): CommandResult | null {
    const match = /\S+/.exec(line);
    if (!match) return null;
    const entry = this.#entries.get(match[0].toLowerCase());
    if (!entry) return { ok: false, position: match.index, message: `unknown command '${match[0]}': \`help\` lists them` };
    try {
      const answer = entry.invoke(line);
      if (typeof answer === "string") return { ok: true, text: answer };
      return { ok: true, text: answer.text, later: answer.later };
    } catch (e) {
      if (!(e instanceof CommandError)) throw e;
      return { ok: false, position: e.position, message: e.message };
    }
  }
}

/**
 * Register `help [NAME]`, after every other command so that it lists itself: alone, every command's usage, one per
 * line, in the order they were registered; with a name (the rest of the line, in any case), its usage then on a second
 * line its summary; with the name of one of the `topics` (in lower case, none a command's: help_topics.ts), its text; a
 * name not registered is refused, at it.
 */
export function registerHelpCommand(commands: Commands, topics: Readonly<Record<string, () => string>> = {}): void {
  commands.register<{ name: string; position: number } | null>({
    name: "help",
    usage: "help [NAME]",
    summary: "Lists every command's usage, or gives the named command's usage and what it does.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) return null;
      const after = word.index + word[0].length;
      const name = line.slice(after).trim();
      if (name === "") return null;
      return { name, position: after + line.slice(after).search(/\S/) };
    },
    run: (args) => {
      if (args === null) return commands.usages().join("\n");
      const topic = args.name.toLowerCase();
      if (Object.hasOwn(topics, topic)) return topics[topic]();
      const described = commands.describe(args.name);
      if (described === null) throw new CommandError(`unknown command '${args.name}'`, args.position);
      return described;
    },
  });
}
