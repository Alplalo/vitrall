// What finds an action and does it: the title bar's menus (ui/menubar.ts) and the command palette (ui/palette.ts), wired to
// the view. An action chosen in either does the same: its line is run as the panel's; one that asks is started in the
// console, for the person to end; one whose answer is what it is for has the console open to show it; and the one that asks
// for a file opens the page's chooser. The sessions the menus list are read from the server at the start and each time a
// menu opens.
import type { Action, Facts } from "../session/actions.ts";
import type { Session } from "../session/session.ts";
import type { ConsoleView } from "../ui/console_view.ts";
import type { Dock } from "../ui/dock.ts";
import type { DropZone } from "../ui/drop_zone.ts";
import { mountMenubar } from "../ui/menubar.ts";
import { mountPalette, type Palette } from "../ui/palette.ts";
import { chainsOf } from "../ui/quick_panel.ts";

export interface MenusView {
  readonly actions: () => readonly Action[];
  readonly facts: Facts;
  /** The scene shown and its sets, listed as a menu opens. */
  readonly session: Pick<Session, "installed" | "sets">;
  readonly consoleView: Pick<ConsoleView, "start" | "toEnd">;
  readonly dock: Pick<Dock, "show">;
  readonly dropZone: Pick<DropZone, "choose">;
  /** The names of the sessions saved, asked of the server. */
  readonly listSessions: () => Promise<readonly string[]>;
  /** Run a line as the panel does, a refusal said. */
  readonly dispatch: (line: string) => void;
}

/** What choosing an action does. */
export function chooser({ consoleView, dock, dropZone, dispatch }:
  Pick<MenusView, "consoleView" | "dock" | "dropZone" | "dispatch">): (action: Action) => void {
  return (action) => {
    if (action.files) {
      dropZone.choose();
      return;
    }
    if (action.ask !== undefined || action.answers) dock.show("console");
    if (action.answers) consoleView.toEnd(); // scrolled up to read, the log would leave the answer out of sight
    if (action.ask !== undefined) consoleView.start(action.line, action.ask);
    else dispatch(action.line);
  };
}

/** The sessions saved, as the server said them last (`names`; while it does not answer, they stay), asked for by `read`:
 * `changed` is told when they are others. An answer that comes after that of a later question is dropped. */
export function savedSessions(ask: () => Promise<readonly string[]>, changed: () => void):
  { readonly names: () => readonly string[]; readonly read: () => void } {
  let names: readonly string[] = [], asked = 0, answered = 0;
  return {
    names: () => names,
    read: () => {
      const question = ++asked;
      ask().then((now) => {
        if (question < answered) return;
        answered = question;
        if (now.join("\n") === names.join("\n")) return;
        names = now;
        changed();
      }, () => undefined);
    },
  };
}

/** Mount the menus and the palette; returns the palette. */
export function mountMenus(view: MenusView): Palette {
  const { actions, facts, session, dispatch } = view;
  const choose = chooser(view);
  const palette = mountPalette({ actions, facts, choose });
  const sessions = savedSessions(view.listSessions, () => menubar.redraw());
  const menubar = mountMenubar({ actions, facts, choose, run: dispatch, opening: sessions.read, listed: () => {
    const { installed } = session;
    return { chains: installed ? chainsOf(installed).filter(({ name }) => name.trim() !== "") : [],
      sets: installed ? session.sets.map(({ name }) => name) : [], sessions: sessions.names() };
  } });
  sessions.read();
  return palette;
}
