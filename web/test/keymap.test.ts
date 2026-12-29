import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { Commands } from "../src/session/commands.ts";
import { registerFocusCommands } from "../src/session/focus_commands.ts";
import { Session } from "../src/session/session.ts";
import { historyLine, mountKeymap, SELECTION_KEYS } from "../src/ui/keymap.ts";

/** A key press with no modifier but those given. */
const press = (key: string, mods: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean } = {}) =>
  ({ key, ctrlKey: mods.ctrl ?? false, metaKey: mods.meta ?? false, shiftKey: mods.shift ?? false,
    altKey: mods.alt ?? false });

test("Ctrl+Z and Cmd+Z undo; Ctrl+Shift+Z, Cmd+Shift+Z and Ctrl+Y redo", () => {
  assert.equal(historyLine(press("z", { ctrl: true })), "undo");
  assert.equal(historyLine(press("z", { meta: true })), "undo");
  assert.equal(historyLine(press("Z", { ctrl: true })), "undo"); // caps lock
  assert.equal(historyLine(press("Z", { ctrl: true, shift: true })), "redo");
  assert.equal(historyLine(press("z", { meta: true, shift: true })), "redo"); // macOS keeps the lower case with Cmd
  assert.equal(historyLine(press("y", { ctrl: true })), "redo");
});

test("other keys and modifiers dispatch nothing for the history", () => {
  assert.equal(historyLine(press("z")), null);
  assert.equal(historyLine(press("Z", { shift: true })), null);
  assert.equal(historyLine(press("z", { ctrl: true, alt: true })), null);
  assert.equal(historyLine(press("z", { ctrl: true, meta: true })), null);
  assert.equal(historyLine(press("y", { meta: true })), null);
  assert.equal(historyLine(press("Y", { ctrl: true, shift: true })), null);
  assert.equal(historyLine(press("y")), null);
  assert.equal(historyLine(press("k", { ctrl: true })), null);
});

test("the selection keys: ] widens, [ goes back, f focuses on the selection", () => {
  assert.deepEqual({ ...SELECTION_KEYS }, { "]": "widen", "[": "select back", f: "focus selected" });
});

test("f's line is refused, as the other selection keys', when there is no selection", () => {
  const commands = new Commands();
  registerFocusCommands(commands, { session: new Session({ ...DEFAULT_STYLE }, "studio") });
  const told: string[] = [];
  commands.onDispatch((line, origin) => told.push(`${origin}: ${line}`));
  assert.deepEqual(commands.dispatch(SELECTION_KEYS.f, "key"),
    { ok: false, position: 6, message: "there is no selection" });
  assert.deepEqual(told, ["key: focus selected"]);
});

test("with a trajectory open, Space belongs to a button or a box in focus, and the arrows to a slider but the bar's", (t) => {
  class Input {
    readonly type: string;
    readonly id: string;
    constructor(type: string, id = "") {
      this.type = type;
      this.id = id;
    }
  }
  class Button {}
  class TextArea {}
  const page = { activeElement: null as unknown }, window = new EventTarget();
  const globals = { document: page, window, HTMLInputElement: Input, HTMLButtonElement: Button,
    HTMLSelectElement: class {}, HTMLTextAreaElement: TextArea };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  const lines: string[] = [], none = () => undefined;
  const playback = { trajectory: {} as unknown, playing: false };
  mountKeymap({ dispatch: (line) => { lines.push(line); }, dispatchSelection: none, dispatchHistory: none, playback,
    poses: { browser: null }, marks: () => true });
  /** The lines Space, ← and → send with this in focus; a key that sends none is left to it. */
  const sent = (focus: unknown) => {
    page.activeElement = focus;
    return [" ", "ArrowLeft", "ArrowRight"].map((key) => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), press(key), { repeat: false });
      lines.length = 0;
      window.dispatchEvent(event);
      assert.equal(event.defaultPrevented, lines.length > 0);
      return lines[0] ?? null;
    });
  };
  const all = ["play", "step -1", "step 1"];
  assert.deepEqual(sent(null), all);
  assert.deepEqual(sent(new Button()), [null, "step -1", "step 1"]);
  assert.deepEqual(sent(new Input("checkbox")), [null, "step -1", "step 1"]);
  assert.deepEqual(sent(new Input("range", "lobes-opacity")), ["play", null, null]);
  assert.deepEqual(sent(new Input("range", "frame")), all);
  assert.deepEqual(sent(new Input("color")), all);
  assert.deepEqual(sent(new Input("text")), [null, null, null]);
  assert.deepEqual(sent(new TextArea()), [null, null, null]); // the selection's field: its keys are its own
  playback.trajectory = null;
  assert.deepEqual(sent(null), [null, null, null]);
});
