import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { multiply, quatAxisAngle, transformPoint, type Vec3 } from "../src/core/math.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import { pickAtom, pickRay, screenPosition, viewDirection } from "../src/core/pick.ts";
import { atomLabel, decodeScene } from "../src/core/scene.ts";
import { pickedText } from "../src/ui/pick_tag.ts";

/** A camera turned off its axes, looking at a target away from the origin. */
function turned(): Camera {
  const camera = new Camera();
  camera.rotation = quatAxisAngle([0.3, 1, -0.4], 1.1);
  camera.target = [4, -7, 12];
  camera.distance = 30;
  camera.extent = 10;
  return camera;
}

const along = (o: Vec3, d: Vec3, t: number): Vec3 => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];

test("the pick ray starts at the camera and goes through the point clicked, as the projection draws it", () => {
  const camera = turned();
  const width = 800, height = 500, aspect = 1.7; // the render targets may not have the CSS size's exact aspect
  const m = multiply(camera.projection(aspect), camera.view());
  for (const [x, y] of [[400, 250], [0, 0], [800, 500], [123, 456], [700, 40]]) {
    const { origin, direction } = pickRay(camera, x, y, width, height, aspect);
    assert.ok(Math.abs(Math.hypot(...direction) - 1) < 1e-12);
    const eye = transformPoint(camera.view(), origin);
    assert.ok(Math.hypot(...eye) < 1e-4, `the origin is ${eye} in camera space`);
    for (const t of [25, 32, 40]) { // all between the clipping planes (18 and 42)
      const [nx, ny, depth] = transformPoint(m, along(origin, direction, t));
      assert.ok(depth > 0 && depth < 1, `depth ${depth}`);
      assert.ok(Math.abs((nx + 1) / 2 * width - x) < 1e-2 && Math.abs((1 - ny) / 2 * height - y) < 1e-2,
        `(${x}, ${y}) projects to ${(nx + 1) / 2 * width}, ${(1 - ny) / 2 * height}`);
    }
  }
});

test("the ray through the centre is the view direction, towards the target", () => {
  const camera = turned();
  const { origin, direction } = pickRay(camera, 300, 200, 600, 400, 1.5);
  const forward = viewDirection(camera);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(direction[k] - forward[k]) < 1e-12);
  const at = along(origin, direction, camera.distance);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(at[k] - camera.target[k]) < 1e-9);
});

test("a world point is drawn where the ray through it was cast", () => {
  const camera = turned();
  for (const p of [[4, -7, 12], [10, -2, 15], [-3, -9, 8]] as Vec3[]) {
    const at = screenPosition(camera, p, 640, 480, 1.25);
    assert.ok(at);
    const { origin, direction } = pickRay(camera, at[0], at[1], 640, 480, 1.25);
    const to: Vec3 = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
    const t = to[0] * direction[0] + to[1] * direction[1] + to[2] * direction[2];
    assert.ok(Math.hypot(...along(origin, direction, t).map((v, k) => v - p[k])) < 1e-9, `${p} is off its ray`);
  }
});

test("a point behind the near plane is not drawn", () => {
  const camera = turned();
  const forward = viewDirection(camera);
  const near = camera.clip()[0];
  const eye = pickRay(camera, 1, 1, 2, 2, 1).origin;
  assert.equal(screenPosition(camera, along(eye, forward, -5), 100, 100, 1), null);
  assert.equal(screenPosition(camera, along(eye, forward, near / 2), 100, 100, 1), null);
  const at = screenPosition(camera, along(eye, forward, near * 2), 100, 100, 1);
  assert.ok(at && Math.abs(at[0] - 50) < 1e-9 && Math.abs(at[1] - 50) < 1e-9, `drawn at ${at}`);
});

test("the pick is the sphere the ray enters first, never a hidden one, nothing when it misses", () => {
  const ray = { origin: [0, 0, 10] as Vec3, direction: [0, 0, -1] as Vec3 };
  const forward: Vec3 = [0, 0, -1];
  // Atom 0 is behind atom 1 on the ray; atom 2 is off it; atom 3 is in front of both but hidden.
  const positions = new Float32Array([0, 0, -2, 0, 0, 2, 5, 0, 0, 0, 0, 5]);
  const atoms = (radii: number[]) => new Float32Array(radii.flatMap((r, i) => [...positions.subarray(i * 3, i * 3 + 3), r]));
  assert.equal(pickAtom(ray, positions, atoms([1, 1, 1, 0]), 0.1, forward), 1);
  assert.equal(pickAtom(ray, positions, atoms([1, 0, 1, 0]), 0.1, forward), 0);
  assert.equal(pickAtom(ray, positions, atoms([1, 1, 1, 1]), 0.1, forward), 3);
  assert.equal(pickAtom(ray, positions, atoms([0, 0, 1, 0]), 0.1, forward), null);
  // A wide sphere off the ray's axis is still hit where the ray grazes it.
  assert.equal(pickAtom(ray, positions, atoms([0, 0, 5.01, 0]), 0.1, forward), 2);
  assert.equal(pickAtom({ origin: [0, 3, 10], direction: [0, 0, -1] }, positions, atoms([1, 1, 1, 1]), 0.1, forward), null);
});

test("only hits at least the near distance along the view direction count", () => {
  const ray = { origin: [0, 0, 10] as Vec3, direction: [0, 0, -1] as Vec3 };
  const forward: Vec3 = [0, 0, -1];
  const positions = new Float32Array([0, 0, 0, 0, 0, 8, 0, 0, 12]);
  const atoms = new Float32Array([0, 0, 0, 1, 0, 0, 8, 1, 0, 0, 12, 1]);
  // Atom 1 is entered at depth 1, atom 0 at 9; atom 2 is behind the camera, never picked.
  assert.equal(pickAtom(ray, positions, atoms, 0.5, forward), 1);
  assert.equal(pickAtom(ray, positions, atoms, 1, forward), 1);
  assert.equal(pickAtom(ray, positions, atoms, 1.5, forward), 0);
  assert.equal(pickAtom(ray, positions, atoms, 9.5, forward), null);
  // A slanted ray: its depth along the view direction is shorter than its length.
  const slanted = { origin: [0, 0, 10] as Vec3, direction: [0.6, 0, -0.8] as Vec3 };
  const side = new Float32Array([6, 0, 2]);
  assert.equal(pickAtom(slanted, side, new Float32Array([6, 0, 2, 0.5]), 7.5, forward), 0); // entered at depth 7.6
  assert.equal(pickAtom(slanted, side, new Float32Array([6, 0, 2, 0.5]), 7.7, forward), null);
});

test("with the front plane, a ray that first meets an atom before it picks the one behind; one it cuts counts", () => {
  // Looking down -z at the origin from 50 Å; the plane 5 Å in front of the target: 45 Å from the eye.
  const camera = new Camera();
  camera.distance = 50;
  camera.extent = 25;
  const width = 100, height = 100, aspect = 1;
  const ray = pickRay(camera, 50, 50, width, height, aspect);
  const forward = viewDirection(camera);
  // Atom 0 spans z 8.5 to 11.5, all before the plane (z 5); atom 1 at the target, behind it.
  const positions = new Float32Array([0, 0, 10, 0, 0, 0]);
  const atoms = new Float32Array([0, 0, 10, 1.5, 0, 0, 0, 1.5]);
  const pick = (cut: boolean) => pickAtom(ray, positions, atoms, camera.clip()[0], forward, cut);
  assert.equal(pick(false), 0);
  camera.setFront(5);
  assert.equal(camera.clip()[0], 45);
  assert.equal(pick(true), 1);
  assert.equal(pick(false), 1); // what clip() gives is enough: nothing before the plane is picked
  // An atom the plane cuts (z 4 to 7) is drawn as a cap on it: picked, before the one behind.
  const cut = new Float32Array([0, 0, 5.5, 0, 0, 0]);
  assert.equal(pickAtom(ray, cut, atoms, camera.clip()[0], forward, true), 0);
  assert.equal(pickAtom(ray, cut, atoms, camera.clip()[0], forward, false), 1);
  // A plane beyond the far one leaves nothing drawn: no point has a place on the screen.
  assert.ok(screenPosition(camera, [0, 0, 0], width, height, aspect) !== null);
  camera.setFront(-100);
  assert.ok(camera.clip()[0] >= camera.clip()[1]);
  assert.equal(screenPosition(camera, [0, 0, 0], width, height, aspect), null);
  camera.setFront(5);
  // A new framing removes the plane: the front atom is picked again.
  camera.frame([-2, -2, -2], [2, 2, 12], aspect);
  assert.equal(camera.front, null);
  assert.equal(pickAtom(pickRay(camera, 50, 50, width, height, aspect), positions, atoms, camera.clip()[0],
    viewDirection(camera), camera.front !== null), 0);
});

test("on a tie the lower index is picked", () => {
  const ray = { origin: [0, 0, 10] as Vec3, direction: [0, 0, -1] as Vec3 };
  const positions = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(pickAtom(ray, positions, new Float32Array([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1]), 0.1, [0, 0, -1]), 1);
  assert.equal(pickAtom(ray, positions, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), 0.1, [0, 0, -1]), 0);
});

// Written by the Python tests (tests/test_scene.py): a water, a sodium ion and a two-atom ligand.
function tiny() {
  const bytes = readFileSync(new URL("../../tests/data/tiny.vtrl", import.meta.url));
  return decodeScene(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

test("a click where an atom is drawn picks it with the radii the style draws, unless the style hides it", () => {
  const scene = tiny();
  const camera = new Camera();
  camera.rotation = quatAxisAngle([1, 0.5, 0.2], 0.7);
  const width = 900, height = 600, aspect = 1.5;
  // Framed as the view frames a scene: on the bounds of every atom drawn, spheres included.
  const [lo, hi] = build(scene, { ...DEFAULT_STYLE, showWater: true, showIons: true }).bounds;
  camera.frame(lo, hi, aspect);
  const near = camera.clip()[0], forward = viewDirection(camera);
  const water = [0, 1, 2];
  for (const style of [DEFAULT_STYLE, { ...DEFAULT_STYLE, showWater: true, showIons: true },
    { ...DEFAULT_STYLE, representation: "licorice" as const }]) {
    const atoms = build(scene, style).atoms;
    for (let i = 0; i < scene.header.atoms; i++) {
      const at = screenPosition(camera, scene.positions.subarray(i * 3, i * 3 + 3), width, height, aspect);
      assert.ok(at, `atom ${i} is not drawn`);
      const got = pickAtom(pickRay(camera, at[0], at[1], width, height, aspect), scene.positions, atoms, near, forward);
      if (atoms[i * 4 + 3] > 0) {
        // Its own sphere, or one in front of it, is what the click finds.
        assert.notEqual(got, null, `the click on atom ${i} picked nothing`);
        assert.match(atomLabel(scene, got!), /^(WAT|Na\+|LIG) \d+ · /);
      } else {
        assert.notEqual(got, i, `atom ${i} is hidden, and was picked`);
      }
      if (got !== null) assert.ok(atoms[got * 4 + 3] > 0, `a hidden atom (${got}) was picked`);
    }
    if (!style.showWater) for (const i of water) assert.equal(atoms[i * 4 + 3], 0);
  }
});

test("the Picked text keeps the last coordinate and its unit together: a no-break space before Å", () => {
  const text = pickedText("A:BEN 1 · C1", [1.234, -4.5, 16.664]);
  assert.equal(text, "A:BEN 1 · C1 · 1.23, -4.50, 16.66 Å");
  // The only no-break space is the unit's: the label and the coordinates still break at their spaces.
  assert.equal(text.split(" ").length, 2);
  assert.ok(!/\sÅ/.test(text.replace(" Å", "")), text);
  assert.doesNotMatch(text, / Å/);
});
