// What is drawn nearest a point of the canvas that is on nothing, measured on the canvas, in CSS pixels, to its edge: a
// sphere's silhouette, that of each half of a stick or of a dash (a cylinder with flat ends, which a whole stick's atoms
// cover) or an edge of a mesh's triangles; of each only what the near and far planes leave and the canvas holds. A round
// outline is taken as one of many sides. One pass over all of it, no ray. Pure.
import type { Camera } from "./camera.ts";
import type { CartoonMesh } from "./cartoon.ts";
import { cross, normalize, type Vec3 } from "./math.ts";
import { rows } from "./pick.ts";
import { eachStick, type StickScene } from "./pick_sticks.ts";

/** The point asked about, in CSS pixels from the top-left of a canvas of CSS size width × height, drawn with this aspect
 * (the render targets' width / height). */
export interface CanvasPoint {
  x: number;
  y: number;
  width: number;
  height: number;
  aspect: number;
}

/** What is drawn: the scene, its atoms (x, y, z, radius each, 0 hidden), their stick radii (null: no sticks), the meshes. */
export interface Drawn {
  scene: StickScene;
  atoms: ArrayLike<number>;
  sticks: ArrayLike<number> | null;
  meshes: readonly Pick<CartoonMesh, "positions" | "indices" | "residues">[];
}

/** What is nearest: an atom, by its sphere or its half of a stick, or a residue, by a mesh's vertex. */
export interface Nearest {
  kind: "atom" | "residue";
  index: number;
}

/** A corner of a flat face, as the camera has it: to the right, up, its depth; and the atom or the residue it is of. */
type Corner = [number, number, number, number];

/** Pixels: two things whose distances differ by less are as near. */
const EVEN = 1e-6;
/** How far, in pixels, an outline's sides may pass inside the round one; and the fewest and the most sides it is given. */
const SAG = 0.01, FEWEST = 12, MOST = 360;

/** What of a convex face lies on this side of a plane of one depth (1 beyond it, −1 before it), the cut an edge of it. */
function cutAt(corners: Corner[], plane: number, side: 1 | -1): Corner[] {
  const inside = (corner: Corner) => side * (corner[2] - plane) >= 0;
  if (corners.every(inside)) return corners;
  const kept: Corner[] = [];
  corners.forEach((corner, k) => {
    const next = corners[(k + 1) % corners.length];
    if (inside(corner)) kept.push(corner);
    if (inside(corner) === inside(next)) return;
    const [from, to] = inside(corner) ? [corner, next] : [next, corner]; // the crossing is of what the corner kept is
    const f = (plane - from[2]) / (to[2] - from[2]);
    kept.push([from[0] + f * (to[0] - from[0]), from[1] + f * (to[1] - from[1]), plane, from[3]]);
  });
  return kept;
}

/** Two unit vectors across this unit one, and across each other. */
function acrossOf(axis: Vec3): [Vec3, Vec3] {
  const u = normalize(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [u, cross(axis, u)];
}

/** The corners of a circle of so many sides about `middle`, on the plane of the unit vectors u and v, all of `which`. */
function circle(middle: Vec3, [u, v]: [Vec3, Vec3], radius: number, sides: number, which: number): Corner[] {
  return Array.from({ length: sides }, (_, k) => {
    const c = radius * Math.cos(2 * Math.PI * k / sides), s = radius * Math.sin(2 * Math.PI * k / sides);
    return [middle[0] + c * u[0] + s * v[0], middle[1] + c * u[1] + s * v[1], middle[2] + c * u[2] + s * v[2], which];
  });
}

/** The nearest thing drawn no farther than `margin` pixels from the point, or null; on a tie an atom, a stick, then the
 * meshes in their order. */
export function pickNear(camera: Camera, at: CanvasPoint, drawn: Drawn, margin: number): Nearest | null {
  const { scene, atoms, sticks, meshes } = drawn, p = scene.positions, r = rows(camera), eye = camera.target;
  const [near, far] = camera.clip(), cut = camera.front !== null;
  if (near >= far) return null;
  // The picture lies on the plane at depth 1 from the eye: x to the right and y up there, this many pixels to each unit.
  const tan = Math.tan(camera.fovY / 2), wide = at.width / (2 * tan * at.aspect), high = at.height / (2 * tan);
  const px = (at.x - at.width / 2) / wide, py = (at.height / 2 - at.y) / high;
  /** A point of the world as the camera has it: to the right, up, and its depth. */
  const seen = (x: number, y: number, z: number, out: Vec3): Vec3 => {
    const dx = x - eye[0], dy = y - eye[1], dz = z - eye[2];
    out[0] = r[0][0] * dx + r[0][1] * dy + r[0][2] * dz;
    out[1] = r[1][0] * dx + r[1][1] * dy + r[1][2] * dz;
    out[2] = camera.distance - (r[2][0] * dx + r[2][1] * dy + r[2][2] * dz);
    return out;
  };
  let best = Infinity, kind: Nearest["kind"] = "atom", index = -1;
  const offer = (gap: number, what: Nearest["kind"], which: number) => {
    if (!(gap <= margin) || gap >= best - EVEN) return;
    best = gap;
    kind = what;
    index = which;
  };

  let first = 0, last = 1; // the part of an edge that the canvas holds, from 0 to 1 along it
  /** Keep of that part what lies from `low` to `high` on one axis, where the edge starts at `from` and goes `by`. */
  const hold = (from: number, by: number, low: number, high: number) => {
    if (by === 0) {
      if (from < low || from > high) last = -1;
      return;
    }
    const s = (low - from) / by, t = (high - from) / by;
    first = Math.max(first, Math.min(s, t));
    last = Math.min(last, Math.max(s, t));
  };
  /** Offer the edge between two places, in pixels from the point, y up, each of an atom or a residue: the nearer one's. */
  const edge = (x0: number, y0: number, which0: number, x1: number, y1: number, which1: number, what: Nearest["kind"]) => {
    const dx = x1 - x0, dy = y1 - y0, long2 = dx * dx + dy * dy;
    first = 0;
    last = 1;
    hold(x0, dx, -at.x, at.width - at.x);
    hold(y0, dy, at.y - at.height, at.y);
    if (first > last) return; // off the canvas
    const f = long2 > 0 ? Math.min(Math.max(-(x0 * dx + y0 * dy) / long2, first), last) : 0;
    offer(Math.hypot(x0 + f * dx, y0 + f * dy), what, f < 0.5 ? which0 : which1);
  };
  /** Offer the edges of what the planes leave of a convex face. Those of a solid's faces hold its outline: the rest of them
   * lie within it, so none is nearer to a point outside. */
  const face = (corners: Corner[], what: Nearest["kind"]) => {
    const kept = cutAt(cutAt(corners, near, 1), far, -1);
    kept.forEach(([x0, y0, z0, which0], k) => {
      const [x1, y1, z1, which1] = kept[(k + 1) % kept.length];
      edge((x0 / z0 - px) * wide, (y0 / z0 - py) * high, which0, (x1 / z1 - px) * wide, (y1 / z1 - py) * high, which1, what);
    });
  };

  /** Whether all within `radius` of the segment a to b is surely farther than what counts: by the box that holds it. */
  const beyond = (a: Vec3, b: Vec3, radius: number): boolean => {
    const front = Math.max(Math.min(a[2], b[2]) - radius, near), back = Math.min(Math.max(a[2], b[2]) + radius, far);
    if (front > back) return true;
    const beside = (k: 0 | 1, from: number) => {
      const low = Math.min(a[k], b[k]) - radius, high = Math.max(a[k], b[k]) + radius;
      return Math.max(low / (low > 0 ? back : front) - from, from - high / (high > 0 ? front : back));
    };
    return Math.max(beside(0, px) * wide, beside(1, py) * high) > Math.min(best, margin);
  };
  /** How many sides the outline of something this round, its middle at this depth, is given. */
  const sidesOf = (radius: number, depth: number): number => {
    const across = radius / Math.max(depth - radius, near) * Math.max(wide, high);
    return Math.min(Math.max(Math.ceil(Math.PI * Math.sqrt(across / (2 * SAG))), FEWEST), MOST);
  };

  /** Offer a ball by its outline: the circle where rays touch it, and those where the planes cut it. */
  const ball = (middle: Vec3, radius: number, atom: number) => {
    const [x, y, z] = middle;
    if ((!cut && !(z >= near)) || beyond(middle, middle, radius)) return; // not drawn, or too far
    // Without the front plane, what the near one opens shows nothing: a point there is not beside it.
    if (!cut && (px * near - x) ** 2 + (py * near - y) ** 2 + (near - z) ** 2 < radius * radius) return;
    const sides = sidesOf(radius, z), away = Math.hypot(x, y, z), part = 1 - (radius / away) ** 2;
    if (part > 0) {
      face(circle([x * part, y * part, z * part], acrossOf([x / away, y / away, z / away]), radius * Math.sqrt(part), sides, atom),
        "atom");
    }
    for (const plane of cut ? [near, far] : [far]) {
      const across2 = radius * radius - (plane - z) ** 2;
      if (across2 > 0) face(circle([x, y, plane], [[1, 0, 0], [0, 1, 0]], Math.sqrt(across2), sides, atom), "atom");
    }
  };
  /** Offer a cylinder with flat ends, from a to b, by its faces. */
  const cylinder = (a: Vec3, b: Vec3, radius: number, atom: number) => {
    if (beyond(a, b, radius)) return;
    const across = acrossOf(normalize([b[0] - a[0], b[1] - a[1], b[2] - a[2]])), sides = sidesOf(radius, Math.min(a[2], b[2]));
    const start = circle(a, across, radius, sides, atom), end = circle(b, across, radius, sides, atom);
    face(start, "atom");
    face(end, "atom");
    for (let k = 0; k < sides; k++) {
      const next = (k + 1) % sides;
      face([start[k], start[next], end[next], end[k]], "atom");
    }
  };

  const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0];
  const count = Math.min(p.length / 3, atoms.length / 4);
  for (let i = 0; i < count; i++) {
    const radius = atoms[i * 4 + 3];
    if (radius > 0) ball(seen(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], a), radius, i);
  }

  if (sticks) eachStick(scene, atoms, sticks, ({ start, axis, long, radius, i, j, dash }) => {
    seen(start[0], start[1], start[2], a);
    seen(start[0] + axis[0] * long, start[1] + axis[1] * long, start[2] + axis[2] * long, b);
    if (!cut) {
      if (!(a[2] >= near && b[2] >= near)) return; // not drawn
      // What the near plane opens shows nothing, as of a ball.
      const x = px * near - a[0], y = py * near - a[1], z = near - a[2];
      const s = (x * (b[0] - a[0]) + y * (b[1] - a[1]) + z * (b[2] - a[2])) / long;
      if (s >= 0 && s <= long && x * x + y * y + z * z - s * s < radius * radius) return;
    }
    if (dash) {
      cylinder(a, b, radius, i);
      return;
    }
    const middle: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    cylinder(a, middle, radius, i);
    cylinder(middle, b, radius, j);
  });

  for (const { positions, indices, residues } of meshes) {
    /** Each vertex on the canvas, in pixels from the point, and its depth. */
    const n = positions.length / 3, flat = new Float32Array(n * 3);
    for (let v = 0; v < n; v++) {
      seen(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2], a);
      flat[v * 3] = (a[0] / a[2] - px) * wide;
      flat[v * 3 + 1] = (a[1] / a[2] - py) * high;
      flat[v * 3 + 2] = a[2];
    }
    const inside = (v: number) => flat[v * 3 + 2] >= near && flat[v * 3 + 2] <= far;
    const corner = (v: number): Corner => [...seen(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2], a), residues[v]];
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const u = indices[t], v = indices[t + 1], w = indices[t + 2];
      if (!(inside(u) && inside(v) && inside(w))) {
        const du = flat[u * 3 + 2], dv = flat[v * 3 + 2], dw = flat[w * 3 + 2];
        if (Math.max(du, dv, dw) >= near && Math.min(du, dv, dw) <= far) face([corner(u), corner(v), corner(w)], "residue");
        continue;
      }
      const ux = flat[u * 3], uy = flat[u * 3 + 1], vx = flat[v * 3], vy = flat[v * 3 + 1];
      const wx = flat[w * 3], wy = flat[w * 3 + 1], reach = Math.min(best, margin);
      if ((ux > reach && vx > reach && wx > reach) || (ux < -reach && vx < -reach && wx < -reach)
        || (uy > reach && vy > reach && wy > reach) || (uy < -reach && vy < -reach && wy < -reach)) continue;
      edge(ux, uy, residues[u], vx, vy, residues[v], "residue");
      edge(vx, vy, residues[v], wx, wy, residues[w], "residue");
      edge(wx, wy, residues[w], ux, uy, residues[u], "residue");
    }
  }
  return index < 0 ? null : { kind, index };
}
