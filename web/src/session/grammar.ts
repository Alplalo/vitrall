// The console's commands: a typed line that does what the panel's 'Select' section does.
//
//   show [cartoon,] SEL · show only SEL · hide [cartoon,] SEL · select SEL · zoom [SEL] ·
//   color COLOUR|SCHEME|default, SEL[, PART] · draw REPRESENTATION, SEL · opacity N[, SEL[, PART]] · remove N · reset
//
// color's value is a scheme when it names one (schemeNamed: element, category, chain, ss, rainbow, or its name in the
// panel's menu, `molecule type`, in any case), `default` for the colours there are with no colour rule, else a colour
// name (CONSOLE_COLOURS, in any case) or #rrggbb; no scheme name is a colour name. Its PART (atoms,
// cartoon or surface, in any case: the text after a second comma, trimmed) colours that part alone; without one, all
// three. Its selection is the text between the first comma and the second (a selection never holds a comma). A part
// that is not one is refused at it, an empty one at the line's end, and a selection that is a part's word with no
// second comma (`color red, cartoon`) at the word.
// SEL is a selection. `show cartoon, SEL` and `hide cartoon, SEL` set the ribbon layer of SEL's atoms, on or off;
// `show cartoon` and `hide cartoon` alone, of every atom (`all`). Only a line whose selection starts with the word
// `cartoon` (in any case) followed by a comma or the line's end is one; any other is show or hide on its selection.
// `show only SEL` (`only` in any case, then a space) shows SEL's atoms and hides every other; alone it is refused, at the
// line's end. The word `selected` alone (in any case) names the current selection as it was saved; inside a longer
// selection it is a term of it, evaluated with the saved selection's mask.
// `opacity N[, SEL[, PART]]`: N a whole percent from 1 to 100 (100 opaque), SEL and PART as color reads them (SEL
// absent: all; PART absent: the atoms, the ribbon and the surface). Refused at N: 0 ("0% draws nothing: `hide SEL`
// hides"), and above 100 or not a whole number ("opacity is a percent from 1 to 100"); at PART: one that is not a part,
// as color refuses it.
import { COLOR_MODES, COLOR_PARTS, type ColorMode, type ColorPart, type Representation, REPRESENTATIONS,
  type RuleSetting, schemeNamed } from "../core/style.ts";
import { parseSelection, type Selection, SelectionError } from "../core/select.ts";

/** A line that is not a command: what is wrong, and the character position in the line it names. */
export class CommandError extends Error {
  position: number;

  constructor(message: string, position: number) {
    super(message);
    this.name = "CommandError";
    this.position = position;
  }
}

/**
 * A command's selection: its text (trimmed), where it starts in the line, and the selection it parses to; or, for the
 * word `selected` alone, the current selection as saved, not parsed. A longer selection may hold `selected` as a term.
 */
export interface CommandSelection {
  text: string;
  position: number;
  /** The text is the word `selected` alone, in any case: it names the current selection as saved. */
  current: boolean;
  /** The selection the text parses to; null exactly when current. */
  parsed: Selection | null;
}

export type Command =
  | { kind: "show" | "hide" | "select"; selection: CommandSelection }
  /** show cartoon and hide cartoon: the ribbon layer of the selection's atoms, on or off. */
  | { kind: "show" | "hide"; cartoon: true; selection: CommandSelection }
  /** show only SEL: every other atom hidden, the selection's shown. */
  | { kind: "show"; only: true; selection: CommandSelection }
  | { kind: "zoom"; selection: CommandSelection | null }
  /** color COLOUR, SEL[, PART]: with a part, that part alone (absent: all three). */
  | { kind: "color"; value: [number, number, number]; part?: ColorPart; selection: CommandSelection }
  /** color SCHEME|default, SEL[, PART]: the selection's atoms coloured as the scheme colours them, or as with no rule. */
  | { kind: "color"; scheme: true; value: ColorMode | "default"; part?: ColorPart; selection: CommandSelection }
  | { kind: "draw"; value: Representation; selection: CommandSelection }
  /** opacity N[, SEL[, PART]]: value N / 100; with a part, that part alone (absent: all three). */
  | { kind: "opacity"; value: number; part?: ColorPart; selection: CommandSelection }
  | { kind: "remove"; n: number; position: number }
  | { kind: "reset" };

/** The setting an opacity line adds: its value, with its part when it names one (absent when it does not). */
export function opacitySetting(command: Command & { kind: "opacity" }): RuleSetting {
  return command.part === undefined ? { kind: "opacity", value: command.value }
    : { kind: "opacity", value: command.value, part: command.part };
}

/** The console's twelve first colours (Vitrall's own values). */
export const COLOR_NAMES: Record<string, string> = {
  red: "#e0473c", orange: "#f0962c", yellow: "#e8c23c", green: "#5bb85d", cyan: "#3fbfcf", blue: "#3366ff",
  purple: "#8a5cd6", magenta: "#d14fa8", pink: "#f29bb8", white: "#f4f2ec", grey: "#9a9ea6", black: "#26282c",
};

/**
 * Every colour name `color` accepts (in any case): COLOR_NAMES, teal (the selection bar's swatch, core/swatches.ts) and
 * gray, grey's other spelling.
 */
export const CONSOLE_COLOURS: Readonly<Record<string, string>> = {
  ...COLOR_NAMES, teal: "#3fa7a0", gray: COLOR_NAMES.grey,
};

/** What `color` takes, as its refusal and `help color` list it. */
export const COLOURS_TAKEN = `a colour name (${Object.keys(CONSOLE_COLOURS).join(", ")}), #rrggbb, a scheme (${
  COLOR_MODES.slice(0, -1).join(", ")} or ${COLOR_MODES[COLOR_MODES.length - 1]}) or default`;

const WORDS = ["show", "hide", "select", "zoom", "color", "draw", "opacity", "remove", "reset"];

/** The parts named in a refusal. */
const PARTS = "atoms, cartoon or surface";

/**
 * SEL[, PART] of a color or opacity line, from just after the comma at `comma`: the selection up to a second comma,
 * the part after it (null without one), a part that is not one refused at it, an empty one at the line's end, and a
 * selection that is a part's word with no second comma (`color red, cartoon`) at the word, `usage` the line it needs.
 */
function selectionAndPart(text: string, comma: number, word: string, usage: string):
  { selection: { text: string; position: number }; part: ColorPart | null; position: number } {
  const second = text.indexOf(",", comma + 1);
  const selection = trimmed(text, comma + 1, second < 0 ? text.length : second);
  if (second < 0) {
    const bare = selection.text.toLowerCase();
    if ((COLOR_PARTS as readonly string[]).includes(bare)) {
      throw new CommandError(`'${word}' needs a selection before the part '${selection.text}': ${usage}, ${bare}`,
        selection.position);
    }
    return { selection, part: null, position: text.length };
  }
  const named = trimmed(text, second + 1);
  if (!named.text) throw new CommandError(`'${word}' needs a part after the comma: ${PARTS}`, text.length);
  const lower = named.text.toLowerCase();
  if (!(COLOR_PARTS as readonly string[]).includes(lower)) {
    throw new CommandError(`'${named.text}' is not a part: ${PARTS}`, named.position);
  }
  return { selection, part: lower as ColorPart, position: named.position };
}

/** Read `opacity N[, SEL[, PART]]` from just after the word (at `end`). */
function parseOpacity(text: string, end: number): Command {
  const comma = text.indexOf(",", end);
  const value = trimmed(text, end, comma < 0 ? text.length : comma);
  if (!value.text) throw new CommandError("'opacity' needs a percent: opacity N[, SEL[, PART]]", value.position);
  if (/^\d+$/.test(value.text) && Number(value.text) === 0) {
    throw new CommandError("0% draws nothing: `hide SEL` hides", value.position);
  }
  if (!/^\d+$/.test(value.text) || Number(value.text) > 100) {
    throw new CommandError("opacity is a percent from 1 to 100", value.position);
  }
  const percent = Number(value.text);
  if (comma < 0) {
    return { kind: "opacity", value: percent / 100, selection: selectionOf({ text: "all", position: text.length }) };
  }
  const { selection, part } = selectionAndPart(text, comma, "opacity", "opacity N, SEL");
  const withPart = part === null ? {} : { part };
  return { kind: "opacity", value: percent / 100, ...withPart, selection: selectionOf(selection) };
}
const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

/** The part of text from `from` to `to`, trimmed, and where it starts (`to` when it is empty). */
export function trimmed(text: string, from: number, to = text.length): { text: string; position: number } {
  const part = text.slice(from, to);
  const lead = part.length - part.trimStart().length;
  const value = part.trim();
  return { text: value, position: value ? from + lead : to };
}

/** The selection at `at` (its text trimmed): `selected` alone, or parsed (its errors placed in the line). */
export function selectionOf(at: { text: string; position: number }): CommandSelection {
  if (at.text.toLowerCase() === "selected") {
    return { text: at.text, position: at.position, current: true, parsed: null };
  }
  try {
    return { text: at.text, position: at.position, current: false, parsed: parseSelection(at.text) };
  } catch (e) {
    if (e instanceof SelectionError) throw new CommandError(e.message, at.position + e.position);
    throw e;
  }
}

/** Parse a line typed in the console: a command, or null for a blank line; throws a CommandError if it is not one. */
export function parseCommand(text: string): Command | null {
  const match = /\S+/.exec(text);
  if (!match) return null;
  const word = match[0].toLowerCase();
  const start = match.index, end = start + match[0].length;
  if (!WORDS.includes(word)) throw new CommandError(`unknown command '${match[0]}'`, start);
  const rest = trimmed(text, end);
  // show or hide with `cartoon` followed by a comma or the line's end: the ribbon layer, of SEL's atoms or of all.
  const cartoon = word === "show" || word === "hide" ? /^cartoon\s*(,|$)/i.exec(rest.text) : null;
  if (cartoon && (word === "show" || word === "hide")) {
    if (!cartoon[1]) {
      return { kind: word, cartoon: true, selection: selectionOf({ text: "all", position: text.length }) };
    }
    const comma = rest.position + cartoon[0].length - 1;
    const selection = trimmed(text, comma + 1);
    if (!selection.text) throw new CommandError(`'${word} cartoon' needs a selection after the comma`, text.length);
    return { kind: word, cartoon: true, selection: selectionOf(selection) };
  }
  if (word === "show" && /^only(\s|$)/i.test(rest.text)) {
    const selection = trimmed(text, rest.position + "only".length);
    if (!selection.text) throw new CommandError("'show only' needs a selection", text.length);
    return { kind: "show", only: true, selection: selectionOf(selection) };
  }
  switch (word) {
    case "show":
    case "hide":
    case "select":
      if (!rest.text) throw new CommandError(`'${word}' needs a selection`, text.length);
      return { kind: word, selection: selectionOf(rest) };
    case "zoom":
      return { kind: "zoom", selection: rest.text ? selectionOf(rest) : null };
    case "remove": {
      if (!rest.text) throw new CommandError("'remove' needs the number of a rule", text.length);
      if (!/^\d+$/.test(rest.text) || Number(rest.text) < 1) {
        throw new CommandError(`'${rest.text}' is not the number of a rule`, rest.position);
      }
      return { kind: "remove", n: Number(rest.text), position: rest.position };
    }
    case "reset":
      if (rest.text) throw new CommandError(`'reset' takes nothing after it, found '${rest.text}'`, rest.position);
      return { kind: "reset" };
    case "opacity":
      return parseOpacity(text, end);
  }
  // color and draw: VALUE, SEL
  const comma = text.indexOf(",", end);
  if (comma < 0) throw new CommandError(`'${word}' needs a comma between its value and the selection`, text.length);
  const value = trimmed(text, end, comma);
  const what = word === "color" ? "colour" : "representation";
  if (!value.text) throw new CommandError(`'${word}' needs a ${what} before the comma`, comma);
  if (word === "color") {
    const name = value.text.toLowerCase();
    const scheme = name === "default" ? name : schemeNamed(name);
    const hex = scheme === null ? HEX.exec(Object.hasOwn(CONSOLE_COLOURS, name) ? CONSOLE_COLOURS[name] : value.text)
      : null;
    if (scheme === null && !hex) {
      throw new CommandError(`unknown colour '${value.text}': ${COLOURS_TAKEN}`, value.position);
    }
    // SEL[, PART]: the selection up to a second comma, the part after it.
    const { selection, part } = selectionAndPart(text, comma, "color", "color COLOUR, SEL");
    // The part absent, not undefined, when none is named.
    const withPart = part === null ? {} : { part };
    if (scheme !== null) {
      return { kind: "color", scheme: true, value: scheme, ...withPart, selection: selectionOf(selection) };
    }
    const rgb: [number, number, number] = [parseInt(hex![1], 16), parseInt(hex![2], 16), parseInt(hex![3], 16)];
    return { kind: "color", value: rgb, ...withPart, selection: selectionOf(selection) };
  }
  const selection = trimmed(text, comma + 1);
  const representation = value.text.toLowerCase() as Representation;
  if (!REPRESENTATIONS.includes(representation)) {
    const known = `${REPRESENTATIONS.slice(0, -1).join(", ")} or ${REPRESENTATIONS[REPRESENTATIONS.length - 1]}`;
    throw new CommandError(`unknown representation '${value.text}': ${known}`, value.position);
  }
  return { kind: "draw", value: representation, selection: selectionOf(selection) };
}
