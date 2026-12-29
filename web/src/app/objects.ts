// Adding, closing, hiding and showing objects in the view (structures and one trajectory, beside a docking too, for
// now): an object added or closed is queued with the openings and pose changes, and installed through the Stage once
// no export or refresh is in progress; the installed scene (the composition of the objects) is drawn again in its
// place. What a person adds beside another object gets a colour of its own and is brought into the picture (arrived);
// what a session's line adds comes bare, since the file says both.
// A trajectory added opens its playback, and closing it closes the playback. Beside a docking, the pose browser's loaded
// scene follows the installed one; closing the docking drops the pose browser. A pose added (`pose add N`) is an object of kind 'pose', closed, hidden and shown as any other; so is one copied from a selection
// (`object NAME = SEL`), of kind 'structure', made in the same queue, and so is one atoms moved to (`, move`), hidden
// when the object they left is. An object renamed is renamed at once: nothing is drawn again, so it waits for nothing. What waits in the queue knows its object by its id, and asks again, as its turn
// comes, whether the name it would give can be given.
import type { Camera } from "../core/camera.ts";
import { glassOf, sticksOf } from "../core/coordination.ts";
import { formatCount } from "../core/format.ts";
import { ownBlock } from "../core/layout.ts";
import { addedColor, nameObject, subScene } from "../core/objects.ts";
import { build } from "../core/palette.ts";
import type { Part } from "../core/parts.ts";
import type { Scene } from "../core/scene.ts";
import type { Renderer } from "../gpu/renderer.ts";
import { addRefusal, centreOf, insideShown, shownBox } from "../session/joining.ts";
import type { Moving } from "../session/object_commands.ts";
import { onlyShown } from "../session/object_list.ts";
import { entryName, nameRefusal } from "../session/object_names.ts";
import type { Playback } from "../session/playback.ts";
import type { MadeFrom } from "../session/origin.ts";
import { carbonsRule, dockingObject, keepPose, keepRefusal, type KeptPose, type Poses, reachBounds }
  from "../session/pose_browser.ts";
import type { Session } from "../session/session.ts";
import type { Stage } from "../session/stage.ts";
import { fetchScene } from "./content.ts";
import { framesOf } from "./frame_shown.ts";

/** What adding, closing, hiding and showing objects need of the view. */
export interface ObjectsViewHost {
  readonly renderer: Renderer;
  readonly camera: Camera;
  /** The session: its objects, the installed scene, the style and the rules to draw with. */
  readonly session: Session;
  /** The opening queue and interlocks: adding and closing run in its queue, and install through it. */
  readonly stage: Stage;
  /** The trajectory's playback: opened for a trajectory added, closed before the trajectory object closes. */
  readonly playback: Playback;
  /** What is needed now of the frames of the trajectory open (createNeed); not given, every atom. */
  needed?(): Part;
  /** The pose browser: its loaded scene follows the installed one; dropped before the poses object closes. */
  readonly poses: Poses;
  /** The scenes the server lists: their names and kinds. */
  readonly scenes: readonly { name: string; kind: string }[];
  /** Forget the radii cached for the scene installed before. */
  resetDrawn(): void;
  /** Draw the installed scene again in the session's style with the rules to draw with; the camera stays. */
  restyle(): void;
  /** The status line. */
  readonly status: HTMLElement;
  /** What is seen of what is drawn. Not given, whatever is added comes bare. */
  readonly picture?: Picture;
}

/** The picture the camera takes, as the objects added need it. */
export interface Picture {
  /** Its width over its height. */
  aspect(): number;
  /** What is drawn of the scene installed, as `zoom` reads it (Atoms.zoomAtoms): x, y, z, radius of each atom. */
  radii(scene: Scene): ArrayLike<number>;
  /** Frame everything drawn, as `zoom` alone does. */
  frame(): void;
}

export interface ObjectsView {
  /**
   * Add the scene `name` as an object, named `as` when given (else entryName's), once the work queued before is done; rejects, changing
   * nothing, if refused, or if nothing is open by then (the opening it waited for failed). `stopped`, when given, is
   * asked as its turn comes and again just before it is installed: once it says true, nothing is added and no status is
   * written. Unless `bare` (a session's line adds it; so too, when not said, on a host without a picture), it gets one
   * rule, its carbons in a colour of their own (addedColor), and the camera moves back when it must to have it in the
   * picture. Resolves with whether the object was added.
   */
  add(name: string, stopped?: () => boolean, as?: string, bare?: boolean): Promise<boolean>;
  /**
   * Add pose k (a file index) of the pose browser open, the pose alone, as an object of its own (keepPose), its carbons
   * coloured by `colour` (#rrggbb) when given, else as an object added (addedColor), named `as` when given, once the work
   * queued before is done, `replayed` whether a session's line adds it; resolves with its name and atoms; rejects,
   * changing nothing, if refused (no poses open, the pose in an object already, its name taken).
   */
  addPose(k: number, colour?: string, as?: string, replayed?: boolean): Promise<KeptPose>;
  /**
   * Copy the atoms of the mask (on `scene`, the one installed as it was chosen), at the positions they have as this is
   * called, into a new object `name` (Session.copy), once the work queued before is done; resolves with its atoms and
   * the objects they came from; rejects, changing nothing, if refused (another scene installed meanwhile, an object of
   * that name open, a scene of that name listed). A pose shown and not yet drawn is drawn with it, its selection resolving then.
   */
  copy(name: string, mask: Uint8Array, made: MadeFrom, scene: Scene): Promise<{ atoms: number; from: string[] }>;
  /**
   * Move the atoms `pick` gives out of their object into a new object `name` (Session.move), once the work queued
   * before is done: `pick` is called as its turn comes, on the scene installed then (a move queued before it may have
   * taken some of its atoms), and refuses by throwing. The new object is hidden when the object its atoms left is.
   * Resolves with its atoms and the objects they left; rejects, changing nothing, if refused (by `pick`, an object of
   * that name open, a scene of that name listed, Session.move's refusals). Nothing seen changes: the same atoms are
   * drawn again, now of another object.
   */
  move(name: string, pick: () => Moving): Promise<{ atoms: number; from: string[] }>;
  /** Close the object `name`, once the work queued before is done; rejects, changing nothing, if refused. */
  close(name: string): Promise<void>;
  /** Give the object `name` the name `to`, at once (Session.rename), the scene presented its name too. */
  rename(name: string, to: string): void;
  /** Show or hide the object `name`, and draw the installed scene again. */
  setVisible(name: string, visible: boolean): void;
  /** 'N atoms in K object(s)', of the installed scene (there must be one). */
  summary(): string;
}

/** The scenes listed as the `add` command takes them, `empty` in a window where it is `open` (Opening.empty): none is
 * then of a kind that cannot stand beside others, which `add` refuses. */
export function addable(scenes: readonly { name: string; kind: string }[], empty: boolean):
  readonly { name: string; kind: string }[] {
  return empty ? scenes.map(({ name }) => ({ name, kind: "structure" })) : scenes;
}

/** 'a', 'a or b', 'a, b or c'. */
function alternatives(values: readonly string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
}

/** Create the adding, closing, hiding and showing of objects. */
export function createObjectsView(host: ObjectsViewHost): ObjectsView {
  const { renderer, camera, session, stage, playback, poses, scenes, status } = host;

  /** As Stage.quiet, on a frame that has its water: the scene installed then is made, and what selects atoms on it
   * evaluated, with every atom in its place. No frame is drawn between its coming and `then`. */
  const quiet = <T>(then: () => T): Promise<T> => {
    const water = playback.trajectory ? playback.hold() : null;
    return water ? water.then(() => stage.quiet(then)) : stage.quiet(then);
  };

  /** Draw the installed scene in its buffers, replaced, as it is installed; returns the bounds of its atoms drawn. A pose
   * installed and not yet drawn is part of what is drawn now: its selection resolves once this is. */
  const drawInstalled = (): ReturnType<typeof build>["bounds"] => {
    const scene = session.installed!;
    const built = build(scene, session.style, session.drawRules);
    // From here until it is drawn, the renderer no longer holds what the canvas shows.
    stage.install(session.objects[0].name, stage.incoming?.drawn);
    renderer.setAtoms(built.atoms, built.colors, sticksOf(scene), built.sticks, built.atomOpacities, scene.partial,
      scene.asked, glassOf(scene));
    return built.bounds;
  };

  /** While a pose browser is open, its loaded scene becomes the installed one, its bounds what was drawn: pose
   * framing and restyles go on working. */
  const followPoses = (bounds: ReturnType<typeof build>["bounds"]): void => {
    const b = poses.browser;
    if (!b) return;
    b.loaded.scene = session.installed!;
    b.loaded.atomBounds = bounds;
    b.loaded.bounds = bounds;
  };

  const summary = (): string => {
    const k = session.objects.length;
    return `${formatCount(session.installed!.header.atoms)} atoms in ${k} ${k === 1 ? "object" : "objects"}`;
  };

  /** The library's scenes now, plans excluded. */
  const listed = () => scenes.filter((s) => s.kind !== "plan");

  /** Throws when an object, of that entry if any, cannot be given this name now (object_names.ts): asked again as a
   * line's turn comes, an object opened or a scene listed since it was read (`vitrall open --add`) may have it. */
  const mayName = (name: string, entry: string | null = null): void => {
    const refusal = nameRefusal(name, { objects: session.objects, scenes: listed(), entry });
    if (refusal) throw new Error(refusal);
  };

  /** How the person looks at the scene installed, before an object is added: what is returned says whether the camera
   * stays for one that is not all in the picture, given its centre: they look at a part of what is shown, and it lies
   * about that; not when they look at all of it. */
  const lookedAt = (): ((centre: readonly [number, number, number]) => boolean) => {
    const { picture } = host, scene = session.installed!;
    const radii = picture?.radii(scene) ?? [];
    if (camera.sees(scene.positions, radii, picture?.aspect() ?? 1)) return () => false;
    const shown = shownBox(scene.positions, radii);
    return (centre) => insideShown(shown, [centre]);
  };

  /** The object just added, drawn: its carbons get a colour of their own, when it has any, and unless all that is drawn
   * of it is in the picture, or the camera stays for it (lookedAt), everything drawn is framed. */
  const arrived = (stays: ReturnType<typeof lookedAt>): void => {
    const { id, scene: own } = session.objects[session.objects.length - 1];
    const { setting, text, mask } = carbonsRule(session, addedColor(session.rules));
    if (mask.includes(1)) {
      session.addRule(setting, text, mask);
      host.restyle();
    }
    const scene = session.installed!, block = ownBlock(scene, id);
    if (!host.picture || !block) return;
    const { start, atoms } = block;
    if (camera.sees(scene.positions, host.picture.radii(scene), host.picture.aspect(), start, start + atoms)) return;
    if (!stays(centreOf(own.positions))) host.picture.frame();
  };

  const add = (name: string, stopped?: () => boolean, given?: string, bare = !host.picture) => stage.enqueue(async () => {
    if (stopped?.()) return false; // the work queued before may have changed what it was to stand beside
    if (session.objects.length === 0) throw new Error(`nothing is open to add ${name} to: open ${name} opens it`);
    status.textContent = `loading ${name}…`;
    const scene = await fetchScene(`/api/scene/${name}`), as = given ?? entryName(name, listed());
    // Checked once no export or refresh is in progress, after the work queued before: nothing can come in between.
    const added = await quiet(() => {
      if (stopped?.()) return false;
      const kind = scenes.find((s) => s.name === name)?.kind ?? "structure";
      if (given !== undefined && as !== name) mayName(as, name);
      const refusal = addRefusal(session.objects, { name, kind }, as);
      if (refusal) throw new Error(refusal.message);
      const stays = bare || session.objects.length === 0 ? null : lookedAt();
      nameObject(scene, as);
      session.add({ name: as, kind, scene, origin: { kind: "entry", entry: name } });
      host.resetDrawn(); // the radii cached are the scene's installed before
      const bounds = drawInstalled();
      followPoses(bounds);
      reachBounds(camera, bounds); // its clipping takes in what is drawn now
      camera.version++;
      // A trajectory's frames, from its frame 0, move the object's own scene (and its atoms in the installed one).
      const info = scene.header.trajectory;
      if (kind === "trajectory" && info) {
        const stream = framesOf(name, scene, info, host.needed);
        playback.open({ stream, scene, requested: 0, shown: 0, pending: Promise.resolve(null) });
      }
      if (stays) arrived(stays);
      return true;
    });
    if (added) status.textContent = `added ${as}: ${summary()}`;
    return added;
  });

  const addPose = (k: number, colour?: string, as?: string, replayed = false): Promise<KeptPose> => {
    // The docking the line was read against: another one opened before its turn comes refuses it, so a pose is never
    // taken from a docking the line did not name.
    const asked = poses.browser;
    if (!asked) return Promise.reject(new Error("no poses are open"));
    const { name } = dockingObject(session.objects);
    /** Refused when the docking asked for is no longer the one open. */
    const check = () => {
      const b = poses.browser;
      if (!b) throw new Error("no poses are open");
      if (b !== asked) throw new Error(`'${name}' is no longer open`);
      return b;
    };
    return stage.enqueue(async () => {
      const before = status.textContent;
      try {
        const b = check();
        status.textContent = `loading pose ${k + 1}…`;
        const pose = await poses.poseScene(b, k); // the browser's cached one, else fetched as a pose is
        // Checked once no export or refresh is in progress, after the work queued before: nothing can come in between.
        const kept = await quiet(() => {
          check();
          // A pose held already is refused by keepPose, whatever the name asked for.
          if (as !== undefined && keepRefusal(session.objects, b, k, as) === null) mayName(as);
          const added = keepPose(session, b, k, pose, colour ?? addedColor(session.rules), as, replayed);
          host.resetDrawn(); // the radii cached are the scene's installed before
          const bounds = drawInstalled(); // the buffers sized for the atoms installed now
          followPoses(bounds);
          // Drawn again with the rules in force now, the pose's colour rule among them: the cartoon set on its
          // installation was built without it, so its residues without geometry are drawn as licorice again.
          host.restyle();
          reachBounds(camera, bounds); // the camera stays; its clipping takes in what is drawn now
          camera.version++;
          return added;
        });
        status.textContent = `added ${kept.name}: ${summary()}`;
        return kept;
      } catch (e) {
        status.textContent = before; // the loading line goes with the add refused or failed
        throw e;
      }
    });
  };

  /** The installed scene drawn again after a copy or a move, the camera kept. */
  const drawMade = (): void => {
    host.resetDrawn(); // the radii cached are the scene's installed before
    const bounds = drawInstalled(); // the buffers sized for the atoms installed now
    followPoses(bounds);
    host.restyle(); // the copy carries rules: the cartoon is drawn again with them, as for a pose added
    reachBounds(camera, bounds); // the camera stays; its clipping takes in what is drawn now
    camera.version++;
  };

  /** Run `made` queued, at its turn, once no export or refresh is in progress: nothing can come in between. */
  const queued = <T>(name: string, how: string, made: () => T): Promise<T> => stage.enqueue(async () => {
    const before = status.textContent;
    try {
      const done = await quiet(made);
      status.textContent = `${how} ${name}: ${summary()}`;
      return done;
    } catch (e) {
      status.textContent = before;
      throw e;
    }
  });

  const copy = (name: string, mask: Uint8Array, made: MadeFrom, scene: Scene):
    Promise<{ atoms: number; from: string[] }> => {
    // The atoms as they are shown now, when made.context was read: a frame or a fit drawn while the copy waits its turn
    // moves the installed scene's positions in place.
    const taken = subScene(scene, mask), before = session.objects;
    return queued(name, "copied", () => {
      // A lone object put elsewhere meanwhile has another installed scene, of the very same objects and atoms.
      const same = session.installed === scene || (session.keepsAtomsOf(scene) && onlyShown(before, session.objects));
      if (!same) throw new Error(`the scene changed before ${name} was made`);
      mayName(name);
      const done = session.copy(name, mask, made, taken);
      drawMade();
      return done;
    });
  };

  const move = (name: string, pick: () => Moving): Promise<{ atoms: number; from: string[] }> =>
    queued(name, "moved", () => {
      const { mask, made } = pick(); // on the scene installed now: a move needs no positions of the moment it was asked
      mayName(name);
      const done = session.move(name, mask, made);
      // Its visibility the object's its atoms left: hidden, they stay hidden.
      const { origin } = session.objects[session.objects.length - 1];
      const left = origin.kind === "copy" ? origin.left ?? [] : [];
      if (session.objects.some((o) => left.includes(o.id) && !o.visible)) session.setVisible(name, false);
      // A move changes no atom drawn, only their owners: drawn again all the same, its bonds across the cut gone.
      drawMade();
      return done;
    });

  const close = async (asked: string): Promise<void> => {
    // The object meant, whatever its name by its turn.
    const id = session.objects.find((o) => o.name === asked)?.id;
    return stage.enqueue(() => closeNow(asked, id));
  };

  /** Close the object of that id, or, without one, of the name asked. */
  const closeNow = async (asked: string, id: number | undefined): Promise<void> => {
    let name = asked;
    await quiet(() => {
      const object = session.objects.find((o) => (id === undefined ? o.name === asked : o.id === id));
      name = object?.name ?? asked;
      if (!object) {
        const names = session.objects.map((o) => o.name);
        const listed = names.length ? `: ${alternatives(names)}` : "";
        throw new Error(`no object '${name}' is open${listed}`);
      }
      if (session.objects.length === 1) {
        throw new Error(`'${name}' is the only object; open another scene in its place`);
      }
      // The trajectory's playback goes first: no frame of it is shown once its atoms are gone. So does the pose
      // browser: no pose of it is shown once the docking's atoms are gone.
      if (object.kind === "trajectory") playback.close();
      if (object.kind === "poses") poses.drop();
      session.remove(name);
      host.resetDrawn(); // the radii cached are the scene's installed before
      followPoses(drawInstalled());
      camera.version++;
    });
    status.textContent = `closed ${name}: ${summary()}`;
  };

  const rename = (name: string, to: string): void => {
    session.rename(name, to);
    stage.rename(name, to);
  };

  const setVisible = (name: string, visible: boolean): void => {
    session.setVisible(name, visible);
    host.restyle(); // drawn with the rules to draw with: a hidden object's atoms are not drawn, picked or framed
  };

  return { add, addPose, copy, move, close, rename, setVisible, summary };
}
