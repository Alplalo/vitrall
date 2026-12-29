import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { contactsText, distancesText, metalPairs } from "../src/core/metal_pairs.ts";

/** Atoms on the x axis, at these places. */
const row = (elements: number[], x: number[], metal_metal?: number[]) =>
  ({ elements, positions: x.flatMap((at) => [at, 0, 0]), ...(metal_metal ? { metal_metal } : {}) });

test("pairs of the same two elements are named by them, in alphabetical order", () => {
  const iron = metalPairs(row([26, 16, 26, 26], [0, 1, 2.68, 5.56], [0, 2, 2, 3]))!;
  assert.deepEqual([iron.count, iron.of], [2, "Fe-Fe"]);
  assert.ok(Math.abs(iron.shortest - 2.68) < 1e-9 && Math.abs(iron.longest - 2.88) < 1e-9);
  // Whatever the order of the atoms in each pair.
  assert.equal(metalPairs(row([42, 26, 42], [0, 2.7, 5.4], [0, 1, 1, 2]))!.of, "Fe-Mo");
});

test("pairs of different elements are metal-metal", () => {
  assert.equal(metalPairs(row([26, 42, 26], [0, 2.7, 5.4], [0, 1, 0, 2]))!.of, "metal-metal");
});

test("no pairs, or none named: nothing to tell", () => {
  assert.equal(metalPairs(row([26, 16], [0, 2.2])), null);
  assert.equal(metalPairs(row([26, 16], [0, 2.2], [])), null);
});

test("a distance is measured in the three axes", () => {
  assert.equal(metalPairs({ elements: [26, 26], positions: [1, 1, 1, 2, 3, 3], metal_metal: [0, 1] })!.shortest, 3);
});

test("the texts: one contact or several, one distance when both read the same", () => {
  const pairs = { count: 6, of: "Fe-Fe", shortest: 2.6789, longest: 2.881 };
  assert.deepEqual([contactsText(pairs), distancesText(pairs)], ["6 Fe-Fe contacts", "2.68-2.88 Å"]);
  const one = { count: 1, of: "Fe-Fe", shortest: 2.7, longest: 2.7 };
  assert.deepEqual([contactsText(one), distancesText(one)], ["1 Fe-Fe contact", "2.70 Å"]);
  assert.equal(distancesText({ ...pairs, shortest: 2.699, longest: 2.7012 }), "2.70 Å");
});

test("the sticks' shader draws the longest pair the rule of distance can give: two caesiums", () => {
  const shader = readFileSync(new URL("../src/gpu/shaders/cylinders.wgsl", import.meta.url), "utf8");
  const longest = Number(/^const LONGEST_BOND = ([\d.]+);/m.exec(shader)?.[1]);
  const caesiums = 1.15 * (2.44 + 2.44); // Å: the rule's factor, and the largest covalent radius (elements.py) twice
  assert.ok(longest > caesiums, `${longest} Å against ${caesiums} Å`);
});
