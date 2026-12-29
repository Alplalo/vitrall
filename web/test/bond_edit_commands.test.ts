import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { registerBondEditCommands } from "../src/session/bond_edit_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { Session } from "../src/session/session.ts";

/** A hydrogen between a nitrogen and a carbon, and a second carbon, in a line. */
function transit(): Scene {
  const names = ["N1", "H2", "C3", "C4"];
  return {
    header: { format: "vitrall-scene", version: 2, title: "transit", atoms: 4, bonds: 0, residues: 1,
      bounds: [[0, 0, 0], [5, 0, 0]], box: null, categories: ["other"],
      names: { atoms: names, residues: ["MOL"], chains: [""] }, arrays: {} },
    positions: new Float32Array([-1.22, 0, 0, 0, 0, 0, 1.36, 0, 0, 2.88, 0, 0]),
    elements: Uint8Array.of(7, 1, 6, 6), categories: new Uint8Array(4), radii: new Float32Array(4).fill(1.5),
    residueIndex: new Uint32Array(4), bonds: new Uint32Array(0), atomNames: Uint16Array.of(0, 1, 2, 3),
    residueNames: new Uint16Array(1), residueChains: new Uint16Array(1), residueNumbers: Int32Array.of(1),
  };
}

/** The commands on that scene, a calculation's or not; `changes` has what the view is told. */
function view(calculation = true) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), scene = transit();
  session.install(scene);
  const commands = new Commands(), changes: unknown[] = [];
  registerBondEditCommands(commands, { session,
    bonds: calculation ? { drawn: 1, partial: 2, byHand: 0, pairs: null, elements: [7, 1, 6, 6] } : null,
    change: (...change) => { changes.push(change); } });
  const these = (atoms: number[]) => ({ scene, text: "these", atoms: atoms.length, residues: 1,
    mask: Uint8Array.from({ length: 4 }, (_, i) => (atoms.includes(i) ? 1 : 0)) });
  return { scene, changes, select: (...atoms: number[]) => session.setSelection(these(atoms)),
    define: (name: string, ...atoms: number[]) => session.defineSet(name, these(atoms)),
    say: (line: string) => commands.dispatch(line, "console") };
}

const answer = (text: string) => ({ ok: true, text });
const error = (message: string, position: number) => ({ ok: false, position, message });

test("each form says its word of the two atoms, and answers their names in the order given and their distance", () => {
  const { say, changes } = view();
  assert.deepEqual(say("bond index 0, index 1"), answer("bond · N1-H2 1.22 Å"));
  assert.deepEqual(say("bond index 3, index 2"), answer("bond · C4-C3 1.52 Å"));
  assert.deepEqual(say(" BOND Partial index 0,elem H "), answer("bond · N1-H2 1.22 Å · partial"));
  assert.deepEqual(say("unbond index 2, index 3"), answer("unbond · C3-C4 1.52 Å"));
  assert.deepEqual(changes, [[0, 1, "whole"], [3, 2, "whole"], [0, 1, "partial"], [2, 3, "none"]]);
});

test("one selection alone selects both, in the scene's order", () => {
  const { say, changes, select } = view();
  assert.deepEqual(say("bond elem C"), answer("bond · C3-C4 1.52 Å"));
  select(2, 1);
  assert.deepEqual(say("bond selected"), answer("bond · H2-C3 1.36 Å"));
  assert.deepEqual(say("bond partial selected"), answer("bond · H2-C3 1.36 Å · partial"));
  assert.deepEqual(say("unbond selected"), answer("unbond · H2-C3 1.36 Å"));
  assert.deepEqual(changes, [[2, 3, "whole"], [1, 2, "whole"], [1, 2, "partial"], [1, 2, "none"]]);
});

test("a set named 'partial' is a selection where no other follows it", () => {
  const { say, changes, define } = view();
  define("partial", 0);
  for (const line of ["bond partial, index 1", "bond partial , index 1", "bond partial and elem N, index 1",
    "bond partial or partial , index 1"]) assert.deepEqual(say(line), answer("bond · N1-H2 1.22 Å"), line);
  for (const line of ["bond partial partial, index 1", "bond partial partial , index 1"]) {
    assert.deepEqual(say(line), answer("bond · N1-H2 1.22 Å · partial"), line);
  }
  assert.deepEqual(changes.map((change) => (change as unknown[])[2]),
    ["whole", "whole", "whole", "whole", "partial", "partial"]);
});

test("the distance is that of the positions shown", () => {
  const { say, scene } = view();
  scene.positions[0] = -2;
  assert.deepEqual(say("bond index 0, index 1"), answer("bond · N1-H2 2.00 Å"));
});

test("a line it cannot take is refused at its place, and changes nothing", () => {
  const { say, changes, select } = view();
  const takes = "a bond takes two atoms: S1, S2, or one selection of two";
  select(0, 1, 2);
  for (const [line, message, position] of [
    ["bond", takes, 4], ["bond partial", takes, 12], ["unbond ", takes, 7], ["bond index 0,", takes, 13],
    ["bond , index 1", takes, 5], ["bond index 0, index 1, index 2", takes, 23],
    ["bond elem C, elem N", "'elem C' selects 2 atoms, not 1", 5],
    ["bond index 0, elem C", "'elem C' selects 2 atoms, not 1", 14],
    ["bond elem H", "'elem H' selects 1 atom, not 2", 5], ["bond selected", "'selected' selects 3 atoms, not 2", 5],
    ["bond partial elem O, elem N", "'elem O' selects 0 atoms, not 1", 13],
    ["unbond index 0, index 0", "an atom has no bond to itself", 16],
  ] as const) assert.deepEqual(say(line), error(message, position), line);
  const unread = say("bond index 0, elme C"); // the selection language's own error, placed in the line
  assert.ok(unread && !unread.ok && unread.position >= 14);
  assert.deepEqual(changes, []);
});

test("without an orbital scene every line is refused", () => {
  const { say, changes } = view(false);
  for (const line of ["bond index 0, index 1", "bond partial index 0, index 1", "unbond elem C"]) {
    assert.deepEqual(say(line), error("no orbital is shown", 0), line);
  }
  assert.deepEqual(changes, []);
});
