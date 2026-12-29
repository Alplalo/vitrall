// How an `interactions` line is read (interaction_commands.ts runs it): `interactions SEL`, `off`, and `partners`,
// `distances` or `possible`, each `on|off`. Pure.
import { parseSelection, SelectionError } from "../core/select.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";

/** What a line turns on or off: where its word starts, and the partners, the distances or the possible ones, on or not. */
export type SwitchArgs = { word: number; off: false; partners: boolean } | { word: number; off: false; distances: boolean }
  | { word: number; off: false; possible: boolean };

/** What an interactions line asks: where its word starts, and its selection, `off`, or a switch on or off. */
export type InteractionArgs = { word: number; off: true } | SwitchArgs
  | { word: number; off: false; selection: CommandSelection };

/** Read 'interactions SEL', 'interactions off' or 'interactions partners|distances|possible on|off': a CommandError at the
 * word without a selection, after a switch's word without on or off, or in the selection if it does not parse. */
export function parseInteractions(line: string): InteractionArgs {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not an 'interactions' command`);
  const end = word.index + word[0].length;
  const rest = line.slice(end);
  const text = rest.trim();
  if (!text) throw new CommandError("'interactions' needs a selection", word.index);
  const position = end + (rest.length - rest.trimStart().length);
  if (text.toLowerCase() === "off") return { word: word.index, off: true };
  const turned = /^(partners|distances|possible)(?=\s|$)(?:\s+(\S+))?\s*(.*)$/i.exec(text);
  if (turned) {
    const name = turned[1].toLowerCase(), value = turned[2]?.toLowerCase(), on = value === "on";
    if ((!on && value !== "off") || turned[3] !== "") throw new CommandError(`'interactions ${name}' needs on or off`, position);
    const at = { word: word.index, off: false } as const;
    return name === "partners" ? { ...at, partners: on } : name === "distances" ? { ...at, distances: on } : { ...at, possible: on };
  }
  if (text.toLowerCase() === "selected") {
    return { word: word.index, off: false, selection: { text, position, current: true, parsed: null } };
  }
  try {
    return { word: word.index, off: false,
      selection: { text, position, current: false, parsed: parseSelection(text) } };
  } catch (e) {
    if (e instanceof SelectionError) throw new CommandError(e.message, position + e.position);
    throw e;
  }
}
