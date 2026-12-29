// Picking the sticks: which are drawn, and where a ray first meets one, as gpu/shaders/cylinders.wgsl draws them: the
// scene's whole sticks and a metal's rods of glass, open tubes that their atoms' spheres close, and the dashes of its
// partial bonds, each closed and wholly of the atom of the half it lies on. Pure.
import { pairKey } from "./bond_edits.ts";
import { glassOf, sticksOf } from "./coordination.ts";
import type { Vec3 } from "./math.ts";
import type { Ray } from "./pick.ts";
import type { Scene } from "./scene.ts";

/** The shader's own, of these names: the longest stick drawn unless put by hand (Å), a rod's share of a stick's radius,
 * and a partial bond's dashes, their gaps (Å) and how many lie on each half. */
export const LONGEST_BOND = 6;
export const ROD_RADIUS = 0.6;
export const DASH = 0.15, DASH_GAP = 0.12, DASHES_A_HALF = 7;

/** An atom is opaque at this opacity, translucent under it (core/pick.ts's OPAQUE). */
const OPAQUE = 1;

/** What of a scene says its sticks. */
export type StickScene = Pick<Scene, "positions" | "bonds" | "coordination" | "partial" | "asked" | "elements">;

/** A stick drawn, or a dash of one: a cylinder from `start` along the unit `axis`, this long and of this radius (Å). */
export interface Stick {
  start: Vec3;
  axis: Vec3;
  long: number;
  radius: number;
  /** The atoms of its first and second halves; of a dash, twice the one it is of. */
  i: number;
  j: number;
  /** Whether it is a dash, whose flat ends are drawn; and whether a rod of glass, never opaque. */
  dash: boolean;
  rod: boolean;
}

/** The atom of the half that lies `s` along a stick this long, whose first half is of i and whose second is of j. */
function halfOf(s: number, long: number, i: number, j: number): number {
  return s < long / 2 ? i : j;
}

/**
 * Every stick drawn, in the order drawn: the whole ones, then the partial ones' dashes. `atoms` are x, y, z, radius
 * each (radius 0: hidden), `radii` the stick radius of each. One object is given each time, changed: keep none of it.
 */
export function eachStick(scene: StickScene, atoms: ArrayLike<number>, radii: ArrayLike<number>,
                          visit: (stick: Stick) => void): void {
  const p = scene.positions, { partial, asked } = scene;
  const stick: Stick = { start: [0, 0, 0], axis: [0, 0, 0], long: 0, radius: 0, i: 0, j: 0, dash: false, rod: false };
  const { start, axis } = stick;
  let byHand: Set<string> | null = null;
  const isAsked = (i: number, j: number): boolean => {
    if (!byHand) {
      byHand = new Set();
      for (let k = 0; asked && k < asked.length; k += 2) byHand.add(pairKey(asked[k], asked[k + 1]));
    }
    return byHand.has(pairKey(i, j));
  };
  /** The whole stick between i and j into `stick`; false when it is not drawn. */
  const between = (i: number, j: number, rod: boolean): boolean => {
    if (!(atoms[i * 4 + 3] > 0) || !(atoms[j * 4 + 3] > 0)) return false;
    const radius = Math.min(radii[i], radii[j]) * (rod ? ROD_RADIUS : 1);
    if (!(radius > 0)) return false;
    const x = p[j * 3] - p[i * 3], y = p[j * 3 + 1] - p[i * 3 + 1], z = p[j * 3 + 2] - p[i * 3 + 2];
    const long = Math.sqrt(x * x + y * y + z * z);
    if (!(long >= 1e-4) || (long > LONGEST_BOND && !isAsked(i, j))) return false;
    for (let k = 0; k < 3; k++) start[k] = p[i * 3 + k];
    axis[0] = x / long;
    axis[1] = y / long;
    axis[2] = z / long;
    stick.long = long;
    stick.radius = radius;
    stick.i = i;
    stick.j = j;
    stick.rod = rod;
    stick.dash = false;
    return true;
  };
  const whole = sticksOf(scene), glass = glassOf(scene);
  for (let k = 0; k < whole.length; k += 2) {
    if (between(whole[k], whole[k + 1], glass !== null && glass[k / 2] !== 0)) visit(stick);
  }
  for (let k = 0; partial && k < partial.length; k += 2) {
    const i = partial[k], j = partial[k + 1];
    if (!between(i, j, false)) continue;
    // From the middle outward, a gap in the middle; stretched alike when they end short of the atoms, cut at them.
    const reach = stick.long / 2, stretch = Math.max(1, reach / (DASHES_A_HALF * (DASH + DASH_GAP) - DASH_GAP / 2));
    stick.dash = true;
    for (let n = 0; n < DASHES_A_HALF; n++) {
      const from = (DASH_GAP / 2 + n * (DASH + DASH_GAP)) * stretch, to = Math.min(from + DASH * stretch, reach);
      if (from >= to) break;
      stick.long = to - from;
      for (const own of [i, j]) {
        const at = reach + (own === i ? -to : from);
        for (let c = 0; c < 3; c++) start[c] = p[i * 3 + c] + axis[c] * at;
        stick.i = stick.j = own;
        visit(stick);
      }
    }
  }
}

/** Where a ray first meets something drawn, and the atom that is picked there. */
export interface Hit {
  atom: number;
  /** How far along the ray. */
  distance: number;
  /** Whether it is a cap on the front plane, its point's power distance then (common.wgsl's cutDepth: the deeper in the
   * solid the lower), and whether it is translucent. */
  cap: boolean;
  power: number;
  glass: boolean;
}

/**
 * Whether hit a is drawn before hit b, b before a in the order drawn: the nearer; of two caps on the plane, an opaque one
 * before a translucent one, of two opaque ones that the point lies deepest in. On a tie b stays.
 */
export function before(a: Hit, b: Hit): boolean {
  if (a.distance !== b.distance) return a.distance < b.distance;
  if (!a.cap || !b.cap) return false;
  return a.glass !== b.glass ? b.glass : !a.glass && a.power < b.power;
}

/** What of the camera a ray is cast with: the near plane's depth and the view direction (a unit vector), and whether the
 * near plane is the front plane, which cuts what it passes through. */
export interface Planes {
  near: number;
  forward: Vec3;
  cut: boolean;
}

/** Where along the ray (Å) the stick is met, or −1; `met` is then given the rest. */
function meet(stick: Stick, ray: Ray, plane: number, cut: boolean, met: { s: number; cap: boolean; power: number }): number {
  const { origin: o, direction: d } = ray, { start, axis: u, long, radius } = stick, r2 = radius * radius;
  const x = o[0] - start[0], y = o[1] - start[1], z = o[2] - start[2];
  const du = d[0] * u[0] + d[1] * u[1] + d[2] * u[2], ou = x * u[0] + y * u[1] + z * u[2];
  const od = x * d[0] + y * d[1] + z * d[2], oo = x * x + y * y + z * z;
  /** How far from the axis, squared, the ray is at t, where it lies s along it. */
  const across = (t: number, s: number) => oo + 2 * t * od + t * t - s * s;
  met.cap = false;
  met.power = 0;
  if (cut) {
    // Where the ray meets the plane inside the solid, all before is cut away: the cap.
    const s = ou + plane * du, off = across(plane, s);
    if (s >= 0 && s <= long && off <= r2) {
      met.s = s;
      met.cap = true;
      met.power = off - r2;
      return plane;
    }
  }
  if (stick.dash && Math.abs(du) >= 1e-6) {
    // The flat end turned to the eye: a ray that crosses it enters there, or before the plane, and then not at all.
    const s = du > 0 ? 0 : long, t = (s - ou) / du;
    if (across(t, s) <= r2) {
      met.s = s;
      return t >= plane ? t : -1;
    }
  }
  const a = 1 - du * du, b = od - ou * du, h = b * b - a * (oo - ou * ou - r2);
  if (a < 1e-8 || !(h >= 0)) return -1;
  const t = (-b - Math.sqrt(h)) / a;
  met.s = ou + t * du;
  return t >= plane && met.s >= 0 && met.s <= long ? t : -1;
}

/**
 * The stick the ray meets first, picked by the atom of the half it is met on; null when it meets none. `atoms` and `radii`
 * as eachStick takes them; `opacities`, one per atom (null, or not one per atom: all opaque), tell the caps of the opaque
 * halves from the translucent ones'.
 */
export function pickStick(ray: Ray, scene: StickScene, atoms: ArrayLike<number>, radii: ArrayLike<number>,
                          { near, forward, cut }: Planes, opacities: ArrayLike<number> | null = null): Hit | null {
  const [dx, dy, dz] = ray.direction, along = dx * forward[0] + dy * forward[1] + dz * forward[2];
  if (!(along > 0)) return null;
  const plane = near / along, fit = opacities && opacities.length === atoms.length / 4 ? opacities : null;
  const met = { s: 0, cap: false, power: 0 };
  /** The depth of the stick's point s along it. */
  const depthAt = ({ start, axis }: Stick, s: number) => (start[0] + s * axis[0] - ray.origin[0]) * forward[0]
    + (start[1] + s * axis[1] - ray.origin[1]) * forward[1] + (start[2] + s * axis[2] - ray.origin[2]) * forward[2];
  let best: Hit | null = null;
  eachStick(scene, atoms, radii, (stick) => {
    const distance = meet(stick, ray, plane, cut, met);
    if (distance < 0 || (best && distance > best.distance)) return;
    // Without the front plane, one with an end before the near plane is not drawn.
    if (!cut && !(depthAt(stick, 0) >= near && depthAt(stick, stick.long) >= near)) return;
    const atom = halfOf(met.s, stick.long, stick.i, stick.j);
    const hit = { atom, distance, cap: met.cap, power: met.power, glass: stick.rod || (fit !== null && fit[atom] < OPAQUE) };
    if (!best || before(hit, best)) best = hit;
  });
  return best;
}
