// The menus the left panel's buttons and the scenes' open (ui/popup.ts), on a stand-in for the page: the pointer, the keys and the focus.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mountPopup, type PopupRow, rowAfter } from "../src/ui/popup.ts";
import { Fake, fakePage } from "./fake_page.ts";

/** A button with a menu of three rows, the second greyed, and another control of the page; what was chosen. */
function mounted(t: TestContext) {
  const page = fakePage(t, ["button", "other"]), button = page.element("button"), chosen: string[] = [];
  const run = (words: string) => (shift: boolean) => {
    assert.equal(Fake.focused, button, "the focus is not back on the button as the row is run");
    chosen.push(shift ? `${words}+` : words);
  };
  const rows: PopupRow[] = [{ words: "Zoom", end: "zoom all", run: run("Zoom") },
    { words: "Close", end: "close a", why: "it is the only one", run: run("Close") }, { words: "Copy", end: "copy a", run: run("Copy") }];
  const popup = mountPopup(button as unknown as HTMLElement, "a", () => rows);
  return { ...page, button, chosen, popup, rows_: rows, at: () => Fake.focused!.children[0]?.textContent };
}

test("a press on the button opens the menu, on its first row, and a second closes it, the focus on the button", (t) => {
  const { button, click, menu, rows, at } = mounted(t);
  assert.deepEqual([button.getAttribute("aria-haspopup"), button.getAttribute("aria-expanded"), menu()], ["menu", "false", null]);
  click(button);
  assert.deepEqual([button.getAttribute("aria-expanded"), menu()!.getAttribute("aria-label"), at()], ["true", "a", "Zoom"]);
  assert.deepEqual(rows(), [["Zoom", "zoom all"], ["Close", "it is the only one"], ["Copy", "copy a"]]);
  assert.deepEqual(menu()!.children.map((row) => [row.getAttribute("role"), row.tabIndex, row.getAttribute("aria-disabled")]),
    [["menuitem", -1, null], ["menuitem", -1, "true"], ["menuitem", -1, null]]);
  click(button);
  assert.deepEqual([menu(), button.getAttribute("aria-expanded"), Fake.focused === button], [null, "false", true]);
});

test("the arrows go through the rows and round, those greyed too, Home and End to the ends, the pointer to its row", (t) => {
  const { button, click, press, at, row } = mounted(t);
  click(button);
  const went = ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "Home", "End"].map((key) => {
    assert.equal(press(key).prevented, true);
    return at();
  });
  assert.deepEqual(went, ["Close", "Copy", "Zoom", "Copy", "Zoom", "Copy"]);
  row("Close").tell("pointerenter");
  assert.equal(at(), "Close");
  assert.deepEqual([rowAfter("ArrowDown", -1, 3), rowAfter("ArrowUp", -1, 3)], [0, 2]);
});

test("Enter, Space or a press chooses, the menu closed and the focus back first; Shift is told; held down, no key does", (t) => {
  const { button, click, press, chosen, row, menu } = mounted(t);
  click(button);
  Fake.focused!.tell("keydown", { key: "Enter", repeat: true }); // the Enter that opened it, still down
  assert.deepEqual([chosen, menu() !== null], [[], true]);
  press("Enter");
  click(button);
  press("End", " ");
  click(button);
  click(row("Zoom"), { shiftKey: true });
  assert.deepEqual([chosen, menu()], [["Zoom", "Copy", "Zoom+"], null]);
});

test("a greyed row does nothing, and the menu stays", (t) => {
  const { button, click, press, chosen, row, menu, at } = mounted(t);
  click(button);
  click(row("Close"));
  press("ArrowDown", "Enter", " ");
  assert.deepEqual([chosen, menu() !== null, at()], [[], true, "Close"]);
});

test("Escape, Tab, a press outside or what it hangs from closes it, the focus on the button; gone elsewhere, it stays", (t) => {
  const { button, click, press, menu, popup, element } = mounted(t);
  for (const close of [() => press("Escape"), () => press("Tab"), () => click(element("other")), () => popup.close()]) {
    click(button);
    assert.ok(menu());
    close();
    assert.deepEqual([menu(), Fake.focused === button], [null, true]);
  }
  click(button);
  element("other").focus();
  assert.deepEqual([menu(), Fake.focused === element("other")], [null, true]);
});

test("rows that are one of several are ticked or not, the one ticked with the focus as the menu opens; none, the first", (t) => {
  const { button, click, menu, rows_, at } = mounted(t);
  const checked = () => menu()!.children.map((row) => [row.getAttribute("role"), row.getAttribute("aria-checked")]);
  rows_.splice(0, 3, ...["a", "b", "c"].map((words) => ({ words, end: "structure", on: words === "b", run: () => undefined })));
  click(button);
  assert.deepEqual([checked(), at()],
    [[["menuitemradio", "false"], ["menuitemradio", "true"], ["menuitemradio", "false"]], "b"]);
  click(button);
  rows_[1] = { ...rows_[1], on: false };
  click(button);
  assert.equal(at(), "a");
});

test("no key pressed in it reaches the view, whatever it is held with", (t) => {
  const { button, click, press, reached } = mounted(t);
  click(button);
  press("f", "g", "]", "ArrowDown", "Escape");
  click(button);
  Fake.focused!.tell("keydown", { key: "z", ctrlKey: true });
  assert.deepEqual(reached, []);
  press("Escape", "f");
  assert.deepEqual(reached, ["f"]);
});

/** The page with the menu of a button there open, 230 px wide and `height` high with all its rows, its edges of 2 px, in a
 * window of 1280 by 640; `at` may change then, as the button moves. */
function opened(t: TestContext, at: { left: number; top: number; bottom: number }, height: number) {
  const page = mounted(t), { button, click, body } = page;
  button.box = () => ({ ...at, right: at.left + 24 });
  const append = body.append.bind(body);
  body.append = (...added: Fake[]) => {
    for (const one of added) {
      const px = (name: string, none: number) => (one.style[name] ? parseFloat(one.style[name]) : none);
      const high = () => Math.min(height, px("maxHeight", Infinity));
      Object.defineProperties(one, { offsetLeft: { get: () => px("left", 0) }, offsetHeight: { get: high },
        clientHeight: { get: () => high() - 4 }, scrollHeight: { get: () => height - 4 } });
      one.box = () => {
        const left = px("left", 0), top = px("top", 0);
        return { left, top, right: left + 230, bottom: top + high() };
      };
    }
    append(...added);
  };
  click(button);
  return page;
}

/** Where that menu hangs as it opens. */
const hung = (...asked: Parameters<typeof opened>) => opened(...asked).menu()!.box();

test("the menu hangs under its button where it fits there, whole, whatever the room over it", (t) => {
  assert.deepEqual(hung(t, { left: 170, top: 400, bottom: 428 }, 208), { left: 170, top: 428, right: 400, bottom: 636 });
});

test("where it does not fit under and there is more room over, it hangs over the button, its shadow clear of it", (t) => {
  assert.deepEqual(hung(t, { left: 170, top: 400, bottom: 428 }, 209), { left: 170, top: 187, right: 400, bottom: 396 });
});

test("where it fits on neither side it has the larger one's room, and scrolls in it", (t) => {
  assert.deepEqual(hung(t, { left: 170, top: 5, bottom: 33 }, 840), { left: 170, top: 33, right: 400, bottom: 636 });
  assert.deepEqual(hung(t, { left: 170, top: 600, bottom: 628 }, 840), { left: 170, top: 0, right: 400, bottom: 596 });
});

test("past the window's right edge it is moved left, and no higher nor lower", (t) => {
  assert.deepEqual(hung(t, { left: 1200, top: 5, bottom: 33 }, 148), { left: 1046, top: 33, right: 1276, bottom: 181 });
});

test("as the panel scrolls the menu goes with its button, to its other side where the room is; past an edge, it stays in", (t) => {
  const at = { left: 170, top: 600, bottom: 628 }, { menu, body, element, scrolled } = opened(t, at, 208);
  const spans = () => [menu()!.box().top, menu()!.box().bottom];
  /** The button moved to there, and what is said to have scrolled. */
  const moved = (top: number, box: Fake) => {
    Object.assign(at, { top, bottom: top + 28 });
    scrolled(box);
    return spans();
  };
  assert.deepEqual(spans(), [388, 596]);
  assert.deepEqual(moved(562, body), [350, 558]);
  assert.deepEqual(moved(100, body), [128, 336]);
  assert.deepEqual(moved(-60, body), [0, 208]);
  assert.deepEqual(moved(700, body), [428, 636]);
  assert.deepEqual([moved(562, element("other")), moved(562, menu()!)], [[428, 636], [428, 636]], "what does not hold the button");
});

test("as the window changes size the menu has the room there is then, no less than it can, the row with the focus in sight", (t) => {
  const { menu, windowHigh } = opened(t, { left: 170, top: 5, bottom: 33 }, 500);
  let sights = 0;
  Fake.focused!.scrollIntoView = () => { sights++; };
  const spans = [640, 300, 640].map((high) => {
    windowHigh(high);
    return [menu()!.box().top, menu()!.box().bottom];
  });
  assert.deepEqual([spans, sights], [[[33, 533], [33, 296], [33, 533]], 3]);
});

test("closed, the menu listens to nothing of the page's nor the window's", (t) => {
  const { button, click } = mounted(t), heard: string[] = [];
  for (const one of [document, window]) {
    Object.assign(one, { addEventListener: (type: string) => { heard.push(type); },
      removeEventListener: (type: string) => { heard.splice(heard.indexOf(type), 1); } });
  }
  click(button);
  assert.deepEqual([...heard].sort(), ["pointerdown", "resize", "scroll"]);
  click(button);
  assert.deepEqual(heard, []);
});
