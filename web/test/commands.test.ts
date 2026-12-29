import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandError } from "../src/session/grammar.ts";
import { Camera } from "../src/core/camera.ts";
import { DEFAULT_STYLE, openingStyle, type RuleSetting } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { occludedFrom, screenAxes } from "../src/core/orient.ts";
import { parseSelection, selectAtoms, SelectionError } from "../src/core/select.ts";
import { Commands, type CommandSpec, registerHelpCommand } from "../src/session/commands.ts";
import { registerOrientCommand, registerSelectionCommands, type SelectionHost, zoomDrawn }
  from "../src/session/selection_commands.ts";
import { Session, type SessionEvent } from "../src/session/session.ts";
import { describeSetting } from "../src/ui/rules_list.ts";

// ---- The registry ----

/** A command 'echo WORD' that answers WORD, fails to parse without one, and fails to run on 'fail'. */
const echo: CommandSpec<{ word: string }> = {
  name: "echo",
  usage: "echo WORD",
  summary: "Answers the word.",
  parse(line) {
    const words = line.trim().split(/\s+/);
    if (words.length < 2) throw new CommandError("'echo' needs a word", line.length);
    return { word: words[1] };
  },
  run({ word }) {
    if (word === "fail") throw new CommandError("cannot echo 'fail'", 0);
    return word;
  },
};

test("a blank line dispatches to nothing", () => {
  const commands = new Commands();
  commands.register(echo);
  assert.equal(commands.dispatch("", "console"), null);
  assert.equal(commands.dispatch("  \t ", "console"), null);
});

test("an unknown first word is an error at its start; names match in any case", () => {
  const commands = new Commands();
  commands.register(echo);
  assert.deepEqual(commands.dispatch("  shout hello", "console"),
    { ok: false, position: 2, message: "unknown command 'shout': `help` lists them" });
  assert.deepEqual(commands.dispatch("ECHO hello", "console"), { ok: true, text: "hello" });
  assert.deepEqual(new Commands().dispatch("echo hello", "console"),
    { ok: false, position: 0, message: "unknown command 'echo': `help` lists them" });
});

test("usages lists every command's usage in the order registered; describe gives a usage and summary in any case", () => {
  const commands = new Commands();
  assert.deepEqual(commands.usages(), []);
  commands.register(echo);
  commands.register({ name: "two", usage: "two [N]", summary: "Answers 2.", parse: () => null, run: () => "2" });
  assert.deepEqual(commands.usages(), ["echo WORD", "two [N]"]);
  assert.equal(commands.describe("echo"), "echo WORD\nAnswers the word.");
  assert.equal(commands.describe("TwO"), "two [N]\nAnswers 2.");
  assert.equal(commands.describe("three"), null);
  assert.equal(new Commands().describe("echo"), null);
});

test("help lists every usage, itself last; help NAME gives the usage then the summary; an unknown name is refused", () => {
  const commands = new Commands();
  commands.register(echo);
  commands.register({ name: "two", usage: "two [N]", summary: "Answers 2.", parse: () => null, run: () => "2" });
  registerHelpCommand(commands);
  assert.deepEqual(commands.dispatch("help", "console"), { ok: true, text: "echo WORD\ntwo [N]\nhelp [NAME]" });
  assert.deepEqual(commands.dispatch("  HELP  ", "console"), { ok: true, text: "echo WORD\ntwo [N]\nhelp [NAME]" });
  assert.deepEqual(commands.dispatch("help echo", "console"), { ok: true, text: "echo WORD\nAnswers the word." });
  assert.deepEqual(commands.dispatch("help ECHO ", "console"), { ok: true, text: "echo WORD\nAnswers the word." });
  const own = commands.dispatch("help help", "console");
  assert.ok(own?.ok);
  assert.equal(own.text.split("\n")[0], "help [NAME]");
  assert.ok(own.text.split("\n")[1].length > 0);
  assert.deepEqual(commands.dispatch("help  nothing", "console"),
    { ok: false, position: 6, message: "unknown command 'nothing'" });
  assert.deepEqual(commands.dispatch("help echo two", "console"),
    { ok: false, position: 5, message: "unknown command 'echo two'" });
});

test("a parse error and a run error come back with their position and message", () => {
  const commands = new Commands();
  commands.register(echo);
  assert.deepEqual(commands.dispatch("echo", "console"), { ok: false, position: 4, message: "'echo' needs a word" });
  assert.deepEqual(commands.dispatch("echo fail", "console"), { ok: false, position: 0, message: "cannot echo 'fail'" });
});

test("a command's response is the result; other errors propagate", () => {
  const commands = new Commands();
  commands.register(echo);
  commands.register({ name: "boom", usage: "boom", summary: "Breaks.", parse: () => null, run: () => {
    throw new TypeError("broken");
  } });
  assert.deepEqual(commands.dispatch("echo  hi there", "panel"), { ok: true, text: "hi" });
  assert.throws(() => commands.dispatch("boom", "console"), TypeError);
});

test("the last dispatch's line and origin are recorded", () => {
  const commands = new Commands();
  commands.register(echo);
  assert.equal(commands.last, null);
  commands.dispatch("echo a", "console");
  assert.deepEqual(commands.last, { line: "echo a", origin: "console" });
  commands.dispatch("nothing", "key");
  assert.deepEqual(commands.last, { line: "nothing", origin: "key" });
  commands.dispatch("echo", "check");
  assert.deepEqual(commands.last, { line: "echo", origin: "check" });
  commands.dispatch("echo b", "remote");
  assert.deepEqual(commands.last, { line: "echo b", origin: "remote" });
});

test("the dispatch listeners are told of each line once it has run, with its origin and result, until unsubscribed", () => {
  const commands = new Commands();
  commands.register(echo);
  const ran: string[] = [];
  commands.register({ name: "mark", usage: "mark", summary: "Marks.", parse: () => null, run: () => {
    ran.push("mark");
    return "marked";
  } });
  const told: unknown[][] = [];
  const first = commands.onDispatch((line, origin, result) => {
    // Told after the line has run and been recorded.
    told.push(["first", line, origin, result, [...ran], commands.last?.line]);
  });
  commands.onDispatch((line, origin, result) => told.push(["second", line, origin, result]));
  assert.deepEqual(commands.dispatch("mark", "panel"), { ok: true, text: "marked" });
  assert.deepEqual(told, [
    ["first", "mark", "panel", { ok: true, text: "marked" }, ["mark"], "mark"],
    ["second", "mark", "panel", { ok: true, text: "marked" }],
  ]);
  told.length = 0;
  // Every origin, errors and blank lines alike.
  commands.dispatch("echo", "key");
  commands.dispatch("shout", "console");
  commands.dispatch("  ", "check");
  commands.dispatch("echo hi", "remote");
  assert.deepEqual(told.filter((t) => t[0] === "second"), [
    ["second", "echo", "key", { ok: false, position: 4, message: "'echo' needs a word" }],
    ["second", "shout", "console", { ok: false, position: 0, message: "unknown command 'shout': `help` lists them" }],
    ["second", "  ", "check", null],
    ["second", "echo hi", "remote", { ok: true, text: "hi" }],
  ]);
  // Unsubscribed: no longer told; the other still is.
  told.length = 0;
  first();
  commands.dispatch("echo again", "panel");
  assert.deepEqual(told, [["second", "echo again", "panel", { ok: true, text: "again" }]]);
  // A line whose command throws another error propagates it, untold.
  commands.register({ name: "boom", usage: "boom", summary: "Breaks.", parse: () => null, run: () => {
    throw new TypeError("broken");
  } });
  told.length = 0;
  assert.throws(() => commands.dispatch("boom", "panel"), TypeError);
  assert.deepEqual(told, []);
});

test("a command answering {text, later} gives an ok result carrying later; others carry none", async () => {
  const commands = new Commands();
  commands.register(echo);
  const final = Promise.resolve({ ok: true as const, text: "done" });
  commands.register({ name: "slow", usage: "slow", summary: "Answers later.", parse: () => null,
    run: () => ({ text: "working…", later: final }) });
  const result = commands.dispatch("slow", "console");
  assert.ok(result?.ok);
  assert.equal(result.text, "working…");
  assert.equal(result.later, final);
  assert.deepEqual(await result.later, { ok: true, text: "done" });
  const plain = commands.dispatch("echo hi", "console");
  assert.deepEqual(plain, { ok: true, text: "hi" });
  assert.ok(plain?.ok && !("later" in plain));
});

test("names are listed in the order registered, and each is registered once", () => {
  const commands = new Commands();
  commands.register(echo);
  commands.register({ name: "two", usage: "two", summary: "Answers 2.", parse: () => null, run: () => "2" });
  assert.deepEqual(commands.names(), ["echo", "two"]);
  assert.throws(() => commands.register({ ...echo, name: "Echo" }));
});

// ---- The selection commands ----

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: ALA 1 (A, protein), 2-3: GLY 2 (A, protein), 4: WAT 3 (water), 5-6: UNL 4 (ligand). */
function sample(): Scene {
  const atoms: [string, string, number, number, string, [number, number, number]][] = [
    ["N", "ALA", 1, 7, "protein", [0, 0, 0]],
    ["CA", "ALA", 1, 6, "protein", [1, 0, 0]],
    ["N", "GLY", 2, 7, "protein", [2, 0, 0]],
    ["CA", "GLY", 2, 6, "protein", [3, 0, 0]],
    ["O", "WAT", 3, 8, "water", [10, 0, 0]],
    ["C1", "UNL", 4, 6, "ligand", [0, 5, 0]],
    ["O1", "UNL", 4, 8, "ligand", [0, 6, 0]],
  ];
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const residues: number[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) residues.push(a[2]);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [10, 6, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a[5])),
    elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((_, r) => residueTable.indexOf(atoms[residueIndex.indexOf(r)][1]))),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues),
  };
}

/** A host that records each call to its actions, on a Session that logs its events. */
function fakeHost(scene: Scene | null = sample()) {
  // As the view opens a scene for the first time: in its opening style.
  const session = new Session(scene ? openingStyle(scene) : { ...DEFAULT_STYLE }, "studio");
  if (scene) session.install(scene);
  const calls: unknown[][] = [];
  const events: SessionEvent[] = [];
  for (const event of ["scene", "style", "look", "rules", "selection", "pick"] as SessionEvent[]) {
    session.on(event, () => events.push(event));
  }
  /** The drawn radii: every atom shown but the water. */
  const radii = new Float32Array((scene?.header.atoms ?? 0) * 4);
  for (let i = 0; i < (scene?.header.atoms ?? 0); i++) radii[i * 4 + 3] = i === 4 ? 0 : 1.5;
  const camera = new Camera();
  const host: SelectionHost = {
    session,
    addRule: (setting, text, mask) => {
      calls.push(["addRule", setting, text, Array.from(mask)]);
      session.addRule(setting, text, mask);
    },
    removeRule: (k) => {
      calls.push(["removeRule", k]);
      session.removeRule(k);
    },
    resetRules: () => {
      calls.push(["resetRules"]);
      session.resetRules();
    },
    changeStyle: (next) => {
      calls.push(["changeStyle", { ...next }]);
      session.setStyle(next);
    },
    camera: {
      get front() { return camera.front; },
      setFront: (front) => {
        calls.push(["setFront", front]);
        camera.setFront(front);
      },
    },
    zoomTo: (s, mask) => {
      calls.push(["zoomTo", s === scene, Array.from(mask)]);
    },
    drawnAtoms: (s) => {
      calls.push(["drawnAtoms", s === scene]);
      return radii;
    },
    describeSetting: (setting: RuleSetting) => setting.kind === "show" ? (setting.value ? "show" : "hide")
      : setting.kind === "representation" ? setting.value
      : setting.kind === "cartoon" ? (setting.value ? "cartoon on" : "cartoon off")
      : setting.kind === "opacity" ? `opacity ${Math.round(setting.value * 100)}%`
      : setting.kind === "scheme" ? `colour ${setting.value}` : `colour ${setting.value.join(",")}`,
  };
  const commands = new Commands();
  registerSelectionCommands(commands, host);
  return { commands, session, host, calls, events, camera };
}

test("the twelve selection commands are registered in order", () => {
  assert.deepEqual(fakeHost().commands.names(),
    ["show", "hide", "select", "selection", "zoom", "color", "draw", "opacity", "remove", "rules", "rule", "reset"]);
});

test("orient SEL turns the camera past the points drawn in front of SEL, keeping its target, distance and plane", () => {
  const { commands, session } = fakeHost();
  const camera = new Camera();
  camera.target = [1, 2, 3];
  camera.distance = 40;
  camera.setFront(4);
  // A wall of 25 points 6 Å in front of the ligand (centre (0, 5.5, 0)) along the camera's back axis, +z.
  const wall: number[] = [];
  for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) wall.push(x, 5.5 + y, 6);
  const given: number[][] = [];
  registerOrientCommand(commands, { session, camera, occluders: (s, mask) => {
    assert.equal(s, session.installed);
    given.push(Array.from(mask));
    return Float32Array.from(wall);
  } });
  assert.ok(commands.names().includes("orient"));
  const ligand = [0, 5, 0, 0, 6, 0];
  assert.equal(occludedFrom(ligand, wall, [0, 0, 1]), 21);
  const result = commands.dispatch("  ORIENT  resn UNL ", "console");
  assert.equal(result?.ok, true);
  const said = /^orient · 2 atoms · (\d+) in front$/.exec((result as { text: string }).text);
  assert.ok(said, (result as { text: string }).text);
  assert.deepEqual(given, [[0, 0, 0, 0, 0, 1, 1]]);
  const { back } = screenAxes(camera.rotation);
  assert.equal(Number(said[1]), occludedFrom(ligand, wall, back));
  assert.ok(Number(said[1]) <= 3);
  assert.ok(back[2] < 0.999);
  assert.deepEqual(camera.target, [1, 2, 3]);
  assert.equal(camera.distance, 40);
  assert.equal(camera.front, 4);
  // `selected` alone is the saved selection.
  assert.equal(commands.dispatch("select resn UNL", "console")?.ok, true);
  assert.equal(commands.dispatch("orient selected", "console")?.ok, true);
  assert.deepEqual(given.at(-1), [0, 0, 0, 0, 0, 1, 1]);
});

test("orient refuses a selection that does not parse or selects no atoms, and no selection, turning nothing", () => {
  const { commands, session } = fakeHost();
  const camera = new Camera();
  registerOrientCommand(commands, { session, camera, occluders: () => new Float32Array(0) });
  const error = (() => {
    try {
      parseSelection("(");
    } catch (e) {
      if (e instanceof SelectionError) return e;
    }
    throw new Error("'(' parses");
  })();
  const version = camera.version, rotation = [...camera.rotation];
  for (const [line, position, message] of [
    ["orient", 0, "'orient' needs a selection"],
    ["orient (", 7 + error.position, error.message],
    ["orient resn XYZ", 7, "'resn XYZ' selects no atoms"],
    ["orient  resn XYZ and protein", 8, "'resn XYZ and protein' selects no atoms"],
    ["orient selected", 7, "there is no selection"],
  ] as [string, number, string][]) {
    assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position, message }, line);
  }
  assert.equal(camera.version, version);
  assert.deepEqual(camera.rotation, rotation);
  // No scene shown.
  const empty = fakeHost(null);
  registerOrientCommand(empty.commands, { session: empty.session, camera, occluders: () => new Float32Array(0) });
  assert.deepEqual(empty.commands.dispatch("orient resn UNL", "console"),
    { ok: false, position: 0, message: "no scene is shown" });
});

test("show and hide add a rule on their selection's atoms, with its text", () => {
  const { commands, session, calls, events } = fakeHost();
  assert.deepEqual(commands.dispatch("show  protein ", "console"), { ok: true, text: "show · 4 atoms" });
  assert.deepEqual(commands.dispatch("HIDE resn UNL", "console"), { ok: true, text: "hide · 2 atoms" });
  assert.deepEqual(calls, [
    ["addRule", { kind: "show", value: true }, "protein", [1, 1, 1, 1, 0, 0, 0]],
    ["addRule", { kind: "show", value: false }, "resn UNL", [0, 0, 0, 0, 0, 1, 1]],
  ]);
  assert.deepEqual(events, ["rules", "rules"]);
  assert.deepEqual(session.rules.map((r) => r.text), ["protein", "resn UNL"]);
});

test("show cartoon and hide cartoon add a cartoon rule on SEL, or on all, and answer as the other rules", () => {
  const { commands, session, calls, events } = fakeHost();
  assert.deepEqual(commands.dispatch("hide cartoon, protein", "console"), { ok: true, text: "hide cartoon · 4 atoms" });
  assert.deepEqual(commands.dispatch("Show Cartoon,resn GLY", "console"), { ok: true, text: "show cartoon · 2 atoms" });
  assert.deepEqual(commands.dispatch("hide cartoon", "console"), { ok: true, text: "hide cartoon · 7 atoms" });
  assert.deepEqual(commands.dispatch("show cartoon", "console"), { ok: true, text: "show cartoon · 7 atoms" });
  assert.deepEqual(commands.dispatch("hide cartoon, resn XYZ", "console"), { ok: true, text: "hide cartoon · no atoms" });
  // No drawnAtoms: whether the atoms are hidden is not said.
  assert.deepEqual(calls, [
    ["addRule", { kind: "cartoon", value: false }, "protein", [1, 1, 1, 1, 0, 0, 0]],
    ["addRule", { kind: "cartoon", value: true }, "resn GLY", [0, 0, 1, 1, 0, 0, 0]],
    ["addRule", { kind: "cartoon", value: false }, "all", [1, 1, 1, 1, 1, 1, 1]],
    ["addRule", { kind: "cartoon", value: true }, "all", [1, 1, 1, 1, 1, 1, 1]],
  ]);
  assert.deepEqual(events, ["rules", "rules", "rules", "rules"]);
  assert.deepEqual(session.rules.map((r) => [r.kind, r.value, r.text]),
    [["cartoon", false, "protein"], ["cartoon", true, "resn GLY"], ["cartoon", false, "all"], ["cartoon", true, "all"]]);
  // Without the word cartoon and a comma or the line's end, show and hide are as before.
  assert.deepEqual(commands.dispatch("hide resn UNL", "console"), { ok: true, text: "hide · 2 atoms" });
  assert.deepEqual(session.rules[4].kind, "show");
  assert.equal(commands.dispatch("hide cartoonish", "console")?.ok, false);
  assert.equal(session.rules.length, 5);
});

test("the usages of show and hide name the cartoon form", () => {
  const usages: Record<string, string> = {};
  const registry = { register: (spec: CommandSpec<unknown>) => { usages[spec.name] = spec.usage; } };
  registerSelectionCommands(registry as unknown as Commands, {} as SelectionHost);
  assert.equal(usages.show, "show [cartoon,] SEL · show only SEL");
  assert.equal(usages.hide, "hide [cartoon,] SEL");
  assert.equal(usages.draw, "draw REPRESENTATION, SEL");
});

test("the rules list names cartoon rules 'cartoon on' and 'cartoon off'", () => {
  assert.equal(describeSetting({ kind: "cartoon", value: false }), "cartoon off");
  assert.equal(describeSetting({ kind: "cartoon", value: true }), "cartoon on");
  assert.equal(describeSetting({ kind: "show", value: false }), "hide");
  assert.equal(describeSetting({ kind: "color", value: [240, 150, 44] }), "colour #f0962c");
});

test("color and draw add a rule with their value; a host that tells nothing drawn adds nothing to the answer", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("color orange, resn UNL", "console"), { ok: true, text: "colour 240,150,44 · 2 atoms" });
  assert.deepEqual(commands.dispatch("draw Licorice, water", "console"),
    { ok: true, text: "licorice · 1 atoms" });
  assert.deepEqual(calls, [
    ["addRule", { kind: "color", value: [240, 150, 44] }, "resn UNL", [0, 0, 0, 0, 0, 1, 1]],
    ["addRule", { kind: "representation", value: "licorice" }, "water", [0, 0, 0, 0, 1, 0, 0]],
  ]);
});

test("a rule's command that matches no atom adds no rule and says so", () => {
  const { commands, session, calls, events } = fakeHost();
  assert.deepEqual(commands.dispatch("hide resn XYZ", "console"), { ok: true, text: "hide · no atoms" });
  assert.equal(calls.length, 0);
  assert.deepEqual(events, []);
  assert.deepEqual(session.rules, []);
});

test("select sets the session's selection, with its text and counts", () => {
  const { commands, session, calls, events } = fakeHost();
  assert.deepEqual(commands.dispatch("  select   protein or water ", "console"),
    { ok: true, text: "select · 5 atoms · 3 residues" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, ["selection"]);
  const s = session.selection;
  assert.ok(s);
  assert.equal(s.scene, session.installed);
  assert.equal(s.text, "protein or water");
  assert.deepEqual(Array.from(s.mask), Array.from(selectAtoms(session.installed!, "protein or water")));
  assert.equal(s.atoms, 5);
  assert.equal(s.residues, 3);
});

test("`selected` combines in a selection, with the saved mask; the text saved has it as '(SAVED TEXT)'", () => {
  const { commands, session, calls, events } = fakeHost();
  commands.dispatch("select resn UNL", "console");
  assert.deepEqual(commands.dispatch("select selected or water", "console"),
    { ok: true, text: "select · 3 atoms · 2 residues" });
  assert.equal(session.selection?.text, "(resn UNL) or water");
  assert.deepEqual(Array.from(session.selection!.mask), [0, 0, 0, 0, 1, 1, 1]);
  // Saved text that can be evaluated again later, to the same atoms.
  assert.deepEqual(Array.from(selectAtoms(session.installed!, session.selection!.text)), [0, 0, 0, 0, 1, 1, 1]);
  assert.deepEqual(commands.dispatch("select byres within 2.5 of (selected and name O1)", "console"),
    { ok: true, text: "select · 2 atoms · 1 residues" });
  assert.equal(session.selection?.text, "byres within 2.5 of (((resn UNL) or water) and name O1)");
  assert.deepEqual(commands.dispatch("hide not selected", "console"), { ok: true, text: "hide · 5 atoms" });
  assert.deepEqual(commands.dispatch("color orange, selected and elem C", "console"),
    { ok: true, text: "colour 240,150,44 · 1 atoms" });
  assert.deepEqual(calls, [
    ["addRule", { kind: "show", value: false }, "not (byres within 2.5 of (((resn UNL) or water) and name O1))",
      [1, 1, 1, 1, 1, 0, 0]],
    ["addRule", { kind: "color", value: [240, 150, 44] },
      "(byres within 2.5 of (((resn UNL) or water) and name O1)) and elem C", [0, 0, 0, 0, 0, 1, 0]],
  ]);
  assert.deepEqual(session.rules.map((r) => r.text), ["not (byres within 2.5 of (((resn UNL) or water) and name O1))",
    "(byres within 2.5 of (((resn UNL) or water) and name O1)) and elem C"]);
  assert.deepEqual(events, ["selection", "selection", "selection", "rules", "rules"]);
  // A word `selected` as a field's value is a name, not the selection: left as it is.
  assert.deepEqual(commands.dispatch("select resn selected or selected", "console"),
    { ok: true, text: "select · 2 atoms · 1 residues" });
  assert.equal(session.selection?.text, "resn selected or (byres within 2.5 of (((resn UNL) or water) and name O1))");
});

test("`selected` in a selection with no selection is an error at the word, and changes nothing", () => {
  const { commands, session, calls, events } = fakeHost();
  for (const [line, position] of [["hide not selected", 9], ["select selected or water", 7],
    ["select water or (selected)", 17], ["color red, protein and  selected", 24]] as [string, number][]) {
    assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position, message: "there is no selection" }, line);
  }
  // A selection saved on another scene than the installed one is no selection.
  const other = sample();
  session.setSelection({ scene: other, mask: new Uint8Array(7).fill(1), atoms: 7, residues: 4, text: "all" });
  events.length = 0;
  assert.deepEqual(commands.dispatch("hide not selected", "console"),
    { ok: false, position: 9, message: "there is no selection" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
  assert.deepEqual(session.rules, []);
  // With no scene shown: the same error at the word; a line without `selected` keeps 'no scene is shown' at 0.
  const none = fakeHost(null);
  assert.deepEqual(none.commands.dispatch("hide not selected", "console"),
    { ok: false, position: 9, message: "there is no selection" });
  assert.deepEqual(none.commands.dispatch("hide not water", "console"),
    { ok: false, position: 0, message: "no scene is shown" });
  // `select none` is an empty selection, as before.
  assert.deepEqual(commands.dispatch("select none", "console"), { ok: true, text: "select · 0 atoms · 0 residues" });
  assert.equal(session.selection?.text, "none");
  assert.deepEqual(commands.dispatch("select selected or water", "console"), { ok: true, text: "select · 1 atoms · 1 residues" });
  assert.equal(session.selection?.text, "(none) or water");
});

test("zoom frames its selection's atoms, or the atoms drawn, and never an empty mask", () => {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch("zoom resn UNL", "console"), { ok: true, text: "zoom · 2 atoms" });
  assert.deepEqual(commands.dispatch("zoom", "console"), { ok: true, text: "zoom · 6 atoms" });
  assert.deepEqual(commands.dispatch("zoom resn XYZ", "console"), { ok: true, text: "zoom · 0 atoms" });
  assert.deepEqual(calls, [
    ["zoomTo", true, [0, 0, 0, 0, 0, 1, 1]],
    ["drawnAtoms", true],
    ["zoomTo", true, [1, 1, 1, 1, 0, 1, 1]],
  ]);
});

test("zoomDrawn frames what zoom alone frames, the atoms drawn, and nothing when none is", () => {
  const { host, calls } = fakeHost();
  assert.equal(zoomDrawn(host), 6);
  assert.deepEqual(calls, [["drawnAtoms", true], ["zoomTo", true, [1, 1, 1, 1, 0, 1, 1]]]);
  calls.length = 0;
  assert.equal(zoomDrawn({ ...host, drawnAtoms: () => new Float32Array(7 * 4) }), 0);
  assert.deepEqual(calls, []);
});

test("remove takes the n-th rule away, if there is one", () => {
  const { commands, session, calls } = fakeHost();
  commands.dispatch("hide water", "console");
  commands.dispatch("show protein", "console");
  calls.length = 0;
  assert.deepEqual(commands.dispatch("remove 3", "console"),
    { ok: false, position: 7, message: "there is no rule 3: 2 rules" });
  assert.deepEqual(commands.dispatch("remove 1", "console"), { ok: true, text: "removed rule 1" });
  assert.deepEqual(session.rules.map((r) => r.text), ["protein"]);
  assert.deepEqual(commands.dispatch("remove  2", "console"),
    { ok: false, position: 8, message: "there is no rule 2: 1 rule" });
  assert.deepEqual(calls, [["removeRule", 0]]);
});

const RESET = { ok: true, text: "reset · rules, base style and clipping plane" };

test("reset drops every rule; with the opening style and no plane, it changes nothing else", () => {
  const { commands, session, calls, events, camera } = fakeHost();
  commands.dispatch("hide water", "console");
  const style = session.style;
  assert.deepEqual(commands.dispatch("reset", "console"), RESET);
  assert.deepEqual(session.rules, []);
  assert.deepEqual(calls.at(-1), ["resetRules"]);
  assert.deepEqual(events, ["rules", "rules"]);
  assert.equal(session.style, style);
  assert.equal(camera.front, null);
});

test("reset puts the base style back to the scene's opening style and removes the plane; the look and the selection stay", () => {
  const { commands, session, calls, events, camera } = fakeHost();
  // The sample has one polymer chain: it opened as cartoon by secondary structure.
  const opening = { ...DEFAULT_STYLE, color: "ss" as const };
  assert.deepEqual(session.style, opening);
  commands.dispatch("hide water", "console");
  commands.dispatch("select resn UNL", "console");
  const selection = session.selection;
  session.setStyle({ ...DEFAULT_STYLE, representation: "licorice", color: "element", showWater: true });
  session.setLook("swift");
  camera.setFront(4.5);
  camera.target = [1, 2, 3];
  calls.length = 0;
  events.length = 0;
  assert.deepEqual(commands.dispatch("reset", "console"), RESET);
  assert.deepEqual(calls, [["resetRules"], ["changeStyle", opening], ["setFront", null]]);
  assert.deepEqual(session.rules, []);
  assert.deepEqual(session.style, opening);
  assert.notEqual(session.style, DEFAULT_STYLE); // the default itself is never given away
  assert.equal(camera.front, null);
  assert.deepEqual(camera.target, [1, 2, 3]);
  assert.equal(session.look, "swift");
  assert.equal(session.selection, selection);
  assert.deepEqual(events, ["rules", "style"]);
  // Again: nothing more to reset but the rules.
  calls.length = 0;
  assert.deepEqual(commands.dispatch("reset", "console"), RESET);
  assert.deepEqual(calls, [["resetRules"]]);
  // The stick thickness alone differing: reset puts it back to 1.
  session.setStyle({ ...opening, thickness: 2 });
  calls.length = 0;
  assert.deepEqual(commands.dispatch("reset", "console"), RESET);
  assert.deepEqual(calls, [["resetRules"], ["changeStyle", opening]]);
  assert.equal(session.style.thickness, 1);
  // The default style (the element scheme) is not this scene's opening style: reset gives the ss scheme back.
  session.setStyle({ ...DEFAULT_STYLE });
  calls.length = 0;
  assert.deepEqual(commands.dispatch("reset", "console"), RESET);
  assert.deepEqual(calls, [["resetRules"], ["changeStyle", opening]]);
});

test("after reset a two-chain structure is cartoon by chain again; its answer as on one chain", () => {
  // The sample with its GLY in chain B: two polymer chains.
  const scene = sample();
  scene.header.names.chains = ["A", "B"];
  scene.residueChains[1] = 1;
  const { commands, session, calls } = fakeHost(scene);
  const opening = { ...DEFAULT_STYLE, color: "chain" as const };
  assert.deepEqual(session.style, opening); // as it opened
  for (const style of [{ ...DEFAULT_STYLE, representation: "spacefill" as const, color: "element" as const },
    { ...DEFAULT_STYLE }, { ...opening, color: "ss" as const }]) {
    session.setStyle(style);
    calls.length = 0;
    assert.deepEqual(commands.dispatch("reset", "console"), RESET);
    assert.deepEqual(calls, [["resetRules"], ["changeStyle", opening]]);
    assert.deepEqual(session.style, opening);
    assert.equal(session.style.representation, "cartoon");
    assert.equal(session.style.color, "chain");
  }
});

test("reset follows the scene shown: another scene installed gives back that one's opening style", () => {
  const { commands, session } = fakeHost();
  const two = sample();
  two.header.names.chains = ["A", "B"];
  two.residueChains[1] = 1;
  session.install(two);
  session.setStyle({ ...DEFAULT_STYLE, representation: "licorice" });
  commands.dispatch("reset", "console");
  assert.deepEqual(session.style, openingStyle(two));
  assert.equal(session.style.color, "chain");
  session.install(sample());
  commands.dispatch("reset", "console");
  assert.equal(session.style.color, "ss");
});

test("the selection commands' parse errors are placed in the line, and change nothing", () => {
  const { commands, session, calls, events } = fakeHost();
  assert.deepEqual(commands.dispatch("hide", "console"), { ok: false, position: 4, message: "'hide' needs a selection" });
  const bad = commands.dispatch("select resn", "console");
  assert.ok(bad && !bad.ok);
  assert.equal(bad.position, 11);
  const unknown = commands.dispatch("draw sticks, all", "console");
  assert.ok(unknown && !unknown.ok);
  assert.equal(unknown.position, 5);
  assert.deepEqual(commands.dispatch("colour red, all", "console"),
    { ok: false, position: 0, message: "unknown command 'colour': `help` lists them" });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
  assert.equal(session.selection, null);
});

test("on a trajectory, a selection or rule using within is fixed at the frame shown, and `selection` says so", () => {
  const { commands, session } = fakeHost();
  let frame = 3;
  session.followFrames(() => frame);
  const run = (line: string) => commands.dispatch(line, "console");
  run("select within 2 of resn UNL");
  assert.equal(session.selection?.frame, 3);
  assert.deepEqual(run("selection"),
    { ok: true, text: "selection · within 2 of resn UNL · 2 atoms · 1 residues · fixed at frame 3" });
  run("hide within 2 of resn UNL");
  assert.equal(session.rules[0].frame, 3);
  // The frames play: frame 5 brings ALA's N (atom 0) from 5 Å to 1.5 Å of the ligand's C1. The selection and the rule
  // stay as chosen.
  frame = 5;
  const positions = session.installed?.positions;
  assert.ok(positions);
  positions.set([0, 3.5, 0], 0);
  assert.deepEqual(run("selection"),
    { ok: true, text: "selection · within 2 of resn UNL · 2 atoms · 1 residues · fixed at frame 3" });
  // `selected` is the selection's very atoms, chosen at frame 3.
  run("color #ff0000, selected");
  assert.equal(session.rules[1].frame, 3);
  run("select selected");
  assert.equal(session.selection?.frame, 3);
  // Hide others: `not selected` is the saved atoms' complement, chosen at frame 3; the same text typed is chosen now,
  // at frame 5, where atom 0 has come within 2 Å.
  run("hide not selected");
  assert.equal(session.rules[2].text, "not (within 2 of resn UNL)");
  assert.equal(session.rules[2].frame, 3);
  assert.deepEqual([...session.rules[2].mask], [1, 1, 1, 1, 1, 0, 0]);
  run("hide not (within 2 of resn UNL)");
  assert.equal(session.rules[3].frame, 5);
  assert.deepEqual([...session.rules[3].mask], [0, 1, 1, 1, 1, 0, 0]);
  // A `within` of its own is chosen now, beside the saved atoms.
  run("hide selected or within 1 of resn UNL");
  assert.equal(session.rules[4].frame, 5);
  run("select (within 2 of resn UNL) and elem C");
  assert.equal(session.selection?.frame, 5);
  // A text without within does not depend on positions.
  run("select index 0-1");
  assert.deepEqual(run("selection"), { ok: true, text: "selection · index 0-1 · 2 atoms · 1 residues" });
  assert.equal(session.selection?.frame, undefined);
  run("show protein");
  assert.equal("frame" in session.rules[5], false);
});

test("a trajectory closed, the selection and rules kept on the structure are no longer fixed", () => {
  const { commands, session } = fakeHost();
  const still = sample();
  session.add({ name: "md", kind: "trajectory",
    scene: { ...still, header: { ...still.header, trajectory: { frames: 10, time: 0 } } } });
  let frame: number | null = 3;
  session.followFrames(() => frame);
  const run = (line: string) => commands.dispatch(line, "console");
  // ALA's two atoms in the structure, and in the trajectory at the same place.
  run("select within 1.5 of index 0");
  assert.deepEqual(run("selection"),
    { ok: true, text: "selection · within 1.5 of index 0 · 4 atoms · 2 residues · fixed at frame 3" });
  run("show selected");
  assert.equal(session.rules[0].frame, 3);
  frame = null;
  session.remove("md");
  assert.deepEqual(run("selection"), { ok: true, text: "selection · within 1.5 of index 0 · 2 atoms · 1 residues" });
  assert.deepEqual([...(session.selection?.mask ?? [])], [1, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(session.rules.map((r) => [r.text, "frame" in r]), [["within 1.5 of index 0", false]]);
  run("show selected");
  assert.deepEqual(session.rules.map((r) => [r.text, "frame" in r]),
    [["within 1.5 of index 0", false], ["within 1.5 of index 0", false]]);
});

test("on a scene without frames, a selection or rule using within is not fixed", () => {
  const { commands, session } = fakeHost();
  commands.dispatch("select within 2 of resn UNL", "console");
  commands.dispatch("hide within 2 of resn UNL", "console");
  assert.deepEqual(commands.dispatch("selection", "console"),
    { ok: true, text: "selection · within 2 of resn UNL · 2 atoms · 1 residues" });
  assert.equal("frame" in (session.selection ?? {}), false);
  assert.equal("frame" in session.rules[0], false);
  session.followFrames(() => null); // a trajectory closed
  commands.dispatch("select within 2 of resn UNL", "console");
  assert.equal(session.selection?.frame, undefined);
});

test("without a scene shown, the commands that need one fail at 0; remove and reset do not need one", () => {
  const { commands, calls } = fakeHost(null);
  for (const line of ["show all", "hide all", "select all", "zoom", "color red, all", "draw spacefill, all"]) {
    assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position: 0, message: "no scene is shown" }, line);
  }
  assert.deepEqual(commands.dispatch("remove 1", "console"),
    { ok: false, position: 7, message: "there is no rule 1: 0 rules" });
  assert.deepEqual(commands.dispatch("reset", "console"), RESET);
  assert.deepEqual(calls, [["resetRules"]]);
});
