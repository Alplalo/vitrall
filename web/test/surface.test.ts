import assert from "node:assert/strict";
import { test } from "node:test";
import type { Scene } from "../src/core/scene.ts";
import {
  blendColors, recolor, SURFACE, surfaceDensity, surfaceMesh, type SurfaceMesh,
} from "../src/core/surface.ts";

type Vec = [number, number, number];

interface AtomSpec {
  at: Vec;
  radius: number;
  residue: number;
}

/** A scene of these atoms, one carbon each, in residues of their own numbers. */
function sceneOf(atoms: AtomSpec[]): Scene {
  const n = atoms.length;
  const residues = Math.max(0, ...atoms.map((a) => a.residue + 1));
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: ["other", "protein"],
      names: { atoms: ["C"], residues: ["ALA"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a.at)),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(n).fill(1),
    radii: new Float32Array(atoms.map((a) => a.radius)),
    residueIndex: new Uint32Array(atoms.map((a) => a.residue)),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(n),
    residueNames: new Uint16Array(residues),
    residueChains: new Uint16Array(residues),
    residueNumbers: new Int32Array(Array.from({ length: residues }, (_, r) => r + 1)),
  };
}

const all = (n: number) => new Uint8Array(n).fill(1);
const colorsOf = (n: number) => new Uint32Array(Array.from({ length: n }, (_, i) => 0xff000000 + 0x10101 * (i + 1)));

function vertex(mesh: SurfaceMesh, v: number): Vec {
  return [mesh.positions[3 * v], mesh.positions[3 * v + 1], mesh.positions[3 * v + 2]];
}

/** The number of connected components of the mesh's triangles. */
function components(mesh: SurfaceMesh): number {
  const n = mesh.positions.length / 3;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (a: number): number => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const used = new Uint8Array(n);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    used[a] = used[b] = used[c] = 1;
    parent[find(b)] = find(a);
    parent[find(c)] = find(a);
  }
  const roots = new Set<number>();
  for (let v = 0; v < n; v++) if (used[v]) roots.add(find(v));
  return roots.size;
}

/** Every directed edge appears once and its reverse once: closed, every edge shared by two consistently wound triangles. */
function assertClosed(mesh: SurfaceMesh): void {
  const directed = new Map<string, number>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const key = `${mesh.indices[t + e]},${mesh.indices[t + (e + 1) % 3]}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  for (const [key, count] of directed) {
    assert.equal(count, 1, `edge ${key} used ${count} times in one direction`);
    const [a, b] = key.split(",");
    assert.equal(directed.get(`${b},${a}`), 1, `edge ${key} has no neighbour`);
  }
}

test("a single atom gives a closed sphere of radius R with outward normals and winding", () => {
  const centre: Vec = [0.17, -0.31, 0.23];
  const scene = sceneOf([{ at: centre, radius: 1.5, residue: 0 }]);
  const mesh = surfaceMesh(scene, scene.positions, all(1), colorsOf(1));
  const R = 1.5 + SURFACE.inflate;
  const V = mesh.positions.length / 3, F = mesh.indices.length / 3;
  assert.ok(V > 100);
  assert.equal(mesh.normals.length, mesh.positions.length);
  const mean: Vec = [0, 0, 0];
  for (let v = 0; v < V; v++) {
    const p = vertex(mesh, v);
    const d: Vec = [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]];
    const r = Math.hypot(...d);
    assert.ok(Math.abs(r - R) < 0.1, `vertex ${v} at ${r} Å, not ${R}`);
    const n: Vec = [mesh.normals[3 * v], mesh.normals[3 * v + 1], mesh.normals[3 * v + 2]];
    assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-5);
    assert.ok((n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) / r > 0.98, `normal ${v} not outward`);
    for (let k = 0; k < 3; k++) mean[k] += p[k] / V;
  }
  assert.ok(Math.hypot(mean[0] - centre[0], mean[1] - centre[1], mean[2] - centre[2]) < 0.05);
  // Each triangle wound counter-clockwise seen from outside.
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((e) => vertex(mesh, mesh.indices[t + e]));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const g = [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3 - centre[k]);
    assert.ok(n[0] * g[0] + n[1] * g[1] + n[2] * g[2] > 0, `triangle ${t / 3} wound inward`);
  }
  assertClosed(mesh);
  const edges = (3 * F) / 2;
  assert.equal(V - edges + F, 2, "a sphere's Euler characteristic");
  assert.equal(components(mesh), 1);
  assert.deepEqual([...mesh.drawn], [1]);
  assert.equal(mesh.atomResidues, scene.residueIndex);
});

test("two atoms close together give one surface, far apart two", () => {
  const close = sceneOf([{ at: [0, 0, 0], radius: 1.5, residue: 0 }, { at: [3, 0, 0], radius: 1.5, residue: 1 }]);
  const one = surfaceMesh(close, close.positions, all(2), colorsOf(2));
  assert.equal(components(one), 1);
  assertClosed(one);
  const far = sceneOf([{ at: [0, 0, 0], radius: 1.5, residue: 0 }, { at: [9, 0, 0], radius: 1.5, residue: 1 }]);
  const two = surfaceMesh(far, far.positions, all(2), colorsOf(2));
  assert.equal(components(two), 2);
  assertClosed(two);
});

test("overlapping atoms reaching past the padding still give a closed surface", () => {
  // The same scaffold atom in eight aligned poses: rho = 1 lies beyond 3 Å of the centres.
  const scene = sceneOf(Array.from({ length: 8 }, (_, i) => ({ at: [0.02 * i, 0, 0] as Vec, radius: 1.7, residue: 0 })));
  const mesh = surfaceMesh(scene, scene.positions, all(8), colorsOf(8));
  const V = mesh.positions.length / 3, F = mesh.indices.length / 3;
  let farthest = 0;
  for (let v = 0; v < V; v++) farthest = Math.max(farthest, Math.hypot(...vertex(mesh, v)));
  assert.ok(farthest > SURFACE.padding, `the surface reaches ${farthest} Å`);
  assertClosed(mesh);
  assert.equal(V - (3 * F) / 2 + F, 2, "a sphere's Euler characteristic");
  assert.equal(components(mesh), 1);
});

test("two selected atoms far apart: two closed spheres, without a grid over the space between them", () => {
  const scene = sceneOf([
    { at: [0, 0, 0], radius: 1.7, residue: 0 },
    { at: [1, 1, 1], radius: 1.7, residue: 1 }, // not in the mask
    { at: [600, 600, 600], radius: 1.7, residue: 2 },
  ]);
  const mesh = surfaceMesh(scene, scene.positions, new Uint8Array([1, 0, 1]), colorsOf(3));
  assert.equal(components(mesh), 2);
  assertClosed(mesh);
  const R = 1.7 + SURFACE.inflate;
  for (let v = 0; v < mesh.positions.length / 3; v++) {
    const a = mesh.nearest[v];
    assert.notEqual(a, 1);
    const p = vertex(mesh, v);
    const r = Math.hypot(p[0] - scene.positions[3 * a], p[1] - scene.positions[3 * a + 1],
                         p[2] - scene.positions[3 * a + 2]);
    assert.ok(Math.abs(r - R) < 0.1, `vertex ${v} at ${r} Å from atom ${a}`);
  }
});

test("normals are the interpolated central differences of the density, at the grid's edge too", () => {
  const atoms: AtomSpec[] = Array.from({ length: 6 }, (_, i) => ({
    at: [1.4 * Math.cos((i * Math.PI) / 3), 1.4 * Math.sin((i * Math.PI) / 3), 0] as Vec, radius: 1.7, residue: i,
  }));
  const scene = sceneOf(atoms);
  const mesh = surfaceMesh(scene, scene.positions, all(6), colorsOf(6));
  const h = SURFACE.spacing;
  const origin = [0, 1, 2].map((d) => Math.min(...atoms.map((_, i) => scene.positions[3 * i + d])) - SURFACE.padding);
  const rho = (i: number, j: number, k: number) => {
    const p = [origin[0] + i * h, origin[1] + j * h, origin[2] + k * h];
    let sum = 0;
    for (let a = 0; a < atoms.length; a++) {
      const R = scene.radii[a] + SURFACE.inflate;
      const d2 = (p[0] - scene.positions[3 * a]) ** 2 + (p[1] - scene.positions[3 * a + 1]) ** 2 +
        (p[2] - scene.positions[3 * a + 2]) ** 2;
      if (d2 < (SURFACE.reach * R) ** 2) sum += Math.exp(-SURFACE.kappa * (d2 / (R * R) - 1));
    }
    return sum;
  };
  let worst = 0;
  for (let v = 0; v < mesh.positions.length / 3; v++) {
    const p = vertex(mesh, v);
    const g = [0, 1, 2].map((d) => (p[d] - origin[d]) / h);
    const c = g.map(Math.floor);
    const q = g.map((x, d) => x - c[d]);
    const grad = [0, 0, 0];
    for (let corner = 0; corner < 8; corner++) {
      const o = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1];
      const wt = o.reduce((acc, bit, d) => acc * (bit ? q[d] : 1 - q[d]), 1);
      const [i, j, k] = [c[0] + o[0], c[1] + o[1], c[2] + o[2]];
      grad[0] += wt * (rho(i + 1, j, k) - rho(i - 1, j, k));
      grad[1] += wt * (rho(i, j + 1, k) - rho(i, j - 1, k));
      grad[2] += wt * (rho(i, j, k + 1) - rho(i, j, k - 1));
    }
    const length = Math.hypot(...grad);
    const expected = grad.map((x) => -x / length);
    const n = [mesh.normals[3 * v], mesh.normals[3 * v + 1], mesh.normals[3 * v + 2]];
    const cross = Math.hypot(n[1] * expected[2] - n[2] * expected[1], n[2] * expected[0] - n[0] * expected[2],
                             n[0] * expected[1] - n[1] * expected[0]);
    const dot = n[0] * expected[0] + n[1] * expected[1] + n[2] * expected[2];
    worst = Math.max(worst, Math.atan2(cross, dot));
  }
  assert.ok(worst < 2e-4, `a normal ${worst} rad off`);
});

test("each vertex takes its nearest masked atom's residue, and blends its masked atoms' colours", () => {
  // Residues differ from atom indices, and atoms 0 and 1 share one.
  const scene = sceneOf([
    { at: [0, 0, 0], radius: 1.7, residue: 2 },
    { at: [2.6, 0.4, 0], radius: 1.2, residue: 2 },
    { at: [0, 2.4, 0.3], radius: 1.5, residue: 0 }, // not in the mask
    { at: [-1.1, -1.8, 1.0], radius: 1.5, residue: 1 },
  ]);
  const mask = new Uint8Array([1, 1, 0, 1]);
  const colors = colorsOf(4);
  const mesh = surfaceMesh(scene, scene.positions, mask, colors);
  const V = mesh.positions.length / 3;
  assert.ok(V > 0);
  assert.equal(mesh.nearest.length, V);
  const seen = new Set<number>();
  for (let v = 0; v < V; v++) {
    const p = vertex(mesh, v);
    let best = -1, bestD = Infinity;
    for (let i = 0; i < 4; i++) {
      if (!mask[i]) continue;
      const d = Math.hypot(p[0] - scene.positions[3 * i], p[1] - scene.positions[3 * i + 1],
                           p[2] - scene.positions[3 * i + 2]);
      if (d < bestD) {
        best = i;
        bestD = d;
      }
    }
    const a = mesh.nearest[v];
    assert.notEqual(a, 2, "an atom outside the mask");
    const da = Math.hypot(p[0] - scene.positions[3 * a], p[1] - scene.positions[3 * a + 1],
                          p[2] - scene.positions[3 * a + 2]);
    assert.ok(da <= bestD + 1e-9, `vertex ${v}: atom ${a} at ${da}, atom ${best} at ${bestD}`);
    assert.equal(mesh.residues[v], scene.residueIndex[a]);
    seen.add(a);
    // The blend: the masked atoms reaching the vertex, by g^sharpness, the heaviest SURFACE.blend kept.
    const reaching: { atom: number; w: number }[] = [];
    for (let i = 0; i < 4; i++) {
      if (!mask[i]) continue;
      const R = scene.radii[i] + SURFACE.inflate;
      const d2 = (p[0] - scene.positions[3 * i]) ** 2 + (p[1] - scene.positions[3 * i + 1]) ** 2
        + (p[2] - scene.positions[3 * i + 2]) ** 2;
      if (d2 < (SURFACE.reach * R) ** 2) {
        reaching.push({ atom: i, w: Math.exp(-SURFACE.sharpness * SURFACE.kappa * (d2 / (R * R) - 1)) });
      }
    }
    reaching.sort((x, y) => y.w - x.w || x.atom - y.atom);
    const kept = reaching.slice(0, SURFACE.blend);
    const total = kept.reduce((s, k) => s + k.w, 0);
    let sum = 0;
    for (let k = 0; k < SURFACE.blend; k++) {
      const w = mesh.blendWeights[SURFACE.blend * v + k];
      sum += w;
      if (k < kept.length) {
        assert.equal(mesh.blendAtoms[SURFACE.blend * v + k], kept[k].atom, `vertex ${v} slot ${k}`);
        assert.ok(Math.abs(w - kept[k].w / total) < 1e-5, `vertex ${v} slot ${k}: ${w}`);
      } else {
        assert.equal(w, 0);
      }
    }
    assert.ok(Math.abs(sum - 1) < 1e-5);
    const channel = (shift: number) => Math.round(kept.reduce((s, k) => s + (k.w / total) * ((colors[k.atom] >>> shift)
      & 255), 0));
    for (const shift of [0, 8, 16, 24]) {
      assert.ok(Math.abs(((mesh.colors[v] >>> shift) & 255) - channel(shift)) <= 1, `vertex ${v} channel ${shift}`);
    }
  }
  assert.deepEqual([...seen].sort(), [0, 1, 3]);
  assert.deepEqual([...mesh.drawn], [0, 1, 1]);
  assert.deepEqual([...new Set(mesh.residues)].sort(), [1, 2]);
});

test("with more atoms reaching a vertex than are kept, the heaviest are kept, weighted by their own contributions", () => {
  // A tight cluster of 14 atoms: every vertex is reached by more than SURFACE.blend of them.
  const atoms: AtomSpec[] = Array.from({ length: 14 }, (_, i) => ({
    at: [1.1 * Math.cos(i * 2.4), 1.1 * Math.sin(i * 2.4), 0.25 * i - 1.6] as Vec, radius: 1.5 + 0.02 * i, residue: i,
  }));
  const scene = sceneOf(atoms);
  const n = atoms.length;
  const colors = new Uint32Array(Array.from({ length: n }, (_, i) => 0xff000000 + ((i * 37) & 255)
    + (((i * 91) & 255) << 8) + (((i * 53 + 11) & 255) << 16)));
  const mesh = surfaceMesh(scene, scene.positions, all(n), colors);
  const V = mesh.positions.length / 3;
  assert.ok(V > 0);
  let crowded = 0;
  for (let v = 0; v < V; v++) {
    const p = vertex(mesh, v);
    const reaching: { atom: number; w: number }[] = [];
    for (let i = 0; i < n; i++) {
      const R = scene.radii[i] + SURFACE.inflate;
      const d2 = (p[0] - scene.positions[3 * i]) ** 2 + (p[1] - scene.positions[3 * i + 1]) ** 2
        + (p[2] - scene.positions[3 * i + 2]) ** 2;
      if (d2 < (SURFACE.reach * R) ** 2) {
        reaching.push({ atom: i, w: Math.exp(-SURFACE.sharpness * SURFACE.kappa * (d2 / (R * R) - 1)) });
      }
    }
    if (reaching.length <= SURFACE.blend) continue;
    crowded++;
    reaching.sort((x, y) => y.w - x.w || x.atom - y.atom);
    const kept = reaching.slice(0, SURFACE.blend);
    const total = kept.reduce((s, k) => s + k.w, 0);
    for (let k = 0; k < SURFACE.blend; k++) {
      assert.equal(mesh.blendAtoms[SURFACE.blend * v + k], kept[k].atom, `vertex ${v} slot ${k}`);
      const w = mesh.blendWeights[SURFACE.blend * v + k];
      assert.ok(Math.abs(w - kept[k].w / total) < 1e-5, `vertex ${v} slot ${k}: ${w}, not ${kept[k].w / total}`);
    }
    for (const shift of [0, 8, 16]) {
      const want = kept.reduce((s, k) => s + (k.w / total) * ((colors[k.atom] >>> shift) & 255), 0);
      assert.ok(Math.abs(((mesh.colors[v] >>> shift) & 255) - want) <= 1, `vertex ${v} channel ${shift}`);
    }
  }
  assert.ok(crowded > V / 2, `${crowded} of ${V} vertices reached by more than ${SURFACE.blend} atoms`);
});

test("the colours blend: midway between two atoms about their mean, deep in one atom's reach its own", () => {
  // Two atoms 3 Å apart, their mid-plane x = 1.5 midway between grid planes (origin x -3, spacing 0.6): the neck's
  // vertices lie on it.
  const scene = sceneOf([{ at: [0, 0, 0], radius: 1.5, residue: 0 }, { at: [3, 0, 0], radius: 1.5, residue: 1 }]);
  const red = 0xff0000ff, blue = 0xffff0000;
  const mesh = surfaceMesh(scene, scene.positions, all(2), new Uint32Array([red, blue]));
  const V = mesh.positions.length / 3;
  const redShare = (v: number) => (mesh.colors[v] & 255) / 255;
  let midway = 0, deep = 0;
  for (let v = 0; v < V; v++) {
    const x = mesh.positions[3 * v];
    if (Math.abs(x - 1.5) < 1e-3) {
      midway++;
      const c = mesh.colors[v];
      assert.ok(Math.abs((c & 255) - 127.5) <= 2 && Math.abs(((c >>> 16) & 255) - 127.5) <= 2,
        `vertex ${v} at x ${x}: ${c.toString(16)}`);
      assert.equal((c >>> 8) & 255, 0);
    }
    // Deep in an atom's reach (the far caps): its own colour.
    if (x < -1) {
      deep++;
      assert.equal(mesh.colors[v], red);
    }
    if (x > 4) assert.equal(mesh.colors[v], blue);
    // The turn is gradual but short: 1 Å from the mid-plane a vertex is nine tenths one atom's.
    if (x <= 0.5) assert.ok(redShare(v) > 0.9, `vertex ${v} at x ${x}: ${redShare(v)}`);
    if (x >= 2.5) assert.ok(redShare(v) < 0.1, `vertex ${v} at x ${x}: ${redShare(v)}`);
  }
  assert.ok(midway > 0 && deep > 0, `${midway} vertices midway, ${deep} deep`);
});

test("recolor gives new colours from the blended atoms without remeshing", () => {
  const scene = sceneOf([{ at: [0, 0, 0], radius: 1.5, residue: 0 }, { at: [3, 0, 0], radius: 1.5, residue: 1 }]);
  const mesh = surfaceMesh(scene, scene.positions, all(2), new Uint32Array([1, 2]));
  const before = mesh.colors.slice();
  const colors = new Uint32Array([0xff0000ff, 0xff00ff00]);
  const again = recolor(mesh, colors);
  assert.equal(again.positions, mesh.positions);
  assert.equal(again.indices, mesh.indices);
  assert.equal(again.nearest, mesh.nearest);
  assert.equal(again.blendAtoms, mesh.blendAtoms);
  assert.deepEqual([...again.colors], [...blendColors(mesh, colors)]);
  let mixed = 0;
  for (let v = 0; v < again.colors.length; v++) {
    const c = again.colors[v], r = c & 255, g = (c >>> 8) & 255;
    assert.ok(Math.abs(r + g - 255) <= 1 && c >>> 24 === 255);
    if (r > 25 && g > 25) mixed++;
  }
  assert.ok(mixed > 0, "no vertex between the two atoms' colours");
  assert.deepEqual([...mesh.colors], [...before], "the original mesh is unchanged");
});

test("the bins give the density a full scan of every atom gives", () => {
  let seed = 12345;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const atoms: AtomSpec[] = Array.from({ length: 24 }, (_, i) => ({
    at: [20 * random() - 10, 16 * random() - 8, 12 * random() - 6] as Vec, radius: 1.1 + random(), residue: i,
  }));
  const scene = sceneOf(atoms);
  const mask = new Uint8Array(atoms.map((_, i) => (i % 5 === 4 ? 0 : 1)));
  const grid = surfaceDensity(scene, scene.positions, mask);
  const [nx, ny, nz] = grid.shape;
  assert.equal(grid.spacing, SURFACE.spacing);
  assert.equal(grid.values.length, nx * ny * nz);
  let inside = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const p = [grid.origin[0] + i * grid.spacing, grid.origin[1] + j * grid.spacing,
          grid.origin[2] + k * grid.spacing];
        let rho = 0;
        for (let a = 0; a < atoms.length; a++) {
          if (!mask[a]) continue;
          const R = scene.radii[a] + SURFACE.inflate;
          const d2 = (p[0] - scene.positions[3 * a]) ** 2 + (p[1] - scene.positions[3 * a + 1]) ** 2 +
            (p[2] - scene.positions[3 * a + 2]) ** 2;
          if (d2 < (SURFACE.reach * R) ** 2) rho += Math.exp(-SURFACE.kappa * (d2 / (R * R) - 1));
        }
        const got = grid.values[i + nx * (j + ny * k)];
        assert.ok(Math.abs(got - rho) <= 1e-5 * Math.max(1, rho), `point ${i} ${j} ${k}: ${got} vs ${rho}`);
        if (rho > 1) inside++;
      }
    }
  }
  assert.ok(inside > 0);
});

test("a point that is no atom, of radius 0, has no part in the surface", () => {
  const atoms: AtomSpec[] = [{ at: [0, 0, 0], radius: 1.7, residue: 0 }, { at: [1.5, 0, 0], radius: 1.5, residue: 0 }];
  const point = (x: number): AtomSpec => ({ at: [x, 0, 0], radius: 0, residue: 1 });
  const mesh = (own: AtomSpec[]) => {
    const scene = sceneOf(own), { positions, nearest, drawn } = surfaceMesh(scene, scene.positions, all(own.length), colorsOf(own.length));
    return { positions, nearest, drawn: drawn[0] };
  };
  const without = mesh(atoms);
  assert.ok(without.positions.length > 0);
  assert.deepEqual(mesh([...atoms, point(3.1), point(40)]), without);
  assert.equal(mesh([point(0)]).positions.length, 0); // nothing but points: no surface
});

test("a protein-sized lattice: the time printed", () => {
  for (const side of [12, 16]) {
    const atoms: AtomSpec[] = [];
    for (let k = 0; k < side; k++) {
      for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
          const jitter = 0.3 * Math.sin(7 * i + 3 * j + 5 * k);
          atoms.push({ at: [2.6 * i + jitter, 2.6 * j - jitter, 2.6 * k + 0.5 * jitter], radius: 1.7,
            residue: atoms.length >> 3 });
        }
      }
    }
    const scene = sceneOf(atoms);
    const begin = performance.now();
    const mesh = surfaceMesh(scene, scene.positions, all(atoms.length), colorsOf(atoms.length));
    const ms = performance.now() - begin;
    console.log(`surface: ${atoms.length} atoms, ${mesh.positions.length / 3} vertices, ` +
      `${mesh.indices.length / 3} triangles, ${ms.toFixed(0)} ms`);
    assert.ok(mesh.indices.length > 0);
    assert.equal(components(mesh), 1);
  }
});
