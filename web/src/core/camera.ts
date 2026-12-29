// An orbiting camera: it looks at a target from a distance, turned by a rotation.
import { type Mat4, type Quat, type Vec3, multiply, perspective, quatAxisAngle, quatMatrix, quatMultiply,
  quatNormalize, transformPoint, translation } from "./math.ts";

/** The camera's first rotation, from the front: x to the right, y up. Each scene opened starts from it. */
export const FIRST_ROTATION: Quat = [0, 0, 0, 1];

/** The least about a sphere framed alone, in Å: an atom by itself is seen with room about it. */
const LONE = 4;
/** How far off the picture's middle, of its side, spheres are framed so that the target is the same for every shape of it. */
const OFF = 0.01;

export class Camera {
  target: Vec3 = [0, 0, 0];
  distance = 50;
  rotation: Quat = [...FIRST_ROTATION];
  fovY = (30 * Math.PI) / 180;
  /** Radius of the scene around the target: sets the clipping planes. */
  extent = 25;
  /** Bumped on every change: views that accumulate samples restart from zero. */
  version = 0;
  /**
   * Bumped together with `version` by every change the camera makes itself (a turn, a roll, a zoom, a pan, a framing,
   * the front plane). Code elsewhere that bumps `version` to redraw after a scene change leaves it alone, so a version
   * step larger than the moves step means something besides the camera changed.
   */
  moves = 0;
  /**
   * The front clipping plane: its distance (Å) in front of the target, along the view axis, or null for none. It moves
   * with the camera, so orbiting keeps the cut around the target; a zoom and every new framing (fit, frame) clear it.
   */
  front: number | null = null;

  /** Set the front clipping plane (Å in front of the target), or remove it (null). */
  setFront(front: number | null): void {
    this.front = front;
    this.version++;
    this.moves++;
  }

  fit(lo: Vec3, hi: Vec3): void {
    this.front = null;
    this.target = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const r = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
    this.extent = Math.max(r, 1);
    this.distance = this.extent / Math.sin(this.fovY / 2) * 0.9;
    this.version++;
    this.moves++;
  }

  /** Look at a box from the current direction, as close as possible with all of it in view. */
  frame(lo: Vec3, hi: Vec3, aspect: number, margin = 1.06): void {
    this.fit(lo, hi);
    const r = quatMatrix(this.rotation);
    const tanY = Math.tan(this.fovY / 2) / margin;
    const tanX = tanY * aspect;
    let distance = 0;
    for (let i = 0; i < 8; i++) {
      const corner: Vec3 = [(i & 1 ? hi[0] : lo[0]) - this.target[0], (i & 2 ? hi[1] : lo[1]) - this.target[1],
        (i & 4 ? hi[2] : lo[2]) - this.target[2]];
      const [x, y, z] = transformPoint(r, corner);
      distance = Math.max(distance, z + Math.abs(x) / tanX, z + Math.abs(y) / tanY);
    }
    this.distance = Math.max(distance, 0.5);
    this.version++;
    this.moves++;
  }

  /**
   * Look at spheres (x, y, z and radius each, flat; at least one) from the current direction, as near as having them all in
   * view allows, in the middle of the picture both ways, to OFF of its side. One alone is given LONE Å about it.
   */
  frameSpheres(spheres: ArrayLike<number>, aspect: number, margin = 1.1): void {
    const n = Math.floor(spheres.length / 4), m = quatMatrix(this.rotation);
    const at = [new Float64Array(n), new Float64Array(n), new Float64Array(n)], r = new Float64Array(n);
    let behind = Infinity, before = -Infinity;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        at[k][i] = m[k] * spheres[i * 4] + m[k + 4] * spheres[i * 4 + 1] + m[k + 8] * spheres[i * 4 + 2];
      }
      r[i] = n === 1 ? Math.max(spheres[3], LONE) : spheres[i * 4 + 3];
      behind = Math.min(behind, at[2][i] - r[i]);
      before = Math.max(before, at[2][i] + r[i]);
    }
    const tanY = Math.tan(this.fovY / 2) / margin, tans = [tanY * aspect, tanY], z = at[2];
    /** How far the spheres reach on an axis (0 across, 1 up) to either side of the line of sight at `from`, as tangents. */
    const sides = (axis: number, from: number, eye: number): [number, number] => {
      const v = at[axis];
      let above = -Infinity, below = -Infinity;
      for (let i = 0; i < n; i++) {
        const x = v[i] - from, d = eye - z[i], reach = r[i] * Math.sqrt(x * x + d * d - r[i] * r[i]), over = d * d - r[i] * r[i];
        above = Math.max(above, (x * d + reach) / over);
        below = Math.max(below, (reach - x * d) / over);
      }
      return [above, below];
    };
    /** The middle, across and up, of a picture of these half sides (tangents), the eye as near as it can be. */
    const middleOf = (halves: readonly number[]): number[] => {
      // On each axis, the two planes through the eye that hold every sphere: where they meet is its nearest eye.
      const nearest = halves.map((t, axis) => {
        const v = at[axis], slant = Math.sqrt(1 + t * t);
        let above = -Infinity, below = -Infinity;
        for (let i = 0; i < n; i++) {
          above = Math.max(above, z[i] + (v[i] + r[i] * slant) / t);
          below = Math.max(below, z[i] + (r[i] * slant - v[i]) / t);
        }
        return { eye: (above + below) / 2, middle: (above - below) * t / 2 };
      });
      const eye = Math.max(nearest[0].eye, nearest[1].eye);
      return nearest.map((own, axis) => {
        if (own.eye === eye) return own.middle;
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < n; i++) {
          lo = Math.min(lo, at[axis][i] - r[i]);
          hi = Math.max(hi, at[axis][i] + r[i]);
        }
        for (let step = 0; step < 32; step++) {
          const from = (lo + hi) / 2, [above, below] = sides(axis, from, eye);
          if (above > below) lo = from;
          else hi = from;
        }
        return (lo + hi) / 2;
      });
    };
    /** The nearest eye that has every sphere in this picture, its middle there. */
    const eyeAt = (middle: readonly number[]): number => {
      let eye = -Infinity;
      tans.forEach((t, axis) => {
        const v = at[axis], slant = Math.sqrt(1 + t * t);
        for (let i = 0; i < n; i++) eye = Math.max(eye, z[i] + (Math.abs(v[i] - middle[axis]) + r[i] * slant) / t);
      });
      return eye;
    };
    // The middle of a square picture where it is this one's too, to OFF of its side: the front plane is told from the
    // target, so the same lines run for a picture of another shape cut the same.
    let middle = middleOf([tanY, tanY]), eye = eyeAt(middle);
    if (tans.some((t, axis) => {
      const [above, below] = sides(axis, middle[axis], eye);
      return Math.abs(above - below) > 4 * OFF * t;
    })) {
      middle = middleOf(tans);
      eye = eyeAt(middle);
    }
    /** How far the farthest of the spheres reaches from the line of sight's point at this depth. */
    const reachFrom = (depth: number): number => {
      let reach = 0;
      for (let i = 0; i < n; i++) {
        const dx = at[0][i] - middle[0], dy = at[1][i] - middle[1], dz = z[i] - depth;
        reach = Math.max(reach, Math.sqrt(dx * dx + dy * dy + dz * dz) + r[i]);
      }
      return reach;
    };
    // The target is where that is least: turned about it they stay nearest, and the plane before them is as near as it can be.
    for (let step = 0; step < 64; step++) {
      const third = (before - behind) / 3;
      if (reachFrom(behind + third) > reachFrom(before - third)) behind += third;
      else before -= third;
    }
    const depth = (behind + before) / 2;
    this.front = null;
    this.target = [0, 1, 2].map((k) => m[k * 4] * middle[0] + m[k * 4 + 1] * middle[1] + m[k * 4 + 2] * depth) as Vec3;
    this.distance = Math.max(eye - depth, 0.5);
    this.extent = Math.max(reachFrom(depth), 1);
    this.version++;
    this.moves++;
  }

  /**
   * Whether all that is drawn of the atoms `first` to `end` (all of them by default) is in a picture of this aspect, by
   * their centres (`positions`, x, y, z each): those whose radius (the 4th of x, y, z, r in `radii`) is above 0 are
   * within the picture's sides and between the clipping planes (clip(), the front plane among them), which must have
   * taken in what is asked about (`extent`). True when none is drawn.
   */
  sees(positions: ArrayLike<number>, radii: ArrayLike<number>, aspect: number, first = 0, end = radii.length / 4): boolean {
    const r = quatMatrix(this.rotation), t = this.target;
    const tanY = Math.tan(this.fovY / 2), tanX = tanY * aspect, [near, far] = this.clip();
    for (let i = first; i < end; i++) {
      if (!(radii[i * 4 + 3] > 0)) continue;
      const dx = positions[i * 3] - t[0], dy = positions[i * 3 + 1] - t[1], dz = positions[i * 3 + 2] - t[2];
      const x = r[0] * dx + r[4] * dy + r[8] * dz, y = r[1] * dx + r[5] * dy + r[9] * dz;
      const z = r[2] * dx + r[6] * dy + r[10] * dz, depth = this.distance - z;
      if (!(depth >= near && depth <= far && Math.abs(x) <= depth * tanX && Math.abs(y) <= depth * tanY)) return false;
    }
    return true;
  }

  view(): Mat4 {
    const t = this.target;
    // world -> camera: translate target to origin, rotate, push back along -z.
    return multiply(translation([0, 0, -this.distance]), multiply(quatMatrix(this.rotation), translation([-t[0], -t[1], -t[2]])));
  }

  /**
   * The near and far planes' depths; with the front plane, the near one moves forward to it when it lies beyond, the
   * far one unchanged. A plane at or beyond the far one gives near ≥ far: an empty range, nothing drawn or picked.
   */
  clip(): [number, number] {
    let near = Math.max(this.distance - this.extent * 1.2, this.distance * 0.01, 0.05);
    const far = this.distance + this.extent * 1.2;
    if (this.front !== null) near = Math.max(near, this.distance - this.front);
    return [near, far];
  }

  projection(aspect: number): Mat4 {
    const [near, far] = this.clip();
    if (near < far) return perspective(this.fovY, aspect, near, far);
    // The empty range: every point before the eye goes to a depth beyond 2, past the far plane, so every primitive is
    // clipped; the matrix stays invertible.
    const m = perspective(this.fovY, aspect, near, near * 2);
    m[10] = -2;
    m[14] = near;
    return m;
  }

  /** Turn by a drag of (dx, dy) pixels on a viewport of the given height. */
  orbit(dx: number, dy: number, height: number): void {
    const angle = (Math.hypot(dx, dy) / height) * Math.PI;
    if (angle === 0) return;
    const turn = quatAxisAngle([dy, dx, 0], angle);
    this.rotation = quatNormalize(quatMultiply(turn, this.rotation));
    this.version++;
    this.moves++;
  }

  /** Turn to this rotation (`orient`), keeping the target, the distance and the front plane. */
  setRotation(rotation: Quat): void {
    this.rotation = quatNormalize(rotation);
    this.version++;
    this.moves++;
  }

  /** Roll around the line of sight. */
  roll(angle: number): void {
    this.rotation = quatNormalize(quatMultiply(quatAxisAngle([0, 0, 1], angle), this.rotation));
    this.version++;
    this.moves++;
  }

  /** Move closer or farther (the mouse wheel); a zoom removes the front plane, as a new framing does. */
  zoom(factor: number): void {
    this.front = null;
    this.distance = Math.min(Math.max(this.distance * factor, 0.5), 1e5);
    this.version++;
    this.moves++;
  }

  /** Move the target in the screen plane by a drag of (dx, dy) pixels. */
  pan(dx: number, dy: number, height: number): void {
    const scale = (2 * this.distance * Math.tan(this.fovY / 2)) / height;
    const r = quatMatrix(this.rotation);
    // Screen axes in world space are the rows of the rotation (its transpose's columns).
    const right: Vec3 = [r[0], r[4], r[8]];
    const up: Vec3 = [r[1], r[5], r[9]];
    for (let i = 0; i < 3; i++) this.target[i] -= (right[i] * dx - up[i] * dy) * scale;
    this.version++;
    this.moves++;
  }
}
