import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ASKED_BIT, bondEntries, DASH_BITS, DASHES, ROD } from "../src/gpu/partial_bonds.ts";

const shader = readFileSync(new URL("../src/gpu/shaders/cylinders.wgsl", import.meta.url), "utf8");

test("without partial bonds, the entries are the very bonds given", () => {
  const bonds = Uint32Array.of(0, 1, 1, 2);
  for (const none of [null, undefined, new Uint32Array(0)]) assert.equal(bondEntries(bonds, none), bonds);
});

test("a partial bond is an entry a dash after the whole ones, its number in the first index's high bits", () => {
  const entries = bondEntries(Uint32Array.of(0, 1), Uint32Array.of(2, 5, 70000, 3));
  assert.equal(entries.length, 2 + 2 * 2 * DASHES);
  assert.deepEqual([...entries.subarray(0, 2)], [0, 1]);
  for (const [k, [i, j]] of [[2, 5], [70000, 3]].entries()) {
    const own = [...entries.subarray(2 + k * 2 * DASHES, 2 + (k + 1) * 2 * DASHES)];
    const firsts = own.filter((_, at) => at % 2 === 0), seconds = own.filter((_, at) => at % 2 === 1);
    assert.deepEqual(firsts.map((first) => first >>> DASH_BITS), Array.from({ length: DASHES }, (_, d) => d + 1));
    assert.ok(firsts.every((first) => (first & (2 ** DASH_BITS - 1)) === i) && seconds.every((second) => second === j));
  }
});

test("the pairs put by hand, whole or partial, are marked in their second index, in either order of their atoms", () => {
  const bonds = Uint32Array.of(0, 1, 1, 2), mark = 2 ** ASKED_BIT;
  assert.equal(bondEntries(bonds, null, new Uint32Array(0)), bonds);
  assert.deepEqual([...bondEntries(bonds, null, Uint32Array.of(2, 1))], [0, 1, 1, mark + 2]);
  assert.deepEqual([...bonds], [0, 1, 1, 2]); // the scene's own, as they were
  const entries = [...bondEntries(bonds, Uint32Array.of(0, 5, 2, 7), Uint32Array.of(2, 7))];
  assert.deepEqual(entries.slice(0, 4), [0, 1, 1, 2]);
  const seconds = entries.slice(4).filter((_, at) => at % 2 === 1);
  assert.deepEqual(seconds, [...Array(DASHES).fill(5), ...Array(DASHES).fill(mark + 7)]);
});

test("a rod of glass has the number after the dashes', put by hand or not; without any, the very bonds given", () => {
  const bonds = Uint32Array.of(0, 1, 70000, 2, 2, 3), rod = ROD * 2 ** DASH_BITS, mark = 2 ** ASKED_BIT;
  assert.equal(bondEntries(bonds, null, null, null), bonds);
  assert.deepEqual([...bondEntries(bonds, null, null, Uint8Array.of(0, 1, 0))], [0, 1, rod + 70000, 2, 2, 3]);
  assert.deepEqual([...bonds], [0, 1, 70000, 2, 2, 3]);
  const entries = bondEntries(bonds, Uint32Array.of(1, 3), Uint32Array.of(2, 70000), Uint8Array.of(0, 1, 1));
  assert.deepEqual([...entries.subarray(0, 6)], [0, 1, rod + 70000, mark + 2, rod + 2, 3]);
  assert.equal(entries[6] >>> DASH_BITS, 1); // the partial ones are dashed still
  assert.equal(ROD, DASHES + 1);
  assert.ok(ROD < 2 ** (32 - DASH_BITS) && shader.includes(`const ROD: u32 = ${ROD}u;`));
  assert.ok(shader.includes("return number != 0u && number != ROD;"));
});

test("the shader leaves out a bond over the longest, but none put by hand", () => {
  assert.ok(shader.includes(`const ASKED_BIT: u32 = ${ASKED_BIT}u;`));
  assert.ok(shader.includes("let asked = (bonds[i].y >> ASKED_BIT) == 1u;"));
  assert.equal(shader.match(/> LONGEST_BOND/g)?.length, 1);
  assert.ok(shader.includes("(len > LONGEST_BOND && !asked)"));
  // The marks are taken off before an entry's indices are used.
  assert.ok(shader.includes("return bonds[i] & vec2u((1u << DASH_BITS) - 1u, (1u << ASKED_BIT) - 1u);"));
});

test("a dash far off the view's axis lies within its quad, as does a long bond put by hand", () => {
  assert.match(shader, /if \(cut \|\| dash != 0u \|\| asked\) \{[^{}]*p = planeProxy\(min\(a, b\) - vec3f\(r\), max\(a, b\) \+ vec3f\(r\), v\);/);
  // As planeProxy (common.wgsl) does: the box's corners, seen from the eye, on a plane before it.
  const onPlane = ([x, y, z]: number[]) => [x / -z, y / -z];
  const r = 0.24;
  for (const [a, b] of [[[6, 0.06, -6], [6, 0.21, -6]], [[-9, 4, -7], [-2, -3, -15]], [[5, 5, -4], [5, 5, -30]]]) {
    const lo = a.map((v, k) => Math.min(v, b[k]) - r), hi = a.map((v, k) => Math.max(v, b[k]) + r);
    const corners = Array.from({ length: 8 }, (_, c) => onPlane(lo.map((v, k) => ((c >> k) & 1 ? hi[k] : v))));
    const axis = b.map((v, k) => v - a[k]), length = Math.hypot(...axis), u = axis.map((v) => v / length);
    const side = Math.abs(u[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const cross = (p: number[], q: number[]) => [0, 1, 2].map((k) =>
      p[(k + 1) % 3] * q[(k + 2) % 3] - p[(k + 2) % 3] * q[(k + 1) % 3]);
    const w = cross(u, side).map((v, _, all) => v / Math.hypot(...all)), n = cross(u, w);
    for (let k = 0; k < 360; k++) {
      const [c, s] = [Math.cos((k * Math.PI) / 180), Math.sin((k * Math.PI) / 180)];
      for (const end of [a, b]) { // the rims of its two ends: the cylinder lies within them, seen from anywhere
        const seen = onPlane(end.map((v, i) => v + r * (c * w[i] + s * n[i])));
        for (const i of [0, 1]) {
          const reach = corners.map((corner) => corner[i]);
          assert.ok(seen[i] >= Math.min(...reach) && seen[i] <= Math.max(...reach));
        }
      }
    }
  }
});

test("the shader reads the dashes as they are written: their number, how many, whose they are", () => {
  assert.ok(DASHES < 2 ** (32 - DASH_BITS));
  assert.ok(shader.includes(`const DASH_BITS: u32 = ${DASH_BITS}u;`));
  assert.ok(shader.includes(`const DASHES_A_HALF: f32 = ${(DASHES / 2).toFixed(1)};`));
  assert.ok(shader.includes("const DASH: f32 = 0.15;") && shader.includes("const DASH_GAP: f32 = 0.12;"));
  assert.ok(shader.includes("return vec2u(select(pair.y, pair.x, (dash & 1u) == 1u));")); // the first atom's are odd
  // Each pass takes the halves' owners from there, none from the entry itself.
  assert.equal(shader.match(/let pair = halvesOf\(i\);/g)?.length, 2); // their opacities, and the selection's marks
  assert.doesNotMatch(shader, /let pair = bonds\[i\];/);
});
