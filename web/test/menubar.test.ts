// The title bar's menus (ui/menubar.ts) on stand-ins for the page: the pointer, the keys and the focus; and what an action
// chosen does (app/menus.ts). What the menus list is menus.test.ts's; how they look, the gate `menus`.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { chooser, savedSessions } from "../src/app/menus.ts";
import { type Action, defaultActions, type Facts, type Need, type State } from "../src/session/actions.ts";
import type { Listed } from "../src/session/menus.ts";
import { mountMenubar } from "../src/ui/menubar.ts";

type Told = Record<string, unknown> & { target: Fake; stopped: boolean; prevented: boolean };

/** A stand-in for an element of the page, whose events go up to those that hold it. */
class Fake {
  static focused: Fake | null = null;
  parent: Fake | null = null;
  children: Fake[] = [];
  className = "";
  tabIndex = 0;
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly #listeners = new Map<string, ((e: Told) => void)[]>();
  #text = "";
  get textContent(): string { return this.#text + this.children.map((child) => child.textContent).join(""); }
  set textContent(text: string) { this.#text = text; }
  get isConnected(): boolean { return this === page.body || (this.parent?.isConnected ?? false); }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  append(...added: Fake[]): void {
    for (const child of added) child.parent = this;
    this.children.push(...added);
  }
  remove(): void {
    if (this.contains(Fake.focused)) Fake.focused = page.body;
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
  contains(other: Fake | null): boolean { return other === this || this.children.some((child) => child.contains(other)); }
  addEventListener(type: string, listener: (e: Told) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  /** An event on this element, told to it and, but for `pointerenter`, to those that hold it, until it is stopped. */
  tell(type: string, more: Record<string, unknown> = {}): Told {
    const e: Told = { target: this, stopped: false, prevented: false, ...more };
    e.stopPropagation = () => { e.stopped = true; };
    e.preventDefault = () => { e.prevented = true; };
    for (let at: Fake | null = this; at && !e.stopped; at = type === "pointerenter" ? null : at.parent) {
      for (const listener of at.#listeners.get(type) ?? []) listener(e);
    }
    return e;
  }
  focus(): void {
    const last = Fake.focused;
    if (last === this) return;
    Fake.focused = this;
    last?.tell("focusout", { relatedTarget: this });
  }
  blur(): void { Fake.focused = page.body; }
  getBoundingClientRect(): { right: number; bottom: number } { return { right: 100, bottom: 100 }; }
}
const page = { body: new Fake() };

/** The menus mounted on a page with a field that has the focus, on a view without `missing` and with `on`; what they do. */
function mounted(t: TestContext, { missing = new Set<Need>(), on = new Map<State, true | "mixed">(), listed = {}, platform = "Win32" }:
  { missing?: Set<Need>; on?: Map<State, true | "mixed">; listed?: Partial<Listed>; platform?: string } = {}) {
  page.body = new Fake();
  const bar = new Fake(), field = new Fake(), told: ((e: Told) => void)[] = [];
  page.body.append(bar, field);
  const document = { get activeElement() { return Fake.focused; }, body: page.body, createElement: () => new Fake(),
    getElementById: () => bar, addEventListener: (_: string, listener: (e: Told) => void) => told.push(listener) };
  const globals = { document, window: { innerWidth: 1280, innerHeight: 640 }, HTMLElement: Fake, Node: Fake, navigator: { platform } };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  field.focus();
  const reached: string[] = [];
  page.body.addEventListener("keydown", ({ key }) => reached.push(String(key)));
  const actions = defaultActions({ looks: [], skins: [], again: () => "open", selected: () => true });
  const facts: Facts = { has: (need) => !missing.has(need), on: (state) => on.get(state) ?? false };
  const lines: string[] = [], opened = { times: 0 }, lists: Listed = { chains: [], sets: [], sessions: [], ...listed };
  const now = { listed: lists };
  const menubar = mountMenubar({ actions: () => actions, facts, listed: () => now.listed,
    choose: ({ line }) => {
      lines.push(line);
      assert.ok(!bar.contains(Fake.focused), "the focus is still in the menus as the action is done");
    },
    run: (line) => { lines.push(line); }, opening: () => { opened.times++; } });
  const names = bar.children.map((slot) => slot.children[0]);
  const name = (words: string) => names.find((one) => one.textContent === words)!;
  /** The menus open, the one of a name then the one at a row's side; a menu's rows; a row by its words. */
  const menus = () => {
    const main = bar.children.flatMap((slot) => slot.children.slice(1));
    return [...main, ...main.flatMap((menu) => menu.children.flatMap((row) => row.children.slice(2)))];
  };
  const rows = (menu: Fake) => menu.children.filter((row) => row.getAttribute("role")?.startsWith("menuitem"));
  const words = (row: Fake | null) => row?.children[0]?.textContent ?? row?.textContent;
  const row = (said: string) => menus().flatMap(rows).find((one) => words(one) === said)!;
  /** A click, as a person's: the press first, wherever it is. */
  const click = (on_: Fake) => {
    for (const listener of told) listener({ target: on_, stopped: false, prevented: false });
    on_.tell("click");
  };
  const press = (...keys: string[]) => keys.map((key) => Fake.focused!.tell("keydown", { key })).at(-1)!;
  return { bar, field, menubar, lines, opened, names, name, menus, rows, words, row, click, press, reached, missing, on, now,
    at: () => words(Fake.focused), open: () => names.filter((one) => one.getAttribute("aria-expanded") === "true").map(words) };
}

test("the bar has the names of the menus, buttons of a menubar of which one is reached with Tab", (t) => {
  const { names, menus } = mounted(t);
  assert.deepEqual(names.map((name) => name.textContent), ["File", "Edit", "Select", "View", "Tools", "Help"]);
  assert.deepEqual(names.map((name) => [name.getAttribute("role"), name.getAttribute("aria-haspopup")]),
    names.map(() => ["menuitem", "menu"]));
  assert.deepEqual(names.map((name) => name.tabIndex), [0, -1, -1, -1, -1, -1]);
  assert.deepEqual(menus(), []);
});

test("a press on a name opens its menu, a second closes it; with one open, the pointer over another opens that", (t) => {
  const { name, click, open, menus, field, opened } = mounted(t);
  name("Edit").tell("pointerenter"); // none is open: nothing
  assert.deepEqual([open(), opened.times], [[], 0]);
  click(name("File"));
  assert.deepEqual([open(), menus().length, menus()[0].getAttribute("role")], [["File"], 1, "menu"]);
  name("Edit").tell("pointerenter");
  assert.deepEqual([open(), menus().length, opened.times], [["Edit"], 1, 2]);
  name("View").tell("pointerenter", { pointerType: "touch" }); // a finger, about to press it
  assert.deepEqual(open(), ["Edit"]);
  click(name("Edit"));
  assert.deepEqual([open(), menus(), Fake.focused === field], [[], [], true]);
});

test("the keys go along the bar, down a menu and round, and in and out of the menu at a side", (t) => {
  const { name, click, press, at, open, menus } = mounted(t);
  click(name("File"));
  press("ArrowRight", "ArrowRight");
  assert.deepEqual([open(), at()], [["Select"], "Select"]);
  press("ArrowDown");
  assert.equal(at(), "Everything");
  press("ArrowUp");
  assert.equal(at(), "Sets");
  press("ArrowDown");
  assert.equal(at(), "Everything");
  press("End", "ArrowUp", "ArrowUp");
  assert.equal(at(), "A click selects");
  press("ArrowRight");
  assert.deepEqual([at(), menus().length], ["What suits it", 2]);
  press("End");
  assert.equal(at(), "The object");
  press("ArrowDown", "ArrowDown");
  assert.equal(at(), "The atom");
  press("ArrowLeft");
  assert.deepEqual([at(), menus().length, open()], ["A click selects", 1, ["Select"]]);
  press("Home", "ArrowLeft"); // from a row with no menu at its side, along the bar
  assert.deepEqual([open(), at()], [["Edit"], "Edit"]);
  press("ArrowLeft", "ArrowLeft");
  assert.deepEqual(open(), ["Help"]);
});

test("with no menu open the keys go along the names, and Enter, Space and the arrows open one", (t) => {
  const { name, press, at, open } = mounted(t);
  name("File").focus();
  press("ArrowRight");
  assert.deepEqual([at(), open(), name("Edit").tabIndex, name("File").tabIndex], ["Edit", [], 0, -1]);
  press("End");
  assert.equal(at(), "Help");
  press("Home", "Enter");
  assert.deepEqual([open(), at()], [["File"], "Open…"]);
  press("Escape");
  assert.deepEqual([open(), at()], [[], "File"]); // where it was: on the name
  press("ArrowUp");
  assert.equal(at(), "Save figure…");
  press("Escape", " ");
  assert.equal(at(), "Open…");
  assert.equal(name("File").tell("keydown", { key: "Escape" }).stopped, true);
  assert.equal(press("Tab").prevented, false); // none open: Tab goes on as on any page
});

test("Escape closes the menu at the side, then the menu; Tab or a press outside closes all; the focus goes back", (t) => {
  const { name, click, press, at, open, menus, field, bar } = mounted(t);
  click(name("Select"));
  press("End", "ArrowUp", "ArrowUp", "ArrowRight", "Escape");
  assert.deepEqual([at(), menus().length], ["A click selects", 1]);
  press("Escape");
  assert.deepEqual([open(), Fake.focused === field], [[], true]);
  click(name("View"));
  press("ArrowDown");
  assert.equal(press("Tab").prevented, true);
  assert.deepEqual([open(), Fake.focused === field], [[], true]);
  click(name("View"));
  click(field);
  assert.deepEqual([open(), Fake.focused === field], [[], true]);
  // From nothing with the focus, to nothing.
  field.blur();
  click(name("View"));
  press("Escape");
  assert.equal(bar.contains(Fake.focused), false);
  // The focus taken elsewhere by itself (Ctrl+K) closes them, and stays there.
  click(name("View"));
  press("ArrowDown");
  field.focus();
  assert.deepEqual([open(), Fake.focused === field], [[], true]);
});

test("opened from a name and closed after going along the bar, the focus and the Tab key's stop are on that name", (t) => {
  const { names, name, press, at, open } = mounted(t);
  for (const closing of ["Escape", "Tab"]) {
    name("Edit").focus();
    press("Enter", "ArrowRight", "ArrowRight");
    assert.deepEqual(open(), ["View"]);
    press(closing);
    assert.deepEqual([open(), at()], [[], "Edit"], closing);
    assert.deepEqual(names.filter((one) => one.tabIndex === 0), [name("Edit")], closing);
  }
});

test("no key pressed in the menus goes on to the view", (t) => {
  const { name, click, press, reached } = mounted(t);
  click(name("File"));
  press("f", "g", "ArrowDown", "ArrowRight", "ArrowLeft", "]");
  Fake.focused!.tell("keydown", { key: "z", ctrlKey: true });
  assert.deepEqual(reached, []);
  press(" "); // on the name of the menu open, as a press on it: closed
  assert.deepEqual(reached, []);
  press("f");
  assert.deepEqual(reached, ["f"]);
});

test("a row shows its key or its line, or greyed why, and then it does nothing; another is done, the menus closed", (t) => {
  const { name, click, press, row, lines, open, field, missing } = mounted(t, { missing: new Set(["selection", "undo"]) });
  click(name("Edit"));
  const said = (words: string) => row(words).children.map((part) => part.textContent);
  assert.deepEqual([said("Undo"), said("Redo"), said("Reset styles")],
    [["Undo", "nothing to undo"], ["Redo", "Ctrl+Shift+Z"], ["Reset styles", "reset"]]);
  assert.deepEqual(["Undo", "Redo"].map((words) => row(words).getAttribute("aria-disabled")), ["true", null]);
  click(row("Undo"));
  press("ArrowDown", "Enter");
  assert.deepEqual([lines, open()], [[], ["Edit"]]);
  click(row("Reset styles"));
  assert.deepEqual([lines, open(), Fake.focused === field], [["reset"], [], true]);
  // Refused since it was shown: nothing runs, and it is greyed.
  click(name("View"));
  missing.add("scene");
  click(row("Show everything"));
  assert.deepEqual([lines, open(), said("Show everything")], [["reset"], ["View"], ["Show everything", "nothing is open"]]);
});

test("on a Mac a row's key is written with its signs, and a line stays as it is", (t) => {
  const { name, click, row } = mounted(t, { platform: "MacIntel" });
  click(name("Edit"));
  assert.deepEqual(["Undo", "Redo", "Reset styles"].map((words) => row(words).children[1].textContent), ["⌘Z", "⇧⌘Z", "reset"]);
});

test("a tick runs its action or, while on, its opposite; mixed, its action", (t) => {
  const { name, click, row, lines, on } = mounted(t, { missing: new Set(["selection"]),
    on: new Map<State, true | "mixed">([["ions", true], ["hydrogens", "mixed"], ["clip", true]]) });
  for (const [words, checked, line] of [["Water", "false", "water on"], ["Ions", "true", "ions off"],
    ["Hydrogens", "mixed", "hydrogens on"], ["Clip in front", "true", "clip off"]]) { // off needs no selection
    click(name("View"));
    assert.deepEqual([row(words).getAttribute("role"), row(words).getAttribute("aria-checked")], ["menuitemcheckbox", checked]);
    assert.equal(row(words).children[1].textContent, line);
    click(row(words));
    assert.equal(lines.at(-1), line);
  }
  on.set("water", true); // read again each time
  click(name("View"));
  assert.equal(row("Water").getAttribute("aria-checked"), "true");
});

test("the pointer over a row takes the focus there and opens the menu at its side; one of several is marked", (t) => {
  const { name, click, press, row, at, menus, lines, field } = mounted(t, { on: new Map([["level residue", true]]) });
  click(name("Select"));
  row("A click selects").tell("pointerenter");
  assert.deepEqual([at(), menus().length, row("A click selects").getAttribute("aria-expanded")], ["A click selects", 2, "true"]);
  assert.deepEqual(["The atom", "The residue"].map((words) => [row(words).getAttribute("role"), row(words).getAttribute("aria-checked")]),
    [["menuitemradio", "false"], ["menuitemradio", "true"]]);
  row("The chain").tell("pointerenter");
  assert.equal(at(), "The chain");
  row("Protein").tell("pointerenter");
  assert.deepEqual([at(), menus().length], ["Protein", 1]);
  row("A click selects").tell("pointerenter");
  click(row("The chain"));
  assert.deepEqual([lines, Fake.focused === field], [["level chain"], true]);
  click(name("Select"));
  press("End", "ArrowUp", "ArrowUp", "Enter", "ArrowDown", "Enter");
  assert.deepEqual(lines, ["level chain", "level atom"]);
});

test("what is open is listed as the menu opens; with nothing to list the row says so, and opens nothing", (t) => {
  const { name, click, press, row, rows, words, lines, menus, menubar, now, at } = mounted(t, { listed: { sets: ["pocket"] } });
  click(name("Select"));
  assert.deepEqual([row("Chain").getAttribute("aria-disabled"), row("Chain").children[1].textContent], ["true", "no chain has a letter"]);
  row("Chain").tell("pointerenter");
  assert.equal(menus().length, 1);
  row("Sets").tell("pointerenter");
  click(row("pocket"));
  assert.deepEqual(lines, ["select pocket"]);
  // The sessions come from the server once the menu is open: it is made again, the focus on the same row.
  click(name("File"));
  press("End", "ArrowUp");
  assert.deepEqual([at(), row("Open session").children[1].textContent], ["Open session", "no sessions saved"]);
  now.listed = { ...now.listed, sessions: ["fig1"] };
  menubar.redraw();
  assert.equal(at(), "Open session");
  press("Enter");
  assert.equal(at(), "fig1");
  // Others come with the menu at its side open: it is made again too, the focus on the session it was on.
  now.listed = { ...now.listed, sessions: ["fig0", "fig1"] };
  menubar.redraw();
  assert.deepEqual([at(), menus().length, rows(menus()[1]).map(words)], ["fig1", 2, ["fig0", "fig1"]]);
  press("Enter");
  assert.deepEqual(lines, ["select pocket", "session open fig1"]);
  // The session gone, the focus is on the row its menu hangs from; all gone, that says so.
  click(name("File"));
  press("End", "ArrowUp", "ArrowRight", "ArrowDown");
  assert.equal(at(), "fig1");
  now.listed = { ...now.listed, sessions: ["fig0"] };
  menubar.redraw();
  assert.deepEqual([at(), menus().length], ["Open session", 2]);
  press("ArrowRight");
  assert.equal(at(), "fig0");
  now.listed = { ...now.listed, sessions: [] };
  menubar.redraw();
  assert.deepEqual([at(), menus().length, row("Open session").getAttribute("aria-disabled")], ["Open session", 1, "true"]);
});

test("the sessions are those of the last answer, but one that comes after a later question's is dropped", async () => {
  const answers: ((names: readonly string[]) => void)[] = [], told: string[] = [];
  const sessions = savedSessions(() => new Promise((done) => { answers.push(done); }), () => told.push(sessions.names().join(" ")));
  const answer = async (k: number, ...names: string[]) => {
    answers[k](names);
    await new Promise((done) => setTimeout(done, 0));
    return [...sessions.names()];
  };
  for (let k = 0; k < 4; k++) sessions.read();
  assert.deepEqual(await answer(0, "a"), ["a"]); // the later ones still to come
  assert.deepEqual(await answer(2, "a", "b"), ["a", "b"]);
  assert.deepEqual(await answer(1, "a"), ["a", "b"]);
  assert.deepEqual(await answer(3, "a", "b"), ["a", "b"]);
  assert.deepEqual(told, ["a", "a b"]);
});

test("an action chosen is run; one that asks is started in the console, open; one that answers opens it too", () => {
  const done: string[] = [];
  const choose = chooser({ dock: { show: (what) => { done.push(`dock ${what}`); return ""; } },
    consoleView: { start: (line, part) => { done.push(`start ${line} [${part}]`); }, toEnd: () => { done.push("to the end"); } },
    dropZone: { choose: () => { done.push("files"); } }, dispatch: (line) => { done.push(line); } });
  const catalogue = defaultActions({ looks: [], skins: [] });
  const chosen = (id: string) => {
    done.length = 0;
    choose(catalogue.find((a: Action) => a.id === id)!);
    return [...done];
  };
  assert.deepEqual(chosen("zoom.all"), ["zoom all"]);
  assert.deepEqual(chosen("scene.add"), ["dock console", "start add 1ABC [1ABC]"]);
  assert.deepEqual(chosen("help.keys"), ["dock console", "to the end", "help keys"]);
  assert.deepEqual(chosen("scene.open"), ["files"]);
});
