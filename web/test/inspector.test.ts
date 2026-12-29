// The right panel's two tabs (ui/inspector.ts) on stand-ins for the page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { INSPECTOR_TABS, inspectorAnswer, mountInspector, tabAfterKey } from "../src/ui/inspector.ts";

/** A stand-in for an element of the page: its listeners, attributes, `hidden` and tabindex. */
class FakeElement extends EventTarget {
  static focused: FakeElement | null = null;
  readonly attributes = new Map<string, string>();
  hidden = false;
  tabIndex = 0;
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  focus(): void { FakeElement.focused = this; }
}

/** The tabs mounted, the panel shown at first; what they show, and a click and a key on a tab. */
function mounted(t: TestContext) {
  const elements = new Map<string, FakeElement>();
  const element = (id: string) => elements.get(id) ?? elements.set(id, new FakeElement()).get(id)!;
  Object.defineProperty(globalThis, "document", { value: { getElementById: element }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const panel = { on: true };
  const inspector = mountInspector({ shown: () => panel.on, show: (on) => { panel.on = on; } });
  /** The tab whose own shows, the one marked, and the one the Tab key reaches: the same one always. */
  const shown = () => {
    const [own, marked, reached] = [INSPECTOR_TABS.filter((tab) => !element(`inspector-${tab}`).hidden),
      INSPECTOR_TABS.filter((tab) => element(`tab-${tab}`).attributes.get("aria-selected") === "true"),
      INSPECTOR_TABS.filter((tab) => element(`tab-${tab}`).tabIndex === 0)];
    assert.deepEqual([own.length, marked, reached], [1, own, own]);
    return own[0];
  };
  /** A key pressed on a tab; whether it goes on to the page. */
  const press = (tab: string, key: string) => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key });
    let went = true;
    event.stopPropagation = () => { went = false; };
    element(`tab-${tab}`).dispatchEvent(event);
    return went;
  };
  return { inspector, panel, element, shown, press, click: (tab: string) => element(`tab-${tab}`).dispatchEvent(new Event("click")) };
}

test("the page has the tabs Style and Figure, Style shown first", (t) => {
  assert.deepEqual(INSPECTOR_TABS, ["item", "figure"]);
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const list = /<div role="tablist" id="inspector-tabs">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  assert.deepEqual([...list.matchAll(/id="(tab-\w+)" aria-controls="(inspector-\w+)"[^>]*>(\w+)</g)].map((m) => m.slice(1)),
    [["tab-item", "inspector-item", "Style"], ["tab-figure", "inspector-figure", "Figure"]]);
  const { inspector, shown } = mounted(t);
  assert.deepEqual([shown(), inspector.answer()], ["item", "inspector docked, item"]);
});

test("a press on a tab shows it, and on the one shown changes nothing", (t) => {
  const { inspector, panel, shown, click } = mounted(t);
  click("figure");
  assert.deepEqual([shown(), inspector.answer()], ["figure", "inspector docked, figure"]);
  click("figure");
  assert.deepEqual([shown(), panel.on], ["figure", true]);
  click("item");
  assert.equal(shown(), "item");
});

test("ui inspector shows a tab and the panel with it; fold and close hide the panel, its tab kept", (t) => {
  const { inspector, panel, shown } = mounted(t);
  assert.equal(inspector.show("figure"), "inspector docked, figure");
  for (const hide of ["fold", "close"] as const) {
    assert.deepEqual([inspector.show(hide), panel.on, shown()], ["inspector rail, closed", false, "figure"]);
    assert.equal(inspector.show(hide), "inspector rail, closed");
    assert.deepEqual([inspector.show("figure"), panel.on], ["inspector docked, figure", true]);
  }
  panel.on = false; // `ui right off`
  assert.equal(inspector.answer(), "inspector rail, closed");
  assert.deepEqual([inspector.show("item"), panel.on, shown()], ["inspector docked, item", true, "item"]);
  assert.deepEqual([inspectorAnswer(true, "figure"), inspectorAnswer(false, "figure")],
    ["inspector docked, figure", "inspector rail, closed"]);
});

test("the arrows, Home and End move between the tabs, round the ends; other keys do not", () => {
  assert.equal(tabAfterKey("item", "ArrowRight"), "figure");
  assert.equal(tabAfterKey("item", "ArrowDown"), "figure");
  assert.equal(tabAfterKey("figure", "ArrowRight"), "item");
  assert.equal(tabAfterKey("figure", "ArrowLeft"), "item");
  assert.equal(tabAfterKey("item", "ArrowUp"), "figure");
  assert.equal(tabAfterKey("figure", "Home"), "item");
  assert.equal(tabAfterKey("item", "End"), "figure");
  assert.equal(tabAfterKey("item", "Enter"), null);
  assert.equal(tabAfterKey("item", " "), null);
});

test("a key that moves along the tabs, and Space, which presses one, go no further; another does", (t) => {
  const { element, press } = mounted(t);
  assert.equal(press("item", "ArrowRight"), false);
  assert.equal(FakeElement.focused, element("tab-figure"));
  assert.deepEqual([element("tab-item").tabIndex, element("tab-figure").tabIndex], [-1, 0]);
  assert.equal(press("figure", " "), false);
  assert.equal(press("figure", "f"), true);
  assert.equal(press("figure", "Escape"), true);
});
