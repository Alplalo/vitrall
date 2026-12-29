// Atoms of different residues that sit too close (core/overlaps.ts), to find clashes in a model:
//
//   overlaps [SEL | off]
//
// `overlaps` finds them among the atoms drawn, `overlaps SEL` the pairs among them with at least one atom in SEL (read as
// the selection commands read it, `selected` the saved selection), at the positions shown, so that no line joins a hidden
// atom; it answers 'overlaps · N pairs (M severe) · worst RES NUM ATOM – RES NUM ATOM D Å, overlap O Å' (two decimals,
// each atom as the pick tag names it), then the next four worst, one per line; none: 'overlaps · none'; the first line
// ending with ' · K more with hidden atoms' when K pairs were left out because an atom of theirs is hidden, then with
// ' · NAME left out, superposed' when a structure laid on another is (laid.ts's keptApart: the pairs between the two do
// not count, but when SEL has atoms of both). `overlaps off` takes them away: 'overlaps · off'. Each pair is drawn through
// the host, a segment from atom to atom of the type OVERLAP, or OVERLAP_SEVERE when severe (core/interaction_lines.ts).
//
// While they are on, the pairs are those the same line would find now: they are found again, before anything is drawn or
// saved (fresh()), once the positions (follow()), the scene, the objects or the atoms drawn are others. A SEL that names
// `selected`, a set or `index` keeps the atoms it had, carried by atom identity (core/carry.ts), never read again; any
// other is its text, read again each time, which follows an object renamed or closed (Session.onRename). With no atom of
// SEL there now (a pose without them, their object closed) there is no pair, and they stay on, until `overlaps off`,
// another scene opened (remove()) or the last object closed. A pose or a frame shown writes one line in the console,
// 'overlaps · pose 4 · 3 pairs (1 severe)', but none while a run plays. A run whose frames leave no time to find them has
// none drawn until it stops (`away`). A session keeps `overlaps` or `overlaps SEL` while on (atoms kept: `overlaps index
// 0-8`, which keeps them too), no line while none of SEL's atoms is there. No rule is added, and no undo step. No DOM here.
import { type CarriedObject, carryBetween } from "../core/carry.ts";
import { type InteractionSegment, OVERLAP, OVERLAP_SEVERE, type Point } from "../core/interaction_lines.ts";
import { findOverlaps, type Overlap } from "../core/overlaps.ts";
import { atomLabel, type Scene } from "../core/scene.ts";
import { evaluateSelection, parseSelection, type Selection } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import type { FollowCause } from "./interaction_texts.ts";
import { indexText } from "./kept_text.ts";
import { keptApart, laidPairs } from "./laid.ts";
import { chosen, selectionAt } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** What the overlap commands need of the view. */
export interface OverlapHost {
  /** The installed scene and the saved selection. */
  readonly session: Session;
  /** The scene's atoms as drawn now: four floats each, the fourth its radius (0 if hidden); the same array until one of
   * them changes. Without it (a host that draws no atoms), every atom counts as shown. */
  drawnAtoms?(scene: Scene): Float32Array;
  /** Draw these segments (the overlaps', of the types OVERLAP and OVERLAP_SEVERE) in place of those drawn before; an
   * empty list: none. Called only when some are drawn now or were. */
  draw?(segments: InteractionSegment[]): void;
  /** The pose shown (`pose`) or the trajectory frame shown (`frame`), from 1; null when there is none. */
  shownAt?(cause: FollowCause): number | null;
  /** Log a line in the console: the overlaps of a pose or a frame shown. */
  log?(line: string): void;
  /** The time a frame has while a run plays (ms); null while none does. */
  pace?(): number | null;
}

/** What `registerOverlapCommands` returns: the lines follow what is shown, or go. */
export interface OverlapLines {
  /** The positions shown changed (a trajectory frame, an object put elsewhere): the pairs are to be found again. */
  follow(): void;
  /** Find the pairs again if anything they come from changed, and draw them: before each drawing and each figure. */
  fresh(): void;
  /** A pose or a frame is shown, its number told by the host by now: its line in the console. */
  shown(cause: FollowCause): void;
  /** The run started or stopped: once it is stopped, those taken away are drawn again. */
  paced(): void;
  /** Another scene opens: they are taken away. */
  remove(): void;
  /** The overlaps now: what is returned puts them back and draws them, on the scene they are of, shown again. */
  keep(): () => void;
  /** Whether they are on. */
  readonly on: boolean;
  /** Whether they are on and not drawn, a run leaving no time to find them. */
  readonly away: boolean;
  /** The pairs drawn, on the installed scene, worst first. */
  readonly pairs: readonly Overlap[];
  /** Their segments, as drawn. */
  readonly segments: readonly InteractionSegment[];
  /** The lines that give them back in a session: `overlaps` or `overlaps SEL` while on, else none. */
  sessionLines(): string[];
}

/** An `overlaps` line read: off, the whole scene, or a selection. */
export type OverlapArgs = { kind: "off" } | { kind: "all" } | { kind: "selection"; selection: CommandSelection };

/** How many pairs the answer names. */
export const ANSWERED = 5;

/** The part of a frame's time that finding them may take while a run plays. */
const SHARE = 0.5;

/** Read 'overlaps', 'overlaps off' or 'overlaps SEL': a CommandError where SEL does not parse. */
export function parseOverlaps(line: string): OverlapArgs {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not an 'overlaps' command`);
  const end = word.index + word[0].length;
  const rest = line.slice(end);
  const text = rest.trim();
  if (!text) return { kind: "all" };
  if (text.toLowerCase() === "off") return { kind: "off" };
  return { kind: "selection", selection: selectionAt(text, end + (rest.length - rest.trimStart().length)) };
}

/** An atom as the answer names it: as the pick tag does, 'A:ASP 310 OD1' (its object first among several). */
export function overlapAtom(scene: Scene, i: number): string {
  return atomLabel(scene, i).replace(" · ", " ");
}

/** One pair as the answer writes it: 'A – B D Å, overlap O Å'. */
function pairText(scene: Scene, p: Overlap): string {
  return `${overlapAtom(scene, p.a)} – ${overlapAtom(scene, p.b)} ${p.distance.toFixed(2)} Å, overlap ${
    p.overlap.toFixed(2)} Å`;
}

/** The pairs counted: '3 pairs (1 severe)', '1 pair (0 severe)' or 'none'. */
function countText(pairs: readonly Overlap[]): string {
  if (pairs.length === 0) return "none";
  return `${pairs.length} pair${pairs.length === 1 ? "" : "s"} (${pairs.filter((p) => p.severe).length} severe)`;
}

/** What a first line ends with: how many pairs were left out for a hidden atom, then `out`, what it says of the objects
 * left out. */
const endText = (hidden: number, out: string) => (hidden > 0 ? ` · ${hidden} more with hidden atoms` : "") + out;

/** The answer for these pairs (worst first) on the scene: 'overlaps · N pairs (M severe) · worst PAIR', then the next
 * four worst, one per line; 'overlaps · none' without any; the first line ending as endText says. */
export function overlapAnswer(scene: Scene, pairs: readonly Overlap[], hidden = 0, out = ""): string {
  const [worst, ...next] = pairs.slice(0, ANSWERED);
  return [`overlaps · ${countText(pairs)}${worst ? ` · worst ${pairText(scene, worst)}` : ""}${endText(hidden, out)}`,
    ...next.map((p) => pairText(scene, p))].join("\n");
}

/** The pairs both of whose atoms are drawn (radius above 0 in `drawn`, four floats per atom), and how many were left
 * out because an atom of theirs is not. */
export function shownPairs(pairs: readonly Overlap[], drawn: ArrayLike<number>): { pairs: Overlap[]; hidden: number } {
  const shown = (i: number) => i * 4 + 3 < drawn.length && drawn[i * 4 + 3] > 0;
  const kept = pairs.filter((p) => shown(p.a) && shown(p.b));
  return { pairs: kept, hidden: pairs.length - kept.length };
}

/** The segments drawing the pairs on these positions (x, y, z per atom), from atom a to atom b: OVERLAP_SEVERE for a
 * severe pair, else OVERLAP. */
export function overlapSegments(pairs: readonly Pick<Overlap, "a" | "b" | "severe">[],
  positions: ArrayLike<number>): InteractionSegment[] {
  const at = (i: number): Point => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  return pairs.filter((p) => p.a * 3 + 2 < positions.length && p.b * 3 + 2 < positions.length)
    .map((p) => ({ type: p.severe ? OVERLAP_SEVERE : OVERLAP, a: at(p.a), b: at(p.b) }));
}

/** What was asked: SEL's text (null for the whole scene), read again each time; but for one that keepsAtoms, the atoms it
 * had and the objects open then (`kept`, else null). */
interface Asked {
  text: string | null;
  readonly kept: { readonly mask: Uint8Array; readonly objects: readonly CarriedObject[] } | null;
}

/** Whether a selection stands for the atoms it had when asked, whatever is shown later: one that names, anywhere in it,
 * `selected` (null: that word alone), a set or `index`. */
function keepsAtoms(s: Selection | null): boolean {
  if (s === null || s.kind === "selected" || s.kind === "set" || s.kind === "index") return true;
  if (s.kind === "and" || s.kind === "or") return s.terms.some(keepsAtoms);
  return "of" in s && keepsAtoms(s.of);
}

/** The pairs found, and what they were found on: the same ones are not looked for twice. */
interface Found {
  readonly scene: Scene;
  readonly objects: Session["objects"];
  readonly radii: Float32Array | null;
  readonly pairs: readonly Overlap[];
  readonly hidden: number;
  readonly out: string;
}

/** Register `overlaps [SEL|off]`; returns what the view calls as what is shown changes, or another scene opens. */
export function registerOverlapCommands(commands: Commands, host: OverlapHost): OverlapLines {
  const session = host.session;
  let asked: Asked | null = null;
  let found: Found | null = null; // null once the positions are others
  let away = false;
  let owed: FollowCause | null = null; // a frame shown while a run plays: its line is said once it stops
  let last = ""; // the last line logged
  let segments: InteractionSegment[] = [];
  let drawn = false;
  /** Where the atoms kept are among the objects open now (carryBetween): built once for each list of them. */
  let carried: { of: Asked; objects: Session["objects"]; mask: Uint8Array } | null = null;

  const draw = (next: InteractionSegment[]) => {
    segments = next;
    if (next.length > 0 || drawn) host.draw?.(next);
    drawn = next.length > 0;
  };

  const remove = () => {
    asked = found = carried = owed = null;
    away = false;
    last = "";
    draw([]);
  };

  /** SEL's atoms on this scene, the installed one (null: the whole scene). */
  const atomsOn = (of: Asked, scene: Scene): Uint8Array | null => {
    if (of.text === null) return null;
    if (!of.kept) return evaluateSelection(parseSelection(of.text), scene);
    const { objects } = session;
    if (carried?.of !== of || carried.objects !== objects) {
      carried = { of, objects, mask: carryBetween(of.kept.objects, objects, "atom").mask(of.kept.mask) };
    }
    return carried.mask;
  };

  /** The pairs of what is shown now, found again if anything they come from changed, and drawn; null while there are none
   * to look for. */
  const fresh = (): Found | null => {
    const scene = session.installed;
    if (!asked || !scene) return null;
    if (away) return found;
    const { objects } = session, radii = host.drawnAtoms?.(scene) ?? null;
    if (found && found.scene === scene && found.objects === objects && found.radii === radii) return found;
    const from = performance.now(), mask = atomsOn(asked, scene);
    const apart = keptApart(laidPairs(session), objects, scene, mask);
    const all = findOverlaps(scene, mask, apart?.together);
    const { pairs, hidden } = radii ? shownPairs(all, radii) : { pairs: all, hidden: 0 };
    found = { scene, objects, radii, pairs, hidden, out: apart?.said ?? "" };
    const pace = host.pace?.() ?? null;
    away = pace !== null && performance.now() - from > pace * SHARE;
    draw(away ? [] : overlapSegments(pairs, scene.positions));
    return found;
  };

  /** The line of the pose or the frame shown now, but the one just said. */
  const say = (cause: FollowCause) => {
    const now = fresh(), n = now && (host.shownAt?.(cause) ?? null);
    if (!now || n === null) return;
    const line = `overlaps · ${cause} ${n} · ${countText(now.pairs)}${endText(now.hidden, now.out)}`;
    if (line !== last) host.log?.(line);
    last = line;
  };

  commands.register<OverlapArgs>({
    name: "overlaps",
    usage: "overlaps [SEL|off]",
    summary: "Finds the atoms of different residues whose van der Waals spheres overlap (of SEL, or of the whole scene), "
      + "names the worst and draws them as lines, found again as what is shown changes, or takes them away.",
    parse: parseOverlaps,
    run: (args) => {
      if (args.kind === "off") {
        remove();
        return "overlaps · off";
      }
      const scene = session.installed;
      let next: Asked = { text: null, kept: null };
      if (args.kind === "selection") {
        const { atoms, mask, text } = chosen(host, args.selection);
        if (atoms === 0) {
          throw new CommandError(`'${args.selection.text}' selects no atoms`, args.selection.position);
        }
        next = { text, kept: keepsAtoms(args.selection.parsed) ? { mask: mask.slice(), objects: session.objects } : null };
      }
      if (!scene) throw new CommandError("no scene is shown", 0);
      asked = next;
      found = carried = owed = null;
      away = false;
      last = "";
      const { pairs, hidden, out } = fresh()!;
      return overlapAnswer(scene, pairs, hidden, out);
    },
  });

  // A new installed scene (a pose shown, an object added or closed, atoms moved): the pairs are found again before it is
  // drawn. The last object closed: they are taken away. The view calls remove() first when another scene is opened.
  session.on("scene", () => {
    found = null;
    if (asked && !session.installed) remove();
  });
  // An object renamed, closed or left by atoms moved: SEL's text says the names there are after.
  session.onRename((rewrite) => {
    if (asked && asked.text !== null) asked.text = rewrite(asked.text);
  });

  return {
    follow: () => { found = null; },
    fresh: () => { fresh(); },
    shown: (cause) => {
      if (!asked) return;
      if ((host.pace?.() ?? null) !== null) owed = cause;
      else say(cause);
    },
    paced: () => {
      if (!asked || (host.pace?.() ?? null) !== null) return;
      if (away) found = null;
      away = false;
      fresh();
      if (owed) say(owed);
      owed = null;
    },
    remove,
    keep: () => {
      const kept = { asked, found: away ? null : found, last, segments, drawn, carried };
      return () => {
        ({ asked, found, last, segments, drawn, carried } = kept);
        away = false;
        owed = null;
        if (drawn) host.draw?.(segments);
      };
    },
    get on() { return asked !== null; },
    get away() { return away; },
    get pairs() {
      const now = fresh();
      return now && !away ? now.pairs : [];
    },
    get segments() {
      fresh();
      return segments;
    },
    sessionLines: () => {
      if (!asked) return [];
      if (asked.text === null) return ["overlaps"];
      // Atoms kept are written by their indices, not by the text they were chosen by (`selected` on `resn LIG`): its line
      // would be a text, read again each time. No line while none of SEL's atoms is there: it would be refused.
      const scene = session.installed, mask = scene && atomsOn(asked, scene);
      if (!mask?.some((v) => v !== 0)) return [];
      return [`overlaps ${asked.kept ? indexText(mask) : asked.text}`];
    },
  };
}
