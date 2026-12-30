// The title bar's six menus, as data: which actions (session/actions.ts) each lists, in which order and in which short
// words. An action has one place in them at most. What a menu lists that is no action, the chains, the sets and the
// sessions saved, is made into rows from what there is as it opens (Listed). No DOM here: ui/menubar.ts draws them.

/** A row that runs one action. */
interface ActionRow {
  readonly kind: "action";
  readonly words: string;
  readonly id: string;
}

/** A row ticked while what the action turns on is on: it runs that action or, while it is on, its opposite (`off`). */
interface TickRow {
  readonly kind: "tick";
  readonly words: string;
  readonly id: string;
  readonly off: string;
}

/** A row that is one of several, of which one is on. */
interface ChoiceRow {
  readonly kind: "choice";
  readonly words: string;
  readonly id: string;
}

/** A row that runs a line of its own: a chain's, a set's, a session's. */
interface LineRow {
  readonly kind: "line";
  readonly words: string;
  readonly line: string;
}

/** A row that opens a menu at its side: rows of its own, or what is listed as the menu opens. */
interface SideRow {
  readonly kind: "side";
  readonly words: string;
  readonly rows: readonly Row[] | keyof Listed;
}

/** A line between two groups, and the heading of one. */
interface Separator {
  readonly kind: "separator";
}
interface Heading {
  readonly kind: "heading";
  readonly words: string;
}

export type Row = ActionRow | TickRow | ChoiceRow | LineRow | SideRow | Separator | Heading;

export interface Menu {
  readonly name: string;
  readonly rows: readonly Row[];
}

/** What the menus list as it is when one opens. */
export interface Listed {
  /** The chains of the scene shown that have a letter, each with the selection that names it. */
  readonly chains: readonly { readonly name: string; readonly selection: string }[];
  /** The names of its sets. */
  readonly sets: readonly string[];
  /** The names of the sessions saved, as the server said them last. */
  readonly sessions: readonly string[];
}

/** Why a menu at the side is greyed when it has no rows. */
export const NONE_LISTED: Readonly<Record<keyof Listed, string>> = {
  chains: "no chain has a letter", sets: "no sets here", sessions: "no sessions saved",
};

const action = (words: string, id: string): ActionRow => ({ kind: "action", words, id });
const tick = (words: string, id: string, off: string): TickRow => ({ kind: "tick", words, id, off });
const choice = (words: string, id: string): ChoiceRow => ({ kind: "choice", words, id });
const side = (words: string, rows: SideRow["rows"]): SideRow => ({ kind: "side", words, rows });
const heading = (words: string): Heading => ({ kind: "heading", words });
const separator: Separator = { kind: "separator" };

export const MENUS: readonly Menu[] = [
  { name: "File", rows: [
    action("Open…", "scene.open"),
    action("Add to this scene…", "scene.add"),
    separator,
    action("Save session…", "session.save"),
    side("Open session", "sessions"),
    separator,
    action("Save figure…", "inspector.figure"),
  ] },
  { name: "Edit", rows: [
    action("Undo", "history.undo"),
    action("Redo", "history.redo"),
    separator,
    action("Reset styles", "style.reset"),
    action("Start this scene again", "scene.again"),
  ] },
  { name: "Select", rows: [
    action("Everything", "select.all"),
    action("Nothing", "select.none"),
    separator,
    action("Protein", "select.protein"),
    action("Ligand", "select.ligand"),
    action("Water", "select.water"),
    action("Ions", "select.ions"),
    side("Chain", "chains"),
    separator,
    side("Extend to", [
      action("Residues within 5 Å", "select.near-selection"),
      action("Whole molecules", "select.molecules"),
      action("Whole chains", "select.chains"),
    ]),
    action("Widen the selection", "select.widen"),
    action("Previous selection", "select.back"),
    side("A click selects", [
      choice("What suits it", "level.auto"),
      choice("The atom", "level.atom"),
      choice("The residue", "level.residue"),
      choice("The chain", "level.chain"),
      choice("The molecule", "level.molecule"),
      choice("The object", "level.object"),
    ]),
    separator,
    action("Save as a set…", "select.save-set"),
    side("Sets", "sets"),
  ] },
  { name: "View", rows: [
    action("Show everything", "show.all"),
    action("Show only the selection", "hide.others"),
    action("Hide the selection", "hide.selection"),
    separator,
    tick("Water", "water.on", "water.off"),
    tick("Ions", "ions.on", "ions.off"),
    tick("Hydrogens", "hydrogens.on", "hydrogens.off"),
    tick("Periodic box", "box.on", "box.off"),
    separator,
    action("Zoom to everything", "zoom.all"),
    action("Zoom to the selection", "zoom.selection"),
    action("Look from the clearest side", "orient.selection"),
    action("Focus on the selection", "focus.selection"),
    tick("Clip in front", "clip.selection", "clip.off"),
    separator,
    tick("Left panel", "panel.left", "panel.left-off"),
    tick("Right panel", "panel.right", "panel.right-off"),
    tick("Sequence", "sequence.open", "sequence.close"),
    tick("Console", "console.open", "console.close"),
    tick("Only the image", "layout.clear", "layout.default"),
  ] },
  { name: "Tools", rows: [
    heading("Draw on the image"),
    tick("Interactions", "interactions.selection", "interactions.off"),
    tick("Clashes", "overlaps.on", "overlaps.off"),
    tick("Surface", "surface.protein", "surface.off"),
    tick("Residue labels", "labels.selection", "labels.off"),
    action("Distance…", "measure.distance"),
    action("Angle…", "measure.angle"),
    separator,
    heading("Objects"),
    action("Superpose…", "objects.superpose"),
    action("New object from the selection…", "objects.copy"),
    action("Rename…", "objects.rename"),
    separator,
    heading("Trajectory"),
    tick("Align on the selection", "run.align", "run.align-off"),
    tick("Keep the selection centred", "run.center", "run.center-off"),
    tick("Keep molecules whole", "run.whole", "run.whole-off"),
  ] },
  { name: "Help", rows: [
    action("Find a command…", "palette.open"),
    action("Mouse and keys", "help.keys"),
    action("How to write a selection", "help.selections"),
    action("All commands", "help.commands"),
  ] },
];

/** The rows of a menu at the side: its own, or one for each chain, set or session there is. */
export function sideRows(rows: SideRow["rows"], listed: Listed): readonly Row[] {
  if (rows === "chains") {
    return listed.chains.map(({ name, selection }) => ({ kind: "line", words: `Chain ${name}`, line: `select ${selection}` }));
  }
  if (rows === "sets") return listed.sets.map((name) => ({ kind: "line", words: name, line: `select ${name}` }));
  if (rows === "sessions") return listed.sessions.map((name) => ({ kind: "line", words: name, line: `session open ${name}` }));
  return rows;
}

/** Every id the rows name, those of the menus at the side and the opposites of the ticks among them, in order. */
export function idsOf(rows: readonly Row[]): string[] {
  return rows.flatMap((row) => {
    if (row.kind === "tick") return [row.id, row.off];
    if (row.kind === "action" || row.kind === "choice") return [row.id];
    return row.kind === "side" && typeof row.rows !== "string" ? idsOf(row.rows) : [];
  });
}
