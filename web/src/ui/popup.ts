// The menu a button opens (mountPopup): an object's ···, + Add and Ligand in the left panel, the scenes in the title bar; and
// what it and the title bar's menus (menubar.ts) have alike: how a menu and its rows are made, how the keys go through them,
// how one is kept in the window.
//
// A press on the button opens the menu, a second closes it. The menu hangs from the button over everything, a child of the
// page and not of the panel, which scrolls and would cut it: under the button, or over it where there is more room, and
// never on it (hang), so that the second press finds it; hung again as what holds the button scrolls and as the window
// changes size. Open, it has the focus, on the row ticked or its first: ↓ and ↑ go through the rows and round, those greyed
// too, Home and End to its ends, and the pointer over a row takes the focus there; Enter, Space or a press chooses; Escape,
// Tab, a press outside or a choice closes it, the focus back on the button before what was chosen is done, since it may take
// it. No key pressed in it goes on to the view.

/** An element of that class, with these attributes and this text. */
export function make(tag: string, className: string, attributes: Readonly<Record<string, string>> = {}, text = ""):
  HTMLElement {
  const element = document.createElement(tag);
  element.className = className;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text) element.textContent = text;
  return element;
}

/** A row's element: its words, then what is at its end, of the class `kind`. */
export function rowElement(words: string, end: string, kind: string, attributes: Readonly<Record<string, string>> = {}):
  HTMLElement {
  const element = make("div", "menu-row", { role: "menuitem", ...attributes });
  element.tabIndex = -1;
  element.append(make("span", "menu-words", {}, words), make("span", kind, {}, end));
  return element;
}

/** The row, of `count`, that a key goes to from row `at` (-1: from none), round from an end to the other. */
export function rowAfter(key: "ArrowDown" | "ArrowUp" | "Home" | "End", at: number, count: number): number {
  if (key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowUp") return at <= 0 ? count - 1 : at - 1;
  return key === "Home" ? 0 : count - 1;
}

/** The hard shadow of a menu, in CSS pixels: kept inside the window too. */
const SHADOW = 4;

/** Move a menu just shown inside the window where it goes past its right or lower edge. */
export function keepInside(menu: HTMLElement): void {
  const { right, bottom } = menu.getBoundingClientRect();
  const across = right + SHADOW - window.innerWidth, down = bottom + SHADOW - window.innerHeight;
  if (across > 0) menu.style.left = `${menu.offsetLeft - across}px`;
  if (down > 0) menu.style.top = `${menu.offsetTop - down}px`;
}

/** Hang a menu from its button, which it never covers: under it, or over it where it does not fit under and there is more room
 * over; no higher than that room, which it scrolls in, and moved left where it goes past the window's right. */
function hang(menu: HTMLElement, button: HTMLElement): void {
  const at = button.getBoundingClientRect();
  // Its height with all its rows, whatever the room it was given last; and the button's edges, or the window's it has gone past.
  const height = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
  const top = Math.min(at.top, window.innerHeight), bottom = Math.max(at.bottom, 0);
  // The room on each side, in whole pixels, less the shadow's, which stays in the window under, and clear of the button over.
  const under = Math.max(0, Math.floor(window.innerHeight - bottom - SHADOW)), over = Math.max(0, Math.floor(top - SHADOW));
  const up = height > under && over > under;
  menu.style.maxHeight = `${up ? over : under}px`;
  menu.style.left = `${at.left}px`;
  menu.style.top = `${up ? over - Math.min(height, over) : bottom}px`;
  keepInside(menu);
}

/** A row of a popup. */
export interface PopupRow {
  readonly words: string;
  /** What is at its end: the line it runs, its key, how many atoms it takes, or what it is. */
  readonly end: string;
  /** For a row that is one of several, whether it is the one there is: ticked, with the focus as the menu opens. */
  readonly on?: boolean;
  /** Why it is greyed and does nothing, said at its end in place of `end`; null or absent, it is not. */
  readonly why?: string | null;
  /** What choosing it does; `shift`, whether Shift was held. */
  readonly run: (shift: boolean) => void;
}

export interface Popup {
  /** Close the menu, if it is open: what it hangs from, or lists, is another. */
  close(): void;
}

/** Give the button a menu named `name`, whose rows (one at least) are read as it opens. */
export function mountPopup(button: HTMLElement, name: string, rows: () => readonly PopupRow[]): Popup {
  /** The menu open, if any. */
  let open: HTMLElement | null = null;
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");

  const outside = (e: Event) => {
    if (e.target instanceof Node && (open?.contains(e.target) || button.contains(e.target))) return;
    close();
  };
  /** The button may have moved, or the room changed: the menu hung again, the row with the focus still in sight. */
  const again = () => {
    if (!open) return;
    hang(open, button);
    if (open.contains(document.activeElement)) document.activeElement?.scrollIntoView({ block: "nearest" });
  };
  /** Something scrolls: only what holds the button moves it, not the menu's own rows nor the console. */
  const scrolled = (e: Event) => {
    if (e.target instanceof Node && e.target.contains(button)) again();
  };
  /** Close the menu, the focus back on the button, but where it has gone elsewhere by itself (`keep`). */
  const close = (keep = false) => {
    if (!open) return;
    const menu = open;
    open = null;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("scroll", scrolled, true);
    window.removeEventListener("resize", again);
    button.setAttribute("aria-expanded", "false");
    if (!keep) button.focus();
    menu.remove();
  };
  const pick = (row: PopupRow, shift: boolean) => {
    if (row.why) return;
    close();
    row.run(shift);
  };
  const show = () => {
    const menu = make("div", "menu hung", { role: "menu", "aria-label": name });
    const listed = rows(), drawn = listed.map((row) => {
      const element = row.why ? rowElement(row.words, row.why, "menu-why", { "aria-disabled": "true" })
        : rowElement(row.words, row.end, "menu-line");
      if (row.on !== undefined) {
        element.setAttribute("role", "menuitemradio");
        element.setAttribute("aria-checked", String(row.on));
      }
      element.addEventListener("pointerenter", () => element.focus());
      element.addEventListener("click", (e) => pick(row, e.shiftKey));
      return element;
    });
    menu.append(...drawn);
    menu.addEventListener("mousedown", (e) => e.preventDefault()); // a press between two rows leaves the focus on its row
    menu.addEventListener("focusout", (e) => {
      if (e.relatedTarget instanceof Node && !menu.contains(e.relatedTarget)) close(true);
    });
    menu.addEventListener("keydown", (e) => {
      e.stopPropagation(); // the menu's own: never the view's keys
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const at = drawn.findIndex((element) => element === document.activeElement);
      switch (e.key) {
        case "ArrowDown":
        case "ArrowUp":
        case "Home":
        case "End":
          drawn[rowAfter(e.key, at, drawn.length)].focus();
          break;
        case "Enter":
        case " ":
          if (!e.repeat && at >= 0) pick(listed[at], e.shiftKey);
          break;
        case "Escape":
        case "Tab":
          close();
          break;
        default:
          return;
      }
      e.preventDefault();
    });
    open = menu;
    document.body.append(menu);
    hang(menu, button);
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true); // as it goes down: a scroll does not come back up
    window.addEventListener("resize", again);
    drawn[Math.max(0, listed.findIndex((row) => row.on))]?.focus(); // which scrolls the menu to it
  };
  // The menu keeps the focus as its button is pressed, and the press then closes it.
  button.addEventListener("mousedown", (e) => { if (open) e.preventDefault(); });
  button.addEventListener("click", () => (open ? close() : show()));
  return { close: () => close() };
}
