// What `objects` says of what the objects' files have and is not shown: other models, atoms at other locations.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Commands } from "../src/session/commands.ts";
import { type ObjectsHost, registerObjectCommands } from "../src/session/object_commands.ts";
import type { Origin } from "../src/session/origin.ts";

type Header = ObjectsHost["objects"][number]["scene"]["header"];

/** What `objects` answers with these open, a trajectory at frame 3 of 5 and a docking at pose 2 of 9. */
function said(...open: { name: string; kind?: string; header: Header; visible?: boolean; origin?: Origin }[]): string {
  const commands = new Commands(), none = () => undefined;
  registerObjectCommands(commands, { scenes: [], add: none, close: none, rename: none, setVisible: none,
    objects: open.map(({ name, kind = "structure", header, visible = true, origin }, k) => ({ id: k + 1, name, kind, visible,
      scene: { header }, origin: origin ?? { kind: "entry", entry: name } })),
    frame: () => ({ shown: 2, frames: 5 }), pose: () => ({ shown: 1, count: 9 }) });
  const answer = commands.dispatch("objects", "console");
  return answer?.ok ? answer.text ?? "" : assert.fail(answer?.message);
}

test("after the atoms, those at other locations and the model shown, each where the file has them", () => {
  assert.equal(said({ name: "lyso", header: { atoms: 2203, elsewhere: 697 } }, { name: "cage", header: { atoms: 304, models: 38 } },
    { name: "mio", header: { atoms: 1701 } }),
  "lyso (structure, 2203 atoms, 697 more at other locations), cage (structure, 304 atoms, model 1 / 38), mio (structure, 1701 atoms)");
  assert.equal(said({ name: "both", header: { atoms: 10, elsewhere: 2, models: 3 }, visible: false }),
    "both (structure, 10 atoms, 2 more at other locations, model 1 / 3, hidden)");
});

test("the atoms that cannot be read, and the line of the first, between those at other locations and the model", () => {
  assert.equal(said({ name: "stars", header: { atoms: 301, unread: [1, 6] } }), "stars (structure, 301 atoms, 1 not read, the first at line 6)");
  assert.equal(said({ name: "all", header: { atoms: 10, elsewhere: 2, unread: [12, 34567], models: 3 }, visible: false }),
    "all (structure, 10 atoms, 2 more at other locations, 12 not read, the first at line 34567, model 1 / 3, hidden)");
  const origin: Origin = { kind: "copy", made: { text: "chain A", before: [], context: [] } };
  assert.equal(said({ name: "part", header: { atoms: 5, unread: [1, 6] }, origin }), "part (structure, 5 atoms)");
});

test("before the pose of a docking, whose receptor's file has them", () => {
  assert.equal(said({ name: "dock", kind: "poses", header: { atoms: 1701, elsewhere: 12 } }),
    "dock (poses, 1701 atoms, 12 more at other locations, pose 2 / 9)");
});

test("not of a copy, whose header is that of the scene it was copied from", () => {
  const origin: Origin = { kind: "copy", made: { text: "chain A", before: [], context: [] } };
  assert.equal(said({ name: "part", header: { atoms: 5, elsewhere: 697, models: 38 }, origin }), "part (structure, 5 atoms)");
});
