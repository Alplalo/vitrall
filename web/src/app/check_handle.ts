// The CheckApp handle `vitrall check` drives the view through (check/harness.ts): live getters on what startApp has.
// Only types of the renderer are imported here: main.ts loads it once the browser has WebGPU.
import type { Camera } from "../core/camera.ts";
import type { CheckApp } from "../check/harness.ts";
import type { LOOKS as Looks, Renderer } from "../gpu/renderer.ts";
import type { Playback } from "../session/playback.ts";
import type { Poses } from "../session/pose_browser.ts";
import type { Session } from "../session/session.ts";
import { hexColor } from "../ui/rules_list.ts";
import type { Drops } from "./drops.ts";
import type { Opening } from "./opening.ts";

/** What the handle reads and runs of the view. */
export interface CheckHandleParts {
  readonly renderer: Renderer;
  readonly camera: Camera;
  /** The scenes the server lists. */
  readonly scenes: readonly { name: string; kind: string }[];
  /** GPU validation errors so far. */
  readonly gpuErrors: readonly string[];
  readonly looks: typeof Looks;
  readonly session: Session;
  /** The render targets as they are now. */
  readonly view: { readonly targets: CheckApp["targets"] };
  readonly playback: Playback;
  readonly poses: Poses;
  readonly opening: Opening;
  readonly drops: Drops;
  /** The orbital panel's menu and isovalue field, which the scenario sets before it asks for a refresh. */
  readonly orbitalSelect: HTMLSelectElement;
  readonly isoInput: HTMLInputElement;
}

/** Build the handle: every getter reads the view's current value. */
export function createCheckHandle({ renderer, camera, scenes, gpuErrors, looks, session, view, playback, poses,
  opening, drops, orbitalSelect, isoInput }: CheckHandleParts): CheckApp {
  return {
    renderer,
    camera,
    scenes,
    gpuErrors,
    get looks() { return looks; },
    get lookName() { return session.look; },
    get style() { return session.style; },
    get rules() { return session.rules; },
    get targets() { return view.targets; },
    get installed() { return session.installed; },
    get objects() { return session.objects; },
    get picked() { return session.picked; },
    get trajectory() { return playback.trajectory; },
    get poses() { return poses.browser; },
    get drawnWhilePlaying() { return playback.drawnWhilePlaying; },
    get lastSelection() { return poses.lastSelection; },
    get dropsEnded() { return drops.ended; },
    clearLastSelection: () => poses.clearLastSelection(),
    open: opening.open,
    // The scenario reads the positions uploaded: the frame is there once its water is.
    seekTo: async (k) => {
      const drawn = await playback.seekTo(k);
      await playback.hold();
      return drawn;
    },
    // The orbital and the isovalue the scenario set in the menu and the field are held, as the panel's change does,
    // then drawn.
    refreshOrbital: async () => {
      opening.chooseOrbital(Number(orbitalSelect.value));
      opening.chooseIso(Number(isoInput.value));
      await opening.refreshOrbital();
    },
    hexColor,
  };
}
