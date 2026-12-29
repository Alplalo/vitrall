// The molecules of a trajectory in one cell:
//
//   wrap [on | off]
//
// `wrap on` brings the molecules of every frame shown, the one shown now included, back into one cell around the protein,
// each whole (core/wrap.ts), and answers 'wrap · on · M molecules'; `wrap off` draws them as read again and answers
// 'wrap · off'; `wrap` alone answers the same, on or off. The files never change. The largest chain is kept, in every
// frame, at its image nearest to where it is in frame 1 as read, whatever the frame shown when it was given: it does not
// jump along the run, and a session gives the same picture.
// Refused at the word: without a trajectory ('wrap needs a trajectory open'; the steps of an optimization are none, as
// for `align`); for a frame without a cell ('no periodic box here'), but for `wrap off`, which needs none (the lines of a
// copy made on a run without cells say it), and for the `wrap on` of a session being opened, on a run with cells: it comes
// before the session's `frame N`, and the frame shown until then may have none; and, when it would change, while an
// alignment or a centring is in force, whose reference is of the frames as they were. A frame is wrapped first and then
// fitted. No rule is added, and no undo step. No DOM here.
import { formatCount } from "../core/format.ts";
import type { Scene } from "../core/scene.ts";
import { type Cell, homeOf, isPeriodic, type Molecules, moleculesOf, type Point, wrapped, type Wrapped }
  from "../core/wrap.ts";
import { NO_BOX } from "./box_commands.ts";
import type { Commands } from "./commands.ts";
import { CommandError } from "./grammar.ts";

/** The trajectory open, as the wrap command sees it. */
export interface WrappedTrajectory {
  /** Its own scene, which tells it from another opened since. */
  readonly scene: Scene;
  /** The cell of the frame shown, null when it has none. */
  readonly cell: Cell | null;
  /** Frame 1's positions as read; null when the trajectory has no cells. */
  readonly first: Float32Array | null;
}

/** What the wrap command needs of the view. */
export interface WrapHost {
  /** The trajectory open, or null. */
  trajectory(): WrappedTrajectory | null;
  /** Whether an alignment or a centring is in force. */
  fitted(): boolean;
  /** Draw the frame shown again, wrapped or not as it now is. */
  redraw(): void;
}

/** A frame, as read, with its own cell, wrapped; null when it has no cell. */
export type Wrapping = (positions: Float32Array, cell: Cell | null) => Wrapped | null;

/** What `registerWrapCommands` returns. */
export interface WrapLines {
  /** How each frame of the trajectory open is wrapped, as it is now; null while off. */
  wrapping(): Wrapping | null;
  /** Turn it off, drawing nothing (another scene opens, the trajectory closes). */
  stop(): void;
  /** The wrapping now, its molecules and where the largest chain is kept: what is returned puts it back, on the
   * trajectory it is of, open again; nothing is drawn. */
  keep(): () => void;
  /** `wrap on` while it is on, else none: a session's line, before the fit and the frame. */
  sessionLines(): string[];
  /** `wrap on` or `wrap off`, as it is: a copy's line, after `align off`. */
  contextLine(): string;
}

/** The refusal of a change while an alignment or a centring is in force. */
export const FIT_FIRST = "wrap comes before align and center: 'align off' first";

/** Register `wrap [on|off]`; returns how the view wraps each frame. */
export function registerWrapCommands(commands: Commands, host: WrapHost): WrapLines {
  let held: { scene: Scene; molecules: Molecules; home: Point | null } | null = null;
  /** What is in force on the trajectory open. */
  const inForce = () => (held && host.trajectory()?.scene === held.scene ? held : null);

  commands.register<{ at: number; kind: "query" | "on" | "off" }>({
    name: "wrap",
    usage: "wrap [on|off]",
    summary: "Brings the molecules of every trajectory frame shown back into one periodic cell around the protein, each "
      + "whole, draws them as read again, or says whether they are.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) throw new Error(`'${line}' is not a 'wrap' command`);
      const end = word.index + word[0].length, rest = line.slice(end), text = rest.trim().toLowerCase();
      if (!text) return { at: word.index, kind: "query" };
      if (text === "on" || text === "off") return { at: word.index, kind: text };
      throw new CommandError("'wrap' takes on or off", end + (rest.length - rest.trimStart().length));
    },
    run: ({ at, kind }) => {
      const t = host.trajectory();
      if (!t) throw new CommandError("wrap needs a trajectory open", at);
      // A session's line (its origin, which CommandOrigin does not list): its frame is yet to be shown.
      const replayed = kind === "on" && t.first !== null && (commands.last?.origin as string | undefined) === "session";
      if (kind !== "off" && !replayed && !isPeriodic(t.cell)) throw new CommandError(NO_BOX, at);
      if (kind !== "query" && (kind === "on") !== (inForce() !== null)) {
        if (host.fitted()) throw new CommandError(FIT_FIRST, at);
        if (kind === "off") held = null;
        else {
          const molecules = moleculesOf(t.scene);
          held = { scene: t.scene, molecules, home: t.first && homeOf(t.first, molecules) };
        }
        host.redraw();
      }
      const now = inForce();
      return now ? `wrap · on · ${formatCount(now.molecules.count)} molecules` : "wrap · off";
    },
  });

  return {
    wrapping: () => {
      const now = inForce();
      return now && ((positions, cell) => wrapped(positions, cell, now.molecules, now.home));
    },
    stop: () => { held = null; },
    keep: () => {
      const kept = held;
      return () => { held = kept; };
    },
    sessionLines: () => (inForce() ? ["wrap on"] : []),
    contextLine: () => (inForce() ? "wrap on" : "wrap off"),
  };
}
