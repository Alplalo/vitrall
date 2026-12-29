// The pick: the picked atom named on a tag over the canvas, where it is drawn, and in the panel.
import type { Camera } from "../core/camera.ts";
import { screenPosition } from "../core/pick.ts";
import { atomLabel } from "../core/scene.ts";
import type { Session } from "../session/session.ts";
import { $ } from "./dom.ts";

export interface PickTagOptions {
  /** The installed scene and the pick: the tag follows the Session's 'pick' event. */
  readonly session: Session;
  readonly camera: Camera;
  /** The canvas the tag is placed over. */
  readonly canvas: HTMLCanvasElement;
  /** The render targets' width over their height. */
  readonly aspect: () => number;
}

const setHidden = (element: HTMLElement, hidden: boolean) => {
  if (element.hidden !== hidden) element.hidden = hidden;
};
const setText = (element: HTMLElement, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};

/**
 * The panel's Picked text: the atom's label, then its coordinates to 1/100 Å, the last one and its unit joined by a
 * no-break space, so that a line never ends with the unit alone ('A:BEN 1 · C1 · 1.23, -4.56, 16.66 Å').
 */
export function pickedText(label: string, p: ArrayLike<number>): string {
  return `${label} · ${p[0].toFixed(2)}, ${p[1].toFixed(2)}, ${p[2].toFixed(2)} Å`;
}

/**
 * Find the pick tag and panel by their DOM ids and subscribe them to the Session; returns the function that shows the
 * pick as it is now, for the render loop to call on every frame, so the tag follows the camera and the frames.
 */
export function mountPickTag({ session, camera, canvas, aspect }: PickTagOptions): () => void {
  const pickTag = $("pick-tag");
  const pickPanel = $("pick-panel");
  const pickedPanel = $("picked");
  /** Show the pick as it is now: called on every animation frame, so the tag follows the camera and the frames. */
  const showPick = () => {
    const scene = session.installed, i = session.picked;
    if (!scene || i === null) {
      setHidden(pickTag, true);
      setHidden(pickPanel, true);
      return;
    }
    const p = scene.positions.subarray(i * 3, i * 3 + 3);
    const label = atomLabel(scene, i);
    setText(pickedPanel, pickedText(label, p));
    setHidden(pickPanel, false);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const at = screenPosition(camera, p, w, h, aspect());
    if (!at || at[0] < 0 || at[0] > w || at[1] < 0 || at[1] > h) {
      setHidden(pickTag, true);
      return;
    }
    setText(pickTag, label);
    pickTag.style.left = `${at[0]}px`;
    pickTag.style.top = `${at[1]}px`;
    setHidden(pickTag, false);
  };
  session.on("pick", showPick);
  return showPick;
}
