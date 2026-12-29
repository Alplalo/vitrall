// The interactions' lines over hidden objects (session/interaction_drawn.ts, through the command): those that end on one
// go with it, and come back with it, the engine asked once.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InteractionSegment } from "../src/core/interaction_lines.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { EngineEvent } from "../src/net/api.ts";
import { Commands } from "../src/session/commands.ts";
import { type Partners, registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { eventsSeen } from "../src/session/interaction_drawn.ts";
import { Session } from "../src/session/session.ts";

/** Two residues of one oxygen each, the first a `name`, the second a water. */
function pair(name: string, y: number): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: 2, bonds: 0, residues: 2,
      bounds: [[0, y, 0], [3, y, 0]], box: null, categories: ["protein", "ligand", "water"],
      names: { atoms: ["O"], residues: [name, "HOH"], chains: ["A"] }, arrays: {} },
    positions: Float32Array.of(0, y, 0, 3, y, 0), elements: Uint8Array.of(8, 8), categories: Uint8Array.of(name === "LIG" ? 1 : 0, 2),
    radii: Float32Array.of(1.5, 1.5), residueIndex: Uint32Array.of(0, 1), bonds: new Uint32Array(0), atomNames: new Uint16Array(2),
    residueNames: Uint16Array.of(0, 1), residueChains: new Uint16Array(2), residueNumbers: Int32Array.of(1, 2),
  };
}

const event = (type: string, a: number, b: number, d: number, agua: number | null = null): EngineEvent => ({ type, sense: "",
  cumple: 1, d, d2: null, ang: null, ang2: null, at_a: a, at_b: b, agua, agua2: null, atoms_a: ["O"], atoms_b: ["O"], ra: a, rb: b });
/** The ligand (atom 0) to the serine of the other object (2), to its own water (1), and to it through the other's (3). */
const EVENTS = [event("hbond", 0, 2, 2.9), event("hbond", 0, 1, 3), event("water_bridge", 0, 1, 3, 3)];

/** The command over the ligand's object, `lig`, and another, `rec`, its lines drawn and what was asked recorded. */
async function setUp(hidden = false) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
  session.install(pair("LIG", 0));
  session.rename(session.objects[0].name, "lig");
  session.add({ name: "rec", kind: "structure", scene: pair("SER", 3) });
  const drawn: (InteractionSegment[] | null)[] = [], asked: unknown[] = [];
  let partners: Partners | null = null;
  const lines = registerInteractionCommands(commands, { session, draw: (segments) => { drawn.push(segments); },
    partners: (given) => { partners = given; },
    ask: (payload) => {
      asked.push(payload);
      return Promise.resolve({ events: EVENTS });
    } });
  if (hidden) session.setVisible("rec", false);
  const answer = commands.dispatch("interactions resn LIG", "console");
  assert.ok(answer?.ok && answer.later);
  await answer.later;
  return { session, lines, drawn, asked, partners: () => partners!.mask };
}

test("an object hidden takes the lines that end on its residues or its waters, and their numbers; shown, they come back", async () => {
  const { session, lines, drawn, asked } = await setUp();
  const [whole] = drawn, labels = lines.distances;
  assert.deepEqual([whole!.length, labels.length], [4, 4]);
  session.setVisible("rec", false);
  assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 0, 0], b: [3, 0, 0] }]);
  assert.deepEqual(lines.distances, [{ anchor: [0, 1], text: "3.0 Å" }]);
  assert.equal(session.interactions?.events.length, 3, "all of them listed still");
  session.setVisible("rec", true);
  assert.deepEqual(drawn.at(-1), whole);
  assert.deepEqual(lines.distances, labels);
  assert.deepEqual([asked.length, drawn.length], [1, 3]);
  // Every one names the ligand.
  session.setVisible("lig", false);
  assert.deepEqual([drawn.at(-1), lines.distances], [[], []]);
});

test("a result that comes while an object is hidden draws the others' lines alone, the rest as it is shown", async () => {
  const { session, lines, drawn, asked } = await setUp(true);
  assert.deepEqual([drawn.at(-1)!.length, lines.distances.length], [1, 1]);
  session.setVisible("rec", true);
  assert.deepEqual([drawn.at(-1)!.length, lines.distances.length, asked.length], [4, 4, 1]);
});

test("an object renamed, one hidden or not, or shown again as it was, draws nothing again", async () => {
  const { session, lines, drawn } = await setUp();
  const labels = lines.distances;
  session.rename("rec", "receptor");
  session.setVisible("lig", true);
  assert.deepEqual([drawn.length, lines.distances === labels], [1, true]);
  session.setVisible("receptor", false);
  session.rename("lig", "ligand");
  assert.equal(drawn.length, 2);
});

test("the partners of an object hidden are not drawn, those of the others are", async () => {
  const { session, partners } = await setUp();
  const seen = () => {
    const { atoms } = build(session.installed!, session.style, session.drawRules, partners());
    return [0, 1, 2, 3].filter((i) => atoms[i * 4 + 3] > 0);
  };
  assert.deepEqual(seen(), [0, 1, 2, 3]);
  session.setVisible("rec", false);
  assert.deepEqual(seen(), [0, 1]);
});

test("what is kept of the lines is drawn again as it was, and follows the objects after", async () => {
  const { session, lines, drawn } = await setUp();
  session.setVisible("rec", false);
  const back = lines.keep(), was = drawn.at(-1);
  lines.remove();
  assert.equal(drawn.at(-1), null);
  back();
  assert.deepEqual([drawn.at(-1), lines.distances.length], [was, 1]);
  session.setVisible("rec", true);
  assert.deepEqual([drawn.at(-1)!.length, lines.distances.length], [4, 4]);
});

test("eventsSeen: those that name no residue, nor bridging water, with a hidden atom; all without any", () => {
  const found = { scene: { ...pair("LIG", 0), residueIndex: Uint32Array.of(0, 1, 2, 3),
    header: { ...pair("LIG", 0).header, atoms: 4, residues: 4 } }, events: EVENTS };
  assert.equal(eventsSeen(found, null), EVENTS);
  assert.deepEqual(eventsSeen(found, Uint8Array.of(0, 0, 0, 1)), EVENTS.slice(0, 2));
  assert.deepEqual(eventsSeen(found, Uint8Array.of(0, 0, 1, 0)), EVENTS.slice(1));
  const two = { ...EVENTS[1], agua2: 2 };
  assert.deepEqual(eventsSeen({ ...found, events: [two] }, Uint8Array.of(0, 0, 1, 0)), []);
});
