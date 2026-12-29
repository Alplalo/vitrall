import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_MODIFIERS } from "../src/core/figure.ts";
import { DEFAULT_STYLE, type Rule } from "../src/core/palette.ts";
import { Commands } from "../src/session/commands.ts";
import { CommandError } from "../src/session/grammar.ts";
import { History, HISTORY_LIMIT, type HistoryState, isStep, recordSteps, registerHistoryCommands }
  from "../src/session/history.ts";

/** A rule standing for one added by a line. */
const ruleOn = (text: string): Rule => ({ kind: "show", value: false, text, mask: new Uint8Array([1]) });

/**
 * A view of the state alone, with commands acting on it: `rule T` adds a rule, `style` replaces the style, `look N`
 * sets the look, `clip D|off` and `frame` (the plane to null) set the plane, `select T` changes nothing of it, and
 * `focus` dispatches `style`, `rule pocket`, `frame` and `clip 3` with the origin `focus`. Every line dispatched goes
 * through the history.
 */
function view() {
  let state: HistoryState = { style: { ...DEFAULT_STYLE }, look: "studio", rules: [], labels: [], front: null };
  const applied: HistoryState[] = [];
  const history = new History({
    read: () => state,
    apply: (s) => {
      applied.push(s);
      state = s;
    },
  });
  const commands = new Commands();
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  const rest = (line: string) => line.replace(/^\S+\s*/, "");
  const simple = (name: string, run: (args: string) => string) =>
    commands.register<string>({ name, usage: name, summary: name, parse: rest, run });
  simple("rule", (text) => {
    state = { ...state, rules: [...state.rules, ruleOn(text)] };
    return "rule";
  });
  simple("style", () => {
    state = { ...state, style: { ...state.style } };
    return "style";
  });
  simple("look", (name) => {
    state = { ...state, look: name };
    return "look";
  });
  simple("clip", (d) => {
    state = { ...state, front: d === "off" ? null : Number(d) };
    return "clip";
  });
  simple("frame", () => {
    state = { ...state, front: null };
    return "frame";
  });
  simple("select", () => "select");
  simple("fail", () => {
    state = { ...state, rules: [...state.rules, ruleOn("half")] };
    throw new CommandError("failed half way", 0);
  });
  simple("focus", () => {
    for (const line of ["style", "rule pocket", "frame", "clip 3"]) commands.dispatch(line, "focus");
    return "focus";
  });
  const run = (line: string) => commands.dispatch(line, "console");
  return { history, commands, run, applied, get state() { return state; } };
}

test("a line changing the style, the look, the rules or the plane is one step; undo and redo put the states back", () => {
  const v = view();
  const start = v.state;
  v.run("rule ligand");
  const ruled = v.state;
  v.run("style");
  v.run("look flat");
  v.run("clip 4");
  assert.deepEqual(v.history.undoSteps.map((s) => s.line), ["rule ligand", "style", "look flat", "clip 4"]);
  assert.deepEqual(v.run("undo"), { ok: true, text: "undo · clip 4" });
  assert.equal(v.state.front, null);
  assert.deepEqual(v.run("undo"), { ok: true, text: "undo · look flat" });
  assert.equal(v.state.look, "studio");
  assert.deepEqual(v.run("undo"), { ok: true, text: "undo · style" });
  assert.equal(v.state.style, ruled.style);
  assert.deepEqual(v.run("undo"), { ok: true, text: "undo · rule ligand" });
  assert.equal(v.state, start);
  assert.deepEqual(v.run("undo"), { ok: false, position: 0, message: "nothing to undo" });
  assert.deepEqual(v.run("redo"), { ok: true, text: "redo · rule ligand" });
  assert.equal(v.state, ruled);
  assert.equal(v.state.rules, ruled.rules); // the very array put back
  assert.deepEqual(v.history.redoSteps.map((s) => s.line), ["clip 4", "look flat", "style"]);
  // undo and redo are never steps themselves.
  assert.deepEqual(v.history.undoSteps.map((s) => s.line), ["rule ligand"]);
});

test("what a part holds is in a step, by identity; undo and redo put back, after the rest, those alone that differ", () => {
  let state: HistoryState = { style: { ...DEFAULT_STYLE }, look: "studio", rules: [], labels: [], front: null };
  const put: string[] = [];
  /** A part holding a plain object, saying what is put back in it. */
  const partOf = (name: string) => {
    const part = { held: { name, n: 0 } as object, now: () => part.held, put: (held: unknown) => {
      part.held = held as object;
      put.push(name);
    } };
    return part;
  };
  const one = partOf("one"), two = partOf("two");
  const history = new History({ read: () => state, parts: () => [one, two], apply: (s) => {
    state = s;
    put.push("rest");
  } });
  /** Run a line that does this. */
  const line = (text: string, run: () => void) => history.run(text, "console", () => {
    run();
    return { ok: true, text };
  });
  const [first, second] = [one.held, two.held];
  line("nothing", () => { one.held = first; });
  assert.equal(history.undoSteps.length, 0);
  line("one", () => { one.held = { name: "one", n: 0 }; }); // the same values in a new object
  const changed = one.held;
  line("both", () => {
    one.held = { n: 2 };
    two.held = { n: 2 };
    state = { ...state, look: "flat" };
  });
  const after = [one.held, two.held];
  assert.deepEqual(history.undoSteps.map((step) => step.line), ["one", "both"]);
  assert.equal(history.undo(), "both");
  assert.deepEqual(put.splice(0), ["rest", "one", "two"]);
  assert.ok(one.held === changed && two.held === second && state.look === "studio");
  assert.equal(history.undo(), "one");
  assert.deepEqual(put.splice(0), ["rest", "one"]); // the second is as it was
  assert.equal(one.held, first);
  history.redo();
  history.redo();
  assert.deepEqual(put, ["rest", "one", "rest", "one", "two"]);
  assert.deepEqual([one.held === after[0], two.held === after[1], history.undoSteps.at(-1)?.after.look], [true, true, "flat"]);
});

test("a modifier change is a step, by identity; undo and redo put the modifiers back", () => {
  let state: HistoryState = { style: { ...DEFAULT_STYLE }, look: "studio", modifiers: NO_MODIFIERS, rules: [],
    labels: [], front: null };
  const history = new History({ read: () => state, apply: (s) => { state = s; } });
  const commands = new Commands();
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  commands.register<string>({ name: "outline", usage: "outline", summary: "outline",
    parse: (line) => line.replace(/^\S+\s*/, ""),
    run: (value) => {
      state = { ...state, modifiers: { ...state.modifiers ?? NO_MODIFIERS, outline: value === "on" } };
      return `outline · ${value}`;
    } });
  commands.register<string>({ name: "look", usage: "look", summary: "look", parse: (line) => line.replace(/^\S+\s*/, ""),
    run: (name) => {
      state = { ...state, look: name };
      return `look · ${name}`;
    } });
  const run = (line: string) => commands.dispatch(line, "console");
  run("outline off");
  const off = state.modifiers;
  assert.deepEqual(off, { background: null, outline: false, shadows: null });
  run("outline off"); // the same values in a new object: a step too
  run("look swift"); // the modifiers stay
  assert.equal(state.modifiers, history.undoSteps.at(-1)?.after.modifiers);
  assert.deepEqual(history.undoSteps.map((s) => s.line), ["outline off", "outline off", "look swift"]);
  assert.deepEqual(run("undo"), { ok: true, text: "undo · look swift" });
  assert.deepEqual(run("undo"), { ok: true, text: "undo · outline off" });
  assert.equal(state.modifiers, off);
  assert.deepEqual(run("undo"), { ok: true, text: "undo · outline off" });
  assert.equal(state.modifiers, NO_MODIFIERS);
  assert.deepEqual(run("redo"), { ok: true, text: "redo · outline off" });
  assert.equal(state.modifiers, off);
  const s: HistoryState = { style: state.style, look: "studio", modifiers: off, rules: [], labels: [], front: null };
  assert.equal(isStep("x", s, { ...s }), false);
  assert.equal(isStep("x", s, { ...s, modifiers: { ...off } }), true);
});

test("undo and redo are refused when there is nothing, at their word, and take nothing after them", () => {
  const v = view();
  assert.deepEqual(v.run("undo"), { ok: false, position: 0, message: "nothing to undo" });
  assert.deepEqual(v.run("  redo"), { ok: false, position: 2, message: "nothing to redo" });
  assert.deepEqual(v.run("undo now"), { ok: false, position: 5, message: "'undo' takes nothing after it" });
  assert.deepEqual(v.applied, []);
});

test("focus is one step with everything its lines changed; its own lines are not steps", () => {
  const v = view();
  v.run("clip 5");
  const before = v.state;
  v.run("focus");
  const after = v.state;
  assert.equal(after.rules.length, 1);
  assert.equal(after.front, 3);
  assert.deepEqual(v.history.undoSteps.map((s) => s.line), ["clip 5", "focus"]);
  assert.deepEqual(v.run("undo"), { ok: true, text: "undo · focus" });
  assert.equal(v.state, before);
  assert.deepEqual(v.run("redo"), { ok: true, text: "redo · focus" });
  assert.equal(v.state, after);
});

test("selections are not steps; a line that changes nothing records nothing", () => {
  const v = view();
  v.run("rule ligand");
  v.run("select ligand");
  v.run("select protein");
  v.run("nope");
  v.run("");
  assert.deepEqual(v.history.undoSteps.map((s) => s.line), ["rule ligand"]);
  assert.deepEqual(v.run("undo"), { ok: true, text: "undo · rule ligand" });
});

test("a line refused after changing the state is still a step", () => {
  const v = view();
  assert.deepEqual(v.run("fail"), { ok: false, position: 0, message: "failed half way" });
  assert.deepEqual(v.history.undoSteps.map((s) => s.line), ["fail"]);
});

test("a new step drops what could be redone; a selection does not", () => {
  const v = view();
  v.run("rule a");
  v.run("rule b");
  v.run("undo");
  v.run("select ligand");
  assert.deepEqual(v.history.redoSteps.map((s) => s.line), ["rule b"]);
  v.run("rule c");
  assert.deepEqual(v.history.redoSteps, []);
  assert.deepEqual(v.run("redo"), { ok: false, position: 0, message: "nothing to redo" });
  assert.deepEqual(v.history.undoSteps.map((s) => s.line), ["rule a", "rule c"]);
});

test(`at most ${HISTORY_LIMIT} steps are kept: the oldest drop`, () => {
  const v = view();
  for (let k = 0; k < HISTORY_LIMIT + 5; k++) v.run(`rule r${k}`);
  const lines = v.history.undoSteps.map((s) => s.line);
  assert.equal(lines.length, HISTORY_LIMIT);
  assert.equal(lines[0], "rule r5");
  assert.equal(lines.at(-1), `rule r${HISTORY_LIMIT + 4}`);
  for (let k = 0; k < HISTORY_LIMIT; k++) assert.equal(v.run("undo")?.ok, true);
  assert.equal(v.state.rules.length, 5);
  assert.deepEqual(v.run("undo"), { ok: false, position: 0, message: "nothing to undo" });
});

test("clear (on the session's objects event) empties both stacks; a line during which it clears records nothing", () => {
  const v = view();
  v.run("rule a");
  v.run("rule b");
  v.run("undo");
  v.history.clear();
  assert.deepEqual(v.history.undoSteps, []);
  assert.deepEqual(v.history.redoSteps, []);
  assert.deepEqual(v.run("undo"), { ok: false, position: 0, message: "nothing to undo" });
  assert.deepEqual(v.run("redo"), { ok: false, position: 0, message: "nothing to redo" });
  v.commands.register<string>({ name: "open", usage: "open", summary: "open", parse: (l) => l, run: () => {
    v.history.clear(); // a scene installed while the line runs
    v.run("rule x");
    return "open";
  } });
  v.run("open");
  assert.deepEqual(v.history.undoSteps, []);
});

test("keep gives both stacks back as they were, whatever was done and cleared since", () => {
  const v = view();
  for (const line of ["rule a", "rule b", "rule c", "undo"]) v.run(line);
  const { undoSteps, redoSteps } = v.history, back = v.history.keep();
  v.history.clear();
  v.run("rule of another scene");
  back();
  assert.deepEqual([v.history.undoSteps === undoSteps, v.history.redoSteps === redoSteps], [true, true]);
  assert.deepEqual([v.run("redo"), v.run("undo"), v.run("undo")].map((said) => said?.ok && said.text),
    ["redo · rule c", "undo · rule c", "undo · rule b"]);
});

test("a line whose only change is the plane going to null records nothing, unless it is clip", () => {
  const v = view();
  v.run("clip 4");
  v.run("frame");
  assert.deepEqual(v.history.undoSteps.map((s) => s.line), ["clip 4"]);
  v.run("clip 2");
  v.run("clip off");
  assert.deepEqual(v.history.undoSteps.map((s) => s.line), ["clip 4", "clip 2", "clip off"]);
  assert.deepEqual(v.run("undo"), { ok: true, text: "undo · clip off" });
  assert.equal(v.state.front, 2);
});

test("isStep compares the style and rules by identity, the look by name and the plane by value", () => {
  const style = { ...DEFAULT_STYLE }, rules: readonly Rule[] = [];
  const s: HistoryState = { style, look: "studio", rules, labels: [], front: null };
  assert.equal(isStep("x", s, { ...s }), false);
  assert.equal(isStep("x", s, { ...s, style: { ...style } }), true);
  assert.equal(isStep("x", s, { ...s, rules: [] }), true);
  assert.equal(isStep("label resn HIS", s, { ...s, labels: [{ anchor: 1, text: "HIS 57" }] }), true);
  assert.equal(isStep("label off", { ...s, labels: [{ anchor: 1, text: "HIS 57" }] }, s), true);
  assert.equal(isStep("x", s, { ...s, look: "flat" }), true);
  assert.equal(isStep("place a off", { ...s, places: new Map() }, { ...s, places: new Map() }), true); // by identity
  assert.equal(isStep("x", s, { ...s, front: 2 }), true);
  assert.equal(isStep("zoom all", { ...s, front: 2 }, s), false);
  assert.equal(isStep("CLIP off", { ...s, front: 2 }, s), true);
  assert.equal(isStep("focus off", { ...s, front: 2 }, s), true);
  assert.equal(isStep("zoom all", { ...s, front: 2 }, { ...s, look: "flat" }), true);
});
