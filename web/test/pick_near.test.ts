// What is drawn nearest a point of the canvas that is on nothing (core/pick_near.ts): within the margin and beyond it, the
// nearest of two, a stick's nearer atom, a mesh's edges, and what the front plane cuts, measured against the rays' own hits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { quatAxisAngle, type Vec3 } from "../src/core/math.ts";
import { pickAtom, pickRay, screenPosition, viewDirection } from "../src/core/pick.ts";
import { type Drawn, pickNear } from "../src/core/pick_near.ts";
import { pickStick, type StickScene } from "../src/core/pick_sticks.ts";

const SIDE = 1000, none = new Uint32Array(0);
/** Pixels per unit on the plane 1 Å from the eye: a ball of radius r at distance d reaches FOCAL · r / √(d² − r²). */
const FOCAL = SIDE / 2 / Math.tan((15 * Math.PI) / 180);

/** Looking down −z at the origin, from 50 Å unless said otherwise. */
function camera(distance = 50, extent = 25): Camera {
  const c = new Camera();
  c.distance = distance;
  c.extent = extent;
  return c;
}

/** Atoms at these places, drawn with these radii, and these pairs as sticks, whole or partial. */
function shown(places: Vec3[], { ball = 0.2, stick = 0, bonds = none, partial = none, meshes = [] as Drawn["meshes"] } = {}): Drawn {
  const scene: StickScene = { positions: new Float32Array(places.flat()), elements: new Uint8Array(places.length).fill(6), bonds,
    partial };
  return { scene, atoms: new Float32Array(places.flatMap((p) => [...p, ball])), meshes,
    sticks: stick ? new Float32Array(places.length).fill(stick) : null };
}
const near = (c: Camera, x: number, y: number, drawn: Drawn, margin = 6) =>
  pickNear(c, { x, y, width: SIDE, height: SIDE, aspect: 1 }, drawn, margin);
const atom = (index: number) => ({ kind: "atom", index }), residue = (index: number) => ({ kind: "residue", index });

test("a sphere is picked up to the margin from its edge, and no farther; nothing drawn, nothing", () => {
  const c = camera(), drawn = shown([[0, 0, 0]], { ball: 1 }), edge = 500 + FOCAL / Math.sqrt(50 ** 2 - 1);
  assert.deepEqual(near(c, edge + 0.1, 500, drawn), atom(0));
  assert.deepEqual(near(c, edge + 5.9, 500, drawn), atom(0));
  assert.equal(near(c, edge + 6.1, 500, drawn), null);
  assert.deepEqual(near(c, 500, edge + 5.9, drawn), atom(0));
  assert.equal(near(c, 500, edge + 0.1, drawn, 0), null);
  assert.equal(near(c, 500, 500, shown([])), null);
  assert.equal(near(c, edge + 1, 500, shown([[0, 0, 0]], { ball: 0 })), null); // hidden
});

test("of two the nearer on the canvas is picked, whatever their depths; as near, the first", () => {
  const c = camera(), edge = (x: number, z: number, r: number) => 500 + FOCAL * x / (50 - z) + FOCAL * r / (50 - z);
  const left = edge(-1, 10, 0.2), drawn = shown([[-1, 0, 10], [-0.3, 0, -10]]); // the one 40 Å away, the other 60
  const right = 500 - FOCAL * 0.3 / 60 - FOCAL * 0.2 / 60; // the other's near edge
  assert.ok(right - left > 4 && right - left < 40);
  assert.deepEqual(near(c, left + 1, 500, drawn, 50), atom(0));
  assert.deepEqual(near(c, right - 1, 500, drawn, 50), atom(1));
  assert.deepEqual(near(c, 500, 500, shown([[1, 0, 0], [-1, 0, 0]]), 50), atom(0));
});

test("beside a stick, the atom of its nearer half", () => {
  const c = camera(), drawn = shown([[-1, 0, 0], [1, 0, 0]], { stick: 0.2, bonds: Uint32Array.of(0, 1) });
  const beside = 500 - FOCAL * 0.2 / 50;
  assert.deepEqual([480, 495, 505, 520].map((x) => near(c, x, beside - 4, drawn)), [atom(0), atom(0), atom(1), atom(1)]);
  assert.equal(near(c, 505, beside - 6.2, drawn), null);
  assert.equal(near(c, 500, beside - 4, { ...drawn, sticks: null }), null);
  // A ball beside it, nearer on the canvas, comes first.
  const three = shown([[-1, 0, 0], [1, 0, 0], [0.1, 0.6, 0]], { stick: 0.2, bonds: Uint32Array.of(0, 1) });
  assert.deepEqual(near(c, 503, 500 - FOCAL * 0.35 / 50, three), atom(2));
});

/** How far the nearest thing is, by the margin that first takes it. */
function gap(c: Camera, x: number, y: number, drawn: Drawn): number {
  let lo = 0, hi = 60;
  assert.ok(near(c, x, y, drawn, hi), "nothing within 60 pixels");
  for (let step = 0; step < 30; step++) {
    const middle = (lo + hi) / 2;
    if (near(c, x, y, drawn, middle)) hi = middle;
    else lo = middle;
  }
  return hi;
}

test("the distance is to the edge of what a ray hits: anywhere in the picture, turned, tilted and cut by the front plane", () => {
  const bond = { stick: 0.4, ball: 0.4, bonds: Uint32Array.of(0, 1) };
  const dashes = { stick: 0.24, ball: 0.05, partial: Uint32Array.of(0, 1) }; // their flat ends beyond the atoms' spheres
  const cases: [string, Drawn, number | null, Vec3, number?][] = [
    ["a ball far off the middle", shown([[8, 7, 6]], { ball: 1.7 }), null, [8, 7, 6]],
    ["a ball cut", shown([[3, 2, 1]], { ball: 1.7 }), 0.3, [3, 2, 1]],
    ["a stick tilted", shown([[-1, 1, -1.2], [1, -0.5, 1.2]], bond), null, [0, 0.25, 0]],
    ["a stick cut across", shown([[-1, 1, -1.2], [1, -0.5, 1.2]], bond), 0.2, [0, 0.25, 0]],
    ["a stick cut along", shown([[-1, 1, 0.3], [1, -0.5, 0.3]], bond), 0, [0, 0.25, 0]],
    ["a stick foreshortened, from near", shown([[-0.1, 0, -0.8], [0.1, 0, 0.8]], { ...bond, stick: 0.24, ball: 0.24 }), null, [0, 0, 0], 6],
    ["a partial bond", shown([[-1, 0, 0.5], [1, 0, -0.5]], dashes), null, [0, 0, 0], 20],
    ["a partial bond cut", shown([[-1, 0, 0.5], [1, 0, -0.5]], dashes), 0.1, [0.3, 0, -0.15], 20],
  ];
  for (const [name, drawn, front, middle, distance] of cases) {
    for (const turn of [0, 0.4]) {
      const c = camera(distance);
      if (front === null || name === "a ball cut") c.rotation = quatAxisAngle([0.3, 1, 0.2], turn);
      if (front !== null) c.setFront(front);
      const [n] = c.clip(), forward = viewDirection(c), cut = front !== null;
      const hit = (x: number, y: number) => {
        const ray = pickRay(c, x, y, SIDE, SIDE, 1);
        return pickAtom(ray, drawn.scene.positions, drawn.atoms, n, forward, cut) !== null
          || (drawn.sticks !== null && pickStick(ray, drawn.scene, drawn.atoms, drawn.sticks, { near: n, forward, cut }) !== null);
      };
      const on = (x: number, y: number, r: number) => Array.from({ length: 720 }, (_, k) => (k * Math.PI) / 360)
        .some((angle) => hit(x + r * Math.cos(angle), y + r * Math.sin(angle)));
      // From its middle, or that of the plane's cut of it, outward until nothing is hit, then 5 pixels more.
      const seen = new Camera();
      Object.assign(seen, { ...c, front: null });
      const from = screenPosition(seen, middle, SIDE, SIDE, 1)!;
      let measured = 0;
      for (let k = 0; k < 12; k++) {
        const way = [Math.cos(k * Math.PI / 6), Math.sin(k * Math.PI / 6)];
        let r = 300;
        while (r > 0 && !hit(from[0] + way[0] * r, from[1] + way[1] * r)) r -= 0.5;
        if (r <= 0) continue;
        const x = from[0] + way[0] * (r + 5), y = from[1] + way[1] * (r + 5), got = gap(c, x, y, drawn);
        assert.ok(on(x, y, got + 0.3), `${name}, turned ${turn}, side ${k}: ${got} is short`);
        assert.ok(!on(x, y, got - 0.3), `${name}, turned ${turn}, side ${k}: ${got} is long`);
        measured++;
      }
      assert.ok(measured >= 6, `${name}: only ${measured} sides`);
    }
  }
});

test("between a partial bond's dashes, the dash within the margin on either side; in the middle of a wider gap, nothing", () => {
  const c = camera(10, 4), bond = { ball: 0.24, stick: 0.24, partial: Uint32Array.of(0, 1) };
  const drawn = shown([[-1.5, 0, 0], [1.5, 0, 0]], bond); // the gap in the middle is some 22 pixels wide
  assert.equal(near(c, 500, 500, drawn), null);
  assert.deepEqual([near(c, 491, 500, drawn), near(c, 509, 500, drawn)], [atom(0), atom(1)]);
  const half = FOCAL * 0.06 / 10.24; // to the far rim of the dash's end
  assert.ok(Math.abs(gap(c, 500, 500, drawn) - half) < 0.05);
});

test("a stick seen nearly end-on, from near, is picked a few pixels beside its silhouette", () => {
  const c = camera(6, 4), drawn = shown([[-0.1, 0, -0.8], [0.1, 0, 0.8]], { ball: 0.24, stick: 0.24, bonds: Uint32Array.of(0, 1) });
  const ray = pickRay(c, 472, 568, SIDE, SIDE, 1), planes = { near: c.clip()[0], forward: viewDirection(c), cut: false };
  assert.ok(pickStick(ray, drawn.scene, drawn.atoms, drawn.sticks!, planes));
  assert.ok(near(c, 472, 572, drawn));
});

/** A triangle of these corners, each of a residue of its own from 3 on. */
const triangle = (corners: Vec3[]): Drawn["meshes"][number] => ({ positions: new Float32Array(corners.flat()),
  indices: Uint32Array.of(0, 1, 2), residues: Uint32Array.of(3, 4, 5) });

test("what lies off the canvas is not picked from within it; what comes into it is, measured to what the canvas holds", () => {
  const c = camera(10, 4), scale = FOCAL / 10;
  /** The place at the target's depth drawn at this pixel. */
  const place = (x: number, y: number): Vec3 => [(x - 500) / scale, (500 - y) / scale, 0];
  assert.equal(near(c, 1, 500, shown([[-4.459, 0, 0]], { ball: 1.7 })), null); // it ends some 3 pixels before the canvas
  assert.deepEqual(near(c, 5, 500, shown([[-4.42, 0, 0]], { ball: 1.7 })), atom(0));
  const stick = (x: number) => shown([place(x, 400), place(x, 600)], { ball: 0.01, stick: 0.01, bonds: Uint32Array.of(0, 1) });
  assert.deepEqual([near(c, 1, 450, stick(-3)), near(c, 5, 450, stick(1))], [null, atom(0)]);
  const mesh = (...corners: Vec3[]) => shown([], { meshes: [triangle(corners)] });
  assert.equal(near(c, 1, 500, mesh(place(-200, 500), place(-3, 400), place(-3, 600))), null);
  assert.ok(near(c, 5, 500, mesh(place(-200, 500), place(1, 400), place(1, 600))));
  // Its edge passes nearest at a place off the canvas, and comes into it 4 pixels below: √17 away.
  const slanted = mesh(place(-4, 500), place(60, 564), place(-4, 700));
  assert.ok(Math.abs(gap(c, 1, 500, slanted) - Math.sqrt(17)) < 0.01);
});

test("beside a mesh, the residue of its nearest edge's nearer vertex; after an atom as near", () => {
  const c = camera(), drawn = shown([], { meshes: [triangle([[0, 0, 0], [2, 0, 0], [2, 2, 0]])] }), px = FOCAL / 50;
  assert.deepEqual(near(c, 500 + 0.3 * px, 505, drawn), residue(3));
  assert.deepEqual(near(c, 500 + 1.7 * px, 505, drawn), residue(4));
  assert.equal(near(c, 500 + 1.7 * px, 506.1, drawn), null);
  assert.deepEqual(near(c, 500 + 2 * px + 5, 500 - 1.7 * px, drawn), residue(5));
  const other = triangle([[0, -0.2, 0], [2, -0.2, 0], [2, -2, 0]]); // the nearer of two meshes
  assert.deepEqual(near(c, 500 + 0.3 * px, 500 + 0.15 * px, { ...drawn, meshes: [...drawn.meshes, { ...other,
    residues: Uint32Array.of(6, 7, 8) }] }), residue(6));
});

test("a mesh the front plane cuts is measured to the cut; all of it before the plane, or beyond the far one, is not there", () => {
  const c = camera();
  // It rises from z −4 at the left to z 4 at the right: the plane at the target leaves its left half, to x 0.
  const drawn = shown([], { meshes: [triangle([[-4, -4, -4], [-4, 4, -4], [4, 0, 4]])] });
  c.setFront(0);
  const taken = near(c, 505, 500, drawn);
  assert.ok(taken?.kind === "residue" && taken.index < 5, "the cut's middle, far from every corner");
  assert.equal(near(c, 507, 500, drawn), null);
  c.setFront(-6);
  assert.equal(near(c, 495, 500, drawn, 400), null);
  c.setFront(null);
  assert.equal(near(c, 505, 500, shown([[0, 0, -40]], { meshes: [triangle([[0, 0, -40], [2, 0, -40], [2, 2, -40]])] }), 400), null);
});
