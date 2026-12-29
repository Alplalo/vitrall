// The place of an object: the one rigid motion that puts it somewhere else than where its file, its frame, its wrapping
// and its fit have it. An object's own scene goes on holding its own positions; the scene installed holds each object's
// placed (`placed`, the one function that applies a place: composeScenes and placeObjects, placeFrame of
// core/layout.ts, and the periodic box's corners go through it). Pure: no DOM, nothing of the session here.
import { applyFit, type Fit } from "./fit.ts";
import type { Quat, Vec3 } from "./math.ts";
import type { Scene } from "./scene.ts";

/** A rigid motion, x' = R x + t: t in Å, R that of the unit quaternion x, y, z, w (w never negative, as `view` writes
 * one). Never changed once made. */
export interface Place {
  readonly translation: Readonly<Vec3>;
  readonly rotation: Readonly<Quat>;
  /** Present for one that lays the object on another (`superpose`, session/laid.ts). */
  readonly laid?: Laid;
}

/** What a place lays its object on: the id of the other, and, when `superpose` found the place, what it answered after
 * the two names. */
export interface Laid {
  readonly on: number;
  readonly said?: string;
}

/** How far from 1 the length of a quaternion made a unit one may be left by the rounding: it is then a unit one already,
 * so that a place read back from what it was written as is the very same numbers. */
const UNIT = 1e-14;

/** The place of this translation and the rotation of this quaternion, made a unit one; null for one of no length. */
export function placeOf(translation: Readonly<Vec3>, quaternion: Readonly<Quat>): Place | null {
  let q = [...quaternion];
  if (!(Math.abs(Math.hypot(...q) - 1) <= UNIT)) {
    // By its largest component first: none overflows, nor underflows, as its length is taken.
    const largest = Math.max(...q.map(Math.abs));
    if (largest === 0) return null;
    q = q.map((c) => c / largest);
    const length = Math.hypot(...q);
    q = q.map((c) => c / length);
  }
  const [x, y, z, w] = q.map((c) => (q[3] < 0 ? -c : c) + 0), [tx, ty, tz] = translation; // + 0: never a negative zero
  return { translation: [tx + 0, ty + 0, tz + 0], rotation: [x, y, z, w] };
}

/** Whether two places (none: undefined) are the same numbers, laid on the same object, if any, with the same answer. */
export function samePlace(a: Place | undefined, b: Place | undefined): boolean {
  if (a === b) return true;
  return a !== undefined && b !== undefined && a.translation.every((v, k) => v === b.translation[k])
    && a.rotation.every((v, k) => v === b.rotation[k]) && a.laid?.on === b.laid?.on && a.laid?.said === b.laid?.said;
}

/** The place alone, laid on nothing: the very one given when it is so. */
export function unlaid(place: Place): Place {
  return place.laid ? { translation: place.translation, rotation: place.rotation } : place;
}

/** The place as a motion of positions. */
function motionOf({ translation: [tx, ty, tz], rotation: [x, y, z, w] }: Place): Fit {
  return { rotation: [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], translation: [tx, ty, tz] };
}

/** An object's own positions (x, y, z per atom) where its place puts them: new ones, or, without a place, the very ones
 * given. */
export function placed(own: Float32Array, place: Place | undefined): Float32Array {
  return place ? applyFit(own, motionOf(place)) : own;
}

/** The bounds of these scenes together, each where its place puts it: those of its header without a place, else of its
 * atoms placed (one at no number left out). */
export function placedBounds(parts: readonly { readonly scene: Scene; readonly place?: Place }[]):
  Scene["header"]["bounds"] {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const take = (at: ArrayLike<number>, from: number) => {
    for (let k = 0; k < 3; k++) {
      const v = at[from + k];
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  };
  for (const { scene, place } of parts) {
    if (!place) for (const corner of scene.header.bounds) take(corner, 0);
    else {
      const at = placed(scene.positions, place);
      for (let i = 0; i < scene.header.atoms; i++) take(at, i * 3);
    }
  }
  return [lo, hi];
}
