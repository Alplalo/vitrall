// The interactive view's composition root: startApp creates the canvas, the atoms as drawn, the Session, Stage,
// Playback and Poses, registers the commands, mounts the ui, starts the render loop and opens the first scene, then
// adds beside it the other files of `vitrall FILE FILE...`.
// Only types of the renderer are imported here: main.ts loads it once the browser has WebGPU.
import { Camera } from "../core/camera.ts";
import { type Modifiers, NO_MODIFIERS } from "../core/figure.ts";
import type { Label } from "../core/labels.ts";
import { sticksOf } from "../core/coordination.ts";
import { linesAmong } from "../core/lines_seen.ts";
import { panelSession } from "../check/basics.ts";
import { runCheck } from "../check/index.ts";
import { fetchScene, frame } from "./content.ts";
import { build, partOpacities } from "../core/palette.ts";
import { DEFAULT_STYLE } from "../core/style.ts";
import { ownersIn } from "../core/layout.ts";
import type { LOOKS as Looks, Renderer } from "../gpu/renderer.ts";
import { api, listSessions, postCode, postDrop, postImage, postInteractions } from "../net/api.ts";
import { defaultActions, registerActionCommands } from "../session/actions.ts";
import { type BondHost, leftOut, registerBondCommands } from "../session/bond_commands.ts";
import { type BondEditHost, registerBondEditCommands } from "../session/bond_edit_commands.ts";
import { clipSessionLines, cutText, notePoseCuts, registerClipCommands } from "../session/clip_commands.ts";
import { type CommandOrigin, type CommandResult, Commands, registerHelpCommand, WAITING } from "../session/commands.ts";
import { helpTopics } from "../session/help_topics.ts";
import { History, type HistoryPart, recordSteps, registerHistoryCommands } from "../session/history.ts";
import type { Partners } from "../session/interaction_commands.ts";
import { joinAll, joinStopped, planJoin } from "../session/joining.ts";
import { type FigureLabels, registerLabelCommands } from "../session/label_commands.ts";
import { captureFigure, type FigureView, OrbitalRefreshes, registerFigureCommands }
  from "../session/figure_commands.ts";
import { Playback } from "../session/playback.ts";
import { holderNames } from "../session/moving.ts";
import { type ObjectsHost, registerObjectCommands } from "../session/object_commands.ts";
import { onlyShown } from "../session/object_list.ts";
import { type PickHost, registerPickCommands } from "../session/pick_commands.ts";
import { Poses } from "../session/pose_browser.ts";
import { againLine, isoFieldLine, registerSceneCommands, stepIso } from "../session/scene_commands.ts";
import { chosen, registerOrientCommand, registerSelectionCommands, registerSetCommands, zoomDrawn }
  from "../session/selection_commands.ts";
import { Session } from "../session/session.ts";
import { dispatchInTurn, registerSessionCommands, type SessionDispatch, type SessionScene, type SessionTurn }
  from "../session/session_commands.ts";
import { registerSurfaceCommands } from "../session/surface_commands.ts";
import { Stage } from "../session/stage.ts";
import { paletteAnswer, registerUiCommands } from "../session/ui_commands.ts";
import { registerMarksCommand, registerModifierCommands, registerPlateCommand, registerThicknessCommand,
  registerViewCommands } from "../session/view_commands.ts";
import { boundsReach, drawnAtomBounds, pointsReach, registerViewLine, viewSessionLines } from "../session/view_line.ts";
import { mountBondPair } from "../ui/bond_pair.ts";
import { mountConsole } from "../ui/console_view.ts";
import { mountDock } from "../ui/dock.ts";
import { $ } from "../ui/dom.ts";
import { mountDropZone } from "../ui/drop_zone.ts";
import { mountEmptyNotice } from "../ui/empty_notice.ts";
import { mountFigurePanel } from "../ui/figure_panel.ts";
import { mountInspector } from "../ui/inspector.ts";
import { mountKeymap } from "../ui/keymap.ts";
import { mountMetalPairs } from "../ui/metal_pairs.ts";
import { mountMouse } from "../ui/mouse.ts";
import { mountObjectsList } from "../ui/objects_list.ts";
import { mountOrbitalSection } from "../ui/orbital_panel.ts";
import { mountPart } from "../ui/part.ts";
import { mountPickTag } from "../ui/pick_tag.ts";
import { mountPlaybackBar } from "../ui/playback_bar.ts";
import { mountPoseList } from "../ui/pose_list.ts";
import { mountQuickPanel } from "../ui/quick_panel.ts";
import { mountRulesFold } from "../ui/rules_fold.ts";
import { describeSetting, mountRulesList } from "../ui/rules_list.ts";
import { createSceneMenu } from "../ui/scene_menu.ts";
import { mountSelectPanel } from "../ui/select_panel.ts";
import { mountSequence } from "../ui/sequence_strip.ts";
import { applySkin, loadedSkin, SKINS } from "../ui/skins.ts";
import { mountStylePanel } from "../ui/style_panel.ts";
import { createAnalysis } from "./analysis.ts";
import { createAtoms } from "./atoms.ts";
import { createCheckHandle } from "./check_handle.ts";
import { createDownloads, TooLate } from "./downloads.ts";
import { createDrops } from "./drops.ts";
import { createFacts } from "./facts.ts";
import { renderFigure } from "./figure_render.ts";
import { registerFocusing } from "./focusing.ts";
import { createFrameShown, createNeed, placing } from "./frame_shown.ts";
import { createLevels } from "./levels.ts";
import { cameraCopy, createCanvasView, createLabelOverlay, figureLabelOverlay, labelFamily, labelScene, lookDrawn, pictureSize }
  from "./loop.ts";
import { mountMenus } from "./menus.ts";
import { addable, createObjectsView } from "./objects.ts";
import { createOpening, type FrameAsked, type Opening, Superseded } from "./opening.ts";
import { cameraPart } from "./parked.ts";
import { createPicking } from "./picking.ts";
import { hasSelection, pictureCard } from "./picture_card.ts";
import { createPlaces } from "./places.ts";
import { followServer } from "./server_events.ts";

// The status's whole text is its title, wherever it is written (main.ts's and the bench's too, from this module's load).
const statusLine = $("status"), titleStatus = () => { statusLine.title = statusLine.textContent ?? ""; };
new MutationObserver(titleStatus).observe(statusLine, { childList: true, characterData: true, subtree: true });
titleStatus();

/**
 * Start the interactive view on the renderer; with `check` in the params, then run the `vitrall check` scenario.
 * gpuErrors are the GPU validation errors main.ts collects; looks are the renderer's; skin is the skin main.ts
 * linked before it asked for the GPU.
 */
export async function startApp(renderer: Renderer, adapter: GPUAdapter, params: URLSearchParams, gpuErrors: string[],
  looks: typeof Looks, initial: string): Promise<void> {
  /** Files dropped on the window, from now on, or chosen: they wait in it until the first scene is open (at the end). */
  const dropZone = mountDropZone();
  /** The skin linked: main.ts's initial one, already applied; the ui command changes it. */
  let skin = initial;
  /** The dock under the view, its console closed until it is asked for, the panels at the sides and the layout: set before
   * the canvas view reads the canvas's size. */
  const dock = mountDock();
  /** The right panel's tabs, Style and Figure: the ui command shows them, and the panel with them. */
  const inspector = mountInspector({ shown: () => dock.page().right, show: (on) => { dock.panel("right", on); } });
  const canvas = $<HTMLCanvasElement>("view");
  const status = $("status");
  /** The canvas's context and its render targets, kept at its size; the render loop, started below. */
  const shotSize = pictureSize(params); // `vitrall shot`'s page: a window's, but for no panels and the picture's proportions
  if (shotSize) dock.setLayout("clear");
  const view = createCanvasView(renderer, canvas, shotSize);
  const camera = new Camera();
  /** The scene installed, the style, the look, the rules, the selection and the pick: the page follows its events. */
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  /** The page with nothing open: away during each opening and adding, and never in the check. */
  const notice = mountEmptyNotice(session, (line) => { sayRefusal(commands.dispatch(line, "panel")); });

  // Picking: a click on an atom of the installed scene names it, on a tag over the canvas and in the panel.
  /** The renderer the atoms go to: those of a frame shown without its water never as NaN. */
  const placed = placing(renderer, () => playback.lacking);
  /** The atoms as drawn: their radii, Zoom, and the redraws the commands' hosts run. */
  const atoms = createAtoms({ renderer: placed, camera, session, aspect: view.aspect,
    poseBrowser: () => poses.browser, loaded: () => opening.loaded, ribbonsChanged: () => syncScheme() });
  /** Show the pick as it is now: called on every animation frame, so the tag follows the camera and the frames. */
  const showPick = mountPickTag({ session, camera, canvas, aspect: view.targetAspect });

  // The target: what the panel's controls act on, its field, evaluated on the installed scene when Enter is pressed in it,
  // the part of it chosen, and the colours. They run panelCommand (defined below, before any of them can be used).
  const part = mountPart(), countPartners = mountSelectPanel({ session, part, dispatch: (line) => panelCommand(line),
    inTurn: (run) => commands.inTurn(run), failed: (e) => showError(e) });
  // The left panel's Select: the parts of the installed scene, its ligands one by one, and its chains.
  mountQuickPanel({ session, dispatch: (line) => panelCommand(line) });

  /** The commands, acting on the view through the app's own functions: the panel and the console dispatch them. */
  const commands = new Commands();
  /** Run what reads the positions shown in its turn (Commands.inTurn): null, not run, when there is nothing to wait for;
   * its failure then goes to the status line. */
  const inTurn = (run: () => void): Promise<void> | null => {
    const waits = commands.inTurn(run);
    waits?.catch(showError);
    return waits;
  };
  // What is in force: the base row, then the styles per selection (Show, Hide, a representation or a colour add a rule
  // on the current selection, in order), then the clipping plane row, following every line dispatched (the plane is
  // the camera's) and, through showInForce, every frame (a framing or the wheel removes the plane with no line).
  const showInForce = mountRulesList({ session, dispatch: (line) => panelCommand(line), inTurn,
    front: () => camera.front, onDispatch: (listener) => { commands.onDispatch(() => listener()); } });
  // The section starts folded (its body hidden), or as the browser remembers; its heading counts the rules.
  mountRulesFold(session);
  /** Change the look to the one named, as the look command does. */
  const changeLook = (name: string) => {
    camera.version++;
    session.setLook(name);
  };
  /** Give the session the figure's modifiers over the look, as the background, outline and shadows commands do. */
  const changeModifiers = (next: Modifiers) => {
    camera.version++;
    session.setModifiers(next);
  };
  /** The background drawn (sRGB, 0..1): the look's, or the background modifier's; the labels' ink is chosen from it. */
  const backgroundDrawn = (): [number, number, number] =>
    looks[session.look] ? lookDrawn(looks, session).background : [1, 1, 1];
  // Residue labels: `label SEL` adds SEL's residues' labels, `label off` removes them; they follow the positions shown
  // (drawn each frame on the overlay below, but those of residues with nothing drawn), and another scene opened clears them
  // (the opening's resetDrawn).
  const labels = registerLabelCommands(commands, { session, drawnAtoms: atoms.drawnAtoms,
    drawnRibbons: atoms.drawnRibbons, changeModifiers });
  /** What they are placed among, coloured and sized by, now. */
  const labelsAmong = () => labelScene(session, atoms.drawnAtoms, renderer, analysis.dots);
  /** The surface's uploads and removals, counted: a capture sampling meanwhile mixes two views (figureView.redraws). */
  let surfaceDraws = 0;
  // The molecular surface (session/surface_commands.ts); another scene opened removes it (resetDrawn). Each upload or removal
  // restarts the occlusion, as when the camera moves, so a still canvas draws it again, and the menu of the schemes follows.
  // Each upload grows the clipping extent to the mesh's reach from the camera's target (as reachBounds does for an object
  // added; the target, distance, rotation and front plane kept), so the surface is not cut whatever framing or view line
  // came before it, and the same view line gives the same figure before or after it.
  const surface = registerSurfaceCommands(commands, { session,
    colors: (scene) => build(scene, session.style, session.rules).surfaceColors,
    opacities: (scene) => (scene === session.installed ? partOpacities(scene, session.rules, "surface") : null),
    draw: (mesh) => {
      if (mesh) camera.extent = Math.max(camera.extent, pointsReach(camera.target, mesh.positions));
      renderer.setSurface(mesh);
      surfaceDraws++;
      camera.version++;
      syncScheme();
    } });
  /** The sequence under the view, in the colours drawn: its presses select, and what is selected is lit in it. */
  const sequence = mountSequence({ session, inTurn, dispatch: (line) => panelCommand(line),
    colours: (scene) => ({ atoms: renderer.uploaded()?.colors ?? null, ribbon: atoms.ribbonColours(scene) }) });
  /** What a click takes of all that is drawn. */
  const { pickAt } = createPicking({ camera, session, targetAspect: view.targetAspect, drawnAtoms: atoms.drawnAtoms,
    drawnOpacities: atoms.drawnOpacities, renderer });
  // Undo and redo: every line dispatched runs through the history, which records as a step each one that changed what is read
  // here or one of the parts, which their modules hold (`focus` is one step); any change of the objects but which are shown,
  // and where, empties it. A state is put back as the commands set it.
  const history = new History({
    parts: () => [surface, analysis.measures, orbitalLevels.lobes, ...bondParts],
    read: () => ({ style: session.style, look: session.look, modifiers: session.modifiers, rules: session.rules,
      labels: labels.labels, places: session.places, front: camera.front }),
    apply: (state) => {
      const rules = state.rules !== session.rules;
      if (rules) session.setRules(state.rules);
      if (state.style !== session.style) atoms.changeStyle(state.style);
      else if (rules) atoms.restyle();
      if (state.look !== session.look) changeLook(state.look);
      if (state.modifiers !== undefined && state.modifiers !== session.modifiers) changeModifiers(state.modifiers);
      if (state.labels !== undefined && state.labels !== labels.labels) labels.set(state.labels);
      if (state.places !== undefined && state.places !== session.places) places.apply(state.places);
      if (state.front !== camera.front) camera.setFront(state.front);
    },
  });
  recordSteps(commands, history);
  let listed = session.objects;
  session.on("objects", () => {
    if (!onlyShown(listed, session.objects)) history.clear();
    listed = session.objects;
  });
  /** What `zoom` acts on, and joinFiles' framing with it (zoomDrawn): a ribbon drawn, by its CAs, is drawn atoms there. */
  const zoomHost = { session, zoomTo: atoms.zoomTo, drawnAtoms: atoms.zoomAtoms };
  /** What is drawn now, by the atoms' own radii: what the answers say is not in sight is read from it. */
  const drawn = { atoms: atoms.drawnAtoms, ribbons: atoms.drawnRibbons, surface, partners: () => partnersDrawn };
  // `reset` gives the default base style as `style` does; `rule N …` changes the rule in the session, then redraws.
  registerSelectionCommands(commands, { ...zoomHost, addRule: atoms.addRuleOn, removeRule: atoms.removeRule,
    restyle: () => atoms.restyle(), resetRules: atoms.resetRules, changeStyle: atoms.changeStyle, camera,
    describeSetting, drawn });
  // `define NAME = SEL`, `undefine NAME`, `sets`: the named sets, held by the session with its scene.
  registerSetCommands(commands, { session });
  // `orient SEL`: the camera turned to look at SEL past the fewest points drawn (atoms shown and ribbons' CAs);
  // focus runs it before its zoom. With distances or angles drawn that end on SEL, from where their lines are read.
  registerOrientCommand(commands, { session, camera, occluders: atoms.occluders, lines: (scene, mask) =>
    linesAmong(analysis.measures.linesOn(mask), scene.positions, sticksOf(scene), () => atoms.drawnAtoms(scene)) });
  // Picking at a level: a click runs `pick N`, as a script does.
  const picking: PickHost = { session, level: "auto" };
  registerPickCommands(commands, picking);
  registerViewCommands(commands, { session, changeStyle: atoms.changeStyle, looks: Object.keys(looks), changeLook, drawn });
  // `thickness [F]`: the base style's stick thickness, 0.5 to 2.5.
  registerThicknessCommand(commands, { session, changeStyle: atoms.changeStyle });
  // `background NAME|#RRGGBB|look`, `outline on|off`, `shadows on|off`: the figure's modifiers over the look, kept
  // across looks, drawn on screen and in figures (lookDrawn).
  registerModifierCommands(commands, { session, changeModifiers, look: (name) => looks[name] });
  // `plate TEXT|off`: a frame and a caption in every figure (app/figure_render.ts), never in the view.
  registerPlateCommand(commands, { session, changeModifiers });
  // `undo` and `redo`, answering the line they undo or redo.
  registerHistoryCommands(commands, history);
  // `focus SEL | off` and `figure SEL`: the view and the picture of a ligand, by ordinary lines; the sessions keep their rules.
  const focus = registerFocusing(commands, { session, camera, renderer, drawnAtoms: atoms.drawnAtoms, labels,
    measures: () => analysis.measures });
  // `clip [SEL | D | off]`: the front clipping plane, in front of the camera's target (alone, answered); a new framing
  // removes it.
  const clipHost = { session, camera, drawnAtoms: atoms.drawnAtoms };
  registerClipCommands(commands, clipHost);
  /** Whether the selection marks are on: the view lights the selection only then (a figure never shows it). */
  let marks = true;
  registerMarksCommand(commands, { marks: () => marks, setMarks: (on) => { marks = on; },
    dim: () => renderer.dim, setDim: (d) => { renderer.dim = d; } });
  // The page's look: the skins known, the one linked and the one whose tokens have loaded; the command palette
  // (mounted below, before any command can run), whose answer reads the rows it actually shows; the right panel's tabs;
  // the dock and the layout.
  registerUiCommands(commands, { skins: SKINS.map((s) => s.name), current: () => skin, loaded: loadedSkin,
    applySkin: (name) => {
      skin = name;
      // A console log at its end stays there as the new skin's stylesheets reflow it.
      dock.keepLogEnd(() => applySkin(name));
    },
    openPalette: (query) => {
      palette.open(query);
      const rows = $("palette-list").querySelectorAll("li");
      return paletteAnswer(query, rows.length, rows[0]?.querySelector(".palette-title")?.textContent ?? "");
    },
    closePalette: () => palette.close(),
    inspector: inspector.answer, showInspector: inspector.show,
    dock: dock.answer, showDock: dock.show, layout: dock.layout, setLayout: dock.setLayout, panel: dock.panel,
    sequence: (on) => sequence.show(on) });
  /** What the actions know of the view, read as it is asked (of what is created below, too). */
  const facts = createFacts(() => ({ session, playback, poses, analysis, surface, labels, history, camera, marks,
    level: picking.level, page: dock.page(), sequence: sequence.open() }));
  // The catalogue of titled actions (one per look and per skin), found by words with the actions command.
  // Keep the pose shown runs `pose add N` for the pose shown when it is chosen (poses is created below, before then).
  const actions = defaultActions({ looks: Object.keys(looks), skins: SKINS.map((s) => s.name),
    poseShown: () => poses.browser?.shown ?? null,
    again: () => (opening.shown === null ? "open" : againLine(opening.shown, opening.sessions)),
    objects: () => session.objects.map((o) => o.name),
    selected: () => session.selection !== null && session.selection.scene === session.installed });
  registerActionCommands(commands, () => actions, facts);
  /** Run a panel action's or a key's line: its response is shown nowhere; an error, which the panel's or the view's
   * state rules out, throws. Returns the result (null for a blank line). */
  const runCommand = (line: string, origin: CommandOrigin): CommandResult | null => {
    const result = commands.dispatch(line, origin);
    if (result && !result.ok) {
      throw new Error(`${origin} command '${line}': error at ${result.position}: ${result.message}`);
    }
    return result;
  };
  const panelCommand = (line: string) => runCommand(line, "panel");
  // The console and the command palette are mounted below, once every command is registered (after the object
  // commands): until then a line typed, or an action found, would answer "unknown command".

  const orbitalPanel = $("orbital-panel");
  const orbitalSelect = $<HTMLSelectElement>("orbital");
  const isoInput = $<HTMLInputElement>("iso");
  /** The scenes the server lists, and those its 'library' events announce later (appended, in the interactive view):
   * the one list the scene menu, the opening, the check handle and the scene commands read. `beside` is true
   * on the files of `vitrall FILE FILE...` but the first: joinFiles (below) adds them beside it. */
  const scenes = (await (await api("/api/scenes")).json()) as { name: string; kind: string; beside?: unknown }[];
  /** The scenes' button: which one it names, and how many openings were asked for. A choice refused is said (sayRefusal). */
  const sceneMenu = createSceneMenu($("scene"), { listed: scenes.filter((s) => s.kind !== "plan"),
    shown: () => opening.shown, sessions: () => opening.sessions, objects: (key) => opening.objects(key),
    dispatch: (line) => sayRefusal(commands.dispatch(line, "panel")) });

  // Trajectories: frames streamed in blocks, shown by seeks (the slider, the steps) or by playing.
  /**
   * The opening queue, the export and orbital refresh in progress, the scene installed but not yet drawn and the
   * scene presented: what openings, pose changes, exports and refreshes wait for.
   */
  const stage = new Stage({ redraw: () => {
    camera.version++;
    view.wake();
  } });
  /** Reports an error on the status line. */
  const showError = (e: unknown) => { status.textContent = String(e); };
  /** The figure or the export being taken: the frames wait for it, and for one of the frame shown whose pose is to come. */
  const capturing = () => stage.capturing ?? opening.holding, keeping = () => opening.keeping;
  /** The trajectory open, shown frame by frame by seeks or by playing: the playback bar follows its events. */
  const playback = new Playback({ capturing, keeping, fps: () => playbackBar.fps(),
    error: showError, showPositions: (read, k) => frameShown.show(read, k), ready: view.wake });
  // A line that may read positions waits for the water of the frame shown, when it came without it.
  commands.waitFor(() => playback.hold(), () => playback.trajectory, () => opening.frameAsked());
  /** Whether the frames are needed with their water: drawn, in use, or looked at whole (the interactions and the overlaps
   * followed). */
  const needed = createNeed({ playback, session, drawnAtoms: atoms.drawnAtoms,
    everything: () => analysis.interactions.following || analysis.overlaps.on || opening.reading,
    used: () => [...analysis.measures.used, ...surface.used], fitted: () => analysis.align.used,
    labels: () => labels.labels });
  /** The frame shown: as read, wrapped (`wrap`), fitted (`align`, `center`) and uploaded; what follows it (places). */
  const frameShown = createFrameShown({ playback, session, renderer: placed, wrapping: () => analysis.wrap.wrapping(),
    motion: (positions) => analysis.align.motion(positions), follow: (again) => places.follow(again) });
  // The frame shown, from 1 as the playback bar numbers it, while a trajectory is open (the installed scene has its
  // frames): a selection or rule using `within` chosen then is fixed at it, and says so.
  session.followFrames(() => {
    const t = playback.trajectory;
    return t ? t.shown + 1 : null;
  });
  // A closed object kept, renamed off a name another takes, is given none the library has.
  session.followLibrary(() => scenes.filter((s) => s.kind !== "plan").map((s) => s.name));
  // The run's bar: its controls run the scene commands (registered below, before any trajectory can open).
  const playbackBar = mountPlaybackBar({ playback, dispatch: panelCommand,
    typed: (line) => { commands.dispatch(line, "panel"); } });

  // Poses: one pose drawn at a time (with the receptor, if any), chosen in the list or with the arrow keys.
  const { aspect } = view;
  /** The pose browser open, its selections run through the stage's queue: the pose list follows its events. */
  const poses = new Poses({ stage, session, camera, aspect, keepDrawn: atoms.keepDrawn, error: showError,
    fetchPose: (name, k) => fetchScene(`/api/pose/${name}/${k}`), inTurn: (run) => commands.inTurn(run),
    holding: () => opening.holding,
    drawAtoms: atoms.drawAtoms, // with the pose's cartoon, if any
    // Frame (without a receptor) takes in the licorice of the cartoon's undrawn residues, objects added or not.
    frame: (l) => frame(camera, atoms.framedLoaded(l), aspect()),
    status: (text) => { status.textContent = text; } });
  // The rows (a click shows its pose, through the pose command), the label, the order menu, Frame and Keep this pose
  // (`pose add N` for the pose shown, disabled while its object is open).
  mountPoseList({ poses, session, dispatch: panelCommand });

  // Opening scenes, one at a time, and the orbital shown and its isovalue (the orbital panel's menu and field, wired
  // below, dispatch the orbital and iso commands). The style buttons are synced with syncButtons (defined below,
  // before any scene can open).
  // The openings and the objects upload the installed scene's atoms as its installation built them (atoms.renderer):
  // the cartoon's undrawn residues stay licorice, and an opening frames them.
  // Another scene opened removes the interactions drawn, and the query they follow, as it is installed (just before
  // the session's install): a query given while it loads is for the scene shown then, never followed onto it.
  // What belongs to a scene is listed here once, in the order it is put back as the scene comes back (parked.ts): the
  // atoms are drawn once all they are drawn from is there; the undo steps follow what empties them.
  const drawnAgain = { keep: () => () => {
    if (session.installed) atoms.drawAtoms(session.installed, session.style, session.drawRules);
  } };
  const opening: Opening = createOpening({ renderer: atoms.renderer, camera, aspect, session, stage, playback, needed, poses,
    parts: () => [opening, analysis.partners, session, poses, playback, frameShown, analysis.wrap, analysis.align,
      analysis.interactions, drawnAgain, labels, surface, analysis.measures, analysis.box, analysis.overlaps,
      cameraPart(camera), history],
    resetDrawn: () => {
      atoms.setPartners(null, false); // the scene leaving is not redrawn without them: another takes its place
      analysis.forget(); // the interactions, the measures, the overlaps, the fit, the wrapping and the box go
      labels.clear(); // the labels belong to the scene leaving
      surface.remove(); // and so does the surface
      frameShown.forget();
      atoms.resetDrawn();
    },
    restyle: atoms.restyle, redraws: () => atoms.redraws,
    // An off rule frames nothing: a cartoon rule turned off does not send the framing down the cartoon path.
    framedBounds: (scene, style, rules, bounds) =>
      atoms.framedBounds(scene, style, rules.some((r) => r.off) ? rules.filter((r) => !r.off) : rules, bounds),
    status, scenes, orbitalPanel,
    orbitalSelect, isoInput, syncButtons: () => syncButtons(), note: (text) => consoleView.note(text) });
  /**
   * The load the line last dispatched started, if any (an opening, an object added, a pose shown, a frame sought, a step),
   * rejecting when that load fails: `session open` and the answer to a line of `vitrall cmd` await it, a failure being the
   * line's (completion, session_commands.ts).
   */
  let started: Promise<unknown> | null = null;
  /** While a drop's `add` runs (drops, below): whether its adds are to stop, asked again in the queue. */
  let addStopped: (() => boolean) | undefined;
  /** While an `open` line of a session runs: the scene it makes. */
  let replayed: SessionScene | undefined;
  /** Dispatch a line, now or in its turn (`turn`: a session's, which may refuse it by then): its result, and the load it
   * started, if any. */
  const dispatchLoad = (line: string, origin: CommandOrigin, stopped?: () => boolean, scene?: SessionScene,
    turn: SessionTurn = (run) => run()): SessionDispatch =>
    dispatchInTurn(commands, line, () => turn(() => {
      started = null;
      [addStopped, replayed] = [stopped, scene];
      try {
        const result = commands.dispatch(line, origin);
        return { result, load: started };
      } finally {
        started = null;
        addStopped = replayed = undefined;
      }
    }));
  /** A line's refusal, at once or once it has waited for its turn, goes to the status line. Returns the result given. */
  const sayRefusal = (result: CommandResult | null): CommandResult | null => {
    if (result && !result.ok) status.textContent = `error at ${result.position}: ${result.message}`;
    else if (result?.text === WAITING) result.later?.then(sayRefusal, showError);
    return result;
  };
  /** Open a scene, the scenes' button naming it at once: an error, unless overtaken by a newer opening, goes to the status
   * line, and the menu names the scene shown again. Returns the opening. */
  const openScene = (name: string, as?: string, fresh?: boolean): Promise<void> => {
    sceneMenu.nameOpening(replayed?.session ?? name);
    const { openings } = sceneMenu, load = started = notice.during(opening.open(name, { as, fresh, ...replayed }));
    load.catch((e) => {
      if (!(e instanceof Superseded)) status.textContent = String(e);
    }).then(() => sceneMenu.nameShown(openings));
    return load;
  };
  /** `open CODE` and `add CODE`, the load their line starts: the entry downloaded, then shown in this window alone; a
   * refusal goes to the status line. A code to open is an opening asked for (`ask`), the menu naming the scene shown until
   * it comes. A line `session open` dispatched (origin `session`) never downloads. */
  const downloads = createDownloads({ status, post: (code) => postCode(code), list: (entry) => listEntry(entry),
    shown: () => opening.shown, empty: () => opening.empty, idle: () => stage.enqueue(() => Promise.resolve()),
    openings: () => sceneMenu.openings, open: (name) => openScene(name),
    ask: (code) => {
      opening.overtake();
      sceneMenu.nameOpening(code);
      sceneMenu.nameShown(sceneMenu.openings);
    },
    add: (name, stopped) => notice.during(objectsView.add(name, stopped)) });
  const download = (code: string, add: boolean) => {
    (started = add ? downloads.add(code) : downloads.open(code)).catch((e) => { if (!(e instanceof TooLate)) showError(e); });
  };
  const fromSession = () => (commands.last?.origin as string | undefined) === "session";
  /** Whether the scene the line running is for is no longer the one installed, to be asked as its turn in the queue comes:
   * a session's line; undefined for any other, which is for the scene there is then. */
  const sceneLeft = (): (() => boolean) | undefined => {
    const { installs } = opening;
    return fromSession() ? () => opening.installs !== installs : undefined;
  };
  /** The orbital refreshes the commands asked for: a figure starts once none is pending, and one asked for while it
   * renders keeps it from being posted. */
  const orbitalRefreshes = new OrbitalRefreshes();
  /** Draw the orbital and the isovalue held, but at another step of an optimization than theirs: held for it. */
  const refreshLobes = () => {
    if (opening.orbitalFrame === null) orbitalRefreshes.track(opening.refreshOrbital().catch(showError));
  };
  // The lobes go with the frame they are of and come back with it, and a calculation's bonds are the frame's, before it is
  // drawn (after the bar's own listener).
  playback.on("frame", () => {
    const back = opening.followFrame();
    if (back) orbitalRefreshes.track(back.catch(showError));
    showPairs();
  });
  // The commands for scenes, trajectories, poses and orbitals (registered after the view commands): the console, the
  // scene menu, the playback bar, the pose rows, the orbital panel and the keys dispatch them.
  // The names are read from the scene list as it is now: an entry announced by the server is listed at once.
  // `pose add N [#rrggbb]` adds pose N as an object of its own through the objects view (created below, before any
  // line runs), its carbons in the colour given, else as an object added.
  registerSceneCommands(commands, { error: showError,
    // The frame sought and the pose shown are the loads their lines started (`started`).
    playback: {
      get trajectory() { return playback.trajectory; },
      seekTo: (k) => (started = playback.seekTo(k)),
      step: (by) => { started = playback.step(by); },
      setPlaying: (on) => playback.setPlaying(on),
    },
    poses: {
      get browser() { return poses.browser; },
      get order() { return poses.order; },
      start: (k) => {
        poses.start(k);
        started = poses.lastSelection;
      },
      add: (k, colour, as) => objectsView.addPose(k, colour, as, fromSession()),
    },
    get objects() { return session.objects; },
    get scenes() { return scenes.filter((s) => s.kind !== "plan").map((s) => s.name); },
    get sessions() { return opening.sessions; },
    returning: opening.returning,
    open: openScene, download, fromSession,
    orbitals: () => opening.loaded?.orbital ? Array.from(orbitalSelect.options, (o) => o.text) : null,
    get orbitalFrame() { return opening.orbitalFrame; },
    chooseOrbital: (k) => {
      opening.chooseOrbital(k); // held at once, then drawn by the refresh
      orbitalLevels.show(); // its level marked at once too
      refreshLobes();
    },
    chooseIso: (v) => {
      opening.chooseIso(v); // held at once, then drawn by the refresh
      refreshLobes();
    } });
  // `lobes`: the colours and the opacity of the orbital's lobes, drawn at once, and the orbital's name under the molecule;
  // `levels`: the levels with their electrons, in the panel or as an image. The panel's controls send their lines and
  // show what holds after any change.
  const orbitalLevels = createLevels({ commands, opening, session, stage, dispatch: panelCommand,
    family: () => labelFamily(canvas) });
  // `bonds`: whether a calculation's pairs of metals are drawn as bonds; the panel's box follows it, the scene and the
  // frame. `bond` and `unbond`: its bonds changed by hand, in the panel for the two atoms selected.
  const bondHost: BondHost & BondEditHost = {
    session,
    get bonds() { return opening.bonds; },
    get metalMetal() { return opening.metalMetal; },
    choose: (metalMetal) => {
      opening.chooseMetalMetal(metalMetal);
      showPairs();
    },
    reset: () => { opening.resetBonds(); showPairs(); },
    change: (i, j, word) => { opening.changeBond(i, j, word); showPairs(); },
  };
  const showBox = mountMetalPairs({ host: bondHost, dispatch: panelCommand });
  const showSection = mountOrbitalSection({ host: bondHost, withoutOrbitals: () => opening.withoutOrbitals });
  const showPairs = () => { showBox(); showSection(); };
  /** Undo's parts of them (Opening.bondParts), the panel showing what is put back. */
  const bondParts = opening.bondParts.map((part: HistoryPart): HistoryPart => ({ now: part.now,
    put: (state) => { part.put(state); showPairs(); } }));
  session.on("scene", showPairs);
  registerBondCommands(commands, bondHost);
  registerBondEditCommands(commands, bondHost);
  mountBondPair({ host: bondHost, dispatch: panelCommand });
  // Objects: structures and a trajectory added to the scene open (beside a docking too), copied from a selection, closed,
  // hidden and shown (registered after the scene commands), queued with the openings and pose changes; an add or close refused, or
  // failing, shows its error on the status line.
  // Their uploads go through atoms.renderer (the licorice of the cartoon's undrawn residues uploaded), and an object
  // added, growing the clipping range of atoms.objectsCamera to its plain build's bounds (which leave that licorice
  // out), grows it to the bounds uploaded too; a close grows nothing. The camera stays, unless an object added is to be
  // brought into the picture.
  const objectsView = createObjectsView({ renderer: atoms.renderer, camera: atoms.objectsCamera, session, stage,
    playback, needed, poses, scenes, picture: { aspect, radii: atoms.zoomAtoms, frame: () => { zoomDrawn(zoomHost); } },
    resetDrawn: atoms.resetDrawn, restyle: () => atoms.restyle(), status });
  registerObjectCommands(commands, { download, fromSession,
    get scenes() { return addable(scenes.filter((s) => s.kind !== "plan"), opening.empty); },
    get objects() { return session.objects; },
    // A session awaits both (`started`), and adds bare. In an empty window `add` is `open`.
    add: (name, as) => {
      if (opening.empty) openScene(name, as);
      else (started = notice.during(objectsView.add(name, addStopped ?? sceneLeft(), as, fromSession()))).catch(showError);
    },
    close: (name) => { (started = objectsView.close(name)).catch(showError); },
    rename: (name, to) => objectsView.rename(name, to),
    setVisible: (name, visible) => objectsView.setVisible(name, visible),
    frame: () => {
      const t = playback.trajectory;
      return t ? { shown: t.shown, frames: t.stream.frames } : null;
    },
    pose: () => {
      const b = poses.browser;
      return b ? { shown: b.shown, count: b.list.count } : null;
    },
    // `object NAME = SEL`: SEL's atoms copied, at the positions shown, into an object of their own, with the lines that
    // put those positions back (a session writes them before its line): places.context.
    choose: (selection) => chosen({ session }, selection),
    copy: (name, mask, made, scene) => objectsView.copy(name, mask, made, scene),
    // `, move`: no position changes; evaluated at its turn. Atoms of two objects or more refused (holders).
    holders: (mask, scene) => holderNames(session.objects, ownersIn(scene, session.objects), mask),
    move: (name, pick) => {
      const left = sceneLeft();
      return objectsView.move(name, () => {
        if (left?.()) throw new Error(`the scene changed before ${name} was made`);
        return pick();
      });
    },
    context: () => places.context(),
  } satisfies ObjectsHost);
  // `place NAME …`, `superpose A on B`: an object put somewhere else as one rigid body, what is drawn and measured
  // following (analysis is created below, before any line).
  const places = createPlaces({ session, camera, renderer: placed, atoms, surface, playback, poses,
    get analysis() { return analysis; } });
  places.register(commands);
  // Figures: `png NAME [W H]` renders the view as now (camera, look, style), held as an export so frames wait for it,
  // without its background with `transparent` (app/figure_render.ts),
  // and posts it to the server, which answers where it saved it: the one export path, the Figure tab's Save PNG
  // dispatching its line too. It starts only once the scene shown is the one the renderer holds: it waits while a
  // scene installed is not yet drawn, while an orbital refresh asked for is pending, while the interactions followed are
  // still to come, and while an export or a refresh is in progress, then starts at once after the last check
  // (captureFigure). It renders a copy of the camera taken then, so turning the view meanwhile changes neither the
  // figure nor its samples. The capture awaits the GPU between its samples: if the atoms were redrawn (a style, a
  // rule, an object shown or hidden, the interactions drawn or removed, a frame drawn again by `align` or `align off`)
  // or an orbital refresh was asked for since it
  // started, its samples mix two views, and it comes to null (nothing is posted).
  // A figure draws the labels shown over its pixels, laid out for its own size and camera
  // (the copy it renders), at the positions shown and in ink from the look's background; none shown, it is as before.
  // The residue labels, the interactions' distances and the measures' values are three lists, laid out together.
  const shownLabels = (): readonly (readonly Label[])[] =>
    session.installed ? [labels.drawn().seen, analysis.interactions.distances, analysis.measures.labels] : [];
  const figureLabels = (shot: Camera, { lacks }: FigureLabels) => figureLabelOverlay(shownLabels(),
    session.installed?.positions ?? null, shot, backgroundDrawn(), canvas, orbitalLevels.caption(), lacks, labelsAmong());
  /** What each figure is of and leaves out, and its card when asked for, as its render started (its labels as they were laid
   * out in it): another frame, pose or scene may be shown, and another figure be rendered, as soon as it ends. */
  const figured = new WeakMap<Blob, { of: string | null; leftOut: string | null; card: string[] | null }>();
  const figureView: Omit<FigureView, "interactions"> = {
    stage,
    redraws: () => atoms.redraws + analysis.draws + frameShown.draws + places.draws + surfaceDraws + opening.lobeChanges,
    refreshes: orbitalRefreshes,
    render: (width, height, samples, options) => {
      const shot = cameraCopy(camera), of = opening.pictured, texts = labels.figure();
      const left = [leftOut(bondHost), cutText(clipHost, shot),
        analysis.overlaps.away ? "the overlaps, as the run plays, not drawn" : null];
      const card = options.card ? pictureCard({ session, renderer }, shot, width, height) : null;
      return stage.capture(renderFigure(renderer, shot, lookDrawn(looks, session), width, height, samples,
        figureLabels(shot, texts), options, session.modifiers.plate).then((png) => {
        figured.set(png, { of, card, leftOut: [...left, texts.text()].filter((what) => what).join(" · ") || null });
        return png;
      }));
    },
  };
  registerFigureCommands(commands, {
    // Of the frame and the pose asked for right before (`frame 20`, then `png`), once shown, with the lobes and the
    // interactions, whose failure from now on is this figure's too, though its pose is still to come; one that waited for
    // its turn, of the frame asked for as it was dispatched (Commands.asked).
    capture: (width, height, samples, options) => {
      const taken = { ...figureView, interactions: analysis.interactions.forFigure() };
      return opening.figure((still) => captureFigure({ ...taken, still }, width, height, samples, options),
        commands.asked as FrameAsked | undefined, options.card);
    },
    aspect: shotSize ? aspect : () => canvas.width / canvas.height,
    of: (png) => figured.get(png)?.of ?? null,
    leftOut: (png) => figured.get(png)?.leftOut ?? null,
    selected: () => hasSelection(session),
    card: (png) => figured.get(png)?.card ?? null,
    post: postImage,
  });
  // The interactions, the measures, the overlaps, the fit of the frames, their wrapping and the box (app/analysis.ts):
  // their commands, Style's Interactions section and the dashes they draw together. The partners drawn go to the target
  // too, whose count does not say them hidden, and to the menu Colour, whose scheme counts them.
  let partnersDrawn: Partners | null = null;
  const analysis = createAnalysis(commands, { session, playback, frameShown, camera, renderer, poses,
    atoms: { drawnAtoms: atoms.drawnAtoms, drawnRibbons: atoms.drawnRibbons, setPartners: (partners, redraw) => {
      atoms.setPartners(partners, redraw);
      partnersDrawn = partners;
      countPartners(partners);
      syncScheme();
    } },
    dispatch: panelCommand, ask: postInteractions, fps: () => playbackBar.fps() });
  // `view [X Y Z QX QY QZ QW D]`: the camera as a line (alone, answered), or set from one, the plane kept; not a step.
  // Set from one, its clipping extent is computed afresh from the new target: the largest distance to the drawn atoms'
  // bounds, an orbital's bounds and reach (as Zoom takes them in), the surface's vertices while one is drawn and the
  // box's corners while it is shown, so the same
  // line gives the same planes whatever framing came before, and nothing drawn is cut.
  registerViewLine(commands, { camera, reach: (target) => {
    let reach = 0;
    const scene = session.installed;
    if (scene) {
      // The atoms drawn only (a hidden one's radius is 0), a ribbon's CA padded as Zoom pads it.
      reach = boundsReach(target, drawnAtomBounds(scene.positions, atoms.zoomAtoms(scene)));
      const loaded = opening.loaded;
      if (loaded && loaded.scene === scene && loaded.orbital) {
        reach = Math.max(reach, boundsReach(target, loaded.bounds), loaded.reach);
      }
      // The molecular surface drawn, by its vertices (it reaches beyond the atoms, and may be all that is drawn).
      const mesh = surface.mesh;
      if (mesh) reach = Math.max(reach, pointsReach(target, mesh.positions));
    }
    const corners = analysis.box.corners;
    return corners ? Math.max(reach, pointsReach(target, corners)) : reach;
  } });
  // The trajectory closed (by an opening or by closing its object): its frame and its alignment are let go.
  playback.on("close", () => {
    analysis.align.stop();
    analysis.wrap.stop();
    frameShown.forget();
    analysis.box.follow(); // a cell of the objects left, if any, unfitted
  });
  // The scenes' rows say what each holds, and their button names the one shown, as its objects change.
  session.on("objects", () => sceneMenu.refresh());
  // Sessions (session/session_commands.ts): each module gives its own lines, dispatched back with the origin `session`,
  // each once the load of the one before (`started`) has ended, while their scene is installed (`opening.installs`). It is
  // their own (`replayed`), bare, what they do not say put back (`baseline`) once the scene shown has been kept.
  registerSessionCommands(commands, { session, focus,
    docking: () => poses.browser,
    scenes: () => scenes.filter((s) => s.kind !== "plan").map((s) => s.name),
    lines: {
      ...analysis.lines,
      calculation: () => [...opening.bondLines(), ...orbitalLevels.lobes.sessionLines()],
      surface: () => surface.sessionLines(),
      labels: () => labels.sessionLines(),
      view: () => viewSessionLines(camera),
      clip: () => clipSessionLines(camera.front),
    },
    // CommandOrigin (commands.ts) does not list `session`: the origin is recorded and given to the listeners as is.
    dispatch: (line, turn, scene) => dispatchLoad(line, "session" as string as CommandOrigin, undefined, scene, turn),
    openings: () => opening.installs,
    baseline: () => {
      if (Object.values(session.modifiers).some((value) => value !== null)) changeModifiers(NO_MODIFIERS);
      analysis.interactions.resetSwitches();
      orbitalLevels.lobes.reset();
      bondHost.choose(false);
    },
    save: async (name, text) => {
      const response = await api(`/api/session/${name}`, { method: "POST", body: text });
      if (!response.ok) throw new Error(`POST /api/session/${name}: ${response.status}`);
      return response.json();
    },
    read: async (name) => {
      const response = await api(`/api/session/${name}`);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`GET /api/session/${name}: ${response.status}`);
      return response.text();
    },
    list: () => listSessions() });
  // `help [NAME]`: registered last, so that it lists every command, itself included.
  registerHelpCommand(commands, helpTopics(() => actions));
  // Every command is registered: the console, the palette and the title bar's Find a command can run them now,
  // before the first scene opens.
  /** The console: lines typed, and every line run elsewhere, each answered in its log and on the strip. */
  const consoleView = mountConsole({ dispatch: (line) => commands.dispatch(line, "console"),
    onDispatch: (listener) => commands.onDispatch(listener) });
  notePoseCuts(poses, clipHost, consoleView.note); // a pose shown behind the plane set for another says so in its log
  // The title bar's menus and the command palette: Ctrl+K or Cmd+K (or the title bar's Find a command, #open-palette)
  // finds an action of the catalogue by typing. One chosen in either runs its line as the panel; one the view's state would
  // refuse (no trajectory, no selection) is greyed, and a refusal that only running it tells shows on the status line.
  const palette = mountMenus({ actions: () => actions, facts, session, consoleView, dock, dropZone,
    listSessions: () => listSessions(), dispatch: (line) => { sayRefusal(commands.dispatch(line, "panel")); } });
  /** The left panel's Objects, a row each with its menu, and + Add, dispatching the object commands (a refusal, two
   * structures with no chain alike, is said); on every frame, the panes of glass are given the colours in the buffer. */
  const showGlass = mountObjectsList({ session, dispatch: (line) => { sayRefusal(commands.dispatch(line, "panel")); },
    scenes: () => scenes.filter((s) => s.kind !== "plan"), colours: () => renderer.uploaded()?.colors ?? null,
    chooseFile: dropZone.choose, start: (line, part) => { dock.show("console"); consoleView.start(line, part); } });
  /** List an entry added at runtime, unless it is listed already: announced by the server, or the answer to a drop. */
  const listEntry = ({ name, kind }: { name: string; kind: string }) => {
    if (scenes.some((s) => s.name === name)) return;
    scenes.push({ name, kind }); // the list the menu, the opening, the handle and the commands read
    sceneMenu.list({ name, kind });
  };
  // Files dropped on the window or chosen (File > Open…, + Add): sent to the server, then added beside what is open, or
  // opened when nothing they bring can be added, by `add` and `open` lines of the panel's. They stop once another scene
  // is asked for (sceneMenu.openings) after the files were given.
  const drops = createDrops({ status, post: (files) => postDrop(files), list: listEntry, error: showError,
    objects: () => session.objects,
    // With the water of the frame shown there too, so that an `open` runs at once: it is then counted as the drop's own.
    idle: () => stage.enqueue(() => Promise.resolve()).then(() => playback.hold()).catch(() => undefined),
    openings: () => sceneMenu.openings,
    dispatch: (line, stopped) => dispatchLoad(line, "panel", stopped),
    summary: () => objectsView.summary() });
  dropZone.connect(drops);
  orbitalSelect.onchange = () => panelCommand(`orbital ${Number(orbitalSelect.value) + 1}`);
  // The isovalue field is text, read with a comma as a dot (isoFieldLine), so it shows its value with a dot whatever
  // the browser's locale. A value the iso command refuses (not a positive number, or outside 0.001 to 1) shows its
  // error on the status line, draws nothing, and the field shows the isovalue held again: later refreshes draw it.
  const applyIso = () => {
    const result = commands.dispatch(isoFieldLine(isoInput.value), "panel");
    if (result && !result.ok) {
      status.textContent = `error at ${result.position}: ${result.message}`;
      isoInput.value = String(opening.isovalue);
    }
  };
  isoInput.onchange = applyIso;
  // ArrowUp and ArrowDown step to the next multiple of 0.005 (stepIso) from the value the field reads (else the one
  // held), never below 0.005, and apply it as a change does.
  isoInput.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const typed = Number(isoFieldLine(isoInput.value).slice("iso ".length));
    const from = typed > 0 && Number.isFinite(typed) ? typed : opening.isovalue;
    isoInput.value = String(stepIso(from, e.key === "ArrowUp"));
    applyIso();
  });

  /** How the target is drawn, the looks, the thickness and the figure's modifiers, as the session has them. */
  const { syncButtons, syncScheme } = mountStylePanel({ session, part, surface, dispatch: panelCommand, inTurn,
    partners: () => partnersDrawn, drawn, look: (name) => looks[name],
    looks: Object.entries(looks).map(([k, v]) => [k, v.label, v.title] as const) });
  // The Figure tab: Save PNG dispatches the png line of its controls as the panel's (ui/figure_panel.ts).
  mountFigurePanel({ stage, session, aspect: () => canvas.width / canvas.height,
    dispatch: (line) => commands.dispatch(line, "panel") });

  // Keys: space plays or pauses, ArrowLeft and ArrowRight step, ArrowDown and ArrowUp go through the poses; ] widens
  // the selection, [ goes back to the previous one and f focuses on it: a refusal (no selection, no earlier one) shows its error on the
  // status line; g turns the selection marks off or on; Ctrl+Z undoes and Ctrl+Shift+Z or Ctrl+Y redo, a refusal
  // (nothing to undo or redo) on the status line too.
  /** Run a key's line the view's state may refuse: its error goes to the status line. */
  const refusableKey = (line: string) => sayRefusal(commands.dispatch(line, "key"));
  mountKeymap({ dispatch: (line) => runCommand(line, "key"), playback, poses, marks: () => marks,
    dispatchSelection: refusableKey, dispatchHistory: refusableKey });
  // Space on a focused title bar button presses it, as on any button, instead of playing or pausing.
  $("open-palette").addEventListener("keydown", (e) => {
    if (e.key === " ") e.stopPropagation();
  });
  // Mouse: left drag turns, right or middle drag (or shift) pans, wheel zooms; a left click (no drag) dispatches
  // `pick N` (or `pick none`), a Shift+click `pick N toggle`.
  mountMouse({ canvas, camera, session, pickAt, dispatch: panelCommand });

  syncButtons();
  $("fps").title = `GPU: ${`${adapter.info.vendor} ${adapter.info.architecture}`.trim()}`; // #gpu stays empty
  // The labels' overlay over the canvas (`#labels`, letting clicks and drags through), redrawn on every animation frame
  // where the camera, the labels or the positions changed, in ink chosen from the look's background.
  const labelOverlay = createLabelOverlay(canvas);
  // Whatever becomes of the first scene: one selected meanwhile draws through it too.
  view.start({ camera, session, playback, stage, loaded: () => opening.loaded, looks, marks: () => marks,
    capturing: () => capturing() ?? keeping(),
    showPick: () => {
      analysis.overlaps.fresh(); // found again, if need be, before they are drawn
      showPick();
      showInForce();
      showGlass();
      sequence.follow();
      orbitalLevels.show();
      labelOverlay.draw(shownLabels(), session.installed?.positions ?? null, camera, backgroundDrawn(),
        orbitalLevels.caption(), labelsAmong());
    } });
  document.addEventListener("visibilitychange", () => view.wake()); // what was ready to be drawn as the window was hidden
  /**
   * `vitrall FILE FILE...` shows its files together: the entries marked `beside` that can stand with the first scene,
   * just opened, are added one after another, then every atom drawn is framed, as `zoom` alone does, and the status
   * line says what is shown and what waits in the scenes' menu. No line is dispatched: nothing in the console's log, no
   * undo step. It stops, leaving the camera and the status alone, once joinStopped says so (another scene asked for, from
   * the menu or by a command, or the first object no longer of the first scene). An add that fails shows its error,
   * which is then the last status, and the next one goes on.
   */
  const joinFiles = async (first: string, openings: number): Promise<void> => {
    const stopped = () => joinStopped({ first, openings }, { objects: session.objects, openings: sceneMenu.openings });
    if (stopped()) return;
    await joinAll(planJoin(session.objects, scenes.filter((s) => s.beside === true)), { status, stopped,
      // Asked again in the queue: a close or an opening may run, or be asked for, before this add installs.
      add: (name) => objectsView.add(name, stopped),
      error: showError,
      // In its turn, as `zoom` is: everything is framed, whatever each add did, since nobody has chosen a view yet.
      frame: () => {
        const frame = () => { zoomDrawn(zoomHost); };
        if (!inTurn(frame)) frame();
      },
      summary: () => objectsView.summary() });
  };
  const first = scenes.find((s) => s.kind !== "plan");
  const { openings } = sceneMenu;
  try {
    if (first) await opening.open(first.name);
  } catch (e) {
    if (!(e instanceof Superseded)) { // a scene selected while the first loaded took its place
      sceneMenu.nameShown(openings);
      throw e;
    }
  } finally {
    // Whatever became of it: an empty window says so, and the files that waited are taken.
    if (!params.has("check")) notice.start();
    dropZone.ready();
  }

  if (!params.has("check")) {
    // The interactive view follows the server's events: entries added at runtime, and the lines of `vitrall cmd` and
    // `vitrall FILE -c`, which alone wait for the files to stand together.
    const together = first ? joinFiles(first.name, openings).catch(showError) : Promise.resolve();
    followServer({ list: listEntry, show: (line) => { sayRefusal(commands.dispatch(line, "remote")); },
      run: (line) => dispatchLoad(line, "remote"), together });
    return;
  }
  const check = params.get("check");
  if (!check) return;
  // `vitrall check`: use the panel as a person would, then report what happened and what it looks like. Its press of
  // the panel's buttons clears the selection through the session itself, and sets it back after.
  panelSession(session);
  await runCheck(createCheckHandle({ renderer, camera, scenes, gpuErrors, looks, session, view, playback, poses,
    opening, drops, orbitalSelect, isoInput }), check);
}
