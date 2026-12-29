// Report key: bar_layout, checked by tools/gate_checks/bar_layout.py.
// The selection bar's slots: in each skin (taller, the one skin, applied with `ui skin NAME`), in the
// check's layout, on the scene the check has open (the membrane, as the fit step leaves it), five states:
//   S0 nothing selected (`pick none` typed); S1 `protein` entered in the field (Enter); S2 `select resn XYZ` typed
//   (no atoms); S3 `resn )` entered in the field (an error: the selection language reads `resn (` as the residue
//   name '(', so it selects no atoms instead); S4 `select water` typed (a long count).
// In each, once the layout has settled: the bar's rect, and for every control of the bar (the field, the result line,
// each button, select and input in #selbar, the swatches among them, found by their container #select-swatches) its
// rect and its title; a control missing is recorded as missing. In S3, every innermost element whose text holds the
// error message (as core/select.ts's parser words it), with its rect and whether the point at its centre is on it. Then, for each swatch, its title's first word
// (lower-cased) as NAME: `color NAME, resn XYZ` typed, and its answer or error.
// It runs after the fit step and before the light step, and logs no step. `resn XYZ` selects no atoms, so the colour
// lines add no rule. It leaves the page as it found it: the skin, layout, dock and inspector, the scene, no
// selection (`pick none`), and the selection field, its result line, the console's input, the echo, the scene menu and
// the status line.
import { parseSelection, SelectionError } from "../core/select.ts";
import type { CheckCtx } from "./context.ts";
import { enterSelection } from "./selections.ts";
import { nameOf, type Rect, rectOf, settled, SKINS, typeLine, useSkin, withPageRestored } from "./page_state.ts";

/** The text entered in S3 (an error: 'resn' needs at least one value), and the selection of no atoms the colour lines
 * act on. */
const BAD_SELECTION = "resn )";
const NO_ATOMS = "resn XYZ";
/** The controls, in the bar's order; the swatches follow from their container. */
const CONTROL_IDS = ["target", "select-input", "select-zoom", "selbar-focus", "select-show", "select-hide",
  "select-hide-others", "representation-cartoon", "representation-licorice", "representation-ballstick",
  "representation-spacefill", "part-all", "part-atoms", "part-carbons", "part-cartoon", "part-surface", "color",
  "select-color", "color-default", "opacity"];

/** One control in one state: its name (#id, or `swatch K` for the K-th swatch), its tag, its rect and its title (null
 * when it has none); missing when not on the page. */
export interface BarControl {
  control: string;
  tag: string | null;
  rect: Rect | null;
  title: string | null;
  missing?: true;
}

/** An element whose text holds the error message: its name, text, rect, whether it lies inside the viewport, and
 * whether the point at its centre is on it (nothing covers it). */
export interface ErrorText {
  element: string;
  text: string;
  rect: Rect;
  inside: boolean;
  on_top: boolean;
}

/** The bar in one state. */
export interface BarState {
  bar: Rect | null;
  field: string | null;
  result: string | null;
  controls: BarControl[];
  /** S3 only: the elements whose text holds the error message. */
  error_texts?: ErrorText[];
}

/** A swatch's colour name typed: `color NAME, resn XYZ`, and its answer (null name: the swatch has no title). */
export interface SwatchColour {
  swatch: string;
  title: string | null;
  name: string | null;
  line: string | null;
  ok: boolean;
  answer: string | null;
}

export interface SkinBar {
  states: Record<string, BarState>;
  colours: SwatchColour[];
}

export interface BarLayout {
  scene: string | null;
  /** The error S3's text gives, as the selection parser words it. */
  error_message: string | null;
  window: [number, number];
  skins: Record<string, SkinBar>;
}

/** The swatches' buttons, in order. */
function swatchButtons(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("#select-swatches button"));
}

/** The bar's controls now: those named, the swatches, then any other button, select or input in the bar. */
function measureControls(): BarControl[] {
  const record = (control: string, element: Element | null): BarControl => element
    ? { control, tag: element.tagName.toLowerCase(), rect: rectOf(element), title: element.getAttribute("title") }
    : { control, tag: null, rect: null, title: null, missing: true };
  const named = CONTROL_IDS.map((id) => record(`#${id}`, document.getElementById(id)));
  // The strip, lit, goes over the lead as far as the image: it is measured from the panel's own edge.
  const strip = named.find((c) => c.control === "#target")?.rect, edge = document.getElementById("selbar")?.getBoundingClientRect().left;
  if (strip && edge !== undefined && strip[0] < edge) {
    strip[2] = Math.round((strip[2] - (edge - strip[0])) * 100) / 100;
    strip[0] = edge;
  }
  const swatches = swatchButtons().map((b, k) => record(`swatch ${k + 1}`, b));
  const seen = new Set<Element>([...CONTROL_IDS.map((id) => document.getElementById(id)), ...swatchButtons()]
    .filter((e): e is HTMLElement => e !== null));
  const others = Array.from(document.querySelectorAll("#selbar button:not(#select-clear)"))
    .filter((e) => !seen.has(e)).map((e) => record(nameOf(e), e));
  return [...named, ...swatches, ...others];
}

/** The bar now. */
function measureBar(): BarState {
  const bar = document.getElementById("selbar");
  const field = document.getElementById("select-input") as HTMLTextAreaElement | null;
  return { bar: bar ? rectOf(bar) : null, field: field ? field.value : null,
    result: document.getElementById("select-result")?.textContent ?? null, controls: measureControls() };
}

/** The innermost elements whose text holds `message`, with their rects. */
function errorTexts(message: string): ErrorText[] {
  const found: ErrorText[] = [];
  for (const element of Array.from(document.body.querySelectorAll("*"))) {
    if (!(element.textContent ?? "").includes(message)) continue;
    if (Array.from(element.children).some((c) => (c.textContent ?? "").includes(message))) continue;
    const rect = rectOf(element);
    const [x, y, w, h] = rect;
    const inside = w > 0 && h > 0 && x >= -0.5 && y >= -0.5 && x + w <= window.innerWidth + 0.5
      && y + h <= window.innerHeight + 0.5;
    const hit = inside ? document.elementFromPoint(x + w / 2, y + h / 2) : null;
    const onTop = hit !== null && (element.contains(hit) || hit.contains(element));
    found.push({ element: nameOf(element), text: (element.textContent ?? "").slice(0, 160), rect, inside,
      on_top: onTop });
  }
  return found;
}

/** The five states, each set as a person would. */
const STATES: readonly [string, () => Promise<unknown>][] = [
  ["S0", () => typeLine("pick none")],
  ["S1", () => enterSelection("protein")],
  ["S2", () => typeLine(`select ${NO_ATOMS}`)],
  ["S3", () => enterSelection(BAD_SELECTION)],
  ["S4", () => typeLine("select water")],
];

/** Measure the bar in every state and every skin, and type each swatch's colour name, then put the page back. */
export async function checkBarLayout(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.installed) return;
  let message: string | null = null;
  try {
    parseSelection(BAD_SELECTION);
  } catch (e) {
    if (e instanceof SelectionError) message = e.message;
    else throw e;
  }

  ctx.report.bar_layout = await withPageRestored(app, async (): Promise<BarLayout> => {
    const skins: Record<string, SkinBar> = {};
    for (const skin of SKINS) {
      await useSkin(skin);
      const states: Record<string, BarState> = {};
      for (const [name, enter] of STATES) {
        await enter();
        (document.getElementById("select-input") as HTMLInputElement | null)?.blur();
        states[name] = await settled(measureBar, `${skin}: the bar in ${name}`);
        if (name === "S3") states[name].error_texts = message === null ? [] : errorTexts(message);
      }
      const colours: SwatchColour[] = [];
      for (const [k, button] of swatchButtons().entries()) {
        const title = button.getAttribute("title");
        const word = (title ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
        if (!word) {
          colours.push({ swatch: `swatch ${k + 1}`, title, name: null, line: null, ok: false, answer: null });
          continue;
        }
        const line = `color ${word}, ${NO_ATOMS}`;
        const answer = await typeLine(line);
        colours.push({ swatch: `swatch ${k + 1}`, title, name: word, line, ok: answer.ok, answer: answer.text });
      }
      await typeLine("pick none");
      skins[skin] = { states, colours };
    }
    return { scene: app.objects.length === 1 ? app.objects[0].name : null, error_message: message,
      window: [window.innerWidth, window.innerHeight], skins };
  });
}
