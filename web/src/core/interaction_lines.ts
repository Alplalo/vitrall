// The engine's interactions as segments to draw: from its events (with the scene's atom indices) and the scene's
// positions now, the straight pieces each one is drawn with, and the colour of each type. Pure: no DOM, no GPU.
//
//   hbond, hydrophobic, halogen, metal, contact      at_a → at_b
//   salt_bridge, pi_stacking, pi_t, cation_pi        centre of centre_a → centre of centre_b (each side at_a or at_b
//                                                    without its centre)
//   water_bridge, salt_bridge_water                  at_a → agua, agua → at_b
//   water_bridge2                                    at_a → agua, agua → agua2, agua2 → at_b
//
// An event whose atoms are missing (null, or not in the scene) draws nothing; so does a type without a colour.
// atomSegments gives the pieces drawn from atom to atom (the interactions' distances are written on those).
//
// The measures (session/measure_commands.ts) draw their segments with these, as the type MEASURE: a neutral dark grey
// of its own, seen on white and on dark backgrounds; no engine event has that type, so none draws in it. The periodic
// box (session/box_commands.ts) draws its 12 edges as the type BOX, a lighter neutral grey of its own, likewise never
// an engine event's. The overlaps (session/overlap_commands.ts) draw each pair of atoms too close as the type OVERLAP,
// an orange of its own, or OVERLAP_SEVERE, a red of its own, both read on white and on dark backgrounds; never an
// engine event's either.

/** A point (Å). */
export type Point = [number, number, number];

/** What a segment needs of an engine event (net/api.ts's EngineEvent has it), with the scene's atom indices. */
export interface InteractionEnds {
  type: string;
  at_a: number | null;
  at_b: number | null;
  agua: number | null;
  agua2: number | null;
  centre_a?: number[];
  centre_b?: number[];
  possible?: true;
}

/** One piece to draw, from a to b (the dashes are counted from a), with its interaction's type and, only in one that is
 * no more than possible, `possible`. */
export interface InteractionSegment {
  type: string;
  a: Point;
  b: Point;
  possible?: true;
}

/** The type of the measures' segments (distances and angles), drawn in their own colour. */
export const MEASURE = "measure";
/** The type of the periodic box's edges, drawn in their own colour. */
export const BOX = "box";
/** The type of an overlap's line (session/overlap_commands.ts), drawn in its own orange. */
export const OVERLAP = "overlap";
/** The type of a severe overlap's line, drawn in its own red. */
export const OVERLAP_SEVERE = "overlap_severe";

/** The colour of each type's lines (sRGB hex); the measures', the box's and the overlaps' last. */
export const INTERACTION_COLOURS: Readonly<Record<string, string>> = {
  hbond: "#2bb3c0",
  salt_bridge: "#d63fb0",
  salt_bridge_water: "#e08cc8",
  hydrophobic: "#b0a060",
  pi_stacking: "#3e9e6a",
  pi_t: "#3e9e6a",
  cation_pi: "#c2703d",
  halogen: "#8fbf3f",
  metal: "#8a5cc2",
  water_bridge: "#6fa9d6",
  water_bridge2: "#6fa9d6",
  contact: "#9a9a9a",
  [MEASURE]: "#6b6f78",
  [BOX]: "#8a8f98",
  [OVERLAP]: "#f28c00",
  [OVERLAP_SEVERE]: "#e0202a",
};

/** The types drawn from atom to atom. */
const DIRECT = new Set(["hbond", "hydrophobic", "halogen", "metal", "contact"]);
/** The types drawn from centre to centre (an atom on a side without its centre). */
const CENTRED = new Set(["salt_bridge", "pi_stacking", "pi_t", "cation_pi"]);
/** The types drawn through one water (agua). */
const ONE_WATER = new Set(["water_bridge", "salt_bridge_water"]);

/** A colour '#rrggbb' as its bytes, red, green, blue. */
export function colourBytes(hex: string): [number, number, number] {
  const v = Number.parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** An end of a piece: an atom, or the centre of several atoms (a ring, a charged group). */
type End = { atom: number | null } | { centre: number[] };

/** An event's ends, from its A side to its B side; null for a type drawn in no colour or along no path. */
function pathOf(e: InteractionEnds): End[] | null {
  if (!(e.type in INTERACTION_COLOURS)) return null;
  /** A side's centre, or its atom when it has none. */
  const side = (list: number[] | undefined, atom: number | null): End =>
    list && list.length > 0 ? { centre: list } : { atom };
  if (DIRECT.has(e.type)) return [{ atom: e.at_a }, { atom: e.at_b }];
  if (CENTRED.has(e.type)) return [side(e.centre_a, e.at_a), side(e.centre_b, e.at_b)];
  if (ONE_WATER.has(e.type)) return [{ atom: e.at_a }, { atom: e.agua }, { atom: e.at_b }];
  if (e.type === "water_bridge2") return [{ atom: e.at_a }, { atom: e.agua }, { atom: e.agua2 }, { atom: e.at_b }];
  return null;
}

/** The atom an end is, or null when it is the centre of several atoms (a centre of one atom is that atom). */
function endAtom(end: End): number | null {
  if ("atom" in end) return end.atom;
  return end.centre.length === 1 ? end.centre[0] : null;
}

/** An event drawn: its type, whether it is only possible, its ends and their points. */
interface DrawnPath {
  type: string;
  possible?: true;
  ends: End[];
  points: Point[];
}

/** Each event's ends with their points on the positions (x, y, z per atom, `atoms` atoms), for the events drawn. */
function drawnPaths(events: readonly InteractionEnds[], positions: Float32Array | readonly number[],
  atoms: number): DrawnPath[] {
  const valid = (i: number | null | undefined): i is number =>
    typeof i === "number" && Number.isInteger(i) && i >= 0 && i < atoms && i * 3 + 2 < positions.length;
  const at = (i: number | null | undefined): Point | null =>
    valid(i) ? [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]] : null;
  /** The mean of the centre's atoms; null when an atom is missing. */
  const centre = (list: number[]): Point | null => {
    const sum: Point = [0, 0, 0];
    for (const i of list) {
      const p = at(i);
      if (!p) return null;
      for (let k = 0; k < 3; k++) sum[k] += p[k];
    }
    return [sum[0] / list.length, sum[1] / list.length, sum[2] / list.length];
  };
  const out: DrawnPath[] = [];
  for (const e of events) {
    const ends = pathOf(e);
    if (!ends) continue;
    const path = ends.map((end) => "atom" in end ? at(end.atom) : centre(end.centre));
    if (path.some((p) => p === null)) continue;
    out.push({ type: e.type, ends, points: path as Point[], ...(e.possible && { possible: true }) });
  }
  return out;
}

/**
 * The segments drawing these events on the scene's positions now (x, y, z per atom, `atoms` atoms), in the events'
 * order, each event's pieces from its A side to its B side.
 */
export function interactionSegments(events: readonly InteractionEnds[], positions: Float32Array | readonly number[],
  atoms: number): InteractionSegment[] {
  const out: InteractionSegment[] = [];
  for (const { type, points, possible } of drawnPaths(events, positions, atoms)) {
    for (let k = 0; k + 1 < points.length; k++) {
      out.push({ type, a: points[k], b: points[k + 1], ...(possible && { possible }) });
    }
  }
  return out;
}

/**
 * The segments interactionSegments draws whose two ends are atoms, as those atoms' indices (a and b, from the A side),
 * in the same order: at_a → at_b, or a leg to or from a water; none that ends on the centre of several atoms (a ring,
 * a charged group).
 */
export function atomSegments(events: readonly InteractionEnds[], positions: Float32Array | readonly number[],
  atoms: number): { type: string; a: number; b: number }[] {
  const out: { type: string; a: number; b: number }[] = [];
  for (const { type, ends } of drawnPaths(events, positions, atoms)) {
    for (let k = 0; k + 1 < ends.length; k++) {
      const a = endAtom(ends[k]), b = endAtom(ends[k + 1]);
      if (a !== null && b !== null) out.push({ type, a, b });
    }
  }
  return out;
}
