// The handle the `vitrall check` scenario drives the interactive view through.
// Its state is live: every getter reads the view's current value. Page elements are not in it: the scenario looks
// them up by their DOM id. Only types are imported here, so that the renderer still loads only once WebGPU is there.
import type { Camera } from "../core/camera.ts";
import type { Loaded } from "../app/content.ts";
import type { Frames } from "../core/frames.ts";
import type { Rule, Style } from "../core/palette.ts";
import type { PoseList } from "../core/poses.ts";
import type { LOOKS as Looks, Renderer } from "../gpu/renderer.ts";
import type { Scene } from "../core/scene.ts";
import type { SessionObject } from "../session/session.ts";

/** What the scenario reads of the trajectory open in the view. */
export interface CheckTrajectory {
  readonly stream: Frames;
}

/** What the scenario reads of the pose browser open in the view. */
export interface CheckPoses {
  readonly list: PoseList;
  readonly receptor: Scene | null;
  readonly requested: number;
  readonly shown: number;
  readonly loaded: Loaded;
}

export interface CheckApp {
  readonly renderer: Renderer;
  readonly camera: Camera;
  /** The scenes the server lists. */
  readonly scenes: readonly { name: string; kind: string }[];
  /** GPU validation errors so far. */
  readonly gpuErrors: readonly string[];
  readonly looks: typeof Looks;
  readonly lookName: string;
  readonly style: Style;
  readonly rules: readonly Rule[];
  readonly targets: ReturnType<Renderer["targets"]>;
  /** The scene whose atoms are in the renderer's buffers. */
  readonly installed: Scene | null;
  /** The objects open, in order (the session's). */
  readonly objects: readonly SessionObject[];
  /** The atom picked (an index into the installed scene), or null. */
  readonly picked: number | null;
  readonly trajectory: CheckTrajectory | null;
  readonly poses: CheckPoses | null;
  /** Frames drawn while playing. */
  readonly drawnWhilePlaying: number;
  /** The pose selection the latest click or key started. */
  readonly lastSelection: Promise<number | null> | null;
  /** Once the files dropped so far are shown, or refused. */
  readonly dropsEnded: Promise<void>;
  clearLastSelection(): void;
  /** Open the scene `name`, as it was left if it was opened before; `fresh`, started anew. */
  open(name: string, how?: { readonly fresh?: boolean }): Promise<void>;
  seekTo(k: number): Promise<number | null>;
  refreshOrbital(): Promise<void>;
  hexColor(rgb: readonly number[]): string;
}
