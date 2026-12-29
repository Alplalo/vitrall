// The command palette: Ctrl+K (or Cmd+K) anywhere opens a field over the view that finds an action of the catalogue
// by typing, and chooses it. ArrowDown and ArrowUp move the active entry (wrapping), Enter or a click chooses it, the
// list closed and the focus back first, since what is chosen may take it; Escape or a mousedown outside closes. An entry whose line would be refused now is greyed, says why in the place of its
// key and does nothing; one that is on says so there. An entry chosen has the list made again first, from the view as it
// is then: one shown greyed never runs, whatever has come since. The focus stays in the field while it is open.
import { type Action, type Facts, findActions, noteOf, refusal } from "../session/actions.ts";
import { $ } from "./dom.ts";
import { keySaid } from "./keys_said.ts";

/** The most entries the palette lists. */
const LISTED = 12;

/** A view that has nothing: what an entry shown greyed is run on, so that it is refused. */
const NOTHING: Facts = { has: () => false, on: () => false };

export interface PaletteOptions {
  /** The actions of the catalogue (read at each filtering). */
  readonly actions: () => readonly Action[];
  /** What they know of the view (asked at each filtering, and as one is chosen). */
  readonly facts: Facts;
  /** Do what an action chosen does: its line run, or started in the console (app/menus.ts). */
  readonly choose: (action: Action) => void;
}

/** The palette mounted: open it (with a query), close it, whether it is open, and the actions it lists. */
export interface Palette {
  open(query?: string): void;
  close(): void;
  readonly isOpen: boolean;
  shown(): Action[];
}

/** Wire the palette, found by its DOM ids, the Ctrl+K and Cmd+K keys and the title bar's Find a command. */
export function mountPalette({ actions, facts, choose: chosen }: PaletteOptions): Palette {
  const box = $("palette");
  const input = $<HTMLInputElement>("palette-input");
  const list = $("palette-list");
  /** The actions listed, the active one's index (-1 when none), and what had the focus before opening. */
  let found: Action[] = [];
  let active = -1;
  let before: Element | null = null;

  /** Mark the active row, and name it in the input's aria-activedescendant (empty when there is none). */
  const markActive = () => {
    Array.from(list.children).forEach((row, k) => {
      if (k === active) row.setAttribute("aria-selected", "true");
      else row.removeAttribute("aria-selected");
    });
    const row = active >= 0 ? list.children[active] : undefined;
    input.setAttribute("aria-activedescendant", row ? row.id : "");
    row?.scrollIntoView({ block: "nearest" });
  };

  /** List the actions matching the input's text, the first one active. */
  const filter = () => {
    found = findActions(actions(), input.value, LISTED);
    active = found.length > 0 ? 0 : -1;
    const rows = found.map((action, k) => {
      const row = document.createElement("li");
      row.id = `palette-option-${k}`;
      row.setAttribute("role", "option");
      const title = document.createElement("span");
      title.className = "palette-title";
      title.textContent = action.title;
      const line = document.createElement("span");
      line.className = "palette-line";
      line.textContent = action.line;
      row.append(title, line);
      if (refusal(action, facts) !== null) {
        row.setAttribute("aria-disabled", "true");
      }
      const note = noteOf(action, facts), end = note ?? (action.key && keySaid(action.key));
      if (end !== undefined) {
        const last = document.createElement("span");
        last.className = note === null ? "palette-key" : "palette-note";
        last.textContent = end;
        row.append(last);
      }
      row.addEventListener("click", () => choose(k));
      return row;
    });
    list.replaceChildren(...rows);
    markActive();
  };

  /** Hide the palette; with `restore`, give the focus back to what had it before opening. */
  const hide = (restore: boolean) => {
    if (box.hidden) return;
    box.hidden = true;
    const previous = before;
    before = null;
    if (!restore) return;
    if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) previous.focus();
    if (box.contains(document.activeElement)) input.blur();
  };

  /** Close the palette and do what an action does; one that these facts refuse does nothing. */
  const run = (action: Action, facts: Facts) => {
    if (refusal(action, facts) !== null) return;
    hide(true);
    chosen(action);
  };

  /** A click or Enter on row k: the list is made again from the facts of now, the active row kept, and then the row's
   * action is run, unless it was shown greyed or is refused now: the list, now right, stays open. */
  const choose = (k: number) => {
    const action = found[k], was = found[active];
    if (!action) return;
    const greyed = list.children[k].getAttribute("aria-disabled") === "true";
    filter();
    active = Math.max(found.indexOf(was), found.length > 0 ? 0 : -1);
    markActive();
    run(action, greyed ? NOTHING : facts);
  };

  const open = (query = "") => {
    if (box.hidden) before = document.activeElement;
    box.hidden = false;
    input.value = query;
    input.focus();
    filter();
  };

  // Ctrl+K or Cmd+K exactly: one of Ctrl and Meta, without Shift or Alt.
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey === e.metaKey || e.shiftKey || e.altKey || e.key.toLowerCase() !== "k") return;
    e.preventDefault();
    open();
  }, true);
  // The title bar's button, Find a command, opens it too, with an empty query.
  $("open-palette").addEventListener("click", () => open());
  input.addEventListener("input", filter);
  box.addEventListener("keydown", (e) => {
    // A key pressed in the palette (in the field, or on the list when Tab has moved there) is the palette's own: it
    // never reaches the window's keys behind it (poses, playback, Escape). Its default action (Tab, typing) stays.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      hide(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (document.activeElement !== input) input.focus();
      if (found.length === 0) return;
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length;
      markActive();
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(active);
    }
  });
  // A press on a row keeps the focus in the field; one outside the palette closes it, leaving the focus to what was
  // pressed.
  list.addEventListener("mousedown", (e) => e.preventDefault());
  document.addEventListener("mousedown", (e) => {
    if (!box.hidden && !(e.target instanceof Node && box.contains(e.target))) hide(false);
  }, true);

  return {
    open,
    close: () => hide(true),
    get isOpen() { return !box.hidden; },
    shown: () => found.slice(),
  };
}
