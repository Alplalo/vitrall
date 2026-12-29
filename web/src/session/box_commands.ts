// The periodic box:
//
//   box [on | off]
//
// `box on` draws the shape the simulation's cell is (core/cell_shape.ts's shapeDrawn: its edges as they are, from 0, 0, 0
// as Amber and the PDB place it; a truncated octahedron as one), its edges as segments of the type BOX
// (core/interaction_lines.ts; each edge a thin tube of parallel dashes, its radius the cell's longest length over 1000,
// so it reads over a whole cell), through the host's draw (the app gives the renderer them with the interactions' and the
// measures'), and answers 'box · on · A × B × C Å' (one decimal each), then which shape or which angles when they are not
// right (angleText); `box off` takes them away and answers 'box · off'; `box` alone answers the same, on or off. The cell
// is a, b, c (Å), alpha, beta, gamma (degrees), triclinic in general. On a trajectory it is the frame shown's (it came
// with the frame: FrameStream.cell), its shape that of the points nearest to the frame's centre instead while its
// molecules are wrapped (`wrap on`), and its corners go through the fit the frame is drawn with while `align` or
// `center` is in force; on a composed scene it is the trajectory's when one is open, else the first object's that has
// one (its scene header's `box`: an Amber restart's, a PDB's CRYST1). It is that object's: its corners go, after the fit,
// where the object's place puts them (core/place.ts). Without a cell, `box on` and `box` are refused at
// the word, 'no periodic box here'. The box follows each frame shown, each trajectory opened (followPlayback) and each
// new installed scene (follow(), the session's `scene` event); another scene opened turns it off (remove()). No rule is
// added, and no undo step. No DOM here.
import { angleText, type CellShape, shapeDrawn } from "../core/cell_shape.ts";
import { applyFit, type Fit } from "../core/fit.ts";
import { BOX, type InteractionSegment, type Point } from "../core/interaction_lines.ts";
import { placed } from "../core/place.ts";
import { type Cell, isCell } from "../core/wrap.ts";
import type { Commands } from "./commands.ts";
import { CommandError } from "./grammar.ts";
import type { Session } from "./session.ts";

/** The trajectory open, as the box commands see it. */
export interface BoxTrajectory {
  /** The cell of the frame shown, null when the trajectory has none. */
  readonly cell: Cell | null;
}

/** What the box commands need of the view. */
export interface BoxHost {
  /** The objects open, whose scene headers hold their cells. */
  readonly session: Session;
  /** The trajectory open, or null. */
  trajectory(): BoxTrajectory | null;
  /** The rigid motion the frame shown is drawn with (`align`, `center`), or null. */
  motion(): Fit | null;
  /** What the frame shown's molecules are wrapped around (`wrap on`), before that motion; null, or absent, when they are
   * not: the cell is then drawn where the file has it (shapeDrawn). */
  centre?(): Point | null;
  /** Draw these segments (the box's, of the type BOX) in place of those drawn before; an empty list: none. Called only
   * when some are drawn now or were. */
  draw?(segments: InteractionSegment[]): void;
}

/** What `registerBoxCommands` returns: the box follows the positions shown, or goes. */
export interface BoxLines {
  /** The frame shown, or the fit it is drawn with, changed: the box is drawn again. */
  follow(): void;
  /** Another scene opens: the box is turned off. */
  remove(): void;
  /** The box now, on or off: what is returned puts it back, on the scene it is of, shown again. */
  keep(): () => void;
  /** Whether there is a cell to draw now: without one `box on` is refused. */
  readonly there: boolean;
  /** Whether it is on. */
  readonly on: boolean;
  /** Its segments, as drawn. */
  readonly segments: readonly InteractionSegment[];
  /** All its shape's corners as drawn (x, y, z each, through the fit in force), or null while none is drawn. */
  readonly corners: ArrayLike<number> | null;
  /** The lines that give it back in a session: `box on` while it is on, else none. */
  sessionLines(): string[];
}

/** The refusal without a cell. */
export const NO_BOX = "no periodic box here";

/** How many dashed lines run around an edge's own, drawing it as a thin tube. */
export const TUBE_SIDES = 6;

/** The radius of the tube an edge of this cell is drawn as (Å): its longest length over 1000, so that the edges read
 * at the scale the whole cell is seen at (a dash alone is 0.14 Å thick, under a pixel over a cell of 150 Å). */
export function tubeRadius(cell: Cell): number {
  return Math.max(cell[0], cell[1], cell[2]) / 1000;
}

/** An edge drawn as a tube: its own segment first, then TUBE_SIDES parallel to it at `radius` around it. */
export function edgeTube(edge: InteractionSegment, radius: number): InteractionSegment[] {
  const { a, b } = edge;
  const d: Point = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(d[0], d[1], d[2]);
  if (!(length > 0) || !(radius > 0)) return [edge];
  const u: Point = [d[0] / length, d[1] / length, d[2] / length];
  // A unit vector across the edge (from the axis least along it), and a second across both.
  const w: Point = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const cross = (p: Point, q: Point): Point => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const v0 = cross(u, w);
  const n = Math.hypot(v0[0], v0[1], v0[2]);
  const v: Point = [v0[0] / n, v0[1] / n, v0[2] / n];
  const s = cross(u, v);
  const out: InteractionSegment[] = [edge];
  for (let k = 0; k < TUBE_SIDES; k++) {
    const angle = (2 * Math.PI * k) / TUBE_SIDES;
    const c = Math.cos(angle) * radius, t = Math.sin(angle) * radius;
    const o: Point = [c * v[0] + t * s[0], c * v[1] + t * s[1], c * v[2] + t * s[2]];
    out.push({ type: edge.type, a: [a[0] + o[0], a[1] + o[1], a[2] + o[2]], b: [b[0] + o[0], b[1] + o[1], b[2] + o[2]] });
  }
  return out;
}

/** The shape's corners (x, y, z each, in its order), moved by the fit when one is given. */
export function movedCorners(shape: CellShape, motion: Fit | null): Float32Array {
  const corners = Float32Array.from(shape.corners.flat());
  return motion ? applyFit(corners, motion) : corners;
}

/** The segments drawing the shape, its corners where movedCorners put them: each of its edges, in its order, as a tube of
 * this radius (edgeTube). */
export function boxSegments({ edges }: CellShape, corners: ArrayLike<number>, radius: number): InteractionSegment[] {
  const at = (n: number): Point => [corners[n * 3], corners[n * 3 + 1], corners[n * 3 + 2]];
  return edges.flatMap(([a, b]) => edgeTube({ type: BOX, a: at(a), b: at(b) }, radius));
}

/** `box on`'s answer for a cell: 'box · on · A × B × C Å', then what angleText says of it. */
export function boxAnswer(cell: Cell): string {
  return `box · on · ${cell[0].toFixed(1)} × ${cell[1].toFixed(1)} × ${cell[2].toFixed(1)} Å${angleText(cell)}`;
}

type BoxArgs = { at: number; kind: "query" | "on" | "off" };

/** Register `box [on|off]`; returns what the view calls as the positions shown change. */
export function registerBoxCommands(commands: Commands, host: BoxHost): BoxLines {
  let on = false;
  let drawn = false;
  let segments: InteractionSegment[] = [];
  /** The corners drawn, or null. */
  let corners: Float32Array | null = null;

  const keep = (next: InteractionSegment[]) => {
    segments = next;
    if (next.length > 0 || drawn) host.draw?.(next);
    drawn = next.length > 0;
  };

  /** The object whose cell it is: the trajectory while one is open, else the first that has one. */
  const holder = () => host.session.objects.find((o) =>
    (host.trajectory() ? o.kind === "trajectory" : isCell(o.scene.header.box)));

  /** The cell now: the frame shown's while a trajectory is open, else the holder's; null: none. */
  const source = (): Cell | null => {
    const t = host.trajectory(), cell = t ? t.cell : holder()?.scene.header.box;
    return isCell(cell) ? cell : null;
  };

  /** The shape worked out last, and the numbers of the cell and the centre it is of: the same ones give it again. */
  let last: { of: string; shape: CellShape } | null = null;
  const shapeOf = (cell: Cell, centre: Point | null): CellShape => {
    const of = [...cell.slice(0, 6), ...(centre ?? [])].join();
    if (last?.of !== of) last = { of, shape: shapeDrawn(cell, centre) };
    return last.shape;
  };

  /** Draw the box as it is now: the cell shown, fitted, then where the place of its object puts it, while on; nothing
   * while off or without a cell. */
  const follow = () => {
    const cell = on ? source() : null;
    if (!cell) {
      corners = null;
      keep([]);
      return;
    }
    const shape = shapeOf(cell, host.centre?.() ?? null);
    corners = placed(movedCorners(shape, host.motion()), holder()?.place);
    keep(boxSegments(shape, corners, tubeRadius(cell)));
  };

  commands.register<BoxArgs>({
    name: "box",
    usage: "box [on|off]",
    summary: "Draws the periodic box (the frame shown's cell, moved with the frames by align or center) or takes it "
      + "away, or says its lengths.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) throw new Error(`'${line}' is not a 'box' command`);
      const end = word.index + word[0].length;
      const rest = line.slice(end);
      const text = rest.trim().toLowerCase();
      if (!text) return { at: word.index, kind: "query" };
      if (text === "on" || text === "off") return { at: word.index, kind: text };
      throw new CommandError("'box' takes on or off", end + (rest.length - rest.trimStart().length));
    },
    run: (args) => {
      if (args.kind === "off") {
        on = false;
        follow();
        return "box · off";
      }
      const cell = source();
      if (!cell) throw new CommandError(NO_BOX, args.at);
      if (args.kind === "on") {
        on = true;
        follow();
      } else if (!on) {
        return "box · off";
      }
      return boxAnswer(cell);
    },
  });

  // A new installed scene (an object added or closed, a pose shown) may bring another cell, or none.
  host.session.on("scene", follow);

  return {
    follow,
    remove: () => {
      on = false;
      follow();
    },
    keep: () => {
      const kept = { on, drawn, segments, corners };
      return () => {
        ({ on, drawn, segments, corners } = kept);
        if (drawn) host.draw?.(segments);
      };
    },
    get there() { return source() !== null; },
    get on() { return on; },
    get segments() { return segments; },
    get corners() { return corners; },
    sessionLines: () => (on ? ["box on"] : []),
  };
}

/** The playback events the box follows (session/playback.ts's Playback has them). */
export interface BoxPlayback {
  on(event: "open" | "frame", listener: () => void): unknown;
}

/** Have the box follow the playback: a trajectory opened (added among objects, its cell in place of theirs), and each
 * frame shown, once the playback holds it as the frame shown (its cell, through the fit it is drawn with). */
export function followPlayback(lines: BoxLines, playback: BoxPlayback): void {
  playback.on("open", lines.follow);
  playback.on("frame", lines.follow);
}
