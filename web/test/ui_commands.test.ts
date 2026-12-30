import assert from "node:assert/strict";
import { test } from "node:test";
import { Commands } from "../src/session/commands.ts";
import { type Action, defaultActions, findActions } from "../src/session/actions.ts";
import { paletteAnswer, registerUiCommands, type UiHost } from "../src/session/ui_commands.ts";
import { dockAnswer } from "../src/ui/dock.ts";
import { inspectorAnswer, type InspectorTab } from "../src/ui/inspector.ts";

/** A small catalogue for the palette. */
const ACTIONS: Action[] = [
  { id: "select.water", title: "Select the water", line: "select water", group: "Select" },
  { id: "draw.licorice", title: "Draw the selection as licorice", line: "draw licorice, selected", group: "Draw" },
  { id: "style.licorice", title: "Set the base style to licorice", line: "style licorice", group: "Draw" },
];

/** A host knowing the skins given, the current one first unless named, with the loaded one given, that records each
 * skin applied (and makes it current), each palette opening (its query) and closing (null), and each choice of the right
 * panel's (its answers web/src/ui/inspector.ts's), each dock choice (the console open or
 * not, as web/src/ui/dock.ts says it, on a scene without frames at first) and each layout set (the full one opening the
 * console). */
function fakeHost(skins: string[] = ["taller"], loaded: string | null = "taller", current = skins[0]) {
  const applied: string[] = [];
  const palette: (string | null)[] = [];
  const shown: string[] = [];
  const docked: string[] = [];
  const layouts: string[] = [];
  let skin = current;
  let tab: InspectorTab = "item";
  let open = false, frames = false;
  let layout = "default";
  const panels = { left: true, right: true };
  let sequence = false;
  const host: UiHost = {
    skins,
    current: () => skin,
    loaded: () => loaded,
    applySkin: (name) => {
      applied.push(name);
      skin = name;
    },
    openPalette: (query) => {
      palette.push(query);
      const found = findActions(ACTIONS, query, 12);
      return paletteAnswer(query, found.length, found[0]?.title ?? "");
    },
    closePalette: () => { palette.push(null); },
    inspector: () => inspectorAnswer(panels.right, tab),
    showInspector: (what) => {
      shown.push(what);
      panels.right = what === "item" || what === "figure";
      if (what === "item" || what === "figure") tab = what;
      return inspectorAnswer(panels.right, tab);
    },
    dock: () => dockAnswer(open),
    showDock: (what) => {
      docked.push(what);
      if (what === "timeline") return frames ? dockAnswer(open) : null;
      open = what === "console";
      return dockAnswer(open);
    },
    layout: () => `layout ${layout}`,
    setLayout: (name) => {
      layouts.push(name);
      layout = name;
      if (name === "full") open = true;
      return `layout ${name}`;
    },
    panel: (side, on) => {
      if (on !== null) panels[side] = on;
      return `${side} panel ${panels[side] ? "on" : "off"}`;
    },
    sequence: (on) => {
      if (on !== null) sequence = on;
      return `sequence ${sequence ? "on" : "off"}`;
    },
  };
  const commands = new Commands();
  registerUiCommands(commands, host);
  return { commands, applied, palette, shown, docked, layouts,
    run: (line: string) => commands.dispatch(line, "console"),
    /** A scene installed, with frames or without. */
    scene: (withFrames: boolean) => { frames = withFrames; } };
}

/** The error a line comes to. */
function error(message: string, position: number) {
  return { ok: false, message, position };
}

test("ui is the one command registered", () => {
  assert.deepEqual(fakeHost().commands.names(), ["ui"]);
});

test("ui skins lists the skins known, the current one marked", () => {
  assert.deepEqual(fakeHost().run("ui skins"), { ok: true, text: "taller (current)" });
  const { run } = fakeHost(["taller", "night", "paper"], "night", "night");
  assert.deepEqual(run("ui skins"), { ok: true, text: "taller, night (current), paper" });
  assert.deepEqual(run("  UI  Skins "), { ok: true, text: "taller, night (current), paper" });
  assert.deepEqual(run("ui skins night"), error("'ui skins' takes no value, found 'night'", 9));
});

test("ui skin says the skin current, and whether its tokens have loaded", () => {
  assert.deepEqual(fakeHost().run("ui skin"), { ok: true, text: "skin taller (loaded)" });
  assert.deepEqual(fakeHost(["taller"], null).run("ui skin"), { ok: true, text: "skin taller (loading)" });
  assert.deepEqual(fakeHost(["taller", "night"], "taller", "night").run("ui skin "),
    { ok: true, text: "skin night (loading)" });
});

test("ui skin NAME applies a skin known, in any case", () => {
  const { run, applied } = fakeHost(["taller", "night"]);
  assert.deepEqual(run("ui skin taller"), { ok: true, text: "skin taller" });
  assert.deepEqual(run("ui SKIN Night"), { ok: true, text: "skin night" });
  assert.deepEqual(applied, ["taller", "night"]);
  assert.deepEqual(run("ui skins"), { ok: true, text: "taller, night (current)" });
});

test("ui skin NAME refuses an unknown skin and extra words", () => {
  const { run, applied } = fakeHost();
  assert.deepEqual(run("ui skin nope"), error("unknown skin 'nope': taller", 8));
  assert.deepEqual(fakeHost(["taller", "night"]).run("ui skin x"), error("unknown skin 'x': taller, night", 8));
  assert.deepEqual(run("ui skin taller now"), error("'ui skin' takes one value, found 'now'", 15));
  assert.deepEqual(run("ui skin nope now"), error("unknown skin 'nope': taller", 8));
  assert.deepEqual(applied, []);
});

test("ui sequence opens the sequence, closes it, or says it", () => {
  const { run } = fakeHost();
  assert.deepEqual(run("ui sequence"), { ok: true, text: "sequence off" });
  assert.deepEqual(run("ui sequence ON"), { ok: true, text: "sequence on" });
  assert.deepEqual(run("ui sequence"), { ok: true, text: "sequence on" });
  assert.deepEqual(run("ui sequence off"), { ok: true, text: "sequence off" });
  assert.deepEqual(run("ui sequence maybe"), error("'ui sequence' takes on or off", 12));
});

test("ui alone, or with an unknown subcommand, lists the subcommands", () => {
  const { run } = fakeHost();
  assert.deepEqual(run("ui"), error("'ui' needs skin, skins, palette, inspector, dock, layout, left, right or sequence", 2));
  assert.deepEqual(run("ui  "), error("'ui' needs skin, skins, palette, inspector, dock, layout, left, right or sequence", 4));
  assert.deepEqual(run("ui layouts"), error("'ui' needs skin or skins", 3));
  assert.deepEqual(run("ui docks"), error("'ui' needs skin or skins", 3));
  assert.deepEqual(run("ui skinz"), error("'ui' needs skin or skins", 3));
  assert.deepEqual(run("ui themes"), error("'ui' needs skin or skins", 3));
  assert.deepEqual(run("ui inspectors"), error("'ui' needs skin or skins", 3));
});

test("ui inspector says the tab the right panel shows, or that it is hidden", () => {
  const { run } = fakeHost();
  assert.deepEqual(run("ui inspector"), { ok: true, text: "inspector docked, item" });
  assert.deepEqual(run("  UI  Inspector "), { ok: true, text: "inspector docked, item" });
  assert.deepEqual(run("ui right off"), { ok: true, text: "right panel off" });
  assert.deepEqual(run("ui inspector"), { ok: true, text: "inspector rail, closed" });
});

test("ui inspector item|figure shows that tab, fold and close hide the panel, and each answers the new state", () => {
  const { run, shown } = fakeHost();
  assert.deepEqual(run("ui inspector figure"), { ok: true, text: "inspector docked, figure" });
  assert.deepEqual(run("ui inspector"), { ok: true, text: "inspector docked, figure" });
  assert.deepEqual(run("ui INSPECTOR Item"), { ok: true, text: "inspector docked, item" });
  assert.deepEqual(run("ui inspector close"), { ok: true, text: "inspector rail, closed" });
  assert.deepEqual(run("ui right"), { ok: true, text: "right panel off" });
  assert.deepEqual(run("ui inspector CLOSE "), { ok: true, text: "inspector rail, closed" });
  assert.deepEqual(run("ui inspector figure"), { ok: true, text: "inspector docked, figure" });
  assert.deepEqual(run("ui inspector FOLD "), { ok: true, text: "inspector rail, closed" });
  assert.deepEqual(shown, ["figure", "item", "close", "close", "figure", "fold"]);
});

test("ui inspector refuses anything but item, figure, fold or close", () => {
  const { run, shown } = fakeHost();
  assert.deepEqual(run("ui inspector nope"), error("'ui inspector' takes item, figure, fold or close", 13));
  assert.deepEqual(run("ui inspector items"), error("'ui inspector' takes item, figure, fold or close", 13));
  assert.deepEqual(run("ui inspector item now"), error("'ui inspector' takes item, figure, fold or close", 18));
  assert.deepEqual(shown, []);
  assert.deepEqual(run("ui inspector"), { ok: true, text: "inspector docked, item" });
});

test("the catalogue's inspector actions, in the Interface group, run ui inspector", () => {
  const found = defaultActions({ looks: [], skins: [] }).filter((a) => a.line.startsWith("ui inspector"));
  assert.deepEqual(found, [
    { id: "inspector.item", title: "Right panel: Style", line: "ui inspector item", group: "Interface" },
    { id: "inspector.figure", title: "Right panel: Figure", line: "ui inspector figure", group: "Interface" },
    { id: "inspector.close", title: "Close the right panel", line: "ui inspector close", group: "Interface" },
  ]);
  const { run } = fakeHost();
  assert.deepEqual(found.map(({ line }) => run(line)), [{ ok: true, text: "inspector docked, item" },
    { ok: true, text: "inspector docked, figure" }, { ok: true, text: "inspector rail, closed" }]);
});

test("ui dock says the dock's state", () => {
  assert.deepEqual(fakeHost().run("ui dock"), { ok: true, text: "dock closed" });
  assert.deepEqual(fakeHost().run("  UI  Dock "), { ok: true, text: "dock closed" });
});

test("ui dock console opens the console, ui dock close closes it; each answers the new state", () => {
  const { run, docked } = fakeHost();
  assert.deepEqual(run("ui dock console"), { ok: true, text: "dock console" });
  assert.deepEqual(run("ui dock"), { ok: true, text: "dock console" });
  assert.deepEqual(run("ui DOCK Console"), { ok: true, text: "dock console" });
  assert.deepEqual(run("ui dock close"), { ok: true, text: "dock closed" });
  assert.deepEqual(run("ui dock CLOSE "), { ok: true, text: "dock closed" });
  assert.deepEqual(run("ui dock"), { ok: true, text: "dock closed" });
  assert.deepEqual(docked, ["console", "console", "close", "close"]);
});

test("ui dock refuses anything but timeline, console or close", () => {
  const { run, docked } = fakeHost();
  assert.deepEqual(run("ui dock nope"), error("'ui dock' takes timeline, console or close", 8));
  assert.deepEqual(run("ui dock open"), error("'ui dock' takes timeline, console or close", 8));
  assert.deepEqual(run("ui dock console now"), error("'ui dock' takes timeline, console or close", 16));
  assert.deepEqual(docked, []);
  assert.deepEqual(run("ui dock"), { ok: true, text: "dock closed" });
});

test("ui dock timeline changes nothing: with frames it answers the state, without it is refused", () => {
  const { run, scene } = fakeHost();
  assert.deepEqual(run("ui dock timeline"), error("'ui dock timeline': this scene has no frames", 8));
  assert.deepEqual(run("ui  dock  TIMELINE"), error("'ui dock timeline': this scene has no frames", 10));
  assert.deepEqual(run("ui dock"), { ok: true, text: "dock closed" });
  scene(true);
  assert.deepEqual(run("ui dock timeline"), { ok: true, text: "dock closed" });
  assert.deepEqual(run("ui dock console"), { ok: true, text: "dock console" });
  assert.deepEqual(run("ui dock timeline"), { ok: true, text: "dock console" });
});

test("ui layout says the layout, default at first", () => {
  assert.deepEqual(fakeHost().run("ui layout"), { ok: true, text: "layout default" });
  assert.deepEqual(fakeHost().run("  UI  Layout "), { ok: true, text: "layout default" });
});

test("ui layout clear|full|default sets the layout and answers it; full opens the console", () => {
  const { run, layouts } = fakeHost();
  assert.deepEqual(run("ui layout clear"), { ok: true, text: "layout clear" });
  assert.deepEqual(run("ui layout"), { ok: true, text: "layout clear" });
  assert.deepEqual(run("ui layout default"), { ok: true, text: "layout default" });
  assert.deepEqual(run("ui LAYOUT Full"), { ok: true, text: "layout full" });
  assert.deepEqual(run("ui layout"), { ok: true, text: "layout full" });
  assert.deepEqual(run("ui dock"), { ok: true, text: "dock console" });
  assert.deepEqual(layouts, ["clear", "default", "full"]);
});

test("ui layout refuses anything but default, clear or full", () => {
  const { run, layouts } = fakeHost();
  assert.deepEqual(run("ui layout dock"), error("'ui layout' takes default, clear or full", 10));
  assert.deepEqual(run("ui layout clearer"), error("'ui layout' takes default, clear or full", 10));
  assert.deepEqual(run("ui layout clear now"), error("'ui layout' takes default, clear or full", 16));
  assert.deepEqual(layouts, []);
  assert.deepEqual(run("ui layout"), { ok: true, text: "layout default" });
});

test("ui left|right on|off shows and hides the panel of that side, and says it alone; anything else is refused", () => {
  const { run } = fakeHost();
  assert.deepEqual(["ui left", "ui left off", "ui  LEFT ", "ui right", "ui Right OFF", "ui left on"].map(run),
    ["left panel on", "left panel off", "left panel off", "right panel on", "right panel off", "left panel on"]
      .map((text) => ({ ok: true, text })));
  assert.deepEqual(run("ui left close"), error("'ui left' takes on or off", 8));
  assert.deepEqual(run("ui right on now"), error("'ui right' takes on or off", 12));
  assert.deepEqual(run("ui right"), { ok: true, text: "right panel off" });
});

test("the catalogue's console and layout actions, in the Interface group, run ui dock and ui layout", () => {
  const found = defaultActions({ looks: [], skins: [] })
    .filter((a) => a.line.startsWith("ui dock") || a.line.startsWith("ui layout"));
  assert.deepEqual(found, [
    { id: "console.open", title: "Open the console", line: "ui dock console", group: "Interface", state: "console" },
    { id: "console.close", title: "Close the console", line: "ui dock close", group: "Interface" },
    { id: "layout.clear", title: "Layout: only the image", line: "ui layout clear", group: "Interface", state: "clear" },
    { id: "layout.full", title: "Layout: full", line: "ui layout full", group: "Interface" },
    { id: "layout.default", title: "Layout: default", line: "ui layout default", group: "Interface" },
  ]);
  const { run } = fakeHost();
  assert.deepEqual(found.map(({ line }) => run(line)), [{ ok: true, text: "dock console" },
{ ok: true, text: "dock closed" }, { ok: true, text: "layout clear" },
    { ok: true, text: "layout full" }, { ok: true, text: "layout default" }]);
});

test("paletteAnswer says how many commands are listed and the first, or that none matches", () => {
  assert.equal(paletteAnswer("lic", 2, "Draw the selection as licorice"),
    "palette: 2 commands, first: Draw the selection as licorice");
  assert.equal(paletteAnswer("zzzz", 0, ""), "palette: no command matches 'zzzz'");
});

test("ui palette WORDS opens the palette with the words as its query, and says what it lists", () => {
  const { run, palette } = fakeHost();
  assert.deepEqual(run("ui palette licorice"),
    { ok: true, text: "palette: 2 commands, first: Draw the selection as licorice" });
  assert.deepEqual(run("UI Palette  base  licorice "),
    { ok: true, text: "palette: 1 commands, first: Set the base style to licorice" });
  assert.deepEqual(run("ui palette"), { ok: true, text: "palette: 3 commands, first: Select the water" });
  assert.deepEqual(run("ui palette zzzz"), { ok: true, text: "palette: no command matches 'zzzz'" });
  assert.deepEqual(palette, ["licorice", "base  licorice", "", "zzzz"]);
});

test("ui palette close closes the palette, in any case", () => {
  const { run, palette, applied } = fakeHost();
  assert.deepEqual(run("ui palette close"), { ok: true, text: "palette closed" });
  assert.deepEqual(run("ui palette  CLOSE "), { ok: true, text: "palette closed" });
  assert.deepEqual(palette, [null, null]);
  assert.deepEqual(applied, []);
});
