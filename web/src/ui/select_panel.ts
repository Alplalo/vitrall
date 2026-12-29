// The target, at the top of Style (#selbar): what the panel's controls act on, the selection on the installed scene or,
// with none, everything. Its strip (#target) says it: a name (#select-target), a count (#select-result) and, while there is
// a selection, the × that clears it (stripTexts). Under it the field, evaluated on the installed scene when Enter is
// pressed in it, and the buttons Zoom, Focus, Show, Hide and Show only. With them, under the heading Colour and opacity, the
// swatches, the colour of one's own and Default, which gives the colours of no colour rule back: they act on the part of the
// target chosen there (ui/part.ts). Each dispatches a command on the target (barLine), and its title says what it does and
// that line (barTitle). Colours tried one after another on the same target and part leave one rule, Default as any: each
// rewrites the last made (colourRewrites), by a line its title does not say. With no selection, Focus, Hide and Show only
// are disabled; with one of no atoms, every control is (controlDisabled).
// The field follows the selection (fieldTexts): the words that name its atoms while there is one on the installed scene, one of no
// atoms included, and empty otherwise; a text typed and not entered is left alone until the selection or the scene changes.
// Those words change with the same selection too, as an object is renamed or put elsewhere: the field, while it holds the
// words it was last given, says the new ones.
// It is of two lines, and never holds a line's end: Enter selects, and one pasted is read as a space. What is wrong with
// the text entered hangs under the field (#select-error), over what is there: it goes when the field changes, when a
// selection is entered, and on an explicit clear of a selection already cleared, which also empties the field of the text
// entered that caused it, a text typed since kept (fieldAfter).
// Nothing here moves, whatever it says: the strip, the field and the buttons have fixed heights in the skin. The text of
// #select-result is the selection's full count, in atoms and residues (empty with none), as the gates read it; what is
// seen of it is its data-chip, the strip's count, in thousands from 10000 on (shortened), every figure in the strip's title.
// A selection fixed in time (on a trajectory, a text using `within`,
// chosen at the frame shown) says so in the count's title, and gives it the class `fixed`.
// While the right panel is hidden, the skin shows #strip-target, at the end of the strip under the view: the same name and
// count, there while some atoms are selected.
import { formatCount, shortCount } from "../core/format.ts";
import { hiddenAtoms } from "../core/palette.ts";
import type { Scene } from "../core/scene.ts";
import { parseSelection, SelectionError } from "../core/select.ts";
import type { Rule } from "../core/style.ts";
import { SWATCHES } from "../core/swatches.ts";
import { CommandError, type CommandSelection } from "../session/grammar.ts";
import type { Partners } from "../session/interaction_commands.ts";
import { saidText, unsaid, wordsOnce } from "../session/kept_text.ts";
import { residueSaid } from "../session/ligands.ts";
import { chosen, setsOn } from "../session/selection_commands.ts";
import type { Session } from "../session/session.ts";
import { $ } from "./dom.ts";
import { type Part, type PartChoice, partSaid, partWords, rulePart } from "./part.ts";
import { colorLine, editText } from "./rules_list.ts";
import { sameAtoms } from "./style_panel.ts";

/** What the controls act on: the selection on the installed scene, or with none everything. */
export type BarTarget = "selection" | "none";

/** The controls: each dispatches a line. The last three, the colours, act on the part chosen. */
export type BarControl = "zoom" | "focus" | "show" | "hide" | "hide-others" | "colour" | "swatch" | "default";

/**
 * Whether Focus is disabled: without an installed scene, without a selection on it, or with one that selects no atoms
 * (focus refuses it). It never acts on everything.
 */
export function focusDisabled(session: { readonly installed: unknown;
  readonly selection: { readonly scene: unknown; readonly atoms: number } | null }): boolean {
  const scene = session.installed;
  const selection = session.selection;
  return !scene || !selection || selection.scene !== scene || selection.atoms === 0;
}

/**
 * Whether a control is disabled: every one without an installed scene, and every one while the selection on it selects
 * no atoms (the target still the selection); else Focus as focusDisabled, and Hide and Show only without a selection
 * on the installed scene.
 */
export function controlDisabled(control: BarControl, session: { readonly installed: unknown;
  readonly selection: { readonly scene: unknown; readonly atoms: number } | null }): boolean {
  const scene = session.installed;
  if (!scene) return true;
  const selection = session.selection;
  const on = selection !== null && selection.scene === scene;
  if (on && selection.atoms === 0) return true;
  if (control === "focus") return focusDisabled(session);
  if (control === "hide" || control === "hide-others") return !on;
  return false;
}

/** What the strip says. */
export interface StripTexts {
  readonly name: string;
  /** How many atoms, and how many of them are not drawn; empty with nothing open. */
  readonly count: string;
  /** Whether it is lit: some atoms are selected. */
  readonly lit: boolean;
  /** Whether there is a selection to clear, one of no atoms included. */
  readonly selected: boolean;
}

/** '1701 atoms', '1701 atoms, 62 hidden'. */
export function countText(atoms: number, hidden: number): string {
  const count = `${formatCount(atoms)} ${atoms === 1 ? "atom" : "atoms"}`;
  return hidden > 0 ? `${count}, ${formatCount(hidden)} hidden` : count;
}

/** A count of countText's as the strip has room for it, each of its figures in thousands from 10000 on: '495k atoms, 366k
 * hidden'. The strip's title says it whole. */
export function shortened(count: string): string {
  return count.replace(/\d+/g, (figure) => shortCount(Number(figure)));
}

/** The name of the one residue whose atoms, all of them, the mask holds, as residueSaid says it. Null for any other mask. */
export function residueName(scene: Scene, mask: Uint8Array): string | null {
  const first = mask.findIndex((v) => v !== 0);
  if (first < 0) return null;
  const residue = scene.residueIndex[first];
  for (let i = 0; i < mask.length; i++) if ((mask[i] !== 0) !== (scene.residueIndex[i] === residue)) return null;
  return residueSaid(scene, first);
}

/** What the strip says of the session: everything, the selection on the installed scene, by its residue or its words
 * (saidText), or
 * that nothing matches it, or that nothing is open. The interactions' partners drawn on that scene are not hidden. */
export function stripTexts(session: Pick<Session, "installed" | "selection" | "style" | "drawRules">,
  partners: Partners | null = null): StripTexts {
  const scene = session.installed;
  if (!scene) return { name: "Nothing open", count: "", lit: false, selected: false };
  const selection = session.selection?.scene === scene ? session.selection : null;
  if (selection?.atoms === 0) return { name: "Nothing matches", count: countText(0, 0), lit: false, selected: true };
  const hidden = hiddenAtoms(scene, session.style, session.drawRules, selection?.mask ?? null,
    partners?.scene === scene ? partners.mask : null);
  if (!selection) return { name: "Everything", count: countText(scene.header.atoms, hidden), lit: false, selected: false };
  return { name: (selection.residues === 1 ? residueName(scene, selection.mask) : null)
      ?? saidText(scene, selection, wordsOnce),
    count: countText(selection.atoms, hidden), lit: true, selected: true };
}

/** What the selection field (#select-input) and its result line (#select-result) say. */
export interface FieldTexts {
  readonly field: string;
  readonly result: string;
}

/**
 * What the field and the result line say for the session's selection: the words that name its atoms, or its text and that
 * it names others now (saidText), and `'{atoms} atoms · {residues} residues'` (counts as formatCount writes them) while
 * there is a selection on the installed scene, one of no atoms included ('0 atoms · 0 residues'); both empty without an
 * installed scene, without a selection, or with one on another scene.
 */
export function fieldTexts(session: { readonly installed: unknown; readonly selection: { readonly scene: unknown;
  readonly text: string; readonly mask?: Uint8Array; readonly frame?: number; readonly atoms: number;
  readonly residues: number } | null }): FieldTexts {
  const scene = session.installed;
  const selection = session.selection;
  if (!scene || !selection || selection.scene !== scene) return { field: "", result: "" };
  const { text, mask, frame } = selection;
  return { field: mask ? saidText(scene as Scene, { text, mask, frame }, wordsOnce) : text,
    result: `${formatCount(selection.atoms)} atoms · ${formatCount(selection.residues)} residues` };
}

/**
 * The frame the selection on the installed scene is fixed at (on a trajectory, a text using `within`, chosen at that
 * frame: its atoms stay as the frames play), or null: without one, or with one not fixed.
 */
export function fixedFrame(session: { readonly installed: unknown;
  readonly selection: { readonly scene: unknown; readonly frame?: number } | null }): number | null {
  const scene = session.installed;
  const selection = session.selection;
  if (!scene || !selection || selection.scene !== scene) return null;
  return selection.frame ?? null;
}

/** The field's text as it is read: on one line, a line's end pasted in it a space, so that places in it stay. */
export const oneLine = (text: string): string => text.replace(/[\r\n]/g, " ");

/**
 * The selection field's text as `select` reads its selection: `selected` alone (in any case, spaces aside) the saved
 * selection, at the word; any other text parsed whole, its errors at their place in the field; what the field says after
 * one that names other atoms now (saidText) is no part of it.
 */
export function fieldSelection(field: string): CommandSelection {
  const text = unsaid(field), word = text.trim();
  if (word.toLowerCase() === "selected") {
    return { text: word, position: text.length - text.trimStart().length, current: true, parsed: null };
  }
  return { text, position: 0, current: false, parsed: parseSelection(text) };
}

/** What the count's title adds for a selection fixed at frame F. */
export const fixedNote = (frame: number): string => `Fixed at frame ${frame}: these atoms stay selected as the frames `
  + "play. Enter the text again to choose at the frame shown.";

/**
 * The count's title for a result line: the full line, then, on a line of its own, fixedNote's for a selection
 * fixed at `frame` (fixedFrame's); or null (no title) while there is no selection.
 */
export function chipTitle(result: string, frame: number | null = null): string | null {
  if (result === "") return null;
  return frame === null ? result : `${result}\n${fixedNote(frame)}`;
}

/** Whether the count has the class `fixed` (marked by each skin): it is of a selection fixed in time. */
export function chipFixed(result: string, frame: number | null): boolean {
  return result !== "" && frame !== null;
}

/**
 * The field as shown: its text, its result line (the count), the error shown under it (`'error at {position}:
 * {message}'`, '' for none), and whether the text is the one last entered (Enter pressed, and refused) with nothing
 * typed since.
 */
export interface FieldState extends FieldTexts {
  readonly error: string;
  readonly entered: boolean;
}

/**
 * What an event does to the field: 'changed' when the selection or the installed scene changed; 'cleared' for a
 * selection event with no selection on the installed scene and nothing changed (an explicit clear, `pick none`, Select
 * nothing or a click on empty space, of a selection already cleared); 'typed' when the field's text was changed by
 * typing; 'none' otherwise.
 */
export type FieldEvent = "changed" | "cleared" | "typed" | "none";

/**
 * The field after an event, `texts` being fieldTexts of the session: changed, as fieldTexts says, no error; cleared,
 * the result line as fieldTexts says (empty), the error dropped, and the field emptied if it holds the text entered, a
 * text typed since (a draft) kept; typed, the error dropped and the text no longer the one entered; otherwise as it was
 * (a text typed and not entered stays, and so does an error).
 */
export function fieldAfter(state: FieldState, event: FieldEvent, texts: FieldTexts): FieldState {
  if (event === "changed") return { field: texts.field, result: texts.result, error: "", entered: false };
  if (event === "cleared") {
    return { field: state.entered ? texts.field : state.field, result: texts.result, error: "", entered: false };
  }
  if (event === "typed") return { field: state.field, result: state.result, error: "", entered: false };
  return state;
}

/** Whether a value is a colour as the colour input gives it: '#' and six hex digits. */
const isHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

/** The line of a colour, or `default`, on that part of the target: the other parts keep theirs. */
function colourLine(colour: string, selection: boolean, part: Part): string {
  return `color ${colour}, ${partWords(selection, part)}`;
}

/** The colour rule the swatches, the colour and Default made last: the rule as the Session held it then, the selection it
 * was made on (null: everything), and the part. */
export interface ColourMade {
  readonly rule: Rule;
  readonly selection: { readonly text: string; readonly mask: Uint8Array } | null;
  readonly part: Part;
}

/**
 * The number of the rule a colour, or Default, rewrites, or null for a new one: the last rule, when it is the one they made
 * last (`made`, the same rule: nothing has changed, moved or replaced it since), on the same selection (its text and its
 * atoms; or on everything, as then) and the same part.
 */
export function colourRewrites(rules: readonly Rule[], made: ColourMade | null, selection: ColourMade["selection"],
  part: Part): number | null {
  if (made === null || rules.length === 0 || rules[rules.length - 1] !== made.rule || made.part !== part) return null;
  const was = made.selection;
  const same = was === null || selection === null ? was === selection
    : was.text === selection.text && sameAtoms(was.mask, selection.mask);
  return same ? rules.length : null;
}

/**
 * The line a control dispatches on a target: `value` is the colour (#rrggbb) for the colour input and a swatch, `part` the
 * part they and Default act on (partWords). With the selection, the others act on `selected`; with none, on `all`, and
 * Focus, Hide and Show only have no line. Null when there is no line: those three without a selection, and a colour not
 * #rrggbb.
 */
export function barLine(control: BarControl, target: BarTarget, value = "", part: Part = "all"): string | null {
  const selection = target === "selection";
  const on = selection ? "selected" : "all";
  switch (control) {
    case "zoom":
      return `zoom ${on}`;
    case "focus":
      return selection ? "focus selected" : null;
    case "show":
      return `show ${on}`;
    case "hide":
      return selection ? "hide selected" : null;
    case "hide-others":
      return selection ? "show only selected" : null;
    case "colour":
    case "swatch":
      return isHex(value) ? colourLine(value, selection, part) : null;
    case "default":
      return colourLine("default", selection, part);
  }
}

/** A control that has a title: those above, and the field. */
export type TitledControl = BarControl | "field";

/** The title of the field: what it does (it sends no line; Enter selects). */
export const FIELD_TITLE = "Type a selection, then Enter to select its atoms";

/** What a title says in place of a line when the control has none on the target. */
const NEEDS_SELECTION = "needs a selection";

/**
 * A control's title on a target: what it does, ' · ', and the line it sends there, barLine's ('Zoom to the selection ·
 * zoom selected'), or 'needs a selection' where it has none (Focus, Hide and Show only with no selection). `value`
 * is, for a swatch, its name, which the title starts with, then the line that adds its colour ('teal ·
 * color #3fa7a0, selected'); for the colour input a colour, chosen at use, so without one the title names what it sends
 * by its kind (`color COLOUR, …`). Theirs, and Default's, is that line too while a click would rewrite the last rule
 * instead (colourRewrites: `rule N = color …`). `part` is the part the three act on, which they say (partSaid), a swatch
 * after its name but for all of it ('teal on the cartoon · color #3fa7a0, all, cartoon').
 */
export function barTitle(control: TitledControl, target: BarTarget, value = "", part: Part = "all"): string {
  const selection = target === "selection";
  const what = partSaid(selection, "all"), its = partSaid(selection, part);
  const line = (sent: string | null) => sent ?? NEEDS_SELECTION;
  switch (control) {
    case "field":
      return FIELD_TITLE;
    case "zoom":
      return `Zoom to ${what} · ${line(barLine("zoom", target))}`;
    case "focus":
      return `Focus on the selection: ribbon, pocket, ligand (f) · ${line(barLine("focus", target))}`;
    case "show":
      return `Show ${what} · ${line(barLine("show", target))}`;
    case "hide":
      return `Hide the selection · ${line(barLine("hide", target))}`;
    case "hide-others":
      return `Hide everything but the selection · ${line(barLine("hide-others", target))}`;
    case "colour":
      return `Colour ${its} with the colour picked · ${barLine("colour", target, value, part)
        ?? colourLine("COLOUR", selection, part)}`;
    case "swatch": {
      const colour = SWATCHES.find((s) => s.name === value)?.colour ?? "COLOUR";
      return `${value}${part === "all" ? "" : ` on ${its}`} · ${colourLine(colour, selection, part)}`;
    }
    case "default":
      return `Give ${its} the base scheme's colours back · ${line(barLine("default", target, "", part))}`;
  }
}

export interface SelectPanelOptions {
  /** The selection, the installed scene and what hides atoms: the target follows the session's events. */
  readonly session: Session;
  /** The part of the target the colours act on. */
  readonly part: PartChoice;
  /** Run a panel action's command line. */
  readonly dispatch: (line: string) => void;
  /** Run what reads the positions shown in its turn, as the lines are (Commands.inTurn): null, not run, when there is
   * nothing to wait for. */
  readonly inTurn: (run: () => void) => Promise<void> | null;
  /** Say why a colour's line was not run in its turn. */
  readonly failed?: (e: unknown) => void;
}

/** Wire the target and the colours, found by their DOM ids (the swatches made from SWATCHES), and subscribe them to the
 * Session. Returns the function to call with the interactions' partners each time those drawn change (null: none), as the
 * atoms are given them: the strip's count takes them as drawn. */
export function mountSelectPanel({ session, part, dispatch, inTurn, failed }: SelectPanelOptions):
  (partners: Partners | null) => void {
  const strip = $("target");
  const targetName = $("select-target");
  const selectResult = $("select-result");
  const clearButton = $<HTMLButtonElement>("select-clear");
  const below = $("strip-target");
  const selectInput = $<HTMLTextAreaElement>("select-input");
  const errorBox = $("select-error");
  const buttons: readonly (readonly ["zoom" | "focus" | "show" | "hide" | "hide-others", HTMLButtonElement])[] = [
    ["zoom", $("select-zoom")], ["focus", $("selbar-focus")], ["show", $("select-show")], ["hide", $("select-hide")],
    ["hide-others", $("select-hide-others")]];
  const colorInput = $<HTMLInputElement>("select-color");
  const defaultButton = $<HTMLButtonElement>("color-default");
  const swatchButtons = SWATCHES.map(({ name, colour }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "swatch";
    button.dataset.colour = colour;
    button.setAttribute("aria-label", name);
    button.style.setProperty("--swatch", colour);
    return button;
  });
  $("select-swatches").replaceChildren(...swatchButtons);

  /** Whether there is a selection on the installed scene: the controls act on it (as `selected`) only then. */
  const selectionInstalled = () => session.selection !== null && session.selection.scene === session.installed;
  const target = (): BarTarget => selectionInstalled() ? "selection" : "none";
  /** Dispatch a button's line on the target now, if it has one and the button is enabled. */
  const act = (control: BarControl) => {
    if (controlDisabled(control, session)) return;
    const line = barLine(control, target());
    if (line !== null) dispatch(line);
  };
  /** The colour rule the swatches, the colour and Default made last (null: none yet). */
  let coloured: ColourMade | null = null;
  /** Colour the part chosen of the target, both as they are at the click (`value`, a colour or `default`), all of it in one
   * turn: the rule made last rewritten on its own atoms while colourRewrites says so, by the rules there are then; else a
   * rule added. What it is made on is what its line acts on: everything for a click with no selection, though one has come
   * by its turn. */
  const colour = (control: "colour" | "swatch" | "default", value: string) => {
    if (controlDisabled(control, session)) return;
    const on = target(), one = part.now(), line = barLine(control, on, value, one);
    if (line === null) return;
    const send = () => {
      const selection = on === "selection" && selectionInstalled() ? session.selection : null;
      const scene = session.installed, before = session.rules, gone = on === "selection" && selection === null;
      const n = gone ? null : colourRewrites(before, coloured, selection, one); // gone: its line is refused
      try {
        dispatch(n === null || !scene ? line : colorLine(n, value,
          editText(before[n - 1], scene, setsOn(session, scene)), rulePart(one)));
      } finally {
        const rules = session.rules, rule = rules[rules.length - 1];
        const changed = n === null ? rules.length === before.length + 1 : rule !== before[n - 1];
        // Default's rule is of the kind `scheme`.
        if (changed && (rule?.kind === "color" || rule?.kind === "scheme")) coloured = { rule, selection, part: one };
      }
    };
    const waits = inTurn(send);
    if (waits) waits.catch((e: unknown) => failed?.(e)); // not run
    else send();
  };
  /** Each control disabled as controlDisabled says, and titled as barTitle says. */
  const syncControls = () => {
    const now = target(), one = part.now();
    const sync = (control: BarControl, element: HTMLButtonElement | HTMLInputElement, value = "") => {
      element.disabled = controlDisabled(control, session);
      element.title = barTitle(control, now, value, one);
    };
    selectInput.title = barTitle("field", now);
    for (const [control, button] of buttons) sync(control, button);
    sync("colour", colorInput);
    sync("default", defaultButton);
    swatchButtons.forEach((button, k) => sync("swatch", button, SWATCHES[k].name));
  };

  /** What the strip was made from last: it reads every atom, and is made again only for others. */
  let made: readonly unknown[] = [];
  /** The interactions' partners drawn, if any. */
  let partners: Partners | null = null;
  /** The strip and, while atoms are selected, its like under the view, as stripTexts says. */
  const syncStrip = () => {
    const from = [session.installed, session.selection, session.style, session.drawRules, session.objects, partners];
    if (made.length > 0 && from.every((one, k) => one === made[k])) return;
    made = from;
    const { name, count, lit, selected } = stripTexts(session, partners), { result } = fieldTexts(session), frame = fixedFrame(session);
    const seen = shortened(count), every = count ? `${name} · ${count}` : name;
    targetName.textContent = targetName.title = name;
    selectResult.dataset.chip = seen;
    selectResult.classList.toggle("fixed", chipFixed(result, frame));
    const title = chipTitle(result, frame);
    if (title === null) selectResult.removeAttribute("title"); // the strip's own shows there
    else selectResult.title = `${every}\n${title}`;
    strip.classList.toggle("lit", lit);
    clearButton.hidden = !selected;
    below.hidden = !lit;
    strip.title = below.title = every;
    [name, seen].forEach((text, k) => { below.children[k].textContent = text; });
  };

  /** Show `message` under the field, or with '' hide it. */
  const showError = (message: string) => {
    if (errorBox.textContent !== message) errorBox.textContent = message;
    errorBox.hidden = message === "";
    if (message) selectInput.setAttribute("aria-invalid", "true");
    else selectInput.removeAttribute("aria-invalid");
  };

  /** The selection and the installed scene the field last showed, and the words said of them last: it changes only when one
   * of the two has, or, while it holds those words, when they have. */
  let shownSelection: unknown = undefined;
  let shownScene: unknown = undefined;
  let shownWords = "";
  /** The error shown under the field ('' for none), and whether the field holds the text entered that caused it. */
  let error = "";
  let entered = false;
  /** The field, its result line and its error as fieldAfter says for an event. */
  const apply = (event: FieldEvent) => {
    const after = fieldAfter({ field: selectInput.value, result: selectResult.textContent ?? "", error, entered }, event,
      fieldTexts(session));
    if (selectInput.value !== after.field) selectInput.value = after.field;
    if (selectResult.textContent !== after.result) selectResult.textContent = after.result;
    error = after.error;
    entered = after.entered;
    showError(error);
  };
  /** A Session event: the field as fieldAfter says (a text typed and not entered stays until the selection or the
   * scene changes), the strip and the controls. */
  const showSelection = (kind: "selection" | "scene") => {
    const words = fieldTexts(session).field;
    const changed = session.selection !== shownSelection || session.installed !== shownScene
      || (words !== shownWords && selectInput.value === shownWords);
    [shownSelection, shownScene, shownWords] = [session.selection, session.installed, words];
    apply(changed ? "changed" : kind === "selection" && !selectionInstalled() ? "cleared" : "none");
    syncStrip();
    syncControls();
  };
  session.on("selection", () => showSelection("selection"));
  session.on("scene", () => showSelection("scene"));
  session.on("objects", () => showSelection("scene")); // an object renamed, or put elsewhere: other words, maybe
  session.on("style", syncStrip);
  session.on("rules", syncStrip);
  // A text typed drops the error, and after one entered and refused it is a draft: an explicit clear keeps it.
  selectInput.addEventListener("input", () => apply("typed"));
  /** What is wrong with the text entered, under the field: with a draft typed since it was entered, it is no longer the
   * field's. The last selection stays, and so do the controls and the strip, as it set them. */
  const refuse = (text: string, message: string) => {
    error = message;
    entered = oneLine(selectInput.value) === text;
    showError(error);
  };
  const evaluateField = (text: string) => {
    if (!session.installed) return;
    try {
      // As `select` evaluates it (chosen()): `selected` and the named sets are the session's, the text kept holds
      // their texts instead of their names, and its atoms are chosen at the frame it says (the frame shown if it uses
      // `within`).
      const chose = chosen({ session }, fieldSelection(text));
      session.setSelection({ scene: chose.scene, mask: chose.mask, atoms: chose.atoms, residues: chose.residues,
        text: chose.text });
    } catch (e) {
      if (!(e instanceof SelectionError) && !(e instanceof CommandError)) throw e;
      refuse(text, `error at ${e.position}: ${e.message}`);
    }
  };
  /** The text entered, evaluated now, or once the frame shown has its water: as it was entered, whatever is typed since. */
  const enterField = () => {
    const text = oneLine(selectInput.value), evaluate = () => evaluateField(text);
    const waits = inTurn(evaluate);
    if (waits) waits.catch((e: unknown) => refuse(text, e instanceof Error ? e.message : String(e)));
    else evaluate();
  };
  selectInput.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault(); // it never writes a line
    enterField();
  });
  clearButton.onclick = () => dispatch("pick none");
  for (const [control, button] of buttons) button.onclick = () => act(control);
  colorInput.onchange = () => colour("colour", colorInput.value);
  defaultButton.onclick = () => colour("default", "default");
  part.follow(syncControls);
  swatchButtons.forEach((button, k) => {
    const value = SWATCHES[k].colour;
    button.onclick = () => {
      colorInput.value = value;
      colour("swatch", value);
    };
  });
  syncStrip();
  syncControls();
  return (drawn) => {
    partners = drawn;
    syncStrip();
  };
}
