import assert from "node:assert/strict";
import { test } from "node:test";
import { BOX, INTERACTION_COLOURS } from "../src/core/interaction_lines.ts";
import { dotsOf } from "../src/gpu/dashes.ts";

test("every line but the periodic box's is a whole number of balls, one at each end, about 0.24 Å apart", () => {
  const long = (length: number, type = "hbond") => dotsOf({ type, a: [1, 2, 3], b: [1, 2 + length, 3] });
  for (const type of Object.keys(INTERACTION_COLOURS)) assert.equal(long(2.9, type) > 0, type !== BOX, type);
  for (const length of [0.5, 1, 2.9, 3.05, 6.7, 20]) {
    const dots = long(length), apart = length / (dots - 1);
    assert.ok(Number.isInteger(dots) && Math.abs(apart - 0.24) < 0.03, `${length}: ${dots}, ${apart} apart`);
  }
  assert.deepEqual([long(0.1), long(0)], [2, 2]);
});
