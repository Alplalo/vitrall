// The two topics that `help` answers besides the commands: `help keys`, what the mouse and the keys do, the keys read
// from the actions that have one, and `help selections`, how a selection is written. Texts only: no DOM here.
import type { Action } from "./actions.ts";

/** A line of a topic: what is pressed or written, and what it does. */
type Entry = readonly [string, string];

/** The mouse on the view (ui/mouse.ts). */
const MOUSE: readonly Entry[] = [
  ["left drag", "turns"],
  ["right drag", "moves; the middle button and Shift+drag too"],
  ["wheel", "zooms"],
  ["click", "selects what is there: Select > A click selects says how much; on nothing, selects nothing"],
  ["Shift+click", "adds it to the selection, or takes it out"],
];

/** The keys that are no action's. */
const OTHER_KEYS: readonly Entry[] = [
  ["Ctrl+Y", "Redo the last change undone, too"],
  ["⌘", "On a Mac, does what Ctrl does"],
  ["Escape", "Closes the menu, the list or the console open; else lets go of the atom picked"],
];

/** How a selection is written, an example of each form. */
export const SELECTION_FORMS: readonly Entry[] = [
  ["all", "every atom; none: no atom"],
  ["selected", "what is selected now"],
  ["protein", "a kind of molecule: protein, nucleic, lipid, water, ion, ligand, other"],
  ["helix", "a secondary structure: helix, sheet, coil"],
  ["chain A B", "the chains A and B"],
  ["resn HIS BEN", "the residues of these names"],
  ["resi 10-20 57", "the residues of these numbers; 57 is not 57A, a range takes both"],
  ["resi 221A", "the residue of this number and letter (its insertion code), as the file writes it"],
  ["name CA C*", "the atoms of these names; C*: those that start with C"],
  ["elem Fe S", "the atoms of these elements"],
  ["index 0-99", "the atoms by their place in the scene, from 0"],
  ["object 4G73", "the atoms of an object, by its name"],
  ["pocket", "a set of yours, by its name (define pocket = SELECTION)"],
  ["protein and chain A", "both; name CA water is refused: after a value, a word of these needs `and` before it"],
  ["ligand or ion", "either"],
  ["not water", "all but it"],
  ["(ligand or ion) and chain A", "parentheses group"],
  ["within 5 of ligand", "what is 5 Å or less from it"],
  ["byres within 5 of ligand", "the whole residues of it"],
  ["bychain selected", "the whole chains of it"],
  ["bymol selected", "the whole molecules of it"],
  ["byobject selected", "the whole objects of it"],
];

/** The entries as lines, what each does in a column. */
function lines(entries: readonly Entry[]): string[] {
  const width = Math.max(...entries.map(([what]) => what.length)) + 3;
  return entries.map(([what, does]) => what.padEnd(width) + does);
}

/** `help keys`: the mouse, then each key with the titles of the actions that have it, in the catalogue's order. */
export function keysHelp(actions: readonly Action[]): string {
  const keys = new Map<string, string[]>();
  for (const { key, title } of actions) {
    if (key !== undefined) keys.set(key, [...(keys.get(key) ?? []), title]);
  }
  const said = Array.from(keys, ([key, titles]): Entry => [key, titles.join(" / ")]);
  return lines([...MOUSE, ...said, ...OTHER_KEYS]).join("\n");
}

/** `help selections`: a form on each line, an example first. */
export function selectionsHelp(): string {
  return ["A selection goes in the field at the top of the right panel, or after a command: select ligand, hide water",
    ...lines(SELECTION_FORMS)].join("\n");
}

/** The topics by their names, as registerHelpCommand takes them. */
export function helpTopics(actions: () => readonly Action[]): Readonly<Record<string, () => string>> {
  return { keys: () => keysHelp(actions()), selections: selectionsHelp };
}
