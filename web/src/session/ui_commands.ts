// The command for the view's own look, one subcommand after `ui`:
//
//   ui skins · ui skin [NAME] · ui palette [WORDS] · ui palette close
//   ui inspector [item|figure|fold|close] · ui dock [timeline|console|close] · ui layout [default|clear|full]
//   ui left [on|off] · ui right [on|off] · ui sequence [on|off]
//
// The inspector is the right panel, by its tabs. Subcommands, skin names, the tabs, what the dock takes, the layouts and
// 'close' are read in any case. Later subcommands join SUBCOMMANDS. It acts on the page through a host. No DOM and no GPU
// here.
import { CommandError } from "./grammar.ts";
import type { Commands } from "./commands.ts";

/** What the ui command needs of the view. */
export interface UiHost {
  /** The names of the skins known, in order. */
  readonly skins: readonly string[];
  /** The skin asked for last (the one the page links). */
  current(): string;
  /** The skin whose tokens the page has loaded (their --skin-name), or null before any. */
  loaded(): string | null;
  /** Link the skin `name` (one of skins) and remember it. */
  applySkin(name: string): void;
  /** Open the command palette with the query given; returns what it lists (as paletteAnswer words it). */
  openPalette(query: string): string;
  /** Close the command palette. */
  closePalette(): void;
  /** The right panel's state: 'inspector docked, TAB', or 'inspector rail, closed' while it is hidden. */
  inspector(): string;
  /** Show a tab of the right panel, and the panel, or hide it (fold and close alike); returns the state after. */
  showInspector(what: InspectorChoice): string;
  /** The console under the view, closed or open: 'dock closed' or 'dock console'. */
  dock(): string;
  /** Open the console or close it; returns the state after. The timeline changes nothing (the run's bar is there
   * whenever there are frames): the state, or null when refused, on a scene without frames. */
  showDock(what: DockChoice): string | null;
  /** The layout: 'layout default', 'layout clear' or 'layout full'. */
  layout(): string;
  /** Set the layout; returns it after ('layout NAME'). */
  setLayout(name: LayoutName): string;
  /** Show the panel of that side or hide it, or only say it (`on` null): 'left panel on' or 'left panel off' after. */
  panel(side: Side, on: boolean | null): string;
  /** Open the sequence under the view, close it, or only say it (null): 'sequence on' or 'sequence off' after. */
  sequence(on: boolean | null): string;
}

/** The sides that have a panel: left, the scenes; right, Style and Figure. */
export const SIDES = ["left", "right"] as const;
export type Side = (typeof SIDES)[number];

/** What `ui inspector` takes: a tab of the right panel to show, item (Style) or figure; or fold or close, which hide the
 * panel. */
export const INSPECTOR_CHOICES = ["item", "figure", "fold", "close"] as const;
export type InspectorChoice = (typeof INSPECTOR_CHOICES)[number];

/** What `ui dock` takes: console opens it, close closes it; timeline stays for the scripts that have it. */
export const DOCK_CHOICES = ["timeline", "console", "close"] as const;
export type DockChoice = (typeof DOCK_CHOICES)[number];

/** The refusal of `ui dock CHOICE` when the host refuses it: the timeline on a scene without frames. */
export function dockRefusal(what: DockChoice): string {
  return `'ui dock ${what}': this scene has no frames`;
}

/** The layouts `ui layout` sets: default (both panels shown), clear (only the image: neither panel) and full (both panels
 * and the console open). */
export const LAYOUTS = ["default", "clear", "full"] as const;
export type LayoutName = (typeof LAYOUTS)[number];

/** What the palette lists for a query: 'palette: N commands, first: TITLE', or 'palette: no command matches 'WORDS''. */
export function paletteAnswer(query: string, count: number, first: string): string {
  return count === 0 ? `palette: no command matches '${query}'` : `palette: ${count} commands, first: ${first}`;
}

/** A word read from a line, and where it starts. */
interface Word {
  text: string;
  position: number;
}

/** The next word of the line from `from`, or null if none is left. */
function wordAfter(line: string, from: number): Word | null {
  const word = /\S+/g;
  word.lastIndex = from;
  const found = word.exec(line);
  return found ? { text: found[0], position: found.index } : null;
}

/** The end of the line's first word (the command's name), or 0 for a blank line. */
function nameEnd(line: string): number {
  const word = /\S+/.exec(line);
  return word ? word.index + word[0].length : 0;
}

/** Throw a CommandError at the start of what follows `from` in the line, if anything does. */
function nothingAfter(line: string, from: number, message: (rest: string) => string): void {
  const after = line.slice(from);
  const rest = after.trim();
  if (rest) throw new CommandError(message(rest), from + (after.length - after.trimStart().length));
}

/** 'a', 'a or b', 'a, b or c'. */
function alternatives(values: readonly string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
}

/** The subcommands, in the order their error lists them. */
const SUBCOMMANDS = ["skin", "skins", "palette", "inspector", "dock", "layout", ...SIDES, "sequence"] as const;
type Subcommand = (typeof SUBCOMMANDS)[number];

/** A ui line read: the skins listed; the skin asked about (name null) or chosen; the palette opened with a query, or
 * closed (query null); the right panel asked about (what null), a tab of it shown, or it hidden; the
 * dock asked about (what null), or its console opened or closed; the layout asked about (name null) or set; a side's panel
 * or the sequence asked about (on null), shown or hidden. */
type UiArgs = { sub: "skins" } | { sub: "skin"; name: string | null } | { sub: "palette"; query: string | null }
  | { sub: "inspector"; what: InspectorChoice | null }
  | { sub: "dock"; what: DockChoice | null; position: number } | { sub: "layout"; name: LayoutName | null }
  | { sub: Side | "sequence"; on: boolean | null };

/** Register ui, acting on the page through the host. */
export function registerUiCommands(commands: Commands, host: UiHost): void {
  /** How `ui left`, `ui right` and `ui sequence` read theirs: on, off or nothing. */
  const side = (sub: Side | "sequence") => (line: string, from: number): UiArgs => {
    const refused = `'ui ${sub}' takes on or off`;
    const word = wordAfter(line, from);
    if (!word) return { sub, on: null };
    const what = word.text.toLowerCase();
    if (what !== "on" && what !== "off") throw new CommandError(refused, word.position);
    nothingAfter(line, word.position + word.text.length, () => refused);
    return { sub, on: what === "on" };
  };
  /** How each subcommand reads the rest of the line, from the end of its own word. */
  const parsers: Record<Subcommand, (line: string, from: number) => UiArgs> = {
    skins: (line, from) => {
      nothingAfter(line, from, (rest) => `'ui skins' takes no value, found '${rest}'`);
      return { sub: "skins" };
    },
    skin: (line, from) => {
      const word = wordAfter(line, from);
      if (!word) return { sub: "skin", name: null };
      const name = host.skins.find((s) => s.toLowerCase() === word.text.toLowerCase());
      if (!name) throw new CommandError(`unknown skin '${word.text}': ${host.skins.join(", ")}`, word.position);
      nothingAfter(line, word.position + word.text.length, (rest) => `'ui skin' takes one value, found '${rest}'`);
      return { sub: "skin", name };
    },
    palette: (line, from) => {
      const words = line.slice(from).trim();
      return { sub: "palette", query: words.toLowerCase() === "close" ? null : words };
    },
    inspector: (line, from) => {
      const refused = `'ui inspector' takes ${alternatives(INSPECTOR_CHOICES)}`;
      const word = wordAfter(line, from);
      if (!word) return { sub: "inspector", what: null };
      const what = INSPECTOR_CHOICES.find((c) => c === word.text.toLowerCase());
      if (!what) throw new CommandError(refused, word.position);
      nothingAfter(line, word.position + word.text.length, () => refused);
      return { sub: "inspector", what };
    },
    dock: (line, from) => {
      const refused = `'ui dock' takes ${alternatives(DOCK_CHOICES)}`;
      const word = wordAfter(line, from);
      if (!word) return { sub: "dock", what: null, position: line.length };
      const what = DOCK_CHOICES.find((c) => c === word.text.toLowerCase());
      if (!what) throw new CommandError(refused, word.position);
      nothingAfter(line, word.position + word.text.length, () => refused);
      return { sub: "dock", what, position: word.position };
    },
    layout: (line, from) => {
      const refused = `'ui layout' takes ${alternatives(LAYOUTS)}`;
      const word = wordAfter(line, from);
      if (!word) return { sub: "layout", name: null };
      const name = LAYOUTS.find((l) => l === word.text.toLowerCase());
      if (!name) throw new CommandError(refused, word.position);
      nothingAfter(line, word.position + word.text.length, () => refused);
      return { sub: "layout", name };
    },
    left: side("left"),
    right: side("right"),
    sequence: side("sequence"),
  };

  commands.register<UiArgs>({
    name: "ui",
    usage: "ui skins|skin [NAME]|palette [WORDS|close]|inspector [item|figure|fold|close]"
      + "|dock [timeline|console|close]|layout [default|clear|full]|left [on|off]|right [on|off]|sequence [on|off]",
    summary: "Changes the interface: its skin, palette, inspector, dock, layout, the panels at its sides and the sequence.",
    parse: (line) => {
      const word = wordAfter(line, nameEnd(line));
      if (!word) throw new CommandError(`'ui' needs ${alternatives(SUBCOMMANDS)}`, line.length);
      const sub = SUBCOMMANDS.find((s) => s === word.text.toLowerCase());
      // An unknown subcommand keeps its earlier answer.
      if (!sub) throw new CommandError(`'ui' needs ${alternatives(["skin", "skins"])}`, word.position);
      return parsers[sub](line, word.position + word.text.length);
    },
    run: (args) => {
      if (args.sub === "palette") {
        if (args.query !== null) return host.openPalette(args.query);
        host.closePalette();
        return "palette closed";
      }
      if (args.sub === "skins") {
        const current = host.current();
        return host.skins.map((s) => (s === current ? `${s} (current)` : s)).join(", ");
      }
      if (args.sub === "inspector") return args.what === null ? host.inspector() : host.showInspector(args.what);
      if (args.sub === "dock") {
        if (args.what === null) return host.dock();
        const answer = host.showDock(args.what);
        if (answer === null) throw new CommandError(dockRefusal(args.what), args.position);
        return answer;
      }
      if (args.sub === "layout") return args.name === null ? host.layout() : host.setLayout(args.name);
      if (args.sub === "sequence") return host.sequence(args.on);
      if ("on" in args) return host.panel(args.sub, args.on);
      if (args.name === null) {
        const current = host.current();
        return `skin ${current} (${host.loaded() === current ? "loaded" : "loading"})`;
      }
      host.applySkin(args.name);
      return `skin ${args.name}`;
    },
  });
}
