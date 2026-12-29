import assert from "node:assert/strict";
import { test } from "node:test";
import { apart, arrowsOf, countText, energyText, heldText, levelColumns, type LevelOrbital, orbitalText }
  from "../src/core/levels.ts";

const orbital = (label: string, occupation: number, energy = 0): LevelOrbital => ({ label, occupation, energy });

test("an orbital without a spin of its own holds none, an alpha or one of each", () => {
  assert.deepEqual([0, 1, 2].map((n) => arrowsOf(orbital("HOMO", n))), ["", "↑", "↑↓"]);
});

test("an alpha or a beta orbital holds none or one of its spin", () => {
  assert.deepEqual([0, 1].map((n) => arrowsOf(orbital("alpha-HOMO-1", n))), ["", "↑"]);
  assert.deepEqual([0, 1].map((n) => arrowsOf(orbital("beta-LUMO+2", n))), ["", "↓"]);
});

test("within 0.001 of a whole number an occupation is that number", () => {
  assert.deepEqual([0.001, 0.999, 1.001, 1.999].map((n) => arrowsOf(orbital("HOMO", n))), ["", "↑", "↑", "↑↓"]);
  assert.equal(arrowsOf(orbital("beta-HOMO", 0.9995)), "↓");
});

test("any other occupation is given as it is, never as arrows", () => {
  for (const n of [0.0011, 0.63, 0.998, 1.37, 1.96, -1, -0.0005, 2.0005, 3]) assert.equal(arrowsOf(orbital("HOMO", n)), n);
  for (const n of [0.5, 1.0005, 2]) assert.equal(arrowsOf(orbital("alpha-HOMO", n)), n);
  assert.deepEqual([1.37, 0.04, -0.0005].map((n) => heldText(orbital("HOMO", n))), ["1.37 e", "0.04 e", "0.00 e"]);
});

test("an orbital is named with its electrons, an empty one by its name alone", () => {
  assert.deepEqual([orbital("HOMO", 2), orbital("alpha-HOMO", 1), orbital("beta-HOMO", 1), orbital("LUMO", 0),
    orbital("HOMO", 1.37)].map(orbitalText), ["HOMO ↑↓", "alpha-HOMO ↑", "beta-HOMO ↓", "LUMO", "HOMO 1.37 e"]);
});

test("the count says each spin's electrons, and how many more there are of one", () => {
  assert.equal(countText({ alpha: 5, beta: 5 }), "10 electrons: 5 ↑ and 5 ↓");
  assert.equal(countText({ alpha: 6, beta: 4 }), "10 electrons: 6 ↑ and 4 ↓, 2 more ↑");
  assert.equal(countText({ alpha: 4, beta: 5 }), "9 electrons: 4 ↑ and 5 ↓, 1 more ↓");
  assert.equal(countText({ alpha: 1, beta: 0 }), "1 electron: 1 ↑ and 0 ↓, 1 more ↑");
});

test("without spins the count is the total alone, with 2 decimals at most", () => {
  assert.deepEqual([10, 9.999999999999998, 9.5, 9.127, 1].map((total) => countText({ total })),
    ["10 electrons", "10 electrons", "9.5 electrons", "9.13 electrons", "1 electron"]);
});

test("a closed shell is one column without a head, from the highest energy down, each level with its place in the menu", () => {
  const [column, ...others] = levelColumns([orbital("HOMO-1", 2, -0.7), orbital("HOMO", 2, -0.5), orbital("LUMO", 0, 0.1),
    orbital("LUMO+1", 0, 0.3)]);
  assert.deepEqual([column.head, others], ["", []]);
  assert.deepEqual(column.levels.map(({ name, index, held }) => [name, index, held]),
    [["LUMO+1", 3, ""], ["LUMO", 2, ""], ["HOMO", 1, "↑↓"], ["HOMO-1", 0, "↑↓"]]);
  assert.deepEqual(column.levels.map((_, k) => apart(column.levels, k)), [false, false, true, false]);
});

test("an open shell is a column for each spin, each in its own order, none paired with the other's", () => {
  const columns = levelColumns([orbital("alpha-HOMO", 1, -0.5), orbital("alpha-LUMO", 0, 0.1), orbital("beta-HOMO-1", 1, -0.9),
    orbital("beta-HOMO", 1, -0.45), orbital("beta-LUMO", 0, 0.05)]);
  assert.deepEqual(columns.map(({ head, levels }) => [head, levels.map(({ name, index, held }) => [name, index, held])]), [
    ["alpha ↑", [["LUMO", 1, ""], ["HOMO", 0, "↑"]]],
    ["beta ↓", [["LUMO", 4, ""], ["HOMO", 3, "↓"], ["HOMO-1", 2, "↓"]]]]);
});

test("levels are by their energy, not by the menu: equal ones in its order from the bottom", () => {
  const [{ levels }] = levelColumns([orbital("HOMO-1", 2, -0.5), orbital("HOMO", 2, -0.5), orbital("LUMO", 0, -0.6)]);
  assert.deepEqual(levels.map(({ name }) => name), ["HOMO", "HOMO-1", "LUMO"]);
  assert.deepEqual(levels.map((_, k) => apart(levels, k)), [false, false, true]);
});

test("a part of an electron counts as filled over a half, as HOMO and LUMO do; energies have 3 decimals", () => {
  const [{ levels }] = levelColumns([orbital("HOMO", 0.63, -0.2), orbital("LUMO", 0.04, 0.1)]);
  assert.deepEqual(levels.map(({ held, filled }) => [held, filled]), [["0.04 e", false], ["0.63 e", true]]);
  assert.deepEqual([-0.56789, 0.1].map(energyText), ["-0.568", "0.100"]);
});
