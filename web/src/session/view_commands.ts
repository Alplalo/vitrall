// The commands of the panel's style section, that set the base style and the look:
//
//   style [spacefill|licorice|ballstick|cartoon] · scheme element|category|chain|ss|rainbow · look NAME · water|ions|hydrogens on|off
//
// `look gloss` and `look basic`, the old looks' names, open Studio and Swift, answering `look · swift (basic is now
// swift)`.
//
// the stick thickness, `thickness [F]`, and the selection marks' switch and dimming, `marks [on|off]` and
// `marks dim [D]`, and the figure's modifiers over the look, `background white|black|grey|#RRGGBB|look`,
// `outline on|off` and `shadows on|off`, and the figure's plate, `plate [TEXT|off]` (a frame and a caption in figures).
//
// `style cartoon` on a scene with no residue the cartoon draws (drawsCartoon) still sets the style, and answers
// 'style · cartoon · no protein here: drawn as sticks'. `style` alone changes nothing and answers the base
// representation, with the same text as setting it ('style · spacefill').
//
// style, scheme, water, ions and hydrogens add what the rules over the base keep from changing (answers.ts).
//
// Each takes exactly one value (style one or none), in any case, and acts on the view through a host. No DOM and no
// GPU here.
import { type AnswersHost, styleAnswer, switchAnswer } from "./answers.ts";
import { CommandError } from "./grammar.ts";
import { BACKGROUNDS, backgroundName, type ModifiableLook, type Modifiers, outlineOn, RENAMED_LOOKS, renamedLook,
  type Rgb, rgbOf, shadowsOn } from "../core/figure.ts";
import { nucleotideAtoms } from "../core/cartoon.ts";
import { LIGHT } from "../core/light.ts";
import { PLATE_DEFAULT, PLATE_MAX } from "../core/plate.ts";
import { type Representation, REPRESENTATIONS, schemeNamed, type Style, THICKNESS_MAX, THICKNESS_MIN } from "../core/style.ts";
import type { Scene } from "../core/scene.ts";
import { secondaryStructure } from "../core/secondary.ts";
import type { Commands } from "./commands.ts";
import type { Session } from "./session.ts";

/** What the view commands need of the view. */
export interface ViewHost extends AnswersHost {
  /** The base style and the look; the page follows its events. */
  readonly session: Session;
  /** Draw the atoms in the new style, then give it to the Session. */
  changeStyle(next: Style): void;
  /** Change the look to the one named (one of looks), and give it to the Session. */
  changeLook(name: string): void;
  /** The names of the looks, in the order the panel lists them. */
  readonly looks: readonly string[];
}

/** 'a', 'a or b', 'a, b or c'. */
function alternatives(values: readonly string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
}

/**
 * The single value of a line 'NAME VALUE', as one of values (matched in any case); throws a CommandError placed in the
 * line if it is missing (at the line's length), unknown (at its start, worded by unknown) or followed by more (at the
 * start of what follows).
 */
function oneValue<V extends string>(line: string, name: string, values: readonly V[],
  unknown: (text: string) => string, listed: readonly string[] = values): V {
  const word = /\S+/.exec(line);
  const end = word ? word.index + word[0].length : 0;
  const value = /\S+/g;
  value.lastIndex = end;
  const found = value.exec(line);
  if (!found) throw new CommandError(`'${name}' needs ${alternatives(listed)}`, line.length);
  const match = values.find((v) => v.toLowerCase() === found[0].toLowerCase());
  if (match === undefined) throw new CommandError(unknown(found[0]), found.index);
  const after = line.slice(found.index + found[0].length);
  const rest = after.trim();
  if (rest) {
    throw new CommandError(`'${name}' takes one value, found '${rest}'`,
      found.index + found[0].length + (after.length - after.trimStart().length));
  }
  return match;
}

/**
 * Whether the scene has a residue the cartoon draws, as core/cartoon.ts takes them: a protein residue with a CA
 * (secondaryStructure's codes 1 to 3, given only to protein residues whose backbone, its CA among them, is whole), or a
 * nucleotide with a guide atom (its P, else its C4'). Without one, `style cartoon` draws every atom as sticks
 * (licorice), and says so.
 */
export function drawsCartoon(scene: Scene): boolean {
  return secondaryStructure(scene).some((code) => code >= 1 && code <= 3) ||
    nucleotideAtoms(scene).guide.some((atom) => atom >= 0);
}

const SCHEMES: readonly Style["color"][] = ["element", "category", "chain", "ss", "rainbow"];
const SWITCHES = ["on", "off"] as const;

/** Register style, scheme, look, water, ions and hydrogens, acting on the view through the host. */
export function registerViewCommands(commands: Commands, host: ViewHost): void {
  /** Change the base style, returning what the answer adds. */
  const change = (next: Style): string => {
    const answer = styleAnswer(host, next);
    host.changeStyle(next);
    return answer();
  };
  // null: `style` alone, answering the base representation.
  commands.register<Representation | null>({
    name: "style",
    usage: `style [${REPRESENTATIONS.join("|")}]`,
    summary: "Sets the base style's representation, or says which it is.",
    parse: (line) => {
      if (/^\s*\S+\s*$/.test(line)) return null;
      return oneValue(line, "style", REPRESENTATIONS,
        (text) => `unknown representation '${text}': ${alternatives(REPRESENTATIONS)}`);
    },
    run: (asked) => {
      const representation = asked ?? host.session.style.representation;
      const more = asked === null ? "" : change({ ...host.session.style, representation });
      const scene = host.session.installed;
      if (representation === "cartoon" && scene && !drawsCartoon(scene)) {
        return `style · cartoon · no protein here: drawn as sticks${more}`;
      }
      return `style · ${representation}${more}`;
    },
  });
  commands.register<Style["color"]>({
    name: "scheme",
    usage: `scheme ${SCHEMES.join("|")}`,
    summary: "Sets the base style's colour scheme.",
    // By its key, or by its name in the panel's menu, of several words ('molecule type').
    parse: (line) => schemeNamed(line.trim().replace(/^\S+\s+/, ""))
      ?? oneValue(line, "scheme", SCHEMES, (text) => `unknown scheme '${text}': ${alternatives(SCHEMES)}`),
    run: (color) => `scheme · ${color}${change({ ...host.session.style, color })}`,
  });
  // An old look's name (core/figure.ts's RENAMED_LOOKS: gloss, basic) opens the look it became, when that is one of
  // the looks, and the answer says so; the needs and unknown messages list the looks alone.
  const renamed = Object.keys(RENAMED_LOOKS).filter((old) => host.looks.includes(RENAMED_LOOKS[old]));
  commands.register<{ name: string; old: string | null }>({
    name: "look",
    usage: `look ${host.looks.join("|")}`,
    summary: "Renders the view with the look named.",
    parse: (line) => {
      const asked = oneValue(line, "look", [...host.looks, ...renamed],
        (text) => `unknown look '${text}': ${alternatives(host.looks)}`, host.looks);
      const now = host.looks.includes(asked) ? null : renamedLook(asked);
      return now === null ? { name: asked, old: null } : { name: now, old: asked };
    },
    run: ({ name, old }) => {
      host.changeLook(name);
      return old === null ? `look · ${name}` : `look · ${name} (${old} is now ${name})`;
    },
  });
  const toggles: ["water" | "ions" | "hydrogens", "showWater" | "showIons" | "showHydrogens"][] = [
    ["water", "showWater"], ["ions", "showIons"], ["hydrogens", "showHydrogens"],
  ];
  for (const [name, field] of toggles) {
    commands.register<(typeof SWITCHES)[number]>({
      name,
      usage: `${name} on|off`,
      summary: `Shows or hides the ${name} in the base style.`,
      parse: (line) => oneValue(line, name, SWITCHES, (text) => `'${text}' is not on or off`),
      run: (value) => {
        host.changeStyle({ ...host.session.style, [field]: value === "on" });
        return `${name} · ${value}${switchAnswer(host, name, value === "on")}`;
      },
    });
  }
}

/** A decimal number: an optional sign, digits with an optional decimal point ('2', '1.5', '.5', '2.'). */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** The thickness F as the thickness command writes it: 'thickness · 2', 'thickness · 1.5' (the shortest decimal). */
export function thicknessText(thickness: number): string {
  return `thickness · ${String(thickness)}`;
}

/**
 * Register `thickness [F]`, apart from the other view commands: `thickness F`, F a decimal number from 0.5 to 2.5, sets
 * the base style's stick thickness and answers 'thickness · F'; `thickness` alone changes nothing and answers the value
 * the same way. Anything else after the word (out of range, not a number, more than one value) is refused at the value:
 * ''thickness' takes a number from 0.5 to 2.5'.
 */
export function registerThicknessCommand(commands: Commands, host: Pick<ViewHost, "session" | "changeStyle">): void {
  // null: `thickness` alone, answering the value.
  commands.register<number | null>({
    name: "thickness",
    usage: "thickness [F]",
    summary: "Sets the sticks' thickness, from 0.5 to 2.5, or says what it is.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      const end = word ? word.index + word[0].length : 0;
      const rest = line.slice(end);
      const value = rest.trim();
      if (value === "") return null;
      const f = DECIMAL.test(value) ? Number(value) : NaN;
      if (!(f >= THICKNESS_MIN && f <= THICKNESS_MAX)) {
        throw new CommandError(`'thickness' takes a number from ${THICKNESS_MIN} to ${THICKNESS_MAX}`,
          end + (rest.length - rest.trimStart().length));
      }
      return f;
    },
    run: (asked) => {
      if (asked !== null) host.changeStyle({ ...host.session.style, thickness: asked });
      return thicknessText(asked ?? host.session.style.thickness);
    },
  });
}

/** What the modifier commands need of the view. */
export interface ModifiersHost {
  /** The look and the modifiers; the page follows its 'look' event. */
  readonly session: Session;
  /** Give the Session these modifiers (a new object), redrawing the view. */
  changeModifiers(next: Modifiers): void;
  /** The look of that name, whose outline and occlusion the answers read; undefined for none. */
  look(name: string): ModifiableLook | undefined;
}

/** What a modifier line asks: its value, or null to answer the current one. */
type ModifierRequest<V> = { value: V | null; text: string };

/**
 * The value after a modifier command's word, through `read` (null: refused, with `takes` at the value), or null when
 * there is none.
 */
function modifierValue<V>(line: string, name: string, takes: string, read: (value: string) => V | null):
  ModifierRequest<V> {
  const word = /\S+/.exec(line);
  const end = word ? word.index + word[0].length : 0;
  const rest = line.slice(end);
  const value = rest.trim();
  if (value === "") return { value: null, text: "" };
  const parsed = read(value);
  if (parsed === null) {
    throw new CommandError(`'${name}' takes ${takes}`, end + (rest.length - rest.trimStart().length));
  }
  return { value: parsed, text: value.toLowerCase() };
}

/**
 * Register the figure's modifiers over the look, each changing only its own and kept across looks:
 *
 *   background white|black|grey|#RRGGBB|look   the background (look: the look's own), answering 'background · NAME',
 *                                             the hex in lower case as given, or 'background · look'
 *   outline on|off                            the outline, answering 'outline · on|off'
 *   shadows on|off                            the occlusion, answering 'shadows · on|off'
 *
 * Alone, background answers its value the same way, outline and shadows their effective state (the modifier, else
 * whether the look has one). Anything else after the word is refused at it, naming what the command takes.
 */
export function registerModifierCommands(commands: Commands, host: ModifiersHost): void {
  /**
   * The text each background was set with, by the very colour tuple (a new one for each line): the outline and
   * shadows keep that tuple in the modifiers they replace, and undo puts the objects holding it back.
   */
  const given = new WeakMap<Rgb, string>();
  const names = Object.keys(BACKGROUNDS);
  commands.register<ModifierRequest<Rgb | "look">>({
    name: "background",
    usage: `background [${names.join("|")}|#RRGGBB|look]`,
    summary: "Sets the figure's background over the look's, or says what it is.",
    parse: (line) => modifierValue<Rgb | "look">(line, "background", `${names.join(", ")}, #RRGGBB or look`, (value) => {
      const lower = value.toLowerCase();
      if (lower === "look") return "look";
      return names.includes(lower) ? [...BACKGROUNDS[lower]] : rgbOf(value);
    }),
    run: ({ value, text }) => {
      if (value !== null) {
        const next: Modifiers = { ...host.session.modifiers, background: value === "look" ? null : value };
        if (value !== "look") given.set(value, text);
        host.changeModifiers(next);
        return `background · ${text}`;
      }
      const current = host.session.modifiers.background;
      return `background · ${(current && given.get(current)) ?? backgroundName(current)}`;
    },
  });
  const switches: ["outline" | "shadows", typeof outlineOn][] = [["outline", outlineOn], ["shadows", shadowsOn]];
  for (const [name, effective] of switches) {
    commands.register<ModifierRequest<boolean>>({
      name,
      usage: `${name} [on|off]`,
      summary: `Turns the figure's ${name} on or off over the look's, or says whether it is on.`,
      parse: (line) => modifierValue<boolean>(line, name, "on or off", (value) => {
        const lower = value.toLowerCase();
        return lower === "on" ? true : lower === "off" ? false : null;
      }),
      run: ({ value }) => {
        if (value !== null) {
          host.changeModifiers({ ...host.session.modifiers, [name]: value });
          return `${name} · ${value ? "on" : "off"}`;
        }
        const modifiers = host.session.modifiers;
        const look = host.look(host.session.look);
        const on = look ? effective(look, modifiers) : modifiers[name] ?? false;
        return `${name} · ${on ? "on" : "off"}`;
      },
    });
  }
}

/** What a plate line asks: the caption to set, or null to take the plate off; null as a whole to answer it. */
export type PlateRequest = { caption: string | null } | null;

/**
 * Read a line 'plate [TEXT|off]': alone, null (answer it); `off` in any case, the plate off; else TEXT, the rest of the
 * line trimmed, free but for its length: 1 to PLATE_MAX characters, a longer one refused at it, saying so.
 */
export function parsePlate(line: string): PlateRequest {
  const word = /\S+/.exec(line);
  const end = word ? word.index + word[0].length : 0;
  const rest = line.slice(end);
  const text = rest.trim();
  if (text === "") return null;
  if (text.toLowerCase() === "off") return { caption: null };
  const length = [...text].length;
  if (length > PLATE_MAX) {
    throw new CommandError(`a plate's caption is 1 to ${PLATE_MAX} characters, not ${length}`,
      end + (rest.length - rest.trimStart().length));
  }
  return { caption: text };
}

/** The plate command's answer: 'plate · TEXT', or 'plate · off' without a plate. */
export function plateAnswer(caption: string | null | undefined): string {
  return `plate · ${caption ?? "off"}`;
}

/** A session's plate line: `plate TEXT`, or none while off. */
export function plateSessionLines(modifiers: Modifiers): string[] {
  return modifiers.plate === undefined ? [] : [`plate ${modifiers.plate}`];
}

/** The modifiers with the plate's caption, or without the plate (its key left out) for null: a new object. */
export function withPlate({ plate: _, ...others }: Modifiers, caption: string | null): Modifiers {
  return caption === null ? others : { ...others, plate: caption };
}

/** The line the Figure tab's Plate box and caption field send: `plate TEXT` while ticked (PLATE_DEFAULT for an empty
 * field), else `plate off`. */
export function plateLine(ticked: boolean, text: string): string {
  return ticked ? `plate ${text.trim() || PLATE_DEFAULT}` : "plate off";
}

/**
 * Register `plate [TEXT|off]`, a figure modifier beside background, outline and shadows: `plate TEXT` sets the plate
 * (every figure framed, TEXT its caption: core/plate.ts), `plate off` removes it, each answering `plate · TEXT` or
 * `plate · off` and one undo step (a line that changes nothing changes nothing); alone, it answers its value the same
 * way. Never drawn in the view.
 */
export function registerPlateCommand(commands: Commands, host: Pick<ModifiersHost, "session" | "changeModifiers">):
  void {
  commands.register<PlateRequest>({
    name: "plate",
    usage: "plate [TEXT|off]",
    summary: "Frames every figure with a fine double rule and puts TEXT under it as its caption, or says what it is.",
    parse: parsePlate,
    run: (request) => {
      const current = host.session.modifiers.plate;
      if (request === null) return plateAnswer(current);
      if (request.caption !== (current ?? null)) {
        host.changeModifiers(withPlate(host.session.modifiers, request.caption));
      }
      return plateAnswer(request.caption);
    },
  });
}

/**
 * What the marks command needs of the view: the selection marks' switch (the selection light shows only while on),
 * and the dimming of the unselected atoms while it shows.
 */
export interface MarksHost {
  /** Whether the marks are on. */
  marks(): boolean;
  /** Turn the marks on or off. */
  setMarks(on: boolean): void;
  /** The dimming D of the unselected atoms, 0 to 1 (0 none); without it, the command keeps its own (LIGHT.dim first). */
  dim?(): number;
  /** Set the dimming D, 0 to 1. */
  setDim?(d: number): void;
}

/** What a marks line asks: the switch (null to answer it), or the dimming (null to answer it). */
type MarksRequest = { on: boolean | null } | { dim: number | null };

/**
 * A number, as `iso` reads them: an optional sign, digits with an optional decimal point, an optional exponent
 * ('0.5', '.25', '+1', '1e-1', '1e-7'); the range 0 to 1 is checked apart.
 */
const UNIT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/**
 * Register `marks [on|off]` and `marks dim [D]`: alone, marks answers 'marks on' or 'marks off'; with on or off (in
 * any case) it sets them and answers the same way. `marks dim D`, D a number from 0 to 1, sets the dimming of the
 * unselected atoms and answers 'marks dim D'; `marks dim` answers the current value. Anything else after marks is an
 * error: ''marks' takes on or off'; anything else after marks dim: ''marks dim' takes a number from 0 to 1'.
 */
export function registerMarksCommand(commands: Commands, host: MarksHost): void {
  let own: number = LIGHT.dim; // the dimming of a host that keeps none
  const dim = (): number => (host.dim ? host.dim() : own);
  const setDim = (d: number): void => {
    if (host.setDim) host.setDim(d);
    else own = d;
  };
  commands.register<MarksRequest>({
    name: "marks",
    usage: "marks [on|off] · marks dim [D]",
    summary: "Turns the selection's marks on or off, or sets how much the other atoms are dimmed.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      const end = word ? word.index + word[0].length : 0;
      const rest = line.slice(end);
      const value = rest.trim();
      if (value === "") return { on: null };
      const at = end + (rest.length - rest.trimStart().length);
      const first = /\S+/.exec(value);
      if (first && first[0].toLowerCase() === "dim") {
        const after = value.slice(first[0].length);
        const amount = after.trim();
        if (amount === "") return { dim: null };
        const amountAt = at + first[0].length + (after.length - after.trimStart().length);
        const d = UNIT.test(amount) ? Number(amount) : NaN;
        if (!(d >= 0 && d <= 1)) throw new CommandError("'marks dim' takes a number from 0 to 1", amountAt);
        return { dim: d };
      }
      const lower = value.toLowerCase();
      if (lower !== "on" && lower !== "off") throw new CommandError("'marks' takes on or off", at);
      return { on: lower === "on" };
    },
    run: (request) => {
      if ("dim" in request) {
        if (request.dim !== null) setDim(request.dim);
        return `marks dim ${dim()}`;
      }
      if (request.on !== null) host.setMarks(request.on);
      return `marks ${host.marks() ? "on" : "off"}`;
    },
  });
}
