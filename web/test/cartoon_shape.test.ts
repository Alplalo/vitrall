// The shape of the ribbon's rings (core/cartoon.ts) on a straight chain, where T is x, S is y or −y and N z or −z: the
// profiles and their corners, the flat walls where two of them meet, the arrow and its normals, the surface closed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CARTOON, cartoonMesh, type CartoonMesh, type Profile, walled } from "../src/core/cartoon.ts";
import type { Scene } from "../src/core/scene.ts";

const SUB = CARTOON.subdivisions, P = CARTOON.ringPoints;
/** A residue's step along x (Å). */
const STEP = 3.6;

type Vec = [number, number, number];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const close = (a: number, b: number, what: string, tolerance = 1e-5) =>
  assert.ok(Math.abs(a - b) < tolerance, `${what}: ${a}, expected ${b}`);

/** The ribbon of a chain of residues of these codes, their CAs these (a straight line unless given), C→O along y. */
function ribbon(codes: number[], cas = codes.map((_, k): Vec => [STEP * k, 0, 0])): CartoonMesh {
  const R = codes.length, n = 3 * R;
  const scene: Scene = {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: R,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: ["other", "protein"],
      names: { atoms: ["CA", "C", "O"], residues: ["ALA"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(cas.flatMap(([x, y, z]) => [x, y, z, x + 1.2, y, z, x + 1.2, y + 1.23, z])),
    elements: Uint8Array.from({ length: n }, (_, i) => [6, 6, 8][i % 3]),
    categories: new Uint8Array(n).fill(1),
    radii: new Float32Array(n).fill(1.5),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => Math.floor(i / 3)),
    bonds: new Uint32Array(0),
    atomNames: Uint16Array.from({ length: n }, (_, i) => i % 3),
    residueNames: new Uint16Array(R),
    residueChains: new Uint16Array(R),
    residueNumbers: Int32Array.from({ length: R }, (_, r) => r + 1),
  };
  return cartoonMesh(scene, scene.positions, codes, new Uint8Array(R).fill(1), new Uint32Array(R));
}

interface Ring {
  /** Where it stands along the straight chain. */
  u: number;
  at: Vec[];
  normals: Vec[];
  residue: number;
}

/** The rings of a mesh of one piece, in order (its caps left out). */
function ringsOf(mesh: CartoonMesh): Ring[] {
  const count = (mesh.residues.length - 2 * (P + 1)) / P;
  assert.ok(Number.isInteger(count));
  const read = (from: Float32Array, v: number): Vec => [from[v * 3], from[v * 3 + 1], from[v * 3 + 2]];
  return Array.from({ length: count }, (_, r) => {
    const vertices = Array.from({ length: P }, (_, i) => r * P + i);
    const residues = new Set(vertices.map((v) => mesh.residues[v]));
    assert.equal(residues.size, 1, `ring ${r}: one residue`);
    const at = vertices.map((v) => read(mesh.positions, v));
    for (const p of at) close(p[0], at[0][0], `ring ${r}: across the chain`);
    return { u: at[0][0] / STEP, at, normals: vertices.map((v) => read(mesh.normals, v)), residue: [...residues][0] };
  });
}
const standing = (rings: Ring[], u: number) => rings.filter((r) => Math.abs(r.u - u) < 1e-4);
/** A ring's width and thickness: how far it reaches along y and z. */
const size = (ring: Ring) => [1, 2].map((c) => Math.max(...ring.at.map((p) => p[c])) - Math.min(...ring.at.map((p) => p[c])));

const helixProfile: Profile = { width: 2.7, thickness: 0.5, corner: 0.25 };
const sheetProfile: Profile = { width: 2.7, thickness: 0.5, corner: 0.1 };
const coilProfile: Profile = { width: 0.5, thickness: 0.5, corner: 0.25 };

test("a ring is four round corners with flat sides between them: round helix edges, a sheet's of 0.1 Å, a round coil", () => {
  for (const [code, { width, thickness, corner }] of [[1, helixProfile], [2, sheetProfile], [3, coilProfile]] as
    [number, Profile][]) {
    const [ring] = standing(ringsOf(ribbon(Array(6).fill(code))), 2);
    close(size(ring)[0], width, `code ${code}: width`);
    close(size(ring)[1], thickness, `code ${code}: thickness`);
    ring.at.forEach((p, i) => {
      // Each point is the corner's radius from its corner's centre, along its normal.
      const n = ring.normals[i], centre = [Math.abs(p[1] - corner * n[1]), Math.abs(p[2] - corner * n[2])];
      close(centre[0], width / 2 - corner, `code ${code}, vertex ${i}: its corner's centre across`);
      close(centre[1], thickness / 2 - corner, `code ${code}, vertex ${i}: its corner's centre up`);
      close(n[0], 0, `code ${code}, vertex ${i}: its normal across the chain`);
    });
    // From one corner to the next, one normal: a flat side, shaded flat; within a corner, a quarter turn.
    for (let q = 0; q < 4; q++) {
      const last = q * (P / 4) + P / 4 - 1, next = (last + 1) % P;
      close(dot(ring.normals[last], ring.normals[next]), 1, `code ${code}: side ${q} flat`);
      close(dot(ring.normals[q * (P / 4)], ring.normals[last]), 0, `code ${code}: corner ${q} a quarter turn`);
    }
  }
});

test("walled: two profiles that differ in width, thickness or corners, and not the same one", () => {
  assert.equal(walled(coilProfile, helixProfile), true);
  assert.equal(walled(helixProfile, sheetProfile), true);
  assert.equal(walled(sheetProfile, { ...sheetProfile, width: 4.2 }), true);
  assert.equal(walled(coilProfile, { ...coilProfile, thickness: 0.6 }), true);
  for (const p of [coilProfile, helixProfile, sheetProfile]) assert.equal(walled(p, { ...p }), false);
});

/** Coil, helix, sheet and its arrow, helix, a strand of one residue (all arrow), coil. */
const MIXED = [3, 3, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 2, 3, 3];
/** Its walls: where, and which residue owns each (the larger section's). */
const WALLS: [number, number][] = [[1.5, 2], [5.5, 6], [7.5, 8], [8.5, 9], [12.5, 13]];

test("half way between two residues of different shapes stands a flat wall, facing away from the larger, its own", () => {
  const rings = ringsOf(ribbon(MIXED));
  assert.equal(rings.length, (MIXED.length - 1) * SUB + 1 + 3 * WALLS.length);
  for (const [u, owner] of WALLS) {
    const there = standing(rings, u), [before, one, other, after] = there;
    assert.equal(there.length, 4, `at ${u}`);
    assert.deepEqual([before.residue, one.residue, other.residue, after.residue], [u - 0.5, owner, owner, u + 0.5]);
    assert.deepEqual(one.at, before.at, `the wall at ${u} starts on the first one's ring`);
    assert.deepEqual(other.at, after.at, `the wall at ${u} ends on the next one's`);
    const facing = owner < u ? 1 : -1;
    for (const n of [...one.normals, ...other.normals]) close(n[0], facing, `the wall at ${u} faces along the chain`);
    // Each side of it, the residue's own shape at once: no width on the way from one to the other.
    const [narrow, wide] = owner < u ? [after, before] : [before, after];
    assert.ok(size(wide)[0] >= size(narrow)[0] - 1e-5, `the wall at ${u} is the larger's`);
  }
  // No other ring is doubled: at an arrow's tip into a loop (13.5) neither.
  for (let j = 0; j <= (MIXED.length - 1) * SUB; j++) {
    const u = j / SUB;
    if (!WALLS.some(([w]) => w === u)) assert.equal(standing(rings, u).length, 1, `at ${u}`);
  }
  // Away from the arrows (residues 8 and 13), a residue has its width over all its span.
  for (const ring of rings) {
    if (ring.residue === 8 || ring.residue === 13 || Math.abs(ring.normals[0][0]) > 0.999) continue; // nor on a wall
    close(size(ring)[0], MIXED[ring.residue] === 3 ? 0.5 : 2.7, `residue ${ring.residue} at ${ring.u}`);
  }
});

test("the arrow ends in the loop's own tube, and its edges' normals look forward as much as they narrow", () => {
  for (const [name, codes, from, to] of [
    ["inside the piece", [3, 2, 2, 2, 3, 3], 2.5, 3.5],
    ["cut by the piece's end", [3, 2, 2, 2], 2.5, 3],
    ["cut by the piece's start", [2, 3, 3], 0, 0.5],
  ] as [string, number[], number, number][]) {
    const rings = ringsOf(ribbon(codes)), owner = codes.lastIndexOf(2);
    const arrow = rings.filter((r) => r.residue === owner && Math.abs(r.normals[0][0]) < 0.999);
    assert.ok(arrow.length >= (to - from) * SUB, `${name}: ${arrow.length} rings`);
    const slope = (4.2 - 0.5) / 2 / ((to - from) * STEP); // its half-width's narrowing per Å
    arrow.forEach((ring, r) => {
      const f = (ring.u - from) / (to - from), corner = 0.1 + 0.15 * f;
      close(size(ring)[0], 4.2 - 3.7 * f, `${name}: width at ${ring.u}`, 1e-4);
      close(size(ring)[1], 0.5, `${name}: thickness at ${ring.u}`);
      // Across the thickness, from one corner's end to the next's: what its corners leave flat.
      close(Math.abs(ring.at[P / 4 - 1][1] - ring.at[P / 4][1]), 4.2 - 3.7 * f - 2 * corner, `${name}: flat`, 1e-4);
      close(ring.normals[0][0], slope / Math.hypot(1, slope), `${name}: edge normal at ${ring.u}`, 1e-4);
      close(ring.normals[P / 4][0], 0, `${name}: broad normal at ${ring.u}`);
      if (r > 0) close(dot(ring.normals[0], sub(ring.at[0], arrow[r - 1].at[0])), 0, `${name}: normal on the edge`, 1e-4);
    });
    // Its tip: the loop's tube, all its points 0.25 Å from the curve, with no wall into the loop.
    const tips = standing(rings, to);
    assert.equal(tips.length, 1, name);
    for (const p of tips[0].at) close(Math.hypot(p[1], p[2]), 0.25, `${name}: tip`);
  }
});

test("the surface is closed, and every face of the straight chain looks out", () => {
  // The straight chain, and the same codes over a coiled one (an α-helix's CAs).
  const coiled = MIXED.map((_, k): Vec => [2.3 * Math.cos(k * 100 * Math.PI / 180), 2.3 * Math.sin(k * 100 * Math.PI / 180),
    1.5 * k]);
  for (const mesh of [ribbon(MIXED), ribbon(MIXED, coiled), ribbon([2, 2, 2, 2]), ribbon([2, 1])]) {
    const place = (v: number) => Array.from(mesh.positions.subarray(v * 3, v * 3 + 3), (x) => x + 0).join();
    const edges = new Map<string, number>();
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const at = [0, 1, 2].map((k) => place(mesh.indices[t + k]));
      for (let e = 0; e < 3; e++) {
        const a = at[e], b = at[(e + 1) % 3];
        if (a === b) continue;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
      }
    }
    assert.ok(edges.size > 300, `${edges.size} edges`);
    assert.deepEqual([...edges].filter(([, balance]) => balance !== 0), [], "an edge crossed one way only");
  }
  const mesh = ribbon(MIXED);
  const read = (from: Float32Array, v: number): Vec => [from[v * 3], from[v * 3 + 1], from[v * 3 + 2]];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = mesh.indices.subarray(t, t + 3);
    const p = read(mesh.positions, a);
    const face = cross(sub(read(mesh.positions, b), p), sub(read(mesh.positions, c), p));
    if (Math.hypot(...face) / 2 < 1e-4) continue;
    for (const v of [a, b, c]) assert.ok(dot(face, read(mesh.normals, v)) > 0, `triangle ${t / 3} faces in`);
  }
});
