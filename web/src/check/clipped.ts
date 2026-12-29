// Report key: clipped, checked by tools/gate_checks/clipped.py.
// No text cut: in the taller skin with `ui layout default` at the check's window size, on the scene the
// check has open (the membrane, as the inspector_layout step leaves it): the scene's first residue selected
// (`select byres index N`, N its first heavy atom of a molecule, neither water nor an ion), so that the bar's count
// shows; that atom picked (`pick N`), so that the Picked text shows; and a style rule whose row label is at least 40
// characters long (`color #e76f51, byres index N and not elem H and not water`). Then in two states, `item` (the
// inspector's Item tab open, `ui inspector item`) and `figure` (its Figure tab open, `ui inspector figure`), once the
// layout has settled: every visible element (a non-zero rect, not visibility: hidden) that is a button, a label, a
// heading, a chip, a style rule row's label, the Picked text, the bar's target or the bar's count, in the title bar,
// the left column, the selection bar, the inspector and the dock, its console open (`ui dock console`; not inputs,
// selects, the console's log or the status line), is measured, and listed when clipped: an ellipsis showing (text-overflow:
// ellipsis and scrollWidth > clientWidth, no slack), or its content wider than its box (scrollWidth > clientWidth + 1)
// or taller (scrollHeight > clientHeight + 1) while its overflow on that axis hides it (anything but visible). Each
// state also records the longest style rule row label's text and the Picked text, whole (their textContent, the
// no-break space kept); only the clipped list's texts are shortened, for reading. A long object's name and a pose's
// title, the two labels that keep their ellipsis by design, are not in its states. Each state also measures the console's
// field (#console-input): its content width (without its padding and border) and its placeholder's text width in the
// field's computed font (a canvas's measureText).
// It runs after the inspector_layout step and before the kit step, and logs no step. It leaves the page as it found
// it: the rule removed (`remove N`), the pick and the selection cleared (`pick none`, when none was found), and the
// skin, layout, dock, inspector (its tab), the scene, the selection field, its result line, the console's input, the
// echo, the scene menu and the status line as they were.
import type { CheckCtx } from "./context.ts";
import { nameOf, settled, typeLine, useLayout, useSkin, withPageRestored } from "./page_state.ts";

/** The skin and layout measured. */
const SKIN = "taller";
const LAYOUT = "default";
/** The colour of the long rule, and the states measured, each the inspector's tab opened. */
const RULE_COLOUR = "#e76f51";
const STATES = ["item", "figure"] as const;
/** The regions, by name, and their elements' DOM ids. */
const REGIONS: readonly [string, string][] = [
  ["titlebar", "titlebar"], ["left", "scenes"], ["inspector", "inspector"], ["dock", "dock"],
];
/** What is measured in a region: buttons, labels, headings, chips, rule row labels, the Picked text, the bar's target
 * and its count. */
const MEASURED = ["button", "label", "h1", "h2", "h3", "[class*=chip]", ".rule-label", "#picked",
  "#select-result"].join(", ");
/** The slack, in CSS pixels, allowed between an element's content and its box. */
const SLACK = 1;

/** An element whose text is cut: its region, name and text, and its content's and box's widths and heights. */
export interface ClippedText {
  region: string;
  name: string;
  text: string;
  scroll: [number, number];
  client: [number, number];
}

/** The console's field measured, in CSS pixels: its content width (without its padding and border), and its placeholder's
 * text width in its font (0 without the field). */
export interface FieldWidths {
  content_width: number;
  placeholder_width: number;
}

/** One state measured. */
export interface ClippedState {
  measured: number;
  clipped: ClippedText[];
  /** The longest style rule row label's text ('' without a rule), and the Picked text ('' without a pick). */
  longest_rule: string;
  picked: string;
  field: FieldWidths;
}

export interface Clipped {
  skin: string;
  layout: string;
  window: [number, number];
  states: Record<string, ClippedState>;
}

/** An element's text shortened for reading in the clipped list: its white space collapsed, trimmed, at most 80
 * characters. */
function shortTextOf(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** An element's whole text, as it is (its no-break spaces kept). */
function wholeTextOf(element: Element): string {
  return element.textContent ?? "";
}

/** Whether an element shows: a non-zero rect, and not visibility: hidden. */
function visible(element: Element): boolean {
  const r = element.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(element).visibility !== "hidden";
}

/** Whether an element's content is cut by its box: an ellipsis showing (text-overflow: ellipsis and its content wider
 * than its box, with no slack), or its content wider or taller than its box by more than the slack while its overflow
 * on that axis hides it. */
function isClipped(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  if (style.textOverflow === "ellipsis" && style.overflowX !== "visible" && element.scrollWidth > element.clientWidth) {
    return true;
  }
  const wide = element.scrollWidth > element.clientWidth + SLACK && style.overflowX !== "visible";
  const tall = element.scrollHeight > element.clientHeight + SLACK && style.overflowY !== "visible";
  return wide || tall;
}

/** Every element measured now, and those clipped. */
function measure(): ClippedState {
  let measured = 0;
  const clipped: ClippedText[] = [];
  for (const [region, id] of REGIONS) {
    const root = document.getElementById(id);
    if (!root) continue;
    for (const element of Array.from(root.querySelectorAll<HTMLElement>(MEASURED))) {
      if (!visible(element)) continue;
      measured++;
      if (!isClipped(element)) continue;
      clipped.push({ region, name: nameOf(element), text: shortTextOf(element),
        scroll: [element.scrollWidth, element.scrollHeight], client: [element.clientWidth, element.clientHeight] });
    }
  }
  const rules = Array.from(document.querySelectorAll("#style-rules .rule-label")).map(wholeTextOf);
  const longest = rules.reduce((a, b) => (b.length > a.length ? b : a), "");
  const picked = document.getElementById("picked");
  return { measured, clipped, longest_rule: longest, picked: picked ? wholeTextOf(picked) : "", field: fieldWidths() };
}

/** A text's width in an element's computed font (its style, weight, size and family), by a canvas's measureText. */
function textWidth(text: string, element: Element): number {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return 0;
  const style = getComputedStyle(element);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return context.measureText(text).width;
}

/** The console's field's widths now: its content box's, and its placeholder's. */
function fieldWidths(): FieldWidths {
  const input = document.getElementById("console-input") as HTMLInputElement | null;
  if (!input) return { content_width: 0, placeholder_width: 0 };
  const style = getComputedStyle(input);
  const sides = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"] as const;
  return {
    content_width: input.getBoundingClientRect().width
      - sides.reduce((sum, side) => sum + (parseFloat(style[side]) || 0), 0),
    placeholder_width: textWidth(input.placeholder, input),
  };
}

/** The first heavy atom of a molecule (neither hydrogen, water nor an ion) of the scene installed, else atom 0. */
function firstAtom(ctx: CheckCtx): number {
  const scene = ctx.app.installed;
  if (!scene) return 0;
  const skip = new Set(["water", "ion"].map((c) => scene.header.categories.indexOf(c)).filter((k) => k >= 0));
  for (let i = 0; i < scene.header.atoms; i++) {
    if (scene.elements[i] > 1 && !skip.has(scene.categories[i])) return i;
  }
  return 0;
}

/** Type a line that must be answered; throw with its answer otherwise. */
async function answered(line: string): Promise<void> {
  const answer = await typeLine(line);
  if (!answer.ok) throw new Error(`${line}: ${answer.text}`);
}

/** Measure every text in two states with a selection, a pick and a long style rule; put the page back. */
export async function checkClipped(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.installed) return;
  ctx.report.clipped = await withPageRestored(app, async (): Promise<Clipped> => {
    await useSkin(SKIN);
    await useLayout(LAYOUT);
    await answered("ui dock console");
    const atom = firstAtom(ctx);
    await answered(`select byres index ${atom}`);
    await answered(`pick ${atom}`);
    const before = app.rules.length;
    await answered(`color ${RULE_COLOUR}, byres index ${atom} and not elem H and not water`);
    const added = app.rules.length > before ? app.rules.length : null;
    const states: Record<string, ClippedState> = {};
    try {
      for (const state of STATES) {
        await typeLine(`ui inspector ${state}`);
        states[state] = await settled(measure, `the ${state} tab: every text measured`);
      }
    } finally {
      if (added !== null) await typeLine(`remove ${added}`);
    }
    return { skin: SKIN, layout: LAYOUT, window: [window.innerWidth, window.innerHeight], states };
  });
}
