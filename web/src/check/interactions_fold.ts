// Report key: interactions_fold, checked by tools/gate_checks/interactions_fold.py.
// The Item tab's Interactions section folded away as Style rules is (the shared section fold), driven on the
// membrane as a person would, after every other step has recorded its key (so no other key's log or values move):
// `select resn MOL` and `interactions selected` typed in the console, the section open with its count; a click on the
// fold button `#interactions-fold` (the body hidden, the choice stored, the Style rules heading moved up, Style
// rules left open); a click on the heading's text (open again); `undo` typed back to a style rule typed just before
// the clicks, counting the steps between (none: folding is not a command), then as many `redo`; `interactions off`.
// Each state: the button's aria-expanded and title, whether the body shows, the count, the value stored and Style
// rules' aria-expanded. It puts back what it changed: no interactions drawn, no rule, the base style, no selection,
// the inspector, the field, the console's input and the status line, the section open and the stored value removed.
import { $, nextFrames } from "../ui/dom.ts";
import { INTERACTIONS_FOLD_KEY } from "../ui/interactions_panel.ts";
import { restoreBaseStyle } from "./console.ts";
import type { CheckCtx, CheckReport } from "./context.ts";
import { inspectorNow, openTyped, restoreInspector, typeLine, typeUnlogged, until } from "./page_state.ts";

/** The section's state: the button's aria-expanded and title, whether the body shows, the count, the value stored, and
 * the Style rules fold button's aria-expanded. */
export interface InteractionsFoldState {
  expanded: string | null;
  body_shown: boolean;
  count: string;
  title: string;
  stored: string | null;
  rules_expanded: string | null;
  /** Whether the section is there: it is not while no interactions are drawn. */
  there: boolean;
}

export interface InteractionsFold {
  /** The rows of `#interactions-list` once `interactions selected` is drawn (the 'N more not listed' row aside). */
  rows: number;
  /** The answer `interactions selected` logged: the engine's count, or its refusal. */
  run_answer: string | null;
  start: InteractionsFoldState;
  folded: InteractionsFoldState;
  heading_click: InteractionsFoldState;
  after_off: InteractionsFoldState;
  /** How far (px) folding moved the Style rules heading up, measured from the Interactions heading. */
  rules_moved_up: number;
  /** The `undo` answers, back to the rule typed before the clicks, and how many of them named another line. */
  undone: string[];
  undo_steps_added: number;
  /** The console log's command lines of the step: their text, and whether marked console-panel. */
  log: { text: string; panel: boolean }[];
}

/** The scene the step drives, its selection, and the style rule typed before the clicks (the last undo step then). */
const SCENE = "membrane";
const SELECTION = "select resn MOL";
const RUN = "interactions selected";
const OFF = "interactions off";
const MARK = "color red, ligand";
/** The most `undo` typed looking for the rule's line. */
const MOST_UNDO = 6;

/** The value stored, or null (none, or a storage that cannot be read). */
function stored(): string | null {
  try {
    return localStorage.getItem(INTERACTIONS_FOLD_KEY);
  } catch {
    return null;
  }
}

/** Click an element as a person would, and let the page draw. */
async function click(element: HTMLElement): Promise<void> {
  element.click();
  await nextFrames(2);
}

/**
 * Fold and open the Interactions section on the membrane, and record what it did; nothing without the membrane listed
 * (a check on other structures: no key, and the gate's interactions_fold check asks for it).
 */
export async function checkInteractionsFold(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE)) return;
  const status = $("status");
  const statusFound = status.textContent;
  if (!app.installed || app.objects.length !== 1 || app.objects[0].name !== SCENE) await openTyped(app, SCENE);
  const consoleLog = $("console-log");
  const consoleInput = $<HTMLInputElement>("console-input");
  const selectInput = $<HTMLInputElement>("select-input");
  const button = $<HTMLButtonElement>("interactions-fold");
  const body = $("interactions-body");
  const count = $("interactions-count");
  const list = $("interactions-list");
  const rulesButton = $<HTMLButtonElement>("rules-fold");
  const heading = button.parentElement ?? button;
  const headingText = heading.querySelector<HTMLElement>(".interactions-title") ?? heading;
  const panel = $("interactions-panel");
  /** What comes under the section: the Style rules' heading, which folding moves up. */
  const under = rulesButton.parentElement ?? rulesButton;
  const before = { style: app.style, field: selectInput.value, input: consoleInput.value, inspector: inspectorNow() };
  // The Item tab shown, its sections laid out.
  if (before.inspector.tab !== "item" || $("inspector-item").getBoundingClientRect().height === 0) {
    await typeUnlogged("ui inspector item");
  }
  // Open, as a person starts it (it opens by default).
  if (body.hidden) await click(button);
  /** The log's lines before the step: those after are its own. */
  const logged = new Set(Array.from(consoleLog.children));

  const state = (): InteractionsFoldState => {
    const r = body.getBoundingClientRect();
    return { expanded: button.getAttribute("aria-expanded"), body_shown: !body.hidden && r.height > 0,
      count: count.textContent ?? "", title: button.title, stored: stored(),
      rules_expanded: rulesButton.getAttribute("aria-expanded"), there: !panel.hidden };
  };
  /** The Style rules heading's top, from the Interactions heading's: the same whether the panel is scrolled. */
  const gap = () => under.getBoundingClientRect().top - heading.getBoundingClientRect().top;
  const type = async (line: string) => {
    await typeLine(line);
    ctx.step(`type ${line}`);
  };
  const listed = () => list.querySelectorAll(":scope > li:not(.interactions-more)").length;

  await type(SELECTION);
  const runAt = consoleLog.children.length;
  await type(RUN);
  // Its answer, logged under its line: the engine's result once it comes (the list shows it), or its refusal (no
  // engine given to the server), recorded as it reads.
  const runAnswer = consoleLog.children[runAt + 1] ?? null;
  await until(() => (!list.hidden && listed() > 0) || runAnswer === null
    || runAnswer.classList.contains("console-error"), `${RUN}: neither listed nor refused`);
  await nextFrames(2);
  const rows = listed();
  // The last undo step before the clicks: an undo after them names it unless they made steps of their own.
  await typeUnlogged(MARK);
  const start = state();
  const gapOpen = gap();

  await click(button);
  ctx.step("click the Interactions' fold button");
  const folded = state();
  const movedUp = gapOpen - gap();

  await click(headingText);
  ctx.step("click the Interactions heading");
  const headingClick = state();

  // Undone back to the rule's line: every answer between not naming it is a step of the fold's.
  const undone: string[] = [];
  let found = false;
  while (!found && undone.length < MOST_UNDO) {
    const answer = (await typeUnlogged("undo")).text ?? "";
    undone.push(answer);
    found = answer.includes(MARK);
  }
  for (let k = 0; k < undone.length; k++) await typeUnlogged("redo");
  const others = undone.filter((answer) => !answer.includes(MARK)).length;
  const undoStepsAdded = found ? others : Math.max(1, others);

  await type(OFF);
  const afterOff = state();

  const log = Array.from(consoleLog.querySelectorAll<HTMLElement>(".console-command"))
    .filter((line) => !logged.has(line))
    .map((line) => ({ text: line.textContent ?? "", panel: line.classList.contains("console-panel") }));

  // What it changed put back: no interactions, no rule, the base style, no selection, the section open with nothing
  // stored, the inspector, the field, the console's input and the status line.
  if (!list.hidden) await typeUnlogged(OFF);
  await typeUnlogged("reset");
  await restoreBaseStyle(app, before.style);
  if ($("select-result").textContent !== "") await typeUnlogged("pick none");
  if (body.hidden) await click(button);
  try {
    localStorage.removeItem(INTERACTIONS_FOLD_KEY);
  } catch {
    // Nothing could be stored either.
  }
  await restoreInspector(before.inspector);
  selectInput.value = before.field;
  consoleInput.value = before.input;
  consoleInput.blur();
  status.textContent = statusFound;
  await nextFrames(4);

  const report: InteractionsFold = { rows, run_answer: runAnswer?.textContent ?? null, start, folded, heading_click: headingClick, after_off: afterOff,
    rules_moved_up: movedUp, undone, undo_steps_added: undoStepsAdded, log };
  // The report's keys are typed in context.ts; this step's key is added to it here.
  (ctx.report as CheckReport & { interactions_fold?: InteractionsFold }).interactions_fold = report;
}
