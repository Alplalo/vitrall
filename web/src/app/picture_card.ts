// The card of a picture about to be rendered (`png … card`): what the renderer holds then and the session's selection,
// given to core/covered.ts and session/card.ts. It is worked out at once, before the render waits for the GPU, so that
// nothing that changes while the picture is rendered or saved reaches it. Without `card` nothing here is called.
import type { Camera } from "../core/camera.ts";
import { glassOf, sticksOf } from "../core/coordination.ts";
import { covered, type Drawn } from "../core/covered.ts";
import { partOpacities } from "../core/palette.ts";
import { plateGeometry } from "../core/plate.ts";
import type { Renderer } from "../gpu/renderer.ts";
import { cardLines } from "../session/card.ts";
import { CARD_NEEDS } from "../session/figure_commands.ts";
import type { Session } from "../session/session.ts";
import { ribbonAnchors } from "./framing.ts";

/** What a card reads of the view. */
export interface CardView {
  readonly session: Pick<Session, "installed" | "selection" | "hidden" | "drawRules" | "modifiers">;
  readonly renderer: Pick<Renderer, "uploaded" | "cartoon" | "surface" | "lobes">;
}

/** What is read of it for what is drawn alone. */
export interface DrawnView {
  readonly session: Pick<Session, "installed" | "drawRules">;
  readonly renderer: Pick<Renderer, "uploaded" | "cartoon" | "surface">;
}

/** Whether there is a selection on the scene shown, for a card to be of. */
export function hasSelection({ installed, selection }: Pick<Session, "installed" | "selection">): boolean {
  return installed !== null && selection?.scene === installed && selection.atoms > 0;
}

/** What the renderer holds now, for core/covered.ts, or null when nothing is shown. The metals' bonds, rods of glass, are left
 * out: one hides nothing. */
export function drawnNow({ session: { installed: scene, drawRules }, renderer }: DrawnView): Drawn | null {
  const uploaded = renderer.uploaded();
  if (!scene || !uploaded) return null;
  const glass = glassOf(scene), all = sticksOf(scene);
  return { atoms: uploaded.atoms, sticks: uploaded.sticks, opacities: partOpacities(scene, drawRules, "atoms"),
    residueIndex: scene.residueIndex, bonds: glass ? all.filter((_, k) => !glass[k >> 1]) : all, partial: scene.partial,
    asked: scene.asked, ribbon: renderer.cartoon, surface: renderer.surface };
}

/** The lines of the card of the picture `width` × `height` that `shot` takes now; throws without a selection. A ribbon is of
 * the selection when its anchor is (ribbonAnchors): hiding that atom takes it away. */
export function pictureCard({ session, renderer }: CardView, shot: Camera, width: number, height: number): string[] {
  const { installed: scene, selection, hidden, modifiers } = session, drawn = drawnNow({ session, renderer });
  if (!scene || !selection || !hasSelection(session) || !drawn) throw new Error(CARD_NEEDS);
  const { mask } = selection, { cartoon: ribbon } = renderer;
  const size = modifiers.plate === undefined ? { width, height } : plateGeometry(width, height).figure;
  const anchors = ribbonAnchors(scene);
  const own = Uint8Array.from(anchors, (anchor, r) => (ribbon?.drawn[r] && anchor >= 0 && mask[anchor] ? 1 : 0));
  return cardLines({ scene, mask, hidden, atoms: drawn.atoms, ribbons: ribbon?.drawn ?? null, own, cut: shot.front !== null,
    lobes: renderer.lobes.length > 0, covered: covered(drawn, { atoms: mask, ribbons: own }, shot, size.width, size.height) });
}
