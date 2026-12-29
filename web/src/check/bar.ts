// Report key: selection_bar, checked by tools/gate_checks/bar.py.
// The selection bar acts on the selection, or with none on everything shown. On the membrane (left open by the chips
// step), `resn MOL` entered in the field, then Show only, the second swatch, the swatch with the part Carbons and Show
// clicked; the selection cleared (`pick none`, typed in the console), the strip and its disabled buttons recorded, then
// Show, the second swatch, the swatch with the part Carbons and Zoom clicked. Each click is recorded with the line the console echoed for it (without the
// '> ') and its answer.
// It runs after the chips step and before the light step, which opens the membrane and selects anew: it leaves the
// rules cleared (Reset styles), the base style as it found it, no selection, and the console's input, the selection field, the colour input and the
// status line as they were.
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { restoreBaseStyle } from "./console.ts";
import { enterSelection } from "./selections.ts";

/** The scene the bar is used on, and the selection entered. */
const SCENE = "membrane";
const SELECTION = "resn MOL";
/** The samples a still view accumulates (app/loop.ts's REFINE_FRAMES), and the most frames waited for them. */
const REFINE_FRAMES = 64;
const WAIT_FRAMES = 600;

/** A click on one of the bar's controls: the panel line it sent, whether it was answered (not an error), and the
 * answer. */
export interface BarClick {
  control: string;
  line: string | null;
  ok: boolean;
  answer: string | null;
}

export interface SelectionBar {
  /** #select-target's text with the selection, then with none. */
  target_selected: string | null;
  target_none: string | null;
  /** The clicks with the selection, and with none. */
  selected: BarClick[];
  none: BarClick[];
  /** The bar's buttons disabled without a selection, by name (hide, hide-others, show, zoom, swatch). */
  disabled_without: string[];
}

/** The bar's buttons whose disabled state is recorded, by name, and their ids. */
const BUTTONS: readonly [string, string][] = [
  ["hide", "select-hide"], ["hide-others", "select-hide-others"], ["show", "select-show"], ["zoom", "select-zoom"],
  ["swatch", "select-color"],
];

/** Select on the membrane, click the bar's controls with the selection and without, and record what each sent. */
export async function checkSelectionBar(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE) || !app.installed) return;
  const status = $("status");
  const selectInput = $<HTMLInputElement>("select-input");
  const colorInput = $<HTMLInputElement>("select-color");
  const consoleLog = $("console-log");
  const consoleInput = $<HTMLInputElement>("console-input");
  const target = $("select-target");
  const statusBefore = status.textContent;
  const fieldBefore = selectInput.value;
  const colourBefore = colorInput.value;
  const styleBefore = app.style;

  const panelLines = () => consoleLog.querySelectorAll<HTMLElement>(".console-command.console-panel");
  /** Click an element as a person would, and record the first panel line it logged with its answer. */
  const click = async (control: string, element: HTMLElement): Promise<BarClick> => {
    const before = panelLines().length;
    element.click();
    await nextFrames(2);
    ctx.step(`click ${control} on the selection bar`);
    const logged = panelLines()[before];
    if (!logged) return { control, line: null, ok: false, answer: null };
    const answer = logged.nextElementSibling;
    return { control, line: (logged.textContent ?? "").replace(/^> /, ""),
      ok: answer !== null && answer.classList.contains("console-response"), answer: answer?.textContent ?? null };
  };
  const swatch = () => {
    const button = document.querySelectorAll<HTMLButtonElement>("#select-swatches button")[1];
    if (!button) throw new Error("the selection bar has no second swatch");
    return button;
  };

  /** The swatch with the part Carbons, then All as it was. */
  const swatchCarbons = async (): Promise<BarClick> => {
    $("part-carbons").click();
    const clicked = await click("carbons", swatch());
    $("part-all").click();
    return clicked;
  };

  await enterSelection(SELECTION);
  selectInput.blur();
  const targetSelected = target.textContent;
  const selected = [
    await click("hide-others", $("select-hide-others")),
    await click("swatch", swatch()),
    await swatchCarbons(),
    await click("show", $("select-show")),
  ];

  // The selection cleared as typed in the console.
  consoleInput.value = "pick none";
  consoleInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  consoleInput.value = "";
  consoleInput.blur();
  await nextFrames(2);
  ctx.step("pick none");
  const targetNone = target.textContent;
  const disabled = BUTTONS.filter(([, id]) => $<HTMLButtonElement>(id).disabled).map(([name]) => name);
  const none = [
    await click("show", $("select-show")),
    await click("swatch", swatch()),
    await swatchCarbons(),
    await click("zoom", $("select-zoom")),
  ];

  await ctx.press("style-reset");
  await restoreBaseStyle(app, styleBefore);
  selectInput.value = fieldBefore;
  colorInput.value = colourBefore;
  status.textContent = statusBefore;
  await nextFrames(4);
  // The view refined again (its render loop idle), as the steps before left it.
  for (let i = 0; app.targets.samples < REFINE_FRAMES; i++) {
    if (i >= WAIT_FRAMES) throw new Error(`the view not refined ${WAIT_FRAMES} frames after the selection bar`);
    await nextFrames(1);
  }

  ctx.report.selection_bar = { target_selected: targetSelected, target_none: targetNone, selected, none,
    disabled_without: disabled };
}
