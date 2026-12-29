// The left panel's Select (#quick-panel): what can be selected of the scene installed. Protein, Ligand, Water and Ions
// (#quick-chips), always there, those it has not greyed, their title saying why as the list of actions does; after them the
// lipids and the nucleic acid of a scene that has some; and its chains by their letters, after the word Chain (#quick-chains). A press selects
// (`select protein`), with Shift it adds to what is selected (`select selected or water`). With several ligands, Ligand opens
// a menu (ui/popup.ts): all of them, then each, one residue (session/ligands.ts).
// What is there and the lines are pure, without DOM; mountQuickPanel draws them.
import type { Scene } from "../core/scene.ts";
import { type Need, NEEDS } from "../session/actions.ts";
import { type Ligand, ligandsOf, writableName } from "../session/ligands.ts";
import type { Session } from "../session/session.ts";
import { $ } from "./dom.ts";
import { make, mountPopup, type Popup, type PopupRow } from "./popup.ts";
import { countText } from "./select_panel.ts";

/** The chains of a scene that have atoms, in the order of its chain table, each with its count and the selection that
 * names it: `chain A`, or `bychain index N` of its first atom for a name that cannot be written as one value. */
export function chainsOf(scene: Scene): { name: string; count: number; selection: string }[] {
  const { chains } = scene.header.names;
  const perChain = new Uint32Array(chains.length);
  /** The first atom of each chain (meaningful only where it has atoms). */
  const firstOfChain = new Uint32Array(chains.length);
  const index = scene.residueIndex, residueChains = scene.residueChains;
  for (let i = 0; i < scene.header.atoms; i++) {
    const c = residueChains[index[i]];
    if (perChain[c]++ === 0) firstOfChain[c] = i;
  }
  return chains.flatMap((name, k) => (perChain[k] === 0 ? [] : [{ name, count: perChain[k],
    selection: writableName(name) ? `chain ${name}` : `bychain index ${firstOfChain[k]}` }]));
}

/** A part of the scene: its words, how a sentence says it, the selection of its atoms, and how many it has. */
export interface Part {
  readonly words: string;
  readonly said: string;
  readonly selection: string;
  readonly count: number;
  /** Why there is none to select, or null. */
  readonly why: string | null;
}

/** The parts: the category of each, its words and its place in a sentence; what an action on it needs, for those always
 * there. */
const PARTS: readonly { category: string; words: string; said: string; need?: Need }[] = [
  { category: "protein", words: "Protein", said: "the protein", need: "protein" },
  { category: "ligand", words: "Ligand", said: "the ligand", need: "ligand" },
  { category: "water", words: "Water", said: "the water", need: "water" },
  { category: "ion", words: "Ions", said: "the ions", need: "ion" },
  { category: "lipid", words: "Lipids", said: "the lipids" },
  { category: "nucleic", words: "Nucleic acid", said: "the nucleic acid" },
];

/** The parts of the scene (null: nothing open), in order. */
export function partsOf(scene: Scene | null): Part[] {
  const perCategory = new Uint32Array(256);
  if (scene) for (let i = 0; i < scene.header.atoms; i++) perCategory[scene.categories[i]]++;
  return PARTS.flatMap(({ category, words, said, need }) => {
    const k = scene ? scene.header.categories.indexOf(category) : -1, count = k >= 0 ? perCategory[k] : 0;
    if (count === 0 && need === undefined) return [];
    return [{ words, said, selection: category, count, why: count > 0 ? null : NEEDS[scene ? need! : "scene"] }];
  });
}

/**
 * The line that selects a part: `select SEL`; with Shift, when there is a selection on the installed scene, `select
 * selected or SEL` (without one, as without Shift).
 */
export function partLine(selection: string, shift: boolean, selected: boolean): string {
  return shift && selected ? `select selected or ${selection}` : `select ${selection}`;
}

/** The menu of Ligand: all of them, then each by its name, with its atoms; `select` selects, or adds with Shift. */
export function ligandRows(ligands: readonly Ligand[], select: (selection: string, shift: boolean) => void): PopupRow[] {
  const row = (words: string, atoms: number, selection: string): PopupRow =>
    ({ words, end: countText(atoms, 0), run: (shift) => select(selection, shift) });
  return [row("All of them", ligands.reduce((sum, { atoms }) => sum + atoms, 0), "ligand"),
    ...ligands.map(({ name, atoms, selection }) => row(name, atoms, selection))];
}

export interface QuickPanelOptions {
  /** The installed scene and the selection: the section follows its 'scene' and 'objects' events. */
  readonly session: Session;
  /** Run a panel action's command line. */
  readonly dispatch: (line: string) => void;
}

/** Wire the section, found by its DOM ids, and subscribe it to the Session. */
export function mountQuickPanel({ session, dispatch }: QuickPanelOptions): void {
  const parts = $("quick-chips"), chains = $("quick-chains");
  /** Whether there is a selection on the installed scene: `selected` names it only then. */
  const selected = () => session.selection !== null && session.selection.scene === session.installed;
  const select = (selection: string, shift: boolean) => dispatch(partLine(selection, shift, selected()));
  /** A button that selects, titled with what it does and its line, or greyed with why. */
  const button = (className: string, words: string, said: string, count: number, selection: string, why: string | null) => {
    const made = make("button", className) as HTMLButtonElement;
    made.append(make("span", "part-words", {}, words));
    made.disabled = why !== null;
    made.title = `Select ${said} · ${why ?? `${countText(count, 0)} · select ${selection}`}`;
    return made;
  };
  const selects = (made: HTMLButtonElement, selection: string) => {
    made.addEventListener("click", (e) => select(selection, e.shiftKey));
    return made;
  };
  /** The scene drawn, and its objects then: an install, a change of the objects (which installs anew) and an object renamed
   * (the same scene, its objects' list a new one) draw it again. */
  let drawn: Scene | null | undefined;
  let named: Scene["header"]["objects"];
  /** The menu of Ligand, while there are several. */
  let menu: Popup | null = null;
  const draw = () => {
    const scene = session.installed;
    if (scene === drawn && scene?.header.objects === named) return;
    drawn = scene;
    named = scene?.header.objects;
    menu?.close();
    menu = null;
    const ligands = scene ? ligandsOf(scene) : [];
    parts.replaceChildren(...partsOf(scene).map(({ words, said, selection, count, why }) => {
      const made = button("part", words, said, count, selection, why);
      if (selection !== "ligand" || ligands.length < 2) return selects(made, selection);
      // The atoms first, as in every title here: `vitrall check` reads a part's count there.
      made.title = `Select ${said} · ${countText(count, 0)} · choose among ${ligands.length} ligands`;
      made.append(make("span", "part-more", { "aria-hidden": "true" }, "▾"));
      menu = mountPopup(made, "Ligands", () => ligandRows(ligands, select));
      return made;
    }));
    const lettered = (scene ? chainsOf(scene) : []).filter(({ name }) => name.trim() !== "");
    chains.hidden = lettered.length === 0;
    chains.replaceChildren(make("span", "chain-word", {}, "Chain"), ...lettered.map(({ name, count, selection }) =>
      selects(button("chain", name, `chain ${name}`, count, selection, null), selection)));
  };
  session.on("scene", draw);
  session.on("objects", draw);
  draw();
}
