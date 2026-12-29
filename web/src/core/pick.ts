// Picking: the ray through a point of the canvas, the atom it hits first, and where a point is drawn.
import type { Camera } from "./camera.ts";
import type { Vec3 } from "./math.ts";

export interface Ray {
  /** The camera's position, in world space. */
  origin: Vec3;
  /** A unit vector. */
  direction: Vec3;
}

/**
 * The rows of the camera's rotation (math.ts's quatMatrix, in double precision): world -> camera is r · (p - target),
 * then pushed back by distance along -z.
 */
export function rows(camera: Camera): [Vec3, Vec3, Vec3] {
  const [x, y, z, w] = camera.rotation;
  return [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]];
}

/** A camera-space vector in world space (the rotation's transpose applied to it). */
function toWorld(r: [Vec3, Vec3, Vec3], v: Vec3): Vec3 {
  return [r[0][0] * v[0] + r[1][0] * v[1] + r[2][0] * v[2], r[0][1] * v[0] + r[1][1] * v[1] + r[2][1] * v[2],
    r[0][2] * v[0] + r[1][2] * v[1] + r[2][2] * v[2]];
}

/** The camera's position in world space. */
function eye(camera: Camera, r: [Vec3, Vec3, Vec3]): Vec3 {
  const back = toWorld(r, [0, 0, camera.distance]);
  const t = camera.target;
  return [t[0] + back[0], t[1] + back[1], t[2] + back[2]];
}

/** The view direction of the camera, a unit vector in world space. */
export function viewDirection(camera: Camera): Vec3 {
  return toWorld(rows(camera), [0, 0, -1]);
}

/**
 * The world-space ray through (x, y), CSS pixels from the top-left of a canvas of CSS size width × height, for the
 * projection drawn with this aspect (the render targets' width / height).
 */
export function pickRay(camera: Camera, x: number, y: number, width: number, height: number, aspect: number): Ray {
  const r = rows(camera);
  const tan = Math.tan(camera.fovY / 2);
  const local: Vec3 = [(2 * x / width - 1) * tan * aspect, (1 - 2 * y / height) * tan, -1];
  const d = toWorld(r, local);
  const l = Math.hypot(d[0], d[1], d[2]);
  return { origin: eye(camera, r), direction: [d[0] / l, d[1] / l, d[2] / l] };
}

/** An atom is opaque at this opacity, translucent under it (gpu/atom_glass.ts's and gpu/translucent.ts's OPAQUE). */
const OPAQUE = 1;

/**
 * The atom whose sphere the ray enters first, or null. positions are n × 3; atoms are x, y, z, radius per atom
 * (radius 0: hidden, never picked). Only entries at a depth along forward (a unit vector) of at least near count;
 * on a tie the lower index wins. With `cut` (the front plane set, near being the plane), a sphere the ray enters
 * before the plane but leaves beyond it is drawn as a cap on the plane: it counts, as entered at the plane. Where
 * several caps hold the ray's point on the plane, the one drawn there is picked (the depth test keeps the
 * cap whose atom the point lies deepest in, gpu/atom_batch.ts's cutDepth): the least power distance at that point,
 * |p − c|² − r² (0 at a sphere's entry, on its surface), equal powers keeping the lower index. With `opacities` (one
 * per atom; null, or not one per atom: all opaque) the caps follow the renderer's layers: an opaque cap
 * (opacity 1) is drawn in front of the translucent ones (its depth at most CUT_DEPTH, under their CAP_DEPTH), so the
 * opaque caps come first, by the rule above; where only translucent caps (opacity under 1) hold the point, the one
 * the translucent passes keep, the first drawn: the lowest index.
 */
export function pickAtom(ray: Ray, positions: ArrayLike<number>, atoms: ArrayLike<number>, near: number,
                         forward: Vec3, cut = false, opacities: ArrayLike<number> | null = null): number | null {
  const [ox, oy, oz] = ray.origin, [dx, dy, dz] = ray.direction;
  const along = dx * forward[0] + dy * forward[1] + dz * forward[2];
  const n = Math.min(positions.length / 3, atoms.length / 4);
  // As the renderer reads them (gpu/atom_glass.ts's atomLayers): one per atom uploaded, else none.
  const fit = opacities && opacities.length === atoms.length / 4 ? opacities : null;
  let best: number | null = null;
  let bestT = Infinity;
  let bestPower = 0;
  let bestCap = false, bestGlass = false;
  for (let i = 0; i < n; i++) {
    const radius = atoms[i * 4 + 3];
    if (!(radius > 0)) continue;
    const cx = ox - positions[i * 3], cy = oy - positions[i * 3 + 1], cz = oz - positions[i * 3 + 2];
    const b = cx * dx + cy * dy + cz * dz;
    const h = b * b - (cx * cx + cy * cy + cz * cz - radius * radius);
    if (h < 0) continue;
    let t = -b - Math.sqrt(h);
    let power = 0, cap = false;
    if (t * along < near) {
      // Before the near plane: with the front plane, its cap if the sphere reaches beyond it.
      if (!cut || !(along > 0) || (-b + Math.sqrt(h)) * along < near) continue;
      t = near / along;
      cap = true;
      // The cap's point's power distance to the sphere: under 0, the deeper the lower.
      const px = cx + t * dx, py = cy + t * dy, pz = cz + t * dz;
      power = px * px + py * py + pz * pz - radius * radius;
    }
    const glass = fit !== null && fit[i] < OPAQUE;
    let wins = t < bestT;
    if (t === bestT && cap && bestCap) {
      // Caps on the plane: an opaque one before a translucent one; among opaque ones the least power; among
      // translucent ones the first drawn (the lower index, kept).
      wins = glass !== bestGlass ? !glass : !glass && power < bestPower;
    } else if (t === bestT) {
      wins = power < bestPower;
    }
    if (wins) {
      bestT = t;
      bestPower = power;
      bestCap = cap;
      bestGlass = glass;
      best = i;
    }
  }
  return best;
}

/**
 * How far along the ray it enters atom i's sphere (positions n × 3; atoms x, y, z, radius per atom), as pickAtom
 * measures it; Infinity when the ray misses it or the atom is hidden (radius 0).
 */
export function atomEntry(ray: Ray, positions: ArrayLike<number>, atoms: ArrayLike<number>, i: number): number {
  const radius = atoms[i * 4 + 3];
  if (!(radius > 0)) return Infinity;
  const [ox, oy, oz] = ray.origin, [dx, dy, dz] = ray.direction;
  const cx = ox - positions[i * 3], cy = oy - positions[i * 3 + 1], cz = oz - positions[i * 3 + 2];
  const b = cx * dx + cy * dy + cz * dz;
  const h = b * b - (cx * cx + cy * cy + cz * cz - radius * radius);
  return h < 0 ? Infinity : -b - Math.sqrt(h);
}

/** Where the world point p is drawn, in CSS pixels from the canvas's top-left; null when not in front of the near plane. */
export function screenPosition(camera: Camera, p: ArrayLike<number>, width: number, height: number,
                               aspect: number): [number, number] | null {
  const r = rows(camera);
  const t = camera.target;
  const v: Vec3 = [p[0] - t[0], p[1] - t[1], p[2] - t[2]];
  const x = r[0][0] * v[0] + r[0][1] * v[1] + r[0][2] * v[2];
  const y = r[1][0] * v[0] + r[1][1] * v[1] + r[1][2] * v[2];
  const depth = camera.distance - (r[2][0] * v[0] + r[2][1] * v[1] + r[2][2] * v[2]);
  const [near, far] = camera.clip();
  if (!(depth >= near) || near >= far) return null; // near ≥ far (a front plane beyond far): nothing is drawn
  const tan = Math.tan(camera.fovY / 2);
  return [(x / (depth * tan * aspect) + 1) / 2 * width, (1 - y / (depth * tan)) / 2 * height];
}
