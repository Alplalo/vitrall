// What a click takes (app/picking.ts): the nearest of the four kinds drawn, between the planes, and within the margin when
// nothing is there; and the ribbon of the atoms as drawn (app/atoms.ts), over a fake renderer that holds what it is given.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAtoms } from "../src/app/atoms.ts";
import { createPicking } from "../src/app/picking.ts";
import { Camera } from "../src/core/camera.ts";
import { CARTOON, type CartoonMesh } from "../src/core/cartoon.ts";
import type { Vec3 } from "../src/core/math.ts";
import { DEFAULT_STYLE, type Style } from "../src/core/palette.ts";
import { screenPosition } from "../src/core/pick.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "ligand"], ELEMENTS: Record<string, number> = { C: 6, N: 7, O: 8 };

/** A scene of these residues, each its category and its atoms' names and places; no bonds. */
function sceneOf(residues: { category: string; atoms: [string, Vec3][] }[]): Scene {
  const atoms = residues.flatMap((r, k) => r.atoms.map(([name, at]) => ({ name, at, residue: k, category: r.category })));
  const n = atoms.length, names = [...new Set(atoms.map((a) => a.name))];
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: names, residues: ["RES"], chains: ["A"] }, arrays: {} },
    positions: new Float32Array(atoms.flatMap((a) => a.at)),
    elements: new Uint8Array(atoms.map((a) => ELEMENTS[a.name[0]])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a.category))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex: new Uint32Array(atoms.map((a) => a.residue)),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => names.indexOf(a.name))),
    residueNames: new Uint16Array(residues.length),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues.map((_, k) => k + 1)),
  };
}

const SIDE = 1000, CA = 3, FIRST = 4;
/** Pixels per Å at the target, 50 Å from the eye. */
const PX = SIDE / 2 / Math.tan((15 * Math.PI) / 180) / 50;

/**
 * A ligand's two atoms, 0 and 1, bonded, at x −1 and 1; and two residues of hidden atoms, 1 with a CA and 2 without; the
 * camera looking down −z at the middle from 50 Å. What is drawn is changed in place.
 */
function drawn() {
  const scene = sceneOf([{ category: "ligand", atoms: [["C1", [-1, 0, 0]], ["C2", [1, 0, 0]]] },
    { category: "protein", atoms: [["N", [9, 9, 0]], ["CA", [9, 8, 0]]] }, { category: "ligand", atoms: [["O1", [9, 7, 0]]] }]);
  scene.bonds = Uint32Array.of(0, 1);
  const camera = new Camera(), n = scene.header.atoms;
  Object.assign(camera, { distance: 50, extent: 25 });
  const now = { scene: scene as Scene | null, radii: [0.3, 0.3, 0, 0, 0], sticks: new Float32Array(n).fill(0.2),
    opacities: null as number[] | null, ribbon: null as CartoonMesh | null, surface: null as CartoonMesh | null };
  const { pickAt } = createPicking({ camera, session: { get installed() { return now.scene; } }, targetAspect: () => 1,
    drawnAtoms: () => new Float32Array(now.radii.flatMap((r, i) => [...scene.positions.subarray(i * 3, i * 3 + 3), r])),
    drawnOpacities: () => (now.opacities ? new Float32Array(now.opacities) : null),
    renderer: { uploaded: () => ({ atoms: new Float32Array(0), colors: new Uint32Array(0), sticks: now.sticks }),
      get cartoon() { return now.ribbon; }, get surface() { return now.surface; } } });
  /** The atom picked at (x, y), in Å from the middle at the target's depth, and this many pixels to the right. */
  const at = (x: number, y = 0, right = 0) => pickAt(SIDE / 2 + x * PX + right, SIDE / 2 - y * PX, SIDE, SIDE);
  return { now, camera, at };
}

/** A square facing the eye at this z, `half` Å to each side of (x, 0), of this residue. */
function square(z: number, residue: number, half = 3, x = 0): CartoonMesh {
  return { positions: new Float32Array([[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([i, j]) => [x + i * half, j * half, z])),
    normals: new Float32Array(12), colors: new Uint32Array(4), residues: new Uint32Array(4).fill(residue),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3), drawn: new Uint8Array(3), atomResidues: new Uint32Array(5) };
}

test("a click takes the nearest of the atoms, the sticks, the ribbon and the surface", () => {
  const { now, at } = drawn();
  assert.deepEqual([at(-1), at(-0.1), at(0.1), at(1)], [0, 0, 1, 1]); // a sphere, each half of the stick, a sphere
  now.ribbon = square(-1, 1);
  now.surface = square(-2, 2);
  assert.deepEqual([at(-0.1), at(1), at(0, 1)], [0, 1, CA]); // both behind: the ribbon's anchor beside the stick
  now.surface = square(-0.5, 2);
  assert.equal(at(0, 1), FIRST); // the surface before the ribbon: no anchor in its residue, its first atom
  now.ribbon = square(1, 1);
  assert.deepEqual([at(-0.1), at(1)], [CA, CA]); // the ribbon before them all
  now.surface = square(2, 2);
  assert.equal(at(-0.1), FIRST);
  now.surface = null;
  now.radii[1] = 1.7; // the second atom's sphere, over the first's half of the stick, reaches before the ribbon there
  assert.equal(at(-0.1), 1);
  now.ribbon = square(1.4, 1);
  assert.equal(at(-0.1), CA);
  now.ribbon = square(1.4, 7); // a residue the scene has not: not there
  assert.equal(at(-0.1), 1);
});

test("nothing before the near plane nor beyond the far one is picked, nor anything with none installed", () => {
  const { now, camera, at } = drawn();
  now.radii = [0, 0, 0, 0, 0];
  for (const kind of ["ribbon", "surface"] as const) {
    now[kind] = square(-31, 1); // the far plane is at z −30
    assert.equal(at(0), null, kind);
    now[kind] = square(-29, 1);
    assert.equal(at(0), CA, kind);
    camera.setFront(-29.5);
    assert.equal(at(0), null, kind);
    camera.setFront(null);
    now[kind] = null;
  }
  now.radii = [0.3, 0.3, 0, 0, 0];
  now.ribbon = square(1, 1);
  camera.setFront(0); // it cuts the stick and the spheres, and takes the ribbon away
  assert.deepEqual([at(-0.5), at(1)], [0, 1]);
  camera.setFront(-100); // beyond the far plane: nothing is drawn
  assert.equal(at(1), null);
  camera.setFront(null);
  now.scene = null;
  assert.equal(at(1), null);
});

test("cut by the front plane, a click picks the cap drawn there: the opaque before the translucent, the deepest in", () => {
  const { now, camera, at } = drawn();
  now.radii[1] = 1.03; // its sphere, cut through the middle, lies over the whole second half of the stick
  camera.setFront(0);
  assert.equal(at(-0.02), 0); // on its rim, the stick is the deeper there
  assert.equal(at(0.5), 1);
  now.radii[1] = 1.5;
  assert.equal(at(-0.1), 1); // deeper in the sphere than in the stick
  now.opacities = [1, 0.4, 1, 1, 1];
  assert.equal(at(-0.1), 0); // translucent, it lies behind the stick's opaque half
});

test("on nothing, the nearest thing drawn within 6 pixels is picked, whatever its kind; farther, nothing", () => {
  const { now, at } = drawn();
  const edge = 1 + 0.3; // the second atom's
  assert.deepEqual([at(edge, 0, 5), at(edge, 0, 7)], [1, null]);
  assert.deepEqual([at(-0.2, 0.2 + 5 / PX), at(0.2, 0.2 + 5 / PX), at(0.2, 0.2 + 7 / PX)], [0, 1, null]);
  now.surface = square(0, 2, 0.5, 3); // from x 2.5
  assert.deepEqual([at(2.5, 0, -5), at(2.5, 0, -7)], [FIRST, null]);
  now.surface = square(0, 2, 0.5, edge + 0.5 + 6 / PX); // 6 pixels from the atom's edge
  assert.deepEqual([at(edge, 0, 2), at(edge, 0, 4)], [1, FIRST]);
  // On something, however far behind, that is what is seen: no margin.
  now.surface = null;
  now.ribbon = square(-20, 1, 9);
  assert.equal(at(edge, 0, 2), CA);
  // Nothing drawn at all, nothing.
  now.ribbon = null;
  now.radii = [0, 0, 0, 0, 0];
  assert.equal(at(edge, 0, 2), null);
});

test("the sticks are those uploaded for the scene: another's radii, not one an atom, are none", () => {
  const { now, at } = drawn();
  now.sticks = new Float32Array(2).fill(0.2);
  assert.deepEqual([at(0.1), at(1)], [null, 1]);
  now.sticks = new Float32Array(5);
  assert.equal(at(0.1), null);
});

const CARTOON_STYLE: Style = { ...DEFAULT_STYLE, representation: "cartoon" };

/** A straight backbone of ten residues along x (CAs 3.8 Å apart: N, CA, C and O each) drawn as cartoon. */
function ribbon() {
  const scene = sceneOf(Array.from({ length: 10 }, (_, k) => {
    const x = 3.8 * k;
    return { category: "protein", atoms: [["N", [x - 1.2, 0.6, 0]], ["CA", [x, 0, 0]], ["C", [x + 1.2, 0.6, 0]],
      ["O", [x + 1.2, 1.8, 0]]] };
  }));
  const held = { cartoon: null as CartoonMesh | null, sticks: new Float32Array(0) as Float32Array };
  const renderer = { setCartoon: (mesh: CartoonMesh | null) => { held.cartoon = mesh; }, setSelected: () => undefined,
    setAtoms: () => undefined, updateAtoms: (_atoms: unknown, _colors: unknown, sticks: Float32Array) => { held.sticks = sticks; },
    get cartoon() { return held.cartoon; }, surface: null, uploaded: () => held } as unknown as Renderer;
  const camera = new Camera(), session = new Session({ ...DEFAULT_STYLE, representation: "spacefill" }, "studio");
  const atoms = createAtoms({ renderer, camera, session, aspect: () => 16 / 9, poseBrowser: () => null, loaded: () => null });
  session.install(scene);
  atoms.changeStyle(CARTOON_STYLE);
  assert.ok(held.cartoon?.drawn.every((d) => d === 1));
  const { pickAt } = createPicking({ camera, session, targetAspect: () => 16 / 9, drawnAtoms: atoms.drawnAtoms,
    drawnOpacities: atoms.drawnOpacities, renderer });
  return { scene, atoms, camera, session, pickAt };
}

test("a click on the ribbon picks its residue's CA; off it, nothing; a residue shown as atoms, its atom", () => {
  const { scene, atoms, camera, session, pickAt } = ribbon();
  atoms.zoomTo(scene, new Uint8Array(scene.header.atoms).fill(1));
  const W = 1600, H = 900;
  const at = (i: number) => {
    const p = screenPosition(camera, scene.positions.subarray(i * 3, i * 3 + 3), W, H, 16 / 9);
    assert.ok(p);
    return p;
  };
  for (const k of [1, 4, 8]) {
    const ca = k * 4 + 1, [x, y] = at(ca);
    assert.equal(pickAt(x, y, W, H), ca, `residue ${k}`);
  }
  assert.equal(pickAt(5, 5, W, H), null);
  // Residue 4's atoms shown as spacefill (a rule): its CA is picked as a sphere, the ribbon's ends beside it unhit.
  const residue4 = new Uint8Array(scene.header.atoms);
  for (let i = 16; i < 20; i++) residue4[i] = 1;
  atoms.addRuleOn({ kind: "representation", value: "spacefill" }, "resi 5", residue4);
  assert.ok(session.rules.length === 1);
  const [x, y] = at(4 * 4 + 1);
  assert.equal(pickAt(x, y, W, H), 4 * 4 + 1);
});

test("zoomed into the ribbon, its near side before the near plane: the click goes through to its far side", () => {
  const { camera, pickAt } = ribbon();
  // Looking down −z at residue 4's CA from 0.01 Å above its tube: the near plane (0.05 Å) cuts the tube's near side.
  camera.rotation = [0, 0, 0, 1];
  camera.target = [3.8 * 4, 0, 0];
  camera.distance = CARTOON.coilRadius + 0.01;
  assert.equal(camera.clip()[0], 0.05);
  assert.equal(pickAt(800, 450, 1600, 900), 4 * 4 + 1);
});
