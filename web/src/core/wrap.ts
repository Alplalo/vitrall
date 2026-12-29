// The molecules of a periodic system brought back into one cell around its protein. A molecule is what bonds join (the
// bonds and the coordination), and moves whole, by the cell's edges, never cut.
//
// Each molecule goes by its guide atoms: a chain's CA and P, a water's oxygen, else its heavy atoms, else all; its middle
// is theirs. In each frame, one after another:
// - the largest chain goes to its image nearest to where it was (`home`); without a home it stays
// - each other chain, the largest first, then each ligand and ion, the largest first too, goes to the image where it
//   touches what is placed already: every pair of guide atoms nearer than TOUCH, over the images, votes for its image
//   with 1 / (1 + d²), and the image with most votes wins. By the middles alone, a dimer of long chains comes apart, and
//   an ion bound at the far end of one goes to the other side
// - what touches nothing, and water and lipids, go to the image nearest to the centre, the middle of the chains' guide
//   atoms. A chain, a ligand or an ion placed so is among what the next ones may touch; water and lipids never are
//
// The cell's edges are first changed for the shortest ones of the same lattice, on which the nearest image is found
// exactly, whatever the cell's angles, and the contacts by a grid over the cell. Pure: no DOM, nothing of the session.
import type { Point } from "./interaction_lines.ts";
import type { Scene } from "./scene.ts";

export type { Point } from "./interaction_lines.ts";

/** A cell: a, b, c (Å), alpha, beta, gamma (degrees). */
export type Cell = readonly number[];

/** Two guide atoms nearer than this (Å) touch. */
const TOUCH = 10;

/** The most parts the grid cuts the cell in along an edge. */
const MOST_PARTS = 64;

/** The molecules of a scene, the same in all its frames. Molecule m's atoms are atoms[starts[m]] to
 * atoms[starts[m + 1] - 1], and its guide atoms are told likewise. */
export interface Molecules {
  readonly count: number;
  readonly atoms: Uint32Array;
  readonly starts: Uint32Array;
  readonly guides: Uint32Array;
  readonly guideStarts: Uint32Array;
  /** Those of protein and nucleic acids, the largest first; without any, the largest that is no water or lipid alone. */
  readonly chains: readonly number[];
  /** The others that are no water or lipid, ligands and ions, the largest first. */
  readonly bound: readonly number[];
  /** Water and lipids. */
  readonly solvent: readonly number[];
}

/** A frame with its molecules in one cell. */
export interface Wrapped {
  readonly positions: Float32Array;
  /** The middle of the chains' guide atoms, which the cell is around; without chains, the middle of the cell. */
  readonly centre: Point;
}

/** Whether a cell is one: six finite numbers, its lengths above 0. */
export function isCell(cell: Cell | null | undefined): cell is Cell {
  return !!cell && cell.length >= 6 && cell.slice(0, 6).every((v) => Number.isFinite(v))
    && cell[0] > 0 && cell[1] > 0 && cell[2] > 0;
}

/** The cell's vectors a, b, c: a along x, b in the xy plane, c completing them (the usual convention). */
export function cellVectors(cell: Cell): [Point, Point, Point] {
  const [a, b, c, alpha, beta, gamma] = cell;
  const rad = Math.PI / 180;
  const cosAlpha = Math.cos(alpha * rad), cosBeta = Math.cos(beta * rad);
  const cosGamma = Math.cos(gamma * rad), sinGamma = Math.sin(gamma * rad);
  const cx = c * cosBeta;
  const cy = c * (cosAlpha - cosBeta * cosGamma) / sinGamma;
  const cz = Math.sqrt(Math.max(0, c * c - cx * cx - cy * cy));
  return [[a, 0, 0], [b * cosGamma, b * sinGamma, 0], [cx, cy, cz]];
}

// How a molecule is placed, in the order of what weighs more: one with any atom of a chain is a chain.
const SOLVENT = 0, BOUND = 1, CHAIN = 2;
const KINDS: Readonly<Record<string, number>> = { water: SOLVENT, lipid: SOLVENT, protein: CHAIN, nucleic: CHAIN };

/** The molecules of a scene: what its bonds and its coordination join, in the order of their first atoms. */
export function moleculesOf(scene: Scene): Molecules {
  const { elements, categories, atomNames, header } = scene, n = elements.length;
  // Each atom's parent is an atom before it, or itself: the first atom of a molecule is its root.
  const parent = new Uint32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (const pairs of [scene.bonds, scene.coordination]) {
    for (let k = 0; pairs && k + 1 < pairs.length; k += 2) {
      const a = root(pairs[k]), b = root(pairs[k + 1]);
      if (a < b) parent[b] = a;
      else parent[a] = b;
    }
  }
  const of = new Uint32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const r = root(i);
    of[i] = r === i ? count++ : of[r];
  }
  const kindOf = header.categories.map((name) => KINDS[name] ?? BOUND);
  const kinds = new Uint8Array(count), starts = new Uint32Array(count + 1), atoms = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    kinds[of[i]] = Math.max(kinds[of[i]], kindOf[categories[i]] ?? BOUND);
    starts[of[i] + 1]++;
  }
  for (let m = 0; m < count; m++) starts[m + 1] += starts[m];
  const next = starts.slice(0, count);
  for (let i = 0; i < n; i++) atoms[next[of[i]]++] = i;

  const water = header.categories.indexOf("water");
  const ca = header.names.atoms.indexOf("CA"), p = header.names.atoms.indexOf("P");
  const along = (i: number) => (atomNames[i] === ca && elements[i] === 6) || (atomNames[i] === p && elements[i] === 15);
  const guides = new Uint32Array(n), guideStarts = new Uint32Array(count + 1);
  let g = 0;
  /** The molecule's atoms that are such are its guides: whether there are any. */
  const guided = (m: number, such: (i: number) => boolean): boolean => {
    for (let k = starts[m]; k < starts[m + 1]; k++) if (such(atoms[k])) guides[g++] = atoms[k];
    return g > guideStarts[m];
  };
  for (let m = 0; m < count; m++) {
    if (!(kinds[m] === CHAIN && guided(m, along))
      && !(kinds[m] === SOLVENT && categories[atoms[starts[m]]] === water && guided(m, (i) => elements[i] === 8))
      && !guided(m, (i) => elements[i] > 1)) guided(m, () => true);
    guideStarts[m + 1] = g;
  }

  const size = (m: number) => starts[m + 1] - starts[m];
  const those = (kind: number) => Array.from(kinds.keys()).filter((m) => kinds[m] === kind);
  const chains = those(CHAIN).sort((a, b) => size(b) - size(a)), bound = those(BOUND).sort((a, b) => size(b) - size(a));
  if (!chains.length) chains.push(...bound.splice(0, 1));
  return { count, atoms, starts, guides: guides.slice(0, g), guideStarts, chains, bound, solvent: those(SOLVENT) };
}

const dot = (p: Point, q: Point): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p: Point, q: Point): Point =>
  [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
/** p less k times q. */
const less = (p: Point, q: Point, k: number): Point => [p[0] - k * q[0], p[1] - k * q[1], p[2] - k * q[2]];

/** What a cell repeats by. */
interface Lattice {
  /** The shortest edges that make the same lattice, x, y, z of each. */
  readonly edges: readonly number[];
  /** What a point is multiplied by to give how many of each edge it is at. */
  readonly inverse: readonly number[];
  /** How far apart the cell's faces are, across each edge. */
  readonly widths: Point;
  /** The 13 images around that come first of each opposite two: x, y, z, and half the square of their length. */
  readonly around: Float64Array;
  /** The middle of the cell given, from the origin. */
  readonly middle: Point;
}

/** The shortest edges making the same lattice: each less the nearest point of the lattice of those shorter than it, until
 * none gets shorter. Every image that can be the nearest is then one edge away at most along each. */
function shortest(edges: readonly Point[]): Point[] {
  const v = [...edges], shorter = (p: Point, q: Point) => dot(p, p) < dot(q, q) * (1 - 1e-9);
  for (let round = 0; round < 100; round++) {
    v.sort((p, q) => dot(p, p) - dot(q, q));
    const [a, b, c] = v, aa = dot(a, a), ab = dot(a, b), bb = dot(b, b), ac = dot(a, c), bc = dot(b, c);
    const side = less(b, a, Math.round(ab / aa));
    if (shorter(side, b)) {
      v[1] = side;
      continue;
    }
    const det = aa * bb - ab * ab;
    const i = Math.round((ac * bb - bc * ab) / det), j = Math.round((bc * aa - ac * ab) / det);
    let best = c;
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        const other = less(less(c, a, i + di), b, j + dj);
        if (shorter(other, best)) best = other;
      }
    }
    if (best === c) break;
    v[2] = best;
  }
  return v;
}

/** The lattice of a cell; null when it is none, or a flat one. */
function latticeOf(cell: Cell | null): Lattice | null {
  if (!isCell(cell)) return null;
  const given = cellVectors(cell);
  if (!(Math.abs(dot(given[0], cross(given[1], given[2]))) > 1e-6 * cell[0] * cell[1] * cell[2])) return null;
  const [a, b, c] = shortest(given), volume = dot(a, cross(b, c));
  const inverse = [cross(b, c), cross(c, a), cross(a, b)].map((q): Point => [q[0] / volume, q[1] / volume, q[2] / volume]);
  const around: number[] = [];
  for (let k = 14; k < 27; k++) { // 13 is the cell itself, and those before it are opposite to these
    const q = less(less(less([0, 0, 0], a, 1 - Math.floor(k / 9)), b, 1 - Math.floor(k / 3) % 3), c, 1 - k % 3);
    around.push(...q, dot(q, q) / 2);
  }
  return { edges: [...a, ...b, ...c], inverse: inverse.flat(), around: Float64Array.from(around),
    widths: inverse.map((q) => 1 / Math.sqrt(dot(q, q))) as Point,
    middle: [0, 1, 2].map((d) => (given[0][d] + given[1][d] + given[2][d]) / 2) as Point };
}

/** Whether a cell has images: six finite numbers that make a cell with a volume. */
export function isPeriodic(cell: Cell | null): cell is Cell {
  return latticeOf(cell) !== null;
}

const STAY: Point = [0, 0, 0];

/** What moves a point to its image nearest to another: nothing when no image is nearer than it is. */
function toNearest({ edges: e, inverse: r, around }: Lattice, at: Point, to: Point): Point {
  const sx = at[0] - to[0], sy = at[1] - to[1], sz = at[2] - to[2];
  const i = Math.round(sx * r[0] + sy * r[1] + sz * r[2]);
  const j = Math.round(sx * r[3] + sy * r[4] + sz * r[5]);
  const k = Math.round(sx * r[6] + sy * r[7] + sz * r[8]);
  let x = sx - i * e[0] - j * e[3] - k * e[6], y = sy - i * e[1] - j * e[4] - k * e[7], z = sz - i * e[2] - j * e[5] - k * e[8];
  // Rounding leaves it near: from there to a nearer image around it, until there is none.
  for (let nearer = true; nearer;) {
    nearer = false;
    for (let q = 0; q < around.length; q += 4) {
      const p = x * around[q] + y * around[q + 1] + z * around[q + 2];
      if (!(Math.abs(p) > around[q + 3] * (1 + 1e-9))) continue;
      const s = Math.sign(p);
      x -= s * around[q];
      y -= s * around[q + 1];
      z -= s * around[q + 2];
      nearer = true;
    }
  }
  return sx * sx + sy * sy + sz * sz > x * x + y * y + z * z + 1e-6 ? [x - sx, y - sy, z - sz] : STAY;
}

// An image as one number, exact while it is within 65536 cells of the origin.
const HALF = 2 ** 16, SPAN = 2 ** 17;

/** The guide atoms placed, in a grid over the cell: each brought into it, with the image it was brought from. */
class Placed {
  readonly #lattice: Lattice;
  readonly #parts: Point;
  readonly #reach: Point;
  /** Each part's last atom, and each atom's one before it in its part; -1 for none. */
  readonly #last: Int32Array;
  readonly #before: number[] = [];
  readonly #at: number[] = [];
  readonly #images: number[] = [];
  /** The point brought into the cell last: where it is there, the part it is in, the image it came from. */
  readonly #point: Point = [0, 0, 0];
  readonly #part: Point = [0, 0, 0];
  readonly #image: Point = [0, 0, 0];

  constructor(lattice: Lattice) {
    this.#lattice = lattice;
    const parts = lattice.widths.map((w) => Math.max(1, Math.min(MOST_PARTS, Math.floor(w / TOUCH)))) as Point;
    this.#parts = parts;
    this.#reach = lattice.widths.map((w, d) => Math.ceil(TOUCH * parts[d] / w)) as Point;
    this.#last = new Int32Array(parts[0] * parts[1] * parts[2]).fill(-1);
  }

  #bring(x: number, y: number, z: number): void {
    const { edges: e, inverse: r } = this.#lattice;
    this.#point[0] = x;
    this.#point[1] = y;
    this.#point[2] = z;
    for (let d = 0; d < 3; d++) {
      const f = x * r[3 * d] + y * r[3 * d + 1] + z * r[3 * d + 2], image = Math.floor(f);
      this.#image[d] = image;
      this.#part[d] = Math.min(this.#parts[d] - 1, Math.floor((f - image) * this.#parts[d]));
      for (let k = 0; k < 3; k++) this.#point[k] -= image * e[3 * d + k];
    }
  }

  add(x: number, y: number, z: number): void {
    this.#bring(x, y, z);
    const [, ny, nz] = this.#parts, part = (this.#part[0] * ny + this.#part[1]) * nz + this.#part[2];
    this.#at.push(...this.#point);
    this.#images.push(...this.#image);
    this.#before.push(this.#last[part]);
    this.#last[part] = this.#before.length - 1;
  }

  /** What moves these atoms to the image where they touch those placed, by most votes; null when they touch none. */
  touched(positions: Float32Array, guides: Uint32Array): Point | null {
    const { edges: e } = this.#lattice, [nx, ny, nz] = this.#parts, [rx, ry, rz] = this.#reach;
    const last = this.#last, before = this.#before, at = this.#at, images = this.#images;
    const votes = new Map<number, number>();
    let image = -1, sum = 0; // the image voted for last, its votes put away as another is
    for (const guide of guides) {
      this.#bring(positions[3 * guide], positions[3 * guide + 1], positions[3 * guide + 2]);
      const [gx, gy, gz] = this.#point, [px, py, pz] = this.#part, [ux, uy, uz] = this.#image;
      for (let i = px - rx; i <= px + rx; i++) {
        const a = Math.floor(i / nx);
        for (let j = py - ry; j <= py + ry; j++) {
          const b = Math.floor(j / ny);
          for (let k = pz - rz; k <= pz + rz; k++) {
            const c = Math.floor(k / nz);
            let q = last[((i - a * nx) * ny + j - b * ny) * nz + k - c * nz];
            if (!(q >= 0)) continue;
            // The atoms of that part, in the image a, b, c of the cell.
            const x = gx - a * e[0] - b * e[3] - c * e[6], y = gy - a * e[1] - b * e[4] - c * e[7];
            const z = gz - a * e[2] - b * e[5] - c * e[8];
            for (; q >= 0; q = before[q]) {
              const dx = x - at[3 * q], dy = y - at[3 * q + 1], dz = z - at[3 * q + 2];
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 >= TOUCH * TOUCH) continue;
              const to = ((images[3 * q] - ux - a + HALF) * SPAN + images[3 * q + 1] - uy - b + HALF) * SPAN
                + images[3 * q + 2] - uz - c + HALF;
              if (to !== image) {
                if (image >= 0) votes.set(image, sum);
                image = to;
                sum = votes.get(to) ?? 0;
              }
              sum += 1 / (1 + d2);
            }
          }
        }
      }
    }
    if (image < 0) return null;
    votes.set(image, sum);
    let most = 0;
    for (const [to, sum] of votes) {
      if (sum > most) {
        most = sum;
        image = to;
      }
    }
    const i = Math.floor(image / SPAN / SPAN) - HALF, j = Math.floor(image / SPAN) % SPAN - HALF, k = image % SPAN - HALF;
    return [i * e[0] + j * e[3] + k * e[6], i * e[1] + j * e[4] + k * e[7], i * e[2] + j * e[5] + k * e[8]];
  }
}

/** The middle of molecule m's guide atoms. */
function middleOf(positions: Float32Array, { guides, guideStarts }: Molecules, m: number): Point {
  let x = 0, y = 0, z = 0;
  for (let k = guideStarts[m]; k < guideStarts[m + 1]; k++) {
    x += positions[3 * guides[k]];
    y += positions[3 * guides[k] + 1];
    z += positions[3 * guides[k] + 2];
  }
  const n = guideStarts[m + 1] - guideStarts[m];
  return [x / n, y / n, z / n];
}

/** Where the largest chain is in a frame, for the others to keep it there (`wrapped`'s home); null without chains. */
export function homeOf(positions: Float32Array, molecules: Molecules): Point | null {
  return molecules.chains.length ? middleOf(positions, molecules, molecules.chains[0]) : null;
}

/** A frame with its molecules in one cell, as new positions, and what the cell is around; null without a cell. A molecule
 * that does not move keeps its very numbers. */
export function wrapped(positions: Float32Array, cell: Cell | null, molecules: Molecules, home: Point | null): Wrapped | null {
  const lattice = latticeOf(cell);
  if (!lattice) return null;
  const { atoms, starts, guides, guideStarts, chains, bound, solvent } = molecules;
  const out = positions.slice(), placed = new Placed(lattice);
  const guidesOf = (m: number) => guides.subarray(guideStarts[m], guideStarts[m + 1]);
  const move = (m: number, [x, y, z]: Point) => {
    if (x === 0 && y === 0 && z === 0) return;
    for (let k = starts[m]; k < starts[m + 1]; k++) {
      const i = 3 * atoms[k];
      out[i] = positions[i] + x;
      out[i + 1] = positions[i + 1] + y;
      out[i + 2] = positions[i + 2] + z;
    }
  };
  const place = (m: number, by: Point) => {
    move(m, by);
    for (const i of guidesOf(m)) placed.add(out[3 * i], out[3 * i + 1], out[3 * i + 2]);
  };

  let centre = lattice.middle, count = 0; // the middle of the guide atoms of the chains placed, and how many they are
  chains.forEach((m, k) => {
    const middle = middleOf(positions, molecules, m), n = guideStarts[m + 1] - guideStarts[m];
    const by = k === 0 ? (home ? toNearest(lattice, middle, home) : STAY)
      : placed.touched(positions, guidesOf(m)) ?? toNearest(lattice, middle, centre);
    place(m, by);
    const before = centre;
    centre = [0, 1, 2].map((d) => (before[d] * count + (middle[d] + by[d]) * n) / (count + n)) as Point;
    count += n;
  });
  const nearest = (m: number) => toNearest(lattice, middleOf(positions, molecules, m), centre);
  for (const m of bound) place(m, placed.touched(positions, guidesOf(m)) ?? nearest(m));
  for (const m of solvent) move(m, nearest(m));
  return { positions: out, centre };
}
