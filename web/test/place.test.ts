// The place of an object (core/place.ts), and the scene composed with objects that have one (core/objects.ts,
// core/layout.ts): each one's own positions placed, bit for bit, wherever the layout has its atoms.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type FirstIn, type LaidObject, layoutOf, placeFrame, placeObjects } from "../src/core/layout.ts";
import type { Quat, Vec3 } from "../src/core/math.ts";
import { composeScenes } from "../src/core/objects.ts";
import { type Place, placed, placedBounds, placeOf, samePlace } from "../src/core/place.ts";
import type { Scene } from "../src/core/scene.ts";

/** `n` atoms from x on, 1.1 Å apart, a residue each. */
function sceneOf(n: number, x = 0): Scene {
  const positions = Float32Array.from({ length: n * 3 }, (_, i) => [x + 1.1 * Math.floor(i / 3), 0.3, i / 7][i % 3]);
  return {
    header: { format: "vitrall-scene", version: 2, title: "t", atoms: n, bonds: 0, residues: n,
      bounds: [[x, 0, 0], [x + n, 1, 1]], box: null, categories: ["protein"],
      names: { atoms: ["CA"], residues: ["ALA"], chains: ["A"] }, arrays: {} },
    positions, elements: new Uint8Array(n).fill(6), categories: new Uint8Array(n), radii: new Float32Array(n).fill(1.7),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => i), bonds: new Uint32Array(0), atomNames: new Uint16Array(n),
    residueNames: new Uint16Array(n), residueChains: new Uint16Array(n),
    residueNumbers: Int32Array.from({ length: n }, (_, i) => i + 1),
  };
}

const THERE = placeOf([31.25, -12.5, 7.75], [0.36, -0.48, 0.48, 0.64])!;
const TURNED = placeOf([0, 3, 0], [0, 0, 1, 0])!; // half a turn about z

const near = (a: ArrayLike<number>, b: readonly number[], within = 1e-5) => {
  assert.equal(a.length, b.length);
  b.forEach((v, i) => assert.ok(Math.abs(a[i] - v) <= within, `${i}: ${a[i]}, not ${v}`));
};

test("placeOf: a quaternion of any length is made a unit one, w never negative; none of no length", () => {
  const half = Math.SQRT1_2;
  near(placeOf([1, 2, 3], [0, 0, 5, 5])!.rotation, [0, 0, half, half], 1e-15);
  near(placeOf([1, 2, 3], [0, 0, 1e300, -1e300])!.rotation, [0, 0, -half, half], 1e-15);
  near(placeOf([1, 2, 3], [1e-310, 0, 0, 0])!.rotation, [1, 0, 0, 0], 1e-15);
  assert.equal(placeOf([1, 2, 3], [0, 0, 0, -0]), null);
  assert.deepEqual(placeOf([-0, 2, 3], [-0, -0, -0, -2]), { translation: [0, 2, 3], rotation: [0, 0, 0, 1] });
});

test("placeOf: the numbers of a place already made are the very same again", () => {
  for (let k = 0; k < 500; k++) {
    const q = [1, 2, 3, 4].map((v) => Math.sin(v * 91.7 * (k + 1))) as Quat, t: Vec3 = [Math.cos(k) * 100, k, -k / 3];
    const place = placeOf(t, q)!;
    assert.deepEqual(placeOf(place.translation, place.rotation), place);
    assert.ok(samePlace(placeOf(t, q)!, place));
  }
  assert.ok(samePlace(undefined, undefined) && !samePlace(THERE, undefined) && !samePlace(undefined, THERE));
  assert.ok(!samePlace(THERE, TURNED) && !samePlace(THERE, { ...THERE, translation: [31.25, -12.5, 7.7] }));
});

test("placed: x' = R x + t, in new positions; without a place, the very ones", () => {
  const own = Float32Array.from([1, 2, 3, -4, 0, 0.5]);
  near(placed(own, TURNED), [-1, 1, 3, 4, 3, 0.5]);
  near(placed(own, placeOf([0, 0, 10], [Math.SQRT1_2, 0, 0, Math.SQRT1_2])!), [1, -3, 12, -4, -0.5, 10]); // a quarter about x
  assert.deepEqual([...own], [1, 2, 3, -4, 0, 0.5]);
  assert.equal(placed(own, undefined), own);
  assert.deepEqual(placed(own, placeOf([0, 0, 0], [0, 0, 0, 1])!), own); // turned and moved by nothing: the same numbers
});

test("placedBounds: the header's without a place, else those of the atoms placed; an atom at no number is in none", () => {
  const a = sceneOf(2), b = sceneOf(3, 50);
  assert.deepEqual(placedBounds([{ scene: a }]), a.header.bounds);
  const [lo, hi] = placedBounds([{ scene: b, place: TURNED }]);
  near(lo, [-52.2, 2.7, 2 / 7]);
  near(hi, [-50, 2.7, 8 / 7]);
  b.positions.fill(NaN, 0, 3);
  near(placedBounds([{ scene: b, place: TURNED }])[1], [-51.1, 2.7, 8 / 7]);
  const both = placedBounds([{ scene: a }, { scene: b, place: TURNED }]);
  near(both[0], [-52.2, 0, 0]);
  near(both[1], [2, 2.7, 8 / 7]);
});

/** Three objects, the first and the last sharing the atoms first in the first (a move's), the middle one its own. */
function laid(places: readonly (Place | undefined)[]): (LaidObject & { name: string })[] {
  const firsts = (at: number[]): FirstIn => ({ ids: at.map(() => 1), indices: at,
    residues: { ids: at.map(() => 1), indices: at } });
  return [{ id: 1, scene: sceneOf(3), firstIn: firsts([0, 2, 4]) }, { id: 2, scene: sceneOf(2, 20) },
    { id: 3, scene: sceneOf(2, 40), firstIn: firsts([1, 3]) }].map((o, k) =>
    ({ ...o, name: `o${k}`, ...(places[k] ? { place: places[k] } : {}) }));
}

/** Each object's atoms in the scene are its own, placed, bit for bit. */
function assertPlaced(scene: Scene, objects: readonly LaidObject[]): void {
  const layout = layoutOf(objects);
  objects.forEach((o, k) => {
    const at = placed(o.scene.positions, o.place);
    for (let i = 0; i < o.scene.header.atoms; i++) {
      const c = layout.atomOf(k, i);
      assert.deepEqual(scene.positions.slice(c * 3, c * 3 + 3), at.slice(i * 3, i * 3 + 3), `atom ${i} of object ${o.id}`);
    }
  });
  assert.deepEqual(scene.header.bounds, placedBounds(objects));
}

test("composeScenes puts each object where its place says: concatenated, with atoms moved among them, and one alone", () => {
  const own = [0, 1, 2].map((k) => ({ id: k + 1, name: `o${k}`, scene: sceneOf(k + 2, 10 * k) }));
  const objects = [own[0], { ...own[1], place: THERE }, { ...own[2], place: TURNED }];
  assertPlaced(composeScenes(objects), objects);
  const moved = laid([THERE, undefined, TURNED]);
  assertPlaced(composeScenes(moved), moved);
  const alone = composeScenes([objects[1]]), { scene } = objects[1];
  assertPlaced(alone, [objects[1]]);
  assert.notEqual(alone.positions, scene.positions);
  assert.deepEqual(scene.positions, sceneOf(3, 10).positions); // its own stay as they were
  for (const key of ["elements", "residueIndex", "bonds", "atomNames"] as const) assert.equal(alone[key], scene[key]);
  // Without a place, one alone shares its scene's.
  assert.equal(composeScenes([own[1]]).positions, own[1].scene.positions);
  assert.equal(composeScenes([own[1]]).header.bounds, own[1].scene.header.bounds);
});

test("placeObjects writes the objects asked for, wherever their atoms are, and leaves the others", () => {
  const scene = composeScenes(laid([])), objects = laid([THERE, TURNED, TURNED]);
  placeObjects(scene, objects, [0, 2]);
  assert.deepEqual(scene.positions, composeScenes(laid([THERE, undefined, TURNED])).positions);
  placeObjects(scene, objects, [1]);
  assert.deepEqual(scene.positions, composeScenes(objects).positions);
  placeObjects(scene, laid([]), [0, 1, 2]);
  assert.deepEqual(scene.positions, composeScenes(laid([])).positions);
});

test("placeFrame puts a frame where the trajectory's place says; without one, as it is", () => {
  const objects = [{ id: 1, name: "a", scene: sceneOf(2) }, { id: 2, name: "md", scene: sceneOf(3), place: THERE }];
  const scene = composeScenes(objects), before = scene.positions.slice(), frame = sceneOf(3, 70).positions;
  placeFrame(scene, 2, frame, THERE);
  assert.deepEqual([scene.positions.slice(6), scene.positions.slice(0, 6)], [placed(frame, THERE), before.slice(0, 6)]);
  placeFrame(scene, 2, frame);
  assert.deepEqual(scene.positions.slice(6), frame);
});
