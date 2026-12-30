import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { dockAnswer, mountDock, noRoom } from "../src/ui/dock.ts";

/** A file of the view, by its path from web/. */
function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const html = source("static/index.html");

test("the dock holds, from top to bottom, the run's bar, the sequence, the strip and the console, its field last", () => {
  const dock = html.slice(html.indexOf('<section id="dock"'), html.indexOf('<div id="drop-veil"'));
  assert.deepEqual([...dock.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]), ["dock",
    "playback", "play", "step-back", "step-forward", "frame-rail", "frame", "frame-ticks", "frame-go", "frame-label",
    "frame-number", "speed",
    "sequence", "sequence-scroll", "sequence-table", "sequence-none",
    "console-strip", "sequence-toggle", "sequence-arrow", "console-toggle", "console-arrow", "echo", "status", "fps", "gpu", "strip-target",
    "console", "console-log", "console-line", "console-input"]);
  // As the page opens: no run's bar, the console closed, and on the strip how the view is moved.
  assert.match(dock, /<div id="playback" hidden>/);
  assert.match(dock, /<div id="console" hidden>/);
  const strip = /<button id="console-toggle"([^>]*)>([\s\S]*?)<\/button>/.exec(dock);
  assert.ok(strip);
  assert.match(strip[1], /aria-expanded="false" aria-controls="console" title="Open the console, to type commands"/);
  assert.match(strip[2], /^Console <span id="console-arrow" aria-hidden="true">▴<\/span> <span id="echo"/);
  assert.match(strip[2], />drag turns · wheel zooms · right drag moves · click selects<\/span>$/);
});

test("one field takes commands, and it is in the console", () => {
  const fields = [...html.matchAll(/<input\b[^>]*>/g)].map((m) => m[0]).filter((f) => /aria-label="Command"/.test(f));
  assert.equal(fields.length, 1);
  assert.match(fields[0], /id="console-input"/);
  assert.match(fields[0], /placeholder="type a command, for example: add 4G74"/);
});

test("the dock moves nothing, for any skin, and a skin changed keeps a log at its end there", () => {
  const dock = source("src/ui/dock.ts").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
  assert.doesNotMatch(dock, /taller|dataset\.skin/);
  assert.doesNotMatch(dock, /\.(append|appendChild|insertBefore|prepend|replaceWith)\(/);
  assert.match(source("src/app/index.ts"), /dock\.keepLogEnd\(\(\) => applySkin\(name\)\)/);
});

/** A stand-in for an element of the page. */
class Fake extends EventTarget {
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  hidden = false;
  title = "";
  textContent = "";
  type = "";
  /** Its width, and what its text takes. */
  clientWidth = 0;
  scrollWidth = 0;
  readonly classes = new Set<string>();
  readonly classList = { toggle: (name: string, on: boolean) => { this.classes[on ? "add" : "delete"](name); } };
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  focus(): void { (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement = this; }
}
class FakeInput extends Fake { type = "text"; }
class Other {}

/** The dock mounted on a page of stand-ins, the run's bar hidden. */
function mounted(t: TestContext) {
  const elements = new Map<string, Fake>([["console-input", new FakeInput()]]);
  const element = (id: string) => elements.get(id) ?? elements.set(id, new Fake()).get(id)!;
  element("playback").hidden = true;
  const body = new Fake(), page = { body, activeElement: body as Fake, getElementById: element }, window = new EventTarget();
  /** What looks at an element's size, and at its text: [the element, what is told]. */
  const sizes: [Fake, () => void][] = [], texts: [Fake, () => void][] = [];
  const observer = (seen: [Fake, () => void][]) => class {
    readonly #told: () => void;
    constructor(told: () => void) { this.#told = told; }
    observe(one: Fake): void { seen.push([one, this.#told]); }
  };
  const globals = { document: page, window, HTMLInputElement: FakeInput, HTMLSelectElement: Other, HTMLTextAreaElement: Other,
    ResizeObserver: observer(sizes), MutationObserver: observer(texts), getComputedStyle: () => ({ paddingLeft: "12px" }) };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  const dock = mountDock();
  /** A key pressed on `target`; whether it went on from there. */
  const press = (target: EventTarget, key: string): boolean => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key, repeat: false, ctrlKey: false,
      metaKey: false, altKey: false, getModifierState: () => false });
    let went = true;
    event.stopPropagation = () => { went = false; };
    target.dispatchEvent(event);
    return went;
  };
  const strip = element("console-toggle");
  /** What the page shows of the state. */
  const shown = () => [body.dataset.dock, element("console").hidden, strip.getAttribute("aria-expanded"),
    element("console-arrow").textContent, strip.title];
  return { dock, element, page, window, body, press, strip, shown, sizes, texts, click: () => strip.dispatchEvent(new Event("click")) };
}

const CLOSED = ["closed", true, "false", "▴", "Open the console, to type commands"];
const OPEN = ["console", false, "true", "▾", "Close the console"];

test("a status has no room with less than ten of its letters take, or than all of a shorter one; one whole has", () => {
  // Letters of 7 px.
  for (const [length, room, none] of [[40, 280, false], [40, 70, false], [40, 69, true], [40, 0, true], [40, -1, true],
    [10, 70, false], [10, 60, true], [4, 28, false], [4, 27, false], [4, 26, true], [0, 0, false]] as const) {
    assert.equal(noRoom(length, room, 7 * length), none, `${length} letters in ${room} px`);
  }
});

test("the status with no room has the class no-room, and loses it as the room comes back or its text fits", (t) => {
  const { element, sizes, texts } = mounted(t), status = element("status");
  assert.deepEqual([sizes.map(([one]) => one === status), texts.map(([one]) => one === status)], [[true], [true]]);
  const [[, resized]] = sizes, [[, written]] = texts;
  /** The status with this text in `room` px of its own, past the 12 of its padding; whether it is seen. */
  const seen = (text: string, room: number, told: () => void) => {
    Object.assign(status, { textContent: text, clientWidth: 12 + room, scrollWidth: 12 + Math.max(room, 7 * text.length) });
    told();
    return !status.classes.has("no-room");
  };
  const long = "mio · 1701 atoms · the geometry of trypsin";
  assert.deepEqual([400, 100, 50, 0, 50, 100].map((room) => seen(long, room, resized)), [true, true, false, false, false, true]);
  assert.deepEqual([seen(long, 50, resized), seen("mio", 50, written), seen(long, 50, written)], [false, true, false]);
  assert.equal(seen("", 0, written), true); // the skin gives an empty one no place
});

test("the ui command's words: dock closed, dock console", () => {
  assert.equal(dockAnswer(false), "dock closed");
  assert.equal(dockAnswer(true), "dock console");
});

test("the page opens with the console closed; the strip opens it with the focus in its field, and closes it", (t) => {
  const { dock, element, page, body, shown, click } = mounted(t);
  assert.deepEqual([shown(), dock.answer(), dock.layout(), body.dataset.layout], [CLOSED, "dock closed", "layout default", "default"]);
  click();
  assert.deepEqual([shown(), dock.answer()], [OPEN, "dock console"]);
  assert.equal(page.activeElement, element("console-input"));
  click();
  assert.deepEqual(shown(), CLOSED);
});

test("Escape in the console closes it, the focus on the strip, and goes no further; other keys are the field's", (t) => {
  const { element, page, strip, shown, click, press } = mounted(t);
  click();
  assert.equal(press(element("console"), "a"), true);
  assert.deepEqual(shown(), OPEN);
  assert.equal(press(element("console"), "Escape"), false);
  assert.deepEqual(shown(), CLOSED);
  assert.equal(page.activeElement, strip);
});

test("ui dock console and close leave the focus; timeline changes nothing, and is refused without frames", (t) => {
  const { dock, element, page, body, shown } = mounted(t);
  assert.equal(dock.show("timeline"), null);
  assert.equal(dock.show("console"), "dock console");
  assert.deepEqual([shown(), page.activeElement], [OPEN, body]);
  assert.equal(dock.show("timeline"), null);
  assert.equal(dock.show("console"), "dock console");
  element("playback").hidden = false;
  assert.equal(dock.show("timeline"), "dock console");
  assert.equal(dock.show("close"), "dock closed");
  assert.equal(dock.show("timeline"), "dock closed");
  assert.deepEqual([shown(), page.activeElement], [CLOSED, body]);
});

test("the full layout opens the console; clear and default leave it as it is", (t) => {
  const { dock, body, shown } = mounted(t);
  assert.equal(dock.setLayout("clear"), "layout clear");
  assert.deepEqual([shown(), body.dataset.layout], [CLOSED, "clear"]);
  assert.equal(dock.setLayout("full"), "layout full");
  assert.deepEqual([shown(), body.dataset.layout], [OPEN, "full"]);
  dock.setLayout("clear");
  assert.equal(dock.setLayout("default"), "layout default");
  assert.deepEqual([shown(), dock.layout()], [OPEN, "layout default"]);
});

test("the \\ key does nothing", (t) => {
  const { dock, window, press } = mounted(t);
  assert.equal(press(window, "\\"), true);
  assert.deepEqual([dock.layout(), dock.page()], ["layout default", { left: true, right: true, console: false, clear: false }]);
});

test("the panel of a side is shown and hidden, and said", (t) => {
  const { dock, body } = mounted(t);
  const panels = () => [body.dataset.left, body.dataset.right, body.dataset.layout];
  assert.deepEqual(panels(), ["on", "on", "default"]);
  assert.deepEqual([dock.panel("left", null), dock.panel("left", false), dock.panel("left", null)],
    ["left panel on", "left panel off", "left panel off"]);
  assert.deepEqual([panels(), dock.page()], [["off", "on", "default"], { left: false, right: true, console: false, clear: false }]);
  assert.equal(dock.panel("right", false), "right panel off");
  assert.deepEqual(panels(), ["off", "off", "default"]);
  assert.deepEqual([dock.panel("right", true), dock.panel("left", true)], ["right panel on", "left panel on"]);
  assert.deepEqual(panels(), ["on", "on", "default"]);
});

test("the clear layout hides both panels; default and full bring them back; a panel asked for in it ends it", (t) => {
  const { dock, body } = mounted(t);
  const panels = () => [body.dataset.left, body.dataset.right, body.dataset.layout];
  dock.setLayout("clear");
  assert.deepEqual([panels(), dock.page().clear], [["off", "off", "clear"], true]);
  dock.panel("left", false); // hidden already: the layout stays
  assert.equal(dock.panel("right", null), "right panel off");
  assert.deepEqual(panels(), ["off", "off", "clear"]);
  assert.equal(dock.panel("left", true), "left panel on");
  assert.deepEqual([panels(), dock.layout()], [["on", "off", "default"], "layout default"]);
  for (const layout of ["default", "full"] as const) {
    dock.panel("left", false);
    dock.panel("right", false);
    dock.setLayout(layout);
    assert.deepEqual(panels(), ["on", "on", layout]);
  }
});
