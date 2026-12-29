// The bonds of a structure's metals to other residues (core/coordination.ts): drawn after the bonds, carried by the scenes
// made of others, and seen by nothing that reads the bonds. And which pairs are drawn as rods of glass.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinationOf, glassOf, sticksOf } from "../src/core/coordination.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import type { InteractionsPayload } from "../src/net/api.ts";
import { Commands } from "../src/session/commands.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: LIG 1 (C1, O1), 2: ZN 2, an ion, 3-4: LIG 3 (C1, O1), 5: HOH 4; the zinc held by both ligands and the water. */
function site(coordination: boolean): Scene {
  const at = [[-3.4, 0, 0], [-2, 0, 0], [0, 0, 0], [3.4, 0, 0], [2, 0, 0], [0, 2.1, 0]];
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "site", atoms: 6, bonds: 2, residues: 4,
      bounds: [[-3.4, 0, 0], [3.4, 2.1, 0]], box: null, categories: CATEGORIES,
      names: { atoms: ["C1", "O1", "ZN", "O"], residues: ["LIG", "ZN", "HOH"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(at.flat()),
    elements: new Uint8Array([6, 8, 30, 6, 8, 8]),
    categories: new Uint8Array(["ligand", "ligand", "ion", "ligand", "ligand", "water"].map((c) => CATEGORIES.indexOf(c))),
    radii: new Float32Array(6).fill(1.5),
    residueIndex: new Uint32Array([0, 0, 1, 2, 2, 3]),
    bonds: new Uint32Array([0, 1, 3, 4]),
    ...(coordination ? { coordination: new Uint32Array([1, 2, 2, 4, 2, 5]) } : {}),
    atomNames: new Uint16Array([0, 1, 2, 0, 1, 3]),
    residueNames: new Uint16Array([0, 1, 0, 2]),
    residueChains: new Uint16Array(4),
    residueNumbers: new Int32Array([1, 2, 3, 4]),
  };
}

test("sticksOf: the bonds' own array without coordination, else the bonds and then the coordination", () => {
  const without = site(false), scene = site(true);
  assert.equal(sticksOf(without), without.bonds);
  const none = { bonds: without.bonds, coordination: new Uint32Array(0) };
  assert.equal(sticksOf(none), none.bonds);
  assert.deepEqual(Array.from(sticksOf(scene)), [0, 1, 3, 4, 1, 2, 2, 4, 2, 5]);
  assert.deepEqual(Array.from(scene.bonds), [0, 1, 3, 4]);
});

test("sticksOf gives the same array while both are the same, and another once either is another", () => {
  const scene = site(true), first = sticksOf(scene);
  assert.equal(sticksOf(scene), first);
  assert.equal(sticksOf({ ...scene }), first); // a copy of the scene, of the same arrays
  const bonds = new Uint32Array([0, 1]);
  const other = sticksOf({ ...scene, bonds });
  assert.deepEqual(Array.from(other), [0, 1, 1, 2, 2, 4, 2, 5]);
  assert.equal(sticksOf(scene), first); // asked in turns, each its own
  assert.equal(sticksOf({ ...scene, bonds }), other);
  assert.notEqual(sticksOf({ ...scene, coordination: scene.coordination!.slice() }), first);
});

test("glassOf: the pairs with a metal at either end, or both, of the bonds and of the coordination; null without any", () => {
  const scene = site(true), glass = glassOf(scene);
  assert.deepEqual(glass, Uint8Array.of(0, 0, 1, 1, 1));
  assert.equal(glassOf(site(false)), null); // its zinc is bonded to nothing
  assert.equal(glassOf({ ...scene, bonds: new Uint32Array(0), coordination: undefined }), null);
  // Within a residue: a haem's iron (26) to its nitrogens, two irons, a carbon and its nitrogen.
  const elements = Uint8Array.of(7, 26, 7, 26, 6);
  assert.deepEqual(glassOf({ elements, bonds: Uint32Array.of(0, 1, 1, 2, 1, 3, 2, 4) }), Uint8Array.of(1, 1, 1, 0));
  // Made once for the same arrays, whatever the scene; another once any is another.
  assert.equal(glassOf({ ...scene }), glass);
  assert.deepEqual(glassOf({ ...scene, elements: Uint8Array.of(6, 8, 6, 6, 8, 8) }), null);
  assert.deepEqual(glassOf({ ...scene, bonds: Uint32Array.of(0, 1) }), Uint8Array.of(0, 1, 1, 1));
  assert.equal(glassOf(scene), glass);
});

test("coordinationOf: each part's pairs where its atoms go, one with an atom left out dropped", () => {
  const a = { coordination: new Uint32Array([0, 1, 1, 2]) }, b = { coordination: new Uint32Array([0, 3]) };
  assert.deepEqual(coordinationOf([a, {}, b], (k, i) => 10 * k + i),
    { coordination: new Uint32Array([0, 1, 1, 2, 20, 23]) });
  assert.deepEqual(coordinationOf([a], (_, i) => [-1, 0, 1][i]), { coordination: new Uint32Array([0, 1]) });
  // None: no field at all.
  assert.deepEqual(coordinationOf([a], () => -1), {});
  assert.deepEqual(coordinationOf([{}, {}], (_, i) => i), {});
});

test("bymol does not see them: the metal and what holds it stay molecules apart", () => {
  const scene = site(true);
  const picks = (text: string) => Array.from(selectAtoms(scene, text)).flatMap((v, i) => (v ? [i] : []));
  assert.deepEqual(picks("bymol index 0"), [0, 1]);
  assert.deepEqual(picks("bymol resn ZN"), [2]);
  assert.deepEqual(picks("bymol resn HOH"), [5]);
});

test("under cartoon the ion is a ball, as without them: what build gives is the same", () => {
  const style = { ...DEFAULT_STYLE, representation: "cartoon" as const, showIons: true, showWater: true };
  const built = build(site(true), style);
  assert.deepEqual(built, build(site(false), style));
  assert.ok(Math.abs(built.atoms[2 * 4 + 3] - 0.28 * 1.5) < 1e-6);
});

test("the system sent to the interactions engine is the one sent without them", async () => {
  const sent = async (scene: Scene): Promise<InteractionsPayload> => {
    const asked: InteractionsPayload[] = [];
    const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
    session.install(scene);
    registerInteractionCommands(commands, { session, ask: (payload) => {
      asked.push(payload);
      return Promise.resolve({ events: [] });
    } });
    const result = commands.dispatch("interactions resi 1", "console");
    assert.ok(result?.ok && result.later);
    await result.later;
    return asked[0];
  };
  const payload = await sent(site(true));
  assert.deepEqual(payload, await sent(site(false)));
  assert.equal(payload.atoms.length, 6);
  assert.deepEqual(payload.bonds, [[0, 1], [3, 4]]);
});
