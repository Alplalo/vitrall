// The nearest atoms of two selections (core/nearest.ts), against every pair measured, and how long two large ones take.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nearestAtoms } from "../src/core/nearest.ts";

/** Numbers from 0 to 1, the same ones in every run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

type Place = [number, number, number];

/** The atoms of both, one of each in turn while there are, and the mask of each. */
function mixed(one: readonly Place[], other: readonly Place[]) {
  const places: Place[] = [], first: number[] = [], second: number[] = [];
  for (let k = 0; k < Math.max(one.length, other.length); k++) {
    for (const [list, mine, not] of [[one, first, second], [other, second, first]] as const) {
      if (k >= list.length) continue;
      places.push(list[k]);
      mine.push(1);
      not.push(0);
    }
  }
  return { positions: Float32Array.from(places.flat()), first: Uint8Array.from(first), second: Uint8Array.from(second) };
}

/** The least distance of all the pairs. */
function measured(positions: Float32Array, first: Uint8Array, second: Uint8Array): number {
  let best = Infinity;
  for (let i = 0; i < first.length; i++) {
    for (let j = 0; first[i] && j < second.length; j++) if (second[j]) best = Math.min(best, between(positions, i, j));
  }
  return best;
}

const between = (p: ArrayLike<number>, i: number, j: number): number =>
  Math.sqrt((p[i * 3] - p[j * 3]) ** 2 + (p[i * 3 + 1] - p[j * 3 + 1]) ** 2 + (p[i * 3 + 2] - p[j * 3 + 2]) ** 2);

/** n places in a box of this side from x on; n on a sphere of this radius. */
const cloud = (n: number, side: number, x: number, next: () => number): Place[] =>
  Array.from({ length: n }, () => [x + side * next(), side * next(), side * next()]);
const shell = (n: number, radius: number, next: () => number): Place[] => Array.from({ length: n }, () => {
  const z = 2 * next() - 1, turn = 2 * Math.PI * next(), r = Math.sqrt(1 - z * z);
  return [radius * r * Math.cos(turn), radius * r * Math.sin(turn), radius * z];
});

test("the nearest atoms are those of every pair measured, wherever the two selections are", () => {
  const next = random(7);
  for (const [what, one, other] of [
    ["one atom each", cloud(1, 5, 0, next), cloud(1, 5, 9, next)],
    ["a ligand in a protein", cloud(9, 5, 20, next), cloud(1500, 45, 0, next)],
    ["one among the other", cloud(700, 20, 0, next), cloud(900, 20, 0, next)],
    ["apart", cloud(800, 20, 0, next), cloud(500, 20, 90, next)],
    ["one around the other", cloud(600, 10, -5, next), shell(900, 40, next)],
    ["in a plane", cloud(400, 30, 0, next).map(([x, y]): Place => [x, y, 0]), cloud(400, 30, 0, next).map(([x, y]): Place => [x, y, 4])],
  ] as [string, Place[], Place[]][]) {
    const { positions, first, second } = mixed(one, other), found = nearestAtoms(positions, first, second);
    assert.ok(found && first[found.a] && second[found.b], what);
    assert.equal(found.distance, measured(positions, first, second), what);
    assert.equal(found.distance, between(positions, found.a, found.b), what);
    const turned = nearestAtoms(positions, second, first)!; // the first selection's atom first
    assert.deepEqual([second[turned.a], first[turned.b], turned.distance], [1, 1, found.distance], what);
  }
});

test("none when the two share an atom, or one has none; an atom that is nowhere is not the nearest", () => {
  const positions = Float32Array.of(0, 0, 0, 1, 0, 0, NaN, 0, 0, 5, 0, 0);
  assert.equal(nearestAtoms(positions, [1, 1, 0, 0], [0, 1, 0, 1]), null);
  assert.equal(nearestAtoms(positions, [1, 1, 0, 0], [0, 0, 0, 0]), null);
  assert.equal(nearestAtoms(positions, [0, 0, 1, 0], [1, 1, 0, 1]), null);
  assert.deepEqual(nearestAtoms(positions, [1, 1, 0, 0], [0, 0, 1, 1]), { a: 1, b: 3, distance: 4 });
});

test("atoms all in one place, however many, are 0 Å apart", () => {
  const n = 40_000, mask = (odd: number) => Uint8Array.from({ length: n }, (_, i) => (i % 2 === odd ? 1 : 0));
  assert.equal(nearestAtoms(new Float32Array(n * 3), mask(0), mask(1))?.distance, 0);
});

test("two selections of 100,000 atoms each take under 2 s, side by side, mixed, or one around the other", () => {
  const next = random(11), n = 100_000;
  for (const [what, one, other] of [
    ["side by side", cloud(n, 100, 0, next), cloud(n, 100, 103, next)],
    ["mixed", cloud(n, 126, 0, next), cloud(n, 126, 0, next)],
    ["one around the other", cloud(n, 100, -50, next), shell(n, 150, next)],
  ] as [string, Place[], Place[]][]) {
    const { positions, first, second } = mixed(one, other);
    // Some 0.05 s alone: ten times that with the machine busy with other tests, and minutes pair by pair.
    let least = Infinity;
    for (let k = 0; k < 5 && least >= 2000; k++) {
      const start = performance.now();
      assert.ok(nearestAtoms(positions, first, second));
      least = Math.min(least, performance.now() - start);
    }
    assert.ok(least < 2000, `${what}: ${least.toFixed(0)} ms`);
  }
});
