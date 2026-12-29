// The levels of the Orbital section, under the menu: the button that shows them and, while they are, the count of the
// electrons, a column of levels (or one for each spin), each a button with its name, its arrows on a line and its energy,
// and Save image. Each control sends a line as the panel's (session/level_commands.ts, `orbital N`), and all shows what
// holds after any change, whoever asked for it: the level of the orbital shown is marked.
import { apart, type Column, countText, type Electrons, energyText, type Level } from "../core/levels.ts";
import { $ } from "./dom.ts";

export interface LevelsShown {
  /** The levels: the same array while they are the same. */
  readonly columns: readonly Column[];
  readonly electrons: Electrons;
  /** The orbital shown: its place in the menu, from 0. */
  readonly current: number;
}

/** The line the button Levels sends, and its title: what a click on it does now. */
export function levelsLine(on: boolean): string {
  return `levels ${on ? "on" : "off"}`;
}
export function levelsTitle(shown: boolean): string {
  return `${shown ? "Put the levels away" : "List the levels with their electrons"} · ${levelsLine(!shown)}`;
}

/** The line Save image sends for the scene of this name, made one that png's rule for names takes. */
export function levelsImageLine(scene: string): string {
  const name = scene.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64 - "-levels".length);
  return `levels png ${name ? `${name}-levels` : "levels"}`;
}

/** Wire the section's levels, found by their DOM ids, sending lines to `dispatch`; `name` gives the scene's. Returns what
 * shows them as they are given, or puts them away with null. */
export function mountOrbitalLevels(dispatch: (line: string) => unknown, name: () => string): (shown: LevelsShown | null) => void {
  const toggle = $("levels-toggle"), body = $("levels-body"), count = $("levels-electrons"), list = $("levels-columns");
  let open = false;
  let listed: readonly Column[] | null = null;
  /** The levels' buttons, by their orbital's place in the menu. */
  const buttons = new Map<number, HTMLElement>();
  const element = (tag: string, className: string, text: string) => {
    const made = document.createElement(tag);
    made.className = className;
    made.textContent = text;
    return made;
  };
  const row = (level: Level, parted: boolean) => {
    const button = element("button", parted ? "level-apart" : "", "");
    button.title = `Show ${level.name} · orbital ${level.index + 1}`;
    button.append(element("span", "level-name", level.name), element("span", "level-electrons", level.held),
      element("span", "level-energy", energyText(level.energy)));
    button.addEventListener("click", () => dispatch(`orbital ${level.index + 1}`));
    buttons.set(level.index, button);
    return button;
  };
  /** Make the rows: only for other levels, so that the row clicked keeps the focus. */
  const fill = (columns: readonly Column[]) => {
    listed = columns;
    buttons.clear();
    // Occupations in words, in two columns, are set closer.
    const words = columns.length > 1 && columns.some(({ levels }) => levels.some(({ held }) => held.length > 2));
    list.classList.toggle("levels-close", words);
    list.replaceChildren(...columns.map(({ head, levels }) => {
      const column = element("div", "", "");
      if (head) column.append(element("h3", "", head));
      column.append(...levels.map((level, k) => row(level, apart(levels, k))));
      return column;
    }));
  };
  const show = (shown: LevelsShown | null) => {
    open = shown !== null;
    body.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.title = levelsTitle(open);
    if (!shown) return;
    count.textContent = countText(shown.electrons);
    if (shown.columns !== listed) fill(shown.columns);
    for (const [index, button] of buttons) {
      button.classList.toggle("is-selected", index === shown.current);
      button.setAttribute("aria-current", String(index === shown.current));
    }
  };
  toggle.addEventListener("click", () => dispatch(levelsLine(!open)));
  $("levels-save").addEventListener("click", () => dispatch(levelsImageLine(name())));
  show(null);
  return show;
}
