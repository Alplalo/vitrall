// The lines drawn of a result of `interactions SEL` (interaction_commands.ts) and the distances written on them: those of
// every interaction it lists, but one that names a residue, or a bridging water, with an atom of a hidden object, and the
// possible ones while they are off (`interactions possible off`): those stay listed, their lines and their numbers come back
// as the object is shown, or they are, and nothing is asked again. No DOM here.
import { type InteractionSegment, interactionSegments } from "../core/interaction_lines.ts";
import type { Label } from "../core/labels.ts";
import { sameAtoms } from "../core/resolve.ts";
import type { Scene } from "../core/scene.ts";
import type { EngineEvent } from "../net/api.ts";
import { distanceLabels, eventsShown } from "./interaction_texts.ts";
import type { Session } from "./session.ts";

/** No labels: the one empty list, so an overlay comparing lists by identity sees no change. */
export const NO_LABELS: readonly Label[] = Object.freeze([]);

/** A result as its lines need it: its events, with the indices of the scene it is on. */
export interface Found {
  readonly scene: Scene;
  readonly events: readonly EngineEvent[];
}

/** The events whose lines are drawn while the atoms of `hidden` (null: none) are those of hidden objects: the others name a
 * residue, or a bridging water's, with one of them. */
export function eventsSeen({ scene, events }: Found, hidden: Uint8Array | null): readonly EngineEvent[] {
  if (!hidden) return events;
  const { residueIndex } = scene, away = new Uint8Array(scene.header.residues);
  for (let i = 0; i < hidden.length; i++) if (hidden[i]) away[residueIndex[i]] = 1;
  const water = (i: number | null): boolean => i !== null && away[residueIndex[i]] === 1;
  return events.filter((e) => !away[e.ra] && !away[e.rb] && !water(e.agua) && !water(e.agua2));
}

/** The lines drawn and their distances. */
export interface InteractionsDrawn {
  /** The distances written on the lines drawn, the switch aside: replaced on every change, never changed. */
  readonly distances: readonly Label[];
  /** Draw this result's lines in place of those drawn, on its scene's positions now. */
  show(found: Found): void;
  /** Take the lines away, if any are drawn. */
  clear(): void;
  /** Draw this result's lines again if they are drawn and other atoms are hidden with their objects than then. */
  follow(found: Found | undefined): void;
  /** The lines now: what is returned puts them back, and draws them. */
  keep(): () => void;
}

/** The lines of the interactions over a session's hidden objects and its switch of the possible ones, drawn through `draw`
 * (null: none). */
export function interactionsDrawn(session: Pick<Session, "installed" | "hidden" | "interactionPossible">,
  draw: (segments: InteractionSegment[] | null) => void): InteractionsDrawn {
  let drawn: InteractionSegment[] | null = null; // the lines drawn now
  let distances: readonly Label[] = NO_LABELS;
  let hidden: Uint8Array | null = null; // the atoms of the objects hidden, as the lines were drawn
  const show = (found: Found) => {
    const { scene, events } = found, { positions, header } = scene;
    hidden = session.hidden;
    const seen = eventsSeen({ scene, events: eventsShown(session, events) }, hidden);
    drawn = interactionSegments(seen, positions, header.atoms);
    draw(drawn);
    distances = distanceLabels(seen, positions, header.atoms);
  };
  return {
    get distances() { return distances; },
    show,
    clear: () => {
      if (drawn) draw(null);
      drawn = null;
      distances = NO_LABELS;
    },
    follow: (found) => {
      if (drawn && found && found.scene === session.installed && !sameAtoms(hidden ?? [], session.hidden ?? [])) show(found);
    },
    keep: () => {
      const kept = { drawn, distances, hidden };
      return () => {
        ({ drawn, distances, hidden } = kept);
        if (drawn) draw(drawn);
      };
    },
  };
}
