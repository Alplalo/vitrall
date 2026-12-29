// The path a cartoon piece's ribbon follows, apart from the mesh built around it (core/cartoon.ts): given the piece's
// guide points (a protein piece's CAs, a nucleic piece's guide atoms), its rings' curve points, unit tangents T and
// unit sides S. The mesh's N is T × S.
//
// - Guide curve: a cubic Hermite from curve point G_k to curve point G_{k+1} of the piece's m, `subdivisions` segments per
//   step (CARTOON.subdivisions for the cartoon), its slope at each point the same for the steps on both sides. Its
//   parameter u: residue k of the piece (from 0) is at u = k (the curve passes through G_k there); ring j sits at
//   u = j / subdivisions, so a piece of m points has (m − 1) · subdivisions + 1 rings. A phantom point stands beyond each
//   end (G₋₁ = 2G₀ − G₁, and likewise after the last point), for the slopes there.
// - Slopes (dG/du at u = k):
//   - a nucleic piece's: half the step from G_{k−1} to G_{k+1} (a uniform Catmull-Rom spline);
//   - a protein piece's (arcSlopes): the tangent at G_k of the circle through it and its two neighbours, along
//     u/|u|² + v/|v|² with u and v the steps in and out, as long as an arc asks of a cubic: the mean over both steps of
//     4 R tan(α/4), α the angle the step spans on that circle, of radius R; a step's own length where the three points
//     are in line (at the ends, always). So a tight turn stays as round between its CAs as at them;
//   - a helix run's residues (code 1, at least 4 of them; helixSlopes), over those: with u and v the steps in and out, u'
//     and v' their parts across the helix's axis at the residue, and θ = atan2(|u' × v'|, u' · v') the residue's own turn
//     about it (0 to 180°), the part along the axis is half the sum of the two steps' along it, the part across
//     (u' + v') / 2 multiplied by min(4 tan(θ/4) / sin θ, 4) (by 1 when θ vanishes). On an ideal helix (u' + v') / 2 is
//     R sin θ long and an arc asks for 4 R tan(θ/4): the curve lies on the helix's cylinder between two CAs too. The
//     factor reaches 4 at some 138°, beyond any α, 3₁₀ or π helix; past it the part across shrinks to nothing as θ goes to
//     180°, where the two steps cancel and it has no direction: so the shape never jumps on a trajectory's frames;
//   - at a piece's first residue there is no step in (at its last, none out): with t the part across worked out so for its
//     neighbour's two steps, but about this residue's own axis, and c the part across of the only step it has, its part
//     across is t mirrored about c, 2 (t·c) c / |c|² − t: the tangent at the other end of the same arc (nothing where c
//     vanishes). Its part along the axis is that step's own.
// - Helix axes (helixAxes): with b_k the unit bisector of (P_{k−1} − P_k) + (P_{k+1} − P_k), the axis at residue k is
//   b_k × b_{k+1} normalised, pointing the way the chain advances (its dot with P_{k+1} − P_{k−1} positive); a run's
//   first and last residue, and a residue whose axis cannot be had (b_{k+1} past the piece's end, or a vanishing bisector
//   or product), take their neighbour's (the previous one in the run, else the next). Each is then averaged with its
//   neighbours' in the run, 1:2:1. A run with no axis at all is treated as a loop.
// - Curve points: G_k is guide point k (P_k: a protein piece's CA_k, a nucleic piece's guide atom), but for a protein
//   piece's residue of a strand run (code 2) with both neighbours in the piece: G_k = (P_{k−1} + 2·P_k + P_{k+1}) / 4,
//   which cancels the pleat (a strand's interior CAs alternate about its line), so that the ribbon runs straight along
//   the strand while still bending with it. A helix keeps its CA radius and a loop goes through its CAs.
// - Frames: T is the curve's unit tangent (where the derivative vanishes, the previous ring's, those before the first
//   usable one the next one's; none usable, +x). A protein piece's residue k has a side S_k, perpendicular to T at
//   u = k:
//   - from the peptide plane first: residue k's C→O (its first atoms named C and O) made perpendicular to T, and
//     flipped when it points against residue k−1's (a negative dot); a residue without a usable C→O takes the previous
//     residue's (those before the first usable one, the next one's; none usable, any perpendicular to the first T);
//   - a strand run (consecutive residues of code 2): each of those S_k becomes (S_{k−1} + 2·S_k + S_{k+1}) (its
//     neighbours in the run only) made perpendicular to T and normalised (where that vanishes, it stays), so that the
//     ribbon lies flat in its sheet;
//   - other residues (coil, helix runs shorter than 4) keep the sides from the peptide plane;
//   - then, in order, each S_k is flipped when it points against S_{k−1} (a negative dot).
//   Between two residues S is interpolated linearly, made perpendicular to T and normalised again (where that
//   vanishes, the previous ring's S made perpendicular; else any perpendicular to T); N = T × S.
//   Over a helix run and half a residue beyond each of its ends (axisSides) S is, at every ring, the axis there
//   (interpolated between residues; beyond an end, that end's) made perpendicular to T and normalised, so that the band
//   coils regularly with its broad face outward and its width along the axis; in the half residue left to the next
//   residue it turns to that one's own side. A ring where the axis lies along T keeps the side it had.
//   At last, in order, every ring's S is flipped when it points against the one before it: S's sign does not change the
//   mesh, but two rings of opposite sides would be joined twisted.
// - A nucleic piece's frames come from the curve alone (there is no C→O): S at the first ring is any perpendicular to
//   T, carried from ring to ring without twist (parallel transport, by two reflections), made perpendicular to T and
//   normalised again.

/** What a piece's path is built from. */
export interface PathGuides {
  /** The piece's m guide points (m ≥ 2), xyz: 3m numbers. */
  points: ArrayLike<number>;
  /** Per guide point, its residue's C→O, xyz (NaN where it has none): a protein piece's; null for a nucleic piece. */
  carbonyls: ArrayLike<number> | null;
  /** Per guide point, its residue's code (secondaryStructure's): a protein piece's strand and helix runs. */
  codes: ArrayLike<number>;
  /** Curve segments per step between two guide points. */
  subdivisions: number;
}

/** A piece's path: per ring, xyz each. */
export interface PiecePath {
  /** (m − 1) · subdivisions + 1. */
  rings: number;
  /** The curve's point. */
  curve: Float64Array;
  /** The curve's unit tangent T. */
  tangents: Float64Array;
  /** The unit side S, perpendicular to T. */
  sides: Float64Array;
}

/** Shorter than this, a vector has no direction. */
const TINY = 1e-9;

/** secondaryStructure's codes the rules read. */
const HELIX = 1, SHEET = 2;
/** A helix run this long or longer takes its slopes and its sides from its axis. */
const HELIX_RUN = 4;

/** The helix runs of a piece, per residue. */
export interface HelixAxes {
  /** The unit axis at the residue, pointing the way the chain advances: xyz each (zeros outside the runs). */
  axis: Float64Array;
  /** The first residue of its run; −1 for a residue in none. */
  first: Int32Array;
}

/** The path of a piece through these guide points, in arrays of its own. See the comment at the top. */
export function piecePath(guides: PathGuides): PiecePath {
  const { points, carbonyls, codes, subdivisions: SUB } = guides;
  const m = Math.floor(points.length / 3);
  if (m < 2) throw new RangeError(`a piece's path needs two guide points or more, not ${m}`);
  const rings = (m - 1) * SUB + 1;
  const curve = new Float64Array(rings * 3), tangent = new Float64Array(rings * 3), side = new Float64Array(rings * 3);

  // The control points: the phantom, the curve points G_k, the phantom.
  const control = new Float64Array((m + 2) * 3);
  for (let k = 0; k < m; k++) {
    const smoothed = carbonyls !== null && codes[k] === SHEET && k > 0 && k < m - 1;
    for (let c = 0; c < 3; c++) {
      control[(k + 1) * 3 + c] = smoothed
        ? (points[(k - 1) * 3 + c] + 2 * points[k * 3 + c] + points[(k + 1) * 3 + c]) / 4 : points[k * 3 + c];
    }
  }
  for (let c = 0; c < 3; c++) {
    control[c] = 2 * control[3 + c] - control[6 + c];
    control[(m + 1) * 3 + c] = 2 * control[m * 3 + c] - control[(m - 1) * 3 + c];
  }

  // The slopes at the curve points: half the step between their neighbours, then a protein piece's arcs and helices.
  const slope = new Float64Array(m * 3);
  for (let i = 0; i < m * 3; i++) slope[i] = (control[i + 6] - control[i]) / 2;
  const axes = carbonyls ? helixAxes(m, points, codes) : null;
  if (axes) {
    arcSlopes(m, control, slope);
    helixSlopes(m, points, axes, slope);
  }

  // The curve and its tangent at each ring.
  const valid = new Uint8Array(rings);
  for (let j = 0; j < rings; j++) {
    const i = Math.min(Math.floor(j / SUB), m - 2), t = (j - i * SUB) / SUB;
    let length2 = 0;
    for (let c = 0; c < 3; c++) {
      const from = control[(i + 1) * 3 + c], step = control[(i + 2) * 3 + c] - from;
      const b1 = slope[i * 3 + c], after = slope[(i + 1) * 3 + c];
      const b2 = 3 * step - 2 * b1 - after, b3 = b1 + after - 2 * step;
      curve[j * 3 + c] = from + t * (b1 + t * (b2 + t * b3));
      const d = b1 + t * (2 * b2 + 3 * t * b3);
      tangent[j * 3 + c] = d;
      length2 += d * d;
    }
    const length = Math.sqrt(length2);
    valid[j] = length > TINY ? 1 : 0;
    if (valid[j]) for (let c = 0; c < 3; c++) tangent[j * 3 + c] /= length;
  }
  if (!fillGaps(tangent, valid, rings)) {
    for (let j = 0; j < rings; j++) {
      tangent[j * 3] = 1;
      tangent[j * 3 + 1] = tangent[j * 3 + 2] = 0;
    }
  }

  if (carbonyls && axes) proteinSides(m, SUB, rings, codes, carbonyls, axes, tangent, side);
  else transport(rings, curve, tangent, side);
  return { rings, curve, tangents: tangent, sides: side };
}

/** Copies the valid 3-vectors of v (count of them) over the invalid ones: the previous valid one, or the first. */
function fillGaps(v: Float64Array, valid: Uint8Array, count: number): boolean {
  let first = -1;
  for (let k = 0; k < count; k++) {
    if (valid[k]) {
      if (first < 0) first = k;
    } else if (first >= 0) {
      v[k * 3] = v[(k - 1) * 3];
      v[k * 3 + 1] = v[(k - 1) * 3 + 1];
      v[k * 3 + 2] = v[(k - 1) * 3 + 2];
    }
  }
  if (first < 0) return false;
  for (let k = 0; k < first; k++) {
    v[k * 3] = v[first * 3];
    v[k * 3 + 1] = v[first * 3 + 1];
    v[k * 3 + 2] = v[first * 3 + 2];
  }
  return true;
}

/** A unit vector perpendicular to the unit vector t, into out at o: t crossed with the axis of its smallest component. */
function perpendicular(tx: number, ty: number, tz: number, out: Float64Array, o: number): void {
  const ax = Math.abs(tx), ay = Math.abs(ty), az = Math.abs(tz);
  let x: number, y: number, z: number;
  if (ax <= ay && ax <= az) [x, y, z] = [0, tz, -ty];
  else if (ay <= az) [x, y, z] = [-tz, 0, tx];
  else [x, y, z] = [ty, -tx, 0];
  const length = Math.hypot(x, y, z);
  out[o] = x / length;
  out[o + 1] = y / length;
  out[o + 2] = z / length;
}

/** Each of the m 3-vectors of v, in order, flipped when it points against the one before it (a negative dot). */
function follow(v: Float64Array, m: number): void {
  for (let k = 1; k < m; k++) {
    const s = k * 3, q = s - 3;
    if (v[s] * v[q] + v[s + 1] * v[q + 1] + v[s + 2] * v[q + 2] < 0) {
      for (let c = 0; c < 3; c++) v[s + c] = -v[s + c];
    }
  }
}

/**
 * v made perpendicular to the unit vector t and normalised, into out at q; false (out untouched) when that
 * vanishes.
 */
function across(vx: number, vy: number, vz: number, tx: number, ty: number, tz: number, out: Float64Array,
                q: number): boolean {
  const along = vx * tx + vy * ty + vz * tz;
  vx -= along * tx;
  vy -= along * ty;
  vz -= along * tz;
  const length = Math.hypot(vx, vy, vz);
  if (!(length > TINY)) return false;
  out[q] = vx / length;
  out[q + 1] = vy / length;
  out[q + 2] = vz / length;
  return true;
}

/**
 * The unit bisector b_k of (P_{k−1} − P_k) + (P_{k+1} − P_k), into out at o (1 ≤ k ≤ m − 2); false when it vanishes.
 */
function bisector(points: ArrayLike<number>, k: number, out: Float64Array, o: number): boolean {
  const p = k * 3;
  const x = points[p - 3] + points[p + 3] - 2 * points[p];
  const y = points[p - 2] + points[p + 4] - 2 * points[p + 1];
  const z = points[p - 1] + points[p + 5] - 2 * points[p + 2];
  const length = Math.hypot(x, y, z);
  if (!(length > TINY)) return false;
  out[o] = x / length;
  out[o + 1] = y / length;
  out[o + 2] = z / length;
  return true;
}

/**
 * The sides of a strand run [a, b]'s residues (into residueSide): each (S_{k−1} + 2·S_k + S_{k+1}), its neighbours in
 * the run only, made perpendicular to T at u = k and normalised; where that vanishes, S_k stays.
 */
function strandSides(a: number, b: number, SUB: number, tangent: Float64Array, residueSide: Float64Array): void {
  const before = residueSide.slice(a * 3, (b + 1) * 3), q = (k: number) => (k - a) * 3;
  for (let k = a; k <= b; k++) {
    let sx = 2 * before[q(k)], sy = 2 * before[q(k) + 1], sz = 2 * before[q(k) + 2];
    if (k > a) {
      sx += before[q(k - 1)];
      sy += before[q(k - 1) + 1];
      sz += before[q(k - 1) + 2];
    }
    if (k < b) {
      sx += before[q(k + 1)];
      sy += before[q(k + 1) + 1];
      sz += before[q(k + 1) + 2];
    }
    const j = k * SUB * 3;
    across(sx, sy, sz, tangent[j], tangent[j + 1], tangent[j + 2], residueSide, k * 3);
  }
}

/** The axes of a protein piece's helix runs, HELIX_RUN residues or longer. See the comment at the top. */
export function helixAxes(m: number, points: ArrayLike<number>, codes: ArrayLike<number>): HelixAxes {
  const axis = new Float64Array(m * 3), first = new Int32Array(m).fill(-1);
  const bk = new Float64Array(6);
  for (let a = 0, b = 0; a < m; a = b + 1) {
    b = a;
    while (b + 1 < m && codes[b + 1] === codes[a]) b++;
    const count = b - a + 1;
    if (codes[a] !== HELIX || count < HELIX_RUN) continue;
    const own = new Float64Array(count * 3), valid = new Uint8Array(count);
    // The interior residues' axes: b_k × b_{k+1}, pointing the way the chain advances.
    for (let k = a + 1; k < b; k++) {
      if (k + 2 > m - 1 || !bisector(points, k, bk, 0) || !bisector(points, k + 1, bk, 3)) continue;
      const x = bk[1] * bk[5] - bk[2] * bk[4], y = bk[2] * bk[3] - bk[0] * bk[5], z = bk[0] * bk[4] - bk[1] * bk[3];
      const length = Math.hypot(x, y, z);
      if (!(length > TINY)) continue;
      const p = k * 3, o = (k - a) * 3;
      const forward = x * (points[p + 3] - points[p - 3]) + y * (points[p + 4] - points[p - 2]) +
        z * (points[p + 5] - points[p - 1]);
      const sign = forward < 0 ? -1 / length : 1 / length;
      own[o] = x * sign;
      own[o + 1] = y * sign;
      own[o + 2] = z * sign;
      valid[k - a] = 1;
    }
    // The ends, and the residues of no axis, take their neighbour's; a run of no axis is none.
    if (!fillGaps(own, valid, count)) continue;
    for (let k = a; k <= b; k++) {
      const o = (k - a) * 3, before = k > a ? o - 3 : -1, after = k < b ? o + 3 : -1;
      let x = 2 * own[o], y = 2 * own[o + 1], z = 2 * own[o + 2];
      for (let side = 0; side < 2; side++) {
        const q = side ? after : before;
        if (q < 0) continue;
        x += own[q];
        y += own[q + 1];
        z += own[q + 2];
      }
      const length = Math.hypot(x, y, z), kept = length > TINY;
      axis[k * 3] = kept ? x / length : own[o];
      axis[k * 3 + 1] = kept ? y / length : own[o + 1];
      axis[k * 3 + 2] = kept ? z / length : own[o + 2];
      first[k] = a;
    }
  }
  return { axis, first };
}

/**
 * The slopes at a protein piece's m curve points (into slope, which holds half the step between their neighbours, kept
 * where a point lies on its neighbour): the arcs' through each point and its neighbours. `control`: the phantom point,
 * the curve points, the phantom point. See the comment at the top.
 */
export function arcSlopes(m: number, control: Float64Array, slope: Float64Array): void {
  for (let k = 0; k < m; k++) {
    const p = k * 3, q = p + 3, n = p + 6;
    const ux = control[q] - control[p], uy = control[q + 1] - control[p + 1], uz = control[q + 2] - control[p + 2];
    const vx = control[n] - control[q], vy = control[n + 1] - control[q + 1], vz = control[n + 2] - control[q + 2];
    const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz, uv = ux * vx + uy * vy + uz * vz;
    if (!(uu > TINY * TINY && vv > TINY * TINY)) continue;
    const dx = ux / uu + vx / vv, dy = uy / uu + vy / vv, dz = uz / uu + vz / vv;
    const direction = Math.hypot(dx, dy, dz);
    if (!(direction > TINY)) continue; // the chain turns straight back
    // With w = u + v, the step u is seen from the third point under α/2, the angle of v and w, and R = |u||v||w| /
    // (2 |u × v|): 4 R tan(α/4) = 2 |u||v||w| / (|v||w| + v·w). Likewise for v.
    const lu = Math.sqrt(uu), lv = Math.sqrt(vv);
    let length = (lu + lv) / 2;
    if (uu * vv - uv * uv > 1e-12 * uu * vv) {
      const lw = Math.sqrt(uu + vv + 2 * uv), product = lu * lv * lw;
      length = product / (lv * lw + vv + uv) + product / (lu * lw + uu + uv);
    }
    const scale = length / direction;
    slope[p] = dx * scale;
    slope[p + 1] = dy * scale;
    slope[p + 2] = dz * scale;
  }
}

/** The step from guide point k to the next: its part across the unit axis a, xyz, and its length along it. */
function stepAcross(points: ArrayLike<number>, k: number, ax: number, ay: number, az: number):
  [number, number, number, number] {
  const p = k * 3, x = points[p + 3] - points[p], y = points[p + 4] - points[p + 1], z = points[p + 5] - points[p + 2];
  const along = x * ax + y * ay + z * az;
  return [x - along * ax, y - along * ay, z - along * az, along];
}

/** The slopes at a protein piece's helix residues (into slope, over arcSlopes'). See the comment at the top. */
export function helixSlopes(m: number, points: ArrayLike<number>, axes: HelixAxes, slope: Float64Array): void {
  for (let k = 0; k < m; k++) {
    if (axes.first[k] < 0) continue;
    const p = k * 3, ax = axes.axis[p], ay = axes.axis[p + 1], az = axes.axis[p + 2];
    // The two steps at the residue; at a piece's end, its neighbour's, about this residue's axis.
    const at = Math.min(Math.max(k, 1), m - 2);
    const u = stepAcross(points, at - 1, ax, ay, az), v = stepAcross(points, at, ax, ay, az);
    const theta = Math.atan2(Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]),
      u[0] * v[0] + u[1] * v[1] + u[2] * v[2]);
    const half = (theta > TINY ? Math.min((4 * Math.tan(theta / 4)) / Math.sin(theta), 4) : 1) / 2;
    let x = half * (u[0] + v[0]), y = half * (u[1] + v[1]), z = half * (u[2] + v[2]), rise = (u[3] + v[3]) / 2;
    if (at !== k) {
      // The only step the residue has, and the neighbour's part across mirrored about it.
      const c = k ? v : u, cc = c[0] * c[0] + c[1] * c[1] + c[2] * c[2], some = cc > TINY * TINY;
      const twice = some ? (2 * (x * c[0] + y * c[1] + z * c[2])) / cc : 0;
      x = some ? twice * c[0] - x : 0;
      y = some ? twice * c[1] - y : 0;
      z = some ? twice * c[2] - z : 0;
      rise = c[3];
    }
    slope[p] = rise * ax + x;
    slope[p + 1] = rise * ay + y;
    slope[p + 2] = rise * az + z;
  }
}

/**
 * The sides over each helix run (into side, which holds the residues' own, interpolated), half a residue beyond its ends
 * and on to the next residue's. See the comment at the top.
 */
export function axisSides(m: number, SUB: number, axes: HelixAxes, tangent: Float64Array, side: Float64Array): void {
  const { axis, first } = axes, here = new Float64Array(3);
  /** The axis of the run [a, b] at ring j, across T there, into `here`; false when it lies along T. */
  const axisAcross = (a: number, b: number, j: number): boolean => {
    const k = Math.min(Math.max(Math.floor(j / SUB), a), b), p = k * 3, q = Math.min(k + 1, b) * 3;
    const t = Math.min(Math.max(j / SUB - k, 0), 1), o = j * 3;
    return across((1 - t) * axis[p] + t * axis[q], (1 - t) * axis[p + 1] + t * axis[q + 1],
      (1 - t) * axis[p + 2] + t * axis[q + 2], tangent[o], tangent[o + 1], tangent[o + 2], here, 0);
  };
  for (let a = 0, b = 0; a < m; a = b + 1) {
    b = a;
    if (first[a] !== a) continue;
    while (b + 1 < m && first[b + 1] === a) b++;
    // Beyond each end, the ring of the next residue, whose own side stays, and the sign that side is taken with: one
    // for the whole turn, so that it goes the short way.
    const before = (a - 1) * SUB, after = (b + 1) * SUB, signs = [1, 1];
    for (let end = 0; end < 2; end++) {
      const o = (end ? after : before) * 3, meeting = Math.round((end ? b + 0.5 : a - 0.5) * SUB);
      if (o < 0 || o >= side.length || !axisAcross(a, b, meeting)) continue;
      if (side[o] * here[0] + side[o + 1] * here[1] + side[o + 2] * here[2] < 0) signs[end] = -1;
    }
    for (let j = Math.max(before + 1, 0); j < Math.min(after, (m - 1) * SUB + 1); j++) {
      if (!axisAcross(a, b, j)) continue;
      const o = j * 3, end = j > b * SUB ? 1 : 0, beyond = end ? j / SUB - b : a - j / SUB;
      if (beyond <= 0.5) {
        side.set(here, o);
        continue;
      }
      const q = (end ? after : before) * 3, f = 2 * beyond - 1, g = f * signs[end];
      across((1 - f) * here[0] + g * side[q], (1 - f) * here[1] + g * side[q + 1], (1 - f) * here[2] + g * side[q + 2],
        tangent[o], tangent[o + 1], tangent[o + 2], side, o);
    }
  }
}

/**
 * A protein piece's S at each ring (into side), from its residues' C→O (NaN where a residue has none), their strand
 * runs (codes) and their helix runs' axes. See the comment at the top.
 */
function proteinSides(m: number, SUB: number, rings: number, codes: ArrayLike<number>, carbonyls: ArrayLike<number>,
                      axes: HelixAxes, tangent: Float64Array, side: Float64Array): void {
  // Each residue's S: its C→O, perpendicular to T at its CA, flipped to follow the previous one.
  const residueSide = new Float64Array(m * 3), valid = new Uint8Array(m);
  for (let k = 0; k < m; k++) {
    const j = k * SUB;
    valid[k] = 0;
    let sx = carbonyls[k * 3], sy = carbonyls[k * 3 + 1], sz = carbonyls[k * 3 + 2];
    if (Number.isNaN(sx) || Number.isNaN(sy) || Number.isNaN(sz)) continue;
    const tx = tangent[j * 3], ty = tangent[j * 3 + 1], tz = tangent[j * 3 + 2];
    const along = sx * tx + sy * ty + sz * tz;
    sx -= along * tx;
    sy -= along * ty;
    sz -= along * tz;
    const length = Math.hypot(sx, sy, sz);
    if (!(length > TINY)) continue;
    residueSide[k * 3] = sx / length;
    residueSide[k * 3 + 1] = sy / length;
    residueSide[k * 3 + 2] = sz / length;
    valid[k] = 1;
  }
  if (!fillGaps(residueSide, valid, m)) {
    perpendicular(tangent[0], tangent[1], tangent[2], residueSide, 0);
    for (let k = 1; k < m; k++) for (let c = 0; c < 3; c++) residueSide[k * 3 + c] = residueSide[c];
  }
  follow(residueSide, m);

  // The strand runs' sides, then each flipped again to follow the one before it.
  let changed = false;
  for (let a = 0; a < m;) {
    let b = a;
    while (b + 1 < m && codes[b + 1] === codes[a]) b++;
    if (codes[a] === SHEET) {
      strandSides(a, b, SUB, tangent, residueSide);
      changed = true;
    }
    a = b + 1;
  }
  if (changed) follow(residueSide, m);

  // Each ring's S: interpolated, perpendicular to T, normalised (else the previous ring's, else any).
  for (let j = 0; j < rings; j++) {
    const i = Math.min(Math.floor(j / SUB), m - 2), t = (j - i * SUB) / SUB;
    const tx = tangent[j * 3], ty = tangent[j * 3 + 1], tz = tangent[j * 3 + 2];
    let placed = false;
    for (let attempt = 0; attempt < 2 && !placed; attempt++) {
      let sx: number, sy: number, sz: number;
      if (attempt === 0) {
        sx = (1 - t) * residueSide[i * 3] + t * residueSide[(i + 1) * 3];
        sy = (1 - t) * residueSide[i * 3 + 1] + t * residueSide[(i + 1) * 3 + 1];
        sz = (1 - t) * residueSide[i * 3 + 2] + t * residueSide[(i + 1) * 3 + 2];
      } else {
        if (j === 0) break;
        sx = side[(j - 1) * 3];
        sy = side[(j - 1) * 3 + 1];
        sz = side[(j - 1) * 3 + 2];
      }
      const along = sx * tx + sy * ty + sz * tz;
      sx -= along * tx;
      sy -= along * ty;
      sz -= along * tz;
      const length = Math.hypot(sx, sy, sz);
      if (length > 1e-6) {
        side[j * 3] = sx / length;
        side[j * 3 + 1] = sy / length;
        side[j * 3 + 2] = sz / length;
        placed = true;
      }
    }
    if (!placed) perpendicular(tx, ty, tz, side, j * 3);
  }

  // Over the helix runs, their axes; then every ring follows the one before it.
  axisSides(m, SUB, axes, tangent, side);
  follow(side, rings);
}

/**
 * A nucleic piece's S at each of its rings (into side): any perpendicular to T at the first ring, then carried along
 * the curve without twist (the double-reflection method: reflected in the plane bisecting the step between two rings,
 * then in the one taking the reflected tangent onto the next tangent), made perpendicular to T and normalised again.
 */
function transport(rings: number, curve: Float64Array, tangent: Float64Array, side: Float64Array): void {
  perpendicular(tangent[0], tangent[1], tangent[2], side, 0);
  for (let j = 1; j < rings; j++) {
    const q = (j - 1) * 3, o = j * 3;
    let rx = side[q], ry = side[q + 1], rz = side[q + 2];
    let tx = tangent[q], ty = tangent[q + 1], tz = tangent[q + 2];
    // Reflect S and T in the plane normal to the step from ring j − 1 to ring j.
    const v1x = curve[o] - curve[q], v1y = curve[o + 1] - curve[q + 1], v1z = curve[o + 2] - curve[q + 2];
    const c1 = v1x * v1x + v1y * v1y + v1z * v1z;
    if (c1 > TINY * TINY) {
      const fr = (2 / c1) * (v1x * rx + v1y * ry + v1z * rz), ft = (2 / c1) * (v1x * tx + v1y * ty + v1z * tz);
      rx -= fr * v1x;
      ry -= fr * v1y;
      rz -= fr * v1z;
      tx -= ft * v1x;
      ty -= ft * v1y;
      tz -= ft * v1z;
    }
    // Reflect S in the plane taking the reflected T onto ring j's T.
    const Tx = tangent[o], Ty = tangent[o + 1], Tz = tangent[o + 2];
    const v2x = Tx - tx, v2y = Ty - ty, v2z = Tz - tz;
    const c2 = v2x * v2x + v2y * v2y + v2z * v2z;
    if (c2 > TINY * TINY) {
      const fr = (2 / c2) * (v2x * rx + v2y * ry + v2z * rz);
      rx -= fr * v2x;
      ry -= fr * v2y;
      rz -= fr * v2z;
    }
    const along = rx * Tx + ry * Ty + rz * Tz;
    rx -= along * Tx;
    ry -= along * Ty;
    rz -= along * Tz;
    const length = Math.hypot(rx, ry, rz);
    if (length > 1e-6) {
      side[o] = rx / length;
      side[o + 1] = ry / length;
      side[o + 2] = rz / length;
    } else {
      perpendicular(Tx, Ty, Tz, side, o);
    }
  }
}
