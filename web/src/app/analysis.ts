// What is found and measured on the atoms shown: createAnalysis registers the commands of the interactions, the
// measures, what is near, the overlaps, the fit of a trajectory's frames, their wrapping and the periodic box, gives each what it needs
// of the view, and holds the dashes they draw together. Each keeps its own state (session/): here are only the calls that
// go to all of them, as a frame is shown, as another scene is installed and as a session is saved.
import type { Camera } from "../core/camera.ts";
import type { InteractionSegment } from "../core/interaction_lines.ts";
import { ownBlock } from "../core/layout.ts";
import type { Renderer } from "../gpu/renderer.ts";
import { type AlignLines, registerAlignCommands } from "../session/align_commands.ts";
import { type BoxLines, followPlayback, registerBoxCommands } from "../session/box_commands.ts";
import type { Commands } from "../session/commands.ts";
import { type InteractionHost, type InteractionLines, registerInteractionCommands }
  from "../session/interaction_commands.ts";
import type { FollowCause } from "../session/interaction_texts.ts";
import { type MeasureLines, registerMeasureCommands } from "../session/measure_commands.ts";
import { registerNearCommands } from "../session/near_commands.ts";
import { type OverlapLines, registerOverlapCommands } from "../session/overlap_commands.ts";
import type { Playback } from "../session/playback.ts";
import type { Poses } from "../session/pose_browser.ts";
import type { Session } from "../session/session.ts";
import type { SessionLines } from "../session/session_commands.ts";
import { registerWrapCommands, type WrapLines } from "../session/wrap_commands.ts";
import { stickToEnd } from "../ui/console_view.ts";
import { $ } from "../ui/dom.ts";
import { mountInteractionsPanel } from "../ui/interactions_panel.ts";
import type { Atoms } from "./atoms.ts";
import type { FrameShown } from "./frame_shown.ts";

/** What the analysis needs of the view. */
export interface AnalysisHost {
  readonly session: Session;
  readonly playback: Pick<Playback, "trajectory" | "playing" | "on">;
  /** The frames a second a run is played at. */
  readonly fps: () => number;
  /** The frame shown: its `follow` calls the analysis's. */
  readonly frameShown: FrameShown;
  /** Its version, bumped as the dashes drawn change. */
  readonly camera: Pick<Camera, "version">;
  readonly renderer: Pick<Renderer, "setInteractions">;
  readonly atoms: Pick<Atoms, "drawnAtoms" | "drawnRibbons" | "setPartners">;
  readonly poses: Pick<Poses, "browser" | "on">;
  /** Run a panel action's command line (the Interactions section's). */
  readonly dispatch: (line: string) => void;
  /** POST a system to the interactions engine (net/api.ts's postInteractions). */
  readonly ask: InteractionHost["ask"];
}

/** What was registered, and the calls that go to all of it. */
export interface Analysis {
  readonly interactions: InteractionLines;
  /** The interactions' partners drawn, as the atoms were given them: put back before the session, whose events build the
   * ribbon of its scene, so that it is built with them, once (`interactions` gives the very same after it). */
  readonly partners: { keep(): () => void };
  readonly measures: MeasureLines;
  readonly overlaps: OverlapLines;
  readonly align: AlignLines;
  /** The trajectory's own atoms in the installed scene, those `align`, `center` and `rmsd` count: the first one's index and
   * how many; null without a trajectory (the steps of an optimization are none). */
  ownAtoms(): { readonly start: number; readonly atoms: number } | null;
  readonly wrap: WrapLines;
  readonly box: BoxLines;
  /** How many times the dashes drawn (the interactions', the measures', the box's and the overlaps') changed, the
   * overlaps found again first if need be: a capture sampling meanwhile mixes two views. */
  readonly draws: number;
  /** The rows of dots drawn, all but the box's edges, those without a number too: the labels are placed among them. Another
   * list when any changes. */
  readonly dots: readonly InteractionSegment[];
  /** The positions drawn changed (FrameShownHost.follow). `again`: those of the same frame, drawn again. */
  follow(again: boolean): void;
  /** Another scene is installed: none of it stays, nor is drawn. The partners are the atoms' to drop, before this
   * (atoms.setPartners(null, false)): else the scene leaving is redrawn without them. */
  forget(): void;
  /** What each gives to a session saved. */
  readonly lines: Pick<SessionLines, "interactions" | "measures" | "fit" | "box">;
}

/** Register `interactions`, `distance`, `angle`, `measures`, `near`, `list`, `overlaps`, `align`, `center`, `rmsd`, `wrap`
 * and `box`, in this order (`help` lists them so), and mount the Interactions section. */
export function createAnalysis(commands: Commands, host: AnalysisHost): Analysis {
  const { session, playback, frameShown, camera, renderer, atoms, poses } = host;
  /** How many times the dashes drawn (the interactions', the measures', the box's and the overlaps') changed: a
   * capture sampling meanwhile mixes two views. */
  let interactionDraws = 0;
  /** Whether dashes are drawn now: an empty answer drawn while none are changes nothing drawn. */
  let interactionsShown = false;
  /** The interactions' segments, the measures', the box's and the overlaps' last given: the renderer draws the lists
   * together, so none clears another. */
  let interactionSegments: readonly InteractionSegment[] = [];
  let measureSegments: readonly InteractionSegment[] = [];
  let boxSegments: readonly InteractionSegment[] = [];
  let overlapSegments: readonly InteractionSegment[] = [];
  let dots: readonly InteractionSegment[] = [];
  /** Give the renderer the interactions' segments, the measures', the box's and the overlaps' together (the
   * occlusion restarts, as when the camera moves); none drawn, then none again, changes nothing. */
  const drawDashes = () => {
    const lists = [interactionSegments, measureSegments, boxSegments, overlapSegments].filter((l) => l.length > 0);
    const segments = lists.length === 0 ? interactionSegments : lists.length === 1 ? lists[0] : lists.flat();
    const shows = segments.length > 0;
    if (!shows && !interactionsShown) return;
    renderer.setInteractions(segments);
    dots = [...interactionSegments, ...measureSegments, ...overlapSegments];
    interactionsShown = shows;
    interactionDraws++;
    camera.version++;
  };
  /** The pose or the frame shown, from 1, as the pose list and the playback bar number them. */
  const shownAt = (cause: FollowCause): number | null => {
    const shown = cause === "frame" ? playback.trajectory : poses.browser;
    return shown ? shown.shown + 1 : null;
  };
  /** What a pose or a frame shown brings: one answer line in the Console's log, logged as the console logs the panel's
   * answers (scrolled to its end only if it was at its end: stickToEnd). */
  const log = (text: string) => {
    const log = $("console-log");
    const line = document.createElement("div");
    line.className = "console-response";
    line.textContent = text;
    const stick = stickToEnd(log, true);
    log.append(line);
    if (stick) log.scrollTop = log.scrollHeight;
  };
  // Interactions: `interactions SEL` asks the server's engine (src/vitrall/noncovalent/)
  // what holds SEL's residues to those within 8 Å, on the positions shown, answers its list once it comes, and draws
  // it as rows of dots (the occlusion restarts, as when the camera moves); `interactions off` removes them. They
  // follow a pose shown (the installed scene) and a trajectory frame (showPositions); another scene opened removes
  // them; a failure while following removes them and says so in the Console's log, as an error line. Only a change of
  // what is drawn counts as a redraw: none drawn, then none again (an empty answer), changes nothing.
  // With the lines, their partners (the residues and bridging waters they name) are drawn as sticks over the cartoon:
  // build()'s partner mask, not a rule (atoms.setPartners, a redraw), replaced with each result and gone with the
  // lines; `interactions partners off|on` stops and starts drawing them. Each piece drawn from atom to atom carries
  // its length as a label at its midpoint (interactionLines.distances, drawn with the residue labels, on screen and in
  // figures); `interactions distances off|on` hides and shows them, and `interactions possible off|on` all that is shown
  // of the interactions that are only possible. A result drawn for a pose or a frame followed logs
  // 'interactions · pose N · COUNTS' ('frame N') in the Console's log.
  // The Item tab's Interactions section: its buttons dispatch `interactions selected` and `interactions off`, its
  // checkbox `interactions partners on|off`; its legend and list show session.interactions, following each result and
  // its removal (the host's `changed`), and the checkbox the partners' choice (the host's `partners`).
  const showInteractions = mountInteractionsPanel({ session, dispatch: host.dispatch });
  let partnersGiven: Parameters<Atoms["setPartners"]>[0] = null;
  const interactionLines = registerInteractionCommands(commands, { session, ask: host.ask,
    changed: showInteractions,
    partners: (partners, redraw) => {
      partnersGiven = partners;
      atoms.setPartners(partners, redraw); // not redrawn on a move's scene: the objects' view draws it
      showInteractions();
    },
    draw: (segments) => {
      interactionSegments = segments ?? [];
      drawDashes();
    },
    warn: (message) => {
      const log = $("console-log");
      const line = document.createElement("div");
      line.className = "console-error";
      line.textContent = message;
      log.append(line);
      log.scrollTop = log.scrollHeight;
    },
    // The distances' and the possible ones' checkboxes follow their switches, from any origin.
    distances: showInteractions, possible: showInteractions, shownAt, log });
  // Measures: `distance S1, S2` and `angle S1, S2, S3` between the selections' centres at the positions shown, kept
  // and listed by `measures`, cleared by `measures off`; drawn as grey dots beside the interactions' (drawDashes: the
  // renderer gets both lists together), their values as a third list of labels (one-atom selections only). They follow
  // a pose shown (the installed scene) and a trajectory frame (showPositions); another scene opened clears them.
  const measures = registerMeasureCommands(commands, { session,
    draw: (segments) => {
      measureSegments = segments;
      drawDashes();
    } });
  // `near SEL[, D[, hydrogens]]` and `list SEL`: the residues beside a selection, and a selection's, by name. They answer,
  // and keep and draw nothing.
  registerNearCommands(commands, { session, drawnAtoms: atoms.drawnAtoms, drawnRibbons: atoms.drawnRibbons });
  // Overlaps: `overlaps [SEL]` finds the atoms of different residues too close at the positions shown, among those drawn
  // (drawnAtoms), drawn as orange and red lines beside the other dashes (drawDashes). They are found again before the view
  // draws (the loop's showPick) and before a figure (`draws`) once anything they come from changed, and a pose or a frame
  // shown says how many there are; `overlaps off` and another scene opened (resetDrawn) take them away.
  const overlaps = registerOverlapCommands(commands, { session, drawnAtoms: atoms.drawnAtoms, shownAt, log,
    pace: () => (playback.playing ? 1000 / host.fps() : null),
    draw: (segments) => {
      overlapSegments = segments;
      drawDashes();
    } });
  poses.on("pose", () => overlaps.shown("pose")); // the numbers are the shown ones' by then
  playback.on("frame", () => overlaps.shown("frame"));
  playback.on("playing", () => overlaps.paced());
  // Alignment: `align SEL` fits every trajectory frame shown (the one shown then included) onto the frame shown then,
  // as drawn, on SEL's atoms of the trajectory, before it is drawn (frameShown); `align off` draws the frame shown as
  // read again; `rmsd SEL` gives the RMSD after the best fit between the frame shown and the alignment's frame (frame
  // 1 without one). The camera stays; another scene opened stops it (resetDrawn). The steps of an optimization are no
  // trajectory here: a fit would move the atoms and not the lobes, and a session does not keep their frame.
  const ownAtoms = () => {
    const t = playback.trajectory;
    if (!t || t.energies) return null;
    const installed = session.installed;
    const object = session.objects.find((o) => o.kind === "trajectory");
    const block = installed && object && installed.positions !== object.scene.positions
      ? ownBlock(installed, object.id) : null;
    return { start: block?.start ?? 0, atoms: t.stream.atoms }; // its first atom: its own block's
  };
  const align = registerAlignCommands(commands, { session,
    trajectory: () => {
      const t = playback.trajectory, own = ownAtoms();
      return t && own && { key: t.scene, shown: t.shown, ...own, positions: frameShown.unfitted(t) };
    },
    frame: frameShown.frame,
    redraw: frameShown.redraw });
  // `wrap on`: the molecules of each frame shown brought back into one cell around the protein, each whole, before the
  // fit (frameShown); another scene opened, or the trajectory closed, turns it off. The steps of an optimization are no
  // trajectory here either.
  const wrap = registerWrapCommands(commands, {
    trajectory: () => {
      const t = playback.trajectory;
      return t && !t.energies ? { scene: t.scene, cell: t.stream.cell(t.shown), first: frameShown.first } : null;
    },
    fitted: () => align.alignment !== null || align.centring !== null,
    redraw: frameShown.redraw });
  // Centring: `center SEL` moves every trajectory frame shown (the one shown then included) so SEL's centre stays where
  // it is drawn then, a translation only; one fit is in force at a time, so it replaces an alignment and `align`
  // replaces it (registered with align, above). The periodic box: `box on` draws the edges of the cell's shape as grey
  // dashes beside the interactions' and the measures' (drawDashes), the frame shown's on a trajectory (it came with the
  // frame), around what it is wrapped around, its corners through the fit it is drawn with, else the first object's;
  // `box off` takes them away; another scene opened turns it off (resetDrawn).
  const box = registerBoxCommands(commands, { session,
    trajectory: () => {
      const t = playback.trajectory;
      return t ? { cell: t.stream.cell(t.shown) } : null;
    },
    motion: () => playback.trajectory ? frameShown.motion : null,
    centre: () => playback.trajectory ? frameShown.centre : null,
    draw: (segments) => {
      boxSegments = segments;
      drawDashes();
    } });
  // The box follows a trajectory opened (added among objects: its cell in place of theirs) and each frame shown.
  followPlayback(box, playback);
  return {
    interactions: interactionLines, measures, overlaps, align, ownAtoms, wrap, box,
    partners: { keep: () => {
      const kept = partnersGiven;
      return () => atoms.setPartners(kept, false);
    } },
    get draws() {
      overlaps.fresh();
      return interactionDraws;
    },
    get dots() { return dots; },
    follow: (again) => {
      interactionLines.follow(); // so do the interactions drawn, if any
      measures.follow(); // and the measures kept, recomputed
      overlaps.follow(); // and the overlaps, found again before they are drawn
      // And the box, if on, through the same fit: drawn again here for the frame shown (wrap, align or center on or
      // off); a new frame's cell is drawn on the playback's `frame` event, once it is the frame shown (followPlayback,
      // above).
      if (again) box.follow();
    },
    forget: () => {
      interactionLines.remove();
      measures.remove(); // so do the measures
      overlaps.remove(); // and the overlaps
      align.stop(); // and so does the alignment, or the centring
      wrap.stop(); // and the wrapping
      box.remove(); // and the box is turned off
    },
    lines: {
      interactions: () => interactionLines.sessionLines(),
      measures: () => measures.sessionLines(),
      fit: () => [...wrap.sessionLines(), ...align.sessionLines()],
      box: () => [...box.sessionLines(), ...overlaps.sessionLines()], // the overlaps after the box
    },
  };
}
