// The camera as a line: the line that gives the view back, for a session saved as lines and a figure made again.
//
//   view [X Y Z QX QY QZ QW D]
//
// `view` alone answers the camera as 'view · X Y Z · QX QY QZ QW · D': X Y Z its target (three decimals), QX QY QZ QW
// its rotation, normalised, w made non-negative (five decimals), D its distance (two decimals). `view` with eight
// numbers sets the target, the rotation (normalised) and the distance exactly, keeps the front clipping plane as it
// is, computes the clipping extent afresh from the new target (the largest distance from it to what is drawn,
// host.reach), so the same line gives the same planes whatever came before, and answers the camera as `view` alone
// does (a distance above 0 never written below 0.01). The `·` separators are skipped, so the answer pasted back is a
// line `view` takes. Refused at the number: not 8 numbers, a target coordinate beyond 1 000 000 Å, a rotation of zero
// length, a distance not above 0 or beyond 1 000 000 Å. Not an undo step: the camera is not part of a step
// (history.ts). No DOM here.
import type { Camera } from "../core/camera.ts";
import type { Quat, Vec3 } from "../core/math.ts";
import type { Commands } from "./commands.ts";
import { CommandError } from "./grammar.ts";

/** What view needs of the view: the camera, read and set, and how far what is drawn reaches from a point. */
export interface ViewLineHost {
  readonly camera: Pick<Camera, "target" | "distance" | "rotation" | "extent" | "setRotation">;
  /**
   * The largest distance (Å) from this point to what is drawn (the drawn atoms' bounds, hidden atoms left out; an
   * orbital's bounds and reach; the periodic box's corners while it is shown); 0, or not a finite number, when nothing
   * is drawn (the extent is then the smallest, 1 Å).
   */
  reach(target: Vec3): number;
}

/** The smallest distance written: a positive one is never answered 0.00. */
const MIN_DISTANCE = 0.01;
/** The smallest clipping extent set, as a framing's (Camera.fit). */
const MIN_EXTENT = 1;
/** The largest target coordinate or distance taken (Å), so the answer never needs an exponent. */
export const MAX_VIEW = 1_000_000;

/** A number as `view` reads it: a decimal number, signed or not. */
const NUMBER = /^[-+−]?(\d+(\.\d*)?|\.\d+)$/;
/** The separator of the answer, skipped when the answer is pasted back. */
const SEPARATOR = "·";
/** The refusal of a line that is not eight numbers. */
const COUNT_MESSAGE = "'view' takes X Y Z QX QY QZ QW D, or nothing";
/** The refusal of a target coordinate or a distance too large. */
const RANGE_MESSAGE = `out of range: at most ${MAX_VIEW} Å`;

/** A view line read (`query`: `view` alone). */
type ViewArgs = { kind: "query" } | { kind: "set"; target: Vec3; rotation: Quat; distance: number };

/** `value` to `digits` decimals, never written as a negative zero. */
export function fixed(value: number, digits: number): string {
  const text = value.toFixed(digits);
  return /^-0\.?0*$/.test(text) ? text.slice(1) : text;
}

/** The largest distance from `target` to a corner of the bounds lo…hi; 0 for bounds that hold nothing (lo above hi,
 * or not finite). */
export function boundsReach(target: Vec3, [lo, hi]: readonly [readonly number[], readonly number[]]): number {
  for (let k = 0; k < 3; k++) if (!Number.isFinite(lo[k]) || !Number.isFinite(hi[k]) || lo[k] > hi[k]) return 0;
  let reach = 0;
  for (let i = 0; i < 8; i++) {
    reach = Math.max(reach, Math.hypot((i & 1 ? hi[0] : lo[0]) - target[0], (i & 2 ? hi[1] : lo[1]) - target[1],
      (i & 4 ? hi[2] : lo[2]) - target[2]));
  }
  return reach;
}

/**
 * The bounds of the atoms drawn: each atom whose radius (the 4th of x, y, z, r in `radii`) is above 0, grown by it, at
 * its position (x, y, z each in `positions`); an atom hidden (radius 0) is not in them. Empty (lo above hi) for none.
 */
export function drawnAtomBounds(positions: ArrayLike<number>, radii: ArrayLike<number>): [Vec3, Vec3] {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const n = Math.min(Math.floor(positions.length / 3), Math.floor(radii.length / 4));
  for (let i = 0; i < n; i++) {
    const r = radii[i * 4 + 3];
    if (!(r > 0)) continue;
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], positions[i * 3 + k] - r);
      hi[k] = Math.max(hi[k], positions[i * 3 + k] + r);
    }
  }
  return [lo, hi];
}

/** The largest distance from `target` to these points (x, y, z each); 0 for none. */
export function pointsReach(target: Vec3, points: ArrayLike<number>): number {
  let reach = 0;
  for (let i = 0; i + 2 < points.length; i += 3) {
    reach = Math.max(reach, Math.hypot(points[i] - target[0], points[i + 1] - target[1], points[i + 2] - target[2]));
  }
  return reach;
}

/** The camera as `view` answers it: 'view · X Y Z · QX QY QZ QW · D'. */
export function viewAnswer(camera: Pick<Camera, "target" | "distance" | "rotation">): string {
  const [x, y, z, w] = camera.rotation;
  const length = Math.hypot(x, y, z, w) || 1;
  const sign = w < 0 ? -1 : 1;
  const q = [x, y, z, w].map((c) => fixed((sign * c) / length, 5));
  const t = camera.target.map((c) => fixed(c, 3));
  // A distance above 0 is never written 0.00, which view would refuse pasted back: 0.01 at least.
  const d = camera.distance > 0 ? Math.max(camera.distance, MIN_DISTANCE) : camera.distance;
  return `view · ${t.join(" ")} · ${q.join(" ")} · ${fixed(d, 2)}`;
}

/**
 * `value` at full precision: JavaScript's shortest round-trip form (`String(value)`), its digits written out without
 * an exponent (`view` takes none; 1.5e-7 is written 0.00000015, the same number read back), never a negative zero.
 */
export function exact(value: number): string {
  const text = String(value);
  const m = /^(-?)(\d)(?:\.(\d+))?e([-+]\d+)$/.exec(text);
  if (!m) return text; // String(-0) is "0"
  const [, sign, lead, rest = "", power] = m;
  const digits = lead + rest, point = 1 + Number(power); // the decimal point after `point` digits
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  return sign + (point >= digits.length ? digits + "0".repeat(point - digits.length)
    : `${digits.slice(0, point)}.${digits.slice(point)}`);
}

/**
 * The line that gives the camera back in a session: 'view X Y Z QX QY QZ QW D', at full precision, so the line
 * replayed answers exactly as the camera saved: the target, the rotation (normalised, w made non-negative) and the
 * distance (a distance above 0 never written below 0.01) each in JavaScript's shortest round-trip form (`String(x)`),
 * written without an exponent.
 */
export function viewSessionLines(camera: Pick<Camera, "target" | "distance" | "rotation">): string[] {
  const [x, y, z, w] = camera.rotation;
  const length = Math.hypot(x, y, z, w) || 1;
  const sign = w < 0 ? -1 : 1;
  const q = [x, y, z, w].map((c) => exact((sign * c) / length));
  const t = camera.target.map(exact);
  const d = camera.distance > 0 ? Math.max(camera.distance, MIN_DISTANCE) : camera.distance;
  return [`view ${t.join(" ")} ${q.join(" ")} ${exact(d)}`];
}

/** Read a view line: nothing after the word, or eight numbers, the `·` separators skipped. */
export function parseViewLine(line: string): ViewArgs {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not a 'view' command`);
  const tokens: { text: string; position: number }[] = [];
  const pattern = /\S+/g;
  pattern.lastIndex = word.index + word[0].length;
  for (let m = pattern.exec(line); m; m = pattern.exec(line)) {
    if (m[0] !== SEPARATOR) tokens.push({ text: m[0], position: m.index });
  }
  if (tokens.length === 0) return { kind: "query" };
  const numbers: number[] = [];
  for (const token of tokens) {
    const value = NUMBER.test(token.text) ? Number(token.text.replace("−", "-")) : NaN;
    if (!Number.isFinite(value) || numbers.length === 8) throw new CommandError(COUNT_MESSAGE, token.position);
    numbers.push(value);
  }
  if (numbers.length < 8) throw new CommandError(COUNT_MESSAGE, line.trimEnd().length);
  const [x, y, z, qx, qy, qz, qw, distance] = numbers;
  [x, y, z].forEach((c, k) => {
    if (Math.abs(c) > MAX_VIEW) throw new CommandError(RANGE_MESSAGE, tokens[k].position);
  });
  if (Math.max(Math.abs(qx), Math.abs(qy), Math.abs(qz), Math.abs(qw)) === 0) throw new CommandError("a rotation of zero length", tokens[3].position);
  if (!(distance > 0)) throw new CommandError("the distance must be above 0", tokens[7].position);
  if (distance > MAX_VIEW) throw new CommandError(RANGE_MESSAGE, tokens[7].position);
  return { kind: "set", target: [x, y, z], rotation: [qx, qy, qz, qw], distance };
}

/** Register `view [X Y Z QX QY QZ QW D]`, answering the camera as a line, or setting it from one. */
export function registerViewLine(commands: Commands, host: ViewLineHost): void {
  commands.register<ViewArgs>({
    name: "view",
    usage: "view [X Y Z QX QY QZ QW D]",
    summary: "Answers the camera as a line (target, rotation, distance), or sets it from one, the plane kept.",
    parse: parseViewLine,
    run: (args) => {
      if (args.kind === "set") {
        const { camera } = host;
        camera.target = args.target;
        camera.distance = args.distance;
        // The clipping extent afresh from the new target, not grown from the one before: the same line, the same
        // planes, whatever came before. Nothing drawn: the smallest extent, as a framing's.
        const reach = host.reach(args.target);
        camera.extent = Number.isFinite(reach) && reach > MIN_EXTENT ? reach : MIN_EXTENT;
        // Scaled by its largest component first, so a large one does not overflow the normalisation (nor a tiny one
        // underflow it); then normalised, and the camera's version bumped: the view is drawn again.
        const scale = Math.max(...args.rotation.map(Math.abs));
        const [qx, qy, qz, qw] = args.rotation.map((c) => c / scale);
        camera.setRotation([qx, qy, qz, qw]);
      }
      return viewAnswer(host.camera);
    },
  });
}
