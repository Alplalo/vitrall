import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { multiply, quatAxisAngle, transformPoint, type Vec3 } from "../src/core/math.ts";
import { viewDirection } from "../src/core/pick.ts";

test("frame keeps every corner of the box in view, and fills it", () => {
  for (const [axis, angle, aspect] of [[[1, 0, 0], -Math.PI / 2, 16 / 9], [[0.3, 1, 0.1], 0.9, 1], [[1, 1, 1], 2.2, 0.6]] as
    [Vec3, number, number][]) {
    const camera = new Camera();
    camera.rotation = quatAxisAngle(axis, angle);
    const lo: Vec3 = [-40, 10, -5], hi: Vec3 = [80, 30, 60];
    camera.frame(lo, hi, aspect, 1.1);
    const m = multiply(camera.projection(aspect), camera.view());
    let largest = 0;
    for (let i = 0; i < 8; i++) {
      const p = transformPoint(m, [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]);
      assert.ok(p[2] >= 0 && p[2] <= 1, `corner ${i} is clipped (depth ${p[2]})`);
      largest = Math.max(largest, Math.abs(p[0]), Math.abs(p[1]));
    }
    assert.ok(largest <= 1 / 1.1 + 1e-4 && largest > 1 / 1.1 - 1e-3, `largest ${largest}`);
  }
});

/** How far the spheres (x, y, z, r each) reach in the picture, from its middle to its sides 1: left, right, bottom, top. */
function reaches(camera: Camera, spheres: readonly number[], aspect: number): number[] {
  const out = [Infinity, -Infinity, Infinity, -Infinity], view = camera.view(), tan = Math.tan(camera.fovY / 2);
  for (let i = 0; i < spheres.length; i += 4) {
    const [x, y, z] = transformPoint(view, [spheres[i], spheres[i + 1], spheres[i + 2]]), r = spheres[i + 3];
    for (const [k, v, t] of [[0, x, tan * aspect], [2, y, tan]]) {
      const middle = Math.atan2(v, -z), half = Math.asin(r / Math.hypot(v, z));
      out[k] = Math.min(out[k], Math.tan(middle - half) / t);
      out[k + 1] = Math.max(out[k + 1], Math.tan(middle + half) / t);
    }
  }
  return out;
}

test("frameSpheres: all of each sphere in view, from side to side one way, in the middle both, whatever the turn and shape", () => {
  // A long thing far from the origin, thicker at one end.
  const spheres = Array.from({ length: 12 }, (_, k) => [30 + 2 * k, -12 + 0.5 * k, 80 + 1.5 * k, k < 4 ? 3 : 1.7]).flat();
  for (const [axis, angle] of [[[1, 0, 0], 0], [[0.3, 1, 0.1], 0.9], [[1, 1, 1], 2.2], [[0, 1, 0], Math.PI / 2]] as [Vec3, number][]) {
    for (const aspect of [16 / 9, 2 / 3, 1]) {
      const camera = new Camera(), before = [camera.version, camera.moves];
      camera.rotation = quatAxisAngle(axis, angle);
      camera.setFront(2);
      camera.frameSpheres(spheres, aspect);
      const [left, right, bottom, top] = reaches(camera, spheres, aspect), said = `${axis} ${angle} ${aspect}: ${[left, right, bottom, top]}`;
      assert.ok(Math.abs(Math.max(-left, right, -bottom, top) - 1 / 1.1) < 1e-6, said);
      // In a square one exactly in the middle; in any other to 1 % of its side.
      const off = aspect === 1 ? 1e-6 : 0.02;
      assert.ok(Math.abs(left + right) / 2 < off && Math.abs(bottom + top) / 2 < off, said);
      assert.equal(camera.front, null);
      assert.ok(camera.version > before[0] + 1 && camera.moves > before[1] + 1);
      // Between the clipping planes, whole.
      const [near, far] = camera.clip(), view = camera.view();
      for (let i = 0; i < spheres.length; i += 4) {
        const depth = -transformPoint(view, [spheres[i], spheres[i + 1], spheres[i + 2]])[2];
        assert.ok(depth - spheres[i + 3] >= near && depth + spheres[i + 3] <= far, said);
      }
    }
  }
  // One alone has room about it: 4 Å to the picture's nearer sides.
  const camera = new Camera();
  camera.frameSpheres([5, 6, 7, 1.7], 0.5);
  assert.deepEqual(camera.target.map((v) => Math.round(v * 1e6) / 1e6), [5, 6, 7]);
  assert.ok(Math.abs(reaches(camera, [5, 6, 7, 4], 0.5)[1] - 1 / 1.1) < 1e-6);
});

test("frameSpheres: a pocket's target is the same for a picture of any shape, as the plane told from it is; and nearest them all", () => {
  let seed = 3;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  const spheres = Array.from({ length: 150 }, () => [next() * 14 + 5, next() * 13 - 8, next() * 12 + 20, 1.7]).flat();
  const targets = [4 / 3, 5 / 6, 1, 16 / 9].map((aspect) => {
    const camera = new Camera();
    camera.rotation = quatAxisAngle([0.2, 1, 0.4], 0.8);
    camera.frameSpheres(spheres, aspect);
    const reach = (off: number) => {
      const [dx, dy, dz] = viewDirection(camera).map((v) => v * off), t = camera.target;
      return Math.max(...targetsOf(spheres).map(([x, y, z, r]) => Math.hypot(x - t[0] - dx, y - t[1] - dy, z - t[2] - dz) + r));
    };
    assert.ok(reach(0) <= reach(0.1) && reach(0) <= reach(-0.1));
    return camera.target;
  });
  for (const target of targets) assert.deepEqual(target, targets[0]);
});

/** Spheres, four numbers each. */
const targetsOf = (flat: readonly number[]) => Array.from({ length: flat.length / 4 }, (_, i) => flat.slice(i * 4, i * 4 + 4));

test("every change bumps the version, so refinement restarts", () => {
  const camera = new Camera();
  const seen = [camera.version];
  camera.orbit(10, 0, 500);
  seen.push(camera.version);
  camera.pan(3, 4, 500);
  seen.push(camera.version);
  camera.zoom(0.9);
  seen.push(camera.version);
  camera.setFront(5);
  seen.push(camera.version);
  camera.setFront(null);
  seen.push(camera.version);
  camera.setRotation([0, 0, 0, 2]);
  seen.push(camera.version);
  assert.equal(new Set(seen).size, seen.length);
});

test("setRotation turns the camera (normalized), keeping its target, distance and front plane", () => {
  const camera = new Camera();
  camera.target = [1, 2, 3];
  camera.distance = 12;
  camera.setFront(3);
  camera.setRotation([0, 2, 0, 0]);
  assert.deepEqual(camera.rotation, [0, 1, 0, 0]);
  assert.deepEqual(camera.target, [1, 2, 3]);
  assert.equal(camera.distance, 12);
  assert.equal(camera.front, 3);
});

test("the front plane moves the near plane forward to it, the far one stays", () => {
  const camera = new Camera();
  camera.distance = 50;
  camera.extent = 25;
  assert.equal(camera.front, null);
  const [near, far] = camera.clip();
  assert.deepEqual([near, far], [20, 80]);
  camera.setFront(5); // 45 Å from the eye: beyond today's near
  assert.deepEqual(camera.clip(), [45, 80]);
  camera.setFront(-10); // behind the target
  assert.deepEqual(camera.clip(), [60, 80]);
  camera.setFront(40); // before today's near: no change
  assert.deepEqual(camera.clip(), [20, 80]);
  // It moves with the camera: turning keeps it, the near plane at the same depth.
  camera.setFront(5);
  camera.orbit(120, 40, 500);
  assert.deepEqual(camera.clip(), [45, 80]);
  // The projection follows: a point just before the plane is clipped (depth below 0), one just beyond is not.
  const m = multiply(camera.projection(1.5), camera.view());
  const forward = viewDirection(camera);
  // The point on the view axis at this depth from the eye, in world space.
  const ahead = (depth: number): Vec3 => {
    const k = depth - camera.distance;
    return [camera.target[0] + forward[0] * k, camera.target[1] + forward[1] * k, camera.target[2] + forward[2] * k];
  };
  assert.ok(transformPoint(m, ahead(44.9))[2] < 0);
  assert.ok(transformPoint(m, ahead(45.1))[2] > 0);
  camera.setFront(null);
  assert.deepEqual(camera.clip(), [20, 80]);
});

test("a front plane at or beyond the far one keeps far and leaves an empty range: nothing is drawn", () => {
  const camera = new Camera();
  camera.distance = 50;
  camera.extent = 25;
  camera.setFront(-30); // exactly at far
  assert.deepEqual(camera.clip(), [80, 80]);
  camera.setFront(-100); // well beyond it
  assert.deepEqual(camera.clip(), [150, 80]);
  // Every point before the eye, at any depth, projects beyond the far plane (depth over 1): no primitive is drawn.
  const m = multiply(camera.projection(1.5), camera.view());
  for (const z of [-0.01, -1, -45, -79, -80, -100, -149, -151, -1e4]) {
    const depth = transformPoint(m, [0, 0, z + camera.distance] as Vec3)[2];
    assert.ok(depth > 1, `depth ${depth} at view z ${z}`);
  }
});

test("a zoom (the mouse wheel) clears the front plane, as zoom the command does", () => {
  const camera = new Camera();
  camera.setFront(5);
  camera.zoom(0.9);
  assert.equal(camera.front, null);
  const unclipped = new Camera();
  unclipped.distance = camera.distance;
  assert.deepEqual(camera.clip(), unclipped.clip());
});

test("sees: the centres of the atoms drawn within the picture's sides and between the clipping planes", () => {
  const camera = new Camera(), aspect = 2;
  camera.target = [10, 0, 0];
  camera.distance = 50;
  camera.extent = 60;
  const half = 50 * Math.tan(camera.fovY / 2); // the picture's half height at the target
  const sees = (x: number, y: number, z: number) => camera.sees([10 + x, y, z], [0, 0, 0, 1.5], aspect);
  assert.deepEqual([sees(0, 0, 0), sees(0, half - 0.1, 0), sees(0, half + 0.1, 0), sees(0, 0.1 - half, 0),
    sees(0, -half - 0.1, 0)], [true, true, false, true, false]);
  assert.deepEqual([sees(2 * half - 0.1, 0, 0), sees(2 * half + 0.1, 0, 0), sees(-2 * half - 0.1, 0, 0)], [true, false, false]);
  // Nearer the eye the sides close in; beyond it nothing is seen.
  assert.deepEqual([sees(0, half - 0.1, 25), sees(0, half + 0.1, -25), sees(0, 0, 49), sees(0, 0, 51)], [false, true, true, false]);
  // Between the eye and the near plane, or beyond the far one, nothing is drawn.
  assert.deepEqual(camera.clip(), [0.5, 122]);
  assert.deepEqual([sees(0, 0, 49.75), sees(0, 0, 49.4), sees(0, 0, -71), sees(0, 0, -73)], [false, true, true, false]);
  camera.setRotation(quatAxisAngle([0, 0, 1], Math.PI / 2)); // the picture's height is along x now
  assert.deepEqual([sees(half + 0.1, 0, 0), sees(0, half + 0.1, 0)], [false, true]);
  // What the front plane cuts away is not in the picture.
  camera.setFront(5);
  assert.deepEqual([sees(0, 0, 4), sees(0, 0, 6)], [true, false]);
});

test("sees asks about the atoms given alone, those not drawn left out; none drawn, all is seen", () => {
  const camera = new Camera(), positions = [0, 0, 0, 500, 0, 0, 1, 0, 0, 0, 500, 0];
  const radii = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0];
  assert.equal(camera.sees(positions, radii, 1), false);
  assert.equal(camera.sees(positions, radii, 1, 0, 1), true);
  assert.equal(camera.sees(positions, radii, 1, 1, 2), false);
  assert.equal(camera.sees(positions, radii, 1, 2), true); // the last is hidden
  assert.equal(camera.sees(positions, new Float32Array(16), 1), true);
  assert.equal(camera.sees([], [], 1), true);
  // Framed, everything is seen, whatever the turn.
  camera.setRotation(quatAxisAngle([1, 1, 1], 2.2));
  camera.frame([0, 0, 0], [500, 500, 0], 0.7);
  assert.equal(camera.sees(positions, [1, 1, 1, 1].flatMap((r) => [0, 0, 0, r]), 0.7), true);
});

test("every new framing clears the front plane: frame (what zoom, Frame pose and an opening do) and fit", () => {
  const camera = new Camera();
  camera.setFront(3);
  camera.frame([-5, -5, -5], [5, 5, 5], 1.5);
  assert.equal(camera.front, null);
  const unclipped = camera.clip();
  camera.setFront(0);
  assert.notDeepEqual(camera.clip(), unclipped);
  camera.frame([-5, -5, -5], [5, 5, 5], 1.5);
  assert.equal(camera.front, null);
  assert.deepEqual(camera.clip(), unclipped);
  camera.setFront(2);
  camera.fit([0, 0, 0], [1, 2, 3]);
  assert.equal(camera.front, null);
});
