// Report key: rules_fold, checked by tools/gate_checks/rules_fold.py.
// The Item tab's Style rules section folded away, driven on the membrane as a person would, after every
// other step has recorded its key (so no other key's log or values move): three rules typed in the console, the
// section open with its count; a click on the fold button `#rules-fold` (the body hidden, the choice stored, the
// section shorter); a fourth rule typed while folded; a click on the heading's text (open again);
// `undo` typed back to the third rule's line, counting the steps between that are not the rules' (none: folding is
// not a command), then as many `redo`; Reset styles; one rule typed. Each state: the button's aria-expanded and title,
// whether the body shows, the count and the value stored. It puts back what it changed: the rules reset, the base
// style (`reset` gives the opening one), the inspector, the field, the console's input and the status line, the
// section open and the stored value removed, so that nothing later depends on it.
import { $, nextFrames } from "../ui/dom.ts";
import { FOLD_KEY } from "../ui/rules_fold.ts";
import { restoreBaseStyle } from "./console.ts";
import type { CheckCtx, CheckReport } from "./context.ts";
import { inspectorNow, openTyped, restoreInspector, typeLine, typeUnlogged } from "./page_state.ts";

/** The section's state: the button's aria-expanded and title, whether the body shows, the count, the value stored. */
export interface FoldState {
  expanded: string | null;
  body_shown: boolean;
  count: string;
  title: string;
  stored: string | null;
}

export interface RulesFold {
  start: FoldState;
  folded: FoldState;
  added_folded: FoldState;
  heading_click: FoldState;
  after_reset: FoldState;
  one_rule: FoldState;
  /** How much shorter (px) folding made the section. */
  moved_up: number;
  /** The `undo` answers, back to the third rule's line, and how many of them named another line. */
  undone: string[];
  undo_steps_added: number;
  /** The console log's command lines of the step: their text, and whether marked console-panel. */
  log: { text: string; panel: boolean }[];
}

/** The scene the step drives, the three rules typed first and the fourth typed while folded. */
const SCENE = "membrane";
const RULES = ["color red, ligand", "draw licorice, ligand", "opacity 50, protein, cartoon"];
const FOURTH = "color blue, ligand";
/** The most `undo` typed looking for the third rule's line. */
const MOST_UNDO = 6;

/** The value stored, or null (none, or a storage that cannot be read). */
function stored(): string | null {
  try {
    return localStorage.getItem(FOLD_KEY);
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
 * Fold and open the Style rules section on the membrane, and record what it did; nothing without the membrane listed
 * (a check on other structures: no key, and the gate's rules_fold check asks for it).
 */
export async function checkRulesFold(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE)) return;
  const status = $("status");
  const statusFound = status.textContent;
  if (!app.installed || app.objects.length !== 1 || app.objects[0].name !== SCENE) await openTyped(app, SCENE);
  const consoleLog = $("console-log");
  const consoleInput = $<HTMLInputElement>("console-input");
  const selectInput = $<HTMLInputElement>("select-input");
  const button = $<HTMLButtonElement>("rules-fold");
  const body = $("style-rules-body");
  const count = $("rules-count");
  const heading = button.parentElement ?? button;
  const headingText = heading.querySelector<HTMLElement>(".rules-title") ?? heading;
  /** The last thing in the section's body: folding takes all of it away. */
  const last = $("style-reset");
  const before = { style: app.style, field: selectInput.value, input: consoleInput.value, inspector: inspectorNow() };
  // The Item tab shown, its sections laid out.
  if (before.inspector.tab !== "item" || $("inspector-item").getBoundingClientRect().height === 0) {
    await typeUnlogged("ui inspector item");
  }
  // Open, as a person has it (it starts folded).
  if (body.hidden) await click(button);
  /** The log's lines before the step: those after are its own. */
  const logged = new Set(Array.from(consoleLog.children));

  const state = (): FoldState => {
    const r = body.getBoundingClientRect();
    return { expanded: button.getAttribute("aria-expanded"), body_shown: !body.hidden && r.height > 0,
      count: count.textContent ?? "", title: button.title, stored: stored() };
  };
  /** How far under the heading the section goes: to its last button, or to the heading itself when folded. */
  const gap = () => (body.hidden ? heading : last).getBoundingClientRect().bottom - heading.getBoundingClientRect().bottom;
  const type = async (line: string) => {
    await typeLine(line);
    ctx.step(`type ${line}`);
  };

  if (app.rules.length > 0) await typeUnlogged("reset");
  for (const line of RULES) await type(line);
  const start = state();
  const gapOpen = gap();

  await click(button);
  ctx.step("click the Style rules' fold button");
  const folded = state();
  const movedUp = gapOpen - gap();

  await type(FOURTH);
  const addedFolded = state();

  await click(headingText);
  ctx.step("click the Style rules heading");
  const headingClick = state();

  // Undone back to the third rule's line: every answer between naming neither rule's line is a step of the fold's.
  const undone: string[] = [];
  let found = false;
  while (!found && undone.length < MOST_UNDO) {
    const answer = (await typeLine("undo")).text ?? "";
    undone.push(answer);
    found = answer.includes(RULES[2]);
  }
  for (let k = 0; k < undone.length; k++) await typeLine("redo");
  const others = undone.filter((answer) => !answer.includes(FOURTH) && !answer.includes(RULES[2])).length;
  const undoStepsAdded = found ? others : Math.max(1, others);

  await click($("style-reset"));
  ctx.step("click Reset styles");
  const afterReset = state();

  await type(RULES[0]);
  const oneRule = state();

  const log = Array.from(consoleLog.querySelectorAll<HTMLElement>(".console-command"))
    .filter((line) => !logged.has(line))
    .map((line) => ({ text: line.textContent ?? "", panel: line.classList.contains("console-panel") }));

  // What it changed put back: no rule, the base style, the section open with nothing stored, the inspector, the
  // field, the console's input and the status line.
  await typeUnlogged("reset");
  await restoreBaseStyle(app, before.style);
  if (body.hidden) await click(button);
  try {
    localStorage.removeItem(FOLD_KEY);
  } catch {
    // Nothing could be stored either.
  }
  await restoreInspector(before.inspector);
  selectInput.value = before.field;
  consoleInput.value = before.input;
  consoleInput.blur();
  status.textContent = statusFound;
  await nextFrames(4);

  const report: RulesFold = { start, folded, added_folded: addedFolded, heading_click: headingClick,
    after_reset: afterReset, one_rule: oneRule, moved_up: movedUp, undone,
    undo_steps_added: undoStepsAdded, log };
  // The report's keys are typed in context.ts; this step's key is added to it here.
  (ctx.report as CheckReport & { rules_fold?: RulesFold }).rules_fold = report;
}
