// The scenes left for another, kept to come back as they were. Everything that belongs to a scene (the session, the undo
// steps, the labels, the interactions, the surface…) holds its own values and gives one method, keep(): what it returns
// puts those very values back, once the scene they are of is shown again: nothing is evaluated, computed nor fetched
// again. app/index.ts lists those parts once, in the order they are put back; this file holds what they gave, by the key
// of each scene, and knows none of them but the camera's, which has no module of its own to give it.
// The styling of each scene left (session/scene_state.ts) is kept too, by its texts: what a scene that is not kept whole
// comes back with: one with a calculation, and one let go because too many atoms were kept.
// No DOM and no GPU here.
import type { Camera } from "../core/camera.ts";
import type { Origin } from "../session/origin.ts";
import { type SceneStyling, SceneStates } from "../session/scene_state.ts";

/** The most atoms the scenes kept whole hold together: beyond, the one left longest ago keeps its styling alone. */
export const KEPT_ATOMS = 10_000_000;

/** Something that belongs to the scene shown. */
export interface Part {
  /** Its values now: what is returned puts them back, on the scene they are of, shown again (nothing of the scene shown
   * between is left by then). */
  keep(): () => void;
}

/** An object of a scene kept: its name, and where it came from. */
export interface KeptObject {
  readonly name: string;
  readonly origin: Origin;
}

/** What keeping the scene shown needs of the view. */
export interface ParkedHost {
  /** What belongs to a scene, in the order it is put back. */
  parts(): readonly Part[];
  /** Whether the scene shown is one that comes back whole: any without a calculation. */
  whole(): boolean;
  /** Its objects open, in order. */
  objects(): readonly KeptObject[];
  /** How many atoms keeping it whole holds. */
  atoms(): number;
  /** Its styling, to be kept under that key; null when it has none to keep. */
  styling(key: string): SceneStyling | null;
}

/** A scene kept whole. */
interface Kept {
  readonly objects: readonly KeptObject[];
  readonly atoms: number;
  readonly back: readonly (() => void)[];
}

export class Parked {
  readonly #host: ParkedHost;
  /** The scenes kept whole, by key, the one left longest ago first. */
  readonly #whole = new Map<string, Kept>();
  /** The styling of each scene left. */
  readonly #states = new SceneStates();
  /** The scenes that are not kept whole only because too many atoms were. */
  readonly #letGo = new Set<string>();

  constructor(host: ParkedHost) {
    this.#host = host;
  }

  /** Keep the scene shown, of that key, as it is left: its styling, and all of it when it comes back whole. One that
   * alone holds more than KEPT_ATOMS keeps its styling, the others kept staying; else those left longest ago are let go
   * until all fit. */
  leave(key: string): void {
    const host = this.#host;
    this.#whole.delete(key);
    this.#letGo.delete(key);
    const styling = host.styling(key);
    if (styling) this.#states.save(key, styling);
    if (!this.whole) return;
    const atoms = host.atoms();
    if (atoms > KEPT_ATOMS) {
      this.#letGo.add(key);
      return;
    }
    let held = atoms;
    for (const kept of this.#whole.values()) held += kept.atoms;
    for (const [oldest, kept] of this.#whole) {
      if (held <= KEPT_ATOMS) break;
      this.#whole.delete(oldest);
      this.#letGo.add(oldest);
      held -= kept.atoms;
    }
    this.#whole.set(key, { objects: host.objects(), atoms, back: host.parts().map((part) => part.keep()) });
  }

  /** Whether the scene shown, left now, would come back whole (but for the atoms kept): never in a view that lists no
   * parts, where nothing would put it back. */
  get whole(): boolean {
    return this.#host.whole() && this.#host.parts().length > 0;
  }

  /** The objects of the scene of that key, kept whole; null when it is not. */
  objects(key: string): readonly KeptObject[] | null {
    return this.#whole.get(key)?.objects ?? null;
  }

  /** Take the scene of that key, kept whole, out of those kept: what is returned puts it back, once the scene shown has
   * been left. Throws when it is not kept whole. */
  take(key: string): () => void {
    const kept = this.#whole.get(key);
    if (!kept) throw new Error(`the scene ${key} is not kept`);
    this.#whole.delete(key);
    return () => { for (const back of kept.back) back(); };
  }

  /** The scene of that key is opened from its entry again: the styling kept of it, if any, and whether it was let go for
   * the atoms kept. None of it is kept whole any more, nor, started anew (`fresh`), its styling. */
  reopen(key: string, fresh: boolean): { styling: SceneStyling | undefined; letGo: boolean } {
    this.#whole.delete(key);
    const letGo = this.#letGo.delete(key) && !fresh;
    if (fresh) this.#states.forget(key);
    return { styling: this.#states.saved(key), letGo };
  }
}

/** The camera, as a part of the scene it looks at: where it is and looks, and its clipping planes. */
export const cameraPart = (camera: Camera): Part => ({
  keep: () => {
    const { target, distance, rotation, fovY, extent, front } = camera, at = [...target] as typeof target;
    return () => {
      Object.assign(camera, { target: at, distance, rotation, fovY, extent, front });
      camera.version++;
    };
  },
});
