// The ribbon anchor (app/framing.ts ribbonAnchors): the atom standing for each residue's ribbon, which a click on the
// ribbon picks, a redraw keeps picked, Zoom and the framing take in, and orient looks past. And the sticks uploaded with
// the atoms: the bonds and those of the metals. And what picking, orient and the framing read after each upload: the last.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAtoms, ribbonAnchors } from "../src/app/atoms.ts";
import { createPicking } from "../src/app/picking.ts";
import { Camera } from "../src/core/camera.ts";
import type { CartoonMesh } from "../src/core/cartoon.ts";
import { glassOf, sticksOf } from "../src/core/coordination.ts";
import { build, DEFAULT_STYLE, type Style } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8, P: 15 };

interface ResidueSpec {
  category: string;
  names: string[];
}

/** A scene of these residues, in order, their atoms in a row along x; an atom's element is its name's first letter. */
function sceneOf(residues: ResidueSpec[]): Scene {
  const atoms = residues.flatMap((r, k) => r.names.map((name) => ({ name, residue: k, category: r.category })));
  const n = atoms.length;
  const names = [...new Set(atoms.map((a) => a.name))];
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: names, residues: ["RES"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((_, i) => [1.5 * i, 0, 0])),
    elements: new Uint8Array(atoms.map((a) => ELEMENTS[a.name[0]] ?? 0)),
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

/** The index of the atom of this name in residue r. */
function atomOf(scene: Scene, r: number, name: string): number {
  const id = scene.header.names.atoms.indexOf(name);
  for (let i = 0; i < scene.header.atoms; i++) if (scene.residueIndex[i] === r && scene.atomNames[i] === id) return i;
  throw new Error(`no ${name} in residue ${r}`);
}

test("a protein residue's ribbon anchor is its CA; a nucleotide's its P, else its C4' (or C4*); others have none", () => {
  const scene = sceneOf([
    { category: "protein", names: ["N", "CA", "C", "O", "CB"] },
    { category: "nucleic", names: ["OP1", "P", "O5'", "C5'", "C4'", "C1'", "N9"] },
    { category: "nucleic", names: ["O5'", "C5'", "C4'", "C1'", "N9"] },
    { category: "nucleic", names: ["O5*", "C5*", "C4*", "C1*", "N9"] },
    { category: "nucleic", names: ["OP1", "C1'", "N9"] },
    { category: "ligand", names: ["C1", "C2", "O1"] },
    { category: "protein", names: ["N", "C", "O"] },
  ]);
  const anchors = ribbonAnchors(scene);
  assert.deepEqual(Array.from(anchors), [
    atomOf(scene, 0, "CA"), atomOf(scene, 1, "P"), atomOf(scene, 2, "C4'"), atomOf(scene, 3, "C4*"), -1, -1, -1,
  ]);
  // Cached per scene.
  assert.equal(ribbonAnchors(scene), anchors);
});

test("the bonds of the metals are uploaded after the bonds, once: a new style uploads no bonds again", () => {
  const scene = sceneOf([{ category: "ligand", names: ["C1", "O1"] }, { category: "ligand", names: ["N1"] }]);
  scene.bonds = new Uint32Array([0, 1]);
  scene.header.bonds = 1;
  scene.coordination = new Uint32Array([1, 2]);
  scene.elements[2] = 30;
  const uploads: number[][] = [], rods: (number[] | null)[] = [];
  let updates = 0;
  const renderer = {
    setAtoms: (_atoms: Float32Array, _colors: Uint32Array, bonds: Uint32Array, ...rest: (Uint8Array | null)[]) => {
      uploads.push(Array.from(bonds));
      rods.push(rest[4] && Array.from(rest[4]));
    },
    updateAtoms: () => { updates++; },
    setCartoon: () => undefined,
    setSelected: () => undefined,
  } as unknown as Renderer;
  const style: Style = { ...DEFAULT_STYLE, representation: "licorice" };
  const session = new Session(style, "studio");
  const atoms = createAtoms({ renderer, camera: new Camera(), session, aspect: () => 1,
    poseBrowser: () => null, loaded: () => null });
  session.install(scene);
  const installed = session.installed!, built = build(installed, style);
  atoms.renderer.setAtoms(built.atoms, built.colors, sticksOf(installed), built.sticks, null, null, null,
    glassOf(installed));
  assert.deepEqual(uploads, [[0, 1, 1, 2]]);
  // Known as the installed scene's own: what is drawn now is what was uploaded.
  assert.equal(atoms.occluders(installed, new Uint8Array(3)).length, 9);
  atoms.changeStyle({ ...style, representation: "ballstick" });
  assert.deepEqual([uploads.length, updates], [1, 1]);
  atoms.drawAtoms(installed, session.style, session.drawRules);
  assert.deepEqual(uploads.slice(1), [[0, 1, 1, 2]]);
  atoms.restyle();
  assert.deepEqual([uploads.length, updates], [2, 2]);
  installed.bonds = new Uint32Array(0); // other bonds: all of it again
  atoms.restyle();
  assert.deepEqual(uploads.slice(2), [[1, 2]]);
  assert.equal(updates, 2);
  assert.deepEqual(rods, [[0, 1], [0, 1], [1]]); // which are rods of glass, with each upload
});

test("a ligand's atoms named P or C4' anchor no ribbon: only a nucleotide's do", () => {
  const scene = sceneOf([{ category: "ligand", names: ["P", "C4'", "O1"] }]);
  assert.deepEqual(Array.from(ribbonAnchors(scene)), [-1]);
});

/** The four ways the atoms reach the renderer: a host's upload after an installation, a redraw, a frame, a pose. */
const PATHS = ["uploadAtoms", "restyle", "followFrame", "drawAtoms"] as const;
type Path = (typeof PATHS)[number];

/** A straight backbone of ten residues along x (CAs 3.8 Å apart: atoms 0 to 39, the CA second), and, 20 Å from it, two
 * atoms of a ligand (40 and 41), the second 0.2 Å behind the first. */
const RESIDUES = 10, FRONT = 40, BEHIND = 41;
function ribbonAndLigand(): Scene {
  const scene = sceneOf([...Array<ResidueSpec>(RESIDUES).fill({ category: "protein", names: ["N", "CA", "C", "O"] }),
    { category: "ligand", names: ["C1", "C2"] }]);
  for (let k = 0; k < RESIDUES; k++) {
    const x = 3.8 * k;
    scene.positions.set([x - 1.2, 0.6, 0, x, 0, 0, x + 1.2, 0.6, 0, x + 1.2, 1.8, 0], k * 12);
  }
  scene.positions.set([0, 20, 0, 0, 20, -0.2], FRONT * 3);
  return scene;
}

/**
 * The scene drawn as cartoon and uploaded, each path to take, and what is read after it. Before each path but a frame,
 * two rules are added without a redraw: one hides a residue more, the other turns the ligand's front atom translucent
 * or opaque again, by turns; before a frame, the last residue leaves the ribbon, or comes back to it.
 */
function uploading() {
  const scene = ribbonAndLigand(), n = scene.header.atoms, camera = new Camera();
  const calls = { setAtoms: 0, updateAtoms: 0 };
  const held = { cartoon: null as CartoonMesh | null };
  const renderer = {
    setAtoms: () => { calls.setAtoms++; }, updateAtoms: () => { calls.updateAtoms++; },
    setCartoon: (mesh: CartoonMesh | null) => { held.cartoon = mesh; }, setSelected: () => undefined,
    get cartoon() { return held.cartoon; }, surface: null, uploaded: () => null,
  } as unknown as Renderer;
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const atoms = createAtoms({ renderer, camera, session, aspect: () => 1,
    poseBrowser: () => null, loaded: () => null });
  const { pickAt } = createPicking({ camera, session, targetAspect: () => 1, drawnAtoms: atoms.drawnAtoms,
    drawnOpacities: atoms.drawnOpacities, renderer });
  const upload = () => {
    session.install(scene, session.rules);
    const plain = build(scene, session.style, session.drawRules);
    atoms.renderer.setAtoms(plain.atoms, plain.colors, sticksOf(scene), plain.sticks, plain.atomOpacities);
  };
  const maskOf = (indices: number[]) => Uint8Array.from({ length: n }, (_, i) => (indices.includes(i) ? 1 : 0));
  /** What the last upload drew: the residues hidden, whether the front atom is translucent and the last residue away. */
  const drawn = { hidden: [] as number[], translucent: false, away: false };
  /** The points it drew: the anchor of each residue still a ribbon, the last one's four atoms while away, the ligand. */
  const points = (): number[] => Array.from({ length: n }, (_, i) => i).filter((i) => {
    if (i >= FRONT) return true;
    const r = Math.floor(i / 4);
    return !drawn.hidden.includes(r) && (i % 4 === 1 || (r === RESIDUES - 1 && drawn.away));
  });
  const looked = () => Array.from(atoms.occluders(scene, new Uint8Array(n)));
  const at = (indices: number[]) => indices.flatMap((i) => Array.from(scene.positions.subarray(i * 3, i * 3 + 3)));
  /** The atom picked looking down −z at atom i from 30 Å, what lies before `front` cut away. */
  const picked = (i: number, front: number | null) => {
    Object.assign(camera, { rotation: [0, 0, 0, 1], target: at([i]), distance: 30, extent: 100, front });
    return pickAt(50, 50, 100, 100);
  };
  /** Take the path; the renderer is given the atoms once. */
  const take = (path: Path) => {
    const before = looked(), given = { ...calls };
    if (path === "followFrame") {
      drawn.away = !drawn.away;
      for (let i = 36; i < FRONT; i++) scene.positions[i * 3 + 2] += drawn.away ? 30 : -30;
      atoms.followFrame();
    } else {
      const residue = drawn.hidden.length ? 6 : 3, translucent = !drawn.translucent;
      session.addRule({ kind: "show", value: false }, "a residue", maskOf([0, 1, 2, 3].map((k) => residue * 4 + k)));
      session.addRule({ kind: "opacity", value: translucent ? 0.4 : 1 }, "the front atom", maskOf([FRONT]));
      assert.deepEqual(looked(), before, "nothing uploaded yet: what was uploaded before is still what is drawn");
      if (path === "uploadAtoms") upload();
      else if (path === "restyle") atoms.restyle();
      else atoms.drawAtoms(scene, session.style, session.drawRules);
      drawn.hidden.push(residue);
      drawn.translucent = translucent;
    }
    const whole = path === "uploadAtoms" || path === "drawAtoms";
    assert.deepEqual([calls.setAtoms - given.setAtoms, calls.updateAtoms - given.updateAtoms], whole ? [1, 0] : [0, 1]);
  };
  /** What is read now is of the last upload, made by this path. */
  const check = (path: Path) => {
    assert.deepEqual(looked(), at(points()), "occluders");
    // Cut by the front plane, the front atom's cap is picked while it is opaque; translucent, the opaque one's behind it.
    assert.equal(picked(FRONT, -0.05), drawn.translucent ? BEHIND : FRONT, "the opacities picking reads");
    for (const r of [1, 3, 6]) {
      assert.equal(picked(r * 4 + 1, null), drawn.hidden.includes(r) ? null : r * 4 + 1, `the ribbon picked at ${r}`);
    }
    // The bounds an installation or a pose uploaded are given again, as they are; any other upload's are built again.
    const framed = () => atoms.framedBounds(scene, session.style, session.drawRules, [[0, 0, 0], [0, 0, 0]]);
    const bounds = framed();
    assert.equal(framed() === bounds, path === "uploadAtoms" || path === "drawAtoms", "the bounds kept");
    assert.deepEqual(bounds, atoms.builtBounds(scene));
  };
  upload();
  check("uploadAtoms");
  return { take, check, session };
}

test("a frame that takes the picked atom's residue out of the ribbon, or into it, keeps it picked while it is drawn", () => {
  const NITROGEN = 36, ALPHA = 37, OTHER = 5; // of the last residue, which leaves; and the anchor of one that stays
  const { take, session } = uploading();
  let told = 0;
  session.on("pick", () => { told++; });
  const after = (picked: number) => {
    session.setPick(picked);
    told = 0;
    take("followFrame");
    return [session.picked, told];
  };
  assert.deepEqual(after(ALPHA), [ALPHA, 0]); // it leaves: the ribbon's anchor, now an atom drawn
  assert.deepEqual(after(NITROGEN), [null, 1]); // it comes back: hidden, picked no more
  assert.deepEqual(after(OTHER), [OTHER, 0]); // of a ribbon before and after
  assert.deepEqual(after(ALPHA), [null, 1]); // drawn as an atom before, it stood for no ribbon
});

test("after each upload, picking, orient's occluders and the framing read what it uploaded", () => {
  for (const path of PATHS) {
    const { take, check } = uploading();
    take(path);
    check(path);
  }
});

test("after two uploads in a row, by any two paths, they read the last one's", () => {
  for (const first of PATHS) {
    for (const second of PATHS) {
      const { take, check } = uploading();
      take(first);
      take(second);
      check(second);
    }
  }
});
