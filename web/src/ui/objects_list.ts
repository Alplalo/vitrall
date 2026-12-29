// The left panel's Objects: a row for each object open, one alone too. Its box shows or hides it; its pane of glass has the
// colours it is drawn in (session/glass.ts); its name selects its atoms, and beside it is how many of them are selected; then
// what it is, when it is no structure, which model of several, or what it lies on; and ···, its menu (objectRows). + Add, in
// the heading, lists what can be added (addRows). Each sends a command. The rows are made again as the objects change, their
// counts written as the selection does, and the panes, looked at on every frame, only when the colours drawn are others.
import { shortCount } from "../core/format.ts";
import { ownersIn } from "../core/layout.ts";
import type { Scene } from "../core/scene.ts";
import { glassColours } from "../session/glass.ts";
import { laidOf } from "../session/laid.ts";
import { writableName } from "../session/ligands.ts";
import { entryName } from "../session/object_names.ts";
import { entryOf } from "../session/origin.ts";
import type { Session, SessionObject } from "../session/session.ts";
import { $ } from "./dom.ts";
import { keySaid } from "./keys_said.ts";
import { make, mountPopup, type Popup, type PopupRow } from "./popup.ts";
import { countText } from "./select_panel.ts";

/** What the menus of the objects do. */
export interface ObjectActs {
  /** Run a panel action's command line. */
  readonly dispatch: (line: string) => void;
  /** Start a line in the console, for the person to end: `part`, its last place in it, is what they are to write. */
  readonly start: (line: string, part: string) => void;
  /** Open the page's file chooser. */
  readonly chooseFile: () => void;
}

export interface ObjectsListOptions extends ObjectActs {
  /** The objects open, the selection and the scene installed: the rows follow the Session's events. */
  readonly session: Session;
  /** The scenes listed (plans excluded), in the list's order, as they are now: names and kinds. */
  readonly scenes: () => readonly Listed[];
  /** The colours of the atoms in the buffer drawn (packed): another array each time they are written; null before any. */
  readonly colours: () => Uint32Array | null;
}

/** A scene listed. */
interface Listed {
  readonly name: string;
  readonly kind: string;
}

/** What an object is, said when it is no structure. */
const KINDS: Readonly<Record<string, string>> = { trajectory: "run", poses: "docking", pose: "pose", orbital: "orbitals" };

/** Whether this object can be laid on the first: another one, both with protein or both with nucleic acid, neither a
 * calculation. */
export function superposable(first: SessionObject, object: SessionObject): boolean {
  const holds = ({ scene }: SessionObject, category: string) => {
    const k = scene.header.categories.indexOf(category);
    return k >= 0 && scene.categories.includes(k);
  };
  return object !== first && object.kind !== "orbital" && first.kind !== "orbital"
    && ["protein", "nucleic"].some((category) => holds(first, category) && holds(object, category));
}

/** The selection of the atoms of object k of these, on the scene installed: `all` for one alone, `object NAME`, or
 * `byobject index N` through its first atom for a name that no selection can write. */
export function objectSelection(objects: readonly SessionObject[], k: number, scene: Scene): string {
  if (objects.length === 1) return "all";
  const { name } = objects[k];
  return writableName(name) ? `object ${name}` : `byobject index ${ownersIn(scene, objects).indexOf(k)}`;
}

/** Which model of its file an object is, when that has several; null else, and for a copy, whose header has the models of the
 * scene it was copied from. */
function modelText(object: SessionObject): string | null {
  const { models } = object.scene.header;
  return models && entryOf(object) !== null ? `model 1 of ${models}` : null;
}

/** What the row of an object says at its end: what it lies on, or which model of its file it is, when that has several, or
 * what it is, or nothing for a structure. */
export function objectInfo(objects: readonly SessionObject[], object: SessionObject): string {
  const laid = laidOf(objects, object);
  return laid ? `on ${laid.on.name}` : modelText(object) ?? KINDS[object.kind] ?? "";
}

/** The height of the line under a row's own, and the room its text leaves at its right, that of the menu's button. */
const UNDER = "16px", MENU = "29px";

/** Give what the object is a line of its own under the row's, as wide as the row but for its menu: beside a name and a count
 * there is no room for `model 1 of 38`, which would be cut. The rest of the row stays as it is, its menu at its end. Here, not
 * in a skin's sheet: it holds in every skin. */
function infoUnder(item: HTMLElement, info: HTMLElement, more: HTMLElement): void {
  Object.assign(item.style, { position: "relative", height: `calc(var(--row-h) + ${UNDER})`, paddingBottom: UNDER });
  Object.assign(info.style, { position: "absolute", left: "2px", right: MENU, bottom: "6px" });
  more.style.marginLeft = "auto";
}

/** How many atoms of an object are selected, as its row says it: nothing for none, from 10000 on in thousands, `365k`. */
export function selectedText(atoms: number): string {
  return atoms === 0 ? "" : shortCount(atoms);
}

/** The menu of object k of these, `selection` that of its atoms. */
export function objectRows(objects: readonly SessionObject[], k: number, selection: string,
  { dispatch, start }: Pick<ObjectActs, "dispatch" | "start">): PopupRow[] {
  const [first] = objects, { name } = objects[k];
  const row = (words: string, line: string, why: string | null = null): PopupRow =>
    ({ words, end: line, why, run: () => dispatch(line) });
  const apart = k === 0 ? "it is the first" : superposable(first, objects[k]) ? null : "nothing to match";
  const rename = `rename ${name}, name`;
  return [
    row("Select its atoms", `select ${selection}`),
    row("Zoom to it", `zoom ${selection}`),
    row(`Superpose on ${k === 0 ? "another" : first.name}`, `superpose ${name} on ${first.name}`, apart),
    { words: "Rename…", end: rename, run: () => start(rename, "name") },
    row("Close", `close ${name}`, objects.length === 1 ? "it is the only one" : null),
  ];
}

/** The menu of + Add: the structures and the runs listed and not open, no run beside another; a file; a PDB code. Nothing
 * is added to orbitals: a file chosen then opens in their place, as one dropped does. */
export function addRows(scenes: readonly Listed[], objects: readonly Listed[], { dispatch, start, chooseFile }: ObjectActs):
  PopupRow[] {
  const open = new Set(objects.map((o) => o.name)), run = objects.some((o) => o.kind === "trajectory");
  const why = objects.some((o) => o.kind === "orbital") ? "not beside orbitals" : null;
  const listed = scenes.filter(({ name, kind }) => !open.has(entryName(name, scenes))
    && (kind === "structure" || (kind === "trajectory" && !run)));
  return [
    ...listed.map(({ name }): PopupRow => ({ words: name, end: `add ${name}`, why, run: () => dispatch(`add ${name}`) })),
    { words: "A file…", end: keySaid("Ctrl+O"), run: chooseFile },
    { words: "A PDB code…", end: "add 1ABC", why, run: () => start("add 1ABC", "1ABC") },
  ];
}

/** A row drawn, of the object of that id, and what is written in it as the page lives. */
interface Row {
  readonly id: number;
  readonly item: HTMLElement;
  readonly glass: HTMLElement;
  readonly selected: HTMLElement;
  readonly menu: Popup;
}

/**
 * Wire + Add and the rows, found by their DOM ids, and subscribe them to the Session; returns the function that gives the
 * panes the colours drawn, to be called on every frame: it does nothing while they are the ones it saw last.
 */
export function mountObjectsList({ session, scenes, colours, ...acts }: ObjectsListOptions): () => void {
  const list = $("objects"), { dispatch } = acts;
  const add = mountPopup($("add-object"), "Add an object", () => addRows(scenes(), session.objects, acts));
  let rows: readonly Row[] = [];
  /** The colours, the scene and the objects the panes were made from. */
  let seen: readonly unknown[] = [];

  const showGlass = () => {
    const { installed, objects } = session, drawn = colours();
    if (drawn === seen[0] && installed === seen[1] && objects === seen[2]) return;
    seen = [drawn, installed, objects];
    const panes = drawn && installed ? glassColours(drawn, ownersIn(installed, objects), installed.elements, objects.length) : [];
    rows.forEach(({ glass }, k) => {
      const pane = panes[k] ?? [], said = pane.join(" ");
      if (glass.dataset.colours === said) return;
      glass.dataset.colours = said;
      glass.hidden = pane.length === 0;
      glass.replaceChildren(...pane.map((colour) => {
        const part = make("i", "");
        part.style.background = colour;
        return part;
      }));
    });
  };

  const showSelected = () => {
    const { installed, objects, selection } = session, counts = new Uint32Array(objects.length);
    if (installed && selection?.scene === installed && selection.atoms > 0) {
      const owners = ownersIn(installed, objects), { mask } = selection;
      for (let i = 0; i < mask.length; i++) if (mask[i]) counts[owners[i]]++;
    }
    rows.forEach(({ selected }, k) => {
      selected.textContent = selectedText(counts[k]);
      selected.title = counts[k] > 0 ? `${countText(counts[k], 0)} selected` : "";
    });
  };

  const drawRow = (o: SessionObject, k: number, objects: readonly SessionObject[]): Row => {
    const item = make("li", "");
    item.dataset.object = o.name;
    const box = make("input", "object-visible", { type: "checkbox", "aria-label": `Show ${o.name}` }) as HTMLInputElement;
    box.checked = o.visible;
    box.title = `${o.visible ? "Hide" : "Show"} ${o.name} · object ${o.name} ${o.visible ? "off" : "on"}`;
    box.onchange = () => dispatch(`object ${o.name} ${box.checked ? "on" : "off"}`);
    const glass = make("span", "object-glass", { "aria-hidden": "true" });
    glass.hidden = true;
    const selection = () => objectSelection(objects, k, session.installed ?? o.scene);
    const name = make("button", "object-name", {}, o.name);
    name.title = `Select ${o.name}: ${KINDS[o.kind] ?? "structure"}, ${countText(o.scene.header.atoms, 0)} · select ${selection()}`;
    name.onclick = () => dispatch(`select ${selection()}`);
    const selected = make("span", "object-selected"), info = make("span", "object-info", {}, objectInfo(objects, o));
    info.title = info.textContent ?? "";
    const more = make("button", "object-more", { "aria-label": `Menu of ${o.name}` }, "···");
    more.title = `What can be done with ${o.name}`;
    const menu = mountPopup(more, o.name, () => objectRows(objects, k, selection(), acts));
    if (info.textContent === modelText(o)) infoUnder(item, info, more);
    item.append(box, glass, name, selected, info, more);
    return { id: o.id, item, glass, selected, menu };
  };

  /** The rows of the objects open, in order. The focus in one stays on the same control of the same object; a menu open, of
   * one or of + Add, listed what the objects were, and closes. */
  const showRows = () => {
    add.close();
    for (const { menu } of rows) menu.close();
    const focus = document.activeElement, held = rows.find(({ item }) => focus !== null && item.contains(focus));
    const at = held ? Array.from(held.item.children).indexOf(focus!) : -1;
    rows = session.objects.map(drawRow);
    list.replaceChildren(...rows.map(({ item }) => item));
    $("objects-none").hidden = rows.length > 0;
    seen = [];
    showGlass();
    showSelected();
    if (held && at >= 0) (rows.find(({ id }) => id === held.id)?.item.children[at] as HTMLElement | undefined)?.focus();
  };
  session.on("objects", showRows);
  session.on("scene", showSelected);
  session.on("selection", showSelected);
  showRows();
  return showGlass;
}
