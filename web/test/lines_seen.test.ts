// What is seen of the measures' lines (core/lines_seen.ts), on cases made by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "../src/core/interaction_lines.ts";
import { linesAmong, linesRead, longestFree, MOST_STICKS, widthSeen } from "../src/core/lines_seen.ts";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a}, not ${b}`);

test("the longest free run of a row, from 0 to 1: the first of those as long, null when none is free", () => {
  assert.deepEqual(longestFree(10, () => true), [0, 1]);
  assert.equal(longestFree(10, () => false), null);
  assert.deepEqual(longestFree(10, (t) => t < 0.2 || t > 0.5), [0.5, 1]);
  assert.deepEqual(longestFree(10, (t) => t > 0.1 && t < 0.4), [0.1, 0.4]);
  assert.deepEqual(longestFree(10, (t) => t < 0.3 || t > 0.7), [0, 0.3]);
  assert.deepEqual(longestFree(1, (t) => t === 0.5), [0, 1]);
});

test("a line is read when 0.9 Å of it are farther than 0.35 Å from every stick, before it or behind", () => {
  const read = (sticks: number[], lines = [0, 0, 0, 3, 0, 0]) => linesRead({ lines, sticks }, [0, 0, 1]);
  assert.deepEqual(read([]), { read: 1, free: 0.9 });
  for (const z of [5, -5]) {
    // Along all of it: hidden within 0.35 Å, and not past it.
    assert.deepEqual(read([-1, 0.3, z, 4, 0.3, z]), { read: 0, free: 0 });
    assert.deepEqual(read([-1, 0.4, z, 4, 0.4, z]), { read: 1, free: 0.9 });
    // At 0.35 Å it is not farther than that, on either side, whichever way the stick goes, as long as the line or longer.
    for (const y of [0.35, -0.35]) {
      for (const stick of [[0, y, z, 3, y, z], [3, y, z, 0, y, z], [-1, y, z, 4, y, z]]) assert.deepEqual(read(stick), { read: 0, free: 0 });
    }
    // Up to 2.2 Å, and 0.35 Å past its end: 0.45 Å are left; across it, 0.7 Å are taken.
    const part = read([0, 0, z, 2.2, 0, z]);
    assert.equal(part.read, 0);
    near(part.free, 0.45);
    const across = read([0.6, -2, z, 0.6, 2, z], [0, 0, 0, 1.5, 0, 0]);
    assert.equal(across.read, 0);
    near(across.free, 0.8);
  }
  // What is free need not be in one piece; two sticks over one place take it once.
  const middle = [0.8, -2, 1, 0.8, 2, 1];
  near(read([...middle, ...middle], [0, 0, 0, 1.6, 0, 0]).free, 0.9);
  assert.equal(read([...middle, ...middle], [0, 0, 0, 1.7, 0, 0]).read, 1);
  // A slanted one: its share of the line by the angle between them, sin 45°.
  near(read([-5, -5, 2, 6, 6, 2], [0.5, 0.5, 0, 1.5, 0.5, 0]).free, 1 - 0.35 * Math.SQRT2);
});

test("a line looked at along itself is not read; those read add up, 0.9 Å at most of each", () => {
  const lines = [0, 0, 0, 0, 0, 3, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0.5, 0];
  assert.deepEqual(linesRead({ lines, sticks: [] }, [0, 0, 1]), { read: 1, free: 1.4 });
  assert.deepEqual(linesRead({ lines, sticks: [] }, [0, 1, 0]), { read: 2, free: 1.8 });
});

test("how wide points are seen: the root of their spread across the direction", () => {
  const width = widthSeen([1, 1, -1, 1, 1, 3]);
  near(width([0, 0, 1]), 0);
  near(width([1, 0, 0]), 2);
  near(width([0, Math.SQRT1_2, Math.SQRT1_2]), Math.SQRT2);
  near(widthSeen([4, 5, 6])([0, 1, 0]), 0);
});

test("the lines among the sticks drawn, between two atoms of a radius above 0; none without a line or with too many", () => {
  const line = { a: [0, 0, 0] as Point, b: [1, 2, 3] as Point }, positions = [0, 0, 0, 1, 0, 0, 2, 0, 0];
  const radii = (...r: number[]) => r.flatMap((v) => [0, 0, 0, v]);
  assert.deepEqual(linesAmong([line], positions, [0, 1, 1, 2], () => radii(1, 1, 0)), { lines: [0, 0, 0, 1, 2, 3], sticks: [0, 0, 0, 1, 0, 0] });
  // Without a line, what is drawn is not asked for.
  assert.equal(linesAmong([], positions, [0, 1], () => assert.fail("asked for")), null);
  const pairs = (n: number) => Array.from({ length: n * 2 }, (_, k) => k % 2);
  assert.equal(linesAmong([line], positions, pairs(MOST_STICKS), () => radii(1, 1, 1))?.sticks.length, MOST_STICKS * 6);
  assert.equal(linesAmong([line], positions, pairs(MOST_STICKS + 1), () => radii(1, 1, 1)), null);
  assert.deepEqual(linesAmong([line], positions, pairs(MOST_STICKS + 1), () => radii(1, 0, 1))?.sticks, []);
});
