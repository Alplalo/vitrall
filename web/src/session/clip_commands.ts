// The front clipping plane: everything nearer the eye than the plane is cut away.
//
//   clip [SEL|D|off]
//
// The plane lies `camera.front` Å in front of the camera's target, along the view axis, and moves with the camera. `clip
// SEL` sets it to the largest distance of SEL's atoms from the target, plus their drawn radius, plus 1.5 Å: the whole
// selection stays uncut whichever way the camera turns. `clip D` sets it to D (−100 to 100), `clip off` removes it; a
// new framing (zoom, a pose's Frame, opening a scene) removes it too. SEL is read as any selection command reads it
// (`selected` names the saved selection). The answers are 'clip · D Å in front of the centre' (D to one decimal) and
// 'clip · off'; `clip` alone changes nothing and answers the plane as it is, with the same text. What the plane cuts of the
// selection is said by each figure (cutText) and as a pose is shown (notePoseCuts). No DOM here.
import type { Camera } from "../core/camera.ts";
import { quatMatrix, type Vec3 } from "../core/math.ts";
import type { Scene } from "../core/scene.ts";
import { parseSelection, SelectionError } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import type { Poses } from "./pose_browser.ts";
import { chosen } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** What clip needs of the view. */
export interface ClipHost {
  /** The installed scene and the saved selection. */
  readonly session: Session;
  /** The camera: its target, and the plane it is given. */
  readonly camera: Pick<Camera, "target" | "front" | "setFront">;
  /** The scene's atoms as drawn now: four floats each, the fourth its radius (0 if hidden). */
  drawnAtoms(scene: Scene): Float32Array;
}

/** What `clip SEL` adds to the selection's reach from the target (Å). */
export const CLIP_MARGIN = 1.5;
/** The largest distance `clip D` takes, either way (Å). */
export const CLIP_LIMIT = 100;

/** A distance as `clip D` reads it: a decimal number, signed or not. */
const NUMBER = /^[-+−]?(\d+(\.\d*)?|\.\d+)$/;

/** A clip line read (`query`: `clip` alone). */
type ClipArgs = { kind: "query" } | { kind: "off" } | { kind: "distance"; front: number }
  | { kind: "selection"; selection: CommandSelection };

/** The answer for a plane `front` Å in front of the target, or none. */
function clipAnswer(front: number | null): string {
  return front === null ? "clip · off" : `clip · ${front.toFixed(1)} Å in front of the centre`;
}

/**
 * The plane's distance in front of the target that leaves the atoms of the mask uncut: the largest distance of one from
 * the target plus its drawn radius (atoms: x, y, z, radius each; a hidden atom's 0), plus CLIP_MARGIN.
 */
export function clipFront(positions: ArrayLike<number>, atoms: ArrayLike<number>, mask: ArrayLike<number>,
                          target: Vec3): number {
  let reach = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const d = Math.hypot(positions[i * 3] - target[0], positions[i * 3 + 1] - target[1], positions[i * 3 + 2] - target[2]);
    reach = Math.max(reach, d + Math.max(atoms[i * 4 + 3] || 0, 0));
  }
  return reach + CLIP_MARGIN;
}

/**
 * The line that gives the front plane back in a session: 'clip D', D to three decimals (trailing zeros dropped), when a
 * plane is set; none without one. A plane beyond what `clip D` takes (|D| above CLIP_LIMIT, as `clip SEL` may set) is
 * written as the comment '# clip D: beyond clip's range, not restored', which the replay skips.
 */
export function clipSessionLines(front: number | null): string[] {
  if (front === null) return [];
  const text = front.toFixed(3).replace(/\.?0+$/, "");
  const d = text === "-0" ? "0" : text;
  return [Math.abs(front) > CLIP_LIMIT ? `# clip ${d}: beyond clip's range, not restored` : `clip ${d}`];
}

/**
 * What the front plane of this camera cuts of the selection, `clip cuts 3 of the 9 atoms selected`: its atoms drawn whose
 * centres, where the installed scene has them now, are before the plane. Null when it cuts none, or without a plane or a
 * selection.
 */
export function cutText({ session, drawnAtoms }: Pick<ClipHost, "session" | "drawnAtoms">,
                        { target, rotation, front }: Pick<Camera, "target" | "rotation" | "front">): string | null {
  const { installed: scene, selection } = session;
  if (front === null || !scene || selection?.scene !== scene) return null;
  const { positions: p } = scene, atoms = drawnAtoms(scene), r = quatMatrix(rotation);
  let cut = 0;
  for (let i = 0; i < selection.mask.length; i++) {
    if (!selection.mask[i] || !(atoms[i * 4 + 3] > 0)) continue;
    // How far the centre is in front of the target, toward the eye.
    const z = r[2] * (p[i * 3] - target[0]) + r[6] * (p[i * 3 + 1] - target[1]) + r[10] * (p[i * 3 + 2] - target[2]);
    if (z > front) cut++;
  }
  return cut === 0 ? null : `clip cuts ${cut} of the ${selection.atoms} atom${selection.atoms === 1 ? "" : "s"} selected`;
}

/** Say with `note`, once as each pose is shown, that the plane cuts the selection there, and what mends it:
 * `pose 4 · clip cuts 12 of the 24 atoms selected · clip selected, or clip off`. */
export function notePoseCuts(poses: Pick<Poses, "on" | "browser">, host: Pick<ClipHost, "session" | "drawnAtoms"> &
  { readonly camera: Pick<Camera, "target" | "rotation" | "front"> }, note: (text: string) => void): void {
  poses.on("pose", () => {
    const pose = poses.browser, cut = cutText(host, host.camera);
    if (pose && cut) note(`pose ${pose.shown + 1} · ${cut} · clip selected, or clip off`);
  });
}

/** Register `clip [SEL | D | off]`, setting the camera's front plane, or answering it. */
export function registerClipCommands(commands: Commands, host: ClipHost): void {
  commands.register<ClipArgs>({
    name: "clip",
    usage: "clip [SEL|D|off]",
    summary: "Clips the view in front of the selection or at a distance D, removes the plane, or says where it is.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) throw new Error(`'${line}' is not a 'clip' command`);
      const end = word.index + word[0].length;
      const rest = line.slice(end);
      const text = rest.trim();
      if (!text) return { kind: "query" };
      const position = end + (rest.length - rest.trimStart().length);
      if (text.toLowerCase() === "off") return { kind: "off" };
      if (NUMBER.test(text)) {
        const front = Number(text.replace("−", "-"));
        if (!(Math.abs(front) <= CLIP_LIMIT)) throw new CommandError("a distance is −100 to 100 Å", position);
        return { kind: "distance", front };
      }
      if (text.toLowerCase() === "selected") {
        return { kind: "selection", selection: { text, position, current: true, parsed: null } };
      }
      try {
        return { kind: "selection", selection: { text, position, current: false, parsed: parseSelection(text) } };
      } catch (e) {
        if (e instanceof SelectionError) throw new CommandError(e.message, position + e.position);
        throw e;
      }
    },
    run: (args) => {
      if (args.kind === "query") return clipAnswer(host.camera.front);
      if (args.kind === "off") {
        host.camera.setFront(null);
        return clipAnswer(null);
      }
      let front = args.kind === "distance" ? args.front : 0;
      if (args.kind === "selection") {
        const { scene, mask, atoms } = chosen(host, args.selection);
        if (atoms === 0) throw new CommandError(`'${args.selection.text}' selects no atoms`, args.selection.position);
        front = clipFront(scene.positions, host.drawnAtoms(scene), mask, host.camera.target);
      }
      host.camera.setFront(front);
      return clipAnswer(front);
    },
  });
}
