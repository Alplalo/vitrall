// What a session holds of a calculation (session_commands.ts's `calculation` lines): its metals' switch, the words on its
// bonds and its lobes' look, written by their modules, saved and read again through the commands themselves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type BondEdits, bondLines, heldEdits, NO_EDITS, withWord } from "../src/core/bond_edits.ts";
import { LOBE_LOOK, type LobeLook } from "../src/core/lobes.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { registerBondCommands } from "../src/session/bond_commands.ts";
import { registerBondEditCommands } from "../src/session/bond_edit_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { registerLobeCommands } from "../src/session/lobe_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands } from "../src/session/session_commands.ts";

/** Two carbons joined, two irons side by side. */
const ATOMS = { bonds: [0, 1], metal_metal: [2, 3] };

function sceneOf(): Scene {
  const names = ["C1", "C2", "Fe3", "Fe4"];
  return {
    header: { format: "vitrall-scene", version: 2, title: "irons", atoms: 4, bonds: 1, residues: 1,
      bounds: [[0, 0, 0], [6, 0, 0]], box: null, categories: ["other"],
      names: { atoms: names, residues: ["MOL"], chains: [""] }, arrays: {} },
    positions: new Float32Array([0, 0, 0, 1.5, 0, 0, 3.5, 0, 0, 6, 0, 0]),
    elements: Uint8Array.of(6, 6, 26, 26), categories: new Uint8Array(4), radii: new Float32Array(4).fill(1.5),
    residueIndex: new Uint32Array(4), bonds: Uint32Array.of(0, 1), atomNames: Uint16Array.of(0, 1, 2, 3),
    residueNames: new Uint16Array(1), residueChains: new Uint16Array(1), residueNumbers: Int32Array.of(1),
  };
}

/** A view of that scene, a calculation's or a structure's, with the session's commands and those of the calculation. */
function view(calculation: boolean) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
  session.install(sceneOf(), [], [{ name: "irons", kind: calculation ? "orbital" : "structure", scene: sceneOf(),
    origin: { kind: "entry", entry: "irons" } }]);
  const held = { metalMetal: false, edits: NO_EDITS as BondEdits, look: LOBE_LOOK as LobeLook };
  const bonds = calculation ? { drawn: 1, partial: 0, byHand: 0, pairs: null, elements: [6, 6, 26, 26] } : null;
  const choose = (on: boolean) => {
    held.edits = heldEdits([ATOMS], on, held.edits);
    held.metalMetal = on;
  };
  registerBondCommands(commands, { bonds, get metalMetal() { return held.metalMetal; }, choose,
    reset: () => { held.edits = NO_EDITS; } });
  registerBondEditCommands(commands, { session, bonds,
    change: (i, j, word) => { held.edits = withWord([ATOMS], held.metalMetal, held.edits, i, j, word); } });
  const lobes = registerLobeCommands(commands, { shown: () => calculation, installed: () => calculation,
    get look() { return held.look; },
    choose: (look) => { held.look = look; } });
  commands.register({ name: "open", usage: "open", summary: "open", parse: () => null, run: () => "open" });
  for (const name of ["style", "scheme", "thickness", "water", "ions", "hydrogens", "look", "interactions"]) {
    commands.register({ name, usage: name, summary: name, parse: () => null, run: () => name });
  }
  const files = new Map<string, string>(), none = () => [];
  const start = () => {
    lobes.reset();
    choose(false);
  };
  registerSessionCommands(commands, { session, docking: () => null, scenes: () => ["irons"],
    lines: { calculation: () => [...(calculation ? bondLines(held.metalMetal, held.edits) : []), ...lobes.sessionLines()],
      interactions: () => ["interactions all"], surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: none },
    dispatch: (line, _turn, scene) => {
      if (scene) held.edits = NO_EDITS; // opened afresh
      scene?.left?.();
      return { result: commands.dispatch(line, "console"), load: null };
    },
    baseline: start, save: async (name, text) => {
      files.set(name, text);
      return { saved: name };
    },
    read: async (name) => files.get(name) ?? null, list: async () => [...files.keys()] });
  const say = async (line: string) => {
    const answer = commands.dispatch(line, "console");
    assert.ok(answer?.ok, `${line}: ${JSON.stringify(answer)}`);
    const later = await answer.later;
    assert.ok(!later || later.ok, `${line}: ${JSON.stringify(later)}`);
  };
  /** The lines saved after the look's and before the interactions'. */
  const own = (name: string) => {
    const lines = files.get(name)!.split("\n");
    return lines.slice(lines.indexOf("look studio") + 1, lines.indexOf("interactions all"));
  };
  return { held, files, say, own };
}

test("with a calculation, its bonds and lobes are saved between the look and the interactions, and read again", async () => {
  const { held, say, own } = view(true);
  await say("session save plain");
  assert.deepEqual(own("plain"), []); // as it opens
  for (const line of ["bonds metal-metal on", "unbond index 2, index 3", "bond partial index 1, index 0",
    "bond index 1, index 2", "lobes color empty purple teal", "lobes opacity 65", "lobes label on"]) await say(line);
  await say("session save s1");
  assert.deepEqual(own("s1"), ["bonds metal-metal on", "unbond index 2, index 3", "bond partial index 0, index 1",
    "bond index 1, index 2", "lobes color empty #8a5cd6 #3fa7a0", "lobes opacity 65", "lobes label on"]);
  const saved = { ...held };
  // One that says nothing of them, as those saved before, opens as the view starts.
  await say("session open plain");
  assert.deepEqual(held, { metalMetal: false, edits: NO_EDITS, look: LOBE_LOOK });
  await say("session open s1");
  assert.deepEqual(held, saved);
  await say("session save again");
  assert.deepEqual(own("again"), own("s1"));
});

test("without a calculation, none of them is saved, whatever the look the view holds", async () => {
  const { held, say, own } = view(false);
  held.look = { ...LOBE_LOOK, opacity: 0.4 };
  held.metalMetal = true;
  await say("session save s1");
  assert.deepEqual(own("s1"), []);
});
