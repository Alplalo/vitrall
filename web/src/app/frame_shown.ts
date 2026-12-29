// What shows a frame of the trajectory: its positions as read, wrapped while `wrap on`, then fitted while an alignment or
// a centring is in force, written into the trajectory's scene, put where its place says in the scene installed, and
// uploaded. What follows the positions drawn (the cartoon, the surface, the interactions, the box…) is the host's.
// Here too, what frames that may come without their water (core/parts.ts) need of the view: their streams (framesOf),
// whether the water is needed (createNeed), and how its atoms, without a place, go to the GPU (placing).
import { applyFit, type Fit } from "../core/fit.ts";
import type { Label } from "../core/labels.ts";
import { ownBlock, placeFrame } from "../core/layout.ts";
import { atOrigin, dryAtoms, type Part, partNeeded, Parts } from "../core/parts.ts";
import type { Scene } from "../core/scene.ts";
import type { Point, Wrapped } from "../core/wrap.ts";
import { api } from "../net/api.ts";
import type { Playback, Trajectory } from "../session/playback.ts";
import type { Session } from "../session/session.ts";
import type { Wrapping } from "../session/wrap_commands.ts";

/** The frames of a trajectory, `name` its entry and `scene` its scene (`info` what its header says of them), read from the
 * server whole, or without their water while `needed` says so. */
export function framesOf(name: string, scene: Scene, info: { readonly frames: number; readonly time: number | null },
  needed: () => Part = () => "whole"): Parts {
  const { categories, header } = scene;
  return new Parts({ name, atoms: header.atoms, frames: info.frames, time: info.time, cell: header.box, fetch: api,
    dry: dryAtoms(categories, header.categories.indexOf("water")), needed });
}

/** The renderer as the atoms go to it: while `lacking` (the frame shown is without its water), the atoms without a place
 * go to the origin, never as NaN; they are hidden. */
export function placing<R extends object>(renderer: R, lacking: () => boolean): R {
  return new Proxy(renderer, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      const run = (value as (...args: unknown[]) => unknown).bind(target);
      // The arrays built for an upload are changed in place; the positions are the scene's, which keep what they lack.
      const inPlace = key === "setAtoms" || key === "updateAtoms";
      if (!inPlace && key !== "setPositions") return run;
      return (numbers: Float32Array, ...rest: unknown[]) => run(lacking() ? atOrigin(numbers, inPlace) : numbers, ...rest);
    },
  });
}

/** What the view does with the atoms of the frames. */
export interface NeedHost {
  readonly playback: Pick<Playback, "trajectory">;
  readonly session: Pick<Session, "installed" | "objects" | "picked">;
  /** The atoms of the installed scene as drawn: four numbers each, the fourth its radius, 0 when hidden. The array is
   * another when any changes. */
  drawnAtoms(scene: Scene): Float32Array;
  /** Whether something that looks at every atom is followed. */
  everything(): boolean;
  /** The atoms in use, each a mask over the installed scene's. */
  used(): readonly Uint8Array[];
  /** Those of the fit in force, each a mask over the trajectory's own. */
  fitted(): readonly Uint8Array[];
  /** The labels written at the atoms of the installed scene: another list when any changes. */
  labels(): readonly Label[];
}

/** What is needed now of the frames of the trajectory open (partNeeded, on its own atoms). A label and the pick are drawn
 * at their atoms, which are in use too. Asked several times a frame: worked out again only as something changes. */
export function createNeed(host: NeedHost): () => Part {
  let last: { from: readonly unknown[]; part: Part } | null = null;
  return () => {
    const own = host.playback.trajectory?.scene, { installed, objects, picked } = host.session;
    if (!own || !installed || host.everything()) return "whole";
    const drawn = host.drawnAtoms(installed), used = host.used(), fitted = host.fitted(), labels = host.labels();
    const from = [own, installed, drawn, labels, picked, used.length, ...used, ...fitted];
    if (last?.from.length === from.length && from.every((v, i) => v === last!.from[i])) return last.part;
    const id = objects.find((o) => o.kind === "trajectory")?.id;
    const block = installed.positions === own.positions || id === undefined ? null : ownBlock(installed, id);
    const start = block?.start ?? 0, count = own.header.atoms;
    const radii = new Float32Array(count), named = new Uint8Array(installed.header.atoms);
    for (let i = 0; i < count; i++) radii[i] = drawn[4 * (start + i) + 3];
    for (const { anchor } of labels) for (const i of typeof anchor === "number" ? [anchor] : anchor) named[i] = 1;
    if (picked !== null) named[picked] = 1;
    const part = partNeeded(own.categories, own.header.categories.indexOf("water"), radii,
      [...[...used, named].map((mask) => mask.subarray(start, start + count)), ...fitted]);
    last = { from, part };
    return part;
  };
}

/** What showing a frame needs of the view. */
export interface FrameShownHost {
  readonly playback: Pick<Playback, "trajectory" | "on">;
  readonly session: Pick<Session, "installed" | "objects">;
  readonly renderer: { setPositions(positions: Float32Array): void };
  /** How each frame is wrapped now, or null (WrapLines.wrapping). */
  wrapping(): Wrapping | null;
  /** The rigid motion a frame, wrapped already, is to be drawn with, or null (AlignLines.motion). */
  motion(positions: Float32Array): Fit | null;
  /** The positions drawn changed. `again`: those of the same frame, drawn again. */
  follow(again: boolean): void;
}

/** The frame shown. */
export interface FrameShown {
  /**
   * Show frame k, its positions as read: wrapped, then fitted; the trajectory's scene then holds them as drawn (playback
   * put them there as read), so a style change, the interactions, the measures, the labels and the box follow the
   * positions drawn.
   */
  show(read: Float32Array, k: number): void;
  /** Draw the frame shown again (wrap, align or center on or off), its scene's positions written back. */
  redraw(): void;
  /** The frame shown's positions before the fit, on the trajectory open: as read, or wrapped. */
  unfitted(t: Trajectory): Float32Array;
  /** Frame k's positions before the fit, wrapped as the frames are when it is asked for. */
  frame(k: number): Promise<Float32Array>;
  /** The frame shown as read and as wrapped, frame 1 as read and the motion of the fit: frame 1 is there again as their
   * trajectory is opened again, and what is returned then puts the others back; nothing is drawn. */
  keep(): () => void;
  /** The trajectory closed, or another scene opens: its frames are let go. */
  forget(): void;
  /** Frame 1's positions as read, while a trajectory with cells is open. */
  readonly first: Float32Array | null;
  /** The rigid motion the frame shown was drawn with (`align`, `center`), or null: the box's corners go through it. */
  readonly motion: Fit | null;
  /** What the frame shown is wrapped around, before that motion; null when it is not wrapped. */
  readonly centre: Point | null;
  /** How many times a frame's positions were uploaded (a frame shown, or drawn again). */
  readonly draws: number;
}

export function createFrameShown(host: FrameShownHost): FrameShown {
  const { playback, session, renderer } = host;
  /** The frame shown's positions as read (never wrapped nor fitted), with the trajectory's scene they belong to, and as
   * wrapped. */
  let shown: { key: object; read: Float32Array; whole: Wrapped | null } | null = null;
  let first: Float32Array | null = null;
  let motion: Fit | null = null;
  let draws = 0;
  /** Frame 1's positions of each trajectory kept (keep), by its scene, for as long as that is. */
  const firsts = new WeakMap<Scene, Float32Array>();

  // The scene of a trajectory just opened holds frame 1, until another is shown; one that comes back holds the frame it
  // was left at, and its frame 1 is the one kept: nothing is copied.
  playback.on("open", () => {
    const t = playback.trajectory;
    first = t && !t.energies && t.stream.cell(0) ? firsts.get(t.scene) ?? t.scene.positions.slice() : null;
  });

  /** What is kept of the frame shown, on this trajectory; null when none was shown since it opened: its scene holds
   * frame 1 then. */
  const kept = (t: Trajectory) => (shown && shown.key === t.scene ? shown : null);

  const draw = (read: Float32Array, k: number, again: boolean) => {
    draws++; // a capture sampling meanwhile mixes two positions (figureView.redraws)
    const t = playback.trajectory;
    // The cell is that of the very frame: the trajectory's `shown` may still be the one before.
    const whole = t ? host.wrapping()?.(read, t.stream.cell(k)) ?? null : null;
    if (t) shown = { key: t.scene, read: read === t.scene.positions ? read.slice() : read, whole };
    const unfitted = whole ? whole.positions : read;
    motion = host.motion(unfitted);
    const positions = motion ? applyFit(unfitted, motion) : unfitted;
    if (t && (positions !== read || again)) t.scene.positions.set(positions);
    // A frame moves the trajectory object's atoms only: alone, its scene is the installed one; among other objects,
    // or put elsewhere, the frame goes, where its place puts it, to the installed scene's positions of its own block
    // (placeFrame), then uploaded.
    const installed = session.installed;
    const trajectory = session.objects.find((o) => o.kind === "trajectory");
    if (!installed || !trajectory || installed.positions === trajectory.scene.positions) {
      renderer.setPositions(positions);
    } else {
      placeFrame(installed, trajectory.id, positions, trajectory.place);
      renderer.setPositions(installed.positions);
    }
    host.follow(again);
  };

  return {
    show: (read, k) => draw(read, k, false),
    redraw: () => {
      const t = playback.trajectory;
      if (t) draw(kept(t)?.read ?? t.scene.positions, t.shown, true);
    },
    unfitted: (t) => {
      const now = kept(t);
      return now ? now.whole?.positions ?? now.read : t.scene.positions;
    },
    frame: async (k) => {
      const t = playback.trajectory;
      if (!t) throw new Error("no trajectory is open");
      const wrapping = host.wrapping(), read = await t.stream.read(k); // whole, whatever is sought meanwhile
      return wrapping?.(read, t.stream.cell(k))?.positions ?? read;
    },
    keep: () => {
      const t = playback.trajectory, kept = { shown, motion };
      if (t && first) firsts.set(t.scene, first);
      return () => { ({ shown, motion } = kept); };
    },
    forget: () => {
      shown = null;
      first = null;
      motion = null;
    },
    get first() { return first; },
    get motion() { return motion; },
    get centre() { return shown?.whole?.centre ?? null; },
    get draws() { return draws; },
  };
}
