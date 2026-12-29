// How much of a selection a picture shows, and what covers it, on the CPU, from what the renderer was given: rays through
// the points of a grid laid over what the selection shows alone (its atoms, its halves of the sticks, its ribbon) meet the
// same spheres, cylinders and triangles as gpu/shaders draw, cut by the same planes. Each point is then out of the picture,
// covered by what is nearest the eye, or seen. The points are laid only in the cells where the selection may be, however far
// apart its atoms are, all as close as each other: about the picture's pixels, or fewer for what is large (MOST), more for
// what is small (LEAST). When none of them is in the picture, what is there of each shape is looked for on points of its own.
// Pure: no DOM, no GPU, no session.
import { pairKey } from "./bond_edits.ts";
import type { Camera } from "./camera.ts";
import type { CartoonMesh } from "./cartoon.ts";
import { quatMatrix } from "./math.ts";

type Mesh = Pick<CartoonMesh, "positions" | "residues" | "indices" | "opacities">;

/** What is drawn, as the renderer has it. */
export interface Drawn {
  /** Per atom: x, y, z, radius (0 when hidden). */
  readonly atoms: ArrayLike<number>;
  /** Per atom: the radius of its sticks, 0 without. */
  readonly sticks: ArrayLike<number>;
  /** Per atom, 1 opaque; null when all are. */
  readonly opacities: ArrayLike<number> | null;
  readonly residueIndex: ArrayLike<number>;
  /** Pairs of atoms, flat: the whole sticks, the dashed ones, and those of both put by hand, drawn however long. */
  readonly bonds: ArrayLike<number>;
  readonly partial?: ArrayLike<number>;
  readonly asked?: ArrayLike<number>;
  readonly ribbon: Mesh | null;
  readonly surface: Mesh | null;
}

/** What is of the selection, not 0 each: its atoms, and the residues whose ribbon is its own. */
export interface Own {
  readonly atoms: ArrayLike<number>;
  readonly ribbons: ArrayLike<number>;
}

/** What covers when it is no residue. */
export const SURFACE = -1;

/** What a picture shows of a selection: shares of all it shows alone, 0 to 1. */
export interface Covered {
  /** The size of what it shows alone, in the picture's pixels. */
  readonly width: number;
  readonly height: number;
  readonly seen: number;
  readonly out: number;
  /** What covers the rest, a residue or SURFACE, the most first. */
  readonly by: readonly { readonly what: number; readonly share: number }[];
  /** Of what is seen, that behind something translucent, and the most opaque of it (0 without). */
  readonly through: number;
  readonly glass: number;
  /** The most opaque of the selection itself. */
  readonly opacity: number;
}

/** The points laid, about: the least and the most; with fewer than ENOUGH of them on the selection, they are laid closer. */
const LEAST = 128 ** 2, MOST = 512 ** 2, ENOUGH = 64 ** 2;
/** The cells along the longer side of what is looked at, twice as many while fewer than FEW are kept, or fewer than MANY and
 * far larger than what is in them, up to FINEST. */
const CELLS = 64, FEW = 1024, MANY = 16384, FINEST = 2048;
/** As cylinders.wgsl: the longest stick drawn unless put by hand (Å); a dashed one's dashes, their gaps, those of a half. */
const LONGEST = 6, DASH = 0.15, GAP = 0.12, DASHES = 7;
/** How far behind the front plane the cut faces are put (Å), so that they are told apart as the renderer does: the opaque
 * one the point lies deepest in first, the translucent ones after them. */
const CAP = 1e-6;

/** What the shapes drawn are given to, in the camera's axes: x right, y down, w away from the eye. */
interface Shapes {
  ball(x: number, y: number, w: number, r: number, atom: number): void;
  /** A stick from a to b, its first half atom i's and its second j's; `closed`, a dash, whose ends are drawn. */
  rod(ax: number, ay: number, aw: number, bx: number, by: number, bw: number, r: number, i: number, j: number,
    closed: boolean): void;
  /** A triangle of a mesh, its vertices a, b and c at `places`. */
  sheet(mesh: Mesh, places: Float64Array, a: number, b: number, c: number, what: number): void;
}

/** The points looked at: from `left` and `top`, `step` apart, in the picture's pixels, in the cells kept alone. */
interface Grid {
  readonly left: number;
  readonly top: number;
  readonly step: number;
  /** The cells in a row and in a column of them, and the points along a cell's side. */
  readonly across: number;
  readonly down: number;
  readonly fine: number;
  /** The cells kept, each by its place row after row; and by its place, which of those each cell is, -1 for one left out.
   * The points of each cell kept follow those of the one before, row after row. */
  readonly kept: readonly number[];
  readonly which: Int32Array;
}

/** A part of the picture's plane, in pixels. */
type Box = readonly [left: number, right: number, top: number, bottom: number];
type Draw = (to: Shapes) => void;

/** The selection alone on a grid: how near it is at each point, Infinity where it is not, and at how many it is. */
interface Laid {
  readonly grid: Grid;
  readonly mine: Float64Array;
  readonly points: number;
}

/** What a grid has of the selection, in square pixels: all of it, and as in Covered; `glass` is an opacity. */
interface Tally {
  readonly all: number;
  readonly out: number;
  readonly seen: number;
  readonly through: number;
  readonly glass: number;
  readonly by: ReadonlyMap<number, number>;
}

type Eye = Pick<Camera, "target" | "rotation" | "distance" | "fovY" | "front" | "clip">;
/** The depths of the near plane, the front one when it cuts, and of the far one. */
type Planes = readonly [near: number, far: number];

/** Points (the first three of each `stride` numbers) in the camera's axes. */
function placed(points: ArrayLike<number>, stride: number, { target: t, rotation, distance }: Eye): Float64Array {
  const r = quatMatrix(rotation), n = Math.floor(points.length / stride), out = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = points[i * stride] - t[0], y = points[i * stride + 1] - t[1], z = points[i * stride + 2] - t[2];
    out[i * 3] = r[0] * x + r[4] * y + r[8] * z;
    out[i * 3 + 1] = -(r[1] * x + r[5] * y + r[9] * z);
    out[i * 3 + 2] = distance - (r[2] * x + r[6] * y + r[10] * z);
  }
  return out;
}

/** Give `to` what is drawn of the selection (`mine`) or of the rest; a stick with a half of it, whole. Without the front plane
 * nothing is cut open: as the shaders have it, a ball whose centre is before the near plane is not drawn, nor a stick with an
 * end there; nor has a ball a front to be seen that is all before it. */
function walk(drawn: Drawn, eye: Eye, own: Own, near: number): (mine: boolean, to: Shapes) => void {
  const cut = eye.front !== null;
  const fronts = (x: number, y: number, w: number, r: number): boolean => {
    if (cut || w - r >= near) return true;
    const dd = x * x + y * y + w * w, root = Math.sqrt(Math.max(dd - r * r, 0));
    return w >= near && root * (w * root + r * Math.hypot(x, y)) >= near * dd;
  };
  const { atoms, sticks, ribbon, surface } = drawn, at = placed(atoms, 4, eye), n = at.length / 3;
  const ribbonAt = ribbon && placed(ribbon.positions, 3, eye), surfaceAt = surface && placed(surface.positions, 3, eye);
  const byHand = new Set<string>();
  for (let k = 0; drawn.asked && k < drawn.asked.length; k += 2) byHand.add(pairKey(drawn.asked[k], drawn.asked[k + 1]));
  const sheets = (mesh: Mesh, places: Float64Array, to: Shapes, what: (residue: number) => number | null) => {
    const { indices, residues } = mesh;
    for (let k = 0; k + 2 < indices.length; k += 3) {
      const is = what(residues[indices[k]]);
      if (is !== null) to.sheet(mesh, places, indices[k], indices[k + 1], indices[k + 2], is);
    }
  };
  return (mine, to) => {
    const wanted = (i: number) => (own.atoms[i] ? mine : !mine);
    for (let i = 0; i < n; i++) {
      const x = at[i * 3], y = at[i * 3 + 1], w = at[i * 3 + 2], r = atoms[i * 4 + 3];
      if (r > 0 && wanted(i) && Number.isFinite(x + y + w) && fronts(x, y, w, r)) to.ball(x, y, w, r, i);
    }
    const rod: Shapes["rod"] = (ax, ay, aw, bx, by, bw, ...rest) => {
      if (cut || Math.min(aw, bw) >= near) to.rod(ax, ay, aw, bx, by, bw, ...rest);
    };
    const rods = (pairs: ArrayLike<number>, dashed: boolean) => {
      for (let k = 0; k + 1 < pairs.length; k += 2) {
        const i = pairs[k], j = pairs[k + 1], r = Math.min(sticks[i], sticks[j]);
        if (!(r > 0 && atoms[i * 4 + 3] > 0 && atoms[j * 4 + 3] > 0) || !(wanted(i) || wanted(j))) continue;
        const ax = at[i * 3], ay = at[i * 3 + 1], aw = at[i * 3 + 2], bx = at[j * 3], by = at[j * 3 + 1], bw = at[j * 3 + 2];
        const length = Math.hypot(bx - ax, by - ay, bw - aw);
        if (!(length >= 1e-4) || (length > LONGEST && !byHand.has(pairKey(i, j)))) continue;
        if (!dashed) {
          rod(ax, ay, aw, bx, by, bw, r, i, j, false);
          continue;
        }
        // From the middle to each atom, stretched to reach it when they end short of it.
        const reach = length / 2, stretch = Math.max(1, reach / (DASHES * (DASH + GAP) - GAP / 2));
        for (const [atom, side] of [[i, -1], [j, 1]]) {
          if (!wanted(atom)) continue;
          for (let dash = 0; dash < DASHES; dash++) {
            const start = (GAP / 2 + dash * (DASH + GAP)) * stretch, end = Math.min(start + DASH * stretch, reach);
            if (start >= end) break;
            const f = 0.5 + side * start / length, g = 0.5 + side * end / length;
            rod(ax + (bx - ax) * f, ay + (by - ay) * f, aw + (bw - aw) * f,
              ax + (bx - ax) * g, ay + (by - ay) * g, aw + (bw - aw) * g, r, atom, atom, true);
          }
        }
      }
    };
    rods(drawn.bonds, false);
    if (drawn.partial) rods(drawn.partial, true);
    if (ribbon && ribbonAt) sheets(ribbon, ribbonAt, to, (r) => ((own.ribbons[r] ? mine : !mine) ? r : null));
    if (surface && surfaceAt && !mine) sheets(surface, surfaceAt, to, () => SURFACE);
  };
}

/** Where the part of a shape between the planes, `near` and `far` from the eye, is seen, as slopes from the eye's axis: the least
 * and the most across, then down. Each shape answers whether any of it is there. */
class Span {
  readonly at = new Float64Array(4);
  private readonly near: number;
  private readonly far: number;

  constructor([near, far]: Planes) {
    this.near = near;
    this.far = far;
  }

  private clear(): void {
    this.at[0] = this.at[2] = Infinity;
    this.at[1] = this.at[3] = -Infinity;
  }

  private add(k: number, low: number, high: number): void {
    if (low < this.at[k]) this.at[k] = low;
    if (high > this.at[k + 1]) this.at[k + 1] = high;
  }

  /** The most a ball goes to a `side`, 1 or -1: where the line from the eye touches it, or on the plane before or past that. */
  private edge(x: number, w: number, r: number, side: number): number {
    const dd = x * x + w * w, root = Math.sqrt(Math.max(dd - r * r, 0)), touch = root > 0 ? root * (w * root - side * x * r) / dd : 0;
    const depth = Math.min(Math.max(touch, this.near, w - r), this.far, w + r);
    return (x + side * Math.sqrt(Math.max(r * r - (depth - w) ** 2, 0))) / depth;
  }

  private grow(x: number, y: number, w: number, r: number): void {
    this.add(0, this.edge(x, w, r, -1), this.edge(x, w, r, 1));
    this.add(2, this.edge(y, w, r, -1), this.edge(y, w, r, 1));
  }

  ball(x: number, y: number, w: number, r: number): boolean {
    if (w + r <= this.near || w - r >= this.far) return false;
    this.clear();
    this.grow(x, y, w, r);
    return true;
  }

  rod(ax: number, ay: number, aw: number, bx: number, by: number, bw: number, r: number): boolean {
    // How far its round is before and past its axis.
    const { near, far } = this, wide = Math.hypot(bx - ax, by - ay), s = r * wide / Math.hypot(wide, bw - aw);
    const first = Math.min(aw, bw), last = Math.max(aw, bw);
    if (last + s <= near || first - s >= far) return false;
    this.clear();
    if (first - r >= near && last + r <= far) {
      this.grow(ax, ay, aw, r);
      this.grow(bx, by, bw, r);
      return true;
    }
    // The part of its axis whose round is between the planes, and the box of that.
    const t = (near - s - aw) / (bw - aw), u = (far + s - aw) / (bw - aw), f = Math.max(0, Math.min(t, u)), g = Math.min(1, Math.max(t, u));
    const low = Math.max(near, Math.min(aw + (bw - aw) * f, aw + (bw - aw) * g) - s);
    const high = Math.min(far, Math.max(aw + (bw - aw) * f, aw + (bw - aw) * g) + s);
    const box = (k: number, p: number, q: number) => {
      const from = Math.min(p, q) - r, to = Math.max(p, q) + r;
      this.add(k, from / (from < 0 ? low : high), to / (to > 0 ? low : high));
    };
    box(0, ax + (bx - ax) * f, ax + (bx - ax) * g);
    box(2, ay + (by - ay) * f, ay + (by - ay) * g);
    return true;
  }

  /** A triangle, its vertices at `a`, `b` and `c` of `p`. */
  sheet(p: Float64Array, a: number, b: number, c: number): boolean {
    this.clear();
    this.side(p, a, b);
    this.side(p, b, c);
    this.side(p, c, a);
    return this.at[0] <= this.at[1];
  }

  /** A side of a triangle: its first end, and where it goes through each plane. */
  private side(p: Float64Array, i: number, j: number): void {
    const { near, far } = this, w = p[i + 2], v = p[j + 2];
    if (w >= near && w <= far) this.point(p[i] / w, p[i + 1] / w);
    if (w < near !== v < near) this.through(p, i, j, near);
    if (w > far !== v > far) this.through(p, i, j, far);
  }

  private through(p: Float64Array, i: number, j: number, depth: number): void {
    const f = (depth - p[i + 2]) / (p[j + 2] - p[i + 2]);
    this.point((p[i] + (p[j] - p[i]) * f) / depth, (p[i + 1] + (p[j + 1] - p[i + 1]) * f) / depth);
  }

  private point(across: number, down: number): void {
    this.add(0, across, across);
    this.add(2, down, down);
  }
}

/** The points of parts of the picture's plane, each four numbers of `boxes`: its left, right, top and bottom, in pixels;
 * `closer` times as many as they are at first. Every part has its cells, whatever the points of another grid met. */
function gridOver(boxes: readonly number[], closer: number): Grid {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, area = 0;
  for (let k = 0; k < boxes.length; k += 4) {
    left = Math.min(left, boxes[k]);
    right = Math.max(right, boxes[k + 1]);
    top = Math.min(top, boxes[k + 2]);
    bottom = Math.max(bottom, boxes[k + 3]);
    area += (boxes[k + 1] - boxes[k]) * (boxes[k + 3] - boxes[k + 2]);
  }
  const side = Math.max(right - left, bottom - top, 1e-3);
  for (let cells = CELLS; ; cells *= 2) {
    const size = side / cells, kept: number[] = [];
    const across = Math.max(1, Math.ceil((right - left) / size)), down = Math.max(1, Math.ceil((bottom - top) / size));
    const which = new Int32Array(across * down).fill(-1);
    for (let k = 0; k < boxes.length; k += 4) {
      const x0 = Math.min(across - 1, Math.floor((boxes[k] - left) / size)), x1 = Math.min(across - 1, Math.floor((boxes[k + 1] - left) / size));
      const y0 = Math.min(down - 1, Math.floor((boxes[k + 2] - top) / size)), y1 = Math.min(down - 1, Math.floor((boxes[k + 3] - top) / size));
      for (let y = y0; y <= y1; y++) {
        for (let cell = y * across + x0; cell <= y * across + x1; cell++) if (which[cell] < 0) which[cell] = kept.push(cell) - 1;
      }
    }
    const inCells = kept.length * size * size;
    if (cells < FINEST && (kept.length < FEW || (kept.length < MANY && inCells > 4 * area))) continue;
    const points = Math.min(Math.max(inCells, LEAST) * closer, MOST), fine = Math.ceil(Math.sqrt(points / kept.length));
    return { left, top, step: size / fine, across, down, fine, kept, which };
  }
}

/** The size in pixels of what has a depth on a grid. A part so small that it may be between two points counts by its box. */
function sizeOf({ left, top, step, across, fine, kept }: Grid, depths: Float64Array, boxes: readonly number[]): [number, number] {
  let c0 = Infinity, c1 = -Infinity, r0 = Infinity, r1 = -Infinity;
  for (let cell = 0, k = 0; cell < kept.length; cell++) {
    const x = kept[cell] % across * fine, y = Math.floor(kept[cell] / across) * fine;
    for (let row = y; row < y + fine; row++) {
      for (let column = x; column < x + fine; column++, k++) {
        if (depths[k] === Infinity) continue;
        if (column < c0) c0 = column;
        if (column > c1) c1 = column;
        if (row < r0) r0 = row;
        if (row > r1) r1 = row;
      }
    }
  }
  let x0 = left + c0 * step, x1 = left + (c1 + 1) * step, y0 = top + r0 * step, y1 = top + (r1 + 1) * step;
  for (let k = 0; k < boxes.length; k += 4) {
    if (Math.min(boxes[k + 1] - boxes[k], boxes[k + 3] - boxes[k + 2]) >= 2 * step) continue;
    x0 = Math.min(x0, boxes[k]);
    x1 = Math.max(x1, boxes[k + 1]);
    y0 = Math.min(y0, boxes[k + 2]);
    y1 = Math.max(y1, boxes[k + 3]);
  }
  return [x1 - x0, y1 - y0];
}

/** What is given each point of a shape, `depth` from the eye along its axis: of a residue or SURFACE, this opaque. */
type Put = (k: number, depth: number, what: number, opacity: number) => void;

/** What meets the rays through the points of the grid: `put` is given what the planes leave of each shape. */
function caster(drawn: Drawn, planes: Planes, cut: boolean, grid: Grid, lens: number, width: number, height: number,
  wanted: (atom: number) => boolean, put: Put): Shapes {
  const { opacities, residueIndex } = drawn, { across, down, fine, kept, which } = grid, span = new Span(planes), box = span.at;
  const [near, far] = planes, pace = grid.step / lens;
  const x0 = (grid.left + grid.step / 2 - width / 2) / lens, y0 = (grid.top + grid.step / 2 - height / 2) / lens;
  let c0 = 0, c1 = 0, r0 = 0, r1 = 0; // the columns and the rows of the span
  const some = (): boolean => {
    c0 = Math.max(0, Math.ceil((box[0] - x0) / pace));
    c1 = Math.min(across * fine - 1, Math.floor((box[1] - x0) / pace));
    r0 = Math.max(0, Math.ceil((box[2] - y0) / pace));
    r1 = Math.min(down * fine - 1, Math.floor((box[3] - y0) / pace));
    return c0 <= c1 && r0 <= r1;
  };
  /** Each point of the span in a cell kept, and its ray, of slopes `dx` and `dy`. */
  const each = (meet: (k: number, dx: number, dy: number) => void) => {
    const a0 = Math.floor(c0 / fine), a1 = Math.floor(c1 / fine), b0 = Math.floor(r0 / fine), b1 = Math.floor(r1 / fine);
    const within = (cell: number, a: number, b: number) => {
      const x = a * fine, y = b * fine, from = Math.max(c0, x), to = Math.min(c1, x + fine - 1), last = Math.min(r1, y + fine - 1);
      for (let row = Math.max(r0, y); row <= last; row++) {
        const dy = y0 + row * pace, first = (cell * fine + row - y) * fine - x;
        for (let column = from; column <= to; column++) meet(first + column, x0 + column * pace, dy);
      }
    };
    if ((a1 - a0 + 1) * (b1 - b0 + 1) > kept.length) { // a span over more cells than there are kept: those, one by one
      for (let cell = 0; cell < kept.length; cell++) {
        const a = kept[cell] % across, b = Math.floor(kept[cell] / across);
        if (a >= a0 && a <= a1 && b >= b0 && b <= b1) within(cell, a, b);
      }
      return;
    }
    for (let b = b0; b <= b1; b++) {
      for (let a = a0; a <= a1; a++) if (which[b * across + a] >= 0) within(which[b * across + a], a, b);
    }
  };
  const emit: Put = (k, depth, what, opacity) => {
    if (depth >= near && depth <= far) put(k, depth, what, opacity);
  };
  const opacityOf = (atom: number): number => (opacities ? opacities[atom] : 1);
  /** The depth of a cut face at a point, `power` its distance to the centre (a stick's: its axis) squared less the radius's. */
  const cap = (power: number, opacity: number): number => near + (opacity < 1 ? 2 * CAP : CAP / (1 - Math.min(power, 0)));
  return {
    ball: (x, y, w, r, atom) => {
      if (!span.ball(x, y, w, r) || !some()) return;
      const what = residueIndex[atom], opacity = opacityOf(atom), power = x * x + y * y + w * w - r * r;
      each((k, dx, dy) => {
        const dd = dx * dx + dy * dy + 1, along = dx * x + dy * y + w, h = along * along - dd * power;
        if (h < 0) return;
        const root = Math.sqrt(h), front = (along - root) / dd;
        // Its front before the plane and its back beyond it: cut open there.
        const open = cut && front < near && (along + root) / dd > near;
        emit(k, open ? cap(near * near * dd - 2 * near * along + power, opacity) : front, what, opacity);
      });
    },
    rod: (ax, ay, aw, bx, by, bw, r, i, j, closed) => {
      if (!span.rod(ax, ay, aw, bx, by, bw, r) || !some()) return;
      const length = Math.hypot(bx - ax, by - ay, bw - aw);
      const ux = (bx - ax) / length, uy = (by - ay) / length, uw = (bw - aw) / length;
      const au = ax * ux + ay * uy + aw * uw, aa = ax * ax + ay * ay + aw * aw, side = aa - au * au - r * r;
      const give = (k: number, along: number, depth: number, power = NaN) => {
        const atom = along < length / 2 ? i : j;
        if (!wanted(atom)) return;
        const opacity = opacityOf(atom);
        emit(k, Number.isNaN(power) ? depth : cap(power, opacity), residueIndex[atom], opacity);
      };
      each((k, dx, dy) => {
        const dd = dx * dx + dy * dy + 1, da = dx * ax + dy * ay + aw, du = dx * ux + dy * uy + uw;
        /** How far from the axis the ray is at this depth, squared, less the radius's. */
        const power = (t: number) => t * t * (dd - du * du) - 2 * t * (da - du * au) + side;
        if (cut) { // where the ray meets the plane inside the stick, the cut face
          const along = near * du - au;
          if (along >= 0 && along <= length && power(near) <= 0) return give(k, along, near, power(near));
        }
        if (closed && Math.abs(du) > 1e-6) { // the end turned to the eye
          const t = ((du > 0 ? 0 : length) + au) / du;
          if (power(t) <= 0) return give(k, 0, t);
        }
        const a = dd - du * du, b = da - du * au, h = b * b - a * side;
        if (h < 0 || a < 1e-9) return;
        const t = (b - Math.sqrt(h)) / a, along = t * du - au;
        if (along >= 0 && along <= length) give(k, along, t);
      });
    },
    sheet: ({ opacities: glass }, p, a, b, c, what) => {
      const i = a * 3, j = b * 3, l = c * 3;
      if (!span.sheet(p, i, j, l) || !some()) return;
      const ax = p[i], ay = p[i + 1], aw = p[i + 2], bx = p[j], by = p[j + 1], bw = p[j + 2], cx = p[l], cy = p[l + 1], cw = p[l + 2];
      // Each side's plane through the eye: a ray is within the three where their products with it are all above 0, each
      // the share of the vertex across over the depth.
      const nx = by * cw - bw * cy, ny = bw * cx - bx * cw, nw = bx * cy - by * cx, volume = ax * nx + ay * ny + aw * nw;
      if (!(Math.abs(volume) > 1e-12)) return;
      const mx = cy * aw - cw * ay, my = cw * ax - cx * aw, mw = cx * ay - cy * ax;
      const ox = ay * bw - aw * by, oy = aw * bx - ax * bw, ow = ax * by - ay * bx;
      // As translucent.wgsl: a surface's opacity runs from vertex to vertex, a ribbon's triangle has its first one's.
      const flat = !glass ? 1 : what === SURFACE ? null : glass[a];
      each((k, dx, dy) => {
        const s = (dx * nx + dy * ny + nw) / volume, t = (dx * mx + dy * my + mw) / volume, u = (dx * ox + dy * oy + ow) / volume;
        const sum = s + t + u;
        if (s < 0 || t < 0 || u < 0 || !(sum > 0)) return;
        const opacity = flat ?? (s * glass![a] + t * glass![b] + u * glass![c]) / sum;
        emit(k, 1 / sum, what, opacity > 1 - 1e-6 ? 1 : opacity);
      });
    },
  };
}

/**
 * What a picture of `width` × `height` pixels, taken by this camera, shows of the selection; null when the planes leave
 * nothing of it, or nothing of it is drawn.
 */
export function covered(drawn: Drawn, own: Own, eye: Eye, width: number, height: number): Covered | null {
  const planes = eye.clip(), cut = eye.front !== null;
  if (!(planes[0] < planes[1])) return null;
  const give = walk(drawn, eye, own, planes[0]), lens = height / 2 / Math.tan(eye.fovY / 2);
  /** Each shape of the selection of which the planes leave something: the box of that, how opaque it is, how to draw it alone. */
  const shapes = (meet: (box: Box, opaque: number, draw: Draw) => void) => {
    const span = new Span(planes), at = span.at, opaque = (atom: number) => (drawn.opacities ? drawn.opacities[atom] : 1);
    const boxed = (): Box => [at[0] * lens + width / 2, at[1] * lens + width / 2, at[2] * lens + height / 2, at[3] * lens + height / 2];
    give(true, {
      ball: (x, y, w, r, atom) => {
        if (span.ball(x, y, w, r)) meet(boxed(), opaque(atom), (to) => to.ball(x, y, w, r, atom));
      },
      rod: (ax, ay, aw, bx, by, bw, r, i, j, closed) => { // its own half alone
        const f = own.atoms[i] ? 0 : 0.5, g = own.atoms[j] ? 1 : 0.5;
        if (!span.rod(ax + (bx - ax) * f, ay + (by - ay) * f, aw + (bw - aw) * f, ax + (bx - ax) * g, ay + (by - ay) * g, aw + (bw - aw) * g, r)) return;
        meet(boxed(), Math.max(f === 0 ? opaque(i) : 0, g === 1 ? opaque(j) : 0), (to) => to.rod(ax, ay, aw, bx, by, bw, r, i, j, closed));
      },
      sheet: (mesh, p, a, b, c, what) => {
        if (span.sheet(p, a * 3, b * 3, c * 3)) meet(boxed(), mesh.opacities ? mesh.opacities[a] : 1, (to) => to.sheet(mesh, p, a, b, c, what));
      },
    });
  };
  /** The selection alone, or a shape of it, on the points of a grid over these boxes; `enough`, on closer ones while few meet it. */
  const lay = (boxes: readonly number[], closer: number, draw: Draw): Laid => {
    const grid = gridOver(boxes, closer), mine = new Float64Array(grid.kept.length * grid.fine ** 2).fill(Infinity);
    let points = 0;
    draw(caster(drawn, planes, cut, grid, lens, width, height, (i) => !!own.atoms[i], (k, depth) => {
      if (mine[k] === Infinity) points++;
      if (depth < mine[k]) mine[k] = depth;
    }));
    return { grid, mine, points };
  };
  const enough = (boxes: readonly number[]): Laid => {
    for (let closer = 1; ; closer *= 4) {
      const laid = lay(boxes, closer, (to) => give(true, to));
      if (laid.points >= ENOUGH || laid.mine.length >= MOST) return laid;
    }
  };
  const tally = ({ grid, mine }: Laid): Tally => {
    /** Of the rest, the nearest opaque thing at each point, and whose it is; and the most opaque of the translucent ones before
     * the selection. */
    const n = mine.length, rest = new Float64Array(n).fill(Infinity), whose = new Int32Array(n), glass = new Float64Array(n);
    give(false, caster(drawn, planes, cut, grid, lens, width, height, (i) => !own.atoms[i], (k, depth, what, opaque) => {
      if (opaque < 1) {
        if (depth < mine[k] && opaque > glass[k]) glass[k] = opaque;
      } else if (depth < rest[k]) {
        rest[k] = depth;
        whose[k] = what;
      }
    }));
    return count(grid, mine, rest, whose, glass, width, height);
  };
  /** The boxes of what each shape has in the picture, each looked for on points of its own. */
  const within = (): number[] => {
    const found: number[] = [];
    shapes(([x0, x1, y0, y1], _, draw) => {
      const part: Box = [Math.max(x0, 0), Math.min(x1, width), Math.max(y0, 0), Math.min(y1, height)];
      if (!(part[0] < part[1] && part[2] < part[3])) return;
      for (let closer = 1 / 64; ; closer *= 16) {
        const { grid, mine } = lay(part, closer, draw), half = grid.step / 2;
        let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
        eachPoint(grid, mine, (_k, x, y) => {
          if (x < 0 || x >= width || y < 0 || y >= height) return;
          left = Math.min(left, x - half);
          right = Math.max(right, x + half);
          top = Math.min(top, y - half);
          bottom = Math.max(bottom, y + half);
        });
        if (left < right) found.push(Math.max(left, 0), Math.min(right, width), Math.max(top, 0), Math.min(bottom, height));
        if (left < right || mine.length >= MOST) return;
      }
    });
    return found;
  };
  const boxes: number[] = [];
  let opacity = 0;
  shapes((box, opaque) => {
    boxes.push(box[0], box[1], box[2], box[3]);
    opacity = Math.max(opacity, opaque);
  });
  if (boxes.length === 0) return null;
  const laid = enough(boxes);
  if (laid.points === 0) return null;
  const size = sizeOf(laid.grid, laid.mine, boxes);
  let got = tally(laid), all = got.all, out = got.out;
  if (out === all) {
    // No point of it is in the picture: what is large beyond the sides may have spaced them wider than what is small within.
    // That is looked at on points of its own, and counts by its area beside the area out of the picture.
    const parts = within();
    if (parts.length > 0) {
      got = tally(enough(parts));
      all += got.all - got.out;
    }
  }
  return { width: Math.max(1, Math.round(size[0])), height: Math.max(1, Math.round(size[1])), opacity: opacity > 1 - 1e-6 ? 1 : opacity,
    seen: got.seen / all, out: out / all, through: got.through / all, glass: got.glass,
    by: [...got.by].map(([what, area]) => ({ what, share: area / all })).sort((a, b) => b.share - a.share || a.what - b.what) };
}

/** Each point of a grid the selection is at, and where it is in the picture, in pixels. */
function eachPoint({ left, top, step, across, fine, kept }: Grid, mine: Float64Array, meet: (k: number, x: number, y: number) => void): void {
  for (let k = 0; k < mine.length; k++) {
    if (mine[k] === Infinity) continue;
    const cell = kept[Math.floor(k / fine / fine)], row = Math.floor(k / fine) % fine;
    meet(k, left + (cell % across * fine + k % fine + 0.5) * step, top + (Math.floor(cell / across) * fine + row + 0.5) * step);
  }
}

/** The areas of what the points of a grid have of the selection, each point the square about it. */
function count(grid: Grid, own: Float64Array, rest: Float64Array, whose: Int32Array, glass: Float64Array, width: number,
  height: number): Tally {
  const by = new Map<number, number>(), area = grid.step ** 2;
  let all = 0, out = 0, seen = 0, through = 0, most = 0;
  eachPoint(grid, own, (k, x, y) => {
    all++;
    if (x < 0 || x >= width || y < 0 || y >= height) {
      out++;
    } else if (rest[k] < own[k]) {
      by.set(whose[k], (by.get(whose[k]) ?? 0) + area);
    } else {
      seen++;
      if (glass[k] > 0) through++;
      most = Math.max(most, glass[k]);
    }
  });
  return { all: all * area, out: out * area, seen: seen * area, through: through * area, glass: most, by };
}
