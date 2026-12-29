import assert from "node:assert/strict";
import { test } from "node:test";
import { CARTOON, cartoonMesh, type CartoonMesh, nucleotideAtoms, pickCartoon, SELECTED_ALPHA, selectionAlphas,
  UNSELECTED_ALPHA } from "../src/core/cartoon.ts";
import { piecePath } from "../src/core/cartoon_path.ts";
import type { Scene } from "../src/core/scene.ts";
import { secondaryStructure } from "../src/core/secondary.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8 };
const SUB = CARTOON.subdivisions, P = CARTOON.ringPoints;

type Vec = [number, number, number];

interface ResidueSpec {
  resn: string;
  resi: number;
  chain: string;
  category: string;
  atoms: { name: string; at: Vec }[];
}

/** A scene of these residues, in order; an atom's element is its name's first letter. */
function sceneOf(residues: ResidueSpec[]): Scene {
  const atoms = residues.flatMap((r, k) => r.atoms.map((a) => ({ ...a, residue: k, category: r.category })));
  const n = atoms.length;
  const table = (values: string[]) => [...new Set(values)];
  const atomTable = table(atoms.map((a) => a.name));
  const residueTable = table(residues.map((r) => r.resn));
  const chainTable = table(residues.map((r) => r.chain));
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a.at)),
    elements: new Uint8Array(atoms.map((a) => ELEMENTS[a.name[0]] ?? 0)),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a.category))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex: new Uint32Array(atoms.map((a) => a.residue)),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a.name))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r.resn))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r.chain))),
    residueNumbers: new Int32Array(residues.map((r) => r.resi)),
  };
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec): Vec => {
  const l = norm(a);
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

/** A chain of alanines' backbones (N, CA, C, O) from standard geometry, trans peptides, these φ and ψ. */
function backbone(count: number, phi: number, psi: number, chain = "A"): ResidueSpec[] {
  const out: ResidueSpec[] = [];
  let n: Vec = [0, 0, 0], ca: Vec = [1.458, 0, 0];
  let c: Vec = [1.458 - 1.525 * Math.cos(111.2 * deg), 1.525 * Math.sin(111.2 * deg), 0];
  for (let k = 0; k < count; k++) {
    if (k > 0) {
      const next = place(n, ca, c, 1.329, 116.2, psi);
      const nextCa = place(ca, c, next, 1.458, 121.7, 180);
      const nextC = place(c, next, nextCa, 1.525, 111.2, phi);
      [n, ca, c] = [next, nextCa, nextC];
    }
    const o = place(n, ca, c, 1.231, 120.5, psi + 180);
    out.push({ resn: "ALA", resi: k + 1, chain, category: "protein",
      atoms: [{ name: "N", at: n }, { name: "CA", at: ca }, { name: "C", at: c }, { name: "O", at: o }] });
  }
  return out;
}

/** An ideal α-helix (φ −57°, ψ −47°). */
const helix = (count = 12) => backbone(count, -57, -47);
/** A straight, fully extended strand (φ = ψ = 180°): its C=O alternate sides. */
const strand = (count = 8) => backbone(count, 180, 180);

/** A distinct packed colour per residue. */
const colorsOf = (count: number) => Uint32Array.from({ length: count }, (_, r) => (0xff000000 | (r * 40503 + 17)) >>> 0);

function build(scene: Scene, ss: ArrayLike<number>, include?: ArrayLike<number>, positions?: Float32Array): CartoonMesh {
  const R = scene.header.residues;
  return cartoonMesh(scene, positions ?? scene.positions, ss, include ?? new Uint8Array(R).fill(1), colorsOf(R));
}

/** Each residue's CA (atom 1 of the four). */
const casOf = (scene: Scene, positions = scene.positions): Vec[] => Array.from({ length: scene.header.residues },
  (_, r) => [positions[(r * 4 + 1) * 3], positions[(r * 4 + 1) * 3 + 1], positions[(r * 4 + 1) * 3 + 2]]);

/** The curve point of each path ring of a protein piece through these CAs (cartoon_path.ts, measured by its own tests). */
function curveOf(cas: Vec[], ss: ArrayLike<number>): Vec[] {
  const { curve, rings } = piecePath({ points: cas.flat(), carbonyls: cas.flatMap(() => [0, 0, 1]), codes: ss,
    subdivisions: SUB });
  return Array.from({ length: rings }, (_, j) => [curve[j * 3], curve[j * 3 + 1], curve[j * 3 + 2]]);
}

/** The uniform Catmull-Rom curve (a nucleic piece's) through these points, a phantom beyond each end, at u. */
function curveAt(points: Vec[], u: number): Vec {
  const m = points.length;
  const at = (k: number): Vec => k < 0 ? sub(points[0], sub(points[1], points[0]))
    : k >= m ? sub(points[m - 1], sub(points[m - 2], points[m - 1])) : points[k];
  const i = Math.min(Math.floor(u), m - 2), t = u - i;
  const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
  return [0, 1, 2].map((c) => 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t +
    (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t * t + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t * t * t)) as Vec;
}

const vertex = (mesh: CartoonMesh, v: number): Vec =>
  [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]];
const normal = (mesh: CartoonMesh, v: number): Vec =>
  [mesh.normals[v * 3], mesh.normals[v * 3 + 1], mesh.normals[v * 3 + 2]];

const ringsOf = (m: number) => (m - 1) * SUB + 1;
/**
 * The counts of a mesh of pieces of these many residues, with these many walls in all: rings × ringPoints plus two caps
 * per piece, three rings more and one strip per wall.
 */
const counts = (pieces: number[], walls = 0) => ({
  vertices: pieces.reduce((s, m) => s + ringsOf(m) * P + 2 * (P + 1), 3 * P * walls),
  indices: pieces.reduce((s, m) => s + (ringsOf(m) - 1) * P * 6 + 2 * P * 3, 6 * P * walls),
});

/** A ring of the mesh: the path's ring it stands at, and the u its profile is read at (just before a meeting, or at it). */
interface Row {
  j: number;
  u: number;
  wall: boolean;
  /** Joined by a strip to the row before it. */
  joined: boolean;
}
/** The mesh's rings in order, for a piece of m residues with walls at these u: four at each wall, one elsewhere. */
const rowsOf = (m: number, walls: number[] = []): Row[] => Array.from({ length: ringsOf(m) }, (_, j) => {
  const u = j / SUB, before = u - 1e-9;
  return !walls.includes(u) ? [{ j, u, wall: false, joined: j > 0 }] : [{ j, u: before, wall: false, joined: true },
    { j, u: before, wall: true, joined: false }, { j, u, wall: true, joined: true }, { j, u, wall: false, joined: false }];
}).flat();

/** Mesh ring r's width (vertices 0 and P/2 − 1) and thickness (P/4 − 1 and 3P/4), in a piece whose vertices start at base. */
function extents(mesh: CartoonMesh, base: number, r: number): [number, number] {
  const v = base + r * P;
  return [norm(sub(vertex(mesh, v), vertex(mesh, v + P / 2 - 1))),
    norm(sub(vertex(mesh, v + P / 4 - 1), vertex(mesh, v + 3 * P / 4)))];
}

/** The strand test's codes, its walls, and its profile's width and thickness at u: coil, sheet with an arrow, coil. */
const STRAND_SS = [3, 2, 2, 2, 2, 2, 2, 3], STRAND_WALLS = [0.5, 5.5];
function strandProfile(u: number): [number, number] {
  if (u < 0.5) return [0.5, 0.5]; // coil
  if (u < 5.5) return [2.7, 0.5]; // sheet
  if (u < 6.5) return [4.2 - 3.7 * (u - 5.5), 0.5]; // the arrow, over residue 6
  return [0.5, 0.5]; // coil
}

/** A 3₁₀ helix (φ −49°, ψ −26°): tight bends that fold its ribbon's edges. */
const helix310 = () => sceneOf(backbone(6, -49, -26));

test("the vertex and index counts are rings × ringPoints plus two caps per piece", () => {
  const mesh = build(sceneOf(helix()), new Uint8Array(12).fill(1));
  const expected = counts([12]);
  assert.equal(mesh.positions.length, expected.vertices * 3);
  assert.equal(mesh.normals.length, expected.vertices * 3);
  assert.equal(mesh.colors.length, expected.vertices);
  assert.equal(mesh.residues.length, expected.vertices);
  assert.equal(mesh.indices.length, expected.indices);
  assert.ok(mesh.indices.every((i) => i < expected.vertices));
  assert.deepEqual(Array.from(mesh.drawn), Array(12).fill(1));
});

test("every ring vertex lies within its profile's half-width of the curve point through the guide points", () => {
  for (const [scene, ss, walls, profile] of [
    [sceneOf(helix()), Array(12).fill(1), [], () => [2.7, 0.5]],
    [sceneOf(helix()), Array(12).fill(3), [], () => [0.5, 0.5]],
    [sceneOf(strand()), STRAND_SS, STRAND_WALLS, strandProfile],
  ] as [Scene, number[], number[], (u: number) => [number, number]][]) {
    const mesh = build(scene, ss), cas = casOf(scene), m = cas.length, curve = curveOf(cas, ss);
    assert.equal(mesh.residues.length, counts([m], walls.length).vertices);
    rowsOf(m, walls).forEach(({ j, u }, r) => {
      const [w, h] = profile(u);
      for (let i = 0; i < P; i++) {
        const d = norm(sub(vertex(mesh, r * P + i), curve[j]));
        assert.ok(d <= Math.max(w, h) / 2 + 0.01, `ring ${r} vertex ${i}: ${d} from the curve`);
      }
      const [width, thickness] = extents(mesh, 0, r);
      assert.ok(Math.abs(width - w) < 1e-3, `ring ${r}: width ${width}, expected ${w}`);
      assert.ok(Math.abs(thickness - h) < 1e-3, `ring ${r}: thickness ${thickness}, expected ${h}`);
    });
  }
});

test("normals are unit length, and the side does not turn over between rings", () => {
  for (const [scene, walls] of [[sceneOf(helix()), [0.5, 10.5]], [sceneOf(strand()), []]] as [Scene, number[]][]) {
    const R = scene.header.residues;
    const mesh = build(scene, secondaryStructure(scene).map((c) => c || 3));
    assert.equal(mesh.residues.length, counts([R], walls.length).vertices);
    for (let v = 0; v < mesh.residues.length; v++) {
      assert.ok(Math.abs(norm(normal(mesh, v)) - 1) < 1e-5, `vertex ${v}`);
    }
    // Vertex 0's normal is the side, but on a wall, whose normals lie along T.
    const rows = rowsOf(R, walls).flatMap(({ wall }, r) => wall ? [] : [r]);
    for (let k = 1; k < rows.length; k++) {
      assert.ok(dot(normal(mesh, rows[k] * P), normal(mesh, rows[k - 1] * P)) > 0, `ring ${rows[k]} turned over`);
    }
  }
});

test("triangles wind counter-clockwise seen from outside on the α-helix and the strand", () => {
  const alpha = sceneOf(helix());
  for (const [name, scene, ss] of [
    ["strand", sceneOf(strand()), STRAND_SS],
    ["α-helix", alpha, secondaryStructure(alpha)],
  ] as [string, Scene, ArrayLike<number>][]) {
    const mesh = build(scene, ss);
    let checked = 0;
    const inward: number[] = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
      const face = cross(sub(vertex(mesh, b), vertex(mesh, a)), sub(vertex(mesh, c), vertex(mesh, a)));
      if (norm(face) / 2 < 1e-4) continue; // a sliver between two sections of one thickness has no side to face
      checked++;
      const out: Vec = [0, 1, 2].map((k) => normal(mesh, a)[k] + normal(mesh, b)[k] + normal(mesh, c)[k]) as Vec;
      if (!(dot(face, out) > 0)) inward.push(t / 3);
    }
    assert.deepEqual(inward, [], `${name}: triangles facing in`);
    // Nearly every face is checked: only the caps' and the corners' slivers are degenerate.
    assert.ok(checked > mesh.indices.length / 6, `${name}: ${checked} faces checked`);
  }
});

test("no directed edge appears twice, on the α-helix, the strand and a 3₁₀ helix", () => {
  const alpha = sceneOf(helix()), tight = helix310();
  const ss310 = secondaryStructure(tight);
  assert.deepEqual(Array.from(ss310), [3, 1, 1, 1, 1, 3]);
  for (const [name, scene, ss, walls] of [
    ["α-helix", alpha, secondaryStructure(alpha), [0.5, 10.5]],
    ["strand", sceneOf(strand()), STRAND_SS, STRAND_WALLS],
    ["3₁₀ helix", tight, ss310, [0.5, 4.5]],
  ] as [string, Scene, ArrayLike<number>, number[]][]) {
    const mesh = build(scene, ss);
    const seen = new Set<string>();
    for (let t = 0; t < mesh.indices.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = mesh.indices[t + e], b = mesh.indices[t + ((e + 1) % 3)];
        const key = `${a}>${b}`;
        assert.ok(!seen.has(key), `${name}: edge ${key} appears twice (triangle ${t / 3})`);
        seen.add(key);
      }
    }
    // The winding is fixed by the layout alone: a plain tube's, ring after ring, but between a wall's rings and the two
    // that copy them; then the caps.
    const layout: number[] = [], rows = rowsOf(scene.header.residues, walls);
    const around = Array.from({ length: P }, (_, i) => [i, (i + 1) % P]);
    rows.forEach(({ joined }, r) => {
      const a = (r - 1) * P, b = r * P;
      if (joined) for (const [i, n] of around) layout.push(a + i, a + n, b + n, a + i, b + n, b + i);
    });
    const start = rows.length * P, end = start + P + 1;
    for (const [i, n] of around) layout.push(start, start + 1 + n, start + 1 + i);
    for (const [i, n] of around) layout.push(end, end + 1 + i, end + 1 + n);
    assert.deepEqual(Array.from(mesh.indices), layout, `${name}: a triangle was flipped`);
  }
});

test("an arrow clipped by either end of its piece still narrows from 4.2 Å to 0.5 Å, 0.5 Å thick", () => {
  const scene = sceneOf(strand()), cas = casOf(scene);
  const arrowAt = (u: number, lo: number, hi: number) => 4.2 - 3.7 * (u - lo) / (hi - lo);
  for (const [name, ss, include, first, walls, profile] of [
    // Every residue a sheet's: the arrow is residue 7, clipped to [6.5, 7] by the chain's end.
    ["chain end", Array(8).fill(2), Array(8).fill(1), 0, [6.5],
      (u: number) => u < 6.5 ? [2.7, 0.5] : [arrowAt(u, 6.5, 7), 0.5]],
    // The selection ends at the arrow (residue 6): clipped to [5.5, 6].
    ["selection end", STRAND_SS, [1, 1, 1, 1, 1, 1, 1, 0], 0, STRAND_WALLS,
      (u: number) => u < 5.5 ? strandProfile(u) : [arrowAt(u, 5.5, 6), 0.5]],
    // The selection starts at the arrow (residue 6, then the coil 7): clipped to [0, 0.5] of the piece.
    ["selection start", STRAND_SS, [0, 0, 0, 0, 0, 0, 1, 1], 6, [],
      (u: number) => u <= 0.5 ? [arrowAt(u, 0, 0.5), 0.5] : [0.5, 0.5]],
  ] as [string, number[], number[], number, number[], (u: number) => [number, number]][]) {
    const mesh = build(scene, ss, include);
    const end = include.lastIndexOf(1) + 1;
    const curve = curveOf(cas.slice(first, end), ss.slice(first, end)), m = end - first;
    assert.equal(mesh.residues.length, counts([m], walls.length).vertices, name);
    const rows = rowsOf(m, walls);
    rows.forEach(({ j, u }, r) => {
      const [w, h] = profile(u);
      for (let i = 0; i < P; i++) {
        const d = norm(sub(vertex(mesh, r * P + i), curve[j]));
        assert.ok(d <= Math.max(w, h) / 2 + 0.01, `${name}, ring ${r} vertex ${i}: ${d} from the curve`);
      }
      const [width, thickness] = extents(mesh, 0, r);
      assert.ok(Math.abs(width - w) < 1e-3, `${name}, ring ${r}: width ${width}, expected ${w}`);
      assert.ok(Math.abs(thickness - h) < 1e-3, `${name}, ring ${r}: thickness ${thickness}, expected ${h}`);
    });
    // The arrow's two ends: its base 4.2 Å wide, its tip 0.5 Å, both 0.5 Å thick.
    const last = rows.length - 1, [baseRing, tipRing] = name === "selection start" ? [0, SUB / 2] : [last - SUB / 2, last];
    assert.ok(Math.abs(extents(mesh, 0, baseRing)[0] - 4.2) < 0.01, `${name}: base ${extents(mesh, 0, baseRing)[0]}`);
    assert.ok(Math.abs(extents(mesh, 0, baseRing)[1] - 0.5) < 0.01, `${name}: base ${extents(mesh, 0, baseRing)[1]}`);
    assert.ok(Math.abs(extents(mesh, 0, tipRing)[0] - 0.5) < 0.01, `${name}: tip ${extents(mesh, 0, tipRing)[0]}`);
    assert.ok(Math.abs(extents(mesh, 0, tipRing)[1] - 0.5) < 0.01, `${name}: tip ${extents(mesh, 0, tipRing)[1]}`);
  }
});

test("a piece ends at each block of a composed scene, even when the chains share a label", () => {
  const scene = sceneOf(strand()), coil = Array(8).fill(3);
  // One object: one piece through all eight CAs (3.8 Å apart), all chain A.
  assert.equal(build(scene, coil).residues.length, counts([8]).vertices);
  // Two blocks, where two objects' atoms were placed: the pieces read the blocks, whoever owns the atoms now (here
  // every atom of the first object, as if moved to it).
  scene.header.objects = ["first", "second"];
  scene.header.blocks = [
    { start: 0, atoms: 16, residueStart: 0, residues: 4 },
    { start: 16, atoms: 16, residueStart: 4, residues: 4 },
  ];
  scene.atomOwners = new Uint16Array(scene.header.atoms);
  scene.residueOwners = new Uint16Array(scene.header.residues);
  const objectOfResidue = (r: number) =>
    scene.header.blocks!.findIndex((b) => r >= b.residueStart && r < b.residueStart + b.residues);
  const mesh = build(scene, coil);
  const expected = counts([4, 4]);
  assert.equal(mesh.residues.length, expected.vertices);
  assert.equal(mesh.indices.length, expected.indices);
  assert.deepEqual(Array.from(mesh.drawn), Array(8).fill(1));
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const objects = [0, 1, 2].map((k) => objectOfResidue(mesh.residues[mesh.indices[t + k]]));
    assert.ok(objects[0] >= 0 && objects[0] === objects[1] && objects[1] === objects[2],
      `triangle ${t / 3} spans objects ${objects}`);
  }
});

test("helix rings are 2.7 Å across and 0.5 Å thick, the arrow from 4.2 Å to 0.5 Å, the coil 0.5 Å across", () => {
  const scene = sceneOf(helix());
  const ss = secondaryStructure(scene);
  assert.deepEqual(Array.from(ss), [3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3]);
  const mesh = build(scene, ss);
  // From wall to wall (u = 0.5 and 10.5), every ring is the helix's; beyond them, the coil's round tube.
  rowsOf(12, [0.5, 10.5]).forEach(({ u }, r) => {
    const [width, thickness] = extents(mesh, 0, r), helical = u >= 0.5 && u < 10.5;
    assert.ok(Math.abs(width - (helical ? 2.7 : 0.5)) < 0.01, `ring ${r}: ${width}`);
    assert.ok(Math.abs(thickness - 0.5) < 0.01, `ring ${r}: ${thickness}`);
  });
  const strandMesh = build(sceneOf(strand()), STRAND_SS);
  // The arrow is residue 6, the sheet's last: from u = 5.5 (4.2 Å, right after 2.7 Å) to u = 6.5 (0.5 Å), 0.5 Å thick.
  const rows = rowsOf(8, STRAND_WALLS), at = (u: number, wall: boolean) =>
    extents(strandMesh, 0, rows.findIndex((row) => row.u === u && row.wall === wall));
  assert.ok(Math.abs(at(5.5, false)[0] - 4.2) < 0.01);
  assert.ok(Math.abs(at(6.5, false)[0] - 0.5) < 0.01);
  assert.ok(Math.abs(at(5.5, false)[1] - 0.5) < 0.01);
  assert.ok(Math.abs(at(6.5, false)[1] - 0.5) < 0.01);
  assert.ok(Math.abs(at(5.5 - 1e-9, false)[0] - 2.7) < 0.01);
});

test("a CA–CA gap over 4.2 Å, or a change of chain, makes two pieces that no triangle joins", () => {
  const moved = helix().map((r, k) => k < 6 ? r
    : { ...r, atoms: r.atoms.map((a) => ({ ...a, at: [a.at[0], a.at[1], a.at[2] + 10] as Vec })) });
  const chains = [...helix().slice(0, 6), ...helix().slice(6).map((r) => ({ ...r, chain: "B" }))];
  for (const residues of [moved, chains]) {
    const scene = sceneOf(residues);
    const mesh = build(scene, Array(12).fill(1));
    const expected = counts([6, 6]);
    assert.equal(mesh.residues.length, expected.vertices);
    assert.equal(mesh.indices.length, expected.indices);
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const sides = [0, 1, 2].map((k) => mesh.residues[mesh.indices[t + k]] < 6);
      assert.ok(sides[0] === sides[1] && sides[1] === sides[2], `triangle ${t / 3} joins the pieces`);
    }
  }
  // Under 4.2 Å, one piece.
  assert.equal(build(sceneOf(helix()), Array(12).fill(1)).residues.length, counts([12]).vertices);
});

test("a residue alone gets drawn 0, as do residues excluded or without a code", () => {
  const scene = sceneOf(strand());
  const one = build(scene, STRAND_SS, [1, 0, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(Array.from(one.drawn), [0, 0, 1, 1, 1, 1, 1, 1]);
  assert.equal(one.residues.length, counts([6], 1).vertices); // the wall before its arrow
  assert.ok(one.residues.every((r) => r >= 2));
  const alone = build(scene, STRAND_SS, [0, 0, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(alone.drawn), Array(8).fill(0));
  assert.equal(alone.positions.length, 0);
  assert.equal(alone.indices.length, 0);
  const coded = build(scene, [3, 3, 0, 3, 3, 3, 3, 3]);
  assert.deepEqual(Array.from(coded.drawn), [1, 1, 0, 1, 1, 1, 1, 1]);
  assert.equal(coded.residues.length, counts([2, 5]).vertices);
});

test("each vertex takes the colour of its residue, the nearest CA along the curve", () => {
  const scene = sceneOf(strand());
  const colors = colorsOf(8);
  const mesh = build(scene, STRAND_SS);
  for (let v = 0; v < mesh.residues.length; v++) assert.equal(mesh.colors[v], colors[mesh.residues[v]]);
  const rows = rowsOf(8, STRAND_WALLS), rings = rows.length;
  rows.forEach(({ j }, k) => {
    for (let i = 0; i < P; i++) {
      const r = mesh.residues[k * P + i];
      assert.ok(Math.abs(j / SUB - r) <= 0.5, `ring ${k} has residue ${r}`);
    }
  });
  // The caps: the first and the last residue.
  for (let i = 0; i <= P; i++) {
    assert.equal(mesh.residues[rings * P + i], 0);
    assert.equal(mesh.residues[rings * P + P + 1 + i], 7);
  }
});

test("the curve follows the positions given, not the scene's own", () => {
  const scene = sceneOf(helix());
  const shifted = scene.positions.map((p, i) => p + [5, -3, 2][i % 3]);
  const a = build(scene, Array(12).fill(1)), b = build(scene, Array(12).fill(1), undefined, shifted);
  for (let i = 0; i < a.positions.length; i++) {
    assert.ok(Math.abs(b.positions[i] - a.positions[i] - [5, -3, 2][i % 3]) < 1e-3, `coordinate ${i}`);
    assert.ok(Math.abs(b.normals[i] - a.normals[i]) < 1e-5, `normal ${i}`);
  }
});

test("the mesh is deterministic", () => {
  const scene = sceneOf(strand());
  const a = build(scene, STRAND_SS), b = build(scene, STRAND_SS);
  for (const key of ["positions", "normals", "colors", "residues", "indices", "drawn"] as const) {
    assert.deepEqual(Array.from(a[key]), Array.from(b[key]), key);
  }
});

test("a 2000-residue backbone builds in under 250 ms", () => {
  const scene = sceneOf(helix(2000));
  const pattern = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3, 3, 3, 2, 2, 2, 2, 2, 3, 3];
  const ss = Uint8Array.from({ length: 2000 }, (_, r) => pattern[r % pattern.length]);
  // A warm-up build first (the JIT), then the best of three: the test files run in parallel and share the machine.
  build(sceneOf(helix(40)), ss.subarray(0, 40));
  let elapsed = Infinity;
  for (let attempt = 0; attempt < 3; attempt++) {
    const begin = performance.now();
    const mesh = build(scene, ss);
    elapsed = Math.min(elapsed, performance.now() - begin);
    // Walls: a helix's two ends, a strand's start and its arrow's base, every 20 residues; the last coil ends the chain.
    assert.equal(mesh.residues.length, counts([2000], 4 * 100 - 1).vertices);
  }
  // About 25 ms alone; the gates run it beside the other test files and a GPU check, which has taken it past 120 ms.
  // 250 ms still catches what it is for: a build that grows faster than the residues.
  assert.ok(elapsed < 250, `${elapsed.toFixed(1)} ms`);
});

/** A unit vector across the strand of these CAs: perpendicular to its axis (first CA to last). */
function across(cas: Vec[]): Vec {
  const axis = unit(sub(cas[cas.length - 1], cas[0]));
  const side = cross(axis, [0, 0, 1]);
  return unit(norm(side) > 0.1 ? side : cross(axis, [1, 0, 0]));
}
const along = (p: Vec, d: Vec, t: number): Vec => [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t];
const coil = (count: number) => new Uint8Array(count).fill(3);

test("pickCartoon: a ray through a residue's CA hits the tube there, and gives that residue", () => {
  const scene = sceneOf(strand());
  const mesh = build(scene, coil(8)), cas = casOf(scene), n = across(cas);
  for (const k of [1, 3, 6]) {
    const origin = along(cas[k], n, 20), direction: Vec = [-n[0], -n[1], -n[2]];
    const hit = pickCartoon(mesh, origin, direction);
    assert.ok(hit, `residue ${k}`);
    assert.equal(hit.residue, k);
    // The tube's surface, about its radius before the CA (the strand's bends tilt the rings beside it a little).
    assert.ok(Math.abs(hit.distance - (20 - CARTOON.coilRadius)) < 0.15, `${hit.distance}`);
  }
});

test("pickCartoon: a ray beside the strand, or pointing away from it, hits nothing", () => {
  const scene = sceneOf(strand());
  const mesh = build(scene, coil(8)), cas = casOf(scene), n = across(cas);
  const axis = unit(sub(cas[7], cas[0])), side = unit(cross(axis, n));
  const beside = along(along(cas[3], side, 6), n, 20);
  assert.equal(pickCartoon(mesh, beside, [-n[0], -n[1], -n[2]]), null);
  assert.equal(pickCartoon(mesh, along(cas[3], n, 20), n), null);
  // Nothing at all to hit: an empty mesh.
  assert.equal(pickCartoon(build(scene, coil(8), new Uint8Array(8)), along(cas[3], n, 20), [-n[0], -n[1], -n[2]]),
    null);
});

test("pickCartoon: of two strands on the ray, the nearer is hit, from either side", () => {
  const a = strand(), cas = casOf(sceneOf(a)), n = across(cas);
  const b = backbone(8, 180, 180, "B").map((r) => ({ ...r,
    atoms: r.atoms.map((atom) => ({ ...atom, at: along(atom.at, n, 8) })) }));
  const scene = sceneOf([...a, ...b]);
  const mesh = build(scene, coil(16));
  const down: Vec = [-n[0], -n[1], -n[2]];
  const fromB = pickCartoon(mesh, along(cas[4], n, 20), down);
  assert.ok(fromB);
  assert.equal(fromB.residue, 8 + 4);
  assert.ok(Math.abs(fromB.distance - (12 - CARTOON.coilRadius)) < 0.02, `${fromB.distance}`);
  const fromA = pickCartoon(mesh, along(cas[4], n, -20), n);
  assert.ok(fromA);
  assert.equal(fromA.residue, 4);
  assert.ok(Math.abs(fromA.distance - (20 - CARTOON.coilRadius)) < 0.02, `${fromA.distance}`);
});

test("pickCartoon: hits nearer than the minimum distance are skipped, the tube's far side behind them is hit", () => {
  const scene = sceneOf(strand());
  const mesh = build(scene, coil(8)), cas = casOf(scene), n = across(cas);
  const origin = along(cas[3], n, 20), down: Vec = [-n[0], -n[1], -n[2]];
  const far = pickCartoon(mesh, origin, down, 20);
  assert.ok(far);
  assert.equal(far.residue, 3);
  assert.ok(Math.abs(far.distance - (20 + CARTOON.coilRadius)) < 0.15, `${far.distance}`);
  assert.equal(pickCartoon(mesh, origin, down, 21), null);
});

// Nucleic acids: a tube through each nucleotide's guide atom (its P, else its C4').

/** Nucleotide k's P, on a gentle helix: consecutive ones about 6.7 Å apart. */
const phosphate = (k: number): Vec => [6.5 * k, 3 * Math.cos(0.6 * k), 3 * Math.sin(0.6 * k)];
const offset = (p: Vec, d: Vec): Vec => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];

/**
 * A strand of nucleotides: P, OP1 (when it has a P), O5', C5', C4', C1', N9 and C8 each, about phosphate(k). The first
 * is a 5' end without its P unless withFirstP.
 */
function dnaStrand(count: number, withFirstP = true, chain = "B"): ResidueSpec[] {
  const out: ResidueSpec[] = [];
  for (let k = 0; k < count; k++) {
    const p = phosphate(k), atoms: { name: string; at: Vec }[] = [];
    if (k > 0 || withFirstP) atoms.push({ name: "P", at: p }, { name: "OP1", at: offset(p, [0.5, -1.3, 0]) });
    atoms.push({ name: "O5'", at: offset(p, [1, 0.5, 0]) }, { name: "C5'", at: offset(p, [1.8, 1, 0]) },
      { name: "C4'", at: offset(p, [2.5, 2, 0.5]) }, { name: "C1'", at: offset(p, [3, 3.5, 0.5]) },
      { name: "N9", at: offset(p, [3, 5, 0.5]) }, { name: "C8", at: offset(p, [4, 6, 0.5]) });
    out.push({ resn: "DA", resi: k + 1, chain, category: "nucleic", atoms });
  }
  return out;
}

/** The position of atom i. */
const atomAt = (scene: Scene, i: number, positions = scene.positions): Vec =>
  [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
/** Ring j's centre (the mean of its vertices), in a piece whose vertices start at base. */
function ringCentre(mesh: CartoonMesh, base: number, j: number): Vec {
  const c: Vec = [0, 0, 0];
  for (let i = 0; i < P; i++) for (let k = 0; k < 3; k++) c[k] += mesh.positions[(base + j * P + i) * 3 + k] / P;
  return c;
}
const near = (a: Vec, b: Vec, tolerance: number, what: string) =>
  assert.ok(norm(sub(a, b)) < tolerance, `${what}: ${a} against ${b}`);

test("a strand of nucleotides is one round tube through its P atoms, with its caps, each residue owning its span", () => {
  const scene = sceneOf(dnaStrand(4));
  const mesh = build(scene, new Uint8Array(4));
  const { vertices, indices } = counts([4]);
  assert.equal(mesh.residues.length, vertices);
  assert.equal(mesh.indices.length, indices);
  assert.deepEqual(Array.from(mesh.drawn), [1, 1, 1, 1]);
  const guides = Array.from(nucleotideAtoms(scene).guide, (i) => atomAt(scene, i));
  guides.forEach((g, k) => near(g, phosphate(k), 1e-5, `guide ${k}`));
  const rings = ringsOf(4), colors = colorsOf(4), r = CARTOON.nucleicRadius;
  let previousSide: Vec | null = null;
  for (let j = 0; j < rings; j++) {
    const centre = ringCentre(mesh, 0, j);
    near(centre, curveAt(guides, j / SUB), 1e-3, `ring ${j}`);
    const owner = Math.min(Math.floor(j / SUB + 0.5), 3);
    for (let i = 0; i < P; i++) {
      const v = j * P + i, out = sub(vertex(mesh, v), centre);
      assert.ok(Math.abs(norm(out) - r) < 1e-4, `ring ${j} vertex ${i} at ${norm(out)} Å from the curve`);
      // The normal points straight out of the round tube.
      near(normal(mesh, v), [out[0] / r, out[1] / r, out[2] / r], 1e-4, `normal ${v}`);
      assert.equal(mesh.residues[v], owner);
      assert.equal(mesh.colors[v], colors[owner]);
    }
    // S (vertex 0's direction) is carried without twist: it turns little from ring to ring.
    const side = unit(sub(vertex(mesh, j * P), centre));
    if (previousSide) assert.ok(dot(side, previousSide) > 0.95, `S turns at ring ${j}`);
    previousSide = side;
  }
  // The caps: centred on the end P atoms, facing out along the curve, in their end residues.
  const start = rings * P, end = start + P + 1;
  near(vertex(mesh, start), guides[0], 1e-4, "start cap");
  near(vertex(mesh, end), guides[3], 1e-4, "end cap");
  const t0 = unit(sub(curveAt(guides, 0.01), guides[0])), t1 = unit(sub(guides[3], curveAt(guides, 2.99)));
  for (let i = 0; i <= P; i++) {
    assert.ok(dot(normal(mesh, start + i), t0) < -0.999);
    assert.ok(dot(normal(mesh, end + i), t1) > 0.999);
    assert.equal(mesh.residues[start + i], 0);
    assert.equal(mesh.residues[end + i], 3);
  }
});

test("a 5' end without a P is guided by its C4' (or C4*), the next ones by their P", () => {
  const scene = sceneOf(dnaStrand(3, false));
  const { guide, c4 } = nucleotideAtoms(scene);
  assert.equal(guide[0], c4[0]);
  near(atomAt(scene, guide[1]), phosphate(1), 1e-5, "P of the second");
  const mesh = build(scene, new Uint8Array(3));
  assert.deepEqual(Array.from(mesh.drawn), [1, 1, 1]);
  near(ringCentre(mesh, 0, 0), atomAt(scene, c4[0]), 1e-3, "the first ring on the C4'");
  // Old files' names.
  const old = sceneOf(dnaStrand(2, false).map((r) => ({ ...r,
    atoms: r.atoms.map((a) => ({ ...a, name: a.name.replace("'", "*") })) })));
  const oldAtoms = nucleotideAtoms(old);
  assert.ok(oldAtoms.c4[0] >= 0);
  assert.equal(oldAtoms.guide[0], oldAtoms.c4[0]);
  assert.deepEqual(Array.from(build(old, new Uint8Array(2)).drawn), [1, 1]);
});

test("a gap between guide atoms over 8 Å, a change of chain or a protein residue splits the tube", () => {
  const scene = sceneOf(dnaStrand(4));
  // Residues 2 and 3 moved 10 Å along x: P1–P2 is then over 8 Å.
  const moved = scene.positions.slice();
  for (let i = 0; i < scene.header.atoms; i++) if (scene.residueIndex[i] >= 2) moved[i * 3] += 10;
  for (const mesh of [build(scene, new Uint8Array(4), undefined, moved),
    build(sceneOf([...dnaStrand(2), ...dnaStrand(4).slice(2).map((r) => ({ ...r, chain: "C" }))]), new Uint8Array(4))]) {
    const { vertices, indices } = counts([2, 2]);
    assert.equal(mesh.residues.length, vertices);
    assert.equal(mesh.indices.length, indices);
    // No triangle joins the two pieces.
    const half = vertices / 2;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const sides = [0, 1, 2].map((k) => mesh.indices[t + k] < half);
      assert.ok(sides.every((s) => s === sides[0]), `triangle ${t / 3} joins the pieces`);
    }
    assert.deepEqual(Array.from(mesh.drawn), [1, 1, 1, 1]);
  }
  // A protein residue (with a CA, not a nucleotide) in the middle: two pieces of 2, the residue drawn 0.
  const strand = dnaStrand(5);
  const amino: ResidueSpec = { resn: "ALA", resi: 9, chain: "B", category: "protein",
    atoms: [{ name: "CA", at: offset(phosphate(2), [0, 0.5, 0]) }] };
  const mixed = sceneOf([...strand.slice(0, 2), amino, ...strand.slice(3)]);
  const mesh = build(mixed, new Uint8Array(5));
  assert.equal(mesh.residues.length, counts([2, 2]).vertices);
  assert.deepEqual(Array.from(mesh.drawn), [1, 1, 0, 1, 1]);
  // A nucleotide not included, or alone, gets no geometry.
  assert.deepEqual(Array.from(build(scene, new Uint8Array(4), [1, 0, 1, 1]).drawn), [0, 0, 1, 1]);
});

test("a protein's mesh is unchanged by nucleic acids beside it: its vertices first, byte for byte", () => {
  const alone = sceneOf(helix());
  const ss = secondaryStructure(alone);
  const both = sceneOf([...helix(), ...dnaStrand(4)]);
  const ssBoth = new Uint8Array(16);
  ssBoth.set(ss);
  const a = build(alone, ss), b = build(both, ssBoth);
  const n = a.residues.length, x = a.indices.length;
  assert.equal(b.residues.length, n + counts([4]).vertices);
  assert.deepEqual(b.positions.subarray(0, n * 3), a.positions);
  assert.deepEqual(b.normals.subarray(0, n * 3), a.normals);
  assert.deepEqual(b.colors.subarray(0, n), a.colors);
  assert.deepEqual(b.residues.subarray(0, n), a.residues);
  assert.deepEqual(b.indices.subarray(0, x), a.indices);
  // The tube after them, in the nucleotides' residues.
  for (let v = n; v < b.residues.length; v++) assert.ok(b.residues[v] >= 12);
  for (let t = x; t < b.indices.length; t++) assert.ok(b.indices[t] >= n);
  assert.deepEqual(Array.from(b.drawn), Array(16).fill(1));
});

test("the tube is picked and selected by residue, as a protein's ribbon", () => {
  const scene = sceneOf(dnaStrand(4));
  const mesh = build(scene, new Uint8Array(4));
  const p2 = phosphate(2), origin = offset(p2, [0, 0, 20]);
  const hit = pickCartoon(mesh, origin, [0, 0, -1]);
  assert.ok(hit);
  assert.equal(hit.residue, 2);
  // Selecting residue 2's base atom selects its span of the tube.
  const mask = new Uint8Array(scene.header.atoms);
  const n9 = scene.header.names.atoms.indexOf("N9");
  for (let i = 0; i < mask.length; i++) if (scene.residueIndex[i] === 2 && scene.atomNames[i] === n9) mask[i] = 1;
  const alphas = selectionAlphas(mesh, mask);
  for (let v = 0; v < alphas.length; v++) {
    assert.equal(alphas[v], mesh.residues[v] === 2 ? SELECTED_ALPHA : UNSELECTED_ALPHA);
  }
});
