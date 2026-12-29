// The molecular surface's mesh on the CPU, in the cartoon's mesh format (CartoonMesh). Nothing here draws it.
//
// - Atoms: those in the mask (one byte per atom, non-zero included), at `positions`, with the scene's radii (van der
//   Waals) r_i inflated: R_i = r_i + SURFACE.inflate. A point that is no atom (r_i = 0) has no part.
// - Density: rho(x) = sum_i exp(-kappa (|x - c_i|^2 / R_i^2 - 1)), kappa = SURFACE.kappa, each atom contributing only
//   where |x - c_i| < SURFACE.reach * R_i. The surface is rho = 1, a smooth surface close to the solvent-excluded one
//   (an atom alone gives the sphere of radius R_i). The contributing atoms are found through a uniform bin grid over
//   the atoms' centres, bins SURFACE.reach * max R_i wide, kept in a hash table (memory grows with the atoms, not with
//   the space between them): a block of grid points sees the atoms of the bins its reach covers, never a scan of every
//   atom.
// - Grid: spacing SURFACE.spacing, or SURFACE.coarseSpacing above SURFACE.coarseAbove atoms, on the lattice anchored at
//   the atoms' lowest centre less SURFACE.padding. The grid covers the atoms' centres padded by SURFACE.padding, and
//   reaches on wherever an atom contributes, so it always encloses the surface (overlapping atoms can push rho = 1
//   beyond the padding). It is sparse: blocks of BLOCK^3 points, only those within an atom's reach (and one point
//   more) are stored; every other point's density is exactly 0. Memory grows with the occupied blocks, not with the
//   atoms' bounding box. More than SURFACE.maxAtoms atoms is refused by the caller (the `surface` command) before any
//   work.
// - Surface nets (as gpu/shaders/orbital.wgsl does on the GPU): a grid point is inside when rho > 1. One vertex per
//   cell whose corners are not all inside or all outside, at the mean of its crossed edges' crossings (linear
//   interpolation of rho - 1). One quad, two triangles, per grid edge whose ends differ, joining its four cells'
//   vertices, wound counter-clockwise seen from outside, so its normal by the right-hand rule points outward (from the
//   inside end of the edge to the outside one). Blocks are walked in order, the lower ones first, so a quad across a
//   block's lower faces joins the vertices its neighbours made: the mesh is one, without seams.
// - Normals: -grad rho normalised, grad from rho's central differences at the grid points (the neighbouring blocks'
//   samples across a block's faces), interpolated trilinearly at the vertex.
// - Residues: each vertex takes its nearest masked atom (`nearest`, ties to the lower atom index) and that atom's
//   residue (for the selection's alphas and picking).
// - Colours, blended: a vertex's colour is the mean of its masked atoms' packed colours (each channel), each atom
//   weighted by its density contribution at the vertex raised to SURFACE.sharpness, g_i^p = exp(-p kappa (|x - c_i|^2
//   / R_i^2 - 1)), over the atoms whose reach covers the vertex (found through the same bins as the density). Only the
//   SURFACE.blend heaviest are kept, per vertex (`blendAtoms`, `blendWeights`, the weights summing to 1, an unused slot
//   weight 0), their weights g_i^p normalised over the kept ones; the colour turns from one atom's to its
//   neighbour's over about 1 Å, not in one step. A vertex no atom
//   reaches (the cut-off) takes its nearest atom's alone. blendColors(mesh, colors) and recolor(mesh, colors)
//   give the mesh new colours from them without remeshing; blendOpacities(mesh, opacities) its opacities, so.
// - drawn: per residue, 1 when some vertex took it. atomResidues: the scene's residueIndex, shared.
import { type CartoonMesh, withOpacities } from "./cartoon.ts";
import type { Scene } from "./scene.ts";

/** The surface's constants (lengths in Å). */
export const SURFACE = {
  /** Added to each van der Waals radius. */
  inflate: 0.3,
  /** The Gaussians' sharpness. */
  kappa: 1.6,
  /** An atom contributes within this many times its inflated radius. */
  reach: 2.5,
  /** The grid's spacing. */
  spacing: 0.6,
  /** The grid's spacing above coarseAbove atoms. */
  coarseSpacing: 1.0,
  coarseAbove: 10000,
  /** The grid covers at least this far beyond the atoms' centres. */
  padding: 3,
  /** The most atoms a surface is built for (the command refuses more before any work). */
  maxAtoms: 50000,
  /**
   * The power p the atoms' density contributions are raised to for a vertex's colour weights. Between two atoms D Å
   * apart (R 2 Å) the log of their weights' ratio changes by p kappa 2 D / R^2 per ångström along the line between
   * them, so the colour goes from 10% to 90% of the neighbour's over 2 ln 9 / (0.8 p D) Å: at 1 (the contributions
   * themselves), over 1.4 to 1.8 Å between neighbours 3 to 4 Å apart across the surface, about the width of a carbon
   * seen on it, and wider between bonded atoms, whose colours seldom differ: no step a triangle (0.6 Å) shows. Higher
   * is sharper (2 already shows steps at a figure's scale, 4 the patches), lower smears colours over several atoms.
   */
  sharpness: 1,
  /** The most atoms a vertex's colour blends (the heaviest): enough that the one left out weighs little. */
  blend: 8,
} as const;

/**
 * The surface's mesh: a CartoonMesh plus, per vertex, its nearest atom (its residue) and the atoms its colour blends.
 */
export interface SurfaceMesh extends CartoonMesh {
  /** Per vertex: its nearest masked atom (an atom index of the scene). */
  nearest: Uint32Array;
  /** Per vertex v: the atoms its colour blends (scene indices), at SURFACE.blend v + k for k < SURFACE.blend. */
  blendAtoms: Uint32Array;
  /** Their weights, at the same places: per vertex summing to 1, 0 in a slot unused. */
  blendWeights: Float32Array;
}

/** The density sampled on the grid: values[i + nx (j + ny k)] at origin + (i, j, k) * spacing. */
export interface SurfaceGrid {
  origin: [number, number, number];
  spacing: number;
  shape: [number, number, number];
  values: Float32Array;
}

/** Grid points per block along each axis. */
const BLOCK = 8;
const BLOCK3 = BLOCK * BLOCK * BLOCK;
/** A block's points with one more before and two more after along each axis (cells and central differences). */
const PAD = BLOCK + 3;
const PAD3 = PAD * PAD * PAD;
/** Block keys: 17 bits per axis, block coordinates in [-HALF, HALF) (about ±300 000 Å at 0.6 Å). */
const KEY = 131072;
const HALF = 65536;

function blockKey(I: number, J: number, K: number): number {
  return I + HALF + KEY * (J + HALF + KEY * (K + HALF));
}

/** The masked atoms (local index k) and their bins. */
interface Atoms {
  count: number;
  /** Per k: its atom index in the scene. */
  index: Uint32Array;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  invR2: Float64Array;
  reach2: Float64Array;
  /** The lowest and highest centres. */
  lo: [number, number, number];
  hi: [number, number, number];
  /** Bins: this wide (the largest reach), from lo; bin (bx, by, bz) is in hash slot slot(hash, bx, by, bz). */
  size: number;
  hash: number;
  /** Per slot s: its atoms are members[start[s]] .. members[start[s + 1] - 1] (local indices). */
  start: Uint32Array;
  members: Uint32Array;
}

/** A bin's hash slot (colliding bins share a slot: their atoms are told apart by distance). */
function slot(hash: number, bx: number, by: number, bz: number): number {
  return (Math.imul(bx, 73856093) ^ Math.imul(by, 19349663) ^ Math.imul(bz, 83492791)) & hash;
}

function maskedAtoms(scene: Scene, positions: ArrayLike<number>, mask: ArrayLike<number>): Atoms | null {
  const n = scene.header.atoms;
  let count = 0;
  for (let i = 0; i < n; i++) if (mask[i] && scene.radii[i] !== 0) count++;
  if (count === 0) return null;
  const index = new Uint32Array(count);
  const x = new Float64Array(count), y = new Float64Array(count), z = new Float64Array(count);
  const invR2 = new Float64Array(count), reach2 = new Float64Array(count);
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let maxR = 0;
  for (let i = 0, k = 0; i < n; i++) {
    if (!mask[i] || scene.radii[i] === 0) continue;
    index[k] = i;
    const px = positions[3 * i], py = positions[3 * i + 1], pz = positions[3 * i + 2];
    x[k] = px;
    y[k] = py;
    z[k] = pz;
    const R = scene.radii[i] + SURFACE.inflate;
    invR2[k] = 1 / (R * R);
    reach2[k] = SURFACE.reach * SURFACE.reach * R * R;
    maxR = Math.max(maxR, R);
    lo[0] = Math.min(lo[0], px);
    lo[1] = Math.min(lo[1], py);
    lo[2] = Math.min(lo[2], pz);
    hi[0] = Math.max(hi[0], px);
    hi[1] = Math.max(hi[1], py);
    hi[2] = Math.max(hi[2], pz);
    k++;
  }
  const size = SURFACE.reach * maxR;
  let table = 16;
  while (table < 2 * count) table *= 2;
  const hash = table - 1;
  const slotOf = new Uint32Array(count);
  const start = new Uint32Array(table + 1);
  for (let k = 0; k < count; k++) {
    const s = slot(hash, Math.floor((x[k] - lo[0]) / size), Math.floor((y[k] - lo[1]) / size),
                   Math.floor((z[k] - lo[2]) / size));
    slotOf[k] = s;
    start[s + 1]++;
  }
  for (let s = 0; s < table; s++) start[s + 1] += start[s];
  const fill = start.slice(0, table);
  const members = new Uint32Array(count);
  for (let k = 0; k < count; k++) members[fill[slotOf[k]]++] = k;
  return { count, index, x, y, z, invR2, reach2, lo, hi, size, hash, start, members };
}

/** The sparse grid: its occupied blocks, in key order (lower blocks first), and their density. */
interface Lattice {
  origin: [number, number, number];
  spacing: number;
  count: number;
  /** Per block b: its block coordinates (I, J, K) at 3b; its points are (BLOCK I + u, BLOCK J + v, BLOCK K + w). */
  coords: Int32Array;
  /** Block key to block index. */
  ids: Map<number, number>;
  /** Per block b: rho at point (u, v, w) at b BLOCK3 + u + BLOCK (v + BLOCK w). */
  values: Float32Array;
}

/** The occupied blocks: those holding a point within an atom's reach, or one point beyond it. */
function occupiedBlocks(atoms: Atoms, origin: [number, number, number], h: number): Lattice {
  const keys = new Set<number>();
  const c = [atoms.x, atoms.y, atoms.z];
  const from = [0, 0, 0], to = [0, 0, 0];
  for (let k = 0; k < atoms.count; k++) {
    const reach = Math.sqrt(atoms.reach2[k]);
    for (let d = 0; d < 3; d++) {
      from[d] = Math.floor((Math.ceil((c[d][k] - reach - origin[d]) / h) - 1) / BLOCK);
      to[d] = Math.floor((Math.floor((c[d][k] + reach - origin[d]) / h) + 1) / BLOCK);
    }
    for (let K = from[2]; K <= to[2]; K++) {
      for (let J = from[1]; J <= to[1]; J++) {
        for (let I = from[0]; I <= to[0]; I++) keys.add(blockKey(I, J, K));
      }
    }
  }
  const sorted = Float64Array.from(keys).sort();
  const count = sorted.length;
  const coords = new Int32Array(3 * count);
  const ids = new Map<number, number>();
  for (let b = 0; b < count; b++) {
    const key = sorted[b];
    ids.set(key, b);
    const kz = Math.floor(key / (KEY * KEY));
    const rest = key - kz * KEY * KEY;
    const ky = Math.floor(rest / KEY);
    coords[3 * b] = rest - ky * KEY - HALF;
    coords[3 * b + 1] = ky - HALF;
    coords[3 * b + 2] = kz - HALF;
  }
  return { origin, spacing: h, count, coords, ids, values: new Float32Array(count * BLOCK3) };
}

/** The sparse grid around the atoms and its density, through the bins. */
function densityLattice(atoms: Atoms): Lattice {
  const h = atoms.count > SURFACE.coarseAbove ? SURFACE.coarseSpacing : SURFACE.spacing;
  const origin: [number, number, number] = [atoms.lo[0] - SURFACE.padding, atoms.lo[1] - SURFACE.padding,
    atoms.lo[2] - SURFACE.padding];
  const lattice = occupiedBlocks(atoms, origin, h);
  const { values, coords } = lattice;
  const { x, y, z, invR2, reach2, start, members, hash, size, lo } = atoms;
  const kappa = SURFACE.kappa;
  const candidates = new Uint32Array(atoms.count);
  const stamp = new Int32Array(hash + 1).fill(-1);
  for (let b = 0; b < lattice.count; b++) {
    const i0 = BLOCK * coords[3 * b], j0 = BLOCK * coords[3 * b + 1], k0 = BLOCK * coords[3 * b + 2];
    const x0 = origin[0] + i0 * h, y0 = origin[1] + j0 * h, z0 = origin[2] + k0 * h;
    const span = (BLOCK - 1) * h;
    // The bins whose atoms can reach the block: the block's box grown by the largest reach (the bins' width).
    const bx0 = Math.floor((x0 - size - lo[0]) / size), bx1 = Math.floor((x0 + span + size - lo[0]) / size);
    const by0 = Math.floor((y0 - size - lo[1]) / size), by1 = Math.floor((y0 + span + size - lo[1]) / size);
    const bz0 = Math.floor((z0 - size - lo[2]) / size), bz1 = Math.floor((z0 + span + size - lo[2]) / size);
    let nc = 0;
    for (let bz = bz0; bz <= bz1; bz++) {
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          const s = slot(hash, bx, by, bz);
          if (stamp[s] === b) continue;
          stamp[s] = b;
          for (let m = start[s]; m < start[s + 1]; m++) candidates[nc++] = members[m];
        }
      }
    }
    const base = b * BLOCK3;
    for (let c = 0; c < nc; c++) {
      const a = candidates[c];
      const r2 = reach2[a], ir2 = invR2[a], reach = Math.sqrt(r2);
      const w0 = Math.max(0, Math.ceil((z[a] - reach - z0) / h)), w1 = Math.min(BLOCK - 1, Math.floor((z[a] + reach - z0) / h));
      const v0 = Math.max(0, Math.ceil((y[a] - reach - y0) / h)), v1 = Math.min(BLOCK - 1, Math.floor((y[a] + reach - y0) / h));
      if (w0 > w1 || v0 > v1) continue;
      for (let w = w0; w <= w1; w++) {
        const dz = origin[2] + (k0 + w) * h - z[a];
        const dz2 = dz * dz;
        if (dz2 >= r2) continue;
        for (let v = v0; v <= v1; v++) {
          const dy = origin[1] + (j0 + v) * h - y[a];
          const dyz = dy * dy + dz2;
          if (dyz >= r2) continue;
          const half = Math.sqrt(r2 - dyz);
          const u0 = Math.max(0, Math.ceil((x[a] - half - x0) / h));
          const u1 = Math.min(BLOCK - 1, Math.floor((x[a] + half - x0) / h));
          const row = base + BLOCK * (v + BLOCK * w);
          for (let u = u0; u <= u1; u++) {
            const dx = origin[0] + (i0 + u) * h - x[a];
            const d2 = dx * dx + dyz;
            if (d2 < r2) values[row + u] += Math.exp(-kappa * (d2 * ir2 - 1));
          }
        }
      }
    }
  }
  return lattice;
}

/**
 * The density of the masked atoms on the surface's grid, dense over the box of its occupied blocks (empty, shape 0,
 * for an empty mask). For tests and small cases: the box may be far larger than the blocks the mesh uses.
 */
export function surfaceDensity(scene: Scene, positions: ArrayLike<number>, mask: ArrayLike<number>): SurfaceGrid {
  const atoms = maskedAtoms(scene, positions, mask);
  if (!atoms) return { origin: [0, 0, 0], spacing: SURFACE.spacing, shape: [0, 0, 0], values: new Float32Array(0) };
  const lattice = densityLattice(atoms);
  const { coords, spacing: h } = lattice;
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let b = 0; b < lattice.count; b++) {
    for (let d = 0; d < 3; d++) {
      low[d] = Math.min(low[d], coords[3 * b + d]);
      high[d] = Math.max(high[d], coords[3 * b + d]);
    }
  }
  const shape = [0, 1, 2].map((d) => BLOCK * (high[d] - low[d] + 1)) as [number, number, number];
  const origin = [0, 1, 2].map((d) => lattice.origin[d] + BLOCK * low[d] * h) as [number, number, number];
  const [nx, ny] = shape;
  const values = new Float32Array(shape[0] * shape[1] * shape[2]);
  for (let b = 0; b < lattice.count; b++) {
    const i0 = BLOCK * (coords[3 * b] - low[0]), j0 = BLOCK * (coords[3 * b + 1] - low[1]);
    const k0 = BLOCK * (coords[3 * b + 2] - low[2]);
    for (let w = 0; w < BLOCK; w++) {
      for (let v = 0; v < BLOCK; v++) {
        const from = b * BLOCK3 + BLOCK * (v + BLOCK * w);
        values.set(lattice.values.subarray(from, from + BLOCK), i0 + nx * (j0 + v + ny * (k0 + w)));
      }
    }
  }
  return { origin, spacing: h, shape, values };
}

/** A growable typed array. */
class Growable<T extends Float32Array | Uint32Array> {
  data: T;
  length = 0;
  make: (n: number) => T;

  constructor(make: (n: number) => T) {
    this.make = make;
    this.data = make(3 * 1024);
  }

  push3(a: number, b: number, c: number): void {
    if (this.length + 3 > this.data.length) {
      const bigger = this.make(2 * this.data.length);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }

  done(): T {
    return this.data.slice(0, this.length) as T;
  }
}

// A cell's corners (bit 0 x, bit 1 y, bit 2 z) and its 12 edges, as orbital.wgsl numbers them.
const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

/** Surface nets over the sparse grid's rho = 1: vertex positions, normals and triangles. */
function surfaceNets(lattice: Lattice): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const h = lattice.spacing, [ox, oy, oz] = lattice.origin;
  const { coords, ids, values } = lattice;
  const positions = new Growable((n) => new Float32Array(n));
  const normals = new Growable((n) => new Float32Array(n));
  const indices = new Growable((n) => new Uint32Array(n));
  // Per padded index along an axis: the neighbouring block it lies in (0 before, 1 the block, 2 after), and where.
  const side = new Int32Array(PAD), local = new Int32Array(PAD);
  for (let a = 0; a < PAD; a++) {
    side[a] = a === 0 ? 0 : a <= BLOCK ? 1 : 2;
    local[a] = a === 0 ? BLOCK - 1 : a <= BLOCK ? a - 1 : a - BLOCK - 1;
  }
  const P2 = PAD * PAD;
  const offset = new Int32Array(8);
  for (let c = 0; c < 8; c++) offset[c] = (c & 1) + PAD * ((c >> 1) & 1) + P2 * ((c >> 2) & 1);
  const rho = new Float64Array(PAD3);
  const neighbours = new Int32Array(27);
  const cellVertex = new Int32Array(lattice.count * BLOCK3).fill(-1);
  const v = new Float64Array(8);
  let count = 0;
  // A cell of this block or of a lower neighbour (a coordinate -1): its vertex, or -1.
  const cell = (u: number, w1: number, w2: number): number => {
    const id = neighbours[(u < 0 ? 0 : 1) + 3 * ((w1 < 0 ? 0 : 1) + 3 * (w2 < 0 ? 0 : 1))];
    if (id < 0) return -1;
    return cellVertex[id * BLOCK3 + (u < 0 ? BLOCK - 1 : u) + BLOCK * ((w1 < 0 ? BLOCK - 1 : w1) +
      BLOCK * (w2 < 0 ? BLOCK - 1 : w2))];
  };
  const quad = (a: number, b: number, c: number, d: number, outwardPlus: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (outwardPlus) {
      indices.push3(a, b, c);
      indices.push3(a, c, d);
    } else {
      indices.push3(a, c, b);
      indices.push3(a, d, c);
    }
  };
  for (let b = 0; b < lattice.count; b++) {
    const I = coords[3 * b], J = coords[3 * b + 1], K = coords[3 * b + 2];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          neighbours[dx + 1 + 3 * (dy + 1 + 3 * (dz + 1))] = ids.get(blockKey(I + dx, J + dy, K + dz)) ?? -1;
        }
      }
    }
    // The block's density with its halo, from its neighbours (0 where no block: no atom reaches there).
    let insideCount = 0;
    for (let c = 0, p = 0; c < PAD; c++) {
      for (let bb = 0; bb < PAD; bb++) {
        for (let a = 0; a < PAD; a++, p++) {
          const id = neighbours[side[a] + 3 * (side[bb] + 3 * side[c])];
          const value = id < 0 ? 0 : values[id * BLOCK3 + local[a] + BLOCK * (local[bb] + BLOCK * local[c])];
          rho[p] = value;
          if (value > 1) insideCount++;
        }
      }
    }
    if (insideCount === 0 || insideCount === PAD3) continue;
    // Vertices: the cells whose lowest corner is a point of this block.
    const base = b * BLOCK3;
    for (let w = 0; w < BLOCK; w++) {
      for (let vv = 0; vv < BLOCK; vv++) {
        for (let u = 0; u < BLOCK; u++) {
          const p = u + 1 + PAD * (vv + 1) + P2 * (w + 1);
          let mask = 0;
          for (let c = 0; c < 8; c++) if (rho[p + offset[c]] > 1) mask |= 1 << c;
          if (mask === 0 || mask === 255) continue;
          for (let c = 0; c < 8; c++) v[c] = rho[p + offset[c]] - 1;
          let sx = 0, sy = 0, sz = 0, crossings = 0;
          for (let e = 0; e < 24; e += 2) {
            const a = EDGES[e], bnd = EDGES[e + 1];
            if (((mask >> a) & 1) === ((mask >> bnd) & 1)) continue;
            const t = v[a] / (v[a] - v[bnd]);
            const ax = a & 1, ay = (a >> 1) & 1, az = (a >> 2) & 1;
            sx += ax + t * ((bnd & 1) - ax);
            sy += ay + t * (((bnd >> 1) & 1) - ay);
            sz += az + t * (((bnd >> 2) & 1) - az);
            crossings++;
          }
          const qx = sx / crossings, qy = sy / crossings, qz = sz / crossings;
          let gx = 0, gy = 0, gz = 0;
          for (let c = 0; c < 8; c++) {
            const ux = c & 1, uy = (c >> 1) & 1, uz = (c >> 2) & 1;
            const wt = (ux ? qx : 1 - qx) * (uy ? qy : 1 - qy) * (uz ? qz : 1 - qz);
            const q = p + offset[c];
            gx += wt * (rho[q + 1] - rho[q - 1]);
            gy += wt * (rho[q + PAD] - rho[q - PAD]);
            gz += wt * (rho[q + P2] - rho[q - P2]);
          }
          const length = Math.hypot(gx, gy, gz);
          cellVertex[base + u + BLOCK * (vv + BLOCK * w)] = count++;
          positions.push3(ox + (BLOCK * I + u + qx) * h, oy + (BLOCK * J + vv + qy) * h, oz + (BLOCK * K + w + qz) * h);
          if (length > 0) normals.push3(-gx / length, -gy / length, -gz / length);
          else normals.push3(0, 0, 1);
        }
      }
    }
    // Quads: the grid edges from a point of this block along +x, +y, +z, each joining the four cells around it in the
    // order that goes counter-clockwise seen from the edge's +end. A cell with a coordinate less one may be a lower
    // neighbour's, whose vertices were made before this block.
    for (let w = 0; w < BLOCK; w++) {
      for (let vv = 0; vv < BLOCK; vv++) {
        for (let u = 0; u < BLOCK; u++) {
          const p = u + 1 + PAD * (vv + 1) + P2 * (w + 1);
          const here = rho[p] > 1;
          if (here !== rho[p + 1] > 1) {
            quad(cell(u, vv - 1, w - 1), cell(u, vv, w - 1), cell(u, vv, w), cell(u, vv - 1, w), here);
          }
          if (here !== rho[p + PAD] > 1) {
            quad(cell(u - 1, vv, w - 1), cell(u - 1, vv, w), cell(u, vv, w), cell(u, vv, w - 1), here);
          }
          if (here !== rho[p + P2] > 1) {
            quad(cell(u - 1, vv - 1, w), cell(u, vv - 1, w), cell(u, vv, w), cell(u - 1, vv, w), here);
          }
        }
      }
    }
  }
  return { positions: positions.done(), normals: normals.done(), indices: indices.done() };
}

/** The masked atom nearest (px, py, pz), as a local index; ties go to the lower one. */
function nearestAtom(atoms: Atoms, px: number, py: number, pz: number, h: number): number {
  const { x, y, z, start, members, hash, lo, size } = atoms;
  const bx = Math.floor((px - lo[0]) / size), by = Math.floor((py - lo[1]) / size), bz = Math.floor((pz - lo[2]) / size);
  let best = -1, bestD2 = Infinity;
  const consider = (s: number) => {
    for (let m = start[s]; m < start[s + 1]; m++) {
      const a = members[m];
      const dx = px - x[a], dy = py - y[a], dz = pz - z[a];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2 || (d2 === bestD2 && a < best)) {
        best = a;
        bestD2 = d2;
      }
    }
  };
  // Shells of bins around the point's: an atom beyond shell r is more than r bins' width away. A vertex lies within a
  // cell's diagonal of a point some atom reaches, so an atom lies within size + h sqrt(3): `last` shells suffice.
  const last = Math.ceil(1 + (2 * h) / size) + 1;
  for (let ring = 0; ring <= last; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== ring) continue;
          consider(slot(hash, bx + dx, by + dy, bz + dz));
        }
      }
    }
    if (best >= 0 && bestD2 <= ring * size * ring * size) return best;
  }
  for (let s = 0; s <= hash; s++) consider(s);
  return best;
}

/** Scratch for blendAt: the heaviest atoms found so far (SURFACE.blend), heaviest first, and their weights. */
interface Heaviest {
  atoms: Int32Array;
  weights: Float64Array;
  slots: Int32Array;
}

/**
 * The atoms a vertex at (px, py, pz) blends, written from `at` in `blendAtoms` (local indices, made scene indices by
 * the caller) and `blendWeights`: the SURFACE.blend heaviest of those whose reach covers it, by g^sharpness (ties to
 * the lower atom), heaviest first, their weights g^sharpness normalised to sum to 1. Returns how many are kept (0: none
 * reaches it).
 */
function blendAt(atoms: Atoms, px: number, py: number, pz: number, blendAtoms: Uint32Array,
                 blendWeights: Float32Array, at: number, heaviest: Heaviest): number {
  const { x, y, z, invR2, reach2, start, members, hash, lo, size } = atoms;
  const room = SURFACE.blend, power = SURFACE.sharpness * SURFACE.kappa;
  const { atoms: heavy, weights, slots } = heaviest;
  const bx = Math.floor((px - lo[0]) / size), by = Math.floor((py - lo[1]) / size), bz = Math.floor((pz - lo[2]) / size);
  // An atom's reach is no wider than a bin: the 27 bins around the point's hold every atom reaching it (each slot
  // walked once, as colliding bins share one).
  let ns = 0, found = 0;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const s = slot(hash, bx + dx, by + dy, bz + dz);
        let seen = false;
        for (let k = 0; k < ns; k++) if (slots[k] === s) seen = true;
        if (seen) continue;
        slots[ns++] = s;
        for (let m = start[s]; m < start[s + 1]; m++) {
          const a = members[m];
          const ex = px - x[a], ey = py - y[a], ez = pz - z[a];
          const d2 = ex * ex + ey * ey + ez * ez;
          if (d2 >= reach2[a]) continue;
          const w = Math.exp(-power * (d2 * invR2[a] - 1));
          // Its place among the heaviest, heaviest first (ties: the lower atom first); past the last, it is dropped.
          let k = found;
          while (k > 0 && (weights[k - 1] < w || (weights[k - 1] === w && heavy[k - 1] > a))) {
            if (k < room) {
              weights[k] = weights[k - 1];
              heavy[k] = heavy[k - 1];
            }
            k--;
          }
          if (k < room) {
            weights[k] = w;
            heavy[k] = a;
            if (found < room) found++;
          }
        }
      }
    }
  }
  let total = 0;
  for (let k = 0; k < found; k++) total += weights[k];
  for (let k = 0; k < found; k++) {
    blendAtoms[at + k] = heavy[k];
    blendWeights[at + k] = total > 0 ? weights[k] / total : 1 / found;
  }
  return found;
}

/**
 * The molecular surface of the masked atoms (mask: one byte per atom) at `positions`, coloured per vertex by its
 * atoms' packed colours in `colors` (one per atom of the scene), blended (blendColors). An empty mask gives an empty
 * mesh.
 */
export function surfaceMesh(scene: Scene, positions: ArrayLike<number>, mask: ArrayLike<number>,
                            colors: ArrayLike<number>): SurfaceMesh {
  const drawn = new Uint8Array(scene.header.residues);
  const atoms = maskedAtoms(scene, positions, mask);
  if (!atoms) {
    return {
      positions: new Float32Array(0), normals: new Float32Array(0), colors: new Uint32Array(0),
      residues: new Uint32Array(0), indices: new Uint32Array(0), drawn, atomResidues: scene.residueIndex,
      nearest: new Uint32Array(0), blendAtoms: new Uint32Array(0), blendWeights: new Float32Array(0),
    };
  }
  const lattice = densityLattice(atoms);
  const nets = surfaceNets(lattice);
  const vertices = nets.positions.length / 3;
  const nearest = new Uint32Array(vertices);
  const residues = new Uint32Array(vertices);
  const keep = SURFACE.blend;
  const blendAtoms = new Uint32Array(keep * vertices), blendWeights = new Float32Array(keep * vertices);
  const heaviest: Heaviest = {
    atoms: new Int32Array(keep), weights: new Float64Array(keep), slots: new Int32Array(27),
  };
  for (let v = 0; v < vertices; v++) {
    const px = nets.positions[3 * v], py = nets.positions[3 * v + 1], pz = nets.positions[3 * v + 2];
    const local = nearestAtom(atoms, px, py, pz, lattice.spacing);
    const atom = atoms.index[local];
    nearest[v] = atom;
    const at = keep * v;
    if (blendAt(atoms, px, py, pz, blendAtoms, blendWeights, at, heaviest) === 0) {
      blendAtoms[at] = local;
      blendWeights[at] = 1;
    }
    for (let k = at; k < at + keep; k++) blendAtoms[k] = blendWeights[k] > 0 ? atoms.index[blendAtoms[k]] : atom;
    const residue = scene.residueIndex[atom];
    residues[v] = residue;
    if (residue < drawn.length) drawn[residue] = 1;
  }
  const mesh: SurfaceMesh = {
    positions: nets.positions, normals: nets.normals, colors: new Uint32Array(0), residues, indices: nets.indices,
    drawn, atomResidues: scene.residueIndex, nearest, blendAtoms, blendWeights,
  };
  return { ...mesh, colors: blendColors(mesh, colors) };
}

/**
 * Per vertex, the mean of its blended atoms' packed colours in `colors` (one per atom), channel by channel (alpha
 * too), each weighted by its weight, rounded.
 */
export function blendColors(mesh: SurfaceMesh, colors: ArrayLike<number>): Uint32Array {
  const keep = SURFACE.blend, { blendAtoms, blendWeights } = mesh;
  const out = new Uint32Array(mesh.nearest.length);
  const channel = (value: number) => Math.max(0, Math.min(255, Math.round(value)));
  for (let v = 0; v < out.length; v++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let k = keep * v; k < keep * v + keep; k++) {
      const w = blendWeights[k];
      if (w === 0) continue;
      const c = colors[blendAtoms[k]];
      r += w * (c & 255);
      g += w * ((c >>> 8) & 255);
      b += w * ((c >>> 16) & 255);
      a += w * (c >>> 24);
    }
    out[v] = (channel(r) | (channel(g) << 8) | (channel(b) << 16) | (channel(a) << 24)) >>> 0;
  }
  return out;
}

/**
 * The surface's opacities: per vertex, its blended atoms' in `atoms` (one per atom: Built.surfaceOpacities), weighted
 * as blendColors weighs their colours; the mesh without any while that is null. Nothing remeshed. The weighted
 * transparency (1 − opacity) is what is summed, taken from 1: a vertex whose atoms are all opaque is exactly 1, whatever
 * its weights' rounding, and one with a translucent atom of some weight under 1.
 */
export function blendOpacities(mesh: SurfaceMesh, atoms: ArrayLike<number> | null): SurfaceMesh {
  if (atoms === null) return withOpacities(mesh, null);
  const keep = SURFACE.blend, { blendAtoms, blendWeights } = mesh;
  const out = new Float32Array(mesh.nearest.length);
  for (let v = 0; v < out.length; v++) {
    let clear = 0;
    for (let k = keep * v; k < keep * v + keep; k++) {
      if (blendWeights[k] !== 0) clear += blendWeights[k] * (1 - atoms[blendAtoms[k]]);
    }
    out[v] = Math.max(0, Math.min(1, 1 - clear));
  }
  return withOpacities(mesh, out);
}

/** The same mesh with new colours, its blended atoms' in `colors` (one per atom); nothing remeshed. */
export function recolor(mesh: SurfaceMesh, colors: ArrayLike<number>): SurfaceMesh {
  return { ...mesh, colors: blendColors(mesh, colors) };
}
