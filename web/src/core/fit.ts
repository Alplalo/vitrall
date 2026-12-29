// Fitting one set of positions onto another: the rotation and translation that bring the masked atoms of `moving` as
// close as they come to those of `reference` (least squares), by Horn's closed-form quaternion method (1987): the top
// eigenvector of a 4×4 symmetric matrix, found here by Jacobi rotations. On masked atoms of the same scene (kabsch: a run's
// frames), or on pairs of points told by their sums alone (PairSums: matching.ts). Pure: no DOM, no GPU, no library.

/** A rigid motion: x' = R x + t, R row-major. */
export interface Fit {
  rotation: [number, number, number, number, number, number, number, number, number];
  translation: [number, number, number];
}

/** The masked atoms' centre (positions: x, y, z per atom) and their count. */
function centre(positions: ArrayLike<number>, mask: ArrayLike<number>): { c: [number, number, number]; n: number } {
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    x += positions[i * 3];
    y += positions[i * 3 + 1];
    z += positions[i * 3 + 2];
    n++;
  }
  return n === 0 ? { c: [0, 0, 0], n } : { c: [x / n, y / n, z / n], n };
}

/** The eigenvector of the largest eigenvalue of a symmetric 4×4 matrix (row-major), by cyclic Jacobi rotations. */
function topEigenvector(m: number[]): [number, number, number, number] {
  const a = m.slice();
  const v = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 64; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += a[p * 4 + q] * a[p * 4 + q];
    if (off < 1e-30) break;
    for (let p = 0; p < 4; p++) {
      for (let q = p + 1; q < 4; q++) {
        const apq = a[p * 4 + q];
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q * 4 + q] - a[p * 4 + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 4; k++) { // columns p and q
          const akp = a[k * 4 + p], akq = a[k * 4 + q];
          a[k * 4 + p] = c * akp - s * akq;
          a[k * 4 + q] = s * akp + c * akq;
        }
        for (let k = 0; k < 4; k++) { // rows p and q
          const apk = a[p * 4 + k], aqk = a[q * 4 + k];
          a[p * 4 + k] = c * apk - s * aqk;
          a[q * 4 + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 4; k++) {
          const vkp = v[k * 4 + p], vkq = v[k * 4 + q];
          v[k * 4 + p] = c * vkp - s * vkq;
          v[k * 4 + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  let best = 0;
  for (let k = 1; k < 4; k++) if (a[k * 4 + k] > a[best * 4 + best]) best = k;
  return [v[best], v[4 + best], v[8 + best], v[12 + best]];
}

/** Horn's quaternion, w, x, y, z, of length 1, of the best rotation, from S[a][b] (row-major) = Σ moving_a reference_b,
 * each about its centre. */
function turnOf([xx, xy, xz, yx, yy, yz, zx, zy, zz]: readonly number[]): number[] {
  const q = topEigenvector([
    xx + yy + zz, yz - zy, zx - xz, xy - yx,
    yz - zy, xx - yy - zz, xy + yx, zx + xz,
    zx - xz, xy + yx, -xx + yy - zz, yz + zy,
    xy - yx, zx + xz, yz + zy, -xx - yy + zz,
  ]);
  const norm = Math.hypot(q[0], q[1], q[2], q[3]);
  return q.map((e) => e / norm);
}

/** The motion that turns by this unit quaternion, w, x, y, z, and takes the point `from` onto the point `to`. */
function motionBy([w, x, y, z]: readonly number[], from: ArrayLike<number>, to: ArrayLike<number>): Fit {
  const r: Fit["rotation"] = [
    w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z,
  ];
  const translation = [0, 1, 2].map((k) =>
    to[k] - (r[k * 3] * from[0] + r[k * 3 + 1] * from[1] + r[k * 3 + 2] * from[2])) as Fit["translation"];
  return { rotation: r, translation };
}

/**
 * The rigid motion fitting the masked atoms of `moving` onto those of `reference` (both x, y, z per atom, the mask one
 * entry per atom): the rotation from Horn's quaternion, about the masked atoms' centres. No masked atom: the identity.
 */
export function kabsch(reference: ArrayLike<number>, moving: ArrayLike<number>, mask: ArrayLike<number>): Fit {
  const { c: cr, n } = centre(reference, mask);
  const { c: cm } = centre(moving, mask);
  // S[a][b] = Σ (moving_a − cm_a)(reference_b − cr_b).
  const s = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    for (let a = 0; a < 3; a++) {
      const m = moving[i * 3 + a] - cm[a];
      for (let b = 0; b < 3; b++) s[a * 3 + b] += m * (reference[i * 3 + b] - cr[b]);
    }
  }
  return motionBy(n === 0 ? [1, 0, 0, 0] : turnOf(s), cm, cr);
}

/**
 * All that the fit of pairs of points, and their distances once fitted, need of them: how many, the sums of the points
 * moving and of those they go onto, of the products of their coordinates (moving_a reference_b, row-major) and of all
 * their squares. The sums of two sets of pairs together are theirs added (joinSums), so that sets are tried together
 * without going through their points again.
 */
export interface PairSums {
  readonly n: number;
  readonly moving: readonly number[];
  readonly reference: readonly number[];
  readonly products: readonly number[];
  readonly squares: number;
}

/** The sums of these pairs of points (x, y, z each, the k-th of one with the k-th of the other): all, or those kept. */
export function pairSums(moving: ArrayLike<number>, reference: ArrayLike<number>, kept?: ArrayLike<number>): PairSums {
  const m = [0, 0, 0], r = [0, 0, 0], products = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  let n = 0, squares = 0;
  for (let k = 0; k * 3 < moving.length; k++) {
    if (kept && !kept[k]) continue;
    n++;
    for (let a = 0; a < 3; a++) {
      const from = moving[k * 3 + a], to = reference[k * 3 + a];
      m[a] += from;
      r[a] += to;
      squares += from * from + to * to;
      for (let b = 0; b < 3; b++) products[a * 3 + b] += from * reference[k * 3 + b];
    }
  }
  return { n, moving: m, reference: r, products, squares };
}

/** The sums of all these pairs together. */
export function joinSums(sums: readonly PairSums[]): PairSums {
  const added = (of: (s: PairSums) => readonly number[], length: number) =>
    Array.from({ length }, (_, k) => sums.reduce((sum, s) => sum + of(s)[k], 0));
  return { n: sums.reduce((n, s) => n + s.n, 0), moving: added((s) => s.moving, 3), reference: added((s) => s.reference, 3),
    products: added((s) => s.products, 9), squares: sums.reduce((sum, s) => sum + s.squares, 0) };
}

/** A fit with its rotation as a unit quaternion too: x, y, z, w. */
export interface TurnedFit extends Fit {
  readonly turn: readonly [number, number, number, number];
}

/** The rigid motion that brings the points moving as close as they come to theirs (as kabsch, of one pair at least). */
export function fitSums({ n, moving, reference, products }: PairSums): TurnedFit {
  const q = turnOf(products.map((sum, k) => sum - (moving[Math.floor(k / 3)] * reference[k % 3]) / n));
  const fit = motionBy(q, moving.map((v) => v / n), reference.map((v) => v / n));
  return { ...fit, turn: [q[1], q[2], q[3], q[0]] };
}

/** The sum of the squares of the pairs' distances once this motion is applied to the points moving. */
export function squaresAfter({ n, moving, reference, products, squares }: PairSums, { rotation: r, translation: t }: Fit):
  number {
  let sum = squares;
  for (let a = 0; a < 3; a++) {
    const turned = r[a * 3] * moving[0] + r[a * 3 + 1] * moving[1] + r[a * 3 + 2] * moving[2];
    sum += n * t[a] * t[a] + 2 * t[a] * (turned - reference[a]);
    for (let b = 0; b < 3; b++) sum -= 2 * r[a * 3 + b] * products[b * 3 + a];
  }
  return Math.max(0, sum);
}

/** New positions: every atom of `positions` moved by the fit. */
export function applyFit(positions: ArrayLike<number>, fit: Fit): Float32Array {
  const r = fit.rotation, t = fit.translation;
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    out[i] = r[0] * x + r[1] * y + r[2] * z + t[0];
    out[i + 1] = r[3] * x + r[4] * y + r[5] * z + t[1];
    out[i + 2] = r[6] * x + r[7] * y + r[8] * z + t[2];
  }
  return out;
}

/** The root mean square distance between the masked atoms of a and b, as they are (no fit); 0 with none masked. */
export function rmsd(a: ArrayLike<number>, b: ArrayLike<number>, mask: ArrayLike<number>): number {
  let sum = 0, n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const dx = a[i * 3] - b[i * 3], dy = a[i * 3 + 1] - b[i * 3 + 1], dz = a[i * 3 + 2] - b[i * 3 + 2];
    sum += dx * dx + dy * dy + dz * dz;
    n++;
  }
  return n === 0 ? 0 : Math.sqrt(sum / n);
}
