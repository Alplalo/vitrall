// Where each label goes among what is drawn: a residue's name about its own drawn atoms, a distance's number on its own
// line or beside it, an angle's about its vertex. Each place tried has a cost, and the least is taken: touching an atom or
// a stick, far from its own, nearer another residue than its own, and for a number nearer another distance's line, or a
// metal's rod, than its own. No box goes over another. What is covered is read from the picture cut in cells, and the
// atoms beside a box are looked up by cells too, so it runs at each frame. layoutLabels (labels.ts) calls it, giving the
// labels in view with their boxes' sizes. A short number (Label.short) is by the longest part of its line that is seen, close
// to it, or is not written. Pure: no DOM.
import type { InteractionSegment, Point } from "./interaction_lines.ts";
import type { Label, PlacedLabel, Projection } from "./labels.ts";
import { longestFree } from "./lines_seen.ts";

/** What a place costs for touching an atom or a stick, and for being all over them, in proportion to how much it is. */
const TOUCH = 3, OVER = 28;
/** For a number nearer another distance's line, or a metal's rod, than its own, and for each height of the text it is so by. */
const ASTRAY = 40, ASTRAYER = 1;
/** For a number nearer its own line, with another through it. */
const CROSSED = 10;
/** For a name nearer another residue's atoms than its own's, and for each height of the text it is so by. */
const STRANGE = 6, STRANGER = 10;
/** For each height of the text by which another residue is nearer than a name's own is plus ROOM of them: the room about it. */
const CLOSE = 2, ROOM = 0.5;
/** For a name over a distance's line, whose dots it hides. */
const HIDES = 2;
/** For each height of the text between a label and its own. */
const FAR = 1.2;
/** For a number beside its line and not on it; and for one on it, or beside, at the end of the line and not in its middle. */
const BESIDE = 1, OFF_MIDDLE = 2;
/** How much better another place is before a label leaves the one it has. */
const KEEP = 2.5;

/** The most atoms drawn, and the most labels in view, that are placed so; past them, the short numbers alone are. */
export const MOST_ATOMS = 20_000, MOST_LABELS = 200;

/** How much of its line stays in sight at each end of a number on it, in Å: two dots. */
const SIGHT = 0.5;
/** Where along its line a number is tried, on it and at its two sides, and how far from its own a label is, in heights of the text. */
const ALONG = [0.5, 0.4, 0.6, 0.28, 0.72], AWAY = [0, 0.5, 1, 1.7, 2.6, 3.6, 5];
/** Of a short number: how many of AWAY it is tried at, what it costs in place of FAR and TOUCH, what is in sight in place of
 * SIGHT; how much of its line is to be seen (Å), and the cost from which its best place is none. */
const SHORT = { rings: 3, far: 3, touch: 1, sight: 0.1, seen: 0.4, most: 12 };
/** How far apart a row of dots is looked at, for what is seen of it, in pixels. */
const STEP = 2;
/** The points of its line a number is tried about, on all of their SIDES: a line seen almost end-on has no sides to speak of. */
const POINTS = [0.5, 0.2, 0.8];
/** The sides of an atom, or a point, a label is tried on: right, left, above, below, and the corners. */
const SIDES = [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]] as const;
/** The most atoms of a residue its name is tried about, evenly among them: all those of an amino acid. */
const ABOUT = 14;
/** The widest a stick is taken to be (Å, its radius): no thicker than its atoms, whose radius a licorice's is. */
const STICK = 0.6;

/** What is drawn, that the labels are placed among. */
export interface DrawnScene {
  /** Four numbers an atom, the fourth its radius (Å), 0 when it is not drawn: another array when any changes. */
  readonly radii: ArrayLike<number> & object;
  /** The pairs drawn as sticks, flat (coordination.ts's sticksOf), and which of them are a metal's rods (glassOf). */
  readonly sticks: ArrayLike<number>;
  readonly glass: ArrayLike<number> | null;
  /** The residue of each atom. */
  readonly residues: ArrayLike<number>;
  /** The lines drawn as dots, whether a number is written on them or not. Those of the numbers to place need not be here. */
  readonly lines?: readonly Pick<InteractionSegment, "a" | "b">[];
  /** The pixels of 1 Å at a depth in front of the eye. */
  perAngstrom(depth: number): number;
  /** False where the near plane is not the front one: an atom whose centre is before it, or a stick or a row of dots with an
   * end there, is then not drawn (gpu/shaders/spheres.wgsl, cylinders.wgsl, dashes.wgsl), and not cut by it. */
  readonly cut?: boolean;
  /** The place each label had when last placed, for it to keep: written again each time. Without it, all start afresh. */
  readonly kept?: Map<string, number>;
}

/** A label to place: its anchor on the picture, the size of its box and of its text, and its gap off an atom (pixels). */
export interface Wanted {
  readonly label: Label;
  /** Whether it is a number, a distance's or an angle's, and not a name. */
  readonly number: boolean;
  /** The atoms of the measure it is of, in its order, an angle's vertex second; not given for the other labels. */
  readonly measured?: readonly number[];
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fontPx: number;
  readonly gap: number;
}

/**
 * The boxes placed, indexed in a grid of square screen cells (`cell` pixels): each box is listed in every cell it
 * covers, so a candidate is checked only against the boxes in the cells it covers.
 */
export class PlacedGrid {
  readonly #cell: number;
  readonly #columns: number;
  readonly #rows: number;
  readonly #cells: (PlacedLabel[] | undefined)[];

  constructor(width: number, height: number, cell: number) {
    this.#cell = cell;
    this.#columns = Math.max(1, Math.ceil(width / cell));
    this.#rows = Math.max(1, Math.ceil(height / cell));
    this.#cells = new Array(this.#columns * this.#rows);
  }

  /** The cell of a coordinate along an axis of n cells, clamped to the grid. */
  #at(v: number, n: number): number {
    const k = Math.floor(v / this.#cell);
    return k < 0 ? 0 : k >= n ? n - 1 : k;
  }

  /** Whether a box overlaps one placed. */
  overlaps(x: number, y: number, w: number, h: number): boolean {
    const c0 = this.#at(x, this.#columns), c1 = this.#at(x + w, this.#columns);
    const r0 = this.#at(y, this.#rows), r1 = this.#at(y + h, this.#rows);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const boxes = this.#cells[r * this.#columns + c];
        if (!boxes) continue;
        for (let k = 0; k < boxes.length; k++) {
          const b = boxes[k];
          if (x < b.x + b.width && b.x < x + w && y < b.y + b.height && b.y < y + h) return true;
        }
      }
    }
    return false;
  }

  /** Place a box. */
  add(box: PlacedLabel): void {
    const c0 = this.#at(box.x, this.#columns), c1 = this.#at(box.x + box.width, this.#columns);
    const r0 = this.#at(box.y, this.#rows), r1 = this.#at(box.y + box.height, this.#rows);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = r * this.#columns + c;
        const boxes = this.#cells[k];
        if (boxes) boxes.push(box);
        else this.#cells[k] = [box];
      }
    }
  }
}

/** The atoms drawn, the sticks between two of them, and where each residue's are, worked out once for what is drawn. */
interface Shown {
  readonly sticks: ArrayLike<number>;
  readonly glass: ArrayLike<number> | null;
  /** The atoms drawn, in order; all below is by their place here. */
  readonly atoms: Uint32Array;
  /** The sticks' two ends each, and 1 for each that is a rod. */
  readonly pairs: Uint32Array;
  readonly rods: Uint8Array;
  /** Each atom's residue, and each residue's atoms. */
  readonly residues: Uint32Array;
  readonly members: ReadonlyMap<number, readonly number[]>;
}
const SHOWN = new WeakMap<object, Shown>();

function shownOf({ radii, sticks, glass, residues }: DrawnScene): Shown {
  const known = SHOWN.get(radii);
  if (known && known.sticks === sticks && known.glass === glass) return known;
  const n = radii.length >> 2, place = new Int32Array(n).fill(-1), atoms: number[] = [], pairs: number[] = [], rods: number[] = [];
  const members = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (!(radii[i * 4 + 3] > 0)) continue;
    const own = members.get(residues[i]);
    if (own) own.push(atoms.length);
    else members.set(residues[i], [atoms.length]);
    place[i] = atoms.length;
    atoms.push(i);
  }
  for (let k = 0; k + 1 < sticks.length; k += 2) {
    const a = place[sticks[k]], b = place[sticks[k + 1]];
    if (!(a >= 0 && b >= 0)) continue;
    pairs.push(a, b);
    rods.push(glass?.[k >> 1] ? 1 : 0);
  }
  const shown = { sticks, glass, atoms: Uint32Array.from(atoms), pairs: Uint32Array.from(pairs), rods: Uint8Array.from(rods),
    residues: Uint32Array.from(atoms, (i) => residues[i]), members };
  SHOWN.set(radii, shown);
  return shown;
}

/** How many atoms are drawn. */
export const atomsDrawn = (drawn: DrawnScene): number => shownOf(drawn).atoms.length;

/** The arrays of the last picture's cells, used again while they are large enough. */
let cellsHeld = new Uint8Array(0), sumsHeld = new Int32Array(0);

/** The picture cut in square cells, those under an atom or a stick marked, and how many there are in any box of them. */
class Cover {
  readonly #size: number;
  readonly #columns: number;
  readonly #rows: number;
  readonly #cells: Uint8Array;
  readonly #sums: Int32Array;

  constructor(width: number, height: number, size: number) {
    this.#size = size;
    this.#columns = Math.max(1, Math.ceil(width / size));
    this.#rows = Math.max(1, Math.ceil(height / size));
    const cells = this.#columns * this.#rows, sums = (this.#columns + 1) * (this.#rows + 1);
    if (cellsHeld.length < cells) cellsHeld = new Uint8Array(cells);
    if (sumsHeld.length < sums) sumsHeld = new Int32Array(sums);
    this.#cells = cellsHeld.fill(0, 0, cells);
    this.#sums = sumsHeld;
  }

  /** Mark row j from x0 to x1 (pixels), by the cells' middles. */
  #row(j: number, x0: number, x1: number): void {
    const from = Math.max(0, Math.ceil(x0 / this.#size - 0.5)), to = Math.min(this.#columns - 1, Math.floor(x1 / this.#size - 0.5));
    const cells = this.#cells, row = j * this.#columns, end = row + to;
    for (let k = row + from; k <= end; k++) cells[k] = 1; // a few cells: quicker than fill
  }

  /** Mark a disc, a little larger than it is: a cell it cuts is under it. */
  disc(x: number, y: number, radius: number): void {
    const s = this.#size, r = radius + 0.4 * s;
    const j1 = Math.min(this.#rows - 1, Math.floor((y + r) / s - 0.5));
    for (let j = Math.max(0, Math.ceil((y - r) / s - 0.5)); j <= j1; j++) {
      const dy = (j + 0.5) * s - y, half = Math.sqrt(Math.max(r * r - dy * dy, 0));
      this.#row(j, x - half, x + half);
    }
  }

  /** Mark the band of that half width from one point to another. */
  band(x0: number, y0: number, x1: number, y1: number, half: number): void {
    const s = this.#size, r = half + 0.4 * s, dx = x1 - x0, dy = y1 - y0, long = Math.sqrt(dx * dx + dy * dy);
    if (long < 1) return;
    const ex = r * Math.abs(dy) / long, ey = r * Math.abs(dx) / long; // how far its corners are from its ends
    const lo = Math.min(x0, x1) - ex, hi = Math.max(x0, x1) + ex;
    const j1 = Math.min(this.#rows - 1, Math.floor((Math.max(y0, y1) + ey) / s - 0.5));
    const level = Math.abs(dy) < 1e-6 * long, slope = level ? 0 : dx / dy, wide = level ? Infinity : r * long / Math.abs(dy);
    for (let j = Math.max(0, Math.ceil((Math.min(y0, y1) - ey) / s - 0.5)); j <= j1; j++) {
      const middle = x0 + ((j + 0.5) * s - y0) * slope;
      this.#row(j, Math.max(lo, middle - wide), Math.min(hi, middle + wide));
    }
  }

  /** Count the cells marked: before `share`, once all are. */
  count(): void {
    const columns = this.#columns, length = columns * this.#rows, across = columns + 1, sums = this.#sums, cells = this.#cells;
    sums.fill(0, 0, across);
    for (let j = 0, k = 0; k < length; j++) {
      let row = 0, at = (j + 1) * across;
      sums[at++] = 0;
      for (let i = 0; i < columns; i++, k++, at++) {
        row += cells[k];
        sums[at] = sums[at - across] + row;
      }
    }
  }

  /** Whether a point of the picture is over what is marked. */
  under(x: number, y: number): boolean {
    const i = Math.min(Math.floor(x / this.#size), this.#columns - 1), j = Math.min(Math.floor(y / this.#size), this.#rows - 1);
    return this.#cells[j * this.#columns + i] === 1;
  }

  /** The share of a box inside the picture that is over what is marked. */
  share(x: number, y: number, w: number, h: number): number {
    const s = this.#size, across = this.#columns + 1;
    const c0 = Math.floor(x / s), c1 = Math.min(Math.ceil((x + w) / s), this.#columns);
    const r0 = Math.floor(y / s) * across, r1 = Math.min(Math.ceil((y + h) / s), this.#rows) * across;
    const sums = this.#sums, under = sums[r1 + c1] - sums[r0 + c1] - sums[r1 + c0] + sums[r0 + c0];
    return under === 0 ? 0 : under * across / ((c1 - c0) * (r1 - r0));
  }
}

/** A line on the picture, a distance's or a rod's, and half its width. */
interface Line {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly half: number;
}

/** From a point to a line, in pixels. */
function away({ x0, y0, x1, y1, half }: Line, x: number, y: number): number {
  const dx = x1 - x0, dy = y1 - y0, long = dx * dx + dy * dy;
  const t = long > 0 ? Math.min(Math.max(((x - x0) * dx + (y - y0) * dy) / long, 0), 1) : 0;
  const ex = x - x0 - t * dx, ey = y - y0 - t * dy;
  return Math.sqrt(ex * ex + ey * ey) - half;
}

/** The piece of a line inside a box, from 0 at its start to 1 at its end; null when none is. */
function inside(x0: number, y0: number, x1: number, y1: number, x: number, y: number, w: number, h: number): [number, number] | null {
  const dx = x1 - x0, dy = y1 - y0;
  let from = 0, to = 1;
  for (let side = 0; side < 2; side++) {
    const d = side ? dy : dx, lo = side ? y - y0 : x - x0, hi = lo + (side ? h : w);
    if (d === 0) {
      if (lo > 0 || hi < 0) return null;
      continue;
    }
    from = Math.max(from, Math.min(lo / d, hi / d));
    to = Math.min(to, Math.max(lo / d, hi / d));
  }
  return from <= to ? [from, to] : null;
}

/** Whether a line goes through a box. */
const through = ({ x0, y0, x1, y1 }: Line, x: number, y: number, w: number, h: number): boolean =>
  inside(x0, y0, x1, y1, x, y, w, h) !== null;

/** What is seen of a row of dots, the pixels of 1 Å there, and its two ends in space, seen or not. */
interface Dots extends Line {
  readonly scale: number;
  readonly a: Point;
  readonly b: Point;
}

/** What is seen of the dots from a to b: between the depths of `clip`, and inside the picture; null when none is, or when an
 * end is before a near plane that does not cut them. */
function dotsSeen(a: Point, b: Point, project: Projection, width: number, height: number, drawn: DrawnScene,
                  clip?: readonly [number, number]): Dots | null {
  const first = project(...a), last = project(...b), deeper = last[2] - first[2];
  const near = Math.max(clip?.[0] ?? 0, 1e-3), far = clip?.[1] ?? Infinity;
  if (drawn.cut === false && Math.min(first[2], last[2]) < near) return null;
  let from = 0, to = 1;
  if (deeper !== 0) { // the depth goes evenly from one end to the other
    const s = (near - first[2]) / deeper, t = (far - first[2]) / deeper;
    from = Math.max(0, Math.min(s, t));
    to = Math.min(1, Math.max(s, t));
  } else if (!(first[2] >= near && first[2] <= far)) return null;
  if (!(from < to)) return null;
  const at = (t: number) => (t === 0 ? first : t === 1 ? last
    : project(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])));
  const p = at(from), q = at(to), piece = inside(p[0], p[1], q[0], q[1], 0, 0, width, height);
  if (!piece) return null;
  const dx = q[0] - p[0], dy = q[1] - p[1];
  return { x0: p[0] + piece[0] * dx, y0: p[1] + piece[0] * dy, x1: p[0] + piece[1] * dx, y1: p[1] + piece[1] * dy, half: 0,
    scale: drawn.perAngstrom((p[2] + q[2]) / 2), a, b };
}

/** The longest part of a row of dots free of the atoms and the sticks; null when none is. */
function freeOf(line: Dots, cover: Cover): Dots | null {
  const { x0, y0 } = line, dx = line.x1 - x0, dy = line.y1 - y0, steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / STEP));
  const part = longestFree(steps, (t) => !cover.under(x0 + t * dx, y0 + t * dy));
  return part && { ...line, x0: x0 + part[0] * dx, y0: y0 + part[0] * dy, x1: x0 + part[1] * dx, y1: y0 + part[1] * dy };
}

/** Whether two points are the same one, but for rounding. */
const samePoint = (a: Point, b: Point): boolean =>
  Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[1] - b[1]) < 1e-3 && Math.abs(a[2] - b[2]) < 1e-3;

/** An atom's place in space. */
const pointAt = (positions: ArrayLike<number>, i: number): Point => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];

/** What is seen of an atom: a disc (pixels), and the pixels of 1 Å there. */
interface Disc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly scale: number;
}

/** Whether a depth is between the planes; with none, before the eye. */
const between = (depth: number, clip?: readonly [number, number]): boolean =>
  (clip ? depth >= clip[0] && depth <= clip[1] : depth > 0);

/** What is seen of an atom of that radius (Å) whose centre, at this depth, is before the front plane or beyond the far one:
 * the disc of its cut by the plane, √(r² − d²) there, d the distance from its centre to the plane; null when it is not cut. */
function cutFace(at: Point, depth: number, radius: number, project: Projection, drawn: DrawnScene,
                 clip?: readonly [number, number]): Disc | null {
  if (!clip) return null;
  const before = depth < clip[0], plane = before ? clip[0] : clip[1], d = plane - depth;
  if (!(Math.abs(d) < radius) || (before && drawn.cut === false)) return null;
  // The cut's middle is straight ahead of the centre, or behind it: the way the depth grows.
  const from = project(0, 0, 0)[2], ahead = (ax: number, ay: number, az: number) => d * (project(ax, ay, az)[2] - from);
  const middle = project(at[0] + ahead(1, 0, 0), at[1] + ahead(0, 1, 0), at[2] + ahead(0, 0, 1)), scale = drawn.perAngstrom(plane);
  return { x: middle[0], y: middle[1], r: Math.sqrt(radius * radius - d * d) * scale, scale };
}

/** The atoms drawn on the picture: each one's place and radius (pixels), a radius below 0 for one out of it, and which are in
 * each square cell of the picture. */
class Atoms {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly r: Float64Array;
  /** The pixels of 1 Å where each is. */
  readonly scale: Float64Array;
  /** 1 for each whose centre is between the planes, in the picture or out of its sides. */
  readonly whole: Uint8Array;
  readonly #cell: number;
  readonly #columns: number;
  readonly #rows: number;
  readonly #starts: Int32Array;
  readonly #listed: Int32Array;
  readonly #residues: Uint32Array;
  /** The largest radius there is. */
  #reach = 0;

  constructor(shown: Shown, drawn: DrawnScene, positions: ArrayLike<number>, project: Projection, width: number, height: number,
              cell: number, clip?: readonly [number, number]) {
    const { atoms } = shown, n = atoms.length;
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.r = new Float64Array(n).fill(-1);
    this.scale = new Float64Array(n);
    this.whole = new Uint8Array(n);
    this.#residues = shown.residues;
    this.#cell = cell;
    this.#columns = Math.max(1, Math.ceil(width / cell));
    this.#rows = Math.max(1, Math.ceil(height / cell));
    const at = new Int32Array(n).fill(-1);
    this.#starts = new Int32Array(this.#columns * this.#rows + 1);
    for (let k = 0; k < n; k++) {
      const i = atoms[k], p = project(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]), radius = drawn.radii[i * 4 + 3];
      let x = p[0], y = p[1], scale = 0, r = 0;
      if (between(p[2], clip)) {
        scale = drawn.perAngstrom(p[2]);
        r = radius * scale;
        this.whole[k] = 1;
      } else {
        const face = cutFace(pointAt(positions, i), p[2], radius, project, drawn, clip);
        if (!face) continue;
        ({ x, y, r, scale } = face);
      }
      this.x[k] = x;
      this.y[k] = y;
      this.scale[k] = scale;
      if (x + r < 0 || y + r < 0 || x - r > width || y - r > height) continue;
      this.r[k] = r;
      this.#reach = Math.max(this.#reach, r);
      at[k] = this.#row(y) * this.#columns + this.#column(x);
      this.#starts[at[k] + 1]++;
    }
    for (let c = 1; c < this.#starts.length; c++) this.#starts[c] += this.#starts[c - 1];
    const next = this.#starts.slice();
    this.#listed = new Int32Array(next[next.length - 1]);
    for (let k = 0; k < n; k++) if (at[k] >= 0) this.#listed[next[at[k]]++] = k;
  }

  #column(x: number): number { return Math.min(Math.max(Math.floor(x / this.#cell), 0), this.#columns - 1); }
  #row(y: number): number { return Math.min(Math.max(Math.floor(y / this.#cell), 0), this.#rows - 1); }

  /** From a box to the nearest atom of another residue than this one, in pixels, 0 over it; Infinity when none is nearer than
   * `within`. The first found that is near `enough` is given, and no nearer one is looked for. */
  beside(x: number, y: number, w: number, h: number, within: number, residue: number, enough: (apart: number) => boolean): number {
    let least = within;
    const reach = within + this.#reach, c0 = this.#column(x - reach), c1 = this.#column(x + w + reach);
    const r1 = this.#row(y + h + reach);
    for (let row = this.#row(y - reach); row <= r1; row++) {
      const to = this.#starts[row * this.#columns + c1 + 1];
      for (let k = this.#starts[row * this.#columns + c0]; k < to; k++) {
        const i = this.#listed[k];
        if (this.#residues[i] === residue) continue;
        const ax = this.x[i], ay = this.y[i], r = least + this.r[i]; // the root only of one that is nearer
        const dx = ax < x ? x - ax : ax > x + w ? ax - x - w : 0, dy = ay < y ? y - ay : ay > y + h ? ay - y - h : 0;
        const apart = dx * dx + dy * dy;
        if (apart >= r * r) continue;
        least = Math.max(Math.sqrt(apart) - this.r[i], 0);
        if (least === 0 || enough(least)) return least;
      }
    }
    return least < within ? least : Infinity;
  }
}

/** Two atoms, whichever is first. */
const pairOf = ([a, b]: readonly [number, number]): string => (a < b ? `${a} ${b}` : `${b} ${a}`);

/** Mark what is seen of the atoms and the sticks, a stick that goes through a plane from there on; the rods, by their two atoms. */
function coverWith(cover: Cover, atoms: Atoms, shown: Shown, positions: ArrayLike<number>, project: Projection, drawn: DrawnScene,
                   clip?: readonly [number, number]): Map<string, Line> {
  for (let k = 0; k < atoms.r.length; k++) if (atoms.r[k] >= 0) cover.disc(atoms.x[k], atoms.y[k], atoms.r[k]);
  /** Where the stick from an atom beyond a plane to `other` comes through it, and the pixels of 1 Å there; null if it does not. */
  const enters = (atom: number, other: number): { x: number; y: number; scale: number } | null => {
    if (!clip) return null;
    const a = pointAt(positions, shown.atoms[atom]), b = pointAt(positions, shown.atoms[other]);
    const from = project(...a)[2], to = project(...b)[2], before = from < clip[0], plane = before ? clip[0] : clip[1];
    if (before ? !(to > plane) || drawn.cut === false : !(to < plane)) return null;
    const t = (plane - from) / (to - from), [x, y] = project(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2]));
    return { x, y, scale: drawn.perAngstrom(plane) };
  };
  const rods = new Map<string, Line>();
  for (let k = 0; k < shown.rods.length; k++) {
    const a = shown.pairs[k * 2], b = shown.pairs[k * 2 + 1];
    let x0 = atoms.x[a], y0 = atoms.y[a], x1 = atoms.x[b], y1 = atoms.y[b], scales = atoms.scale[a] + atoms.scale[b];
    if (!(atoms.whole[a] && atoms.whole[b])) {
      const p = atoms.whole[a] ? { x: x0, y: y0, scale: atoms.scale[a] } : enters(a, b);
      const q = atoms.whole[b] ? { x: x1, y: y1, scale: atoms.scale[b] } : enters(b, a);
      if (!p || !q) continue;
      ({ x: x0, y: y0 } = p);
      ({ x: x1, y: y1 } = q);
      scales = p.scale + q.scale;
    }
    const thick = Math.min(STICK, drawn.radii[shown.atoms[a] * 4 + 3], drawn.radii[shown.atoms[b] * 4 + 3]);
    const line = { x0, y0, x1, y1, half: thick * scales / 2 };
    cover.band(x0, y0, x1, y1, line.half);
    if (shown.rods[k]) rods.set(pairOf([shown.atoms[a], shown.atoms[b]]), line);
  }
  cover.count();
  return rods;
}

/** What a label is known by from one frame to the next: a measure by its atoms, whatever else is written at its anchor. */
const nameOf = ({ label: { anchor }, number, measured }: Wanted): string =>
  measured ? `measure ${measured.join(" ")}` : typeof anchor === "number" ? `${number ? "angle" : "name"} ${anchor}` : anchor.join(" ");

/**
 * The labels placed among what is drawn: the numbers first, then the names, in the order given in each. `pairs` are the two
 * atoms of every distance written, those of a label out of the view too: their lines count beside those of `drawn`. One
 * with no place inside the picture off the others' boxes is left out, and so is a short number whose line is hardly seen or
 * whose places all cost too much (SHORT).
 */
export function placeLabels(wanted: readonly Wanted[], pairs: readonly (readonly [number, number])[], positions: ArrayLike<number>,
                            project: Projection, width: number, height: number, drawn: DrawnScene,
                            clip?: readonly [number, number]): PlacedLabel[] {
  const largest = wanted.reduce((most, w) => Math.max(most, w.height), 1);
  const shown = shownOf(drawn), cell = Math.max(2, largest / 6);
  const atoms = new Atoms(shown, drawn, positions, project, width, height, Math.max(8, 1.5 * largest), clip);
  const cover = new Cover(width, height, cell), rods = coverWith(cover, atoms, shown, positions, project, drawn, clip);
  /** What is seen of the rows of dots. */
  const lines: Dots[] = [], pointOf = (i: number): Point => pointAt(positions, i);
  const dots = (a: Point, b: Point) => dotsSeen(a, b, project, width, height, drawn, clip);
  const same = (p: Point, q: Point, { a, b }: Pick<Dots, "a" | "b">) =>
    (samePoint(a, p) && samePoint(b, q)) || (samePoint(a, q) && samePoint(b, p));
  const written = pairs.map(([i, j]) => ({ a: pointOf(i), b: pointOf(j) })), given = drawn.lines ?? [];
  for (const { a, b } of [...given, ...written.filter(({ a, b }) => !given.some((line) => same(a, b, line)))]) {
    const line = dots(a, b);
    if (line) lines.push(line);
  }
  /** What is seen of them past the atoms and the sticks, as a short number takes them: found when there is one. */
  let free: Dots[] | null = null;

  const boxes = new PlacedGrid(width, height, 2 * largest), placed: PlacedLabel[] = [], now = new Map<string, number>();
  /** How many labels of each name there were: the same measure made twice is two, told apart by their order. */
  const named = new Map<string, number>();
  const place = (label: Wanted): void => {
    const { width: w, height: h, fontPx, gap } = label, known = nameOf(label), nth = (named.get(known) ?? 0) + 1;
    named.set(known, nth);
    const name = nth > 1 ? `${known} #${nth}` : known, had = drawn.kept?.get(name);
    const short = label.label.short === true;
    const touch = short ? SHORT.touch : TOUCH, far = short ? SHORT.far : FAR, rings = short ? SHORT.rings : AWAY.length;
    let best = short ? SHORT.most : Infinity, bestX = 0, bestY = 0, bestKey = -1;
    /** Try the box at x, y, whose place among those tried is `key`: what it costs so far, and what is still to add, the
     * quickest to find first, each only while it may still be the best; `more` is given the cost it adds to. */
    const attempt = (x: number, y: number, key: number, cost: number, own: ((x: number, y: number) => number) | null,
                     more: (x: number, y: number, cost: number) => number): void => {
      if (key === had) cost -= KEEP;
      if (cost >= best || x < 0 || y < 0 || x + w > width || y + h > height) return;
      const share = cover.share(x, y, w, h);
      if (share > 0) cost += touch + OVER * share;
      if (cost >= best) return;
      if (own) cost += own(x, y);
      if (cost >= best || boxes.overlaps(x, y, w, h)) return;
      cost += more(x, y, cost);
      if (cost >= best) return;
      best = cost;
      bestX = x;
      bestY = y;
      bestKey = key;
    };
    /** Try a side of a disc, at one of the distances from it. */
    const beside = (ax: number, ay: number, r: number, key: number, ring: number, side: number, cost: number,
                    own: ((x: number, y: number) => number) | null, more: (x: number, y: number, cost: number) => number): void => {
      const off = r + gap + AWAY[ring] * fontPx, sx = SIDES[side][0], sy = SIDES[side][1], out = sx && sy ? off * Math.SQRT1_2 : off;
      attempt(ax + sx * out + (sx - 1) * w / 2, ay + sy * out + (sy - 1) * h / 2, key * 64 + ring * 8 + side, cost, own, more);
    };
    /** Those of these lines, but its own, a place of this label may be near, within `reach` of a box around it. */
    const nearby = <L extends Line>(among: Iterable<L>, its: (line: L) => boolean, x0: number, y0: number, x1: number, y1: number): L[] => {
      const reach = 2 * (AWAY[AWAY.length - 1] * fontPx + gap + w + h), found: L[] = [];
      for (const line of among) {
        if (Math.min(line.x0, line.x1) < x1 + reach && Math.max(line.x0, line.x1) > x0 - reach
          && Math.min(line.y0, line.y1) < y1 + reach && Math.max(line.y0, line.y1) > y0 - reach && !its(line)) found.push(line);
      }
      return found;
    };

    const { anchor } = label.label;
    if (label.number) {
      // Its own line, from its first atom to its second; an angle has two, to its vertex, and is written about that.
      const { measured } = label;
      const arms: readonly (readonly number[])[] = typeof anchor !== "number" ? [anchor]
        : measured?.length === 3 ? [[measured[0], measured[1]], [measured[1], measured[2]]] : [];
      const ends = arms.map(([a, b]) => [pointOf(a), pointOf(b)] as const), whole = typeof anchor === "number" ? null : dots(...ends[0]);
      const own = short && whole ? freeOf(whole, cover) : whole;
      if (short && !(own && Math.hypot(own.x1 - own.x0, own.y1 - own.y0) >= SHORT.seen * own.scale)) return;
      if (short) free ??= lines.flatMap((line) => freeOf(line, cover) ?? []);
      const { x0, y0, x1, y1 } = own ?? { x0: label.x, y0: label.y, x1: label.x, y1: label.y };
      const at: Line = own ?? { x0, y0, x1, y1, half: 0 };
      const span = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)] as const;
      const its = (line: Dots) => ends.some(([p, q]) => same(p, q, line));
      const rod = typeof anchor === "number" ? undefined : rods.get(pairOf(anchor));
      const others: Line[] = [...nearby(short && free ? free : lines, its, ...span), ...nearby(rods.values(), (line) => line === rod, ...span)];
      const astray = (x: number, y: number): number => {
        const mine = away(at, x + w / 2, y + h / 2);
        let by = 0, crossed = false; // how much nearer another is, the nearest of them
        for (const line of others) {
          by = Math.max(by, mine - away(line, x + w / 2, y + h / 2));
          crossed ||= by === 0 && through(line, x, y, w, h);
        }
        return by > 0 ? ASTRAY + ASTRAYER * by / fontPx : crossed ? CROSSED : 0;
      };
      const dx = x1 - x0, dy = y1 - y0;
      if (own && typeof anchor !== "number") {
        const long = Math.sqrt(dx * dx + dy * dy), ux = long > 1 ? dx / long : 1, uy = long > 1 ? dy / long : 0;
        // How far from its middle the box leaves the line, and how much each end's atom hides of what is seen of the line.
        // Only its own two atoms are taken to hide its dots: an atom in front of the line that is neither is not looked at.
        const half = Math.min(w / 2 / Math.max(Math.abs(ux), 1e-6), h / 2 / Math.max(Math.abs(uy), 1e-6));
        // Of a short number's line, what is seen has it already.
        const hides = (i: number, x: number, y: number): number => {
          if (short) return 0;
          const at = pointOf(i), [ax, ay, depth] = project(...at), radius = Math.max(drawn.radii[i * 4 + 3] || 0, 0);
          const disc = between(depth, clip) ? { x: ax, y: ay, r: radius * drawn.perAngstrom(depth) }
            : cutFace(at, depth, radius, project, drawn, clip);
          return disc ? Math.max(disc.r - Math.sqrt((disc.x - x) ** 2 + (disc.y - y) ** 2), 0) : 0;
        };
        const hidden0 = hides(anchor[0], x0, y0), hidden1 = hides(anchor[1], x1, y1), sight = (short ? SHORT.sight : SIGHT) * own.scale;
        // The side above it, or to its right, is tried first; a side is known by the line's own direction, so that it stays
        // the same one as the line turns.
        const first = ux > 0 || (ux === 0 && uy > 0) ? 1 : -1;
        ALONG.forEach((t, k) => {
          const x = x0 + t * dx - w / 2, y = y0 + t * dy - h / 2, off = OFF_MIDDLE * Math.abs(t - 0.5);
          if (t * long - half - hidden0 >= sight && (1 - t) * long - half - hidden1 >= sight) attempt(x, y, k, off, null, astray);
          for (let ring = 0; ring < rings; ring++) {
            const out = Math.abs(uy) * w / 2 + Math.abs(ux) * h / 2 + gap + AWAY[ring] * fontPx;
            for (const side of [first, -first]) {
              attempt(x + uy * side * out, y - ux * side * out, 8 + k * 16 + ring * 2 + (side > 0 ? 0 : 1),
                BESIDE + off + far * AWAY[ring], null, astray);
            }
          }
        });
      }
      // About its points, an angle's vertex the one it has; their keys, from 2 · 64 on, are past all those above.
      for (let k = 0; k < (own ? POINTS.length : 1); k++) {
        const t = POINTS[k], cost = BESIDE + 2 * OFF_MIDDLE * Math.abs(t - 0.5);
        for (let ring = 0; ring < rings; ring++) {
          for (let side = 0; side < SIDES.length; side++) {
            beside(x0 + t * dx, y0 + t * dy, 0, 2 + k, ring, side, cost + far * AWAY[ring], null, astray);
          }
        }
      }
    } else {
      const residue = typeof anchor === "number" ? drawn.residues[anchor] : -1;
      const own = (shown.members.get(residue) ?? []).filter((k) => atoms.r[k] >= 0 && atoms.x[k] >= 0 && atoms.y[k] >= 0
        && atoms.x[k] <= width && atoms.y[k] <= height);
      // Its anchor alone where no atom of it is drawn: a ribbon's.
      const lone = own.length === 0;
      const xs = lone ? [label.x] : own.map((k) => atoms.x[k]), ys = lone ? [label.y] : own.map((k) => atoms.y[k]);
      const rs = lone ? [0] : own.map((k) => atoms.r[k]);
      let near = 0; // from the box tried last to its own
      const cost = (x: number, y: number): number => {
        near = Infinity;
        for (let k = 0; k < xs.length; k++) {
          const ax = xs[k], ay = ys[k];
          const dx = ax < x ? x - ax : ax > x + w ? ax - x - w : 0, dy = ay < y ? y - ay : ay > y + h ? ay - y - h : 0;
          const apart = dx * dx + dy * dy, least = near + rs[k]; // the root only of one that is nearer
          if (least > 0 && apart < least * least) near = Math.sqrt(apart) - rs[k];
        }
        return FAR * Math.max(near - gap, 0) / fontPx;
      };
      const crossed = nearby(lines, () => false, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
      const strange = (x: number, y: number, cost: number): number => {
        const mine = Math.max(near, 0);
        /** What it costs with the nearest atom of another residue that far from it. */
        const by = (other: number): number => {
          const nearer = (mine - other) / fontPx;
          return CLOSE * Math.max(nearer + ROOM, 0) + (nearer > 0 ? STRANGE + STRANGER * nearer : 0);
        };
        const more = by(atoms.beside(x, y, w, h, mine + ROOM * fontPx, residue, (other) => cost + by(other) >= best));
        return cost + more < best && crossed.some((line) => through(line, x, y, w, h)) ? more + HIDES : more;
      };
      // The atoms it is tried about: the place it had first, then the nearest to them, so that most others cost more at once.
      const every = Math.max(1, xs.length / ABOUT), tried: number[] = [];
      for (let k = 0; k < xs.length; k += every) tried.push(Math.floor(k));
      const keyOf = (at: number): number => (lone ? 0 : 1 + shown.atoms[own[at]]);
      const kept = had === undefined ? undefined : tried.find((at) => keyOf(at) === Math.floor(had / 64));
      if (had !== undefined && kept !== undefined) {
        beside(xs[kept], ys[kept], rs[kept], keyOf(kept), (had >> 3) & 7, had & 7, 0, cost, strange);
      }
      // No other place costs less than 0: with one that does not cost more, as the one it had often is, there is no need to look.
      for (let ring = 0; ring < AWAY.length && best > 0; ring++) {
        for (const at of tried) {
          if (best <= 0) break;
          for (let side = 0; side < SIDES.length; side++) beside(xs[at], ys[at], rs[at], keyOf(at), ring, side, 0, cost, strange);
        }
      }
    }
    if (bestKey < 0) return;
    const box: PlacedLabel = { label: label.label, x: bestX, y: bestY, width: w, height: h };
    boxes.add(box);
    placed.push(box);
    now.set(name, bestKey);
  };
  for (const label of wanted) if (label.number) place(label);
  for (const label of wanted) if (!label.number) place(label);
  if (drawn.kept) {
    drawn.kept.clear();
    for (const [name, key] of now) drawn.kept.set(name, key);
  }
  return placed;
}
