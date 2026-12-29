import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { Session } from "../src/session/session.ts";
import { FOLD_KEY, foldChevron, foldedFrom, foldTitle, mountRulesFold, rulesCountText } from "../src/ui/rules_fold.ts";

test("the heading's count: empty with no rule, '1 rule', then 'N rules'", () => {
  assert.equal(rulesCountText(0), "");
  assert.equal(rulesCountText(1), "1 rule");
  assert.equal(rulesCountText(3), "3 rules");
  assert.equal(rulesCountText(12), "12 rules");
});

test("the stored value: only 'folded' folds; missing, 'open', anything else or an unreadable storage is open", () => {
  assert.equal(FOLD_KEY, "vitrall.rules-fold");
  assert.equal(foldedFrom(() => "folded"), true);
  assert.equal(foldedFrom(() => "open"), false);
  assert.equal(foldedFrom(() => null), false);
  assert.equal(foldedFrom(() => "Folded"), false);
  assert.equal(foldedFrom(() => { throw new Error("storage refused"); }), false);
});

test("the fold button's title and chevron", () => {
  assert.equal(foldTitle(false), "Hide the style rules");
  assert.equal(foldTitle(true), "Show the style rules");
  assert.equal(foldChevron(false), "▾");
  assert.equal(foldChevron(true), "▸");
});

/** A stand-in for an element of the page, as much of one as the fold uses. */
class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly listeners: Array<() => void> = [];
  parentElement: FakeElement | null = null;
  hidden = false;
  title = "";
  textContent: string | null = "";
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  addEventListener(_type: string, listener: () => void): void { this.listeners.push(listener); }
  /** A click on it, bubbling to its parent. */
  click(): void {
    for (const listener of this.listeners) listener();
    this.parentElement?.click();
  }
}

const saved = new Map<string, PropertyDescriptor | undefined>();
/** Replace the global `name` by `value` for the test, the original kept to restore. */
function stub(name: string, value: unknown): void {
  if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterEach(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  saved.clear();
});

/** The heading (the fold button's parent), its button, the count and the body; `stored` the storage's values. */
function fakePage(stored: Map<string, string>) {
  const heading = new FakeElement();
  const button = new FakeElement();
  button.parentElement = heading;
  const elements: Record<string, FakeElement> = {
    "rules-fold": button, "rules-count": new FakeElement(), "style-rules-body": new FakeElement(),
  };
  stub("document", { getElementById: (id: string) => elements[id] ?? null });
  stub("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  return { heading, button, count: elements["rules-count"], body: elements["style-rules-body"] };
}

test("mounted: folded at first; the button opens and folds, the heading too, each stored; the count follows the rules", () => {
  const stored = new Map<string, string>();
  const { heading, button, count, body } = fakePage(stored);
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  mountRulesFold(session);
  assert.equal(body.hidden, true);
  assert.equal(button.attributes.get("aria-expanded"), "false");
  assert.equal(button.title, "Show the style rules");
  assert.equal(button.textContent, "▸");
  assert.equal(count.textContent, "");
  assert.equal(stored.size, 0, "nothing stored before a click");

  button.click();
  assert.equal(body.hidden, false);
  assert.equal(button.attributes.get("aria-expanded"), "true");
  assert.equal(button.title, "Hide the style rules");
  assert.equal(button.textContent, "▾");
  assert.equal(stored.get(FOLD_KEY), "open");

  button.click();
  assert.equal(body.hidden, true);
  assert.equal(button.attributes.get("aria-expanded"), "false");
  assert.equal(button.title, "Show the style rules");
  assert.equal(button.textContent, "▸");
  assert.equal(stored.get(FOLD_KEY), "folded");

  session.addRule({ kind: "show", value: false }, "all", Uint8Array.from([1]));
  assert.equal(count.textContent, "1 rule");
  assert.equal(body.hidden, true, "a rule added while folded leaves it folded");
  session.addRule({ kind: "show", value: true }, "all", Uint8Array.from([1]));
  assert.equal(count.textContent, "2 rules");

  heading.click();
  assert.equal(body.hidden, false);
  assert.equal(button.attributes.get("aria-expanded"), "true");
  assert.equal(stored.get(FOLD_KEY), "open");
});

test("mounted with a choice stored: it starts by it", () => {
  for (const kept of ["open", "folded"]) {
    const { button, body } = fakePage(new Map([[FOLD_KEY, kept]]));
    mountRulesFold(new Session({ ...DEFAULT_STYLE }, "studio"));
    assert.deepEqual([body.hidden, button.attributes.get("aria-expanded")], [kept === "folded", String(kept === "open")]);
  }
});
