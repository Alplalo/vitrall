import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { DEFAULT_STYLE, REPRESENTATION_NAMES, REPRESENTATIONS } from "../src/core/palette.ts";
import { createFacts } from "../src/app/facts.ts";
import { type Action, defaultActions, type Facts, findActions, isOn, type Need, NEEDS, noteOf, refusal,
  registerActionCommands, type State } from "../src/session/actions.ts";
import { registerAlignCommands } from "../src/session/align_commands.ts";
import { registerBoxCommands } from "../src/session/box_commands.ts";
import { registerClipCommands } from "../src/session/clip_commands.ts";
import { type CommandSpec, Commands, registerHelpCommand } from "../src/session/commands.ts";
import { registerFigureCommands } from "../src/session/figure_commands.ts";
import { registerFigureView } from "../src/session/figure_view_commands.ts";
import { registerFocusCommands } from "../src/session/focus_commands.ts";
import { helpTopics } from "../src/session/help_topics.ts";
import { History, registerHistoryCommands } from "../src/session/history.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { registerLabelCommands } from "../src/session/label_commands.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import { registerObjectCommands } from "../src/session/object_commands.ts";
import { registerOverlapCommands } from "../src/session/overlap_commands.ts";
import { registerPickCommands } from "../src/session/pick_commands.ts";
import { againLine, registerSceneCommands } from "../src/session/scene_commands.ts";
import { registerOrientCommand, registerSelectionCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands } from "../src/session/session_commands.ts";
import { registerSurfaceCommands } from "../src/session/surface_commands.ts";
import { registerUiCommands } from "../src/session/ui_commands.ts";
import { registerMarksCommand, registerModifierCommands, registerPlateCommand, registerThicknessCommand,
  registerViewCommands } from "../src/session/view_commands.ts";
import { registerViewLine } from "../src/session/view_line.ts";
import { registerWrapCommands } from "../src/session/wrap_commands.ts";

const GROUPS = ["Select", "Show", "Draw", "Colour", "View", "Look", "Scene", "Playback", "Poses", "Objects", "Figure",
  "Interface"];

/** A small catalogue for the ranking. */
const SMALL: Action[] = [
  { id: "select.water", title: "Select the water", line: "select water", group: "Select", needs: ["scene", "water"] },
  { id: "hide.all", title: "Hide all", line: "hide all", group: "Show" },
  { id: "water.on", title: "Show the water", line: "water on", group: "Scene", state: "water" },
  { id: "run.back", title: "Step one frame back", line: "step -1", group: "Playback", key: "←" },
  { id: "run.forward", title: "Step one frame forward", line: "step 1", group: "Playback", key: "→" },
  { id: "orbital.iso", title: "Set the isovalue", line: "iso 0.05", group: "Orbital" },
];

/** A view that has all but these needs, with these states on. */
const viewOf = (missing: readonly Need[] = [], on: readonly State[] = []): Facts => ({
  has: (need) => !missing.includes(need), on: (state) => on.includes(state) });

/** The titles of the actions found. */
function titles(actions: readonly Action[], query: string, limit?: number): string[] {
  return findActions(actions, query, limit).map((a) => a.title);
}

test("every word of the query must start a word of the title, the line or the group, in any case", () => {
  assert.deepEqual(titles(SMALL, "show water"), ["Show the water"]);
  assert.deepEqual(titles(SMALL, "WAT"), ["Show the water", "Select the water"]);
  assert.deepEqual(titles(SMALL, "ater"), []); // a word's start, not anywhere in it
  assert.deepEqual(titles(SMALL, "water on"), ["Show the water"]); // 'on' from its line
  assert.deepEqual(titles(SMALL, "scene wa"), ["Show the water"]); // 'scene' from its group
  assert.deepEqual(titles(SMALL, "select hide"), []);
});

test("words are runs of letters, digits, '-' and '.'; other characters separate them", () => {
  assert.deepEqual(titles(SMALL, "-1"), ["Step one frame back"]);
  assert.deepEqual(titles(SMALL, "step 1"), ["Step one frame forward"]); // '1' does not start '-1'
  assert.deepEqual(titles(SMALL, "0.0"), ["Set the isovalue"]);
  assert.deepEqual(titles(SMALL, "05"), []); // '0.05' is one word
  assert.deepEqual(titles(SMALL, "show,water!"), ["Show the water"]);
  const within = defaultActions({ looks: [], skins: [] });
  assert.deepEqual(titles(within, "5 å"), ["Select the residues within 5 Å of the ligand",
    "Select the residues within 5 Å of the selection"]);
});

test("matches in the title come first, then shorter titles, then the catalogue's order", () => {
  // 'Hide all' is the shortest, but its 'show' is only its group's.
  assert.deepEqual(titles(SMALL, "show"), ["Show the water", "Hide all"]);
  assert.deepEqual(titles(SMALL, "s"), ["Show the water", "Select the water", "Set the isovalue", "Step one frame back",
    "Step one frame forward", "Hide all"]);
  // Titles of the same length keep the catalogue's order.
  const same: Action[] = [
    { id: "g.b", title: "Bbb", line: "x", group: "G" },
    { id: "g.a", title: "Aaa", line: "x", group: "G" },
    { id: "g.c", title: "Cc", line: "x", group: "G" },
  ];
  assert.deepEqual(titles(same, "x"), ["Cc", "Bbb", "Aaa"]);
});

test("a query with no words gives the first actions in the catalogue's order, up to the limit", () => {
  assert.deepEqual(titles(SMALL, ""), SMALL.map((a) => a.title));
  assert.deepEqual(titles(SMALL, "  , "), SMALL.map((a) => a.title));
  assert.deepEqual(titles(SMALL, "", 2), ["Select the water", "Hide all"]);
  const catalogue = defaultActions({ looks: ["studio"], skins: ["taller"] });
  assert.ok(catalogue.length > 12);
  assert.deepEqual(findActions(catalogue, ""), catalogue.slice(0, 12));
});

test("Keep the pose shown in the view runs `pose add N` for the pose shown when its line is read", () => {
  let shown: number | null = null;
  const catalogue = defaultActions({ looks: [], skins: [], poseShown: () => shown });
  const keep = catalogue.filter((a) => a.title === "Keep the pose shown in the view");
  assert.equal(keep.length, 1);
  assert.equal(keep[0].group, "Poses");
  assert.equal(keep[0].line, "pose add 1"); // no pose shown: pose 1
  shown = 4;
  assert.equal(keep[0].line, "pose add 5");
  assert.deepEqual(findActions(catalogue, "keep pose").map((a) => a.line), ["pose add 5"]);
  assert.equal(defaultActions({ looks: [], skins: [] }).find((a) => a.title === "Keep the pose shown in the view")?.line,
    "pose add 1");
});

test("Make the surface translucent: the selection's surface at 40% while there is one, else all's", () => {
  let selected = false;
  const catalogue = defaultActions({ looks: [], skins: [], selected: () => selected });
  const glass = catalogue.filter((a) => a.title === "Make the surface translucent");
  assert.equal(glass.length, 1);
  assert.equal(glass[0].group, "View");
  assert.equal(glass[0].line, "opacity 40, all, surface");
  selected = true;
  assert.equal(glass[0].line, "opacity 40, selected, surface");
  // A selection of no atoms is one: its line, which finds none, is greyed, and never becomes all's.
  assert.equal(refusal(glass[0], viewOf(["selection"])), "needs a selection");
  assert.equal(refusal(glass[0], viewOf()), null);
  selected = false;
  assert.equal(refusal(glass[0], viewOf(["selection"])), null); // on all
  assert.equal(refusal(glass[0], viewOf(["scene", "selection"])), "nothing is open");
  assert.equal(defaultActions({ looks: [], skins: [] }).find((a) => a.title === "Make the surface translucent")?.line,
    "opacity 40, all, surface");
});

test("Make the selection's atoms translucent: the selection's atoms at 40%", () => {
  const glass = defaultActions({ looks: [], skins: [] })
    .filter((a) => a.title === "Make the selection's atoms translucent");
  assert.equal(glass.length, 1);
  assert.equal(glass[0].group, "View");
  assert.equal(glass[0].line, "opacity 40, selected, atoms");
});

test("the limit caps the matches", () => {
  assert.deepEqual(titles(SMALL, "s", 3), ["Show the water", "Select the water", "Set the isovalue"]);
  assert.deepEqual(titles(SMALL, "s", 0), []);
});

test("the default catalogue: its groups in order, one action per look and per skin, the keys", () => {
  const catalogue = defaultActions({ looks: ["studio", "flat"], skins: ["taller", "night"] });
  const groups = catalogue.map((a) => a.group).filter((g, k, all) => all.indexOf(g) === k);
  assert.deepEqual(groups, GROUPS);
  assert.deepEqual(catalogue.filter((a) => a.group === "Look").map((a) => [a.title, a.line]),
    [["Look: studio", "look studio"], ["Look: flat", "look flat"], ["Background: white", "background white"],
      ["Background: black", "background black"], ["Background: grey", "background grey"],
      ["Background: the look's own", "background look"], ["Outline on", "outline on"], ["Outline off", "outline off"],
      ["Shadows on", "shadows on"], ["Shadows off", "shadows off"]]);
  assert.deepEqual(catalogue.filter((a) => a.group === "Interface").map((a) => a.line),
    ["ui skin taller", "ui skin night", "ui skins", "ui inspector item", "ui inspector figure", "ui inspector close",
      "ui left on", "ui left off", "ui right on", "ui right off", "ui sequence on", "ui sequence off",
      "ui dock console", "ui dock close", "ui layout clear",
      "ui layout full", "ui layout default", "ui palette", "help keys", "help selections", "help"]);
  assert.deepEqual(catalogue.filter((a) => a.key !== undefined).map((a) => [a.line, a.key]),
    [["widen", "]"], ["select back", "["], ["focus selected", "f"], ["undo", "Ctrl+Z"], ["redo", "Ctrl+Shift+Z"],
      ["marks on", "g"], ["marks off", "g"], ["open NAME", "Ctrl+O"], ["play", "space"], ["pause", "space"],
      ["step 1", "→"], ["step -1", "←"], ["pose next", "↓"], ["pose previous", "↑"], ["ui palette", "Ctrl+K"]]);
  assert.equal(new Set(catalogue.map((a) => a.line)).size, catalogue.length);
  for (const a of catalogue) assert.match(a.title, /^\p{Lu}/u, a.title);
  assert.ok(catalogue.some((a) => a.title === "Draw the selection as licorice" && a.line === "draw licorice, selected"));
  assert.ok(catalogue.some((a) => a.title === "Go to the first frame" && a.line === "frame 1"));
  assert.ok(catalogue.some((a) => a.title === "Reset rules, base style and clipping plane" && a.line === "reset"));
  assert.ok(!catalogue.some((a) => a.title === "Remove every style rule"));
  assert.deepEqual(catalogue.filter((a) => a.group === "Draw").map((a) => a.line),
    ["draw spacefill, selected", "draw licorice, selected", "draw ballstick, selected", "draw cartoon, selected",
      "style spacefill", "style licorice", "style ballstick", "style cartoon", "thickness 1", "thickness 2"]);
  for (const [group, title, line] of [
    ["Draw", "Draw the selection as cartoon", "draw cartoon, selected"],
    ["Draw", "Set the base style to cartoon", "style cartoon"],
    ["Show", "Show only the selection", "show only selected"],
    ["Select", "Select the residues within 5 Å of the selection", "select byres within 5 of selected"],
    ["Select", "Select the whole molecules of the selection", "select bymol selected"],
    ["Select", "Select the whole chains of the selection", "select bychain selected"],
    ["Colour", "Colour the selection's carbons orange", "color orange, selected and elem C"],
    ["Select", "Pick level: molecule", "level molecule"],
    ["Select", "Select nothing", "pick none"],
    ["Figure", "Save a figure (PNG)", "png figure"],
    ["Figure", "Save the session", "session save session"],
    ["Figure", "List the sessions", "sessions"],
    ["View", "Focus on the selection (ribbon, pocket, ligand)", "focus selected"],
    ["View", "Figure of the selection", "figure selected"],
    ["View", "Look at the selection from its clearest side", "orient selected"],
    ["View", "Clip in front of the selection", "clip selected"],
    ["View", "Remove the clipping plane", "clip off"],
    ["View", "Copy the camera as a line", "view"],
    ["View", "Interactions of the selection", "interactions selected"],
    ["View", "Hide the interactions", "interactions off"],
    ["View", "Measure a distance", "distance protein, ligand"],
    ["View", "Measure an angle", "angle protein, ligand, water"],
    ["View", "List the distances and angles measured", "measures"],
    ["View", "Clear the distances and angles measured", "measures off"],
    ["View", "Show the periodic box", "box on"],
    ["View", "Hide the periodic box", "box off"],
    ["View", "Find the atoms that overlap (clashes)", "overlaps"],
    ["View", "Hide the overlaps", "overlaps off"],
    ["View", "Show the protein's surface", "surface protein"],
    ["View", "Hide the surface", "surface off"],
    ["View", "Colour the surface by charge", "surface color charge"],
    ["View", "Colour the surface by electrostatic potential", "surface color potential"],
    ["View", "Colour the surface by hydrophobicity", "surface color hydrophobicity"],
    ["View", "Colour the surface as the atoms", "surface color atoms"],
    ["Playback", "Keep the selection's centre still", "center selected"],
    ["View", "Undo the last change", "undo"],
    ["View", "Redo the last change undone", "redo"],
  ]) {
    assert.ok(catalogue.some((a) => a.group === group && a.title === title && a.line === line), title);
  }
});

test("Select nothing clears the selection with `pick none`: one action, no empty selection", () => {
  const catalogue = defaultActions({ looks: [], skins: [] });
  assert.deepEqual(catalogue.filter((a) => a.title === "Select nothing").map((a) => [a.group, a.line]),
    [["Select", "pick none"]]);
  assert.deepEqual(catalogue.filter((a) => a.line === "pick none").map((a) => a.title), ["Select nothing"]);
  assert.ok(!catalogue.some((a) => a.line === "select none"));
});

test("the Draw group follows REPRESENTATIONS and their display names", () => {
  const draw = defaultActions({ looks: [], skins: [] }).filter((a) => a.group === "Draw");
  const named = (r: (typeof REPRESENTATIONS)[number]) => REPRESENTATION_NAMES[r].toLowerCase().replace(/&/g, "and");
  assert.deepEqual(draw.map((a) => [a.title, a.line]), [
    ...REPRESENTATIONS.map((r) => [`Draw the selection as ${named(r)}`, `draw ${r}, selected`]),
    ...REPRESENTATIONS.map((r) => [`Set the base style to ${named(r)}`, `style ${r}`]),
    ["Draw sticks at their usual thickness", "thickness 1"],
    ["Draw sticks twice as thick", "thickness 2"],
  ]);
  assert.ok(draw.some((a) => a.title === "Set the base style to ball and stick" && a.line === "style ballstick"));
});

test("the Colour group colours the selection by each scheme", () => {
  const colour = defaultActions({ looks: [], skins: [] }).filter((a) => a.title.startsWith("Colour the selection ")
    && a.line.endsWith(", selected") && !a.line.startsWith("color orange"));
  assert.deepEqual(colour.map((a) => [a.group, a.title, a.line]), [
    ["Colour", "Colour the selection by element", "color element, selected"],
    ["Colour", "Colour the selection by molecule type", "color category, selected"],
    ["Colour", "Colour the selection by chain", "color chain, selected"],
    ["Colour", "Colour the selection by secondary structure", "color ss, selected"],
    ["Colour", "Colour the selection as a rainbow from N to C", "color rainbow, selected"],
  ]);
});

test("Start this scene again runs the line of the scene shown when its line is read: a session's by its session", () => {
  let key = "mio";
  const title = "Start this scene again, as when it was first opened";
  const catalogue = defaultActions({ looks: [], skins: [], again: () => againLine(key, ["fig1.vitrall"]) });
  const again = catalogue.filter((a) => a.title === title);
  assert.deepEqual(again.map((a) => [a.group, a.line]), [["Scene", "open mio fresh"]]);
  key = "fig1.vitrall";
  assert.equal(again[0].line, "session open fig1");
  assert.deepEqual(findActions(catalogue, "start again").map((a) => a.title), [title]);
});

test("every action has a name of its own, `part.what` in lower case, and the names stay what they are", () => {
  const catalogue = defaultActions({ looks: ["studio", "flat"], skins: ["taller", "night"], again: () => "open" });
  const ids = catalogue.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z]+(-[a-z]+)*\.[a-z]+(-[a-z]+)*$/);
  const lines = new Map(catalogue.map((a) => [a.id, a.line]));
  for (const [id, line] of [["water.on", "water on"], ["zoom.selection", "zoom selected"], ["surface.protein", "surface protein"],
    ["level.residue", "level residue"], ["draw.cartoon", "draw cartoon, selected"], ["history.undo", "undo"],
    ["look.studio", "look studio"], ["skin.night", "ui skin night"], ["scene.again", "open"], ["pose.keep", "pose add 1"],
    ["opacity.surface", "opacity 40, all, surface"]]) assert.equal(lines.get(id), line, id);
  // As many titles: Ctrl+K tells its rows apart by them.
  assert.equal(new Set(catalogue.map((a) => a.title)).size, catalogue.length);
});

test("the actions of the ions, the labels, the centring and the whole molecules", () => {
  const catalogue = defaultActions({ looks: [], skins: [] });
  assert.deepEqual(["select ion", "label off", "center off", "wrap on", "wrap off"].map((line) => {
    const a = catalogue.find((one) => one.line === line);
    return a && [a.group, a.id, a.title];
  }), [["Select", "select.ions", "Select the ions"], ["View", "labels.off", "Remove the residue labels"],
    ["Playback", "run.center-off", "Stop keeping the centre still"], ["Playback", "run.whole", "Keep the molecules whole"],
    ["Playback", "run.whole-off", "Show the molecules as the file has them"]]);
});

test("each need has its reason; an action is refused for the first of its needs not met", () => {
  assert.deepEqual(NEEDS, { scene: "nothing is open", protein: "no protein here", ligand: "no ligand here",
    water: "no water here", ion: "no ions here", lipid: "no lipids here", selection: "needs a selection",
    earlier: "no earlier selection", trajectory: "no trajectory is open", run: "no trajectory is open",
    fit: "needs 3 atoms of the trajectory", cell: "no periodic box here", periodic: "no periodic box here",
    poses: "no poses are open", unkept: "this pose is kept already", small: "no surface over 50000 atoms",
    surface: "no surface is drawn",
    unfitted: "stop aligning the frames first", unfittedOff: "stop aligning the frames first",
    undo: "nothing to undo", redo: "nothing to redo" });
  const wanting = (needs?: readonly Need[]): Action => ({ id: "a.b", title: "A", line: "a", group: "G", needs });
  for (const need of Object.keys(NEEDS) as Need[]) {
    assert.equal(refusal(wanting([need]), viewOf([need])), NEEDS[need]);
    assert.equal(refusal(wanting([need]), viewOf()), null);
    // Each is wanted by some action.
    assert.ok(defaultActions({ looks: [], skins: [] }).some((a) => a.needs?.includes(need)), need);
  }
  const both = wanting(["ligand", "selection"]);
  assert.equal(refusal(both, viewOf(["selection", "ligand"])), "no ligand here");
  assert.equal(refusal(both, viewOf(["selection"])), "needs a selection");
  assert.equal(refusal(wanting(), viewOf(Object.keys(NEEDS) as Need[])), null);
});

test("what each line that acts on something needs, the first to be said first", () => {
  const catalogue = defaultActions({ looks: [], skins: [], again: () => "open", selected: () => true });
  const why = (id: string, missing: readonly Need[]) => refusal(catalogue.find((a) => a.id === id)!, viewOf(missing));
  for (const a of catalogue) {
    if (/\bselected\b/.test(a.line) && !["opacity.surface", "measure.distance", "measure.angle"].includes(a.id)) {
      assert.equal(refusal(a, viewOf(["selection"])), "needs a selection", a.id);
    }
    // What puts something away, or only says it, never is.
    if (/^(surface|label|clip|box|overlaps|interactions|measures|marks|plate) off$|^(view|sessions|objects|help .*)$/.test(a.line)) {
      assert.equal(a.needs, undefined, a.id);
    }
  }
  assert.equal(why("zoom.selection", ["scene", "selection"]), "nothing is open");
  // What a measure is from and to is the person's to write: a scene is enough.
  assert.deepEqual([["scene", "selection"], ["selection", "ligand", "protein"]].map((m) => why("measure.angle", m as Need[])),
    ["nothing is open", null]);
  for (const id of ["run.align", "run.center", "run.rmsd"]) {
    assert.deepEqual([["run", "selection", "fit"], ["selection", "fit"], ["fit"]].map((m) => why(id, m as Need[])),
      ["no trajectory is open", "needs a selection", "needs 3 atoms of the trajectory"], id);
  }
  assert.equal(why("run.whole", ["periodic", "unfitted"]), "no periodic box here");
  assert.equal(why("run.whole", ["unfitted"]), "stop aligning the frames first");
  assert.equal(why("run.whole-off", ["periodic", "unfitted"]), null); // it needs no cell
  // A cell to draw and one with images are told apart.
  assert.deepEqual(["box.on", "run.whole"].map((id) => why(id, ["cell"])), ["no periodic box here", null]);
  assert.deepEqual(["box.on", "run.whole"].map((id) => why(id, ["periodic"])), [null, "no periodic box here"]);
  assert.deepEqual([["poses", "unkept"], ["unkept"]].map((m) => why("pose.keep", m as Need[])),
    ["no poses are open", "this pose is kept already"]);
  assert.deepEqual([["scene", "protein", "small"], ["protein", "small"], ["small"]].map((m) => why("surface.protein",
    m as Need[])), ["nothing is open", "no protein here", "no surface over 50000 atoms"]);
  // The steps of an optimization are gone through, and not aligned: no atom is a trajectory's.
  assert.deepEqual(["run.play", "run.first", "run.align", "run.center-off", "run.whole"].map((id) => why(id, ["run", "fit"])),
    [null, null, "no trajectory is open", "no trajectory is open", "no trajectory is open"]);
});

test("what is on is marked by the action that turns it on, and by no other", () => {
  const catalogue = defaultActions({ looks: ["studio"], skins: ["taller"] });
  const states = ["water", "ions", "hydrogens", "marks", "box", "clip", "interactions", "overlaps", "surface", "labels",
    "aligned", "centred", "whole", "level auto", "level atom", "level residue", "level chain", "level molecule",
    "level object", "left", "right", "console", "clear"] as const;
  assert.deepEqual(states.map((state) => catalogue.filter((a) => isOn(a, viewOf([], [state]))).map((a) => a.id)), [
    ["water.on"], ["ions.on"], ["hydrogens.on"], ["marks.on"], ["box.on"], ["clip.selection"],
    ["interactions.selection"], ["overlaps.on"], ["surface.protein"], ["labels.selection"], ["run.align"],
    ["run.center"], ["run.whole"], ["level.auto"], ["level.atom"], ["level.residue"], ["level.chain"],
    ["level.molecule"], ["level.object"], ["panel.left"], ["panel.right"], ["console.open"], ["layout.clear"]]);
  assert.ok(!catalogue.some((a) => isOn(a, viewOf())));
  // Some of it shown is not on.
  assert.equal(noteOf(catalogue.find((a) => a.id === "water.on")!, { has: () => true, on: () => "mixed" }), null);
  // Why one would be refused is said before that it is on.
  const clip = catalogue.find((a) => a.id === "clip.selection")!;
  assert.deepEqual([noteOf(clip, viewOf(["selection"], ["clip"])), noteOf(clip, viewOf([], ["clip"])), noteOf(clip, viewOf())],
    ["needs a selection", "on", null]);
});

test("the actions that ask: their lines start from what is open and selected, and the part to write is in them", () => {
  const open = { names: [] as string[], selected: false };
  const catalogue = defaultActions({ looks: [], skins: [], objects: () => open.names, selected: () => open.selected });
  const asked = () => catalogue.filter((a) => a.ask !== undefined).map((a) => [a.id, a.line, a.ask]);
  assert.deepEqual(asked(), [["select.save-set", "define set1 = selected", "set1"],
    ["measure.distance", "distance protein, ligand", "ligand"], ["measure.angle", "angle protein, ligand, water", "ligand, water"],
    ["scene.open", "open NAME", "NAME"], ["scene.add", "add 1ABC", "1ABC"], ["objects.rename", "rename NAME, name", "name"],
    ["objects.superpose", "superpose chain B on chain A", "chain B on chain A"],
    ["objects.copy", "object part = selected", "part"], ["session.save", "session save session", "session"]]);
  Object.assign(open, { names: ["name", "4G73", "lig"], selected: true });
  const line = (id: string) => catalogue.find((a) => a.id === id)!;
  assert.deepEqual(["measure.distance", "measure.angle", "objects.rename", "objects.superpose"].map((id) => line(id).line),
    ["distance selected, ligand", "angle selected, ligand, water", "rename name, name", "superpose 4G73 on name"]);
  for (const a of catalogue) if (a.ask !== undefined) assert.ok(a.line.includes(a.ask) && a.ask !== "", a.id);
  // One alone asks for a file.
  assert.deepEqual(catalogue.filter((a) => a.files).map((a) => a.id), ["scene.open"]);
  assert.ok(!catalogue.some((a) => a.line === "help rename" || a.line === "help object"));
});

test("the actions whose answer is what they are for: they say something and change nothing", () => {
  const catalogue = defaultActions({ looks: [], skins: [] });
  assert.deepEqual(catalogue.filter((a) => a.answers).map((a) => a.line), ["selection", "view", "measures", "rmsd selected",
    "objects", "help open", "help add", "help pose", "sessions", "ui skins", "help keys", "help selections", "help"]);
  assert.equal(catalogue.find((a) => a.id === "run.rmsd")?.title, "RMSD against the alignment's frame");
});

/** A Commands with only the actions command, over the catalogue given, on this view (one with all, and nothing on). */
function actionsCommand(actions: readonly Action[], facts = viewOf()) {
  const commands = new Commands();
  registerActionCommands(commands, () => actions, facts);
  return (line: string) => commands.dispatch(line, "console");
}

test("actions WORDS answers the matches as 'TITLE: LINE', joined by ' · '", () => {
  const run = actionsCommand(SMALL);
  assert.deepEqual(run("actions water"),
    { ok: true, text: "Show the water: water on · Select the water: select water" });
  assert.deepEqual(run("  ACTIONS   Show  "), { ok: true, text: "Show the water: water on · Hide all: hide all" });
  assert.deepEqual(run("actions"), { ok: true, text: SMALL.map((a) => `${a.title}: ${a.line}`).join(" · ") });
});

test("actions says why a line would be refused now, and what is on", () => {
  assert.deepEqual(actionsCommand(SMALL, viewOf(["water"], ["water"]))("actions water"),
    { ok: true, text: "Show the water: water on (on) · Select the water: select water (no water here)" });
  const run = actionsCommand(defaultActions({ looks: [], skins: [] }), viewOf(["selection"]));
  assert.deepEqual(run("actions zoom"),
    { ok: true, text: "Zoom to all atoms: zoom all · Zoom to the selection: zoom selected (needs a selection)" });
});

test("actions answers at most 12 matches", () => {
  const catalogue = defaultActions({ looks: ["studio"], skins: ["taller"] });
  const run = actionsCommand(catalogue);
  const all = run("actions");
  assert.ok(all?.ok);
  assert.deepEqual(all.text.split(" · "), catalogue.slice(0, 12).map((a) => `${a.title}: ${a.line}`));
  const licorice = run("actions licorice");
  assert.ok(licorice?.ok);
  // Two titles of the same length, in the catalogue's order.
  assert.deepEqual(licorice.text.split(" · "), ["Draw the selection as licorice: draw licorice, selected",
    "Set the base style to licorice: style licorice"]);
});

test("actions says when no action matches", () => {
  const run = actionsCommand(SMALL);
  assert.deepEqual(run("actions nope"), { ok: true, text: "no action matches 'nope'" });
  assert.deepEqual(run("actions  show   nope "), { ok: true, text: "no action matches 'show   nope'" });
  assert.deepEqual(actionsCommand([])("actions"), { ok: true, text: "no action matches ''" });
});

/**
 * A Commands that records each line a command's parser accepted: a line it holds parsed, so that any error its
 * dispatch then comes to was thrown when running it, not when reading it.
 */
class ParsingCommands extends Commands {
  readonly parsed: string[] = [];

  override register<A>(spec: CommandSpec<A>): void {
    super.register<A>({ ...spec, parse: (line) => {
      const args = spec.parse(line);
      this.parsed.push(line);
      return args;
    } });
  }
}

/** The errors of a command that wants a scene, a selection on it (or an earlier one), a trajectory, poses, or a
 * change to undo or redo: thrown only when running. */
const WANTS = ["no scene is shown", "there is no selection", "no earlier selection", "no trajectory is open",
  "no poses are open", "nothing to undo", "nothing to redo", "align needs a trajectory open",
  "rmsd needs a trajectory open", "center needs a trajectory open", "wrap needs a trajectory open",
  "no periodic box here", "no surface: `surface SEL` draws one"];

test("every line of the default catalogue is read by the real commands, and those they refuse are those greyed", () => {
  // The real command modules, with hosts holding no scene, no selection, no trajectory and no poses.
  const commands = new ParsingCommands();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const none = () => undefined;
  registerSelectionCommands(commands, { session, addRule: none, removeRule: none, resetRules: none, zoomTo: none,
    drawnAtoms: () => new Float32Array(0), describeSetting: () => "" });
  registerOrientCommand(commands, { session, camera: new Camera(), occluders: () => new Float32Array(0) });
  registerViewCommands(commands, { session, changeStyle: none, changeLook: none, looks: ["studio"] });
  registerThicknessCommand(commands, { session, changeStyle: none });
  registerModifierCommands(commands, { session, changeModifiers: none, look: () => undefined });
  registerPlateCommand(commands, { session, changeModifiers: none });
  registerMarksCommand(commands, { marks: () => true, setMarks: none });
  registerUiCommands(commands, { skins: ["taller"], current: () => "taller", loaded: () => "taller",
    applySkin: none, openPalette: () => "", closePalette: none,
    inspector: () => "inspector rail, closed", showInspector: () => "inspector rail, closed",
    dock: () => "dock closed", showDock: () => "dock closed", layout: () => "layout default",
    setLayout: () => "layout default", panel: () => "left panel on", sequence: () => "sequence off" });
  registerSceneCommands(commands, { scenes: ["membrane"], open: none,
    playback: { trajectory: null, seekTo: () => Promise.resolve(null), step: none, setPlaying: none },
    poses: { browser: null, order: "file", start: none, add: () => Promise.reject(new Error("none")) }, objects: [],
    orbitals: () => null, chooseOrbital: none, chooseIso: none, error: none });
  registerObjectCommands(commands, { scenes: [{ name: "membrane", kind: "structure" }], objects: [], add: none,
    close: none, rename: none, setVisible: none, frame: () => null, pose: () => null });
  registerActionCommands(commands, () => [], viewOf());
  registerHelpCommand(commands, helpTopics(() => []));
  registerFigureView(commands, { session, labels: () => 0, measures: () => 0, ribbons: () => null, covered: () => null },
    registerFocusCommands(commands, { session }));
  registerClipCommands(commands, { session, camera: new Camera(), drawnAtoms: () => new Float32Array(0) });
  registerViewLine(commands, { camera: new Camera(), reach: () => 0 });
  registerPickCommands(commands, { session, level: "auto" });
  registerFigureCommands(commands, { capture: () => Promise.resolve(new Blob([])),
    post: () => Promise.resolve({ saved: "/inbox/figure.png" }), aspect: () => 16 / 9 });
  const interactions = registerInteractionCommands(commands, { session,
    ask: () => Promise.reject(new Error("no engine")) });
  const history = new History({ read: () => ({ style: session.style, look: session.look, rules: session.rules,
    labels: [], front: null }), apply: none });
  registerHistoryCommands(commands, history);
  const labels = registerLabelCommands(commands, { session });
  registerMeasureCommands(commands, { session });
  const overlaps = registerOverlapCommands(commands, { session });
  const surface = registerSurfaceCommands(commands, { session, colors: () => new Uint32Array(0), draw: none });
  const align = registerAlignCommands(commands, { session, trajectory: () => null,
    frame: () => Promise.reject(new Error("none")), redraw: none });
  const wrap = registerWrapCommands(commands, { trajectory: () => null, fitted: () => false, redraw: none });
  const box = registerBoxCommands(commands, { session, trajectory: () => null, motion: () => null });
  const facts = createFacts(() => ({ session, playback: { trajectory: null }, poses: { browser: null },
    analysis: { align, ownAtoms: () => null, wrap, box, interactions, overlaps }, surface, labels, history, camera: { front: null },
    marks: true, level: "auto", sequence: false, page: { left: true, right: true, console: false, clear: false } }));
  const noLines = () => [];
  registerSessionCommands(commands, { session, docking: () => null, scenes: () => [],
    lines: { interactions: noLines, surface: noLines, labels: noLines, measures: noLines, fit: noLines, box: noLines,
      view: noLines, clip: noLines },
    dispatch: (line) => ({ result: commands.dispatch(line, "console"), load: null }), baseline: none,
    save: () => Promise.resolve({ saved: "/inbox/session.vitrall" }), read: () => Promise.resolve(null),
    list: () => Promise.resolve([]) });

  // A line is read when its command's parser returned (it is then in commands.parsed): an unknown command or a parse
  // error never gets there. Once read, a line may still fail when it runs, but only for want of a scene, a selection
  // (or an earlier one), a trajectory or poses, which these hosts do not hold.
  for (const action of defaultActions({ looks: ["studio"], skins: ["taller"], again: () => againLine("membrane", []) })) {
    if (action.ask !== undefined) continue; // the person's to end: it is not run as it is
    const { id, line } = action, why = refusal(action, facts);
    const result = commands.dispatch(line, "console");
    // (No scene is shown to start again: the line given here is of one the host lists.)
    if (id !== "scene.again") assert.equal(why === null, result?.ok, `${id}: ${why}, and '${line}' ${JSON.stringify(result)}`);
    assert.ok(result, line);
    assert.equal(commands.parsed.at(-1), line, `'${line}' was not read: ${JSON.stringify(result)}`);
    if (!result.ok) assert.ok(WANTS.includes(result.message), `'${line}' failed: ${result.message}`);
  }
  // `selected` combined is read; it fails when it runs, for want of a selection, at the word.
  assert.deepEqual(commands.dispatch("hide not selected", "console"),
    { ok: false, position: 9, message: "there is no selection" });
  assert.equal(commands.parsed.at(-1), "hide not selected");
  // A line its command cannot read is caught as such.
  const before = commands.parsed.length;
  assert.equal(commands.dispatch("hide selected selected", "console")?.ok, false);
  assert.equal(commands.dispatch("draw licorice selected", "console")?.ok, false);
  assert.equal(commands.dispatch("nope", "console")?.ok, false);
  assert.equal(commands.parsed.length, before);
});
