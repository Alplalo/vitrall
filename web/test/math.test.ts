import assert from "node:assert/strict";
import { test } from "node:test";
import { identity, invert, multiply, perspective, quatAxisAngle, quatMatrix, quatMultiply, transformPoint,
  type Vec3 } from "../src/core/math.ts";

const close = (a: ArrayLike<number>, b: ArrayLike<number>, eps = 1e-5) =>
  Array.from(a).forEach((v, i) => assert.ok(Math.abs(v - b[i]) < eps, `${i}: ${v} vs ${b[i]}`));

test("perspective maps the near plane to depth 0 and the far plane to 1", () => {
  const p = perspective(Math.PI / 3, 1.5, 2, 50);
  close([transformPoint(p, [0, 0, -2])[2]], [0]);
  close([transformPoint(p, [0, 0, -50])[2]], [1]);
  // A point on the top edge of the field of view lands on y = 1.
  close([transformPoint(p, [0, 10 * Math.tan(Math.PI / 6), -10])[1]], [1]);
});

test("invert undoes a matrix", () => {
  const m = multiply(perspective(0.8, 1.2, 1, 100), quatMatrix(quatAxisAngle([1, 2, 3], 0.7)));
  close(multiply(m, invert(m)), identity());
});

test("quaternions turn vectors the right way and compose", () => {
  close(transformPoint(quatMatrix(quatAxisAngle([0, 0, 1], Math.PI / 2)), [1, 0, 0]), [0, 1, 0]);
  const q = quatMultiply(quatAxisAngle([0, 1, 0], 0.4), quatAxisAngle([0, 1, 0], 0.6));
  close(quatMatrix(q), quatMatrix(quatAxisAngle([0, 1, 0], 1.0)));
  const r = quatMatrix(quatAxisAngle([0.3, -1, 0.2], 1.1));
  const v: Vec3 = [0.2, -0.5, 0.9];
  close([Math.hypot(...transformPoint(r, v))], [Math.hypot(...v)]);
});
