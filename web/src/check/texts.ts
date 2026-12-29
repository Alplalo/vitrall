// Report key: texts, checked by tools/gate_checks/texts.py.
// Stale texts, numbers and the console's scroll, in the taller skin, on the scene the check has open (the
// membrane, as the fit step leaves it):
// - `select protein` then `pick none` typed in the console: the selection field's value and its result line's text;
// - `select protein`, then `open cage fresh` typed (the scene opened, started anew, is cage, else another structure the
//   server lists), then the first scene opened again (`open NAME`): the field and the result line once cage is open, and
//   once the first scene is open again;
// - the texts of Select's buttons and of the objects list's rows, and the result line after `select water`;
// - with the console open (its strip pressed) and at least 40 lines logged, `png texts-check 64 64` typed:
//   once its final answer has replaced `saving…` and the log has settled, the log's scrollTop, clientHeight and
//   scrollHeight.
// It runs after the fit step and before the light step, and logs no step. It leaves the page as it found it: the skin,
// layout, dock and inspector, the scene (open again, as it was), no selection, and the selection field, its result
// line, the console's input, the echo, the scene menu and the status line.
import { nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import type { CheckApp } from "./harness.ts";
import { openTyped, settle, settled, typeLine, until, useSkin, withPageRestored } from "./page_state.ts";

/** The skin measured, the scene opened in between (if listed) and the figure typed. */
const SKIN = "taller";
const OTHER_SCENE = "cage";
const FIGURE = "png texts-check 64 64";
/** The fewest lines logged before the figure is typed. */
const MIN_LINES = 40;

/** The selection field's value and its result line's text, on the scene open (null: none). */
export interface FieldTexts {
  scene: string | null;
  field: string | null;
  result: string | null;
}

/** The console's log after the figure's final answer. */
export interface ConsoleScroll {
  /** Lines logged before the figure was typed, its line and its final answer (null: none logged). */
  lines: number;
  line: string;
  answer: string | null;
  scroll_top: number;
  client_height: number;
  scroll_height: number;
}

export interface Texts {
  skin: string;
  scene: string | null;
  after_pick_none: FieldTexts;
  /** Null when the server lists no other structure to open. */
  other_scene: string | null;
  after_open: FieldTexts | null;
  after_back: FieldTexts | null;
  /** The texts that show numbers: each of Select's buttons', the result line's after `select water`, each object row's. */
  numbers: { chips: string[]; select_water: string | null; objects: string[] };
  console: ConsoleScroll | null;
}

/** The field and the result line now. */
function fieldTexts(app: CheckApp): FieldTexts {
  const field = document.getElementById("select-input") as HTMLInputElement | null;
  return { scene: app.objects.length === 1 ? app.objects[0].name : null, field: field ? field.value : null,
    result: document.getElementById("select-result")?.textContent ?? null };
}

/** An element's text: its child nodes' texts joined by spaces (a label and its count apart), blanks collapsed. */
function textOf(element: Element): string {
  return Array.from(element.childNodes, (c) => c.textContent ?? "").join(" ").replace(/\s+/g, " ").trim();
}

/** The scene opened in between: cage if listed, else the first other structure. */
function otherScene(app: CheckApp, first: string): string | null {
  if (first !== OTHER_SCENE && app.scenes.some((s) => s.name === OTHER_SCENE)) return OTHER_SCENE;
  return app.scenes.find((s) => s.kind === "structure" && s.name !== first)?.name ?? null;
}

/** The log's scroll measures, now. */
function scrollOf(log: HTMLElement): [number, number, number] {
  return [log.scrollTop, log.clientHeight, log.scrollHeight];
}

/** With the console open and at least MIN_LINES lines logged, type the figure and measure the log once its final
 * answer is in and the log has settled. */
async function consoleScroll(): Promise<ConsoleScroll | null> {
  const log = document.getElementById("console-log");
  const toggle = document.getElementById("console-toggle");
  if (!log || !toggle) return null;
  if (document.body.dataset.dock !== "console") toggle.click();
  await settle("the console opened");
  while (log.children.length < MIN_LINES) await typeLine("ui dock");
  const lines = log.children.length;
  await typeLine(FIGURE);
  const answer = log.children[lines + 1] ?? null;
  if (answer) {
    const first = answer.textContent ?? "";
    // The first answer ends in 'saving…'; the final one (saved, or an error) replaces it.
    await until(() => !first.endsWith("saving…") || answer.textContent !== first
      || answer.classList.contains("console-error"), `${FIGURE}: no final answer`);
  }
  const [top, client, height] = await settled(() => scrollOf(log), "the console's log after the figure");
  return { lines, line: FIGURE, answer: answer?.textContent ?? null, scroll_top: top, client_height: client,
    scroll_height: height };
}

/** Measure the field's stale texts, the numbers shown and the console's scroll, then put the page back. */
export async function checkTexts(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.installed || app.objects.length !== 1) return;
  const first = app.objects[0].name;
  if (!app.scenes.some((s) => s.name === first)) return;

  ctx.report.texts = await withPageRestored(app, async (): Promise<Texts> => {
    await useSkin(SKIN);
    // 1. A selection, then none.
    await typeLine("select protein");
    await typeLine("pick none");
    await settle("pick none");
    const afterPickNone = fieldTexts(app);
    // 2. A selection, then another scene, then the first again.
    const other = otherScene(app, first);
    let afterOpen: FieldTexts | null = null;
    let afterBack: FieldTexts | null = null;
    if (other !== null) {
      await typeLine("select protein");
      await openTyped(app, other, true); // the objects steps may have left a trajectory alone in it
      await settle(`open ${other}`);
      afterOpen = fieldTexts(app);
      await openTyped(app, first);
      await settle(`open ${first}`);
      afterBack = fieldTexts(app);
    }
    // 3. The numbers shown: the chips and the objects' rows, then the result line with a long count.
    const chips = Array.from(document.querySelectorAll("#quick-panel #quick-chips button"), textOf);
    const objects = Array.from(document.querySelectorAll("#objects li"), textOf);
    await typeLine("select water");
    await settle("select water");
    const selectWater = document.getElementById("select-result")?.textContent ?? null;
    await typeLine("pick none");
    await nextFrames(2);
    // 4. The console's scroll after a figure's final answer.
    const scroll = await consoleScroll();
    return { skin: SKIN, scene: first, after_pick_none: afterPickNone, other_scene: other, after_open: afterOpen,
      after_back: afterBack, numbers: { chips, select_water: selectWater, objects }, console: scroll };
  });
}
