// `help keys` and `help selections` (session/help_topics.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSelection, SELECTION_WORDS } from "../src/core/select.ts";
import { type Action, defaultActions } from "../src/session/actions.ts";
import { Commands, registerHelpCommand } from "../src/session/commands.ts";
import { helpTopics, keysHelp, SELECTION_FORMS, selectionsHelp } from "../src/session/help_topics.ts";

test("help keys says the mouse, and each key with what the actions that have it do", () => {
  const actions: Action[] = [
    { id: "run.play", title: "Play", line: "play", group: "Playback", key: "space" },
    { id: "zoom.all", title: "Zoom to all atoms", line: "zoom all", group: "View" },
    { id: "run.pause", title: "Pause", line: "pause", group: "Playback", key: "space" },
  ];
  const lines = keysHelp(actions).split("\n");
  assert.match(lines[0], /^left drag +turns$/);
  assert.ok(lines.some((line) => /^space +Play \/ Pause$/.test(line)), lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("Zoom to all")));
  assert.ok(lines.some((line) => /^Escape /.test(line)));
  assert.equal(lines.filter((line) => /^⌘ +On a Mac, does what Ctrl does$/.test(line)).length, 1);
  // The catalogue's own: every key, and none that does nothing.
  const catalogue = defaultActions({ looks: [], skins: [] }), said = keysHelp(catalogue);
  for (const { key, title } of catalogue) if (key !== undefined) assert.ok(said.includes(key) && said.includes(title), key);
  assert.ok(!said.includes("\\"));
});

test("help selections has an example of each form, and every example is a selection", () => {
  const said = selectionsHelp();
  assert.match(said, /^A selection goes in the field at the top of the right panel, or after a command: /);
  for (const [example] of SELECTION_FORMS) {
    assert.doesNotThrow(() => parseSelection(example), example);
    assert.ok(said.includes(example));
  }
  for (const widens of ["byres", "bychain", "bymol", "byobject"]) {
    assert.ok(SELECTION_FORMS.some(([example]) => example.startsWith(`${widens} `)), widens);
  }
  const words = new Set(said.match(/[a-z]+/g));
  assert.deepEqual(SELECTION_WORDS.filter((word) => !words.has(word)), []);
});

test("help NAME answers a topic, in any case; help, a command's name and an unknown one are as they were", () => {
  const commands = new Commands();
  registerHelpCommand(commands, helpTopics(() => []));
  const run = (line: string) => commands.dispatch(line, "console");
  assert.deepEqual(run("help selections"), { ok: true, text: selectionsHelp() });
  assert.deepEqual(run("help KEYS "), { ok: true, text: keysHelp([]) });
  assert.deepEqual(run("help"), { ok: true, text: "help [NAME]" });
  const own = run("help help");
  assert.ok(own?.ok && own.text.startsWith("help [NAME]\n"));
  assert.deepEqual(run("help toString"), { ok: false, position: 5, message: "unknown command 'toString'" });
});
