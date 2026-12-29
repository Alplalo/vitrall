import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFit, type Fit, kabsch, rmsd } from "../src/core/fit.ts";

/** Ten atoms spread over a few ångströms, in no plane. */
function cloud(): Float32Array {
  const out = new Float32Array(30);
  for (let i = 0; i < 10; i++) {
    out[i * 3] = 12 + 3 * Math.sin(1.3 * i);
    out[i * 3 + 1] = -4 + 2.5 * Math.cos(0.7 * i + 0.4);
    out[i * 3 + 2] = 30 + 0.9 * i - 0.08 * i * i;
  }
  return out;
}

/** The positions turned by `angle` about the unit axis (Rodrigues), then moved by `shift`. */
function moved(positions: Float32Array, axis: [number, number, number], angle: number,
               shift: [number, number, number]): Float32Array {
  const [x, y, z] = axis, c = Math.cos(angle), s = Math.sin(angle), k = 1 - c;
  const r = [c + x * x * k, x * y * k - z * s, x * z * k + y * s,
    y * x * k + z * s, c + y * y * k, y * z * k - x * s,
    z * x * k - y * s, z * y * k + x * s, c + z * z * k];
  return applyFit(positions, { rotation: r as Fit["rotation"], translation: shift });
}

const ALL = new Uint8Array(10).fill(1);

test("a rotated and translated copy fits back onto the original to within 1e-4 Å", () => {
  const reference = cloud();
  const n = Math.hypot(1, -2, 0.5);
  for (const angle of [0.3, 1.7, Math.PI - 0.01, 3.0]) {
    const copy = moved(reference, [1 / n, -2 / n, 0.5 / n], angle, [7.5, -3, 11]);
    assert.ok(rmsd(reference, copy, ALL) > 1, `angle ${angle}: the copy moved`);
    const back = applyFit(copy, kabsch(reference, copy, ALL));
    for (let i = 0; i < reference.length; i++) {
      assert.ok(Math.abs(back[i] - reference[i]) < 1e-4, `angle ${angle}, coordinate ${i}: ${back[i]} vs ${reference[i]}`);
    }
  }
});

test("the fit is computed on the masked atoms only, and moves every atom", () => {
  const reference = cloud();
  const copy = moved(reference, [0, 0, 1], 0.8, [1, 2, 3]);
  // Atoms 7 to 9 disturbed in the copy, and left out of the mask: the others still fit exactly.
  copy[21] += 5;
  copy[25] -= 4;
  const mask = new Uint8Array(10).fill(1);
  mask[7] = mask[8] = mask[9] = 0;
  const back = applyFit(copy, kabsch(reference, copy, mask));
  assert.ok(rmsd(reference, back, mask) < 1e-4);
  assert.ok(rmsd(reference, back, ALL) > 1);
});

test("rmsd is 0 for a rigid motion once fitted, and the plain RMSD otherwise", () => {
  const reference = cloud();
  const copy = moved(reference, [0, 1, 0], 2.2, [-20, 0, 5]);
  assert.ok(rmsd(reference, applyFit(copy, kabsch(reference, copy, ALL)), ALL) < 1e-4);
  assert.equal(rmsd(reference, reference, ALL), 0);
  // Every atom 2 Å along x: RMSD 2; none masked: 0.
  const shifted = applyFit(reference, { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [2, 0, 0] });
  assert.ok(Math.abs(rmsd(reference, shifted, ALL) - 2) < 1e-5);
  assert.equal(rmsd(reference, shifted, new Uint8Array(10)), 0);
  // A pure translation fits back with the identity rotation.
  const fit = kabsch(reference, shifted, ALL);
  assert.ok(Math.abs(fit.rotation[0] - 1) < 1e-9 && Math.abs(fit.rotation[4] - 1) < 1e-9);
  assert.ok(Math.abs(fit.translation[0] + 2) < 1e-5);
});
