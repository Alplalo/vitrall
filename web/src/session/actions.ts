// The catalogue of actions: the useful command lines, each with a name of its own, a human title, its group, the key that
// already does it, if one does, what it needs of the view and what it turns on. The command palette, the menus and the
// keys sheet are built from it; the command
//
//   actions [WORDS]
//
// finds them by words, and says of each why its line would be refused now, or that it is on. All the list knows of the
// view is its Facts (app/facts.ts reads them). No DOM and no GPU here.
import { COLOR_MODES, type ColorMode, type Representation, REPRESENTATION_NAMES, REPRESENTATIONS }
  from "../core/style.ts";
import { SURFACE } from "../core/surface.ts";
import { FIT_MIN_ATOMS } from "./align_commands.ts";
import type { Commands } from "./commands.ts";
import { type Level, LEVELS } from "./pick_commands.ts";

/** What a line may want and not have, each with the reason an action that needs it is greyed. */
export const NEEDS = {
  scene: "nothing is open",
  // An atom of the kind, on the scene shown.
  protein: "no protein here",
  ligand: "no ligand here",
  water: "no water here",
  ion: "no ions here",
  lipid: "no lipids here",
  /** A selection on the scene shown, of some atom. */
  selection: "needs a selection",
  earlier: "no earlier selection",
  /** Frames to go through: a trajectory's, or the steps of an optimization. */
  trajectory: "no trajectory is open",
  /** A trajectory whose frames can be fitted and wrapped: the steps of an optimization are none (analysis.ts). */
  run: "no trajectory is open",
  /** For a fit: at least FIT_MIN_ATOMS of the trajectory's own atoms selected, as `align`, `center` and `rmsd` count. */
  fit: `needs ${FIT_MIN_ATOMS} atoms of the trajectory`,
  /** A cell to draw. */
  cell: "no periodic box here",
  /** For `wrap on`: a cell with images (core/wrap.ts's isPeriodic) at the frame shown. */
  periodic: "no periodic box here",
  poses: "no poses are open",
  /** The pose shown can be kept: no object holds it, nor has the name it would take. */
  unkept: "this pose is kept already",
  /** No more protein than `surface` takes. */
  small: `no surface over ${SURFACE.maxAtoms} atoms`,
  surface: "no surface is drawn",
  /** For `wrap on`: no alignment nor centring in force, or the molecules whole already. */
  unfitted: "stop aligning the frames first",
  /** For `wrap off`: no alignment nor centring in force, or the molecules as the file has them already. */
  unfittedOff: "stop aligning the frames first",
  undo: "nothing to undo",
  redo: "nothing to redo",
} as const;
export type Need = keyof typeof NEEDS;

/** What an action may turn on: a kind of atoms shown (the base shows them and no rule touches them), the selection marks,
 * the box, the clipping plane, the interactions, the overlaps, a surface, the residue labels, the frames aligned or
 * centred, the molecules kept whole, the level a click picks at; the panel of a side, the console, only the image, and the
 * sequence. */
export type State = "water" | "ions" | "hydrogens" | "marks" | "box" | "clip" | "interactions" | "overlaps" | "surface"
  | "labels" | "aligned" | "centred" | "whole" | `level ${Level}` | "left" | "right" | "console" | "clear"
  | "sequence";

/** All the list knows of the view, as it is when it is asked. */
export interface Facts {
  /** Whether what a line needs is there. */
  has(need: Need): boolean;
  /** Whether it is on; `mixed` for the water, the ions and the hydrogens while a rule shows or hides some of them. */
  on(state: State): boolean | "mixed";
}

/** A representation's display name inside a sentence: in lower case, '&' as 'and' ('Ball & stick': 'ball and stick'). */
export function inSentence(representation: Representation): string {
  return REPRESENTATION_NAMES[representation].toLowerCase().replace(/&/g, "and");
}

/** How a sentence says a scheme colours: 'Colour the selection by chain', 'as a rainbow from N to C'. */
export const SCHEME_WORDS: Readonly<Record<ColorMode, string>> = {
  element: "by element", category: "by molecule type", chain: "by chain", ss: "by secondary structure",
  rainbow: "as a rainbow from N to C",
};

/** An action: a command line with a title. */
export interface Action {
  /** Its name, `part.what` in lower case, e.g. 'draw.licorice': unique, and stable, since what refers to it does so by
   * this. */
  id: string;
  /** A short sentence in sentence case, e.g. 'Draw the selection as licorice'. */
  title: string;
  /** The exact command line it runs, e.g. 'draw licorice, selected'. */
  line: string;
  /** Select, Show, Draw, Colour, View, Look, Scene, Playback, Poses, Objects, Figure or Interface. */
  group: string;
  /** The key that already does it, if one does. */
  key?: string;
  /** What its line needs, the one to be said first being first. */
  needs?: readonly Need[];
  /** What it turns on, if anything; the action that turns it off has none. */
  state?: State;
  /** The part of its line that the person is to write, its last place in it: chosen, it is not run, but started in the
   * console with that part selected (app/menus.ts). */
  ask?: string;
  /** What it asks for is a file: chosen, the page's file chooser opens instead. */
  files?: true;
  /** Its answer is what it is for: chosen, the console opens to show it. */
  answers?: true;
}

/** Why the action's line would be refused now, or would find no atom: the reason of the first of its needs not met, or
 * null. What only running it tells is not known here: an angle on one point, too many atoms for Focus, how many atoms a
 * selection made of the saved one finds (`selected and elem C`, `not selected`). */
export function refusal(action: Action, facts: Facts): string | null {
  const missing = action.needs?.find((n) => !facts.has(n));
  return missing === undefined ? null : NEEDS[missing];
}

/** Whether what the action turns on is on now: all of it, not mixed. */
export function isOn(action: Action, facts: Facts): boolean {
  return action.state !== undefined && facts.on(action.state) === true;
}

/** What is said beside an action now: why it would be refused, else `on` when it is on, else nothing (null). */
export function noteOf(action: Action, facts: Facts): string | null {
  return refusal(action, facts) ?? (isOn(action, facts) ? "on" : null);
}

/**
 * The catalogue, in order, with one action per look (followed by the figure's modifiers: background, outline and
 * shadows), one per skin, then the right panel's tabs and its closing, the panels, the sequence's and the console's opening
 * and closing, the layouts, the palette and the help;
 * Undo and Redo are in View. Every line is valid for the commands registered today, but one that asks, which is the
 * person's to end. Keep the pose shown's line is
 * `pose add N`, N the pose shown when the line is read (`poseShown`, a file index, or null: pose 1). `selected` is whether
 * there is a selection on the scene shown, one of no atoms included; `objects`, the names of the objects open, in order.
 * `again`, when given, is the line that starts the scene shown again (scene_commands.ts's againLine), and has its action.
 */
export function defaultActions(context: { looks: readonly string[]; skins: readonly string[];
  poseShown?: () => number | null; selected?: () => boolean; objects?: () => readonly string[];
  again?: () => string }): Action[] {
  const actions: Action[] = [];
  const add = (group: string, id: string, title: string, line: string,
    more: Omit<Action, "id" | "title" | "line" | "group"> = {}) => {
    actions.push({ id, title, line, group, ...more });
  };
  const scene = { needs: ["scene"] } as const, selection = { needs: ["scene", "selection"] } as const;
  add("Select", "select.all", "Select all atoms", "select all", scene);
  // `pick none` clears the pick and the selection: one 'nothing selected' state, not an empty selection.
  add("Select", "select.none", "Select nothing", "pick none");
  add("Select", "select.protein", "Select the protein", "select protein", { needs: ["scene", "protein"] });
  add("Select", "select.ligand", "Select the ligand", "select ligand", { needs: ["scene", "ligand"] });
  add("Select", "select.water", "Select the water", "select water", { needs: ["scene", "water"] });
  add("Select", "select.ions", "Select the ions", "select ion", { needs: ["scene", "ion"] });
  add("Select", "select.lipids", "Select the lipids", "select lipid", { needs: ["scene", "lipid"] });
  add("Select", "select.near-ligand", "Select the residues within 5 Å of the ligand", "select byres within 5 of ligand",
    { needs: ["scene", "ligand"] });
  add("Select", "select.near-selection", "Select the residues within 5 Å of the selection",
    "select byres within 5 of selected", selection);
  add("Select", "select.molecules", "Select the whole molecules of the selection", "select bymol selected", selection);
  add("Select", "select.chains", "Select the whole chains of the selection", "select bychain selected", selection);
  add("Select", "select.widen", "Widen the selection", "widen", { key: "]", ...selection });
  add("Select", "select.back", "Back to the previous selection", "select back",
    { key: "[", needs: ["scene", "earlier"] });
  add("Select", "select.save-set", "Save the selection as a set", "define set1 = selected", { ask: "set1", ...selection });
  add("Select", "select.text", "Show the selection's text", "selection", { answers: true });
  for (const level of LEVELS) {
    add("Select", `level.${level}`, `Pick level: ${level}`, `level ${level}`, { state: `level ${level}` });
  }

  add("Show", "show.selection", "Show the selection", "show selected", selection);
  add("Show", "hide.selection", "Hide the selection", "hide selected", selection);
  add("Show", "hide.others", "Show only the selection", "show only selected", selection);
  add("Show", "show.all", "Show all atoms", "show all", scene);

  for (const r of REPRESENTATIONS) {
    add("Draw", `draw.${r}`, `Draw the selection as ${inSentence(r)}`, `draw ${r}, selected`, selection);
  }
  for (const r of REPRESENTATIONS) add("Draw", `style.${r}`, `Set the base style to ${inSentence(r)}`, `style ${r}`);
  add("Draw", "thickness.usual", "Draw sticks at their usual thickness", "thickness 1");
  add("Draw", "thickness.double", "Draw sticks twice as thick", "thickness 2");

  add("Colour", "scheme.element", "Colour by element", "scheme element");
  add("Colour", "scheme.category", "Colour by category", "scheme category");
  for (const s of COLOR_MODES) {
    add("Colour", `color.${s}`, `Colour the selection ${SCHEME_WORDS[s]}`, `color ${s}, selected`, selection);
  }
  add("Colour", "color.default", "Give the selection its own colours back", "color default, selected", selection);
  add("Colour", "color.orange", "Colour the selection orange", "color orange, selected", selection);
  add("Colour", "color.carbons", "Colour the selection's carbons orange", "color orange, selected and elem C",
    selection);

  add("View", "zoom.selection", "Zoom to the selection", "zoom selected", selection);
  add("View", "zoom.all", "Zoom to all atoms", "zoom all", scene);
  add("View", "orient.selection", "Look at the selection from its clearest side", "orient selected", selection);
  add("View", "focus.selection", "Focus on the selection (ribbon, pocket, ligand)", "focus selected",
    { key: "f", ...selection });
  add("View", "figure.selection", "Figure of the selection", "figure selected", selection);
  add("View", "clip.selection", "Clip in front of the selection", "clip selected", { ...selection, state: "clip" });
  add("View", "clip.off", "Remove the clipping plane", "clip off");
  add("View", "camera.line", "Copy the camera as a line", "view", { answers: true });
  add("View", "interactions.selection", "Interactions of the selection", "interactions selected",
    { ...selection, state: "interactions" });
  add("View", "interactions.off", "Hide the interactions", "interactions off");
  add("View", "labels.selection", "Label the selection's residues", "label selected", { ...selection, state: "labels" });
  add("View", "labels.off", "Remove the residue labels", "label off");
  add("View", "labels.larger", "Make the labels larger (size 20)", "label size 20");
  add("View", "labels.usual", "Labels at their usual size (13)", "label size 13");
  // Their lines start from the selection while there is one, else from the protein: the person says to what.
  const selected = context.selected, from = () => (selected?.() ? "selected" : "protein");
  actions.push({ id: "measure.distance", title: "Measure a distance", group: "View", ask: "ligand", ...scene,
    get line() { return `distance ${from()}, ligand`; } });
  actions.push({ id: "measure.angle", title: "Measure an angle", group: "View", ask: "ligand, water", ...scene,
    get line() { return `angle ${from()}, ligand, water`; } });
  add("View", "measure.list", "List the distances and angles measured", "measures", { answers: true });
  add("View", "measure.off", "Clear the distances and angles measured", "measures off");
  add("View", "box.on", "Show the periodic box", "box on", { needs: ["scene", "cell"], state: "box" });
  add("View", "box.off", "Hide the periodic box", "box off");
  add("View", "overlaps.on", "Find the atoms that overlap (clashes)", "overlaps", { ...scene, state: "overlaps" });
  add("View", "overlaps.off", "Hide the overlaps", "overlaps off");
  add("View", "surface.protein", "Show the protein's surface", "surface protein",
    { needs: ["scene", "protein", "small"], state: "surface" });
  add("View", "surface.off", "Hide the surface", "surface off");
  const surface = { needs: ["scene", "surface"] } as const;
  add("View", "surface.by-chain", "Colour the surface by chain", "surface color chain", surface);
  add("View", "surface.by-charge", "Colour the surface by charge", "surface color charge", surface);
  add("View", "surface.by-potential", "Colour the surface by electrostatic potential", "surface color potential",
    surface);
  add("View", "surface.by-hydrophobicity", "Colour the surface by hydrophobicity", "surface color hydrophobicity",
    surface);
  add("View", "surface.by-atoms", "Colour the surface as the atoms", "surface color atoms", surface);
  // Its line names the selection's surface while there is a selection (`selected`, read as the line is), else all's: one
  // of no atoms is a selection too, whose line is then refused, never run on all.
  actions.push({ id: "opacity.surface", title: "Make the surface translucent", group: "View",
    get needs() { return (selected?.() ? selection : scene).needs; },
    get line() { return `opacity 40, ${selected?.() ? "selected" : "all"}, surface`; } });
  add("View", "opacity.atoms", "Make the selection's atoms translucent", "opacity 40, selected, atoms", selection);
  add("View", "style.reset", "Reset rules, base style and clipping plane", "reset");
  add("View", "history.undo", "Undo the last change", "undo", { key: "Ctrl+Z", needs: ["undo"] });
  add("View", "history.redo", "Redo the last change undone", "redo", { key: "Ctrl+Shift+Z", needs: ["redo"] });
  add("View", "marks.on", "Selection marks on", "marks on", { key: "g", state: "marks" });
  add("View", "marks.off", "Selection marks off", "marks off", { key: "g" });

  for (const name of context.looks) add("Look", `look.${name}`, `Look: ${name}`, `look ${name}`);
  for (const name of ["white", "black", "grey"]) {
    add("Look", `background.${name}`, `Background: ${name}`, `background ${name}`);
  }
  add("Look", "background.look", "Background: the look's own", "background look");
  add("Look", "outline.on", "Outline on", "outline on");
  add("Look", "outline.off", "Outline off", "outline off");
  add("Look", "shadows.on", "Shadows on", "shadows on");
  add("Look", "shadows.off", "Shadows off", "shadows off");

  add("Scene", "scene.open", "Open files of this computer", "open NAME", { key: "Ctrl+O", ask: "NAME", files: true });
  add("Scene", "scene.add", "Add a structure to this scene", "add 1ABC", { ask: "1ABC" });
  add("Scene", "water.on", "Show the water", "water on", { state: "water" });
  add("Scene", "water.off", "Hide the water", "water off");
  add("Scene", "ions.on", "Show the ions", "ions on", { state: "ions" });
  add("Scene", "ions.off", "Hide the ions", "ions off");
  add("Scene", "hydrogens.on", "Show the hydrogens", "hydrogens on", { state: "hydrogens" });
  add("Scene", "hydrogens.off", "Hide the hydrogens", "hydrogens off");
  // Its line names the scene shown when it is read (`again`): `open KEY fresh`, or `session open NAME` on a session's.
  const again = context.again;
  if (again) {
    actions.push({ id: "scene.again", title: "Start this scene again, as when it was first opened", group: "Scene",
      ...scene, get line() { return again(); } });
  }

  const frames = { needs: ["trajectory"] } as const, fit = ["run", "selection", "fit"] as const;
  add("Playback", "run.play", "Play the trajectory", "play", { key: "space", ...frames });
  add("Playback", "run.pause", "Pause the trajectory", "pause", { key: "space", ...frames });
  add("Playback", "run.forward", "Step one frame forward", "step 1", { key: "→", ...frames });
  add("Playback", "run.back", "Step one frame back", "step -1", { key: "←", ...frames });
  add("Playback", "run.first", "Go to the first frame", "frame 1", frames);
  add("Playback", "run.align", "Align the frames on the selection", "align selected",
    { needs: fit, state: "aligned" });
  add("Playback", "run.align-off", "Stop aligning the frames", "align off", { needs: ["run"] });
  add("Playback", "run.center", "Keep the selection's centre still", "center selected",
    { needs: fit, state: "centred" });
  add("Playback", "run.center-off", "Stop keeping the centre still", "center off", { needs: ["run"] });
  add("Playback", "run.whole", "Keep the molecules whole", "wrap on",
    { needs: ["run", "periodic", "unfitted"], state: "whole" });
  add("Playback", "run.whole-off", "Show the molecules as the file has them", "wrap off",
    { needs: ["run", "unfittedOff"] });
  add("Playback", "run.rmsd", "RMSD against the alignment's frame", "rmsd selected", { needs: fit, answers: true });

  const poses = { needs: ["poses"] } as const;
  add("Poses", "pose.next", "Show the next pose", "pose next", { key: "↓", ...poses });
  add("Poses", "pose.previous", "Show the previous pose", "pose previous", { key: "↑", ...poses });
  add("Poses", "pose.first", "Show pose 1", "pose 1", poses);
  // Its line names the pose shown when it is read (pose 1 while no pose is shown), as that of the button Keep this pose.
  const poseShown = context.poseShown;
  actions.push({ id: "pose.keep", title: "Keep the pose shown in the view", group: "Poses", needs: ["poses", "unkept"],
    get line() { return `pose add ${(poseShown?.() ?? 0) + 1}`; } });

  const answers = { answers: true } as const;
  add("Objects", "objects.list", "List the objects open", "objects", answers);
  // The first object open is the one named; of two, the second is laid on the first.
  const objects = () => context.objects?.() ?? [];
  actions.push({ id: "objects.rename", title: "Rename an object", group: "Objects", ask: "name", ...scene,
    get line() { return `rename ${objects()[0] ?? "NAME"}, name`; } });
  const laid = () => (objects().length > 1 ? `${objects()[1]} on ${objects()[0]}` : "chain B on chain A");
  actions.push({ id: "objects.superpose", title: "Superpose a structure on another", group: "Objects", ...scene,
    get line() { return `superpose ${laid()}`; }, get ask() { return laid(); } });
  add("Objects", "objects.copy", "Copy the selection to an object of its own", "object part = selected",
    { ask: "part", ...selection });
  // These lines take a name that only the person has: the action answers how they are written.
  add("Objects", "objects.open", "How to open a scene under a name of your own", "help open", answers);
  add("Objects", "objects.add", "How to add a scene under a name of your own", "help add", answers);
  add("Objects", "objects.pose", "How to add a pose under a name of your own", "help pose", answers);

  add("Figure", "figure.save", "Save a figure (PNG)", "png figure");
  add("Figure", "plate.on", "Plate: frame the figures and caption them", "plate Fig. 1");
  add("Figure", "plate.off", "Plate off", "plate off");
  add("Figure", "session.save", "Save the session", "session save session", { ask: "session", ...scene });
  add("Figure", "session.list", "List the sessions", "sessions", answers);

  for (const name of context.skins) add("Interface", `skin.${name}`, `Skin: ${name}`, `ui skin ${name}`);
  add("Interface", "skins.list", "List the skins", "ui skins", answers);
  add("Interface", "inspector.item", "Right panel: Style", "ui inspector item");
  add("Interface", "inspector.figure", "Right panel: Figure", "ui inspector figure");
  add("Interface", "inspector.close", "Close the right panel", "ui inspector close");
  for (const side of ["left", "right"] as const) {
    add("Interface", `panel.${side}`, `Show the ${side} panel`, `ui ${side} on`, { state: side });
    add("Interface", `panel.${side}-off`, `Hide the ${side} panel`, `ui ${side} off`);
  }
  add("Interface", "sequence.open", "Show the sequence", "ui sequence on", { state: "sequence" });
  add("Interface", "sequence.close", "Hide the sequence", "ui sequence off");
  add("Interface", "console.open", "Open the console", "ui dock console", { state: "console" });
  add("Interface", "console.close", "Close the console", "ui dock close");
  add("Interface", "layout.clear", "Layout: only the image", "ui layout clear", { state: "clear" });
  add("Interface", "layout.full", "Layout: full", "ui layout full");
  add("Interface", "layout.default", "Layout: default", "ui layout default");
  add("Interface", "palette.open", "Find a command", "ui palette", { key: "Ctrl+K" });
  add("Interface", "help.keys", "What the mouse and the keys do", "help keys", answers);
  add("Interface", "help.selections", "How to write a selection", "help selections", answers);
  add("Interface", "help.commands", "List every command", "help", answers);
  return actions;
}

/** The words of a text, in lower case: runs of letters, digits, '-' and '.'; any other character separates them. */
function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{Nd}.-]+/gu) ?? [];
}

/** Whether every query word is the start of one of the words. */
function everyStarts(query: readonly string[], among: readonly string[]): boolean {
  return query.every((q) => among.some((w) => w.startsWith(q)));
}

/**
 * The actions matching the query, at most `limit`: every word of the query (in any case) must be the start of a word
 * of the title, of the line or of the group. Those whose title holds every word come first, then shorter titles, then
 * the catalogue's order. A query with no words gives the first `limit` actions, in the catalogue's order.
 */
export function findActions(actions: readonly Action[], query: string, limit = 12): Action[] {
  const wanted = words(query);
  if (wanted.length === 0) return actions.slice(0, limit);
  const found: { action: Action; inTitle: boolean; index: number }[] = [];
  actions.forEach((action, index) => {
    const title = words(action.title);
    if (!everyStarts(wanted, [...title, ...words(action.line), ...words(action.group)])) return;
    found.push({ action, inTitle: everyStarts(wanted, title), index });
  });
  found.sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || a.action.title.length - b.action.title.length
    || a.index - b.index);
  return found.slice(0, limit).map((f) => f.action);
}

/** The most actions the `actions` command lists. */
const LISTED = 12;

/**
 * Register `actions [WORDS]`: the actions (read when the command runs) matching the words, as 'TITLE: LINE' joined by
 * ' · ', at most 12, one that would be refused now ending with why, ' (needs a selection)', one that is on with ' (on)';
 * or 'no action matches 'WORDS'' when none does.
 */
export function registerActionCommands(commands: Commands, actions: () => readonly Action[], facts: Facts): void {
  commands.register<string>({
    name: "actions",
    usage: "actions [WORDS]",
    summary: "Finds the actions whose title, line or group the words start, with their lines, why one would be refused "
      + "now and which are on.",
    parse: (line) => {
      const name = /\S+/.exec(line);
      return name ? line.slice(name.index + name[0].length).trim() : "";
    },
    run: (query) => {
      const found = findActions(actions(), query, LISTED);
      if (found.length === 0) return `no action matches '${query}'`;
      return found.map((a) => {
        const note = noteOf(a, facts);
        return `${a.title}: ${a.line}${note === null ? "" : ` (${note})`}`;
      }).join(" · ");
    },
  });
}
