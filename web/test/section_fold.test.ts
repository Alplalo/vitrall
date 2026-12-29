import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { INTERACTIONS_FOLD, INTERACTIONS_FOLD_KEY, interactionsCountText } from "../src/ui/interactions_panel.ts";
import { RULES_FOLD } from "../src/ui/rules_fold.ts";
import { countText, foldChevron, foldedFrom, mountSectionFold, sectionFoldTitle } from "../src/ui/section_fold.ts";

test("a heading's count: empty for none, '1 ONE', then 'N MANY'", () => {
  assert.equal(countText(0, "interaction", "interactions"), "");
  assert.equal(countText(-1, "interaction", "interactions"), "");
  assert.equal(countText(1, "interaction", "interactions"), "1 interaction");
  assert.equal(countText(12, "interaction", "interactions"), "12 interactions");
});

test("the stored value: only 'folded' folds; anything else or an unreadable storage is open", () => {
  assert.equal(foldedFrom(() => "folded"), true);
  assert.equal(foldedFrom(() => "open"), false);
  assert.equal(foldedFrom(() => null), false);
  assert.equal(foldedFrom(() => { throw new Error("storage refused"); }), false);
});

test("a section that starts folded stays so until the browser keeps 'open'", () => {
  assert.equal(foldedFrom(() => null, true), true);
  assert.equal(foldedFrom(() => "other", true), true);
  assert.equal(foldedFrom(() => { throw new Error("storage refused"); }, true), true);
  assert.equal(foldedFrom(() => "open", true), false);
  assert.equal(foldedFrom(() => "folded", true), true);
});

test("the fold button's title and chevron", () => {
  assert.equal(sectionFoldTitle("the interactions", false), "Hide the interactions");
  assert.equal(sectionFoldTitle("the interactions", true), "Show the interactions");
  assert.equal(foldChevron(false), "▾");
  assert.equal(foldChevron(true), "▸");
});

test("the two sections' folds: their ids, names and storage keys, apart", () => {
  assert.deepEqual(RULES_FOLD, { label: "Style rules", what: "the style rules", button: "rules-fold",
    body: "style-rules-body", count: "rules-count", key: "vitrall.rules-fold", folded: true });
  assert.deepEqual(INTERACTIONS_FOLD, { label: "Interactions", what: "the interactions", button: "interactions-fold",
    body: "interactions-body", count: "interactions-count", key: "vitrall.interactions-fold" });
  assert.equal(INTERACTIONS_FOLD_KEY, "vitrall.interactions-fold");
});

test("the Interactions count: empty with none drawn, '1 interaction', 'N interactions'", () => {
  assert.equal(interactionsCountText(0), "");
  assert.equal(interactionsCountText(1), "1 interaction");
  assert.equal(interactionsCountText(37), "37 interactions");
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

/** Both sections' headings, buttons, counts and bodies; `stored` the storage's values. */
function fakePage(stored: Map<string, string>) {
  const elements: Record<string, FakeElement> = {};
  const section = (spec: typeof RULES_FOLD) => {
    const heading = new FakeElement();
    const button = new FakeElement();
    button.parentElement = heading;
    elements[spec.button] = button;
    elements[spec.count] = new FakeElement();
    elements[spec.body] = new FakeElement();
    return { heading, button, count: elements[spec.count], body: elements[spec.body] };
  };
  const rules = section(RULES_FOLD);
  const interactions = section(INTERACTIONS_FOLD);
  stub("document", { getElementById: (id: string) => elements[id] ?? null });
  stub("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  return { rules, interactions };
}

test("mounted: open or folded as each starts, named; folding one leaves the other as it is; each choice stored apart", () => {
  const stored = new Map<string, string>();
  const { rules, interactions } = fakePage(stored);
  mountSectionFold(RULES_FOLD);
  const showCount = mountSectionFold(INTERACTIONS_FOLD);
  const { heading, button, count, body } = interactions;
  assert.equal(button.attributes.get("aria-label"), "Interactions");
  assert.equal(rules.button.attributes.get("aria-label"), "Style rules");
  assert.equal(body.hidden, false);
  assert.equal(button.attributes.get("aria-expanded"), "true");
  assert.equal(button.title, "Hide the interactions");
  assert.deepEqual([rules.body.hidden, rules.button.attributes.get("aria-expanded"), rules.button.title, rules.button.textContent],
    [true, "false", "Show the style rules", "▸"]);
  assert.equal(stored.size, 0, "nothing stored before a click");

  showCount("3 interactions");
  assert.equal(count.textContent, "3 interactions");

  button.click();
  assert.equal(body.hidden, true);
  assert.equal(button.attributes.get("aria-expanded"), "false");
  assert.equal(button.title, "Show the interactions");
  assert.equal(button.textContent, "▸");
  assert.equal(stored.get("vitrall.interactions-fold"), "folded");
  assert.equal(count.textContent, "3 interactions", "the count kept while folded");
  assert.equal(rules.body.hidden, true, "Style rules left folded");
  assert.equal(stored.has("vitrall.rules-fold"), false);

  heading.click();
  assert.equal(body.hidden, false);
  assert.equal(button.attributes.get("aria-expanded"), "true");
  assert.equal(stored.get("vitrall.interactions-fold"), "open");

  showCount("");
  assert.equal(count.textContent, "");
});

test("mounted with a choice stored, each section starts by its own", () => {
  const { rules, interactions } = fakePage(new Map([["vitrall.interactions-fold", "folded"], ["vitrall.rules-fold", "open"]]));
  mountSectionFold(RULES_FOLD);
  mountSectionFold(INTERACTIONS_FOLD);
  assert.equal(interactions.body.hidden, true);
  assert.equal(interactions.button.attributes.get("aria-expanded"), "false");
  assert.equal(interactions.button.title, "Show the interactions");
  assert.equal(rules.body.hidden, false);
});
