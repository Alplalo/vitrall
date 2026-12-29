// How an orbital's lobes are drawn: a colour for each sign, one pair for the occupied orbitals and one for the empty, how
// opaque they are, and whether the orbital is named under the molecule. Pure: the command `lobes`
// (session/lobe_commands.ts) and the panel change it, the opening (app/opening.ts) holds it, reps/lobes.ts draws it, and
// app/orbital_label.ts the name.
import { srgb } from "./light.ts";

/** The colours (#rrggbb, lower case) of the lobes where the orbital is positive and where it is negative. */
export interface LobePair {
  readonly positive: string;
  readonly negative: string;
}

/** The orbitals that have a pair of their own. */
export type LobeKind = "occupied" | "empty";

export interface LobeLook {
  readonly occupied: LobePair;
  readonly empty: LobePair;
  /** How opaque the lobes are, of either kind: 1 solid, under it translucent. */
  readonly opacity: number;
  /** Whether the orbital drawn is named, with its electrons, under the molecule. */
  readonly label: boolean;
}

/** The look the view starts with. */
export const LOBE_LOOK: LobeLook = {
  occupied: { positive: "#e36b4f", negative: "#4f87e3" },
  empty: { positive: "#e0a030", negative: "#2a9d8f" },
  opacity: 1,
  label: false,
};

/** The opacity the panel's Translucent gives. */
export const TRANSLUCENT = 0.65;

/** The kind of an orbital of this occupation, of any spin: occupied over half an electron, as the names HOMO and LUMO
 * part them. */
export function lobeKind(occupation: number): LobeKind {
  return occupation > 0.5 ? "occupied" : "empty";
}

/** A colour #rrggbb as the renderer takes it: its sRGB components, 0 to 1. */
export function rgbOf(color: string): [number, number, number] {
  return srgb(color);
}

/** Whether two pairs have the same colours. */
export function samePair(a: LobePair, b: LobePair): boolean {
  return a.positive === b.positive && a.negative === b.negative;
}

/** Whether two looks are the same. */
export function sameLook(a: LobeLook, b: LobeLook): boolean {
  return samePair(a.occupied, b.occupied) && samePair(a.empty, b.empty) && a.opacity === b.opacity && a.label === b.label;
}

/** Whether the lobes of both kinds have the colours they start with. */
export function defaultColors(look: LobeLook): boolean {
  return samePair(look.occupied, LOBE_LOOK.occupied) && samePair(look.empty, LOBE_LOOK.empty);
}

/** An opacity as the whole percent the command takes and answers. */
export function percentOf(opacity: number): number {
  return Math.round(opacity * 100);
}
