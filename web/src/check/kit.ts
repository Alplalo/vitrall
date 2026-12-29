// Report key: kit, checked by tools/gate_checks/kit.py.
// One visual system, in the taller skin with `ui layout default`, the inspector's Item tab shown
// (`ui inspector item`) and the console open (`ui dock console`); in the page's one theme, Paper (reported under
// `paper`), once the layout has settled:
// - every visible button and select (a non-zero rect) of each region, the title bar (#titlebar), the left column
//   (#scenes and its panels), the selection bar (#selbar), the inspector (#inspector) and the dock (#dock): its region,
//   name (#id, else tag, classes and text) and computed font-family, font-size, border-top-width, border-radius, height,
//   background-color, color and border-top-color;
// - the selected tab (aria-selected=true) of #inspector-tabs: the same, plus its four paddings, its four borders' widths
//   and colours, and its box-shadow;
// - the background colour (its own, and as drawn: the nearest one not transparent) of the title bar, the left column,
//   the inspector's panel area (the Item panel) and the selection bar.
// Then, once: whether the run's bar (#playback) shows (not hidden, a non-zero rect) on cage and on the docking `dock`,
// which have no frames, each opened with `open NAME` typed; null for a scene the server does not list.
// It runs after the fit step and before the light step, and logs no step. It leaves the page as it found it: the scene
// (opened again, the style's representation put back), skin, layout, dock and inspector, and the selection field, its
// result line, the console's input, the echo, the scene menu and the status line.
import type { CheckCtx } from "./context.ts";
import { elementSpacefill } from "./opening.ts";
import { type Background, backgroundOfId, nameOf, openTyped, settle, typeLine, useLayout, useSkin,
  withPageRestored } from "./page_state.ts";

/** The skin measured, the page's one theme, and the scenes the run's bar is looked for on: a structure and a docking,
 * without frames. */
const SKIN = "taller";
const THEME = "paper";
const PLAIN_SCENE = "cage";
const DOCKING = "dock";
/** The regions, by name, and their elements' DOM ids. */
const REGIONS: readonly [string, string][] = [
  ["titlebar", "titlebar"], ["left", "scenes"], ["inspector", "inspector"],
  ["dock", "dock"],
];
/** The computed properties recorded for every button and select. */
const PROPERTIES = ["font-family", "font-size", "border-top-width", "border-radius", "height", "background-color",
  "color", "border-top-color"];
/** The more recorded for a selected tab. */
const TAB_PROPERTIES = ["padding-top", "padding-right", "padding-bottom", "padding-left", "border-top-width",
  "border-right-width", "border-bottom-width", "border-left-width", "border-top-color", "border-right-color",
  "border-bottom-color", "border-left-color", "box-shadow"];

/** A control's computed style, by property. */
export type Style = Record<string, string>;

export interface KitControl {
  region: string;
  name: string;
  tag: string;
  style: Style;
}

export interface KitTheme {
  /** The theme measured: the page's one, paper. */
  theme: string;
  controls: KitControl[];
  /** The inspector's selected tab (null: none selected, or no list). */
  selected_tab: KitControl | null;
  backgrounds: { titlebar: Background | null; left: Background | null; panel: Background | null;
    selbar: Background | null };
}

export interface Kit {
  skin: string;
  layout: string;
  themes: Record<string, KitTheme>;
  /** Whether the run's bar shows, by scene (null: the scene is not listed). */
  run: Record<string, { shown: boolean; hidden: boolean | null; display: string | null } | null>;
}

/** An element's computed values of `properties`. */
function styleOf(element: Element, properties: readonly string[]): Style {
  const computed = getComputedStyle(element);
  const style: Style = {};
  for (const p of properties) style[p] = computed.getPropertyValue(p);
  return style;
}

/** A control recorded in a region. */
function control(region: string, element: Element, properties: readonly string[]): KitControl {
  return { region, name: nameOf(element), tag: element.tagName.toLowerCase(), style: styleOf(element, properties) };
}

/** The selected tab of the tab list of DOM id `id`, recorded, or null. */
function selectedTab(region: string, id: string): KitControl | null {
  const tab = document.querySelector(`#${id} [aria-selected="true"]`);
  return tab ? control(region, tab, [...PROPERTIES, ...TAB_PROPERTIES]) : null;
}

/** Everything measured in the page's one theme, now. */
function measureTheme(): KitTheme {
  const controls: KitControl[] = [];
  for (const [region, id] of REGIONS) {
    const root = document.getElementById(id);
    if (!root) continue;
    for (const element of Array.from(root.querySelectorAll("button, select"))) {
      const r = element.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) controls.push(control(region, element, PROPERTIES));
    }
  }
  return {
    theme: THEME, controls,
    selected_tab: selectedTab("inspector", "inspector-tabs"),
    backgrounds: { titlebar: backgroundOfId("titlebar"), left: backgroundOfId("scenes"),
      panel: backgroundOfId("inspector-item"), selbar: backgroundOfId("selbar") },
  };
}

/** Whether the run's bar shows now. */
function runShown(): { shown: boolean; hidden: boolean | null; display: string | null } {
  const bar = document.getElementById("playback");
  if (!bar) return { shown: false, hidden: null, display: null };
  const r = bar.getBoundingClientRect();
  const display = getComputedStyle(bar).display;
  const hidden = bar.hidden !== false;
  return { shown: !hidden && display !== "none" && r.width > 0 && r.height > 0, hidden, display };
}

/** Measure the controls, the tab and the surfaces in the one theme and the run's bar on two scenes; put the page back. */
export async function checkKit(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.installed) return;
  ctx.report.kit = await withPageRestored(app, async (): Promise<Kit> => {
    await useSkin(SKIN);
    await useLayout("default");
    if (document.body.dataset.dock !== "console") await typeLine("ui dock console");
    await typeLine("ui inspector item");
    await settle("the console open, the inspector on Item");
    const themes: Record<string, KitTheme> = { [THEME]: measureTheme() };
    const run: Kit["run"] = {};
    for (const scene of [PLAIN_SCENE, DOCKING]) {
      if (!app.scenes.some((s) => s.name === scene)) {
        run[scene] = null;
        continue;
      }
      await openTyped(app, scene);
      // Opened for the first time, cage is drawn as cartoon (by secondary structure, one chain): it is left as
      // spacefill in the element scheme, the style the cartoon step, which opens it again, was made to find it in.
      if (scene === PLAIN_SCENE && app.style.representation === "cartoon") await elementSpacefill(app);
      await settle(`open ${scene}`);
      run[scene] = runShown();
    }
    return { skin: SKIN, layout: "default", themes, run };
  });
}
