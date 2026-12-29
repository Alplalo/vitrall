// What the view does as an object is put somewhere else (`place`, session/place_commands.ts): the Session writes where
// things are (Session.setPlaces), and here what is drawn, measured and found on them follows, as it follows a frame of a
// trajectory (`follow`, a frame's too). Undo's part (`apply`), and the lines that put back where a copy's atoms were taken
// (`context`), are here with it; and both commands that place, `place` and `superpose`, are registered here.
// Only types of the renderer are imported here: main.ts loads it once the browser has WebGPU.
import type { Camera } from "../core/camera.ts";
import type { Place } from "../core/place.ts";
import type { Commands } from "../session/commands.ts";
import { laidOf } from "../session/laid.ts";
import { type Places, placesWith } from "../session/object_list.ts";
import { placeLine, registerPlaceCommand } from "../session/place_commands.ts";
import type { Playback } from "../session/playback.ts";
import { type Poses, reachBounds } from "../session/pose_browser.ts";
import type { Session } from "../session/session.ts";
import { registerSuperposeCommand } from "../session/superpose_commands.ts";
import { pointsReach } from "../session/view_line.ts";
import type { Atoms } from "./atoms.ts";

/** What placing objects needs of the view. */
export interface PlacesHost {
  readonly session: Session;
  readonly camera: Camera;
  /** Where the positions go: those of a frame shown without its water never as NaN (placing, app/frame_shown.ts). */
  readonly renderer: { setPositions(positions: Float32Array): void };
  readonly atoms: Pick<Atoms, "builtBounds" | "drawAtoms" | "drawnBounds" | "followFrame" | "resetDrawn">;
  readonly surface: { follow(): void };
  /** The interactions, the measures, the overlaps and the box; the fit and the wrapping in force, as a copy's lines. */
  readonly analysis: {
    follow(again: boolean): void;
    readonly align: { sessionLines(): string[] };
    readonly wrap: { contextLine(): string };
    readonly box: { readonly corners: ArrayLike<number> | null };
  };
  readonly playback: Pick<Playback, "trajectory">;
  /** Its loaded scene is the installed one, its bounds those drawn. */
  readonly poses: Pick<Poses, "browser">;
}

/** Where the objects are put, in the view. */
export interface PlacesView {
  /** The positions drawn changed: the cartoon, the surface and the analysis follow. `again`: a frame's, those of the same
   * frame drawn again (Analysis.follow). */
  follow(again: boolean): void;
  /** Put the object of this id there, or back where its file has it (null); a docking takes the poses kept from it. */
  place(id: number, place: Place | null): void;
  /** Register `place` and `superpose`, on this view. */
  register(commands: Commands): void;
  /** Put every object where these say (Session.places as they were): undo and redo. */
  apply(places: Places): void;
  /** The lines that put back what the positions shown are taken at: where each object that has a place is; the pose shown;
   * on a trajectory, after `align off` (no earlier copy's left), `wrap on` or `wrap off`, the fit in force and the frame. */
  context(): string[];
  /** How many times objects were put elsewhere: a capture sampling meanwhile mixes two views. */
  readonly draws: number;
}

export function createPlaces(host: PlacesHost): PlacesView {
  const { session, camera, atoms } = host;
  let draws = 0;

  const follow = (again: boolean): void => {
    atoms.followFrame(); // the cartoon, if any
    host.surface.follow(); // the surface, if any, is computed again
    host.analysis.follow(again); // so do the interactions, the measures, the overlaps and the box
    camera.version++; // the occlusion restarts as when the camera moves
  };

  const apply = (places: Places): void => {
    const before = session.installed;
    if (!session.setPlaces(places)) return;
    draws++;
    const scene = session.installed!, loaded = host.poses.browser?.loaded;
    if (loaded) loaded.scene = scene;
    if (scene === before) {
      host.renderer.setPositions(scene.positions);
      follow(true);
    } else {
      // A lone object's first place: its installed scene is another, which the cartoon, the surface and all that hears the
      // session's `scene` are made on already. The interactions, which keep their result on the same atoms, are asked again.
      atoms.resetDrawn();
      atoms.drawAtoms(scene, session.style, session.drawRules);
      host.analysis.follow(true);
      camera.version++;
    }
    // What the poses' Frame frames without a receptor: what is drawn now, where it is now, as after a restyle.
    if (loaded) loaded.atomBounds = loaded.bounds = atoms.builtBounds(scene);
    // The camera stays; its clipping takes in what is drawn now, as for an object added, and the box, which followed.
    reachBounds(camera, atoms.drawnBounds(scene));
    const { corners } = host.analysis.box;
    if (corners) camera.extent = Math.max(camera.extent, pointsReach(camera.target, corners));
  };

  const place = (id: number, at: Place | null): void => apply(placesWith(session.objects, id, at));

  return {
    follow,
    apply,
    place,
    register: (commands) => {
      registerPlaceCommand(commands, { get objects() { return session.objects; }, place });
      registerSuperposeCommand(commands, { session, place, frame: () => {
        const { trajectory } = host.playback;
        return trajectory ? trajectory.shown + 1 : null;
      } });
    },
    context: () => {
      const docking = host.poses.browser, { align, wrap } = host.analysis;
      return [...session.objects.flatMap((o) => (o.place
        ? [placeLine(o.name, o.place, laidOf(session.objects, o)?.on.name)] : [])),
        ...(docking ? [`pose ${docking.shown + 1}`] : []),
        ...(host.playback.trajectory ? ["align off", wrap.contextLine(), ...align.sessionLines()] : [])];
    },
    get draws() { return draws; },
  };
}
