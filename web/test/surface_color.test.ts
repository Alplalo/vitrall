import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScenes } from "../src/core/objects.ts";
import type { Scene } from "../src/core/scene.ts";
import {
  build, CHAIN_COLORS, DEFAULT_STYLE, type Rule, SURFACE_CHAIN_LIGHTEN, surfaceChainColors,
} from "../src/core/palette.ts";
import { blendColors, blendOpacities, SURFACE, type SurfaceMesh } from "../src/core/surface.ts";
import { ribbonOpacities } from "../src/core/cartoon.ts";
import { aminoAcid, parentAminoAcid } from "../src/core/residues.ts";
import {
  atomCharges, atomHydrophobicity, chargeColors, groupCharges, hydrophobicityColors, potentialColors, rampColor, RAMPS,
  SURFACE_COLOR, surfacePotentials, valueRange,
} from "../src/core/surface_color.ts";

const CATEGORIES = ["other", "protein", "nucleic", "ion", "ligand"];

type Row = [name: string, residue: string, number: number, chain: string, element: number, category: string];

/** A scene of these atoms, along x one ångström apart; a residue is a run of atoms with one name, number and chain. */
function sceneOf(rows: Row[]): Scene {
  const n = rows.length;
  const atomTable = [...new Set(rows.map((a) => a[0]))];
  const residueTable = [...new Set(rows.map((a) => a[1]))];
  const chainTable = [...new Set(rows.map((a) => a[3]))];
  const residues: Row[] = [];
  const residueIndex = new Uint32Array(n);
  rows.forEach((a, i) => {
    const last = residues[residues.length - 1];
    if (!last || last[1] !== a[1] || last[2] !== a[2] || last[3] !== a[3]) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [Math.max(1, n - 1), 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(rows.flatMap((_, i) => [i, 0, 0])),
    elements: Uint8Array.from(rows.map((a) => a[4])),
    categories: Uint8Array.from(rows.map((a) => CATEGORIES.indexOf(a[5]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(rows.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r[1]))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r[3]))),
    residueNumbers: new Int32Array(residues.map((r) => r[2])),
  };
}

const [C, N, O, NA, S, CL, FE] = [6, 7, 8, 11, 16, 17, 26];

/**
 * Chain A: LYS 1 (N, CA, NZ), ASP 2 (N, CA, OD1, OD2), ARG 3 (N, CA, NE, NH1, NH2, O, OXT); chain B: GLY 1 (N, CA, O);
 * a nucleotide DA 1 on chain C (P, OP1, OP2); a sodium ion NA 100 and a magnesium MG 101.
 */
function fixture(): Scene {
  return sceneOf([
    ["N", "LYS", 1, "A", N, "protein"], ["CA", "LYS", 1, "A", C, "protein"], ["NZ", "LYS", 1, "A", N, "protein"],
    ["N", "ASP", 2, "A", N, "protein"], ["CA", "ASP", 2, "A", C, "protein"], ["OD1", "ASP", 2, "A", O, "protein"],
    ["OD2", "ASP", 2, "A", O, "protein"],
    ["N", "ARG", 3, "A", N, "protein"], ["CA", "ARG", 3, "A", C, "protein"], ["NE", "ARG", 3, "A", N, "protein"],
    ["NH1", "ARG", 3, "A", N, "protein"], ["NH2", "ARG", 3, "A", N, "protein"], ["O", "ARG", 3, "A", O, "protein"],
    ["OXT", "ARG", 3, "A", O, "protein"],
    ["N", "GLY", 1, "B", N, "protein"], ["CA", "GLY", 1, "B", C, "protein"], ["O", "GLY", 1, "B", O, "protein"],
    ["P", "DA", 1, "C", 15, "nucleic"], ["OP1", "DA", 1, "C", O, "nucleic"], ["OP2", "DA", 1, "C", O, "nucleic"],
    ["NA", "NA", 100, "A", NA, "ion"],
    ["MG", "MG", 101, "A", 12, "ion"],
  ]);
}

const all = (scene: Scene) => new Uint8Array(scene.header.atoms).fill(1);
const near = (a: number, b: number, eps = 1e-5) => Math.abs(a - b) < eps;

test("charges: each group's charge spread evenly over its atoms; termini, phosphates and ions", () => {
  const scene = fixture();
  const q = atomCharges(scene, all(scene));
  const expected = [
    1, 0, 1, // LYS 1: the chain's first N, NZ
    0, 0, -0.5, -0.5, // ASP 2: OD1, OD2
    0, 0, 1 / 3, 1 / 3, 1 / 3, -0.5, -0.5, // ARG 3: NE, NH1, NH2; the chain's last O and OXT
    1, 0, -1, // GLY 1 on chain B: its own first N, its last O (no OXT)
    0, -0.5, -0.5, // DA: OP1, OP2
    1, 2, // Na+, Mg2+
  ];
  assert.equal(q.length, expected.length);
  expected.forEach((v, i) => assert.ok(near(q[i], v), `atom ${i}: ${q[i]}, expected ${v}`));
  // Group sums: Arg's three nitrogens +1 in all, the C-terminus −1 in all.
  assert.ok(near(q[9] + q[10] + q[11], 1));
  assert.ok(near(q[12] + q[13], -1));
  assert.ok(near([...q].reduce((a, b) => a + b, 0), 1 + 1 - 1 + 1 - 1 + 1 - 1 - 1 + 1 + 2));
  // The group's charge, not the atom's share.
  const g = groupCharges(scene, all(scene));
  assert.deepEqual([g[2], g[5], g[10], g[12], g[13], g[18], g[21]], [1, -1, 1, -1, -1, -1, 2]);
  assert.equal(g[1], 0);
});

test("a chain's termini in a composed scene: each block's chain its own, whoever owns its atoms", () => {
  const gly = (number: number): Row[] => [["N", "GLY", number, "A", N, "protein"],
    ["CA", "GLY", number, "A", C, "protein"], ["O", "GLY", number, "A", O, "protein"]];
  // One scene: one chain A of two residues.
  const one = sceneOf([...gly(1), ...gly(2)]);
  assert.deepEqual([...atomCharges(one, all(one))], [1, 0, 0, 0, 0, -1]);
  // Two objects, both chain A: each block its own chain, as when the objects were one apiece.
  const two = composeScenes([{ name: "a", scene: sceneOf(gly(1)) }, { name: "b", scene: sceneOf(gly(2)) }]);
  assert.deepEqual([...atomCharges(two, all(two))], [1, 0, -1, 1, 0, -1]);
  // The blocks, not the owners: every atom given to the first object, the chains stay.
  two.atomOwners!.fill(0);
  two.residueOwners!.fill(0);
  assert.deepEqual([...atomCharges(two, all(two))], [1, 0, -1, 1, 0, -1]);
});

test("charges only on the atoms in the mask; His is neutral; atoms alone in their residue are ions", () => {
  const scene = fixture();
  const mask = all(scene);
  mask[20] = 0; // the sodium
  mask[9] = 0; // Arg's NE: its share is not handed to the others
  const q = atomCharges(scene, mask);
  assert.equal(q[20], 0);
  assert.equal(q[9], 0);
  assert.ok(near(q[10], 1 / 3));
  const his = sceneOf([["N", "HIS", 5, "A", N, "protein"], ["CA", "HIS", 5, "A", C, "protein"],
    ["ND1", "HIS", 5, "A", N, "protein"], ["NE2", "HIS", 5, "A", N, "protein"], ["CA", "ALA", 6, "A", C, "protein"],
    ["CL", "CL", 200, "A", CL, "other"]]);
  const h = atomCharges(his, all(his));
  assert.deepEqual([...h].map((v) => Math.round(v * 100) / 100), [1, 0, 0, 0, 0, -1]);
});

test("Amber's terminal names (NLYS, CASP) are read as their amino acid's, the termini kept", () => {
  const named = (lys: string, asp: string) => sceneOf([
    ["N", lys, 1, "A", N, "protein"], ["CA", lys, 1, "A", C, "protein"], ["NZ", lys, 1, "A", N, "protein"],
    ["N", asp, 2, "A", N, "protein"], ["OD1", asp, 2, "A", O, "protein"], ["OD2", asp, 2, "A", O, "protein"],
    ["O", asp, 2, "A", O, "protein"], ["OXT", asp, 2, "A", O, "protein"],
  ]);
  const amber = named("NLYS", "CASP"), plain = named("LYS", "ASP");
  const q = atomCharges(amber, all(amber));
  assert.deepEqual([...q], [...atomCharges(plain, all(plain))]);
  assert.deepEqual([...q], [1, 0, 1, 0, -0.5, -0.5, -0.5, -0.5]);
  assert.deepEqual([...groupCharges(amber, all(amber))], [...groupCharges(plain, all(plain))]);
  const h = atomHydrophobicity(amber);
  assert.deepEqual([...h], [...atomHydrophobicity(plain)]);
  assert.ok([...h.slice(0, 3)].every((v) => near(v, -3.9)) && [...h.slice(3)].every((v) => near(v, -3.5)));
  // Not an amino acid's name after its N or C: as it is.
  assert.equal(aminoAcid("NLYS"), "LYS");
  assert.equal(aminoAcid("CALA"), "ALA");
  assert.equal(aminoAcid("NXYZ"), "NXYZ");
  assert.equal(aminoAcid("NA"), "NA");
  assert.equal(aminoAcid("LYS"), "LYS");
});

test("hydrophobicity: force-field names (HIE, NHID, CHIE, CYX…) take their parent amino acid's value", () => {
  const names = ["HIE", "NHID", "CHIE", "HID", "HIP", "HSD", "HSE", "HSP", "CYX", "CYM", "ASH", "GLH", "LYN", "MSE",
    "SEP", "TPO", "PTR", "NALA", "CLYS", "NCYX"];
  const parents = ["HIS", "HIS", "HIS", "HIS", "HIS", "HIS", "HIS", "HIS", "CYS", "CYS", "ASP", "GLU", "LYS", "MET",
    "SER", "THR", "TYR", "ALA", "LYS", "CYS"];
  names.forEach((name, k) => assert.equal(parentAminoAcid(name), parents[k], name));
  assert.equal(parentAminoAcid("NXYZ"), "NXYZ");
  assert.equal(parentAminoAcid("XHIE"), "XHIE");
  assert.equal(parentAminoAcid("LIG"), "LIG");
  // A carbon and an oxygen of each: both take the parent's value, not their element's.
  const rows: Row[] = names.flatMap((resn, k): Row[] =>
    [["CA", resn, k + 1, "A", C, "protein"], ["O", resn, k + 1, "A", O, "protein"]]);
  const h = atomHydrophobicity(sceneOf(rows));
  const kd: Record<string, number> = { HIS: -3.2, CYS: 2.5, ASP: -3.5, GLU: -3.5, LYS: -3.9, MET: 1.9, SER: -0.8,
    THR: -0.7, TYR: -1.3, ALA: 1.8 };
  names.forEach((name, k) => {
    const v = kd[parents[k]];
    assert.ok(near(h[2 * k], v) && near(h[2 * k + 1], v), `${name}: ${h[2 * k]}, ${h[2 * k + 1]}`);
  });
  // HIE, NHID and CHIE give HIS's −3.2; CYX gives CYS's 2.5.
  assert.ok(near(h[0], -3.2) && near(h[2], -3.2) && near(h[4], -3.2));
  assert.ok(near(h[16], 2.5));
  // Charges are unchanged: a variant's side chain carries none (HIE neutral, ASH not Asp's carboxylate).
  const ash = sceneOf([["CA", "ASH", 5, "A", C, "protein"], ["OD1", "ASH", 5, "A", O, "protein"],
    ["OD2", "ASH", 5, "A", O, "protein"], ["CA", "ALA", 6, "A", C, "protein"]]);
  assert.deepEqual([...atomCharges(ash, all(ash))], [0, 0, 0, 0]);
});

/**
 * A mesh of these vertices and normals, each vertex's nearest atom given and its colour that atom's alone, unless
 * `blends` gives a vertex its atoms and weights.
 */
function meshOf(positions: number[], normals: number[], nearest: number[] = [],
                blends: Map<number, [number, number][]> = new Map()): SurfaceMesh {
  const v = positions.length / 3;
  const near = Uint32Array.from(nearest.length ? nearest : new Array<number>(v).fill(0));
  const blendAtoms = new Uint32Array(SURFACE.blend * v), blendWeights = new Float32Array(SURFACE.blend * v);
  for (let k = 0; k < v; k++) {
    (blends.get(k) ?? [[near[k], 1]]).forEach(([atom, w], j) => {
      blendAtoms[SURFACE.blend * k + j] = atom;
      blendWeights[SURFACE.blend * k + j] = w;
    });
  }
  return {
    positions: Float32Array.from(positions), normals: Float32Array.from(normals), colors: new Uint32Array(v),
    residues: new Uint32Array(v), indices: new Uint32Array(0), drawn: new Uint8Array(0),
    atomResidues: new Uint32Array(0), nearest: near, blendAtoms, blendWeights,
  };
}

test("the potential: its sign by the charge, 1/r² at the probe 1.4 Å out, rᵢ held at 2 Å, clamped for its colour", () => {
  // Vertices along x with normals along +x (one not unit length): the probes at 4.4, 6.4 and 1.6 Å from the origin.
  const mesh = meshOf([3, 0, 0, 5, 0, 0, 0.2, 0, 0], [1, 0, 0, 2, 0, 0, 1, 0, 0]);
  const plus = surfacePotentials(mesh, [0, 0, 0], [1]);
  const minus = surfacePotentials(mesh, [0, 0, 0], [-1]);
  assert.ok(plus[0] > 0 && minus[0] < 0);
  assert.ok(near(plus[0], 140 / (4.4 * 4.4), 1e-4));
  assert.ok(near(plus[1], 140 / (6.4 * 6.4), 1e-4));
  assert.ok(near(plus[0] / plus[1], (6.4 * 6.4) / (4.4 * 4.4), 1e-4));
  assert.ok(near(minus[0], -plus[0]));
  // Nearer than 2 Å: held at 2 Å.
  assert.ok(near(plus[2], SURFACE_COLOR.coulomb / 4, 1e-4));
  // Clamped to ±R: 35 kT/e is the ramp's positive end at R 10, and halfway at R 70.
  assert.deepEqual([...potentialColors([plus[2], minus[2], 0], 10)],
    [rampColor(RAMPS.charge, 1), rampColor(RAMPS.charge, -1), rampColor(RAMPS.charge, 0)]);
  assert.equal(potentialColors([35], 70)[0], rampColor(RAMPS.charge, 0.5));
  // Clamped before dividing by R: a tiny R still gives the ramp's two ends.
  assert.deepEqual([...potentialColors([10, -10], 1e-310)], [rampColor(RAMPS.charge, 1), rampColor(RAMPS.charge, -1)]);
  assert.deepEqual(valueRange(plus), [plus[1], plus[2]]);
  assert.deepEqual(valueRange([]), [0, 0]);
  // No charge: 0 everywhere.
  assert.deepEqual([...surfacePotentials(mesh, [0, 0, 0], [0])], [0, 0, 0]);
});

test("charge colouring: each atom its group's charge, ±1 the ramp's ends, blended over a vertex's atoms", () => {
  const scene = fixture();
  const g = groupCharges(scene, all(scene));
  // The last vertex blends NH1 (+1) and OD1 (−1) half and half: the ramp's ends' mean.
  const mesh = meshOf([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0],
    [10, 5, 1, 21, 10], new Map([[4, [[10, 0.5], [5, 0.5]]]]));
  const mean = blendColors(meshOf([0, 0, 0], [1, 0, 0], [0], new Map([[0, [[0, 0.5], [1, 0.5]]]])),
    [rampColor(RAMPS.charge, 1), rampColor(RAMPS.charge, -1)])[0];
  assert.deepEqual([...chargeColors(mesh, g)], [rampColor(RAMPS.charge, 1), rampColor(RAMPS.charge, -1),
    rampColor(RAMPS.charge, 0), rampColor(RAMPS.charge, 1), mean]);
  // (#2e5fb0 + #c0392b) / 2, rounded.
  assert.deepEqual([mean & 255, (mean >>> 8) & 255, (mean >>> 16) & 255], [119, 76, 110]);
});

test("the surface's opacities blend its atoms' with the colours' weights; none without an array", () => {
  // Vertex 0 its atom 0's alone, vertex 1 atoms 0 and 1 at 0.25 and 0.75, vertex 2 atom 2's.
  const mesh = meshOf([0, 0, 0, 1, 0, 0, 2, 0, 0], [1, 0, 0, 1, 0, 0, 1, 0, 0], [0, 1, 2],
    new Map([[1, [[0, 0.25], [1, 0.75]]]]));
  const faded = blendOpacities(mesh, [0.4, 1, 0.8]);
  assert.deepEqual(Array.from(faded.opacities!), [Math.fround(0.4), Math.fround(0.25 * 0.4 + 0.75), Math.fround(0.8)]);
  // The rest of the mesh as it was; no array: none on the mesh (the key absent), the mesh itself when it had none.
  assert.equal(faded.colors, mesh.colors);
  // Opaque atoms blend to exactly 1, whatever the weights' rounding (a third each, in float32, sums to no exact 1);
  // a translucent atom, however little (99.95%), of some weight leaves the vertex under 1, translucent.
  const thirds = meshOf([0, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0], [0, 1],
    new Map([[0, [[0, 1 / 3], [1, 1 / 3], [2, 1 / 3]]], [1, [[0, 1 / 3], [1, 1 / 3], [2, 1 / 3]]]]));
  assert.deepEqual(Array.from(blendOpacities(thirds, [1, 1, 1]).opacities!), [1, 1]);
  const faint = blendOpacities(thirds, [1, 0.9995, 1]).opacities!;
  assert.ok(faint[0] < 1 && faint[0] > 0.999);
  assert.equal(blendOpacities(mesh, null), mesh);
  const opaque = blendOpacities(faded, null);
  assert.equal("opacities" in opaque, false);
  assert.equal(opaque.positions, mesh.positions);
});

test("the ribbon's opacities: each vertex its residue's; none without an array", () => {
  const mesh = { ...meshOf([0, 0, 0, 1, 0, 0, 2, 0, 0], [1, 0, 0, 1, 0, 0, 1, 0, 0]),
    residues: Uint32Array.from([0, 2, 2]) };
  assert.deepEqual(Array.from(ribbonOpacities(mesh, [0.5, 1, 0.3]).opacities!),
    [Math.fround(0.5), Math.fround(0.3), Math.fround(0.3)]);
  assert.equal(ribbonOpacities(mesh, null), mesh);
});

test("the chain colouring: each chain's colour lightened a quarter toward #f2efe8; a ligand's its own chain's", () => {
  const scene = fixture();
  const colors = surfaceChainColors(scene);
  const lighten = (hex: string) => {
    const v = parseInt(hex.slice(1), 16), to = [0xf2, 0xef, 0xe8];
    const c = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((x, k) => Math.round(x + (to[k] - x) * 0.25));
    return (c[0] | (c[1] << 8) | (c[2] << 16) | (255 << 24)) >>> 0;
  };
  assert.equal(SURFACE_CHAIN_LIGHTEN, 0.25);
  // Chains A (LYS, ASP, ARG), B (GLY), C (DA), then the ions' chain, each its own colour by chain index.
  const chainOf = (i: number) => scene.residueChains[scene.residueIndex[i]];
  for (let i = 0; i < scene.header.atoms; i++) {
    assert.equal(colors[i], lighten(CHAIN_COLORS[chainOf(i) % CHAIN_COLORS.length]), `atom ${i}`);
  }
  // One chain one colour, whatever the elements; two chains two.
  assert.equal(new Set([0, 1, 2, 5, 12].map((i) => colors[i])).size, 1);
  assert.notEqual(colors[0], colors[14]);
});

test("the chain colouring: the colour and scheme rules reaching the surface on top, in order; the others not", () => {
  const scene = fixture();
  const n = scene.header.atoms;
  const base = surfaceChainColors(scene);
  const mask = (...atoms: number[]) => {
    const m = new Uint8Array(n);
    for (const a of atoms) m[a] = 1;
    return m;
  };
  const red: [number, number, number] = [208, 48, 48];
  const packed = (0xd0 | (0x30 << 8) | (0x30 << 16) | (255 << 24)) >>> 0;
  const rules: Rule[] = [
    { kind: "color", value: red, text: "a", mask: mask(0, 1, 2) },
    { kind: "color", value: [0, 255, 0], text: "b", mask: mask(1), part: "atoms" },
    { kind: "color", value: [0, 255, 0], text: "c", mask: mask(2), part: "cartoon" },
    { kind: "scheme", value: "element", text: "d", mask: mask(2, 3), part: "surface" },
    { kind: "color", value: [0, 0, 255], text: "e", mask: mask(4), off: true },
    { kind: "show", value: false, text: "f", mask: mask(5) },
  ];
  const colors = surfaceChainColors(scene, rules);
  const element = build(scene, { ...DEFAULT_STYLE, color: "element" }).colors;
  assert.equal(colors[0], packed);
  assert.equal(colors[1], packed, "a rule on the atoms alone does not reach the surface");
  assert.equal(colors[2], element[2], "the scheme rule on the surface, after the red one");
  assert.equal(colors[3], element[3]);
  assert.equal(colors[4], base[4], "an off rule");
  assert.equal(colors[5], base[5]);
  // The base style's scheme never reaches it: the same colours whatever the style.
  assert.deepEqual([...surfaceChainColors(scene)], [...base]);
});

test("hydrophobicity: Kyte–Doolittle per amino acid, by element otherwise, clamped to ±4.5", () => {
  const values: [string, number][] = [["ILE", 4.5], ["VAL", 4.2], ["LEU", 3.8], ["PHE", 2.8], ["CYS", 2.5],
    ["MET", 1.9], ["ALA", 1.8], ["GLY", -0.4], ["THR", -0.7], ["SER", -0.8], ["TRP", -0.9], ["TYR", -1.3],
    ["PRO", -1.6], ["HIS", -3.2], ["GLU", -3.5], ["GLN", -3.5], ["ASP", -3.5], ["ASN", -3.5], ["LYS", -3.9],
    ["ARG", -4.5]];
  // Two atoms per residue, a carbon and an oxygen: both take the residue's value.
  const rows: Row[] = values.flatMap(([resn], k): Row[] =>
    [["CA", resn, k + 1, "A", C, "protein"], ["O", resn, k + 1, "A", O, "protein"]]);
  const ligand: [number, number][] = [[C, 2], [S, 2], [CL, 2], [9, 2], [35, 2], [53, 2], [N, -3.5], [O, -3.5],
    [FE, 0], [1, 0], [15, 0]];
  ligand.forEach(([element], k) => rows.push([`X${k}`, "LIG", 900, "L", element, "ligand"]));
  const scene = sceneOf(rows);
  const h = atomHydrophobicity(scene);
  values.forEach(([resn, v], k) => {
    assert.ok(near(h[2 * k], v) && near(h[2 * k + 1], v), `${resn}: ${h[2 * k]}, ${h[2 * k + 1]}`);
  });
  ligand.forEach(([element, v], k) => assert.ok(near(h[2 * values.length + k], v), `element ${element}`));
  assert.ok([...h].every((v) => Math.abs(v) <= 4.5));
  const mesh = meshOf([0, 0, 0, 0, 0, 0], [1, 0, 0, 1, 0, 0], [0, 2 * values.length - 1]);
  assert.deepEqual([...hydrophobicityColors(mesh, h)],
    [rampColor(RAMPS.hydrophobicity, 1), rampColor(RAMPS.hydrophobicity, -1)]);
});

test("the ramps: their ends and their middle, linear in each half", () => {
  const pack = (hex: string) => {
    const v = parseInt(hex.slice(1), 16);
    return (((v >> 16) & 255) | (((v >> 8) & 255) << 8) | ((v & 255) << 16) | (255 << 24)) >>> 0;
  };
  assert.equal(rampColor(RAMPS.charge, -1), pack("#c0392b"));
  assert.equal(rampColor(RAMPS.charge, 0), pack("#f2efe8"));
  assert.equal(rampColor(RAMPS.charge, 1), pack("#2e5fb0"));
  assert.equal(rampColor(RAMPS.hydrophobicity, -1), pack("#2a8a8a"));
  assert.equal(rampColor(RAMPS.hydrophobicity, 0), pack("#f2efe8"));
  assert.equal(rampColor(RAMPS.hydrophobicity, 1), pack("#c8902a"));
  // Beyond the ends: clamped.
  assert.equal(rampColor(RAMPS.charge, 3), pack("#2e5fb0"));
  assert.equal(rampColor(RAMPS.charge, -3), pack("#c0392b"));
  // Halfway: the channels' means, rounded (#f2efe8 and #2e5fb0 → (144, 167, 204)).
  const half = rampColor(RAMPS.charge, 0.5);
  assert.deepEqual([half & 255, (half >> 8) & 255, (half >> 16) & 255], [144, 167, 204]);
});
