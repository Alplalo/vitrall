// The scenes, a button of the title bar (#scene): it names one of them, the one an opening was asked for, else the one shown,
// else none, and says its objects, or its key alone while it is not shown yet. It opens a menu (popup.ts) of a row for each
// scene listed and for each a session made: what it holds (rowText), as it is or was left, and what it is; the one named is
// ticked. A row runs `open KEY`; one refused, at once or once it has waited for its turn, leaves the button as a failed
// opening does: naming the scene shown.
import type { CommandResult } from "../session/commands.ts";
import { namesText } from "../session/scene_state.ts";
import { make, mountPopup } from "./popup.ts";

/** A scene listed: its name and kind. */
export interface SceneEntry {
  readonly name: string;
  readonly kind: string;
}

export interface SceneMenuHost {
  /** The scenes listed at start (plans excluded), in the list's order. */
  readonly listed: readonly SceneEntry[];
  /** The key of the scene shown; null with nothing open. Not asked before the first change. */
  readonly shown: () => string | null;
  /** The keys of the scenes that sessions made. */
  readonly sessions: () => readonly string[];
  /** The objects of the scene of that key, in order, shown or kept as it was left; null for any other. */
  readonly objects: (key: string) => readonly { readonly name: string }[] | null;
  /** Run the line of a choice, and say its refusal: its result, when there is one. */
  readonly dispatch: (line: string) => CommandResult | null | void;
}

export interface SceneMenu {
  /** How many openings were asked for so far: what started before one leaves the button, and the view, to it. */
  readonly openings: number;
  /** Add the row of a scene listed later. A menu open, which has no such row, closes. */
  list(entry: SceneEntry): void;
  /** An opening of the scene of that key is asked for: count it, and name it, as when it was chosen in the menu. */
  nameOpening(key: string): void;
  /** An opening ended, or failed, or was refused: name the scene shown, none with nothing open, unless another opening
   * was asked for since `openings` was this one: the button names its scene. */
  nameShown(openings: number): void;
  /** The objects changed, or the scene shown: say them, and name the scene shown unless another is asked for. A menu open
   * listed what the scenes were, and closes. */
  refresh(): void;
}

/** What the row of the scene of that key says: its objects, 'mio + 4G73', after its key when the first is not called so,
 * 'mio: 4G73'; the key alone for a scene never opened, or that holds the object of that name alone. */
export function rowText(key: string, objects: readonly { readonly name: string }[] | null): string {
  if (!objects?.length) return key;
  return objects[0].name === key ? namesText(objects) : `${key}: ${namesText(objects)}`;
}

/** What the button says with nothing open. */
const NONE = "Scenes";

/** Fill the button, which names the first of the scenes listed at start, about to be opened, and wire its menu. */
export function createSceneMenu(button: HTMLElement, host: SceneMenuHost): SceneMenu {
  let openings = 0;
  /** How many choices were made in the menu: one waiting for its turn is no opening yet. */
  let choices = 0;
  /** The scene chosen or asked for, still to be shown; null for none. */
  let asked: string | null = null;
  /** The scene the button names; null for none. */
  let named: string | null = host.listed[0]?.name ?? null;
  /** What the scene of each row is, by its key. */
  const rows = new Map<string, string>();
  // An entry of the kind `orbital` may have none: geometries alone.
  const addRow = ({ name, kind }: SceneEntry) => { rows.set(name, kind === "orbital" ? "calculation" : kind); };
  for (const entry of host.listed) addRow(entry);
  const words = make("span", "scene-words");
  button.append(words, make("span", "scene-more", { "aria-hidden": "true" }, "▾"));
  const say = (text: string) => {
    words.textContent = button.title = text;
    button.dataset.scene = named ?? "";
    button.hidden = rows.size === 0;
  };
  say(named ?? NONE);
  /** Say the scene named: its objects once it is shown, its key until then. */
  const show = () => {
    const objects = named !== null && named !== asked && named === host.shown() ? host.objects(named) : null;
    say(objects?.length ? namesText(objects) : named ?? NONE);
  };
  /** Name the scene of that key, or none; one without a row leaves the button as it is. */
  const name = (key: string | null) => {
    if (key === null || rows.has(key)) named = key;
  };
  const choose = (key: string) => {
    const choice = ++choices, since = openings;
    asked = key;
    name(key);
    show();
    /** The scene chosen is not opened: another chosen since, or an opening asked for, keeps the button. */
    const refused = () => { if (choice === choices) menu.nameShown(since); };
    const answered = (result: CommandResult | null | void): void => {
      if (!result) return;
      if (!result.ok) refused();
      else result.later?.then(answered, refused);
    };
    answered(host.dispatch(`open ${key}`));
  };
  const hung = mountPopup(button, NONE, () => Array.from(rows, ([key, what]) =>
    ({ words: rowText(key, host.objects(key)), end: what, on: key === named, run: () => choose(key) })));
  const menu: SceneMenu = {
    get openings() { return openings; },
    list: (entry) => {
      addRow(entry);
      hung.close();
      show();
    },
    nameOpening: (key) => {
      openings++;
      asked = key;
      name(key);
      hung.close();
      show();
    },
    nameShown: (since) => {
      if (openings !== since) return;
      asked = null;
      menu.refresh();
    },
    refresh: () => {
      for (const key of host.sessions()) if (!rows.has(key)) rows.set(key, "session");
      if (asked === null) name(host.shown());
      hung.close();
      show();
    },
  };
  return menu;
}
