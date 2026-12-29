// The view's cartoon uploads (app/atoms.ts) against a fake renderer: no mesh when nothing is cartoon, a rebuild on a
// trajectory frame, licorice for a residue the cartoon gives no geometry (in the atoms uploaded on installing a scene
// too, and in the bounds an opening frames), a new scene's cartoon in new buffers, one upload per pose, Zoom on the
// ribbons' CAs, a picked atom a frame hides unpicked, Frame pose after a frame and the clipping after an object added.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAtoms } from "../src/app/atoms.ts";
import { Camera } from "../src/core/camera.ts";
import { cartoonMesh, type CartoonMesh, SELECTED_ALPHA, selectionAlphas, UNSELECTED_ALPHA }
  from "../src/core/cartoon.ts";
import { build, DEFAULT_STYLE, type Style } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { SS_HELIX, secondaryStructure } from "../src/core/secondary.ts";
import { selectAtoms } from "../src/core/select.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { Commands } from "../src/session/commands.ts";
import { registerLabelCommands } from "../src/session/label_commands.ts";
import { reachBounds } from "../src/session/pose_browser.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8 };

type Vec = [number, number, number];

interface ResidueSpec {
  resn: string;
  resi: number;
  chain: string;
  category: string;
  atoms: { name: string; at: Vec }[];
}

/**
 * A scene of these residues, in order; an atom's element is its name's first letter. Each atom is bonded to the one
 * before it in its residue: an atom alone in its residue has no bond.
 */
function sceneOf(residues: ResidueSpec[]): Scene {
  const atoms = residues.flatMap((r, k) => r.atoms.map((a) => ({ ...a, residue: k, category: r.category })));
  const n = atoms.length;
  const table = (values: string[]) => [...new Set(values)];
  const atomTable = table(atoms.map((a) => a.name));
  const residueTable = table(residues.map((r) => r.resn));
  const chainTable = table(residues.map((r) => r.chain));
  const bonds = atoms.flatMap((a, i) => i > 0 && atoms[i - 1].residue === a.residue ? [i - 1, i] : []);
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: bonds.length / 2, residues: residues.length,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a.at)),
    elements: new Uint8Array(atoms.map((a) => ELEMENTS[a.name[0]] ?? 0)),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a.category))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex: new Uint32Array(atoms.map((a) => a.residue)),
    bonds: new Uint32Array(bonds),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a.name))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r.resn))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r.chain))),
    residueNumbers: new Int32Array(residues.map((r) => r.resi)),
  };
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const deg = Math.PI / 180;

/** The atom D from internal coordinates: |CD| = bond, angle BCD, dihedral ABCD (degrees). */
function place(a: Vec, b: Vec, c: Vec, bond: number, angle: number, dihedral: number): Vec {
  const bc = unit(sub(c, b)), nrm = unit(cross(sub(b, a), bc)), m = cross(nrm, bc);
  const d0 = -bond * Math.cos(angle * deg);
  const d1 = bond * Math.sin(angle * deg) * Math.cos(dihedral * deg);
  const d2 = bond * Math.sin(angle * deg) * Math.sin(dihedral * deg);
  return [0, 1, 2].map((k) => c[k] + d0 * bc[k] + d1 * m[k] + d2 * nrm[k]) as Vec;
}

/** An ideal α-helix of alanines in this chain: N, CA, C, O and CB each (five atoms, the CA second). */
function helix(count: number, chain = "A", shift: Vec = [0, 0, 0]): ResidueSpec[] {
  const out: ResidueSpec[] = [];
  let n: Vec = [0, 0, 0], ca: Vec = [1.458, 0, 0];
  let c: Vec = [1.458 - 1.525 * Math.cos(111.2 * deg), 1.525 * Math.sin(111.2 * deg), 0];
  const moved = (v: Vec): Vec => [v[0] + shift[0], v[1] + shift[1], v[2] + shift[2]];
  for (let k = 0; k < count; k++) {
    if (k > 0) {
      const next = place(n, ca, c, 1.329, 116.2, -47);
      const nextCa = place(ca, c, next, 1.458, 121.7, 180);
      const nextC = place(c, next, nextCa, 1.525, 111.2, -57);
      [n, ca, c] = [next, nextCa, nextC];
    }
    const o = place(n, ca, c, 1.231, 120.5, -47 + 180);
    const cb = place(c, n, ca, 1.53, 110.5, -122.5);
    out.push({ resn: "ALA", resi: k + 1, chain, category: "protein", atoms: [{ name: "N", at: moved(n) },
      { name: "CA", at: moved(ca) }, { name: "C", at: moved(c) }, { name: "O", at: moved(o) },
      { name: "CB", at: moved(cb) }] });
  }
  return out;
}

const HELIX = 12;
const CARTOON_STYLE: Style = { ...DEFAULT_STYLE, representation: "cartoon" };
/** The default style as spacefill: nothing set to cartoon. */
const SPACEFILL: Style = { ...DEFAULT_STYLE, representation: "spacefill" };

/**
 * The atoms as drawn over a fake renderer recording the cartoons set and the atoms set and updated, on a session
 * whose base style is spacefill (nothing drawn as cartoon until a test asks for it).
 */
function view(scene: Scene) {
  const cartoons: (CartoonMesh | null)[] = [];
  const updates: { atoms: Float32Array; sticks: Float32Array }[] = [];
  const uploads: { atoms: Float32Array; sticks: Float32Array }[] = [];
  const renderer = {
    setCartoon: (mesh: CartoonMesh | null) => { cartoons.push(mesh); },
    updateAtoms: (atoms: Float32Array, _colors: Uint32Array, sticks: Float32Array) => { updates.push({ atoms, sticks }); },
    setAtoms: (atoms: Float32Array, _colors: Uint32Array, _bonds: Uint32Array, sticks: Float32Array) => {
      uploads.push({ atoms, sticks });
    },
    setSelected: () => undefined,
  } as unknown as Renderer;
  const camera = new Camera();
  const session = new Session({ ...SPACEFILL }, "studio");
  const atoms = createAtoms({ renderer, camera, session, aspect: () => 16 / 9,
    poseBrowser: () => null, loaded: () => null });
  session.install(scene);
  return { atoms, session, camera, cartoons, updates, uploads };
}

test("a residue drawn as its ribbon alone keeps its label, which goes with it as it is hidden, and comes back", () => {
  const { atoms, session } = view(sceneOf(helix(HELIX))), commands = new Commands();
  const labels = registerLabelCommands(commands, { session, drawnAtoms: atoms.drawnAtoms, drawnRibbons: atoms.drawnRibbons });
  assert.deepEqual(commands.dispatch("label resi 5-6", "console"), { ok: true, text: "label · 2 residues" });
  const hidden = () => labels.drawn().hidden.map((l) => l.text);
  const scene = session.installed!, five = selectAtoms(scene, "resi 5");
  assert.deepEqual([atoms.drawnRibbons(scene), hidden()], [null, []]);
  atoms.changeStyle(CARTOON_STYLE);
  assert.equal(atoms.drawnAtoms(scene)[4 * 5 * 4 + 3], 0); // the atoms themselves are not drawn
  assert.deepEqual([atoms.drawnRibbons(scene)![4], hidden()], [1, []]);
  const { seen } = labels.drawn();
  atoms.followFrame(); // a frame that draws the same residues finds nothing again
  assert.equal(labels.drawn().seen, seen);
  atoms.addRuleOn({ kind: "show", value: false }, "resi 5", five);
  assert.deepEqual(hidden(), ["Ala 5"]);
  atoms.addRuleOn({ kind: "show", value: true }, "resi 5", five);
  assert.deepEqual(hidden(), []);
});

test("nothing is cartoon: no mesh is built or set, and a frame rebuilds nothing", () => {
  const { atoms, cartoons, updates } = view(sceneOf(helix(HELIX)));
  atoms.restyle();
  atoms.changeStyle({ ...DEFAULT_STYLE, representation: "licorice" });
  atoms.followFrame();
  assert.equal(cartoons.length, 0);
  assert.equal(updates.length, 2);
});

test("style cartoon sets the mesh, another style removes it, hiding everything too", () => {
  const { atoms, session, cartoons } = view(sceneOf(helix(HELIX)));
  atoms.changeStyle(CARTOON_STYLE);
  assert.equal(cartoons.length, 1);
  const mesh = cartoons[0]!;
  assert.ok(mesh.indices.length > 0);
  assert.deepEqual(Array.from(mesh.drawn), Array(HELIX).fill(1));
  atoms.changeStyle({ ...DEFAULT_STYLE, representation: "spacefill" });
  assert.equal(cartoons.length, 2);
  assert.equal(cartoons[1], null);
  atoms.changeStyle(CARTOON_STYLE);
  assert.ok(cartoons[2]);
  atoms.addRuleOn({ kind: "show", value: false }, "all", new Uint8Array(session.installed!.header.atoms).fill(1));
  assert.equal(cartoons.at(-1), null);
});

test("a scene installed under style cartoon is drawn with its cartoon; one without protein removes it", () => {
  const { session, cartoons } = view(sceneOf(helix(HELIX)));
  session.setStyle(CARTOON_STYLE);
  session.install(sceneOf(helix(HELIX)));
  assert.equal(cartoons.length, 1);
  assert.ok(cartoons[0]);
  session.install(sceneOf([{ resn: "LIG", resi: 1, chain: "A", category: "ligand",
    atoms: [{ name: "C1", at: [0, 0, 0] }, { name: "N1", at: [1.3, 0, 0] }] }]));
  assert.equal(cartoons.at(-1), null);
});

test("a trajectory frame rebuilds the mesh from the new positions, with the same structure and colours", () => {
  const scene = sceneOf(helix(HELIX));
  const { atoms, cartoons } = view(scene);
  atoms.addRuleOn({ kind: "color", value: [255, 0, 0] }, "all", new Uint8Array(scene.header.atoms).fill(1));
  atoms.changeStyle(CARTOON_STYLE);
  const before = cartoons.at(-1)!;
  for (let i = 0; i < scene.positions.length; i += 3) scene.positions[i] += 5;
  atoms.followFrame();
  const after = cartoons.at(-1)!;
  assert.notEqual(after, before);
  assert.equal(after.positions.length, before.positions.length);
  for (let v = 0; v < before.positions.length; v += 3) {
    assert.ok(Math.abs(after.positions[v] - before.positions[v] - 5) < 1e-4);
    assert.ok(Math.abs(after.positions[v + 1] - before.positions[v + 1]) < 1e-4);
  }
  assert.deepEqual(Array.from(after.colors), Array.from(before.colors));
  assert.ok(after.colors.every((c) => (c & 0xffffff) === 0x0000ff));
});

test("a residue marked cartoon that got no geometry is drawn as licorice, and framed with the cartoon", () => {
  // Twelve helix residues in chain A, then one residue alone in chain B: a piece of one residue.
  const scene = sceneOf([...helix(HELIX), ...helix(1, "B", [30, 0, 0])]);
  const { atoms, cartoons, updates } = view(scene);
  atoms.changeStyle(CARTOON_STYLE);
  const mesh = cartoons.at(-1)!;
  assert.deepEqual(Array.from(mesh.drawn), [...Array(HELIX).fill(1), 0]);
  const { atoms: radii, sticks } = updates.at(-1)!;
  const r = Array.from({ length: HELIX * 5 + 5 }, (_, i) => radii[i * 4 + 3]);
  const f = Math.fround;
  assert.deepEqual(r, [...Array(HELIX * 5).fill(0), ...Array(5).fill(f(0.24))]);
  assert.deepEqual(Array.from(sticks), [...Array(HELIX * 5).fill(0), ...Array(5).fill(f(0.24))]);
  // Picking sees the licorice too, and the bounds take in each CA of the cartoon, grown by 1.6 Å.
  assert.equal(atoms.drawnAtoms(scene)[HELIX * 5 * 4 + 3], f(0.24));
  const [lo, hi] = atoms.drawnBounds(scene);
  for (let k = 0; k < HELIX; k++) {
    const a = k * 5 + 1;
    for (let c = 0; c < 3; c++) {
      assert.ok(lo[c] <= scene.positions[a * 3 + c] - 1.6 + 1e-6);
      assert.ok(hi[c] >= scene.positions[a * 3 + c] + 1.6 - 1e-6);
    }
  }
});

test("a residue marked cartoon that got no geometry keeps the representation its atoms were drawn in", () => {
  // Under style cartoon, chain B's residue alone drawn as spacefill, and its CB then as ball-and-stick: it stays on the
  // ribbon layer, gets no geometry, and each atom draws in its own representation (not licorice), frame after frame.
  const scene = sceneOf([...helix(HELIX), ...helix(1, "B", [30, 0, 0])]);
  const { atoms, cartoons, updates } = view(scene);
  atoms.changeStyle(CARTOON_STYLE);
  const n = scene.header.atoms;
  const chainB = new Uint8Array(n);
  for (let i = HELIX * 5; i < n; i++) chainB[i] = 1;
  atoms.addRuleOn({ kind: "representation", value: "spacefill" }, "chain B", chainB);
  const cb = new Uint8Array(n);
  cb[HELIX * 5 + 4] = 1;
  atoms.addRuleOn({ kind: "representation", value: "ballstick" }, "chain B and name CB", cb);
  assert.deepEqual(Array.from(cartoons.at(-1)!.drawn), [...Array(HELIX).fill(1), 0]);
  const f = Math.fround;
  const radii = [...Array(HELIX * 5).fill(0), ...Array(4).fill(f(1.5)), f(1.5 * 0.28)];
  const sticks = [...Array(HELIX * 5).fill(0), ...Array(4).fill(0), f(0.16)];
  const check = () => {
    const { atoms: a, sticks: s } = updates.at(-1)!;
    assert.deepEqual(radiiOf(a), radii);
    assert.deepEqual(Array.from(s), sticks);
    assert.deepEqual(radiiOf(atoms.drawnAtoms(scene)), radii);
  };
  check();
  atoms.restyle();
  check();
  for (let i = 0; i < scene.positions.length; i += 3) scene.positions[i] += 5;
  atoms.followFrame();
  check();
  // The bounds take the spacefill atoms in at their full radius.
  const [lo, hi] = atoms.drawnBounds(scene);
  for (let i = HELIX * 5; i < HELIX * 5 + 4; i++) {
    for (let c = 0; c < 3; c++) {
      assert.ok(lo[c] <= scene.positions[i * 3 + c] - 1.5 + 1e-5);
      assert.ok(hi[c] >= scene.positions[i * 3 + c] + 1.5 - 1e-5);
    }
  }
});

/** The radii of a build's atoms (one per atom). */
const radiiOf = (atoms: Float32Array): number[] => Array.from({ length: atoms.length / 4 }, (_, i) => atoms[i * 4 + 3]);
/** Twelve helix residues in chain A, then one residue alone in chain B: a piece of one residue. */
const withAlone = () => sceneOf([...helix(HELIX), ...helix(1, "B", [30, 0, 0])]);
/** Its radii, and its sticks, when the residue alone is drawn as licorice. */
const LICORICE_ALONE = [...Array(HELIX * 5).fill(0), ...Array(5).fill(Math.fround(0.24))];

test("a scene opened under style cartoon uploads its undrawn residue as licorice, through the opening's upload", () => {
  const { atoms, session, uploads } = view(sceneOf(helix(HELIX)));
  session.setStyle(CARTOON_STYLE);
  const scene = withAlone();
  session.install(scene); // as an opening installs it; then it uploads the atoms it built itself (content.ts)
  const plain = build(scene, session.style);
  assert.deepEqual(radiiOf(plain.atoms).slice(HELIX * 5), Array(5).fill(0)); // palette alone hides them
  atoms.renderer.setAtoms(plain.atoms, plain.colors, scene.bonds, plain.sticks);
  const last = uploads.at(-1)!;
  assert.deepEqual(radiiOf(last.atoms), LICORICE_ALONE);
  assert.deepEqual(Array.from(last.sticks), LICORICE_ALONE);
  assert.equal(atoms.drawnAtoms(scene), last.atoms);
  // Another scene's atoms go to the renderer as given.
  const other = sceneOf(helix(3));
  const b = build(other, session.style);
  atoms.renderer.setAtoms(b.atoms, b.colors, other.bonds, b.sticks);
  assert.equal(uploads.at(-1)!.atoms, b.atoms);
});

test("another scene installed disposes the cartoon before its own is set; a restyle reuses it", () => {
  const { atoms, session, cartoons } = view(sceneOf(helix(HELIX)));
  session.setStyle(CARTOON_STYLE);
  session.install(sceneOf(helix(HELIX)));
  session.install(sceneOf(helix(HELIX - 4)));
  assert.equal(cartoons.length, 3);
  assert.ok(cartoons[0]);
  assert.equal(cartoons[1], null);
  assert.ok(cartoons[2]);
  atoms.addRuleOn({ kind: "color", value: [255, 0, 0] }, "all",
    new Uint8Array(session.installed!.header.atoms).fill(1));
  assert.equal(cartoons.length, 4);
  assert.ok(cartoons[3]);
});

test("a pose installed under style cartoon is built and its cartoon set once, with its licorice uploaded", () => {
  const { atoms, session, cartoons, uploads } = view(sceneOf(helix(HELIX)));
  session.setStyle(CARTOON_STYLE);
  const before = cartoons.length;
  const pose = withAlone();
  session.replace("scene", pose, () => []); // as the pose browser does, then drawAtoms and keepDrawn
  const { style, drawRules } = session;
  const b = atoms.drawAtoms(session.installed!, style, drawRules);
  atoms.keepDrawn(session.installed!, style, drawRules, b.atoms);
  assert.equal(cartoons.slice(before).filter((m) => m !== null).length, 1);
  assert.equal(uploads.at(-1)!.atoms, b.atoms);
  assert.deepEqual(radiiOf(b.atoms), LICORICE_ALONE);
  assert.equal(atoms.drawnAtoms(pose), b.atoms);
});

/** The bounds of these atoms' positions, each grown by pad. */
function boundsOf(scene: Scene, indices: number[], pad: number): number[][] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const i of indices) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], scene.positions[i * 3 + k] - pad);
      hi[k] = Math.max(hi[k], scene.positions[i * 3 + k] + pad);
    }
  }
  return [lo, hi];
}

/** Record the bounds camera.frame is given, from now on. */
function framing(camera: Camera): number[][][] {
  const framed: number[][][] = [];
  const frame = camera.frame.bind(camera);
  camera.frame = (lo, hi, aspect, margin) => {
    framed.push([[...lo], [...hi]]);
    frame(lo, hi, aspect, margin);
  };
  return framed;
}

/** Whether two boxes agree to 1e-5 Å. */
const sameBox = (a: number[][], b: number[][]) => [0, 1].every((s) => a[s].every((v, k) => Math.abs(v - b[s][k]) < 1e-5));
/** Whether box a holds box b (to 1e-5 Å). */
const holds = (a: number[][], b: number[][]) =>
  [0, 1, 2].every((k) => a[0][k] <= b[0][k] + 1e-5 && a[1][k] >= b[1][k] - 1e-5);

test("bare Zoom sees the ribbons' CAs as drawn and frames them grown by 1.6 Å; picking keeps their atoms hidden", () => {
  const scene = sceneOf(helix(HELIX));
  const { atoms, camera } = view(scene);
  atoms.changeStyle(CARTOON_STYLE);
  const framed = framing(camera);
  // As the zoom command does without a selection: the atoms its radii show.
  const radii = atoms.zoomAtoms(scene);
  const mask = new Uint8Array(scene.header.atoms);
  for (let i = 0; i < mask.length; i++) mask[i] = radii[i * 4 + 3] > 0 ? 1 : 0;
  const cas = Array.from({ length: HELIX }, (_, k) => k * 5 + 1);
  assert.deepEqual(Array.from(mask).flatMap((m, i) => (m ? [i] : [])), cas);
  assert.ok(radiiOf(atoms.drawnAtoms(scene)).every((r) => r === 0));
  atoms.zoomTo(scene, mask, true);
  assert.equal(framed.length, 1);
  assert.ok(sameBox(framed[0], boundsOf(scene, cas, 1.6)));
});

test("Zoom on a selection inside the ribbons frames its residues' CAs, 1.6 Å about them, not their hidden atoms", () => {
  const scene = sceneOf(helix(HELIX));
  const { atoms, camera } = view(scene), framed: number[][] = [];
  const frame = camera.frameSpheres.bind(camera);
  camera.frameSpheres = (spheres, aspect, margin) => {
    framed.push(Array.from(spheres));
    frame(spheres, aspect, margin);
  };
  const mask = new Uint8Array(scene.header.atoms), about = (i: number, r: number) => [...scene.positions.subarray(i * 3, i * 3 + 3), r];
  for (const k of [3, 4, 5]) mask[k * 5 + 4] = 1; // their CBs: hidden side chains, under the ribbon
  atoms.zoomTo(scene, mask); // drawn as atoms still: themselves, 1.7 Å about them
  atoms.changeStyle(CARTOON_STYLE);
  atoms.zoomTo(scene, mask);
  assert.deepEqual(framed, [[3, 4, 5].flatMap((k) => about(k * 5 + 4, 1.7)), [3, 4, 5].flatMap((k) => about(k * 5 + 1, 1.6))]);
  // With one of its atoms drawn over the ribbon a residue is framed whole, so drawing the others too moves nothing.
  const own = [0, 1, 2, 3, 4].map((k) => 20 + k), only = (which: number[]) => mask.map((_, i) => (which.includes(i) ? 1 : 0));
  for (const which of [[24], own]) {
    atoms.addRuleOn({ kind: "representation", value: "licorice" }, "some", only(which));
    atoms.zoomTo(scene, only(own));
    assert.deepEqual(framed.at(-1), [...about(21, 1.6), ...own.flatMap((i) => about(i, 1.7))]);
  }
});

test("after Zoom on a selection the clipping takes in the box of what it framed grown by 4 Å: another pose moves no plane", () => {
  const scene = sceneOf(helix(HELIX)), { atoms, camera } = view(scene), all = Array.from({ length: HELIX * 5 }, (_, i) => i);
  camera.rotation = [0.1, 0.7, 0, 0.7];
  for (const [style, framed] of [[SPACEFILL, all], [CARTOON_STYLE, all.filter((i) => i % 5 === 1)]] as const) {
    atoms.changeStyle(style);
    atoms.zoomTo(scene, new Uint8Array(all.length).fill(1));
    const [lo, hi] = boundsOf(scene, [...framed], 4), extent = camera.extent, far = [0, 1, 2].map((k) =>
      Math.max(camera.target[k] - lo[k], hi[k] - camera.target[k]));
    assert.ok(extent >= Math.hypot(...far) - 1e-6, `${extent}, under ${Math.hypot(...far)}`);
    reachBounds(camera, boundsOf(scene, [...framed], 3.9) as Scene["header"]["bounds"]);
    assert.equal(camera.extent, extent);
  }
});

test("a scene opened under style cartoon is framed with its undrawn residue's licorice", () => {
  const { atoms, session, camera } = view(sceneOf(helix(HELIX)));
  session.setStyle(CARTOON_STYLE);
  const scene = withAlone();
  // As installStructure does: build, install (the opening's beforeInstall), upload, then frame the bounds framed.
  const plain = build(scene, session.style);
  session.install(scene);
  atoms.renderer.setAtoms(plain.atoms, plain.colors, scene.bonds, plain.sticks);
  const bounds = atoms.framedBounds(scene, session.style, session.drawRules, plain.bounds);
  const recorded = framing(camera);
  camera.frame(bounds[0], bounds[1], 16 / 9);
  // The residue alone, as licorice, reaches past the bounds palette alone gives (its CA grown by 1.6 Å).
  const alone = boundsOf(scene, [0, 1, 2, 3, 4].map((i) => HELIX * 5 + i), 0.24);
  assert.ok(!holds(plain.bounds, alone));
  assert.ok(holds(recorded[0], alone));
  // The ribbons' CAs, grown by 1.6 Å, are framed too: the bounds are those of the scene as drawn.
  assert.ok(holds(recorded[0], boundsOf(scene, Array.from({ length: HELIX }, (_, k) => k * 5 + 1), 1.6)));
  assert.ok(sameBox(recorded[0], atoms.drawnBounds(scene)));
  // Restyled before it is framed, it is built again, the licorice included.
  const restyled = { ...CARTOON_STYLE, color: "category" as const };
  assert.ok(sameBox(atoms.framedBounds(scene, restyled, [], build(scene, restyled).bounds), recorded[0]));
  // Nothing set to cartoon: the bounds given, as they are.
  const b = build(scene, SPACEFILL);
  assert.equal(atoms.framedBounds(scene, SPACEFILL, [], b.bounds), b.bounds);
});

test("a frame turning a residue from licorice back to ribbon unpicks its picked atom, hidden again", () => {
  const scene = sceneOf(helix(HELIX));
  const { atoms, session, cartoons, updates } = view(scene);
  atoms.changeStyle(CARTOON_STYLE);
  const last = (HELIX - 1) * 5, home = scene.positions.slice(last * 3, last * 3 + 15);
  const move = (dx: number) => {
    for (let i = 0; i < 5; i++) scene.positions[(last + i) * 3] = home[i * 3] + dx;
  };
  // The last residue moved away: a piece of one residue, drawn as licorice; its CA picked, and kept picked.
  move(30);
  atoms.followFrame();
  assert.equal(cartoons.at(-1)!.drawn[HELIX - 1], 0);
  assert.equal(updates.at(-1)!.atoms[(last + 1) * 4 + 3], Math.fround(0.24));
  session.setPick(last + 1);
  atoms.followFrame();
  assert.equal(session.picked, last + 1);
  // Back in its place: a ribbon again, its atoms hidden, and its CA picked no more.
  move(0);
  atoms.followFrame();
  assert.equal(cartoons.at(-1)!.drawn[HELIX - 1], 1);
  assert.equal(updates.at(-1)!.atoms[(last + 1) * 4 + 3], 0);
  assert.equal(session.picked, null);
});

/** Move each residue's O 6 Å along z: the helix's hydrogen bonds go, its chain stays. */
function unfold(scene: Scene): void {
  for (let k = 0; k < scene.header.residues; k++) scene.positions[(k * 5 + 3) * 3 + 2] += 6;
}

test("with a trajectory open, a selection read on a later frame keeps the structure installed, for the cartoon too", () => {
  // The frame used below is no helix when read by itself.
  const unfolded = sceneOf(helix(HELIX));
  unfold(unfolded);
  assert.ok(!Array.from(secondaryStructure(unfolded)).includes(SS_HELIX));
  const installedCodes = Array.from(secondaryStructure(sceneOf(helix(HELIX))));
  assert.ok(installedCodes.includes(SS_HELIX));
  const scene = sceneOf(helix(HELIX));
  const { atoms, session, cartoons } = view(sceneOf(helix(3)));
  session.install(scene, [], [{ name: "md", kind: "trajectory", scene }]);
  unfold(scene); // a frame shown, in an atom style
  // `select helix` on that frame, before the cartoon is ever drawn: the codes installed.
  assert.ok(selectAtoms(scene, "helix").some((v) => v !== 0));
  assert.deepEqual(Array.from(secondaryStructure(scene)), installedCodes);
  atoms.changeStyle(CARTOON_STYLE);
  const b = build(scene, CARTOON_STYLE);
  const expected = cartoonMesh(scene, scene.positions, installedCodes, b.cartoon, b.cartoonColors);
  const mesh = cartoons.at(-1)!;
  assert.deepEqual(Array.from(mesh.positions), Array.from(expected.positions));
  assert.deepEqual(Array.from(mesh.normals), Array.from(expected.normals));
});

test("Frame pose, after an object with a residue alone is added under style cartoon, takes in its licorice", () => {
  const { atoms, session } = view(sceneOf(helix(HELIX)));
  session.setStyle(CARTOON_STYLE);
  // As adding an object does: the composition installed (with its parts), then its atoms uploaded as built plainly.
  const scene = withAlone();
  const plain = build(scene, session.style);
  session.install(scene, [], [{ name: "poses", kind: "poses", scene }]);
  atoms.renderer.setAtoms(plain.atoms, plain.colors, scene.bonds, plain.sticks);
  // The pose browser's loaded scene, its bounds the plain build's.
  const loaded = { scene, style: session.style, atomBounds: plain.bounds, bounds: plain.bounds, reach: 0, timings: {} };
  const alone = boundsOf(scene, [0, 1, 2, 3, 4].map((i) => HELIX * 5 + i), 0.24);
  assert.ok(!holds(loaded.bounds, alone));
  const framed = atoms.framedLoaded(loaded);
  assert.ok(holds(framed.bounds, alone));
  assert.ok(sameBox(framed.bounds, atoms.drawnBounds(scene)));
  assert.equal(framed.scene, scene);
  // Something drawn since (a restyle in the same style): built again, the licorice still taken in.
  atoms.restyle();
  assert.ok(holds(atoms.framedLoaded(loaded).bounds, alone));
  // Nothing set to cartoon: the loaded scene as it is.
  atoms.changeStyle(SPACEFILL);
  assert.equal(atoms.framedLoaded(loaded), loaded);
});

test("Frame pose after an intact ribbon translates frames the new place", () => {
  const { atoms, session, cartoons } = view(sceneOf(helix(3)));
  session.setStyle(CARTOON_STYLE);
  // A trajectory installed under style cartoon, then its atoms uploaded as built plainly.
  const scene = sceneOf(helix(HELIX));
  const plain = build(scene, session.style);
  session.install(scene, [], [{ name: "md", kind: "trajectory", scene }]);
  atoms.renderer.setAtoms(plain.atoms, plain.colors, scene.bonds, plain.sticks);
  const loaded = { scene, style: session.style, atomBounds: plain.bounds, bounds: plain.bounds, reach: 0, timings: {} };
  const before = atoms.framedLoaded(loaded).bounds.map((c) => [...c]);
  const drawnBefore = Array.from(cartoons.at(-1)!.drawn);
  // A frame moves the whole helix 18 Å along x: the same residues stay ribbons.
  for (let i = 0; i < scene.positions.length; i += 3) scene.positions[i] += 18;
  atoms.followFrame();
  assert.deepEqual(Array.from(cartoons.at(-1)!.drawn), drawnBefore);
  const after = atoms.framedLoaded(loaded).bounds.map((c) => [...c]);
  const moved = before.map((c) => [c[0] + 18, c[1], c[2]]);
  assert.ok([0, 1].every((s) => after[s].every((v, k) => Math.abs(v - moved[s][k]) < 1e-4)), JSON.stringify(after));
  assert.ok(sameBox(after, atoms.drawnBounds(scene)));
});

test("an object added under style cartoon: the clipping range takes in its undrawn residue's licorice", () => {
  // The helix, then a residue alone in chain B (no geometry: licorice) at the helix's centre, its CB 40 Å behind its CA
  // along the view axis (the camera looks down −z).
  const ribbon = helix(HELIX);
  const box = boundsOf(sceneOf(ribbon), Array.from({ length: HELIX * 5 }, (_, i) => i), 0);
  const centre: Vec = [0, 1, 2].map((k) => (box[0][k] + box[1][k]) / 2) as Vec;
  const alone = helix(1, "B", [centre[0] - 1.458, centre[1], centre[2]]);
  const ca = alone[0].atoms[1].at, cb = alone[0].atoms[4];
  cb.at = [ca[0], ca[1], ca[2] - 40];
  const { atoms, session, camera } = view(sceneOf(helix(3)));
  session.setStyle(CARTOON_STYLE);
  camera.rotation = [0, 0, 0, 1];
  camera.target = [...ca];
  camera.distance = 30;
  camera.extent = 1;
  // As adding an object does (app/objects.ts), with what startApp gives the objects view (atoms.renderer and
  // atoms.objectsCamera): the composition installed, its atoms built plainly and uploaded through the renderer, then
  // the plain build's bounds reached on the camera it was given.
  const scene = sceneOf([...ribbon, ...alone]);
  session.install(scene, [], [{ name: "helix", kind: "structure", scene }]);
  const plain = build(scene, session.style, session.drawRules);
  atoms.renderer.setAtoms(plain.atoms, plain.colors, scene.bonds, plain.sticks);
  reachBounds(atoms.objectsCamera, plain.bounds);
  // The CB, as licorice, lies inside the far plane; the target and the distance stay.
  const cbDepth = camera.distance + (ca[2] - cb.at[2]);
  assert.ok(camera.clip()[1] >= cbDepth + 0.24, `far ${camera.clip()[1]}, CB at ${cbDepth}`);
  assert.deepEqual(camera.target, [...ca]);
  assert.equal(camera.distance, 30);
  // As a close does: the scene installed again and uploaded, the camera given not reached: the clipping stays.
  camera.extent = 1;
  session.install(scene, [], [{ name: "helix", kind: "structure", scene }]);
  atoms.renderer.setAtoms(plain.atoms, plain.colors, scene.bonds, plain.sticks);
  atoms.objectsCamera.version++;
  assert.equal(camera.extent, 1);
  // The plain build's bounds alone would have left it beyond the far plane.
  const bare = new Camera();
  Object.assign(bare, { rotation: [0, 0, 0, 1], target: [...ca], distance: 30, extent: 1 });
  reachBounds(bare, plain.bounds);
  assert.ok(bare.clip()[1] < cbDepth, `far ${bare.clip()[1]}, CB at ${cbDepth}`);
});

test("selection alphas: 255 on the vertices of a residue with any atom selected, 64 on the others", () => {
  const scene = sceneOf(helix(HELIX));
  const R = scene.header.residues;
  const ss = secondaryStructure(scene);
  const mesh = cartoonMesh(scene, scene.positions, ss, new Uint8Array(R).fill(1), new Uint32Array(R).fill(0xff336699));
  assert.equal(mesh.atomResidues, scene.residueIndex);
  // One atom (a CB) of residue 3 and every atom of residue 7.
  const mask = new Uint8Array(scene.header.atoms);
  mask[3 * 5 + 4] = 1;
  for (let i = 7 * 5; i < 8 * 5; i++) mask[i] = 1;
  const alphas = selectionAlphas(mesh, mask);
  assert.equal(alphas.length, mesh.residues.length);
  for (let v = 0; v < alphas.length; v++) {
    const r = mesh.residues[v];
    assert.equal(alphas[v], r === 3 || r === 7 ? SELECTED_ALPHA : UNSELECTED_ALPHA, `vertex ${v} of residue ${r}`);
  }
  assert.ok(alphas.includes(SELECTED_ALPHA) && alphas.includes(UNSELECTED_ALPHA));
  // None selected, no mask, or a mask of another scene's length: every vertex unselected.
  for (const none of [new Uint8Array(scene.header.atoms), null, new Uint8Array(scene.header.atoms + 1).fill(1)]) {
    assert.ok(selectionAlphas(mesh, none).every((a) => a === UNSELECTED_ALPHA));
  }
  // The mesh is left as it was built.
  assert.ok(mesh.colors.every((c) => c === 0xff336699));
});

/** A straight backbone along x (CAs 3.8 Å apart): N, CA, C and O each, the CA second; coil throughout. */
function straight(count: number): ResidueSpec[] {
  return Array.from({ length: count }, (_, k) => {
    const x = 3.8 * k;
    return { resn: "ALA", resi: k + 1, chain: "A", category: "protein", atoms: [
      { name: "N", at: [x - 1.2, 0.6, 0] as Vec }, { name: "CA", at: [x, 0, 0] as Vec },
      { name: "C", at: [x + 1.2, 0.6, 0] as Vec }, { name: "O", at: [x + 1.2, 1.8, 0] as Vec }] };
  });
}

test("a ribbon's CA picked stays picked through a restyle; an atom drawn before and hidden by the cartoon does not", () => {
  const scene = sceneOf(straight(10));
  const { atoms, session } = view(scene);
  atoms.changeStyle(CARTOON_STYLE);
  const ca = 4 * 4 + 1;
  session.setPick(ca);
  atoms.restyle();
  assert.equal(session.picked, ca);
  atoms.followFrame();
  assert.equal(session.picked, ca);
  // Drawn as spacefill, the CA stays picked; drawn as cartoon again, the atom drawn before is hidden: picked no more.
  atoms.changeStyle({ ...DEFAULT_STYLE, representation: "spacefill" });
  assert.equal(session.picked, ca);
  atoms.changeStyle(CARTOON_STYLE);
  assert.equal(session.picked, null);
  // A ribbon residue's other atom picked (hidden) is dropped by a restyle.
  session.setPick(ca + 1);
  atoms.restyle();
  assert.equal(session.picked, null);
});
