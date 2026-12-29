// Opening scenes, one at a time in the order asked, through the Stage's queue. A scene is known by its key, the entry it
// was opened with, or its session's file: one opened before is shown again as it was left (parked.ts), the one shown
// kept so in its turn, unless it has a calculation: it is then fetched again, opened afresh. One opened from its entry
// is seen from the front, without a caption (the plate): neither is left by the scene before. Here too, the orbital
// shown, its isovalue and its lobes' look, held here (the orbital panel shows them), and their refresh; the look stays from one scene to the next, until it is changed, and so does whether a calculation's
// pairs of metals are drawn as bonds; the bonds put or taken by hand (core/bond_edits.ts) are their scene's alone, and go
// with it. The GPU loaders of content.ts install what is fetched. An orbital scene with the steps of an optimization opens with its playback, at the
// last: the lobes are of that frame alone, and none is drawn while another is shown. One of geometries alone, without
// orbitals, opens at the one its scene says (an output of Gaussian, the last), else at the first. In both, the bonds
// drawn are those of the geometry shown.
import { allBonds, type BondedAtoms, type BondEdits, bondLines, bondsAt, type BondWord, heldEdits, keptBonds, NO_EDITS,
  sameEdits, withWord } from "../core/bond_edits.ts";
import { type Camera, FIRST_ROTATION } from "../core/camera.ts";
import { checkOrbital, drawPairs, fetchScene, installStructure, loadOrbital, loadStructure, type Loaded, lobePair,
  moleculeOf, paintLobes, showOrbital } from "./content.ts";
import { formatCount, sentenceCase } from "../core/format.ts";
import { FrameStream } from "../core/frames.ts";
import { LOBE_LOOK, type LobeLook, samePair } from "../core/lobes.ts";
import { metalPairs } from "../core/metal_pairs.ts";
import type { Part } from "../core/parts.ts";
import { usesCartoon } from "./atoms.ts";
import { framesOf } from "./frame_shown.ts";
import { build, type Built } from "../core/palette.ts";
import { openingStyle, orbitalStyle, type Rule, type Style } from "../core/style.ts";
import { nameObject } from "../core/objects.ts";
import { combineScenes, type PoseList, poseOrder } from "../core/poses.ts";
import type { Renderer } from "../gpu/renderer.ts";
import type { Scene } from "../core/scene.ts";
import { api, refusalOf } from "../net/api.ts";
import { openedText, type SceneBonds } from "../session/bond_commands.ts";
import { entryName, nameRefusal } from "../session/object_names.ts";
import { entryOf } from "../session/origin.ts";
import { figureOf } from "../session/figure_commands.ts";
import type { Playback, Trajectory } from "../session/playback.ts";
import type { PoseBrowser, Poses } from "../session/pose_browser.ts";
import { orbitalLabel, Superseded } from "../session/scene_commands.ts";
import { namesText, reopenedStyling, restoredBounds, restoreStyling, type RestoredStyling, savedStyling, sameStyle }
  from "../session/scene_state.ts";
import type { Session } from "../session/session.ts";
import type { HistoryPart } from "../session/history.ts";
import type { SessionScene } from "../session/session_commands.ts";
import type { Stage } from "../session/stage.ts";
import { withPlate } from "../session/view_commands.ts";
import { type KeptObject, Parked, type Part as ScenePart } from "./parked.ts";

export { Superseded };

/** What the opening of scenes and the orbital refresh need of the view. */
export interface OpeningHost {
  readonly renderer: Renderer;
  readonly camera: Camera;
  /** The aspect ratio of the canvas, as shown. */
  aspect(): number;
  /** The session: a scene opened is installed in it, in its style. */
  readonly session: Session;
  /** The opening queue and interlocks: openings run in its queue, and install their scene through it. */
  readonly stage: Stage;
  /** The trajectory's playback: stopped when the opening of another scene starts, closed when that installs. */
  readonly playback: Playback;
  /** What is needed now of the frames of the trajectory open (createNeed); not given, every atom. */
  needed?(): Part;
  /** The pose browser: a pose on its way overtaken when the opening of another scene starts, dropped when that installs,
   * opened for a poses scene. */
  readonly poses: Poses;
  /** What belongs to a scene, in the order it is put back as the scene comes back (the opening itself among them). */
  parts(): readonly ScenePart[];
  /** Take away all that belongs to the scene leaving, and forget the radii cached for it. */
  resetDrawn(): void;
  /** Draw the installed scene again in the style (the session's by default) with the rules. */
  restyle(style?: Style): void;
  /** How many times restyle() has redrawn the atoms. */
  redraws(): number;
  /**
   * The bounds a scene opened is framed with: those build() gave for it in the style with the rules, taking in what
   * the view draws besides (the licorice of the cartoon's undrawn residues).
   */
  framedBounds(scene: Scene, style: Style, rules: readonly Rule[], bounds: Built["bounds"]): Built["bounds"];
  /** The status line. */
  readonly status: HTMLElement;
  /** The scenes the server lists. */
  readonly scenes: readonly { name: string; kind: string }[];
  /** The orbital panel, its orbital menu and its isovalue field. */
  readonly orbitalPanel: HTMLElement;
  readonly orbitalSelect: HTMLSelectElement;
  readonly isoInput: HTMLInputElement;
  /** Show the style buttons as the session has them. */
  syncButtons(): void;
  /** Log a line in the Console: what a scene opened leaves out of its picture. */
  note(text: string): void;
}

/** How a scene is opened: as it was left, unless said otherwise; `session` and `left` for one that a session opens, its
 * own, started from its entry. */
export interface HowOpened extends Partial<SessionScene> {
  /** The name given to its first object (else its own, or the entry's). */
  readonly as?: string;
  /** Start it anew, with nothing kept of it. */
  readonly fresh?: boolean;
}

/** The frame `k` (from 0) asked for of the trajectory `t`, or the one shown when none is on its way; `k` null while it plays,
 * for the one shown as the figure is asked for, and `t` null without a trajectory. */
export interface FrameAsked {
  readonly t: Trajectory | null;
  readonly k: number | null;
}

export interface Opening {
  /** Open the scene `name` (an entry, or the key of a session's scene), once the openings asked before are done; rejects
   * with Superseded if overtaken, or, changing nothing, when `as` cannot name its first object by then. */
  open(name: string, how?: HowOpened): Promise<void>;
  /** A scene still to come is asked for (a PDB code, downloaded first): the openings asked for before are overtaken now,
   * as another opening overtakes them; what is shown stays until that scene is opened. */
  overtake(): void;
  /** The key of the scene shown: the entry, or the session's file, it was opened with, whatever its objects are by now.
   * Null with nothing open. */
  readonly shown: string | null;
  /** How many times an opening has installed a scene, or brought one back: the scene installed is another once it
   * changes, and the same while objects are added to it, renamed, moved or closed. */
  readonly installs: number;
  /** Whether nothing is open, nor being opened: `add` is then `open`. */
  readonly empty: boolean;
  /** The keys of the scenes that sessions made, in that order. */
  readonly sessions: readonly string[];
  /** The objects of the scene of that key, shown or kept whole; null for any other. */
  objects(key: string): readonly KeptObject[] | null;
  /** The objects of the scene of that key when opening it shows it as it is, or was left; null when it is opened from
   * its entry. */
  returning(key: string): readonly KeptObject[] | null;
  /** What was loaded for the scene shown: what is returned puts it back (parked.ts). */
  keep(): () => void;
  /** Hold the orbital k (from 0) to be shown, and choose it in the menu; refreshOrbital() then draws it. */
  chooseOrbital(k: number): void;
  /** The orbital held, from 0: the one the menu shows. */
  readonly orbital: number;
  /**
   * Hold the isovalue v, and show it in the field (with a dot) unless the field reads v already; refreshOrbital()
   * then draws it.
   */
  chooseIso(v: number): void;
  /** The isovalue held: the one in force, which the field shows again when the iso command refuses its text. */
  readonly isovalue: number;
  /** Hold this look of the lobes, and draw it at once on those there are, in the pair of their orbital's kind; those added
   * later take it too, and so do those of a scene being installed, once it is. A change of the other kind's pair alone
   * draws nothing. */
  chooseLobes(look: LobeLook): void;
  /** The look of the lobes held. */
  readonly lobes: LobeLook;
  /** How many times the look of lobes drawn has changed: a capture sampling meanwhile mixes two views. */
  readonly lobeChanges: number;
  /** Whether the lobes of the orbital loaded (`loaded`'s current one) are drawn: false from when a refresh or another frame
   * takes them away until a refresh has drawn those of the orbital held. */
  readonly lobesDrawn: boolean;
  /** The bonds of the calculation installed at the geometry shown, its pairs of metals measured there; null when the scene
   * installed is none. */
  readonly bonds: SceneBonds | null;
  /** Whether the scene installed, loaded in full or not yet, is a calculation without orbitals, geometries alone, or with. */
  readonly withoutOrbitals: boolean;
  readonly withOrbitals: boolean;
  /** Hold whether pairs of metals are drawn as bonds, and draw it at once on the scene installed, at the positions shown:
   * the orbital and the camera stay. */
  chooseMetalMetal(on: boolean): void;
  /** Whether pairs of metals are drawn as bonds, in the scenes opened later too. */
  readonly metalMetal: boolean;
  /** Hold the person's word on what is drawn between atoms i and j of the calculation installed, and draw it at once as
   * chooseMetalMetal does; the words are its scene's, hold in all its geometries, and go with it. One that leaves them as
   * they were draws nothing. */
  changeBond(i: number, j: number, word: BondWord): void;
  /** Forget the person's words on the scene installed: its bonds are drawn as before them. */
  resetBonds(): void;
  /** Undo's parts, in this order: whether the pairs of metals are drawn, and the person's words, on the calculation
   * installed; null, and not put, without one. */
  readonly bondParts: readonly [HistoryPart<boolean | null>, HistoryPart<BondEdits | null>];
  /** The lines that give both again in a session (core/bond_edits.ts); none without a calculation. */
  bondLines(): string[];
  /**
   * Show the orbital held at the isovalue held, as they are once the refresh in progress ended; the menu and the
   * field are not read. Nothing while a frame that is not the orbitals' own is shown (orbitalFrame); one shown before
   * the lobes are built keeps them from being drawn.
   */
  refreshOrbital(): Promise<void>;
  /** The frame the orbitals are of, the last of an optimization (its number, from 1), while another is shown; null when
   * the geometry shown is theirs, and on any other scene. */
  readonly orbitalFrame: number | null;
  /**
   * Called as the playback shows a frame, before it is drawn: the bonds drawn are then that geometry's, uploaded only when
   * they are others; any frame but the orbitals' own, if there are orbitals, takes the lobes away, and the status line says so; back at it, returns the refresh that draws them again, of the orbital and isovalue held. Null
   * when there is nothing to draw again.
   */
  followFrame(): Promise<void> | null;
  /** The frame asked for now: what a figure is of. */
  frameAsked(): FrameAsked;
  /**
   * Take a figure with `shoot` (captureFigure). It is of the pose asked for as it is called and of the frame asked for then
   * (`frame`: as the line that waited since was given), by the slider, a step, a row, a command, once they are shown; or
   * else of those shown, though playing is on its way to the next frame. They stay until the figure is taken, its lobes and
   * the interactions followed waited for (`holding`), the frame from when it is shown, though the pose is still to come
   * (`keeping`). Null when the one asked for is never shown (another was asked for
   * since, or it failed), nothing taken, or when another scene was opened before the figure was taken. `shoot` is given
   * what tells it whether the scene shown is still the one the figure is of, to ask as its render starts
   * (FigureView.still): on a scene without frames nor poses, nothing else does. `whole`: it reads every atom of its frame,
   * drawn or not (a card), which is then shown with its water (`reading`).
   */
  figure<T>(shoot: (still: () => boolean) => Promise<T | null>, frame?: FrameAsked, whole?: boolean): Promise<T | null>;
  /** Whether a figure not taken yet reads every atom of its frame: the frames are needed whole until it is (createNeed). */
  readonly reading: boolean;
  /** The figure holding the frame and the pose shown, if any, both those it is of: the poses wait for it, and so does the
   * water of that frame. */
  readonly holding: Promise<unknown> | null;
  /** The figure that is of the frame shown, if any, from when that frame is shown, or it is asked for, until it is taken,
   * its pose still on its way or not: the other frames wait for it, though not that pose, nor the water of that frame. */
  readonly keeping: Promise<unknown> | null;
  /** What a figure rendered now is of, as png says it (figureOf): the frame shown, the pose shown, the orbital whose lobes
   * are drawn; null for none. */
  readonly pictured: string | null;
  /** What the opening of the scene shown loaded, or null before the first. */
  readonly loaded: Loaded | null;
}

/** Create the openings and the orbital refresh. */
export function createOpening(host: OpeningHost): Opening {
  const { renderer, camera, aspect, session, stage, playback, poses, restyle, status, scenes, orbitalPanel,
    orbitalSelect, isoInput } = host;
  let loaded: Loaded | null = null;
  /** The orbital shown (its index in the menu) and its isovalue: set by an orbital scene's opening and by
   * chooseOrbital and chooseIso; what a refresh draws. */
  let orbitalIndex = 0;
  let isovalue = 0;
  /** The look of the lobes, of any scene's, and how many times it changed on lobes drawn. */
  let lobes = LOBE_LOOK;
  let lobeChanges = 0;
  /** Whether pairs of metals are drawn as bonds, in any scene. */
  let metalMetal = false;
  /** Whether the lobes were taken away, another frame than theirs being shown, and how many times one was. */
  let lobesAway = false;
  let departures = 0;
  /** Whether the lobes of the orbital loaded are drawn: not while another frame is shown, nor until a refresh ends. */
  let lobesDrawn = false;
  /** The key of the scene opened last; null before any. */
  let opened: string | null = null;
  let installs = 0;
  const shown = (): string | null => session.objects.length === 0 ? null : opened ?? entryOf(session.objects[0]);
  /** The entry each session's scene was opened with, by its key. */
  const made = new Map<string, string>();
  /** The scenes left. One comes back whole unless it holds a calculation. */
  const parked = new Parked({ parts: host.parts, objects: () => session.objects,
    whole: () => session.objects.length > 0
      && !session.objects.some(({ kind }) => kind === "orbital"),
    atoms: () => (session.installed?.header.atoms ?? 0)
      + (session.objects.length > 1 ? session.objects.reduce((sum, o) => sum + o.scene.header.atoms, 0) : 0),
    // The styling's texts are read again on the scene's entry alone: kept while its first object is still that one,
    // whatever its name; an orbital has none.
    styling: (key) => (session.objects[0].kind !== "orbital" && entryOf(session.objects[0]) === (made.get(key) ?? key)
      ? savedStyling(session, camera.front) : null) });
  /** The scene shown gives its place to another: it is kept, unless it is the one `again` started anew, while its
   * trajectory and its docking are open; then they are closed. */
  const leave = (again: string | null) => {
    const left = shown();
    if (left !== null && left !== again) parked.leave(left);
    if (playback.trajectory) playback.close(); // else nothing closes: what follows a close would draw the box anew
    poses.drop();
  };
  const returning = (key: string): readonly KeptObject[] | null =>
    (key !== shown() ? parked.objects(key) : parked.whole ? session.objects : null);

  /** The person's words on the bonds of each calculation's scene, for as long as it is open. */
  const words = new WeakMap<Scene, BondEdits>();
  /** The core's lists each calculation's scene is drawn with, once drawBonds has. */
  const drawnWith = new WeakMap<Scene, BondedAtoms>();
  /** What follows from the lists shown, the switch and the words: asked for at every frame, worked out as they change. */
  const following = keptBonds();
  /** The calculation installed (null: none is): its scene, its atoms as the core sent them, the lists of the geometry
   * shown, those of all of them once asked for, the person's words, those of them that change something at the geometry
   * shown, and its pairs of metals without one (`contacts`). */
  const molecule = () => {
    const scene = session.installed, made = scene && moleculeOf(scene);
    if (!scene || !made) return null;
    const { atoms, runs, opens } = made, t = playback.trajectory;
    const shown = t?.scene === scene ? t.shown : opens, lists = bondsAt(atoms, runs, shown);
    const edits = words.get(scene) ?? NO_EDITS, { here, contacts } = following(lists, metalMetal, edits);
    return { scene, atoms, opens, shown, lists, before: drawnWith.get(scene) ?? bondsAt(atoms, runs, opens),
      geometries: () => allBonds(atoms, runs), edits, here, contacts };
  };
  const bonds = (): SceneBonds | null => {
    const m = molecule();
    if (!m) return null;
    const { contacts, atoms: { elements } } = m;
    const positions = m.shown === m.opens ? m.atoms.positions : m.scene.positions; // as sent, or as the frame moved them
    return { drawn: m.scene.header.bonds, partial: (m.scene.partial?.length ?? 0) / 2, byHand: m.here.size,
      pairs: metalPairs({ elements, positions, metal_metal: contacts }), elements };
  };
  /** Draw the calculation installed with the bonds of the geometry shown and the words held, at the positions shown. */
  const drawBonds = (): void => {
    const m = molecule();
    if (!m) return;
    drawnWith.set(m.scene, m.lists);
    drawPairs(m.scene, m.lists, metalMetal, m.here);
    restyle();
  };
  const chooseMetalMetal = (on: boolean): void => {
    if (on === metalMetal) return;
    metalMetal = on;
    const m = molecule();
    if (!m) return;
    words.set(m.scene, heldEdits(m.geometries(), on, m.edits));
    // Without any at the geometry shown, its picture stays as it is; and so does a scene leaving, another being installed.
    if (m.lists.metal_metal && !(stage.installing && loaded?.scene === m.scene)) drawBonds();
  };
  /** Hold these words on that scene, the one installed, and draw them. */
  const say = (scene: Scene, edits: BondEdits): void => {
    words.set(scene, edits);
    drawBonds();
  };
  const bondParts: Opening["bondParts"] = [
    { now: () => (molecule() ? metalMetal : null), put: (on) => { if (on !== null && molecule()) chooseMetalMetal(on); } },
    { now: () => molecule()?.edits ?? null, put: (edits) => {
      const m = molecule();
      if (edits && m) say(m.scene, edits);
    } }];

  // Opening scenes: one at a time, in the order asked; one overtaken by a newer selection installs nothing.
  let openId = 0;
  /** How many openings asked for have not ended. */
  let pending = 0;
  /** Whether a scene opened so starts anew, with nothing kept of it. */
  const startsAnew = (how: HowOpened): boolean => how.fresh === true || how.session !== undefined;
  const open = (name: string, how: HowOpened = {}): Promise<void> => {
    const id = ++openId;
    pending++;
    // Playback stops at once, and a pose on its way is not shown (it would be installed first, and never drawn); the
    // trajectory and the docking stay on screen, usable, until the new scene is installed in their place. The scene
    // shown, asked for itself, goes on as it is.
    if (name !== shown() || startsAnew(how) || !returning(name)) {
      playback.setPlaying(false);
      if (poses.browser) poses.overtake();
    }
    return stage.enqueue(async () => {
      try {
        await openNow(name, how, id);
      } finally {
        pending--;
      }
    });
  };

  const openNow = (name: string, how: HowOpened, id: number): Promise<void> => {
    if (id !== openId) throw new Superseded(name);
    const key = how.session ?? name;
    const anew = startsAnew(how);
    if (!anew && returning(key)) return comeBack(key, how.as, id);
    return openScene(made.get(name) ?? name, key, anew, how, id);
  };

  /** Show the scene of that key as it was left, or go on showing it, its first object then renamed `as`, when given, as
   * `rename` does: nothing is fetched, and it is drawn once. */
  const comeBack = async (key: string, as: string | undefined, id: number): Promise<void> => {
    await stage.quiet(() => {
      if (id !== openId) throw new Superseded(key);
      const [first] = returning(key)!;
      const refusal = as === undefined ? null : nameRefusal(as, { objects: returning(key)!,
        scenes: scenes.filter((s) => s.kind !== "plan"), entry: entryOf(first) });
      if (refusal) throw new Error(refusal);
      if (key !== shown()) {
        const back = parked.take(key); // before the scene shown is kept, which may let the one left longest ago go
        leave(null);
        stage.install(first.name); // from here until it is drawn, the renderer no longer holds what the canvas shows
        host.resetDrawn();
        renderer.dropMeshes(); // the lobes of an orbital left
        orbitalPanel.hidden = true;
        opened = key;
        installs++;
        back();
      }
      if (as === undefined) return;
      session.rename(first.name, as);
      stage.rename(first.name, as);
    });
    await renderer.device.queue.onSubmittedWorkDone();
    host.syncButtons();
    status.textContent = `${namesText(session.objects)} · ${formatCount(session.installed!.header.atoms)} atoms`;
  };

  /** Open the entry `name`, by which it is fetched, as the scene of that key, one object named as asked or after the
   * entry (entryName); `anew`, with nothing kept of an earlier visit. */
  const openScene = async (name: string, key: string, anew: boolean, how: HowOpened, id: number) => {
    const as = how.as ?? entryName(name, scenes.filter((s) => s.kind !== "plan"));
    const kind = scenes.find((s) => s.name === name)?.kind;
    /** Whether the scene comes back with its styling alone for the atoms kept. */
    let letGo = false;
    status.textContent = `loading ${name}…`;
    // Once fetched: wait for an export and an orbital refresh to finish (they work on the scene shown), and drop
    // the scene if overtaken; else install it with the style as it is now, and send later style changes to it.
    // A trajectory on screen is closed only then: an opening that fails or is overtaken before leaves it usable.
    let installedWith = null as Style | null;
    let redrawsAtInstall = 0;
    /** The styling the scene is installed with (null for an orbital, installed as before). */
    let restored = null as RestoredStyling | null;
    // Installed as soon as no export or refresh is in progress, before a refresh waiting its turn can start.
    const beforeInstall = (scene: Scene): Promise<Style> => stage.quiet(() => {
      if (id !== openId) throw new Superseded(name);
      // A scene listed since the line was read may have taken the name; those of the objects open go with them.
      const refusal = how.as === undefined || as === name ? null
        : nameRefusal(as, { objects: [], scenes: scenes.filter((s) => s.kind !== "plan"), entry: name });
      if (refusal) throw new Error(refusal);
      // Started anew, what was kept of it goes before the scene shown is kept, which is then not counted beside it; else
      // the styling is read after, as the scene shown may be this very one.
      const gone = anew ? parked.reopen(key, true) : null;
      leave(anew ? key : null);
      const kept = gone ?? parked.reopen(key, false);
      letGo = kept.letGo;
      stage.install(as); // from here until it is drawn, the renderer no longer holds what the canvas shows
      host.resetDrawn(); // the scene leaving is taken away, and the radii cached are its own
      installs++;
      how.left?.();
      // Seen from the front and without a caption, whatever was open: the scene left has kept its own.
      camera.setRotation(FIRST_ROTATION);
      if (session.modifiers.plate !== undefined) session.setModifiers(withPlate(session.modifiers, null));
      opened = key;
      if (how.session !== undefined) made.set(key, name);
      // A pick named an atom of the scene installed before: it comes with none. The scene is one object, named after
      // the entry opened unless given a name, of its kind.
      nameObject(scene, as);
      if (kind !== "orbital") {
        // A scene opened before gets back its base style, its rules, its selection and its sets, evaluated again by
        // their texts on this scene, which say the name it is opened with; one opened for the first time, or anew,
        // starts from the opening style, chosen from the scene (cartoon, by chain with several polymer chains, else by
        // secondary structure; a docking too, its pose drawn as licorice over the ribbon), with no rules, no selection
        // and no sets; the look and the modifiers in force stay, but for the plate.
        const first = openingStyle(scene);
        restored = restoreStyling(kept.styling && reopenedStyling(kept.styling, as), scene, first);
        if (!sameStyle(session.style, restored.style)) session.setStyle(restored.style);
      } else {
        // An orbital's molecule is shown with balls and sticks under spacefill or cartoon: the session takes that style
        // before the installation, which builds the atoms in it (no cartoon's licorice), as loadOrbital uploads them.
        const own = orbitalStyle(session.style);
        if (own !== session.style) session.setStyle(own);
      }
      session.install(scene, restored?.rules ?? [], [{ name: as, kind: kind ?? "structure", scene,
        origin: { kind: "entry", entry: name } }], restored?.selection ?? null, restored?.sets ?? []);
      installedWith = session.style;
      redrawsAtInstall = host.redraws();
      return session.style;
    });
    // Once its atoms are uploaded, the scene is framed as drawn (with the licorice of the cartoon's undrawn residues).
    // The atoms were built in the base style: a scene restored with rules is framed as they draw it (a visibility rule
    // frames only what it leaves drawn). With a cartoon, its installation built them with the rules already.
    const framed = (scene: Scene, style: Style, bounds: Built["bounds"]) => {
      const rules = session.drawRules;
      const own = usesCartoon(style, rules) ? bounds : restoredBounds(scene, style, rules, bounds);
      return host.framedBounds(scene, style, rules, own);
    };
    // The loaders upload the atoms in the base style: the rules restored are drawn once they are uploaded.
    const drawRestored = () => {
      if (restored && restored.rules.length > 0) restyle();
    };
    if (kind === "orbital") {
      loaded = await loadOrbital(renderer, camera, name, session.style, -1, 0.03, aspect(), beforeInstall, () => lobes,
        () => metalMetal);
      paintLobes(renderer, loaded, lobes); // a look chosen since its lobes were added, `loaded` being still the scene before
      if (session.style === installedWith) { // unless restyled since it was installed
        // A rule added or reset meanwhile redrew the atoms in the style it was installed with: draw them in its own.
        if (host.redraws() !== redrawsAtInstall) restyle(loaded.style);
        session.setStyle(loaded.style);
      }
      const { orbital, steps } = loaded;
      if (orbital) { // without, the section shows itself, as its scene is installed (ui/orbital_panel.ts)
        orbitalPanel.hidden = false;
        orbitalSelect.replaceChildren(...orbital.data.orbitals.map((o, i) =>
          new Option(`${o.label}  ${o.energy.toFixed(3)} Eh`, String(i))));
        orbitalIndex = orbital.current;
        isovalue = orbital.iso;
        orbitalSelect.value = String(orbitalIndex);
        isoInput.value = String(isovalue);
      }
      lobesAway = false;
      lobesDrawn = orbital !== undefined;
      if (steps) {
        const { energies } = steps, { scene } = loaded;
        const stream = new FrameStream({ name, atoms: scene.header.atoms, frames: energies.length, fetch: api });
        const first = moleculeOf(scene)?.opens ?? 0; // the geometry of the scene: its orbitals' own, or the one it says
        playback.open({ stream, scene, requested: first, shown: first, pending: Promise.resolve(null), energies });
      }
      const said = openedText({ bonds: bonds(), metalMetal });
      if (said) host.note(said);
    } else if (kind === "poses") {
      const [base, list] = await Promise.all([fetchScene(`/api/scene/${name}`), (async () => {
        const response = await api(`/api/poses/${name}`);
        if (!response.ok) throw await refusalOf(response, `/api/poses/${name}`);
        return (await response.json()) as PoseList;
      })()]);
      const first = poseOrder(list.poses, poses.order)[0];
      if (first === undefined) throw new Error(`${name} has no poses`);
      const pose = await fetchScene(`/api/pose/${name}/${first}`);
      const receptor = list.receptor ? base : null;
      loaded = await installStructure(renderer, camera, receptor ? combineScenes(receptor, pose) : pose, session.style,
        aspect(), beforeInstall, framed);
      drawRestored();
      orbitalPanel.hidden = true;
      if (session.style !== installedWith || session.rules.length) { // restyled since it was installed: frame it as drawn now
        const bounds = host.framedBounds(loaded.scene, session.style, session.rules,
          build(loaded.scene, session.style, session.rules).bounds);
        loaded.atomBounds = bounds;
        loaded.bounds = bounds;
      }
      const b: PoseBrowser = { name, list, receptor, scenes: new Map([[first, pose]]), requested: first, shown: first,
        loaded };
      poses.open(b); // the list shows its rows and the label of the pose shown
      poses.frame();
    } else {
      loaded = await loadStructure(renderer, camera, name, session.style, aspect(), beforeInstall, framed);
      drawRestored();
      orbitalPanel.hidden = true;
      const info = loaded.scene.header.trajectory;
      if (info) {
        const stream = framesOf(name, loaded.scene, info, host.needed);
        playback.open({ stream, scene: loaded.scene, requested: 0, shown: 0, pending: Promise.resolve(null) });
      }
    }
    // The plane goes back after the opening's framing, which removes it (a first opening has none).
    if (restored && camera.front !== restored.front) camera.setFront(restored.front);
    host.syncButtons();
    if (letGo) host.note(`${key} opened again with its styles alone: too many atoms were kept`);
    // `NAME · N atoms · Title`, NAME the object's: the count before the title, so that a long title is what the status
    // line cuts; the title in sentence case when given all in capitals, left out when empty or the entry's name.
    const { title, atoms } = loaded.scene.header;
    const titled = title.trim() === "" || title === name ? "" : ` · ${sentenceCase(title)}`;
    status.textContent = `${namesText(session.objects)} · ${formatCount(atoms)} atoms${titled}`;
  };

  /** The geometries of the calculation open, when it has several, as its playback has them; null on any other scene. */
  const optimization = () => (playback.trajectory?.energies ? playback.trajectory : null);

  const orbitalFrame = (): number | null => {
    const t = loaded?.orbital ? optimization() : null; // without orbitals, every frame is as good as another
    return t && t.shown !== t.stream.frames - 1 ? t.stream.frames : null;
  };

  const refreshOrbital = async () => {
    while (stage.refreshing) await stage.refreshing.catch(() => undefined); // one at a time
    const l = loaded;
    if (!l?.orbital || stage.installing) return; // a scene being installed replaces this orbital
    if (orbitalFrame() !== null) return; // drawn once its own frame is back
    const before = departures;
    const job = (async () => {
      lobesDrawn = false; // taken away at once, until those built take their place
      const info = await showOrbital(renderer, l, orbitalIndex, isovalue, () => departures === before, () => lobes);
      const check = info && await checkOrbital(l);
      lobesDrawn = info !== null && departures === before; // another frame shown since took them away
      return { info, check };
    })();
    const { info, check } = await stage.refresh(job);
    // A scene installs only once this refresh ended; if one is on its way, its status takes over. So does that of
    // another frame shown meanwhile, or of the refresh its return asked for.
    if (l !== loaded || stage.installing || !info || departures !== before) return;
    status.textContent = `orbital in ${(info.evaluate_ms + info.surfaces_ms).toFixed(0)} ms, ` +
      `${formatCount(info.triangles)} triangles` + (check ? `, GPU vs CPU error ${check.relative_error.toExponential(1)}` : "");
    camera.version++;
  };

  const followFrame = (): Promise<void> | null => {
    const m = molecule();
    if (m && m.lists !== m.before) drawBonds();
    const own = orbitalFrame();
    if (own !== null) {
      lobesAway = true;
      lobesDrawn = false;
      departures++;
      renderer.removeMeshes();
      status.textContent = `the orbitals are those of frame ${own}, the last`;
      return null;
    }
    if (!lobesAway || !optimization()) return null;
    lobesAway = false;
    return refreshOrbital();
  };

  const frameAsked = (): FrameAsked => {
    const t = playback.trajectory ?? null;
    if (!t) return { t, k: null };
    if (playback.seeking) return { t, k: t.requested };
    return { t, k: playback.playing ? null : t.shown };
  };

  let holding: Promise<unknown> | null = null;
  /** The figures not taken yet, each with the frame it is of. */
  const figures = new Set<{ readonly t: Trajectory; readonly frame: number; readonly taken: Promise<unknown>; readonly whole: boolean }>();
  const figure = <T>(shoot: (still: () => boolean) => Promise<T | null>, { t, k }: FrameAsked = frameAsked(), whole = false): Promise<T | null> => {
    if (!t) return take(shoot, null, null);
    const frame = k ?? t.shown, taken = take(shoot, t, frame), kept = { t, frame, taken, whole };
    figures.add(kept);
    const ended = () => { figures.delete(kept); };
    taken.then(ended, ended);
    return taken;
  };
  /** Take the figure of that frame, and of the pose asked for now, once both are shown. */
  const take = async <T>(shoot: (still: () => boolean) => Promise<T | null>, t: Trajectory | null,
                         frame: number | null): Promise<T | null> => {
    const b = poses.browser ?? null, pose = b?.requested, scene = installs;
    // Asked as the render starts, not once it has ended: a scene waiting for it is installed by then, right after it.
    if (!t && !b) return shoot(() => installs === scene);
    const open = () => (!t || playback.trajectory === t) && (!b || poses.browser === b);
    // Asked for again, the same frame or pose may take the place of the first: it is still the one asked for.
    const coming = (): Promise<unknown> | null => {
      if (!open()) return null;
      if (t && t.shown !== frame) return t.requested === frame ? playback.seeking : null;
      return b && b.shown !== pose && b.requested === pose ? poses.coming : null;
    };
    for (let on = coming(); on; on = coming()) await on;
    const still = () => open() && (!t || t.shown === frame) && (!b || b.shown === pose);
    if (!still()) return null;
    const job = shoot(still);
    holding = job;
    try {
      const taken = await job;
      // It waited for the lobes being built, and a scene opened meanwhile may have been installed first: it is of that one.
      return still() ? taken : null;
    } finally {
      if (holding === job) holding = null;
    }
  };

  return {
    open,
    overtake: () => { openId++; },
    get shown() { return shown(); },
    get installs() { return installs; },
    get empty() { return session.objects.length === 0 && pending === 0; },
    get sessions() { return [...made.keys()]; },
    objects: (key) => (key === shown() ? session.objects : parked.objects(key)),
    returning,
    keep: () => {
      const before = loaded;
      return () => { loaded = before; };
    },
    chooseOrbital: (k) => {
      orbitalIndex = k;
      orbitalSelect.value = String(k);
    },
    get orbital() { return orbitalIndex; },
    chooseIso: (v) => {
      isovalue = v;
      if (Number(isoInput.value) !== v) isoInput.value = String(v);
    },
    chooseLobes: (look) => {
      const before = lobes, drawn = loaded?.orbital;
      lobes = look;
      if (stage.installing) return; // the lobes may be the next scene's, `loaded` still this one: painted once it is there
      // The name alone changed, which is drawn over the picture, or the other kind's pair: the picture stays.
      if (drawn && look.opacity === before.opacity
        && samePair(lobePair(drawn.data, drawn.current, look), lobePair(drawn.data, drawn.current, before))) return;
      if (!paintLobes(renderer, loaded, look)) return;
      lobeChanges++;
      camera.version++; // the occlusion restarts, and a still canvas draws them
    },
    get lobes() { return lobes; },
    get lobeChanges() { return lobeChanges; },
    get lobesDrawn() { return lobesDrawn; },
    get bonds() { return bonds(); },
    chooseMetalMetal,
    changeBond: (i, j, word) => {
      const m = molecule();
      if (!m) return;
      const next = withWord(m.geometries(), metalMetal, m.edits, i, j, word);
      if (sameEdits(next, m.edits)) return;
      say(m.scene, next);
    },
    bondParts,
    bondLines: () => [molecule()].flatMap((m) => (m ? bondLines(metalMetal, m.edits) : [])),
    resetBonds: () => {
      const m = molecule();
      if (m?.edits.size) say(m.scene, NO_EDITS);
    },
    get metalMetal() { return metalMetal; },
    get withoutOrbitals() { return session.installed !== null && moleculeOf(session.installed)?.orbitals === false; },
    get withOrbitals() { return session.installed !== null && moleculeOf(session.installed)?.orbitals === true; },
    refreshOrbital,
    get orbitalFrame() { return orbitalFrame(); },
    followFrame,
    frameAsked,
    figure,
    get reading() {
      for (const { whole } of figures) if (whole) return true;
      return false;
    },
    get holding() { return holding; },
    get keeping() {
      const shown = playback.trajectory;
      for (const { t, frame, taken } of figures) if (t === shown && t.shown === frame) return taken;
      return null;
    },
    get pictured() {
      const t = playback.trajectory, b = poses.browser;
      const lobes = loaded?.scene === session.installed && lobesDrawn && orbitalFrame() === null ? loaded?.orbital : null;
      return figureOf({ frame: t ? [t.shown + 1, t.stream.frames] : undefined, pose: b ? b.shown + 1 : undefined,
        orbital: lobes ? [lobes.current + 1, orbitalLabel(lobes.data.orbitals[lobes.current].label)] : undefined });
    },
    get isovalue() { return isovalue; },
    get loaded() { return loaded; },
  };
}
