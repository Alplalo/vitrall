// The command palette (Ctrl+K) on stand-ins for the page: what its rows say of their actions, and what a click or Enter
// on one does. How the actions are found is actions.test.ts's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { type Action, type Facts, type Need, type State } from "../src/session/actions.ts";
import { mountPalette } from "../src/ui/palette.ts";

/** A stand-in for an element of the page. */
class Fake extends EventTarget {
  static focused: Fake | null = null;
  id = "";
  className = "";
  textContent = "";
  value = "";
  hidden = false;
  isConnected = true;
  children: Fake[] = [];
  readonly attributes = new Map<string, string>();
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  removeAttribute(name: string): void { this.attributes.delete(name); }
  append(...added: Fake[]): void { this.children.push(...added); }
  replaceChildren(...now: Fake[]): void { this.children = now; }
  scrollIntoView(): void {}
  contains(other: unknown): boolean { return other === this || this.children.some((child) => child.contains(other)); }
  focus(): void { Fake.focused = this; }
  blur(): void { Fake.focused = null; }
}

const ACTIONS: Action[] = [
  { id: "zoom.selection", title: "Zoom to the selection", line: "zoom selected", group: "View",
    needs: ["scene", "selection"] },
  { id: "marks.on", title: "Selection marks on", line: "marks on", group: "View", key: "g", state: "marks" },
  { id: "marks.off", title: "Selection marks off", line: "marks off", group: "View", key: "g" },
  { id: "select.widen", title: "Widen the selection", line: "widen", group: "Select", key: "]",
    needs: ["scene", "selection"] },
  { id: "zoom.all", title: "Zoom to all atoms", line: "zoom all", group: "View", needs: ["scene"] },
];

/** The palette mounted and opened, on a view without `missing` and with `on`; `lines` are those it runs. */
function mounted(t: TestContext, { missing, on, actions = ACTIONS, platform = "Win32" }:
  { missing: Set<Need>; on: Set<State>; actions?: Action[]; platform?: string }) {
  const page = new Map<string, Fake>();
  const element = (id: string) => page.get(id) ?? page.set(id, new Fake()).get(id)!;
  const document = Object.assign(new EventTarget(), { getElementById: element, createElement: () => new Fake() });
  Object.defineProperty(document, "activeElement", { get: () => Fake.focused });
  const globals = { document, window: new EventTarget(), HTMLElement: Fake, Node: Fake, navigator: { platform } };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  const [box, input, list] = ["palette", "palette-input", "palette-list"].map(element);
  box.hidden = true;
  box.append(input, list);
  const facts: Facts = { has: (need) => !missing.has(need), on: (state) => on.has(state) };
  const lines: string[] = [];
  const palette = mountPalette({ actions: () => actions, facts, choose: ({ line }) => {
    assert.ok(box.hidden, "the list is still open: the focus would leave what was chosen");
    lines.push(line);
  } });
  /** Each row: its title, whether it is greyed, and its end's class and text. */
  const rows = () => list.children.map((row) => {
    const [title, , end] = row.children;
    return [title.textContent, row.attributes.get("aria-disabled") === "true", end?.className, end?.textContent];
  });
  const row = (title: string) => list.children.find((r) => r.children[0].textContent === title)!;
  const press = (key: string) => box.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key }));
  palette.open();
  return { palette, lines, rows, press, list, click: (title: string) => row(title).dispatchEvent(new Event("click")) };
}

test("a row says why its line would be refused, or that it is on, in the place of its key", (t) => {
  const { rows, list } = mounted(t, { missing: new Set(["selection"]), on: new Set(["marks"]) });
  assert.deepEqual(rows(), [
    ["Zoom to the selection", true, "palette-note", "needs a selection"],
    ["Selection marks on", false, "palette-note", "on"],
    ["Selection marks off", false, "palette-key", "g"],
    ["Widen the selection", true, "palette-note", "needs a selection"],
    ["Zoom to all atoms", false, undefined, undefined],
  ]);
  // Its line is there still; a row that is not greyed has no such attribute.
  assert.equal(list.children[0].children[1].textContent, "zoom selected");
  assert.deepEqual(list.children.map((row) => row.attributes.has("aria-disabled")), [true, false, false, true, false]);
});

test("a row's key is written as the computer writes it", (t) => {
  const actions: Action[] = [{ id: "history.redo", title: "Redo", line: "redo", group: "View", key: "Ctrl+Shift+Z" }];
  for (const [platform, key] of [["MacIntel", "⇧⌘Z"], ["Linux x86_64", "Ctrl+Shift+Z"]]) {
    const { rows } = mounted(t, { missing: new Set(), on: new Set(), actions, platform });
    assert.deepEqual(rows(), [["Redo", false, "palette-key", key]]);
  }
});

test("a click or Enter on a greyed row does nothing, and the list stays; on another it runs and closes", (t) => {
  const { palette, lines, press, click } = mounted(t, { missing: new Set(["selection"]), on: new Set() });
  press("Enter"); // the first, greyed, is the active one
  click("Widen the selection");
  assert.deepEqual([lines, palette.isOpen, palette.shown().length], [[], true, ACTIONS.length]);
  press("ArrowDown"); // the arrows go through them all
  press("Enter");
  assert.deepEqual([lines, palette.isOpen], [["marks on"], false]);
  palette.open();
  click("Zoom to all atoms");
  assert.deepEqual([lines, palette.isOpen], [["marks on", "zoom all"], false]);
});

test("a row shown greyed never runs: a click or Enter makes the list again, and what it then offers runs", (t) => {
  const missing = new Set<Need>(["scene", "selection"]);
  const { palette, lines, rows, press, click } = mounted(t, { missing, on: new Set() });
  const said = () => [rows()[0], rows()[4]].map(([, greyed, , end]) => [greyed, end]);
  assert.deepEqual(said(), [[true, "nothing is open"], [true, "nothing is open"]]);
  missing.delete("scene"); // the view changes behind the list
  click("Zoom to all atoms");
  assert.deepEqual([lines, palette.isOpen], [[], true]);
  assert.deepEqual(said(), [[true, "needs a selection"], [false, undefined]]);
  missing.delete("selection");
  press("Enter"); // the first row, shown greyed, the active one still
  assert.deepEqual([lines, palette.isOpen, said()], [[], true, [[false, undefined], [false, undefined]]]);
  press("Enter");
  assert.deepEqual([lines, palette.isOpen], [["zoom selected"], false]);
});

test("a row shown free whose line would be refused by now does nothing, and is greyed; the active row stays", (t) => {
  const missing = new Set<Need>();
  const { palette, lines, rows, press, list, click } = mounted(t, { missing, on: new Set() });
  const active = () => list.children.map((row) => row.attributes.get("aria-selected") === "true").indexOf(true);
  for (let k = 0; k < 3; k++) press("ArrowDown");
  missing.add("selection");
  press("Enter");
  assert.deepEqual([lines, palette.isOpen, active()], [[], true, 3]);
  assert.deepEqual(rows()[3], ["Widen the selection", true, "palette-note", "needs a selection"]);
  missing.add("scene");
  click("Zoom to all atoms");
  assert.deepEqual([lines, palette.isOpen, active()], [[], true, 3]);
  assert.deepEqual(rows()[4], ["Zoom to all atoms", true, "palette-note", "nothing is open"]);
});

test("the skin greys the title and the line of such a row, and gives it no hand", () => {
  const css = readFileSync(new URL("../static/skins/taller/skin.css", import.meta.url), "utf8");
  const greyed = "#palette-list li[aria-disabled=true]";
  assert.ok(css.includes(`${greyed} .palette-title, ${greyed} .palette-line {\n  color: var(--text-off);\n}`));
  assert.ok(css.includes(`${greyed} { cursor: default; }`));
});
