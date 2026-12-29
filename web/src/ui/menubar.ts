// The title bar's menus (#menubar), a menubar of the page: the names of session/menus.ts, each a button, and the menu of
// the one open, made as it opens from the actions, the facts and what is listed then.
//
// A press on a name opens its menu, a second closes it; with one open, the pointer over another name opens that one. → and
// ← go along the bar, ↓ and ↑ down a menu and round, → and ← in and out of a menu at the side, Home and End to its ends;
// Enter or Space chooses; Escape closes the menu at the side, then the menu; Tab or a press outside closes it. Closed, the
// focus is back where it was, before what was chosen is done, since it may take it. No key pressed here goes on to the view.
//
// A row shows its words and, at its end, its key or the line it runs; greyed, why, and it does nothing. The rows are gone
// through with the focus, those greyed too, and the pointer over one takes it there. What a row shows is what it runs: if
// that would be refused by the time it is chosen, nothing runs and the menu is made again.
import { type Action, type Facts, refusal } from "../session/actions.ts";
import { type Listed, MENUS, NONE_LISTED, type Row, sideRows } from "../session/menus.ts";
import { $ } from "./dom.ts";
import { keySaid } from "./keys_said.ts";
import { keepInside, make, rowAfter, rowElement } from "./popup.ts";

export interface MenubarOptions {
  /** The actions of the catalogue, and what they know of the view: read as a menu opens. */
  readonly actions: () => readonly Action[];
  readonly facts: Facts;
  /** What the menus list that is no action: read as a menu opens. */
  readonly listed: () => Listed;
  /** Do what an action chosen does. */
  readonly choose: (action: Action) => void;
  /** Run the line of a row that is no action. */
  readonly run: (line: string) => void;
  /** A menu opens. */
  readonly opening: () => void;
}

export interface Menubar {
  /** Make the menu open, if any, again, and the one open at its side: what they list has changed. The focus stays on the row
   * of the same words; if that is gone from the menu at the side, it goes to the row this hangs from. */
  redraw(): void;
}

/** A row drawn, and what choosing it does: an action or a line run, a menu at its side opened, or, greyed, nothing. */
interface Drawn {
  readonly element: HTMLElement;
  readonly does: { readonly action: Action } | { readonly line: string } | { readonly side: readonly Row[] } | null;
}

/** A menu drawn: its rows that can be gone to, in order. */
interface DrawnMenu {
  readonly element: HTMLElement;
  readonly rows: readonly Drawn[];
}

/** The words of a row drawn. */
const wordsOf = (row: Drawn): string => row.element.children[0].textContent ?? "";

/** Wire the menus into #menubar. */
export function mountMenubar({ actions, facts, listed, choose, run, opening }: MenubarOptions): Menubar {
  const bar = $("menubar");
  const names = MENUS.map(({ name }, k) => {
    const button = make("button", "menu-name", { role: "menuitem", "aria-haspopup": "menu", "aria-expanded": "false" }, name);
    button.tabIndex = k === 0 ? 0 : -1;
    return button;
  });
  const slots = names.map((button) => {
    const slot = make("div", "menu-slot", { role: "none" });
    slot.append(button);
    return slot;
  });
  bar.append(...slots);
  /** Which menu is open (-1: none), it, the one at its side with the row it hangs from, and what had the focus before. */
  let openAt = -1;
  let main: DrawnMenu | null = null;
  let side: (DrawnMenu & { readonly owner: Drawn }) | null = null;
  let before: Element | null = null;

  /** The action of that id; every id the menus name is one (web/test/menus.test.ts). */
  const action = (id: string): Action => {
    const found = actions().find((a) => a.id === id);
    if (!found) throw new Error(`no action '${id}'`);
    return found;
  };

  /** A row that runs an action: greyed with why, or its key or its line at its end. */
  const actionRow = (words: string, runs: Action, attributes: Readonly<Record<string, string>> = {}): Drawn => {
    const why = refusal(runs, facts);
    if (why === null) {
      const end = runs.key === undefined ? runs.line : keySaid(runs.key);
      return { element: rowElement(words, end, "menu-line", attributes), does: { action: runs } };
    }
    return { element: rowElement(words, why, "menu-why", { ...attributes, "aria-disabled": "true" }), does: null };
  };
  const drawRow = (row: Exclude<Row, { kind: "separator" | "heading" }>, now: Listed): Drawn => {
    switch (row.kind) {
      case "action":
        return actionRow(row.words, action(row.id));
      case "tick": {
        const { state } = action(row.id), on = state !== undefined && facts.on(state);
        const runs = on === true ? action(row.off) : action(row.id);
        return actionRow(row.words, runs, { role: "menuitemcheckbox", "aria-checked": String(on) });
      }
      case "choice": {
        const one = action(row.id), on = one.state !== undefined && facts.on(one.state) === true;
        return actionRow(row.words, one, { role: "menuitemradio", "aria-checked": String(on) });
      }
      case "line":
        return { element: rowElement(row.words, row.line, "menu-line", {}), does: { line: row.line } };
      case "side": {
        const rows = sideRows(row.rows, now), submenu = { "aria-haspopup": "menu", "aria-expanded": "false" };
        if (rows.length > 0 || typeof row.rows !== "string") {
          return { element: rowElement(row.words, "▸", "menu-side", submenu), does: { side: rows } };
        }
        return { element: rowElement(row.words, NONE_LISTED[row.rows], "menu-why", { ...submenu, "aria-disabled": "true" }),
          does: null };
      }
    }
  };
  /** The rows as a menu, named `name`; `over` is told of the pointer coming over a row. */
  const drawMenu = (name: string, rows: readonly Row[], over: (row: Drawn) => void): DrawnMenu => {
    const element = make("div", "menu", { role: "menu", "aria-label": name }), drawn: Drawn[] = [], now = listed();
    for (const row of rows) {
      if (row.kind === "separator") {
        element.append(make("div", "menu-separator", { role: "separator" }));
      } else if (row.kind === "heading") {
        element.append(make("div", "menu-heading", { role: "presentation" }, row.words));
      } else {
        const one = drawRow(row, now);
        one.element.addEventListener("pointerenter", () => over(one));
        one.element.addEventListener("click", (e) => {
          e.stopPropagation(); // a row at the side lies in the row its menu hangs from
          pick(one, false);
        });
        drawn.push(one);
        element.append(one.element);
      }
    }
    return { element, rows: drawn };
  };

  const isIn = (menu: DrawnMenu | null, element: Element | null) =>
    (menu ? menu.rows.findIndex((row) => row.element === element) : -1);
  const focusName = (k: number) => {
    names.forEach((name, j) => { name.tabIndex = j === k ? 0 : -1; });
    names[k].focus();
  };

  /** Close the menu at the side, the focus given to the row it hung from if it was in it. */
  const closeSide = () => {
    if (!side) return;
    const { element, owner } = side, inside = isIn(side, document.activeElement) >= 0;
    side = null;
    if (inside) owner.element.focus();
    owner.element.setAttribute("aria-expanded", "false");
    element.remove();
  };
  const openSide = (owner: Drawn, rows: readonly Row[]) => {
    if (side?.owner === owner) return;
    closeSide();
    const menu = drawMenu(wordsOf(owner), rows,(row) => row.element.focus());
    side = { ...menu, owner };
    owner.element.setAttribute("aria-expanded", "true");
    owner.element.append(menu.element);
    keepInside(menu.element);
  };
  /** The pointer over a row of the menu: the focus there, and the menu at its side, if it has one, open. */
  const over = (row: Drawn) => {
    if (side && side.owner !== row) closeSide();
    row.element.focus();
    if (row.does && "side" in row.does) openSide(row, row.does.side);
  };

  /** Put the menu of name k in its place, what was there gone. */
  const show = (k: number) => {
    const gone = main;
    side = null;
    main = drawMenu(MENUS[k].name, MENUS[k].rows, over);
    gone?.element.remove();
    slots[k].append(main.element);
    keepInside(main.element);
  };
  /** Open the menu of name k, the focus on the name; another one open goes. */
  const open = (k: number) => {
    if (openAt < 0) before = document.activeElement;
    else names[openAt].setAttribute("aria-expanded", "false");
    openAt = k;
    focusName(k);
    show(k);
    names[k].setAttribute("aria-expanded", "true");
    opening();
  };
  /** Close the menus; the focus goes back to what had it, but where it has gone elsewhere by itself (`keep`). */
  const close = (keep = false) => {
    if (!main) return;
    const { element } = main, back = before;
    names[openAt].setAttribute("aria-expanded", "false");
    main = side = before = null;
    openAt = -1;
    if (!keep) {
      // Opened from a name with the focus: there again, and the Tab key's stop with it, wherever the keys went along the bar.
      const from = names.findIndex((name) => name === back);
      if (from >= 0) focusName(from);
      else if (back instanceof HTMLElement && back !== document.body && back.isConnected) back.focus();
      const now = document.activeElement;
      if (now instanceof HTMLElement && now !== back && bar.contains(now)) now.blur();
    }
    element.remove();
  };
  const redraw = () => {
    if (!main) return;
    const focus = document.activeElement, k = isIn(main, focus), j = isIn(side, focus);
    const hung = side ? main.rows.indexOf(side.owner) : -1, words = side && j >= 0 ? wordsOf(side.rows[j]) : null;
    if (k >= 0 || j >= 0) names[openAt].focus();
    show(openAt);
    // A menu has the same rows each time; only those listed at a side change.
    const owner = main.rows[hung];
    if (owner?.does && "side" in owner.does) openSide(owner, owner.does.side);
    if (k >= 0) main.rows[k].element.focus();
    else if (j >= 0) (side?.rows.find((row) => wordsOf(row) === words) ?? owner).element.focus();
  };

  /** A row chosen; with the keys, a menu opened at its side has the focus. */
  const pick = (row: Drawn, keys: boolean) => {
    const { does } = row;
    if (!does) return;
    if ("side" in does) {
      openSide(row, does.side);
      if (keys) side?.rows[0]?.element.focus();
      return;
    }
    if ("action" in does && refusal(does.action, facts) !== null) {
      closeSide();
      redraw();
      return;
    }
    close();
    if ("action" in does) choose(does.action);
    else run(does.line);
  };

  names.forEach((name, k) => {
    name.addEventListener("click", () => {
      if (openAt === k) close();
      else open(k);
    });
    // A finger comes over a name as it presses it: its press alone counts.
    name.addEventListener("pointerenter", (e) => {
      if (main && openAt !== k && e.pointerType !== "touch") open(k);
    });
  });
  // A press here moves no focus by itself: what had it is still known as a menu opens, and a menu keeps it.
  bar.addEventListener("mousedown", (e) => e.preventDefault());
  bar.addEventListener("focusout", (e) => {
    if (e.relatedTarget instanceof Node && !bar.contains(e.relatedTarget)) close(true);
  });
  document.addEventListener("pointerdown", (e) => {
    if (main && !(e.target instanceof Node && bar.contains(e.target))) close();
  }, true);

  bar.addEventListener("keydown", (e) => {
    e.stopPropagation(); // the menus' own: never the view's keys
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const focus = document.activeElement, inSide = isIn(side, focus), inMain = isIn(main, focus);
    const k = openAt >= 0 ? openAt : Math.max(0, names.findIndex((name) => name === focus));
    /** The menu the focus is in, or the one open under its name; the row it is on, or none (-1). */
    const menu = () => (inSide >= 0 ? side : main), at = Math.max(inSide, inMain), row = menu()?.rows[at];
    const go = (key: Parameters<typeof rowAfter>[0]) => {
      const { rows } = menu()!;
      if (inSide < 0) closeSide();
      rows[rowAfter(key, at, rows.length)].element.focus();
    };
    const along = (to: number) => {
      const next = (to + names.length) % names.length;
      if (main) open(next);
      else focusName(next);
    };
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
        if (!main) open(k);
        go(e.key);
        break;
      case "ArrowRight":
        if (row?.does && "side" in row.does) pick(row, true);
        else along(k + 1);
        break;
      case "ArrowLeft":
        if (inSide >= 0) closeSide();
        else along(k - 1);
        break;
      case "Home":
        if (main) go(e.key);
        else along(0);
        break;
      case "End":
        if (main) go(e.key);
        else along(-1);
        break;
      case "Enter":
      case " ":
        if (e.repeat) break;
        if (row) pick(row, true);
        else if (main) close();
        else {
          open(k);
          go("Home");
        }
        break;
      case "Escape":
        if (side) closeSide();
        else close();
        break;
      case "Tab":
        if (!main) return;
        close();
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  return { redraw };
}
