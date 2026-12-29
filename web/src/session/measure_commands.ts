// Distances and angles between the centres of selections, at the positions shown:
//
//   distance S1, S2          the distance between S1's centre and S2's: 'distance · D Å' (two decimals)
//   distance S1, S2, short   the same, its label short: '2.8', by what is seen of its line or not at all (core/label_place.ts)
//   angle S1, S2, S3         the angle at S2's centre between S1's and S3's: 'angle · A°' (one decimal)
//   measures                 the measures kept, one per line: 'N · distance D Å · S1, S2', 'N · angle A° · S1, S2, S3'
//                            ('distance –', 'angle –' for one not measured on the scene shown), or 'no measures'
//   measures off             clears them: 'measures · off'
//
// When a selection has several atoms the value is said to be ' between centres', in the answer and in `measures`, and
// the answer of `distance` goes on with the nearest atoms of the two, S1's first, unless they share one: 'distance ·
// 6.39 Å between centres · nearest atoms 2.87 Å: A:BEN 1 · N1 – A:ASP 189 · OD1' (core/nearest.ts, asked for the answer
// alone, never as the measures follow a frame).
//
// A centre is the mean position of a selection's atoms, at the positions shown now (the trajectory frame, or the pose).
// Each Si is read as the selection commands read it (`selected` the saved selection); one that does not parse is
// refused at its position, one that selects no atoms with "'Si' selects no atoms" at its position, as zoom refuses it,
// and a wrong number of selections at the word. Each measure keeps its origin, fixed when it is made: the objects open
// then (each with its own scene) and its selections' masks on them. A trajectory frame (follow()) recomputes it from the
// positions shown; a new installed scene (a pose shown, an object added or closed) carries its masks from that origin,
// never from the scene shown before, the atoms of an object given another scene by atom identity (core/carry.ts, by
// `atom`), so atoms a pose lacked come back when a pose holding them returns. A measure one of whose masks carries no
// atom on the scene shown is kept but not measured: not drawn, no label, listed with '–', and measured and drawn again when a scene gives its atoms back; one with an atom in an object closed is dropped.
// One with an atom of a hidden object is listed with its value, neither drawn nor labelled until the object is shown. Another
// scene opened (remove()) clears them. No rule is added: the measures are drawn through the host, as rows of dots
// of the type MEASURE (core/interaction_lines.ts), from centre to centre for a distance, from S2's centre to S1's and to
// S3's for an angle; their values are labels where each selection is one atom: a distance's at the midpoint of its two
// atoms ('3.05 Å'), an angle's at its vertex atom, S2 ('112.4°'). A measure between centres of several atoms has no
// label: its answer and `measures` give its value.
//
// `distance`, `angle` and `measures off` are undo steps (history.ts's HistoryPart): what is held is the list as one of them
// left it; what its measures are worth on another frame or pose is no change. Put back, each is measured on the positions
// shown then, as on a new scene. No DOM here.
import { type CarriedObject, carryBetween } from "../core/carry.ts";
import { type InteractionSegment, MEASURE, type Point } from "../core/interaction_lines.ts";
import { type Label, measureLabel } from "../core/labels.ts";
import { type Nearest, nearestAtoms } from "../core/nearest.ts";
import { sameAtoms } from "../core/resolve.ts";
import { atomLabel, type Scene } from "../core/scene.ts";
import { parseSelection, SelectionError } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import type { HistoryPart } from "./history.ts";
import { keptText } from "./kept_text.ts";
import { chosen } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** A distance (between two selections' centres) or an angle (at the second of three). */
export type MeasureKind = "distance" | "angle";

/** Where a measure was made, fixed then: the objects open (session.objects as it was) and its selections' masks on
 * their composition. Every new installed scene's masks are carried from it. */
export interface MeasureOrigin {
  readonly objects: readonly CarriedObject[];
  readonly masks: readonly Uint8Array[];
}

/** A measure kept: its kind, its selections' texts, its origin, its masks on the scene shown and its value there. */
export interface Measure {
  readonly kind: MeasureKind;
  /** Each selection as the answer names it (a `selected` term as the saved selection's text). */
  readonly texts: readonly string[];
  /** Whether its label is short (`distance S1, S2, short`), wherever and whenever it is measured again. */
  readonly short: boolean;
  /** Where it was made: the masks on every new installed scene are carried from there. */
  readonly origin: MeasureOrigin;
  /** The scene the masks are for: the installed one when the value was computed. */
  readonly scene: Scene;
  /** Each selection's atoms on `scene`, one byte per atom (one may select none there). */
  readonly masks: readonly Uint8Array[];
  /** Whether every mask selects an atom on `scene`: if not, it has no centres, atoms nor value, and is not drawn. */
  readonly measured: boolean;
  /** Each selection's centre at the positions shown when the value was computed (none when not measured). */
  readonly centres: readonly Point[];
  /** Each selection's one atom, or -1 for a selection of several atoms (none when not measured). */
  readonly atoms: readonly number[];
  /** Å for a distance, degrees for an angle; NaN when not measured, or for an angle one of whose arms has no length. */
  readonly value: number;
}

/** What the measure commands need of the view. */
export interface MeasureHost {
  /** The installed scene and the saved selection. */
  readonly session: Session;
  /** Draw these segments (the measures', of the type MEASURE) in place of those drawn before; an empty list: none.
   * Called only when some are drawn now or were. */
  draw?(segments: InteractionSegment[]): void;
}

/** The measures as the view drives them: they follow the positions shown, or go. Undo's part: the list asked for. */
export interface MeasureLines extends HistoryPart<readonly Measure[]> {
  /** The positions shown changed (a trajectory frame): every measure is recomputed and drawn again. */
  follow(): void;
  /** Clear them (another scene opened). */
  remove(): void;
  /** The measures now: what is returned puts them back and draws them, on the scene they are of, shown again. */
  keep(): () => void;
  /** The measures kept, in the order given. */
  readonly measures: readonly Measure[];
  /** The masks, over the installed scene's atoms, of all their selections. */
  readonly used: readonly Uint8Array[];
  /** Their segments, as drawn. */
  readonly segments: readonly InteractionSegment[];
  /** Their values as labels (one-atom selections only): replaced on every change, never changed. */
  readonly labels: readonly Label[];
  /** The lines drawn that end on an atom of the mask (over the installed scene's atoms): those `orient` looks at. */
  linesOn(mask: ArrayLike<number>): InteractionSegment[];
  /** The lines that give them back in a session (measureSessionLines): each selection's text (a `selected` term as the
   * saved selection's text) while it selects its atoms on the scene shown, else their index ranges. */
  sessionLines(): string[];
}

/** The measure's texts as a session writes them: each while it selects its very atoms on the scene shown, else those
 * atoms' index ranges (keptText); one whose selection has no atoms there (the measure is not measured) as it is. */
function writtenTexts({ scene, texts, masks }: Measure): string[] {
  return texts.map((text, k) => (masks[k].some((v) => v !== 0) ? keptText(scene, text, masks[k]) : text));
}

/** What the label of a measure is written by: long where it is not said to be short. */
type Shortened = Partial<Pick<Measure, "short">>;

/** The lines that make the measures again, in their order: 'distance S1, S2', with ', short' for a short one, and
 * 'angle S1, S2, S3', of the texts given. */
export function measureSessionLines(measures: readonly (Pick<Measure, "kind" | "texts"> & Shortened)[]): string[] {
  return measures.map((m) => `${m.kind} ${m.texts.join(", ")}${m.short ? ", short" : ""}`);
}

/** No labels: the one empty list, so an overlay comparing lists by identity sees no change. */
const NO_LABELS: readonly Label[] = Object.freeze([]);

/** How many selections each kind takes. */
const COUNTS: Readonly<Record<MeasureKind, number>> = { distance: 2, angle: 3 };

/** The centre (mean position) of the mask's atoms on these positions; null when it has none. */
export function centreOf(mask: ArrayLike<number>, positions: ArrayLike<number>): Point | null {
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < mask.length && i * 3 + 2 < positions.length; i++) {
    if (!mask[i]) continue;
    x += positions[i * 3];
    y += positions[i * 3 + 1];
    z += positions[i * 3 + 2];
    n++;
  }
  return n > 0 ? [x / n, y / n, z / n] : null;
}

/** The mask's one atom, or -1 when it has none or several. */
export function onlyAtom(mask: ArrayLike<number>): number {
  let found = -1;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    if (found >= 0) return -1;
    found = i;
  }
  return found;
}

/** The distance between two points (Å). */
export function distanceBetween(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The angle at `vertex` between `a` and `c` (degrees, 0 to 180); NaN when either arm has no length. */
export function angleAt(a: Point, vertex: Point, c: Point): number {
  const u = [a[0] - vertex[0], a[1] - vertex[1], a[2] - vertex[2]];
  const v = [c[0] - vertex[0], c[1] - vertex[1], c[2] - vertex[2]];
  const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
  const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  if (Math.hypot(...u) === 0 || Math.hypot(...v) === 0) return NaN;
  return Math.atan2(cross, dot) * 180 / Math.PI;
}

/** A measure's value from its centres: the distance between the two, or the angle at the second of three. */
function valueOf(kind: MeasureKind, centres: readonly Point[]): number {
  return kind === "distance" ? distanceBetween(centres[0], centres[1]) : angleAt(centres[0], centres[1], centres[2]);
}

/** A value as the answers and labels write it: a distance '3.05 Å', an angle '112.4°'; '?' when it has none. */
export function valueText(kind: MeasureKind, value: number): string {
  if (!Number.isFinite(value)) return kind === "distance" ? "? Å" : "?°";
  return kind === "distance" ? `${value.toFixed(2)} Å` : `${value.toFixed(1)}°`;
}

/**
 * A measure of these masks on the scene, at its positions now: their centres, their one atoms and the value; not
 * measured (no centres, atoms nor value) when a mask selects no atom there.
 */
export function measureOn({ kind, texts, short, origin }: Pick<Measure, "kind" | "texts" | "short" | "origin">, scene: Scene,
  masks: readonly Uint8Array[]): Measure {
  const centres: Point[] = [], made = { kind, texts, short, origin, scene, masks };
  for (const mask of masks) {
    const centre = centreOf(mask, scene.positions);
    if (!centre) return { ...made, measured: false, centres: [], atoms: [], value: NaN };
    centres.push(centre);
  }
  return { ...made, measured: true, centres, atoms: masks.map(onlyAtom), value: valueOf(kind, centres) };
}

/** What says a measure's value: its atoms tell whether it goes between centres (none: not measured). */
type Said = Pick<Measure, "kind" | "value"> & Partial<Pick<Measure, "atoms">>;

/** Whether a measure goes between centres: one of its selections has several atoms. */
const betweenCentres = ({ atoms }: Said): boolean => atoms?.some((a) => a < 0) ?? false;

/** A measure's value, said to be between centres when it is. */
const saidValue = (m: Said): string => `${valueText(m.kind, m.value)}${betweenCentres(m) ? " between centres" : ""}`;

/** The answer to a measure given: 'distance · D Å' or 'angle · A°', between centres or not, then the nearest atoms, when
 * given, by their names on the measure's scene. */
export function measureAnswer(m: Said & Pick<Measure, "scene">, nearest: Nearest | null = null): string {
  const said = `${m.kind} · ${saidValue(m)}`;
  if (!nearest) return said;
  return `${said} · nearest atoms ${valueText("distance", nearest.distance)}: ${atomLabel(m.scene, nearest.a)} – ${
    atomLabel(m.scene, nearest.b)}`;
}

/** The answer to `measures`: one line per measure, 'N · distance D Å · S1, S2' ('D Å between centres' when it is,
 * 'distance –' when not measured on the scene shown), or 'no measures'. */
export function measuresList(measures: readonly (Said & Pick<Measure, "texts" | "measured">)[]): string {
  if (measures.length === 0) return "no measures";
  return measures.map((m, k) =>
    `${k + 1} · ${m.kind} ${m.measured ? saidValue(m) : "–"} · ${m.texts.join(", ")}`).join("\n");
}

/** The segments drawing the measures: centre to centre for a distance, S2's centre to S1's and to S3's for an angle;
 * none for a measure without centres (not measured on the scene shown). */
export function measureSegments(measures: readonly Pick<Measure, "kind" | "centres">[]): InteractionSegment[] {
  const out: InteractionSegment[] = [];
  for (const { kind, centres } of measures) {
    if (centres.length < COUNTS[kind]) continue;
    if (kind === "distance") out.push({ type: MEASURE, a: centres[0], b: centres[1] });
    else {
      out.push({ type: MEASURE, a: centres[1], b: centres[0] });
      out.push({ type: MEASURE, a: centres[1], b: centres[2] });
    }
  }
  return out;
}

/**
 * The values written as labels, for the measures each of whose selections is one atom, in their order: a distance's
 * at the midpoint of its two atoms, an angle's at its vertex atom (S2), saying the value as valueText writes it, a short
 * one's with one decimal and no unit; none for a measure without atoms (not measured on the scene shown).
 */
export function measureLabels(measures: readonly (Pick<Measure, "kind" | "atoms" | "value"> & Shortened)[]): Label[] {
  const out: Label[] = [];
  for (const { kind, atoms, value, short } of measures) {
    if (atoms.length < COUNTS[kind] || atoms.some((a) => a < 0)) continue;
    const text = short ? value.toFixed(1) : valueText(kind, value);
    const label: Label = { anchor: kind === "distance" ? [atoms[0], atoms[1]] : atoms[1], text };
    out.push(measureLabel(short ? { ...label, short } : label, atoms));
  }
  return out;
}

/** A distance or angle line read: its kind, where its word starts, its selections and whether its label is short. */
export type MeasureArgs = { kind: MeasureKind; word: number; selections: CommandSelection[]; short: boolean };
/** A `measures` line read: the list, or off. */
export type MeasuresArgs = { off: boolean };

/** A selection's text read at its position in the line: `selected` alone is the saved selection; a CommandError at its
 * place if it does not parse. */
function readSelection(text: string, position: number): CommandSelection {
  if (text.toLowerCase() === "selected") return { text, position, current: true, parsed: null };
  try {
    return { text, position, current: false, parsed: parseSelection(text) };
  } catch (e) {
    if (e instanceof SelectionError) throw new CommandError(e.message, position + e.position);
    throw e;
  }
}

/** Read 'distance S1, S2', with 'short', in any case, as a third part, or 'angle S1, S2, S3': a CommandError at the word for a
 * wrong number of selections (an empty one among them), or at a selection that does not parse. */
export function parseMeasure(kind: MeasureKind, line: string): MeasureArgs {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not a '${kind}' command`);
  const count = COUNTS[kind];
  const needs = `'${kind}' needs ${count === 2 ? "two" : "three"} selections: ${kind} ${
    Array.from({ length: count }, (_, k) => `S${k + 1}`).join(", ")}`;
  let at = word.index + word[0].length;
  const parts = line.slice(at).split(",");
  const short = kind === "distance" && parts.length === 3 && parts[2].trim().toLowerCase() === "short";
  if (short) parts.pop();
  const selections: CommandSelection[] = [];
  for (const part of parts) {
    const text = part.trim();
    if (!text || parts.length !== count) throw new CommandError(needs, word.index);
    selections.push(readSelection(text, at + (part.length - part.trimStart().length)));
    at += part.length + 1;
  }
  return { kind, word: word.index, selections, short };
}

/** Read 'measures' or 'measures off': a CommandError after the word for anything else. */
export function parseMeasures(line: string): MeasuresArgs {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not a 'measures' command`);
  const end = word.index + word[0].length;
  const rest = line.slice(end);
  const text = rest.trim();
  if (!text) return { off: false };
  if (text.toLowerCase() === "off") return { off: true };
  throw new CommandError("'measures' takes nothing, or off", end + (rest.length - rest.trimStart().length));
}

/**
 * Register `distance S1, S2[, short]`, `angle S1, S2, S3` and `measures [off]`, keeping the measures and drawing them through the
 * host. Each one given is added to those kept; `measures off` clears them. They follow the positions shown: follow()
 * (a trajectory frame) and the session's `scene` event (a pose, an object added or closed) recompute them, the masks
 * carried from each measure's origin onto a new installed scene; remove() (another scene opened, before its install)
 * clears them.
 */
export function registerMeasureCommands(commands: Commands, host: MeasureHost): MeasureLines {
  const session = host.session;
  let measures: readonly Measure[] = [];
  /** The list as a line left it (or as an object closed or renamed since writes it), each as it was measured then. */
  let asked = measures;
  let segments: InteractionSegment[] = [];
  let labels: readonly Label[] = NO_LABELS;
  /** Whether segments are drawn now. */
  let drawn = false;
  /** The atoms of the objects hidden (null: none), as the measures were last drawn. */
  let hidden: Uint8Array | null = null;

  /** Whether a selection of the measures has an atom of this mask. */
  const meets = (own: Uint8Array, mask: ArrayLike<number>) => own.some((v, i) => v !== 0 && mask[i] !== 0);
  /** The measures drawn: all but those that end on an atom of a hidden object. */
  const shown = () => measures.filter(({ masks }) => !hidden || !masks.some((mask) => meets(mask, hidden!)));
  /** Keep these measures: their segments drawn (when some are, or were) and their labels written, of those shown. */
  const keep = (next: readonly Measure[]) => {
    measures = next;
    hidden = session.hidden;
    const seen = shown();
    const drawing = measureSegments(seen);
    segments = drawing;
    const written = measureLabels(seen);
    labels = written.length > 0 ? written : NO_LABELS;
    if (drawing.length > 0 || drawn) host.draw?.(drawing);
    drawn = drawing.length > 0;
  };
  /** Keep this list, which a line leaves. */
  const ask = (next: readonly Measure[]) => {
    if (next.length > 0 || asked.length > 0) asked = next; // off again changes nothing
    keep(next);
  };
  /** Every measure of the list on the installed scene, at its positions now: on the scene its masks are for, with them;
   * on another, with its origin's masks carried onto it (carryBetween). A measure with an atom in an object closed is
   * dropped; one of whose masks selects no atom there is kept, not measured. */
  const measured = (list: readonly Measure[]): readonly Measure[] => {
    const scene = session.installed, next: Measure[] = [];
    if (!scene) return next;
    for (const m of list) {
      let masks = m.masks;
      if (m.scene !== scene) {
        const carry = carryBetween(m.origin.objects, session.objects, "atom");
        if (m.origin.masks.some((mask) => carry.closed(mask))) continue;
        masks = m.origin.masks.map((mask) => carry.mask(mask));
      }
      next.push(measureOn(m, scene, masks));
    }
    return next;
  };
  /** Recompute the measures kept. */
  const recompute = () => {
    if (measures.length === 0) return;
    const next = measured(measures);
    if (next.length < measures.length) asked = next;
    keep(next);
  };

  const register = (kind: MeasureKind, summary: string) => {
    const names = Array.from({ length: COUNTS[kind] }, (_, k) => `S${k + 1}`).join(", ");
    commands.register<MeasureArgs>({
      name: kind,
      usage: `${kind} ${names}${kind === "distance" ? "[, short]" : ""}`,
      summary,
      parse: (line) => parseMeasure(kind, line),
      run: (args) => {
        const texts: string[] = [];
        const masks: Uint8Array[] = [];
        let scene: Scene | null = null;
        for (const selection of args.selections) {
          const got = chosen(host, selection);
          if (got.atoms === 0) throw new CommandError(`'${selection.text}' selects no atoms`, selection.position);
          scene = got.scene;
          texts.push(got.text);
          masks.push(got.mask.slice());
        }
        const origin = { objects: session.objects, masks };
        const m = scene ? measureOn({ kind, texts, short: args.short, origin }, scene, masks) : null;
        if (!m || !m.measured) throw new CommandError(`'${kind}' measures nothing here`, args.word);
        if (!Number.isFinite(m.value)) {
          throw new CommandError("no angle: S1's or S3's centre is S2's", args.word);
        }
        ask([...measures, m]);
        if (kind !== "distance" || !betweenCentres(m)) return measureAnswer(m);
        return measureAnswer(m, nearestAtoms(m.scene.positions, m.masks[0], m.masks[1]));
      },
    });
  };
  register("distance",
    "Measures the distance between the centres of two selections, at the positions shown, and draws it; says their "
      + "nearest atoms too when one has several. With short, its number has one decimal and no unit, and is by what is seen "
      + "of its line or not drawn.");
  register("angle",
    "Measures the angle at the second selection's centre between the first's and the third's, and draws it.");
  commands.register<MeasuresArgs>({
    name: "measures",
    usage: "measures [off]",
    summary: "Lists the distances and angles measured, or clears them.",
    parse: parseMeasures,
    run: (args) => {
      if (!args.off) return measuresList(measures);
      ask([]);
      return "measures · off";
    },
  });
  // A new installed scene (a pose shown, an object added or closed) moves what is shown: the measures follow it. The
  // view calls remove() first when another scene is opened.
  session.on("scene", recompute);
  // An object hidden or shown: the measures that end on it go, or come back, none measured again. Told of a change of scene,
  // before it, they wait for it.
  session.on("objects", () => {
    if (measures.length === 0 || measures[0].scene !== session.installed) return;
    if (!sameAtoms(hidden ?? [], session.hidden ?? [])) keep(measures);
  });
  // An object renamed: the texts say its new name, nothing measured or drawn again.
  session.onRename((rewrite) => {
    if (measures.length === 0) return;
    asked = measures = measures.map((m) => ({ ...m, texts: m.texts.map(rewrite) }));
  });
  return {
    follow: recompute,
    now: () => asked,
    put: (state) => {
      asked = state;
      keep(measured(state));
    },
    remove: () => {
      if (measures.length > 0 || drawn) ask([]);
    },
    keep: () => {
      const kept = { measures, asked, segments, labels, drawn, hidden };
      return () => {
        ({ measures, asked, segments, labels, drawn, hidden } = kept);
        if (drawn) host.draw?.(segments);
      };
    },
    get measures() { return measures; },
    get used() { return measures.flatMap((m) => (m.scene === session.installed ? m.masks : [])); },
    get segments() { return segments; },
    get labels() { return labels; },
    linesOn: (mask) => shown().filter((m) => m.scene === session.installed).flatMap((m) => {
      const on = m.masks.map((own) => meets(own, mask));
      // Of an angle, from its vertex, S2, to S1 and to S3: each with its own ends.
      return measureSegments([m]).filter((_, k) => (m.kind === "distance" ? on[0] || on[1] : on[1] || on[2 * k]));
    }),
    sessionLines: () => measureSessionLines(measures.map((m) => ({ ...m, texts: writtenTexts(m) }))),
  };
}
