import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type CommandOrigin, type CommandResult, Commands } from "../src/session/commands.ts";
import { type Command, CommandError, COLOR_NAMES, parseCommand } from "../src/session/grammar.ts";
import { parseSelection, SelectionError } from "../src/core/select.ts";
import { atEnd, endOnShow, mountConsole, stickToEnd } from "../src/ui/console_view.ts";

test("the log is at its end when its last pixel shows, within a pixel", () => {
  assert.equal(atEnd(400, 200, 600), true);
  assert.equal(atEnd(399.5, 200, 600), true);
  assert.equal(atEnd(0, 200, 200), true);
  assert.equal(atEnd(0, 200, 100), true);
  assert.equal(atEnd(398, 200, 600), false);
  assert.equal(atEnd(0, 200, 600), false);
});

test("a shown log scrolls to its end only if it is at its end just before the change, whatever was recorded", () => {
  // At its end: it sticks, even if a scroll up was recorded before.
  assert.equal(stickToEnd({ scrollTop: 400, clientHeight: 200, scrollHeight: 600 }, true), true);
  assert.equal(stickToEnd({ scrollTop: 400, clientHeight: 200, scrollHeight: 600 }, false), true);
  // Scrolled up to read just before the change, the scroll event not yet handled (still recorded at its end): it stays.
  assert.equal(stickToEnd({ scrollTop: 120, clientHeight: 200, scrollHeight: 600 }, true), false);
  assert.equal(stickToEnd({ scrollTop: 120, clientHeight: 200, scrollHeight: 600 }, false), false);
});

test("a hidden log, which measures nothing, follows where it was when last shown", () => {
  assert.equal(stickToEnd({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 }, true), true);
  assert.equal(stickToEnd({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 }, false), false);
});

test("a log that becomes visible, or lower, while pinned to its end shows its end; otherwise it is left where it is", () => {
  // Hidden (the console closed), then shown: to its end if it was pinned there.
  assert.equal(endOnShow(0, 131, true), true);
  assert.equal(endOnShow(0, 131, false), false);
  // Still hidden: nothing to show.
  assert.equal(endOnShow(0, 0, true), false);
  // Given way in a lower window: its last lines would go out of sight.
  assert.equal(endOnShow(131, 44, true), true);
  assert.equal(endOnShow(131, 44, false), false);
  // As high as it was, or higher: the lines logged keep it (stickToEnd), the person's scroll is left alone.
  assert.equal(endOnShow(131, 131, true), false);
  assert.equal(endOnShow(44, 131, true), false);
  assert.equal(endOnShow(131, 0, true), false);
});

/** A stand-in for an element of the page. */
class Fake extends EventTarget {
  textContent = "";
  className = "";
  value = "";
  scrollTop = 0;
  clientHeight = 0;
  scrollHeight = 0;
  readonly children: Fake[] = [];
  readonly classes = new Set<string>();
  readonly classList = { toggle: (name: string, on: boolean) => { if (on) this.classes.add(name); else this.classes.delete(name); } };
  /** What of its value is selected, and how many times it took the focus. */
  chosen = "";
  focused = 0;
  append(child: Fake): void { this.children.push(child); }
  focus(): void { this.focused++; }
  setSelectionRange(from: number, to: number): void { this.chosen = `${this.value.slice(0, from)}[${this.value.slice(from, to)}]`; }
}

/** The console mounted on a page of stand-ins, over a registry with `say TEXT`, `refuse`, and `save`, whose final answer
 * `finish` gives. */
function mounted(t: TestContext) {
  const elements = new Map<string, Fake>();
  const element = (id: string) => elements.get(id) ?? elements.set(id, new Fake()).get(id)!;
  let resized = () => {};
  const globals = { document: { getElementById: element, createElement: () => new Fake() },
    ResizeObserver: class {
      constructor(told: () => void) { resized = told; }
      observe(): void {}
    } };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  const commands = new Commands();
  let finish = (_: CommandResult) => {};
  const summary = "";
  commands.register({ name: "say", usage: "say", summary, parse: (line) => line.slice(4), run: (text) => `said ${text}` });
  commands.register({ name: "refuse", usage: "refuse", summary, parse: () => null,
    run: () => { throw new CommandError("no", 3); } });
  commands.register({ name: "save", usage: "save", summary, parse: () => null,
    run: () => ({ text: "saving…", later: new Promise<CommandResult>((done) => { finish = done; }) }) });
  const view = mountConsole({ dispatch: (line) => commands.dispatch(line, "console"),
    onDispatch: (listener) => commands.onDispatch(listener) });
  const type = (line: string) => {
    element("console-input").value = line;
    element("console-input").dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter" }));
  };
  return { commands, type, start: view.start, toEnd: view.toEnd, field: element("console-input"), finish: async (result: CommandResult) => { finish(result); await new Promise((r) => setTimeout(r, 0)); },
    box: element("console-log"), resized: () => resized(),
    log: () => element("console-log").children.map((line) => [line.className, line.textContent]),
    echo: () => [element("echo").textContent, element("echo").classes.has("echo-error")] };
}

test("a line typed is logged with its answer and said on the strip; a blank one is not", (t) => {
  const { type, log, echo } = mounted(t);
  type("say hello");
  type("   ");
  assert.deepEqual(log(), [["console-command", "> say hello"], ["console-response", "said hello"]]);
  assert.deepEqual(echo(), ["> say hello · said hello", false]);
});

test("a line started is put in the field, the focus there and its part, the last such in it, selected; nothing runs", (t) => {
  const { start, field, log, echo } = mounted(t);
  start("session save session", "session");
  assert.deepEqual([field.value, field.chosen, field.focused], ["session save session", "session save [session]", 1]);
  start("rename name, name", "name");
  assert.equal(field.chosen, "rename name, [name]");
  assert.deepEqual([log(), echo()], [[], ["", false]]);
});

test("a line run elsewhere is logged, marked, and said on the strip, whatever its origin but check", (t) => {
  const { commands, log, echo } = mounted(t);
  for (const origin of ["panel", "key", "focus", "remote", "session"] as CommandOrigin[]) {
    commands.dispatch(`say ${origin}`, origin);
    assert.deepEqual(log().slice(-2), [["console-command console-panel", `> say ${origin}`], ["console-response", `said ${origin}`]]);
    assert.deepEqual(echo(), [`> say ${origin} · said ${origin}`, false]);
  }
  const lines = log().length;
  commands.dispatch("say check", "check");
  commands.dispatch("", "remote");
  assert.equal(log().length, lines);
  assert.deepEqual(echo(), ["> say session · said session", false]);
});

test("a refusal is said as an error, on the strip until the next line", (t) => {
  const { commands, type, log, echo } = mounted(t);
  commands.dispatch("refuse", "remote");
  assert.deepEqual(log().at(-1), ["console-error", "error at 3: no"]);
  assert.deepEqual(echo(), ["> refuse · error at 3: no", true]);
  type("say hello");
  assert.deepEqual(echo(), ["> say hello · said hello", false]);
});

test("a final answer replaces the first in the log and on the strip, but there a later line's", async (t) => {
  for (const origin of ["console", "remote"] as const) {
    const { commands, type, finish, log, echo } = mounted(t);
    const run = (line: string) => (origin === "console" ? type(line) : void commands.dispatch(line, origin));
    run("save");
    assert.deepEqual([log().at(-1), echo()], [["console-response", "saving…"], ["> save · saving…", false]]);
    await finish({ ok: true, text: "saved" });
    assert.deepEqual([log().at(-1), echo()], [["console-response", "saved"], ["> save · saved", false]]);
    run("save");
    run("say hello");
    await finish({ ok: false, position: 0, message: "no room" });
    assert.deepEqual(log().slice(-3).map((line) => line[1]), ["error at 0: no room", "> say hello", "said hello"]);
    assert.deepEqual(echo(), ["> say hello · said hello", false]);
  }
});

test("a log at its end stays there as its width changes, its lines wrapping anew; one scrolled up stays where it is", (t) => {
  const { type, box, resized } = mounted(t);
  /** The log laid out: its width, and how tall its lines are then. */
  const layOut = (width: number, tall: number) => Object.assign(box, { clientWidth: width, clientHeight: 100, scrollHeight: tall });
  const scrollTo = (top: number) => {
    box.scrollTop = top;
    box.dispatchEvent(new Event("scroll"));
  };
  layOut(900, 400);
  resized(); // shown
  assert.equal(box.scrollTop, 400);
  scrollTo(300);
  layOut(600, 700);
  resized();
  assert.equal(box.scrollTop, 700);
  // The scroll of a line logged just before, told once the log is narrower: it was at its end.
  scrollTo(600);
  layOut(500, 800);
  box.dispatchEvent(new Event("scroll"));
  assert.equal(box.scrollTop, 800);
  // Narrowed by the line whose answer is logged next.
  scrollTo(700);
  layOut(400, 900);
  type("say hello");
  assert.equal(box.scrollTop, 900);
  // Scrolled up by the person.
  scrollTo(120);
  layOut(300, 1200);
  resized();
  assert.equal(box.scrollTop, 120);
});

test("a log scrolled up, then hidden, taken to its end as it is shown again keeps there what is logged next", (t) => {
  const { commands, box, resized, toEnd } = mounted(t);
  const layOut = (high: number, tall: number) => Object.assign(box, { clientWidth: 900, clientHeight: high, scrollHeight: tall });
  layOut(100, 400);
  resized();
  box.scrollTop = 0; // scrolled up by the person
  box.dispatchEvent(new Event("scroll"));
  layOut(0, 0);
  resized();
  layOut(100, 400);
  toEnd();
  assert.equal(box.scrollTop, 400);
  box.append = (child) => { box.children.push(child); box.scrollHeight += 200; };
  commands.dispatch("say hello", "panel");
  assert.equal(box.scrollTop, 800);
});

/** The command, without the parsed selections (checked against parseSelection separately). */
function plain(command: Command | null): unknown {
  if (!command) return command;
  if (!("selection" in command)) return command;
  const { selection, ...rest } = command;
  return { ...rest, selection: selection && { text: selection.text, position: selection.position } };
}

/** parseCommand(text) throws a CommandError at this position. */
function fails(text: string, position: number): void {
  assert.throws(() => parseCommand(text), (e: unknown) => {
    assert.ok(e instanceof CommandError, `${text}: ${e}`);
    assert.equal(e.position, position, `${text}: '${e.message}' at ${e.position}, expected ${position}`);
    assert.ok(e.message.length > 0);
    return true;
  });
}

test("show, hide and select take the rest of the line, trimmed, as their selection", () => {
  assert.deepEqual(plain(parseCommand("show protein")), { kind: "show", selection: { text: "protein", position: 5 } });
  assert.deepEqual(plain(parseCommand("hide not (byres within 5 of resn UNL)")),
    { kind: "hide", selection: { text: "not (byres within 5 of resn UNL)", position: 5 } });
  assert.deepEqual(plain(parseCommand("  select   resn UNL and elem C  ")),
    { kind: "select", selection: { text: "resn UNL and elem C", position: 11 } });
  assert.deepEqual(plain(parseCommand("hide\tresn UNL")), { kind: "hide", selection: { text: "resn UNL", position: 5 } });
});

test("show and hide with the word cartoon and a comma, or cartoon alone, set the ribbon layer of SEL or of all", () => {
  assert.deepEqual(plain(parseCommand("hide cartoon, resi 40-60")),
    { kind: "hide", cartoon: true, selection: { text: "resi 40-60", position: 14 } });
  assert.deepEqual(plain(parseCommand("Show CARTOON ,protein")),
    { kind: "show", cartoon: true, selection: { text: "protein", position: 14 } });
  assert.deepEqual(plain(parseCommand("hide cartoon")), { kind: "hide", cartoon: true, selection: { text: "all", position: 12 } });
  assert.deepEqual(plain(parseCommand("  show   cartoon  ")),
    { kind: "show", cartoon: true, selection: { text: "all", position: 18 } });
  const command = parseCommand("hide cartoon, byres within 4 of resn UNL");
  assert.ok(command && command.kind === "hide" && "cartoon" in command);
  assert.deepEqual(command.selection.parsed, parseSelection("byres within 4 of resn UNL"));
  const all = parseCommand("show cartoon");
  assert.ok(all && all.kind === "show");
  assert.deepEqual(all.selection.parsed, parseSelection("all"));
  // A comma with no selection after it is not one.
  fails("hide cartoon,", 13);
  fails("show cartoon ,  ", 16);
});

test("show and hide not followed by the word cartoon and a comma or the line's end are unchanged", () => {
  // Each is show or hide on the rest of the line, as a selection: the same command, or the selection's own error.
  for (const line of ["hide cartoonish", "hide resn CAR", "show resn CARTOON", "hide not cartoon", "show cartoon resi 4",
    "hide cartoons, protein"]) {
    const kind = line.slice(0, 4);
    const text = line.slice(5);
    let parsed: ReturnType<typeof parseSelection>;
    try {
      parsed = parseSelection(text);
    } catch (e) {
      assert.ok(e instanceof SelectionError, line);
      fails(line, 5 + e.position);
      continue;
    }
    const command = parseCommand(line);
    assert.ok(command && (command.kind === "show" || command.kind === "hide") && !("cartoon" in command), line);
    assert.deepEqual(plain(command), { kind, selection: { text, position: 5 } });
    assert.deepEqual(command.selection.parsed, parsed);
  }
  assert.deepEqual(plain(parseCommand("hide resn CAR")), { kind: "hide", selection: { text: "resn CAR", position: 5 } });
});

test("the selection is parsed", () => {
  const command = parseCommand("select byres within 4 of resn UNL");
  assert.ok(command && command.kind === "select");
  assert.deepEqual(command.selection.parsed, parseSelection("byres within 4 of resn UNL"));
});

test("zoom takes a selection or none", () => {
  assert.deepEqual(plain(parseCommand("zoom resn UNL")), { kind: "zoom", selection: { text: "resn UNL", position: 5 } });
  assert.deepEqual(plain(parseCommand("zoom")), { kind: "zoom", selection: null });
  assert.deepEqual(plain(parseCommand("  zoom   ")), { kind: "zoom", selection: null });
});

test("color takes a colour name or #rrggbb before the first comma, and the selection after it", () => {
  assert.deepEqual(plain(parseCommand("color orange, resn UNL and elem C")),
    { kind: "color", value: [240, 150, 44], selection: { text: "resn UNL and elem C", position: 14 } });
  assert.deepEqual(plain(parseCommand("Color #3366FF, chain A and resi 189")),
    { kind: "color", value: [51, 102, 255], selection: { text: "chain A and resi 189", position: 15 } });
  assert.deepEqual(plain(parseCommand("color   #a0b1c2  ,protein")),
    { kind: "color", value: [160, 177, 194], selection: { text: "protein", position: 18 } });
  assert.deepEqual(plain(parseCommand("color red,all")), { kind: "color", value: [224, 71, 60],
    selection: { text: "all", position: 10 } });
});

test("every colour name, in any case", () => {
  const names: Record<string, string> = {
    red: "#e0473c", orange: "#f0962c", yellow: "#e8c23c", green: "#5bb85d", cyan: "#3fbfcf", blue: "#3366ff",
    purple: "#8a5cd6", magenta: "#d14fa8", pink: "#f29bb8", white: "#f4f2ec", grey: "#9a9ea6", black: "#26282c",
  };
  assert.deepEqual(COLOR_NAMES, names);
  for (const [name, hex] of Object.entries(names)) {
    const rgb = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
    for (const written of [name, name.toUpperCase(), name[0].toUpperCase() + name.slice(1)]) {
      const command = parseCommand(`color ${written}, all`);
      assert.ok(command && command.kind === "color");
      assert.deepEqual(command.value, rgb, written);
    }
  }
});

test("draw takes spacefill, licorice, ballstick or cartoon, in any case", () => {
  assert.deepEqual(plain(parseCommand("draw ballstick, resn UNL")),
    { kind: "draw", value: "ballstick", selection: { text: "resn UNL", position: 16 } });
  assert.throws(() => parseCommand("draw sticks, all"), (e: unknown) => e instanceof CommandError && e.position === 5 &&
    e.message === "unknown representation 'sticks': spacefill, licorice, ballstick or cartoon");
  for (const value of ["spacefill", "licorice", "ballstick", "cartoon"]) {
    for (const written of [value, value.toUpperCase(), value[0].toUpperCase() + value.slice(1)]) {
      const command = parseCommand(`draw ${written}, protein`);
      assert.ok(command && command.kind === "draw");
      assert.equal(command.value, value);
    }
  }
});

test("draw's first comma separates the value from the selection; color's second, the selection from the part", () => {
  // draw's selection keeps any commas of its own.
  assert.deepEqual(plain(parseCommand("draw licorice,name C1,C2")),
    { kind: "draw", value: "licorice", selection: { text: "name C1,C2", position: 14 } });
  // color's selection ends at a second comma: what follows it is a part.
  fails("color red, resn A,B", 18);
  fails("color red, blue, all", 17);
});

test("color takes a part after a second comma: atoms, cartoon or surface, in any case", () => {
  assert.deepEqual(plain(parseCommand("color orange, resn BEN, cartoon")),
    { kind: "color", value: [240, 150, 44], part: "cartoon", selection: { text: "resn BEN", position: 14 } });
  assert.deepEqual(plain(parseCommand("color #FF00FF ,protein,Atoms ")),
    { kind: "color", value: [255, 0, 255], part: "atoms", selection: { text: "protein", position: 15 } });
  assert.deepEqual(plain(parseCommand("color chain, protein,  SURFACE")),
    { kind: "color", scheme: true, value: "chain", part: "surface", selection: { text: "protein", position: 13 } });
  const command = parseCommand("color red, byres within 4 of resn BEN, cartoon");
  assert.ok(command && command.kind === "color");
  assert.deepEqual(command.selection.parsed, parseSelection("byres within 4 of resn BEN"));
  // Without a part, none: the key is absent, not undefined.
  const whole = parseCommand("color red, protein");
  assert.ok(whole && whole.kind === "color");
  assert.equal("part" in whole, false);
  const scheme = parseCommand("color ss, protein");
  assert.ok(scheme && scheme.kind === "color");
  assert.equal("part" in scheme, false);
});

test("color refuses a part that is not one, an empty part, and a part's word in place of the selection", () => {
  /** parseCommand(text) throws this CommandError message at this position. */
  const refused = (text: string, message: string, position: number) =>
    assert.throws(() => parseCommand(text), (e: unknown) => e instanceof CommandError && e.message === message
      && e.position === position);
  refused("color red, protein, ribbon", "'ribbon' is not a part: atoms, cartoon or surface", 20);
  refused("color red, protein, cartoon, atoms", "'cartoon, atoms' is not a part: atoms, cartoon or surface", 20);
  refused("color red, protein,", "'color' needs a part after the comma: atoms, cartoon or surface", 19);
  refused("color red, protein,   ", "'color' needs a part after the comma: atoms, cartoon or surface", 22);
  refused("color red, cartoon", "'color' needs a selection before the part 'cartoon': color COLOUR, SEL, cartoon", 11);
  refused("color chain,  Surface ",
    "'color' needs a selection before the part 'Surface': color COLOUR, SEL, surface", 14);
  refused("color red, atoms", "'color' needs a selection before the part 'atoms': color COLOUR, SEL, atoms", 11);
  // An unknown colour is refused first, at it.
  fails("color nocolour, protein, ribbon", 6);
  // draw takes no part: its selection is the rest of the line, read as before.
  const rest = "protein, cartoon";
  try {
    const parsed = parseSelection(rest);
    const command = parseCommand(`draw licorice, ${rest}`);
    assert.ok(command && command.kind === "draw");
    assert.deepEqual(plain(command), { kind: "draw", value: "licorice", selection: { text: rest, position: 15 } });
    assert.deepEqual(command.selection.parsed, parsed);
  } catch (e) {
    if (!(e instanceof SelectionError)) throw e;
    fails(`draw licorice, ${rest}`, 15 + e.position);
  }
});

test("show only takes a selection after it, `only` in any case; alone it is refused, and a longer word is a selection", () => {
  assert.deepEqual(plain(parseCommand("show only resn BEN")),
    { kind: "show", only: true, selection: { text: "resn BEN", position: 10 } });
  assert.deepEqual(plain(parseCommand("  SHOW  Only   not water ")),
    { kind: "show", only: true, selection: { text: "not water", position: 15 } });
  const saved = parseCommand("show only selected");
  assert.ok(saved && saved.kind === "show" && "only" in saved && saved.selection.current);
  for (const line of ["show only", "show only  "]) {
    assert.throws(() => parseCommand(line), (e: unknown) => e instanceof CommandError
      && e.message === "'show only' needs a selection" && e.position === line.length);
  }
  fails("show only resn", 14);
  const other = parseCommand("show only_these");
  assert.ok(other && other.kind === "show" && !("only" in other));
});

test("remove takes an integer from 1; reset takes nothing", () => {
  assert.deepEqual(parseCommand("remove 4"), { kind: "remove", n: 4, position: 7 });
  assert.deepEqual(parseCommand("  REMOVE   12 "), { kind: "remove", n: 12, position: 11 });
  assert.deepEqual(parseCommand("reset"), { kind: "reset" });
  assert.deepEqual(parseCommand(" Reset  "), { kind: "reset" });
});

test("the command word is case-insensitive", () => {
  for (const word of ["SHOW", "Hide", "sElEcT"]) {
    const command = parseCommand(`${word} protein`);
    assert.equal(command?.kind, word.toLowerCase());
  }
  assert.equal(parseCommand("ZOOM")?.kind, "zoom");
  assert.equal(parseCommand("COLOR red, all")?.kind, "color");
  assert.equal(parseCommand("Draw licorice, all")?.kind, "draw");
  assert.equal(parseCommand("RESET")?.kind, "reset");
  assert.equal(parseCommand("Remove 1")?.kind, "remove");
});

test("a blank line is no command", () => {
  assert.equal(parseCommand(""), null);
  assert.equal(parseCommand("   "), null);
  assert.equal(parseCommand(" \t "), null);
});

test("an unknown command word fails at its start", () => {
  fails("colour red, all", 0);
  fails("foo", 0);
  fails("  label resn UNL", 2);
  fails("hide,all", 0);
  fails("color, all", 0); // the command word is 'color,'
  fails("showprotein", 0);
});

test("a missing selection fails at the line's length", () => {
  fails("hide", 4);
  fails("show", 4);
  fails("select", 6);
  fails("select   ", 9);
  fails("  hide ", 7);
});

test("a selection that does not parse fails at its position plus the selection error's", () => {
  fails("hide resn", 9); // 'resn' needs a value: at the selection's end
  fails("zoom (", 6); // missing ')': at the selection's end
  fails("show  protein )", 14);
  fails("select foo!", 7); // a word that cannot be a set's name ('select foo' parses: a set, unknown when run)
  fails("color red, within x of protein", 18);
  fails("draw licorice,   protein and", 28);
  fails("color red,", 10); // an empty selection: at the line's length
  fails("draw spacefill,   ", 18);
});

test("color or draw without a comma fails at the line's length", () => {
  fails("color red resn UNL", 18);
  fails("draw licorice protein", 21);
  fails("color", 5);
  fails("draw", 4);
  fails("color red", 9);
});

test("a missing value fails at the comma; an unknown one at its start", () => {
  fails("color , resn UNL", 6);
  fails("color  , all", 7);
  fails("draw   , all", 7);
  fails("draw sticks, all", 5);
  fails("color  purpel, all", 7);
  fails("color #12345, all", 6);
  fails("color #1234567, all", 6);
  fails("color #12345g, all", 6);
  fails("color 123456, all", 6);
  fails("color dark red, all", 6);
  fails("draw ribbon, protein", 5);
  fails("color toString, all", 6);
});

test("remove without an integer from 1 fails at its start, or at the line's length", () => {
  fails("remove", 6);
  fails("remove  ", 8);
  fails("remove x", 7);
  fails("remove 0", 7);
  fails("remove -1", 7);
  fails("remove 1.5", 7);
  fails("remove 2 3", 7);
  fails("remove   one", 9);
});

test("reset followed by anything fails at that thing's start", () => {
  fails("reset now", 6);
  fails("reset   all", 8);
  fails("reset 1", 6);
});
