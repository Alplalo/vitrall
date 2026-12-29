import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CARTOON } from "../src/core/cartoon.ts";
import { arcSlopes, axisSides, helixAxes as axesOf, helixSlopes, piecePath, type PiecePath }
  from "../src/core/cartoon_path.ts";
import type { Scene } from "../src/core/scene.ts";
import { secondaryStructure } from "../src/core/secondary.ts";

const SUB = CARTOON.subdivisions;

type Vec = [number, number, number];

const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec, f: number): Vec => [a[0] * f, a[1] * f, a[2] * f];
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

interface Backbone {
  cas: Vec[];
  /** Each residue's C→O. */
  carbonyls: Vec[];
}

/** A chain of alanines' backbones (as cartoon.test.ts builds them): standard geometry, trans peptides, these φ and ψ. */
function backbone(count: number, phi: number, psi: number): Backbone {
  const cas: Vec[] = [], carbonyls: Vec[] = [];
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
    cas.push(ca);
    carbonyls.push(sub(o, c));
  }
  return { cas, carbonyls };
}

/** An ideal α-helix (φ −57°, ψ −47°). */
const helix = (count = 12) => backbone(count, -57, -47);
/** A straight, fully extended strand (φ = ψ = 180°): its C=O alternate sides. */
const strand = (count = 8) => backbone(count, 180, 180);
/** An ideal β-strand (φ −120°, ψ +130°): its CAs pleated, alternating about its line. */
const pleated = (count = 10) => backbone(count, -120, 130);

/** A protein piece's path (its carbonyls given), or a nucleic piece's through the same points (carbonyls null). */
function pathOf(points: Vec[], carbonyls: Vec[] | null, codes: ArrayLike<number> = new Uint8Array(points.length)):
  PiecePath {
  return piecePath({ points: Float64Array.from(points.flat()),
    carbonyls: carbonyls && Float64Array.from(carbonyls.flat()), codes: Uint8Array.from(codes), subdivisions: SUB });
}

const at = (values: Float64Array, j: number): Vec => [values[j * 3], values[j * 3 + 1], values[j * 3 + 2]];
const angle = (a: Vec, b: Vec) => Math.acos(Math.min(Math.max(dot(a, b) / (norm(a) * norm(b)), -1), 1));

/** A nucleic strand's guide atoms (its P's), as cartoon.test.ts places them. */
const phosphates = (count: number) => Array.from({ length: count }, (_, k): Vec =>
  [6.5 * k, 3 * Math.cos(0.6 * k), 3 * Math.sin(0.6 * k)]);

const CASES: [string, Backbone][] = [["α-helix", helix()], ["β-strand", strand()]];

test("the path has (m − 1) · subdivisions + 1 rings, and passes through each guide point at u = k", () => {
  for (const [name, { cas, carbonyls }] of CASES) {
    for (const path of [pathOf(cas, carbonyls), pathOf(cas, null)]) {
      const m = cas.length, rings = (m - 1) * SUB + 1;
      assert.equal(path.rings, rings, name);
      for (const values of [path.curve, path.tangents, path.sides]) assert.equal(values.length, rings * 3, name);
      for (let k = 0; k < m; k++) {
        const d = norm(sub(at(path.curve, k * SUB), cas[k]));
        assert.ok(d < 1e-9, `${name}: ring ${k * SUB} is ${d} from CA ${k}`);
      }
    }
  }
});

test("the tangents are unit, the sides unit and perpendicular to them", () => {
  for (const [name, { cas, carbonyls }] of CASES) {
    for (const path of [pathOf(cas, carbonyls), pathOf(cas, null)]) {
      for (let j = 0; j < path.rings; j++) {
        const t = at(path.tangents, j), s = at(path.sides, j);
        assert.ok(Math.abs(norm(t) - 1) < 1e-9, `${name}: ring ${j}'s tangent is ${norm(t)} long`);
        assert.ok(Math.abs(norm(s) - 1) < 1e-9, `${name}: ring ${j}'s side is ${norm(s)} long`);
        assert.ok(Math.abs(dot(t, s)) < 1e-9, `${name}: ring ${j}'s side is ${dot(t, s)} along its tangent`);
      }
    }
  }
});

test("a coil residue's side at its CA is its C→O made perpendicular to the tangent, up to its sign", () => {
  for (const [name, { cas, carbonyls }] of CASES) {
    for (const codes of [new Uint8Array(cas.length), new Uint8Array(cas.length).fill(3)]) {
      const path = pathOf(cas, carbonyls, codes);
      for (let k = 0; k < cas.length; k++) {
        const t = at(path.tangents, k * SUB), co = carbonyls[k];
        const expected = unit(sub(co, t.map((x) => x * dot(co, t)) as Vec));
        const s = at(path.sides, k * SUB);
        assert.ok(Math.abs(Math.abs(dot(s, expected)) - 1) < 1e-9, `${name}: residue ${k}'s side`);
      }
    }
  }
});

test("a nucleic piece's sides turn no more than the curve does, from ring to ring", () => {
  for (const [name, points] of [["phosphates", phosphates(10)], ["α-helix's CAs", helix().cas],
    ["β-strand's CAs", strand().cas]] as [string, Vec[]][]) {
    const path = pathOf(points, null);
    for (let j = 1; j < path.rings; j++) {
      const turn = angle(at(path.tangents, j - 1), at(path.tangents, j));
      const sideTurn = angle(at(path.sides, j - 1), at(path.sides, j));
      assert.ok(sideTurn <= turn + 1e-3, `${name}: ring ${j}'s side turns ${sideTurn}, its tangent ${turn}`);
    }
  }
});

test("a nucleic piece's codes change nothing: its curve passes through its guide points", () => {
  const points = phosphates(8), path = pathOf(points, null, new Uint8Array(8).fill(2));
  const plain = pathOf(points, null);
  assert.deepEqual(path.curve, plain.curve);
  assert.deepEqual(path.sides, plain.sides);
});

// The rules on pieces of codes: the ideal backbones and chain A of 6LU7 (Mpro).

/** A protein piece: its CAs, C→O and codes. */
interface Piece {
  name: string;
  cas: Vec[];
  carbonyls: Vec[];
  codes: number[];
}

/** The runs [a, b] of consecutive residues of this code. */
function runsOf(codes: number[], code: number): [number, number][] {
  const runs: [number, number][] = [];
  for (let a = 0; a < codes.length;) {
    let b = a;
    while (b + 1 < codes.length && codes[b + 1] === codes[a]) b++;
    if (codes[a] === code) runs.push([a, b]);
    a = b + 1;
  }
  return runs;
}

/**
 * The local helix axis at each residue of the run [a, b], as the rules define it: b_k × b_{k+1} pointing the way the
 * chain advances, b_k the unit bisector of (CA_{k−1} − CA_k) + (CA_{k+1} − CA_k); the run's ends (and a residue whose
 * b_{k+1} is past the piece's end) take their neighbour's; then each averaged with its neighbours' in the run, 1:2:1.
 */
function helixAxes(cas: Vec[], a: number, b: number): Vec[] {
  const bisector = (k: number) => unit(add(sub(cas[k - 1], cas[k]), sub(cas[k + 1], cas[k])));
  const axes: (Vec | null)[] = [];
  for (let k = a; k <= b; k++) {
    if (k === a || k === b || k + 2 >= cas.length) {
      axes.push(null);
      continue;
    }
    const axis = unit(cross(bisector(k), bisector(k + 1)));
    axes.push(dot(axis, sub(cas[k + 1], cas[k - 1])) < 0 ? scale(axis, -1) : axis);
  }
  const first = axes.find((x) => x !== null)!;
  let previous: Vec | null = null;
  const own = axes.map((x): Vec => (previous = x ?? previous ?? first));
  return own.map((x, k) => unit(add(scale(x, 2), add(own[k - 1] ?? [0, 0, 0], own[k + 1] ?? [0, 0, 0]))));
}

/**
 * A chain of tests/data/pdb/ENTRY.pdb, perhaps only its residues of these numbers: its residues' backbone (N, CA, C, O;
 * the first of each, altloc A) in order.
 */
function chainOf(entry: string, chain: string, from = -Infinity, to = Infinity): { n: Vec; ca: Vec; c: Vec; o: Vec }[] {
  const text = readFileSync(new URL(`../../tests/data/pdb/${entry}.pdb`, import.meta.url), "utf8");
  const residues: Partial<Record<"N" | "CA" | "C" | "O", Vec>>[] = [];
  let last = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("ENDMDL")) break;
    if (!line.startsWith("ATOM  ") || line[21] !== chain || (line[16] !== " " && line[16] !== "A")) continue;
    if (Number(line.slice(22, 26)) < from || Number(line.slice(22, 26)) > to) continue;
    const name = line.slice(12, 16).trim();
    if (name !== "N" && name !== "CA" && name !== "C" && name !== "O") continue;
    const key = line.slice(22, 27);
    if (key !== last) residues.push({});
    last = key;
    const residue = residues[residues.length - 1];
    residue[name] ??= [30, 38, 46].map((c) => Number(line.slice(c, c + 8))) as Vec;
  }
  return residues.filter((r) => r.N && r.CA && r.C && r.O).map((r) => ({ n: r.N!, ca: r.CA!, c: r.C!, o: r.O! }));
}

/** 6LU7's chain A as pieces, as the cartoon cuts them: consecutive residues of a code, their CAs under 4.2 Å apart. */
function mproPieces(): Piece[] {
  const residues = chainOf("6LU7", "A"), R = residues.length;
  const names = ["N", "CA", "C", "O"], elements = [7, 6, 6, 8];
  const scene: Scene = {
    header: {
      format: "vitrall-scene", version: 2, title: "6LU7", atoms: 4 * R, bonds: 0, residues: R,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: ["other", "protein"],
      names: { atoms: names, residues: ["UNK"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(residues.flatMap((r) => [...r.n, ...r.ca, ...r.c, ...r.o])),
    elements: Uint8Array.from({ length: 4 * R }, (_, i) => elements[i % 4]),
    categories: new Uint8Array(4 * R).fill(1),
    radii: new Float32Array(4 * R).fill(1.5),
    residueIndex: Uint32Array.from({ length: 4 * R }, (_, i) => Math.floor(i / 4)),
    bonds: new Uint32Array(0),
    atomNames: Uint16Array.from({ length: 4 * R }, (_, i) => i % 4),
    residueNames: new Uint16Array(R),
    residueChains: new Uint16Array(R),
    residueNumbers: Int32Array.from({ length: R }, (_, r) => r + 1),
  };
  const codes = secondaryStructure(scene);
  const pieces: Piece[] = [];
  let piece: Piece | null = null;
  for (let r = 0; r < R; r++) {
    const joined = piece !== null && codes[r] > 0 && norm(sub(residues[r].ca, residues[r - 1].ca)) < CARTOON.maxStep;
    if (!joined) {
      if (piece && piece.cas.length >= 2) pieces.push(piece);
      piece = codes[r] > 0 ? { name: `6LU7 A from residue ${r + 1}`, cas: [], carbonyls: [], codes: [] } : null;
    }
    if (!piece) continue;
    piece.cas.push(residues[r].ca);
    piece.carbonyls.push(sub(residues[r].o, residues[r].c));
    piece.codes.push(codes[r]);
  }
  if (piece && piece.cas.length >= 2) pieces.push(piece);
  return pieces;
}

const runOf = (count: number, code: number) => [3, ...Array(count - 2).fill(code), 3];
const IDEAL: Piece[] = [
  { name: "α-helix", ...helix(12), codes: runOf(12, 1) },
  { name: "α-helix, all of it", ...helix(14), codes: Array(14).fill(1) },
  { name: "β-strand", ...pleated(10), codes: runOf(10, 2) },
];
const MPRO = mproPieces();
const PIECES = [...IDEAL, ...MPRO];
const pathOfPiece = (p: Piece) => pathOf(p.cas, p.carbonyls, p.codes);

/**
 * The bounds each residue is held to: on the ideal backbones, those the rules are measured by; on 6LU7, whose strands
 * bend, bulge and twist, those the same rules give there (its worst residues: 0.71 Å off the midpoint, sides 42.5°
 * apart, a curve point 1.21 Å from its CA, at the tight turn after a strand), its typical residue held to the first
 * ones by the tests below.
 */
const BOUNDS = { straight: 0.35, flat: 20, strandCa: 1.2 };
const MPRO_BOUNDS = { straight: 0.75, flat: 45, strandCa: 1.25 };
const boundsOf = (piece: Piece) => MPRO.includes(piece) ? MPRO_BOUNDS : BOUNDS;
const median = (values: number[]) => [...values].sort((x, y) => x - y)[values.length >> 1];
const mean = (values: number[]) => values.reduce((s, x) => s + x, 0) / values.length;
/** The interior residues of the strand runs: k − 1, k and k + 1 in one run, in the piece. */
const interior = (codes: number[]) => codes.map((_, k) => k).filter((k) => k > 0 && k < codes.length - 1 &&
  codes[k - 1] === 2 && codes[k] === 2 && codes[k + 1] === 2);

test("6LU7's chain A has strands and helices to measure", () => {
  const residues = MPRO.reduce((s, p) => s + p.cas.length, 0);
  assert.ok(residues > 290, `${residues} residues in pieces`);
  const strands = MPRO.flatMap((p) => runsOf(p.codes, 2)).filter(([a, b]) => b - a >= 2);
  const helices = MPRO.flatMap((p) => runsOf(p.codes, 1)).filter(([a, b]) => b - a + 1 >= 6);
  assert.ok(strands.length >= 8, `${strands.length} strands of 3 residues or more`);
  assert.ok(helices.length >= 4, `${helices.length} helices of 6 residues or more`);
});

test("strands run straight: an interior strand residue's curve point is near the midpoint of its neighbours'", () => {
  const mpro: number[] = [];
  for (const piece of PIECES) {
    const path = pathOfPiece(piece), { cas, codes } = piece, bound = boundsOf(piece).straight;
    const residues = interior(codes);
    if (piece.name === "β-strand") assert.equal(residues.length, 6);
    for (const k of residues) {
      const point = at(path.curve, k * SUB);
      const mid = scale(add(at(path.curve, (k - 1) * SUB), at(path.curve, (k + 1) * SUB)), 0.5);
      const d = norm(sub(point, mid));
      assert.ok(d < bound, `${piece.name}, residue ${k}: ${d.toFixed(3)} Å from its neighbours' midpoint`);
      // The CAs themselves fail it: they are pleated, off their neighbours' midpoint, and further than the curve.
      const pleat = norm(sub(cas[k], scale(add(cas[k - 1], cas[k + 1]), 0.5)));
      assert.ok(pleat > Math.max(BOUNDS.straight, d), `${piece.name}, residue ${k}'s CA: ${pleat.toFixed(3)} Å`);
      if (MPRO.includes(piece)) mpro.push(d);
    }
  }
  assert.ok(mpro.length >= 30, `${mpro.length} residues of 6LU7 measured`);
  assert.ok(median(mpro) < BOUNDS.straight, `6LU7: ${median(mpro).toFixed(3)} Å from the midpoint, typically`);
});

test("strands lie flat: within a strand run, consecutive residues' sides differ by less than 20°", () => {
  const turns: number[] = [], before: number[] = [];
  for (const piece of PIECES) {
    const path = pathOfPiece(piece), bound = boundsOf(piece).flat;
    // The baseline: the unaveraged sides, each residue's C→O made perpendicular to the same path's tangent at its u
    // (the strands' guide points kept), a line whose sign is free (the path flips each side to follow the previous).
    // Only the averaging differs between the two.
    const unaveraged = (k: number): Vec => {
      const t = at(path.tangents, k * SUB), co = piece.carbonyls[k];
      return unit(sub(co, scale(t, dot(co, t))));
    };
    const lineTurn = (a: Vec, b: Vec) => Math.acos(Math.min(Math.abs(dot(a, b)), 1)) / deg;
    const runs = runsOf(piece.codes, 2);
    if (piece.name === "β-strand") assert.deepEqual(runs, [[1, 8]]);
    for (const [a, b] of runs) {
      for (let k = a + 1; k <= b; k++) {
        const turn = angle(at(path.sides, (k - 1) * SUB), at(path.sides, k * SUB)) / deg;
        assert.ok(turn < bound, `${piece.name}, residues ${k - 1} and ${k}: sides ${turn.toFixed(1)}° apart`);
        if (!MPRO.includes(piece)) continue;
        turns.push(turn);
        before.push(lineTurn(unaveraged(k - 1), unaveraged(k)));
      }
    }
  }
  assert.ok(turns.length >= 40, `${turns.length} pairs of 6LU7 measured`);
  assert.ok(median(turns) < BOUNDS.flat, `6LU7: sides ${median(turns).toFixed(1)}° apart, typically`);
  assert.ok(mean(turns) < 0.75 * mean(before),
    `6LU7: sides ${mean(turns).toFixed(1)}° apart on average, unaveraged ${mean(before).toFixed(1)}°`);
});

/** The angle between two lines (degrees): of a vector and the other, or of the other turned around. */
const lineAngle = (a: Vec, b: Vec) => {
  const raw = angle(a, b) / deg;
  return Math.min(raw, 180 - raw);
};

test("helices coil regularly: their sides follow the local axis, and turn little from ring to ring", () => {
  let measured = 0;
  for (const piece of PIECES) {
    const path = pathOfPiece(piece);
    for (const [a, b] of runsOf(piece.codes, 1)) {
      if (b - a + 1 < 6) continue;
      const axes = helixAxes(piece.cas, a, b);
      for (let k = a; k <= b; k++) {
        // S lies across T, so it is never nearer the axis than T's own tilt from it allows (about 35° on an α-helix):
        // it is the axis made perpendicular to T, the side nearest it. S's sign is free: the mesh is the same.
        const s = at(path.sides, k * SUB), axis = axes[k - a], t = at(path.tangents, k * SUB);
        const across = sub(axis, scale(t, dot(axis, t)));
        const off = lineAngle(s, across);
        assert.ok(off < 25, `${piece.name}, residue ${k}: side ${off.toFixed(1)}° from the axis across T`);
        const nearest = 90 - lineAngle(t, axis), toAxis = lineAngle(s, axis);
        assert.ok(Math.abs(toAxis - nearest) < 1e-6, `${piece.name}, residue ${k}: side ${toAxis.toFixed(1)}° from ` +
          `the axis, the nearest a side can be ${nearest.toFixed(1)}°`);
        measured++;
      }
      for (let j = a * SUB + 1; j <= b * SUB; j++) {
        const turn = angle(at(path.sides, j - 1), at(path.sides, j)) / deg;
        assert.ok(turn < 20, `${piece.name}, ring ${j}: sides ${turn.toFixed(1)}° apart`);
      }
    }
  }
  assert.ok(measured >= 10 + 14 + 50, `${measured} helix residues measured`);
});

test("the path stays true to the structure: through helix and coil CAs, near strand CAs, ending at its end CAs", () => {
  for (const piece of PIECES) {
    const path = pathOfPiece(piece), { cas, codes } = piece, m = cas.length, bound = boundsOf(piece).strandCa;
    for (let k = 0; k < m; k++) {
      const point = at(path.curve, k * SUB), d = norm(sub(point, cas[k]));
      if (codes[k] !== 2) {
        assert.ok(d < 0.01, `${piece.name}, residue ${k} (code ${codes[k]}): ${d.toFixed(3)} Å from its CA`);
        continue;
      }
      assert.ok(d < bound, `${piece.name}, residue ${k} (strand): ${d.toFixed(3)} Å from its CA`);
      // A strand residue's point: (CA_{k−1} + 2·CA_k + CA_{k+1}) / 4 with both neighbours in the piece, else its CA.
      const g = k > 0 && k < m - 1 ? scale(add(add(cas[k - 1], scale(cas[k], 2)), cas[k + 1]), 0.25) : cas[k];
      assert.ok(norm(sub(point, g)) < 1e-9, `${piece.name}, residue ${k} (strand): not its guide point`);
    }
    assert.ok(norm(sub(at(path.curve, 0), cas[0])) < 1e-9, `${piece.name}: its start`);
    assert.ok(norm(sub(at(path.curve, path.rings - 1), cas[m - 1])) < 1e-9, `${piece.name}: its end`);
  }
});

// The slopes, on a circle and on ideal helices.

/** The points on a circle of this radius about z at these angles (degrees). */
const onCircle = (radius: number, angles: number[]) =>
  angles.map((a): Vec => [radius * Math.cos(a * deg), radius * Math.sin(a * deg), 0]);
/** The CAs of an ideal helix about z: its radius, its turn (degrees) and its rise per residue. */
const coiled = (radius: number, turn: number, rise: number, count = 12) =>
  Array.from({ length: count }, (_, k): Vec =>
    [radius * Math.cos(k * turn * deg), radius * Math.sin(k * turn * deg), k * rise]);
const up = (count: number) => Array(count).fill([0, 0, 1.23]) as Vec[];

test("arcSlopes: along the circle through three points and as long as its arcs ask; in line, the step's own length", () => {
  const R = 2.9, angles = [-60, 0, 82, 150, 260];
  const slope = new Float64Array(9);
  arcSlopes(3, Float64Array.from(onCircle(R, angles).flat()), slope);
  for (let k = 0; k < 3; k++) {
    const a = angles[k + 1], spans = [a - angles[k], angles[k + 2] - a];
    const length = (4 * R * (Math.tan(spans[0] / 4 * deg) + Math.tan(spans[1] / 4 * deg))) / 2;
    const expected: Vec = [-length * Math.sin(a * deg), length * Math.cos(a * deg), 0];
    assert.ok(norm(sub(at(slope, k), expected)) < 1e-9, `point ${k}: ${at(slope, k)}, expected ${expected}`);
  }
  arcSlopes(3, Float64Array.from([-3, 0, 0, 0, 0, 0, 3, 0, 0, 7, 0, 0, 11, 0, 0]), slope);
  assert.ok(norm(sub(at(slope, 0), [3, 0, 0])) < 1e-9 && norm(sub(at(slope, 1), [3.5, 0, 0])) < 1e-9);
  // Points that lie on their neighbour, or a chain straight back on itself: a slope all the same, no NaN.
  slope.fill(0);
  arcSlopes(3, Float64Array.from([0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 3, 0, 0]), slope);
  assert.ok(slope.every((x) => Number.isFinite(x)));
});

test("a loop on a circle stays on it between its residues, and a helix run on its cylinder: α, 3₁₀ and π", () => {
  for (const [name, points, radius, code] of [
    ["a turn", onCircle(2.9, [0, 82, 164, 246, 328, 410, 492]), 2.9, 3],
    ["α", coiled(2.3, 100, 1.5), 2.3, 1], ["3₁₀", coiled(1.9, 120, 2), 1.9, 1], ["π", coiled(2.8, 87, 1.15), 2.8, 1],
    ["α, left-handed", coiled(2.3, -100, 1.5), 2.3, 1], ["α, 4 residues", coiled(2.3, 100, 1.5, 4), 2.3, 1],
  ] as [string, Vec[], number, number][]) {
    const m = points.length, plain = pathOf(points, null); // half the step between neighbours: what cuts the corners
    // Between loops, whose end steps lean on the phantom points; and a helix that is all of its piece, to its very ends.
    for (const [codes, end] of [[runOf(m, code), SUB], [Array(m).fill(code), code === 1 ? 0 : SUB]] as [number[], number][]) {
      if (code === 1 && codes.filter((c) => c === 1).length < 4) continue; // no run to measure
      const path = pathOf(points, up(m), codes);
      let cut = 0;
      for (let j = end; j <= (m - 1) * SUB - end; j++) {
        const [x, y] = at(path.curve, j), r = Math.hypot(x, y);
        assert.ok(Math.abs(r - radius) < 0.05, `${name}, u = ${j / SUB}: ${r.toFixed(3)} Å from the axis, not ${radius}`);
        cut = Math.max(cut, radius - Math.hypot(...(at(plain.curve, j).slice(0, 2) as [number, number])));
      }
      assert.ok(cut > 0.15, `${name}: the plain curve comes only ${cut.toFixed(3)} Å nearer the axis`);
    }
  }
});

/** A helix slope's factor across the axis, for this turn (radians). */
const widening = (theta: number) => Math.min((4 * Math.tan(theta / 4)) / Math.sin(theta), 4);

test("helixSlopes takes runs of 4 or more, by their own axis and turn, to the ends of a piece; a shorter run none", () => {
  // The last one beyond the 138° where the factor reaches 4; and a left-handed one.
  for (const [turn, rise] of [[100, 1.5], [120, 2], [87, 1.15], [-100, 1.5], [160, 3]]) {
    const points = Float64Array.from(coiled(2.3, turn, rise).flat());
    for (const codes of [[3, 1, 1, 1, 1, 1, 3, 1, 1, 1, 3, 3], Array(12).fill(1) as number[]]) {
      const axes = axesOf(12, points, codes), all = codes[0] === 1, inRun = (k: number) => all || (k >= 1 && k <= 5);
      assert.deepEqual(Array.from(axes.first), codes.map((_, k) => inRun(k) ? (all ? 0 : 1) : -1));
      const slope = new Float64Array(36).fill(7);
      helixSlopes(12, points, axes, slope);
      for (let k = 0; k < 12; k++) {
        if (inRun(k)) assert.ok(norm(sub(at(axes.axis, k), [0, 0, 1])) < 1e-9, `axis ${at(axes.axis, k)}`);
        const a = k * turn * deg, wide = 2.3 * Math.sin(turn * deg) * widening(Math.abs(turn) * deg);
        const expected: Vec = inRun(k) ? [-wide * Math.sin(a), wide * Math.cos(a), rise] : [7, 7, 7];
        assert.ok(norm(sub(at(slope, k), expected)) < 1e-9,
          `${turn}°, residue ${k}: ${at(slope, k)}, expected ${expected}`);
      }
    }
  }
  // Four residues whose steps lie along one line have no axis: none of them takes a helix's slope.
  assert.deepEqual(Array.from(axesOf(4, [0, 0, 0, 3, 0, 0, 6, 0, 0, 9, 0, 0], [1, 1, 1, 1]).first), [-1, -1, -1, -1]);
});

test("a helix's slope takes each residue's own turn: residues 116 to 120 of 4HHB's chain B, drawn alone", () => {
  const residues = chainOf("4HHB", "B", 116, 120), cas = residues.map((r) => r.ca);
  assert.equal(cas.length, 5);
  const axes = helixAxes(cas, 0, 4);
  const theta: number[] = [], slopes: Vec[] = [];
  for (const k of [1, 2]) {
    const steps = [sub(cas[k], cas[k - 1]), sub(cas[k + 1], cas[k])], a = axes[k];
    const [u, v] = steps.map((s) => sub(s, scale(a, dot(s, a))));
    theta.push(angle(u, v));
    slopes.push(add(scale(add(u, v), widening(angle(u, v)) / 2), scale(a, (dot(steps[0], a) + dot(steps[1], a)) / 2)));
  }
  assert.ok(Math.abs(theta[0] - theta[1]) > 5 * deg, `turns of ${theta.map((x) => x / deg)}: too alike to tell apart`);
  const slope = new Float64Array(15);
  helixSlopes(5, cas.flat(), axesOf(5, cas.flat(), Array(5).fill(1)), slope);
  for (const k of [1, 2]) assert.ok(norm(sub(at(slope, k), slopes[k - 1])) < 1e-9, `residue ${116 + k}: ${at(slope, k)}`);
  // And the curve from residue 117 to 118 is the cubic of those two slopes.
  const path = pathOf(cas, residues.map((r) => sub(r.o, r.c)), Array(5).fill(1));
  for (let i = 0; i <= SUB; i++) {
    const t = i / SUB, s = 1 - t;
    const expected = add(add(scale(cas[1], s * s * (1 + 2 * t)), scale(cas[2], t * t * (3 - 2 * t))),
      add(scale(slopes[0], t * s * s), scale(slopes[1], -t * t * s)));
    assert.ok(norm(sub(at(path.curve, SUB + i), expected)) < 1e-9, `ring ${SUB + i}`);
  }
});

test("a small move of a CA moves the ribbon little: residues 16 to 19 of 4HHB's chain C, drawn alone", () => {
  const residues = chainOf("4HHB", "C", 16, 19);
  assert.equal(residues.length, 4);
  const [before, after] = [43.925, 43.935].map((z) => pathOf(residues.map(({ ca }, k): Vec =>
    k ? ca : [ca[0], ca[1], z]), residues.map((r) => sub(r.o, r.c)), [1, 1, 1, 1]));
  for (let j = 0; j < before.rings; j++) {
    const moved = norm(sub(at(after.curve, j), at(before.curve, j)));
    assert.ok(moved < 0.05, `ring ${j}: ${moved.toFixed(3)} Å for 0.01 Å of a CA`);
  }
});

test("a helix unfolding on a trajectory's frames neither jumps, whatever its turn, nor throws a spike", () => {
  // Four residues on a cylinder of 1 Å, their CAs some 3.8 Å apart, regular or each a little off its place.
  const unfolding = (turn: number, off: number) => pathOf(coiled(1, turn, 3.28, 4).map(([x, y, z], k): Vec =>
    [x + off * Math.cos(5 * k), y + off * Math.sin(3 * k), z + off * Math.cos(2 * k)]), up(4), [1, 1, 1, 1]);
  for (const off of [0, 0.02]) {
    for (let turn = 90; turn <= 178; turn++) {
      const before = unfolding(turn - 0.01, off), after = unfolding(turn + 0.01, off);
      for (let j = 0; j < before.rings; j++) {
        const [x, y, z] = at(before.curve, j), moved = norm(sub(at(after.curve, j), [x, y, z])), r = Math.hypot(x, y);
        assert.ok(moved < 0.01, `${off} Å off, ${turn}°, ring ${j}: ${moved.toFixed(3)} Å in 0.02°`);
        // On its cylinder up to some 138°; past it, inside.
        if (!off) assert.ok(r < 1.05 && (turn > 137 || r > 0.95), `${turn}°, ring ${j}: ${r} Å`);
      }
    }
  }
  // Stretched straight, its CAs only pleated (a turn of 179°): every ring near the line between its two CAs.
  const flat = Array.from({ length: 12 }, (_, k): Vec => [3.4 * k, k % 2 ? 0.85 : -0.85, 0.02 * k * k]);
  const path = pathOf(flat, up(12), Array(12).fill(1));
  for (let j = 0; j < path.rings; j++) {
    const k = Math.min(Math.floor(j / SUB), 10), step = sub(flat[k + 1], flat[k]), from = sub(at(path.curve, j), flat[k]);
    const off = norm(sub(from, scale(step, Math.min(Math.max(dot(from, step) / dot(step, step), 0), 1))));
    assert.ok(off < 1, `ring ${j}: ${off.toFixed(2)} Å from the line between its CAs`);
  }
});

test("over a helix run and half a residue beyond, the side is the axis across T; then it turns to the next one's own", () => {
  const points = coiled(2.3, 100, 1.5), m = points.length;
  // C→O across the axis, so that a loop's sides are not the helix's.
  const out = points.map(([x, y]): Vec => [x, y, 0.3]), codes = [3, 3, 3, 1, 1, 1, 1, 1, 3, 3, 3, 3];
  const path = pathOf(points, out, codes), own = pathOf(points, out, Array(m).fill(3));
  const axisAt = (j: number): Vec => {
    const t = at(path.tangents, j);
    return unit(sub([0, 0, 1], scale(t, t[2])));
  };
  for (let j = 2.5 * SUB; j <= 7.5 * SUB; j++) {
    assert.ok(lineAngle(at(path.sides, j), axisAt(j)) < 1e-4, `u = ${j / SUB}: ${at(path.sides, j)}`);
  }
  for (const k of [1, 2, 8, 9]) {
    const s = at(path.sides, k * SUB), t = at(path.tangents, k * SUB);
    assert.ok(lineAngle(s, sub(out[k], scale(t, dot(out[k], t)))) < 1e-4, `residue ${k} keeps its own side`);
  }
  // In between, it goes from the one to the other, a bit at each ring, away from the axis all the way.
  for (const [from, to] of [[2.5, 2], [7.5, 8]]) {
    const total = lineAngle(axisAt(to * SUB), at(own.sides, to * SUB));
    let last = 0;
    for (let i = 0; i <= SUB / 2; i++) {
      const j = from * SUB + i * Math.sign(to - from), off = lineAngle(at(path.sides, j), axisAt(j));
      assert.ok(off >= last - 1e-4 && off - last < total / 2, `u = ${j / SUB}: ${off}° off the axis, after ${last}°`);
      last = off;
    }
    assert.ok(last > 45, `it ends ${last}° off the axis`);
  }
  // A run that starts or ends the piece has no residue beyond it: the axis to its end.
  const all = pathOf(points, out, Array(m).fill(1));
  for (let j = 0; j < all.rings; j++) {
    const t = at(all.tangents, j);
    assert.ok(lineAngle(at(all.sides, j), sub([0, 0, 1], scale(t, t[2]))) < 1e-4, `ring ${j}`);
  }
  // Without runs, axisSides leaves the sides as they are.
  const sides = own.sides.slice();
  axisSides(m, SUB, axesOf(m, points.flat(), Array(m).fill(3)), own.tangents, sides);
  assert.deepEqual(sides, own.sides);
});

test("no ring's side points against the one before it, whatever the codes", () => {
  for (const piece of PIECES) {
    const path = pathOfPiece(piece);
    for (let j = 1; j < path.rings; j++) {
      assert.ok(dot(at(path.sides, j - 1), at(path.sides, j)) >= 0, `${piece.name}, ring ${j}`);
    }
  }
});

test("on pieces of codes too, the tangents are unit, the sides unit and perpendicular to them", () => {
  for (const piece of PIECES) {
    const path = pathOfPiece(piece);
    assert.equal(path.rings, (piece.cas.length - 1) * SUB + 1, piece.name);
    for (let j = 0; j < path.rings; j++) {
      const t = at(path.tangents, j), s = at(path.sides, j);
      assert.ok(Math.abs(norm(t) - 1) < 1e-9, `${piece.name}: ring ${j}'s tangent is ${norm(t)} long`);
      assert.ok(Math.abs(norm(s) - 1) < 1e-9, `${piece.name}: ring ${j}'s side is ${norm(s)} long`);
      assert.ok(Math.abs(dot(t, s)) < 1e-9, `${piece.name}: ring ${j}'s side is ${dot(t, s)} along its tangent`);
    }
  }
});
