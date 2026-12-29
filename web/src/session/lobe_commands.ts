// How an orbital's lobes are drawn (core/lobes.ts's LobeLook):
//
//   lobes                                   changes nothing
//   lobes color POSITIVE NEGATIVE           a colour for each sign: a name `color` takes, in any case, or #rrggbb
//   lobes color occupied POSITIVE NEGATIVE  the same, of the occupied orbitals alone
//   lobes color empty POSITIVE NEGATIVE     the same, of the empty ones alone
//   lobes color default                     the colours the view starts with, a pair for each kind
//   lobes opacity N                         a whole percent from 10 to 100 (100 solid)
//   lobes label on | off                    names the orbital, with its electrons, under the molecule, in figures too
//
// Each answers the look that holds then, 'lobes · occupied #e36b4f #4f87e3, empty #e0a030 #2a9d8f · solid', or, while
// both kinds have the same colours, 'lobes · #8a5cd6 #3fa7a0 · solid'; or '… · opacity 65%', ending in ' · label' while
// the name is on. Each leaves the rest of the look as it is. A word a line cannot take is refused at it, a missing one
// at the line's end, and nothing changes; so is every line without an orbital scene. One that gives another look is an
// undo step, and a session keeps what differs from the look the view starts with (lobeLines). No DOM and no GPU here.
import { LOBE_LOOK, type LobeKind, type LobeLook, type LobePair, percentOf, sameLook, samePair } from "../core/lobes.ts";
import type { Commands } from "./commands.ts";
import { CommandError, CONSOLE_COLOURS } from "./grammar.ts";
import type { HistoryPart } from "./history.ts";

/** What the command needs of the view. */
export interface LobeHost {
  /** Whether an orbital scene is shown. */
  shown(): boolean;
  /** Whether the scene installed has orbitals: the look is then undo's and the sessions', whose other lines are of that
   * scene too. While one is being installed, `shown` still tells of the scene before. */
  installed(): boolean;
  /** The look held. */
  readonly look: LobeLook;
  /** Hold this look, and draw the lobes in it. */
  choose(look: LobeLook): void;
}

/** The percents `lobes opacity` takes: from OPACITY_MIN to OPACITY_MAX, both included. */
export const OPACITY_MIN = 10;
export const OPACITY_MAX = 100;

const TAKES = "'lobes' takes color [occupied | empty] POSITIVE NEGATIVE, color default, opacity N, label on or label off";
const PERCENT = `'lobes opacity' takes a whole number from ${OPACITY_MIN} to ${OPACITY_MAX}`;

interface Word {
  text: string;
  position: number;
}

/** The colour a word names, as #rrggbb in lower case. */
function colorOf({ text, position }: Word): string {
  const name = text.toLowerCase();
  if (Object.hasOwn(CONSOLE_COLOURS, name)) return CONSOLE_COLOURS[name];
  if (/^#[0-9a-f]{6}$/.test(name)) return name;
  throw new CommandError(`unknown colour '${text}': a colour name or #rrggbb`, position);
}

/** The change a line asks for, null for `lobes` alone; throws a CommandError placed in the line if it is not one. */
export function parseLobes(line: string): Partial<LobeLook> | null {
  const [, what, ...values] = Array.from(line.matchAll(/\S+/g), (m): Word => ({ text: m[0], position: m.index }));
  if (!what) return null;
  /** The words after the first, `count` of them. */
  const exactly = (count: number, message: string) => {
    if (values.length < count) throw new CommandError(message, line.length);
    if (values.length > count) throw new CommandError(message, values[count].position);
  };
  switch (what.text.toLowerCase()) {
    case "color": {
      const word = values[0]?.text.toLowerCase();
      if (word === "default") {
        exactly(1, TAKES);
        return { occupied: LOBE_LOOK.occupied, empty: LOBE_LOOK.empty };
      }
      const from = word === "occupied" || word === "empty" ? 1 : 0; // where the colours start
      const [positive, negative] = values.slice(from, from + 2).map(colorOf);
      exactly(from + 2, TAKES);
      const pair: LobePair = { positive, negative };
      if (word === "occupied") return { occupied: pair };
      if (word === "empty") return { empty: pair };
      return { occupied: pair, empty: pair };
    }
    case "opacity": {
      const [value] = values;
      const percent = value && /^\d+$/.test(value.text) ? Number(value.text) : NaN;
      if (value && !(percent >= OPACITY_MIN && percent <= OPACITY_MAX)) throw new CommandError(PERCENT, value.position);
      exactly(1, PERCENT);
      return { opacity: percent / 100 };
    }
    case "label": {
      const word = values[0]?.text.toLowerCase();
      if (values[0] && word !== "on" && word !== "off") throw new CommandError(TAKES, values[0].position);
      exactly(1, TAKES);
      return { label: word === "on" };
    }
  }
  throw new CommandError(TAKES, what.position);
}

/** What `lobes` answers of a look. */
export function lobesText({ occupied, empty, opacity, label }: LobeLook): string {
  const said = ({ positive, negative }: LobePair) => `${positive} ${negative}`;
  const colors = samePair(occupied, empty) ? said(occupied) : `occupied ${said(occupied)}, empty ${said(empty)}`;
  return `lobes · ${colors} · ${opacity < 1 ? `opacity ${percentOf(opacity)}%` : "solid"}${label ? " · label" : ""}`;
}

/** The lines that give this look from the one the view starts with, in a session: none for that one. */
export function lobeLines(look: LobeLook): string[] {
  const colors = (["occupied", "empty"] satisfies LobeKind[]).filter((kind) => !samePair(look[kind], LOBE_LOOK[kind]))
    .map((kind) => `lobes color ${kind} ${look[kind].positive} ${look[kind].negative}`);
  return [...colors, ...(look.opacity === LOBE_LOOK.opacity ? [] : [`lobes opacity ${percentOf(look.opacity)}`]),
    ...(look.label === LOBE_LOOK.label ? [] : [`lobes label ${look.label ? "on" : "off"}`])];
}

/** The look as undo and the sessions have it: undo's part, null (and not put) with no orbital scene installed. */
export interface LobesHeld extends HistoryPart<LobeLook | null> {
  /** Give back the look the view starts with, whatever scene is shown. */
  reset(): void;
  /** lobeLines of the look held; none with no orbital scene installed. */
  sessionLines(): string[];
}

/** Register `lobes`, acting on the view through the host; returns the look held. */
export function registerLobeCommands(commands: Commands, host: LobeHost): LobesHeld {
  commands.register<Partial<LobeLook> | null>({
    name: "lobes",
    usage: "lobes [color [occupied|empty] POSITIVE NEGATIVE | color default | opacity N | label on|off]",
    summary: "Says how the orbitals' lobes are drawn, or gives them a colour for each sign, those of the occupied orbitals "
      + "or of the empty ones alone when it says so, or an opacity N from "
      + `${OPACITY_MIN} to ${OPACITY_MAX}, ${OPACITY_MAX} being solid; label on names the orbital, with its electrons, `
      + "under the molecule.",
    parse: parseLobes,
    run: (change) => {
      if (!host.shown()) throw new CommandError("no orbital is shown", 0);
      const next = { ...host.look, ...change };
      if (!sameLook(next, host.look)) host.choose(next);
      return lobesText(host.look);
    },
  });
  return {
    now: () => (host.installed() ? host.look : null),
    put: (look) => { if (look && host.installed()) host.choose(look); },
    reset: () => { if (!sameLook(host.look, LOBE_LOOK)) host.choose(LOBE_LOOK); },
    sessionLines: () => (host.installed() ? lobeLines(host.look) : []),
  };
}
