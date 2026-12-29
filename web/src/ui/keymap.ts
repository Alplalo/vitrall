// The window's keys for playback, poses, the selection and its marks, each dispatching a command line: space plays or
// pauses, ArrowLeft and ArrowRight step a frame, while a trajectory is open; ArrowDown and ArrowUp go to the next and
// previous pose, while poses are open; ] widens the selection, [ goes back to the previous one and f focuses on it
// (`focus selected`); g turns the selection marks off or on. Keys are ignored while a select, a text area or a text or
// number input has focus, and the selection
// and marks keys with Ctrl, Meta or Alt held (Command+[ and Command+] are the browser's back and forward on macOS).
// Space is ignored too while a button or a box has focus: it presses it, as on any page; and so are the left and right
// arrows while a slider has it, which they move, but for the playback bar's own. (Escape is ui/mouse.ts's.)
// Ctrl+Z (Cmd+Z on macOS) undoes, Ctrl+Shift+Z, Cmd+Shift+Z and Ctrl+Y redo (historyLine), except while a text or
// number input or a text area has focus: there the field's own undo works.

export interface KeymapOptions {
  /** Run a key's command line. */
  readonly dispatch: (line: string) => void;
  /** Run a selection key's command line (`widen`, `select back`, `focus selected`), which the view's state may
   * refuse. */
  readonly dispatchSelection: (line: string) => void;
  /** Run `undo` or `redo`, which are refused when there is nothing to undo or redo. */
  readonly dispatchHistory: (line: string) => void;
  /** The trajectory's playback: whether one is open, and whether it plays. */
  readonly playback: { readonly trajectory: unknown; readonly playing: boolean };
  /** The pose browser: whether one is open. */
  readonly poses: { readonly browser: unknown };
  /** Whether the selection marks are on: g turns them off if so, else on. */
  readonly marks: () => boolean;
}

/** Whether the focus is in a control that takes these keys itself: a select, a text area, or a text or number input. */
function focusTakesKeys(): boolean {
  const focus = document.activeElement;
  return focus instanceof HTMLSelectElement || focus instanceof HTMLTextAreaElement ||
    (focus instanceof HTMLInputElement && (focus.type === "text" || focus.type === "number"));
}

/** Whether the focus is in a control that Space presses: a button, or a box to tick. */
function focusPressed(): boolean {
  const focus = document.activeElement;
  return focus instanceof HTMLButtonElement || (focus instanceof HTMLInputElement && focus.type === "checkbox");
}

/** Whether the focus is in a control that the left and right arrows move: a slider, but not the playback bar's, whose
 * frames they step. */
function focusSlides(): boolean {
  const focus = document.activeElement;
  return focus instanceof HTMLInputElement && focus.type === "range" && focus.id !== "frame";
}

/** Whether Ctrl, Meta or Alt is held: the browser's or the system's shortcut, not one of the view's keys. */
function modified(e: KeyboardEvent): boolean {
  return e.ctrlKey || e.metaKey || e.altKey;
}

/** Whether the focus is in a field with its own undo: a text or number input, or a text area. */
function focusUndoes(): boolean {
  const focus = document.activeElement;
  return focus instanceof HTMLTextAreaElement ||
    (focus instanceof HTMLInputElement && (focus.type === "text" || focus.type === "number"));
}

/** The selection keys and the line each dispatches. */
export const SELECTION_KEYS: Readonly<Record<string, string>> = { "]": "widen", "[": "select back",
  f: "focus selected" };

/** What historyLine reads of a key event. */
export interface KeyPress {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/**
 * The line a key dispatches for the history, or null: Ctrl+Z or Cmd+Z (one of Ctrl and Meta, without Alt) `undo`;
 * with Shift, `redo`; Ctrl+Y (without Meta, Shift or Alt) `redo`.
 */
export function historyLine(e: KeyPress): "undo" | "redo" | null {
  if (e.altKey || e.ctrlKey === e.metaKey) return null;
  const key = e.key.toLowerCase();
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  if (key === "y" && e.ctrlKey && !e.shiftKey) return "redo";
  return null;
}

/** Add the window's key handlers for playback, poses, the selection and its marks, and undo and redo. */
export function mountKeymap({ dispatch, dispatchSelection, dispatchHistory, playback, poses, marks }: KeymapOptions):
  void {
  window.addEventListener("keydown", (e) => {
    const line = historyLine(e);
    if (line === null || focusUndoes()) return;
    e.preventDefault();
    dispatchHistory(line);
  });
  window.addEventListener("keydown", (e) => {
    if (!playback.trajectory || focusTakesKeys()) return;
    if (e.key === " ") {
      if (focusPressed()) return; // the control takes it: pressed
      e.preventDefault();
      if (!e.repeat) dispatch(playback.playing ? "pause" : "play");
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (focusSlides()) return; // the slider takes it: moved
      e.preventDefault();
      dispatch(e.key === "ArrowLeft" ? "step -1" : "step 1");
    }
  });
  window.addEventListener("keydown", (e) => {
    if (!poses.browser || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    if (focusTakesKeys()) return;
    e.preventDefault();
    // In the list's order, from the pose last asked for; at an end the selection is the pose already asked for: it
    // still starts, and resolves as the pose shown.
    dispatch(e.key === "ArrowDown" ? "pose next" : "pose previous");
  });
  window.addEventListener("keydown", (e) => {
    const line = Object.hasOwn(SELECTION_KEYS, e.key) ? SELECTION_KEYS[e.key] : undefined;
    if (line === undefined || modified(e) || focusTakesKeys()) return;
    e.preventDefault();
    dispatchSelection(line);
  });
  window.addEventListener("keydown", (e) => {
    if ((e.key !== "g" && e.key !== "G") || modified(e) || focusTakesKeys()) return;
    e.preventDefault();
    if (!e.repeat) dispatch(marks() ? "marks off" : "marks on");
  });
}
