// Picking the sticks (core/pick_sticks.ts): each half, a metal's rod, those not drawn, a partial bond's dashes, and what
// the front plane cuts, as gpu/shaders/cylinders.wgsl draws them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Vec3 } from "../src/core/math.ts";
import { before, DASH, DASH_GAP, DASHES_A_HALF, type Hit, LONGEST_BOND, pickStick, ROD_RADIUS, type StickScene }
  from "../src/core/pick_sticks.ts";

const FORWARD: Vec3 = [0, 0, -1], ZINC = 30;
/** The ray down −z through (x, y), from 50 Å before the origin. */
const down = (x: number, y = 0) => ({ origin: [x, y, 50] as Vec3, direction: FORWARD });

/** Atoms at these places, carbons bonded in a row two by two unless said otherwise, drawn with these radii; looked at along
 * each ray. */
function drawn(places: Vec3[], more: Partial<StickScene> = {}, { ball = 0.2, stick = 0.2 } = {}) {
  const scene: StickScene = { positions: new Float32Array(places.flat()), elements: new Uint8Array(places.length).fill(6),
    bonds: Uint32Array.from(places.keys()), ...more };
  const atoms = new Float32Array(places.flatMap((p) => [...p, ball])), sticks = new Float32Array(places.length).fill(stick);
  const pick = (ray: { origin: Vec3; direction: Vec3 }, near = 1, cut = false, opacities: number[] | null = null) =>
    pickStick(ray, scene, atoms, sticks, { near, forward: ray.direction, cut }, opacities);
  return { scene, atoms, sticks, pick, atomAt: (x: number, y = 0) => pick(down(x, y))?.atom ?? null };
}
const close = (got: number | undefined, want: number) => assert.ok(Math.abs(got! - want) < 1e-6, `${got}, not ${want}`);

test("a click on a stick picks the atom of the half it is on, where the ray enters it; beside it and past its ends, none", () => {
  const { pick, atomAt } = drawn([[-1, 0, 0], [1, 0, 0]]);
  assert.deepEqual([-0.99, -0.5, -0.01, 0.01, 0.5, 0.99].map((x) => atomAt(x)), [0, 0, 0, 1, 1, 1]);
  close(pick(down(0.5))?.distance, 49.8);
  close(pick(down(0.5, 0.12))?.distance, 50 - 0.16);
  assert.deepEqual([atomAt(0.5, 0.19), atomAt(0.5, 0.21), atomAt(1.01), atomAt(-1.01)], [1, null, null, null]);
  // Seen end-on it is an open tube: what closes it is its atom's sphere.
  assert.equal(pick({ origin: [50, 0, 0], direction: [-1, 0, 0] }), null);
});

test("a stick is as thick as the thinner of its two atoms' sticks, and not drawn without one or with an atom hidden", () => {
  const { atoms, sticks, atomAt } = drawn([[-1, 0, 0], [1, 0, 0]]);
  sticks[1] = 0.1;
  assert.deepEqual([atomAt(-0.5, 0.09), atomAt(-0.5, 0.11)], [0, null]);
  sticks[1] = 0;
  assert.equal(atomAt(-0.5), null);
  sticks[1] = 0.2;
  atoms[7] = 0;
  assert.equal(atomAt(-0.5), null);
});

test("a metal's bond, of the bonds or of the coordination, is a rod: 0.6 as thick, translucent, picked by its halves", () => {
  const places: Vec3[] = [[-1, 0, 0], [1, 0, 0]], pair = Uint32Array.of(0, 1);
  const elements = Uint8Array.of(7, ZINC);
  for (const more of [{ bonds: pair, elements }, { bonds: new Uint32Array(0), coordination: pair, elements }]) {
    const { pick, atomAt } = drawn(places, more);
    assert.deepEqual([atomAt(-0.5), atomAt(0.5), atomAt(0.5, 0.11), atomAt(0.5, 0.13)], [0, 1, 1, null]);
    assert.equal(pick(down(0.5))?.glass, true);
  }
});

test("a stick over 6 Å is not drawn, so not picked, unless the person put it by hand", () => {
  const far: Vec3[] = [[-3.1, 0, 0], [3.1, 0, 0]];
  assert.equal(drawn(far).atomAt(1), null);
  assert.equal(drawn([[-2.9, 0, 0], [2.9, 0, 0]]).atomAt(1), 1);
  for (const asked of [Uint32Array.of(0, 1), Uint32Array.of(1, 0)]) assert.equal(drawn(far, { asked }).atomAt(1), 1);
  assert.equal(drawn([...far, [9, 9, 9]], { bonds: Uint32Array.of(0, 1), asked: Uint32Array.of(1, 2) }).atomAt(1), null);
  const partial = Uint32Array.of(0, 1), none = new Uint32Array(0);
  assert.equal(drawn(far, { bonds: none, partial }).atomAt(0.2), null);
  assert.equal(drawn(far, { bonds: none, partial, asked: partial }).atomAt(0.2), 1);
});

test("a partial bond is picked by its dashes, each of the atom of its half; between them what is behind shows", () => {
  const { pick, atomAt } = drawn([[-1.5, 0, 0], [1.5, 0, 0]], { bonds: new Uint32Array(0), partial: Uint32Array.of(0, 1) });
  // From the middle: a gap to 0.06, a dash to 0.21, a gap to 0.33, a dash to 0.48…; the last cut at the atom.
  assert.deepEqual([0, 0.05, 0.07, 0.2, 0.22, 0.32, 0.34, 1.45, 1.51].map((x) => atomAt(x)),
    [null, null, 1, 1, null, null, 1, 1, null]);
  assert.deepEqual([-0.05, -0.07, -0.2, -0.22, -0.34].map((x) => atomAt(x)), [null, 0, 0, null, 0]);
  // Its flat ends are drawn: end-on it is met at the last dash's, at its atom.
  const end = pick({ origin: [50, 0.1, 0], direction: [-1, 0, 0] });
  assert.equal(end?.atom, 1);
  close(end?.distance, 48.5);
  // A longer one's dashes are stretched to reach the atoms.
  const long = drawn([[-2.5, 0, 0], [2.5, 0, 0]], { bonds: new Uint32Array(0), partial: Uint32Array.of(0, 1) });
  const by = 2.5 / 1.83;
  assert.deepEqual([0.05 * by, 0.07 * by, 0.2 * by, 0.22 * by, 2.49].map((x) => long.atomAt(x)), [null, 1, 1, null, 1]);
});

test("the front plane cuts a stick to its cap, picked by the half there; what lies before the plane is not picked", () => {
  const along: Vec3[] = [[0, 0, 0], [0, 0, 4]]; // from the target towards the eye
  for (const [z, atom] of [[1, 0], [3, 1]]) {
    const hit = drawn(along).pick(down(0.1), 50 - z, true);
    assert.deepEqual([hit?.atom, hit?.distance, hit?.cap], [atom, 50 - z, true]);
    close(hit?.power, 0.1 ** 2 - 0.2 ** 2);
    assert.equal(drawn(along).pick(down(0.21), 50 - z, true), null);
  }
  // Lying along the plane: cut through, just before it, and all of it before it.
  const across = (z: number) => drawn([[-1, 0, z], [1, 0, z]]).pick(down(0.5), 50, true);
  assert.deepEqual([across(-0.1)?.cap, across(0.1)?.cap, across(0.3), across(-0.3)?.cap], [true, true, null, false]);
  // Without the front plane, one with an end before the near plane is not drawn at all.
  assert.equal(drawn(along).pick(down(0.1), 49, false), null);
  assert.equal(drawn([[-1, 0, 0], [1, 0, 3]]).pick(down(-0.9), 48, false), null);
  assert.equal(drawn([[-1, 0, 0], [1, 0, 1]]).pick(down(-0.9), 48, false)?.atom, 0);
});

test("of two caps the point is picked on the one it lies deepest in, an opaque one before a translucent one", () => {
  const { pick } = drawn([[0, 0, 0], [0, 0, 4], [0.2, 0, 0], [0.2, 0, 4]]);
  assert.equal(pick(down(0.08), 49, true)?.atom, 0);
  assert.equal(pick(down(0.12), 49, true)?.atom, 2);
  assert.equal(pick(down(0.1), 49, true)?.atom, 0); // as deep in both: the first drawn
  assert.equal(pick(down(0.08), 49, true, [0.4, 0.4, 1, 1])?.atom, 2);
  assert.equal(pick(down(0.12), 49, true, [0.4, 0.4, 0.4, 0.4])?.atom, 0); // the first drawn
  assert.equal(pick(down(0.12), 49, true, [1, 0.4])?.atom, 2); // not one per atom: all opaque
});

test("of two sticks the nearer is picked, and of equal hits the one before stays", () => {
  assert.equal(drawn([[-1, 0, 0], [1, 0, 0], [0.5, -1, 3], [0.5, 1, 3]]).atomAt(0.5, 0.1), 3);
  const at = (more: Partial<Hit>): Hit => ({ atom: 0, distance: 5, cap: false, power: 0, glass: false, ...more });
  assert.equal(before(at({ distance: 4 }), at({})), true);
  assert.equal(before(at({}), at({})), false);
  assert.equal(before(at({ cap: true, power: -1 }), at({ cap: true, power: -1 })), false);
  assert.equal(before(at({ cap: true, power: -2 }), at({ cap: true, power: -1 })), true);
  assert.equal(before(at({ cap: true, power: -2, glass: true }), at({ cap: true, power: -1 })), false);
});

test("the lengths are the shader's", () => {
  const shader = readFileSync(new URL("../src/gpu/shaders/cylinders.wgsl", import.meta.url), "utf8");
  for (const [name, value] of Object.entries({ LONGEST_BOND: LONGEST_BOND.toFixed(1), "ROD_RADIUS: f32": ROD_RADIUS,
    "DASH: f32": DASH, "DASH_GAP: f32": DASH_GAP, "DASHES_A_HALF: f32": DASHES_A_HALF.toFixed(1) })) {
    assert.ok(shader.includes(`const ${name} = ${value};`), name);
  }
});
