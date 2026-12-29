// The canvas: its WebGPU context, the render targets following its size, and the render loop with its frame-rate line,
// and the residue labels drawn over the view and into figures (png's: the one export path, from the console and the
// Figure tab's Save PNG alike), with the name of the orbital (app/orbital_label.ts). Only types of the renderer are
// imported here: main.ts loads it once the browser has WebGPU.
import { Camera } from "../core/camera.ts";
import type { Context } from "./arrows.ts";
import type { Loaded } from "./content.ts";
import { darkBackground, figureFontPx, isNumber, type Label, LABEL_FONT_PX, layoutLabelLists, layoutSaid, NUMBER_SCALE,
  type PlacedLabel, type Projection, readableInk, type UnplacedLabels, unplacedLabels, viewProjection } from "../core/labels.ts";
import { glassOf, sticksOf } from "../core/coordination.ts";
import { applyModifiers, hexOf } from "../core/figure.ts";
import type { InteractionSegment } from "../core/interaction_lines.ts";
import { LIGHT } from "../core/light.ts";
import type { Scene } from "../core/scene.ts";
import type { CaptureOverlay, Look, LOOKS as Looks, Renderer } from "../gpu/renderer.ts";
import type { Playback } from "../session/playback.ts";
import type { Session } from "../session/session.ts";
import type { Stage } from "../session/stage.ts";
import { $ } from "../ui/dom.ts";
import { type Caption, type CaptionInk, drawCaption, setInk } from "./orbital_label.ts";

/**
 * The look drawn, on screen and in figures: the session's look with its modifiers over it (applyModifiers, the studio
 * look's outline and occlusion for one that has none).
 */
export function lookDrawn(looks: typeof Looks, session: Session): Look {
  return applyModifiers(looks[session.look], session.modifiers, looks.studio);
}

/** The samples a still view accumulates before it is refined. */
const REFINE_FRAMES = 64;

type Targets = ReturnType<Renderer["targets"]>;

/**
 * Whether the view drawn on these targets is refined: its samples accumulated, or, under a look without occlusion
 * (Swift: nothing to accumulate), its first frame drawn.
 */
function refined(targets: Targets): boolean {
  return targets.samples >= REFINE_FRAMES || (!targets.refines && targets.samples > 0);
}

/** What the render loop needs of the view. */
export interface LoopHost {
  readonly camera: Camera;
  /** The look drawn: the session's. */
  readonly session: Session;
  /** The trajectory's playback: a frame staged is shown before each draw. */
  readonly playback: Playback;
  /** A scene installed and ready is presented once drawn. */
  readonly stage: Stage;
  /** What the latest opening loaded, or null: nothing is drawn before the first. */
  loaded(): Loaded | null;
  readonly looks: typeof Looks;
  /** Show the pick as it is now: called on every animation frame. */
  showPick(): void;
  /** Whether the selection marks are on: the view draws the selection light only then. */
  marks(): boolean;
  /** The figure or the export being taken, if any (none when not given): a frame sought waits for it. */
  capturing?(): Promise<unknown> | null;
}

export interface CanvasView {
  readonly canvas: HTMLCanvasElement;
  readonly context: GPUCanvasContext;
  /** The render targets, as large as the canvas's pixels. */
  readonly targets: Targets;
  /** Follow the canvas's size on screen: its pixel size and the render targets. */
  resize(): void;
  /** The aspect ratio of the canvas, as shown, or of the picture it is for. */
  aspect(): number;
  /** The render targets' width over their height. */
  targetAspect(): number;
  /** Start the render loop: on every animation frame, draw what changed until refined. */
  start(host: LoopHost): void;
  /** A scene installed, a pose or a frame sought may be ready to be drawn, or the window was just hidden: in a window that
   * is hidden, where no animation frame comes, it is drawn now, once; what is not asked for (a refinement, the next frame
   * of playing) is not. Nothing in a window that is seen, whose loop draws it, nor before start(). */
  wake(): void;
}

/** Run it in a task of its own, at once: a hidden window slows its timers down, and not its messages. */
function soon(run: () => void): void {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    run();
  };
  port2.postMessage(null);
}

/** A picture's size, in pixels. */
export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

/** The size that the page of `vitrall shot` is asked for, `?shot=WIDTHxHEIGHT`; null in any other. */
export function pictureSize(params: URLSearchParams): PictureSize | null {
  const sides = /^(\d+)x(\d+)$/.exec(params.get("shot") ?? "");
  return sides ? { width: Number(sides[1]), height: Number(sides[2]) } : null;
}

/** The longest side (CSS pixels) of a canvas that has a picture's proportions, which nobody looks at. */
const PICTURE_SIDE = 1000;

/** Configure the canvas's WebGPU context, create its render targets and keep them at its size: that of its place in the page,
 * or, for a `picture`, one of its proportions, whatever the window's, by which all is framed. */
export function createCanvasView(renderer: Renderer, canvas: HTMLCanvasElement, picture: PictureSize | null = null): CanvasView {
  if (picture) {
    const scale = Math.min(1, PICTURE_SIDE / Math.max(picture.width, picture.height));
    Object.assign(canvas.style, { right: "auto", bottom: "auto", width: `${picture.width * scale}px`,
      height: `${picture.height * scale}px` });
  }
  const context = canvas.getContext("webgpu");
  if (!context) throw new Error("no WebGPU canvas context");
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device: renderer.device, format, alphaMode: "opaque" });
  let targets = renderer.targets(1, 1, format);
  let lastFrame = performance.now();
  let frameMs = 0;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    // The canvas's own pixel size and the render targets must both follow its size on screen.
    if (w !== canvas.width || h !== canvas.height || w !== targets.width || h !== targets.height) {
      canvas.width = w;
      canvas.height = h;
      renderer.destroyTargets(targets);
      targets = renderer.targets(w, h, format);
    }
  };
  resize();
  new ResizeObserver(resize).observe(canvas);

  let wake = (): void => undefined;
  const start = ({ camera, session, playback, stage, loaded, looks, showPick, marks, capturing }: LoopHost) => {
    /** The marks and the selection marked as last drawn: a change is drawn even once refined, the occlusion kept. */
    let drawnLight = "";
    /**
     * The selection light fades in over LIGHT.fade ms from when the selection or the marks last changed (`fadeKey`)
     * with the light turning on: a change that leaves it off (the selection cleared, the marks turned off) starts no
     * fade. The strength last drawn below 1 with the marks on, the loop keeps drawing until it is full. Off, it is gone
     * at once.
     */
    let fadeKey = "";
    let fadeStart = 0;
    let drawnStrength = 1;
    /** Draw what changed; `unseen`, in a hidden window, only what was asked for. */
    const draw = (unseen: boolean) => {
      resize();
      // The frame staged bumps camera.version, so it is drawn below.
      const frame = unseen && !playback.awaited ? null : playback.takeStaged();
      showPick(); // the tag follows the camera and the frame shown
      const on = marks();
      const light = `${on} ${renderer.selections}`;
      const time = performance.now();
      const fade = `${on} ${renderer.selectionChanges}`; // the same selection marked again does not fade in again
      if (fade !== fadeKey) {
        fadeKey = fade;
        // The light is on with the marks and a selection of at least one atom on the installed scene (the one the
        // atoms mark): a selection matching none lights nothing, and starts no fade.
        const selection = session.selection;
        if (on && selection !== null && selection.scene === session.installed && selection.atoms > 0) fadeStart = time;
      }
      const strength = Math.min(Math.max((time - fadeStart) / LIGHT.fade, 0), 1);
      const lightDrawn = `${light} ${renderer.dim}`; // a new dimming is drawn too, without fading in again
      if (loaded() && (camera.version !== targets.cameraVersion || (!unseen && (!refined(targets) ||
        lightDrawn !== drawnLight || (on && drawnStrength < 1))))) {
        drawnLight = lightDrawn;
        drawnStrength = strength;
        renderer.render(targets, camera, lookDrawn(looks, session), context.getCurrentTexture().createView(), on,
          strength);
        stage.present(); // a scene installed and ready is on the canvas now: it is what an export captures and names
        frame?.drawn(); // counted if playing
        const now = performance.now();
        frameMs = frameMs * 0.9 + (now - lastFrame) * 0.1;
        lastFrame = now;
        $("fps").textContent = refined(targets) ? "refined" : `${(1000 / frameMs).toFixed(0)} fps · ${targets.samples} samples`;
      } else {
        lastFrame = performance.now();
      }
    };
    const loop = () => {
      draw(false);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);

    // Hidden (minimized, or covered by another window), the browser keeps the loop's next call until the window is seen
    // again: the loop then goes on by itself, the only one.
    const hidden = () => document.hidden;
    let woken = false;
    wake = () => {
      if (!hidden() || woken) return;
      woken = true;
      // In a task of its own: what waited for the frame shown is run first, on it (Playback.hold).
      soon(() => {
        woken = false;
        if (!hidden() || !(stage.incoming?.ready || playback.awaited)) return;
        draw(true);
        if (playback.awaited) capturing?.()?.then(wake, wake); // the frame waits for a figure: drawn once that is taken
      });
    };
  };

  return {
    canvas,
    context,
    get targets() { return targets; },
    resize,
    // The picture's own: a side of a few pixels is rounded on the page.
    aspect: () => (picture ? picture.width / picture.height : canvas.clientWidth / Math.max(canvas.clientHeight, 1)),
    targetAspect: () => targets.width / targets.height,
    start,
    wake: () => wake(),
  };
}

/** The labels' font family: the skin's --font-ui as `element` inherits it, else sans-serif. */
export function labelFamily(element: Element): string {
  return getComputedStyle(element).getPropertyValue("--font-ui").trim() || "sans-serif";
}

/** What the labels are placed among, coloured and sized by: the scene installed, as drawn now. */
export interface LabelScene {
  readonly scene: Scene;
  /** Its atoms as drawn, four floats each, the fourth the radius (0 hidden): another array when any changes. */
  readonly radii: Float32Array;
  /** Their colours, packed RGBA; null while those uploaded are not the scene's. */
  readonly colors: Uint32Array | null;
  /** The labels' size: `label size N`, or LABEL_FONT_PX. */
  readonly size: number;
  /** The rows of dots drawn, with a number or without: another list when any changes. */
  readonly dots: readonly InteractionSegment[];
}

/** The scene the labels are drawn over now, or null with none. */
export function labelScene(session: Pick<Session, "installed" | "modifiers">, drawnAtoms: (scene: Scene) => Float32Array,
                           renderer: Pick<Renderer, "uploaded">, dots: readonly InteractionSegment[]): LabelScene | null {
  const scene = session.installed;
  if (!scene) return null;
  const colors = renderer.uploaded()?.colors;
  return { scene, radii: drawnAtoms(scene), colors: colors?.length === scene.header.atoms ? colors : null,
    size: session.modifiers.labels ?? LABEL_FONT_PX, dots };
}

/** The numbers' greys, on a light background and on a dark one. */
const NUMBER_INK = "#5b616c", NUMBER_INK_DARK = "#c8ccd4";

/** The atom each residue's name has the colour of, by the radii drawn: its first carbon drawn, else its first atom drawn, else
 * none, -1. */
const NAMERS = new WeakMap<Float32Array, Int32Array>();
function namers({ scene: { header, residueIndex, elements }, radii }: LabelScene): Int32Array {
  let found = NAMERS.get(radii);
  if (!found) {
    found = new Int32Array(header.residues).fill(-1);
    for (let i = 0; i < residueIndex.length; i++) {
      const r = residueIndex[i], had = found[r];
      if (radii[i * 4 + 3] > 0 && (had < 0 || (elements[i] === 6 && elements[had] !== 6))) found[r] = i;
    }
    NAMERS.set(radii, found);
  }
  return found;
}

/** A name's ink: its residue's colour (that of its anchor where no atom of it is drawn), brought to where it reads on the
 * background. */
function nameInk(now: LabelScene, colors: Uint32Array, anchor: number, background: readonly [number, number, number]): string {
  const from = namers(now)[now.scene.residueIndex[anchor]], packed = colors[from >= 0 ? from : anchor];
  return hexOf(readableInk([(packed & 255) / 255, ((packed >> 8) & 255) / 255, ((packed >> 16) & 255) / 255], background));
}

/** Lay out the lists of labels and draw them, in the ink; over a scene (`now`), as a picture of it says them (layoutSaid),
 * placed among what is drawn, the names in their residues' colours and the numbers smaller, in grey. `kept` is their places
 * in the frame before, on screen. Returns those placed, the residues' as said, and whether they say their chains. */
function drawLabels(context: Context, lists: readonly (readonly Label[])[], positions: Float32Array, camera: Camera,
                    width: number, height: number, ink: CaptionInk, background: readonly [number, number, number],
                    now: LabelScene | null, kept?: Map<string, number>):
  { placed: readonly PlacedLabel[]; names: readonly Label[]; chains: boolean; project: Projection } {
  const project = viewProjection(camera.view(), camera.fovY, width, height);
  // Anchors outside the camera's clipping planes (the front plane's cut among them) are not labelled.
  const clip = camera.clip();
  const lines = height / (2 * Math.tan(camera.fovY / 2));
  const said = now ? layoutSaid(lists, now.scene, positions, project, width, height, ink.fontPx, clip, { radii: now.radii,
    sticks: sticksOf(now.scene), glass: glassOf(now.scene), residues: now.scene.residueIndex, lines: now.dots,
    perAngstrom: (depth) => lines / depth, cut: camera.front !== null, kept })
    : { lists, chains: false, placed: layoutLabelLists(lists, positions, project, width, height, ink.fontPx, clip) };
  const { placed } = said;
  setInk(context, ink);
  context.textAlign = "left";
  context.textBaseline = "middle";
  for (const p of placed) {
    const { anchor, text } = p.label, number = now !== null && isNumber(p.label), scale = number ? NUMBER_SCALE : 1;
    if (now) {
      context.font = number ? `${ink.fontPx * scale}px ${ink.family}` : `600 ${ink.fontPx}px ${ink.family}`;
      context.lineWidth = ink.lineWidth * scale;
      if (number) context.fillStyle = ink.dark ? NUMBER_INK_DARK : NUMBER_INK;
      else if (now.colors && typeof anchor === "number") context.fillStyle = nameInk(now, now.colors, anchor, background);
    }
    // The text starts inside the box's padding, centred in its height.
    const x = p.x + (p.height - ink.fontPx * scale) / 2, y = p.y + p.height / 2;
    context.strokeText(text, x, y);
    context.fillText(text, x, y);
  }
  return { placed, names: said.lists[0], chains: said.chains, project };
}

/** A copy of the camera as it is now: a figure renders it, so turning the view meanwhile changes nothing of it. */
export function cameraCopy(camera: Camera): Camera {
  const shot = new Camera();
  shot.target = [...camera.target];
  shot.distance = camera.distance;
  shot.rotation = [...camera.rotation];
  shot.fovY = camera.fovY;
  shot.extent = camera.extent;
  shot.front = camera.front;
  return shot;
}

/**
 * The labels drawn into a figure, over its pixels, as on screen but for the figure: laid out by layoutLabels at the
 * figure's own width and height, through its own camera (`camera`, the copy the capture renders) and clipping planes,
 * the font scaled to its height (figureFontPx: 13 px at 900 lines, or `label size`'s, never below 10) and the halo with
 * it, the ink from the figure look's background, the family `element`'s --font-ui. The lists (the residue labels, the
 * interactions' distances, the measures' values) are laid out together (layoutLabelLists), among what is drawn of the
 * scene `now` and in its colours. `caption`, the orbital's name, is drawn with them (drawCaption), whatever their size.
 * Undefined (nothing drawn: the figure as before) when there is no name, and no labels or no positions. `lacks`, when
 * given, is told the labels of the first list (the residues') that found no place, as they are laid out.
 */
export function figureLabelOverlay(lists: readonly (readonly Label[])[], positions: Float32Array | null,
                                   camera: Camera, background: readonly [number, number, number],
                                   element: Element, caption: Caption | null,
                                   lacks?: (unplaced: UnplacedLabels) => void, now: LabelScene | null = null): CaptureOverlay | undefined {
  const labelled = positions !== null && lists.some((labels) => labels.length > 0);
  if (!labelled && !caption) return undefined;
  const family = labelFamily(element);
  const dark = darkBackground(background);
  return (context, width, height) => {
    const inkOf = (fontPx: number): CaptionInk => ({ family, fontPx, lineWidth: 3 * fontPx / LABEL_FONT_PX, dark });
    if (labelled) {
      const { placed, names, chains, project } = drawLabels(context, lists, positions, camera, width, height,
        inkOf(figureFontPx(height, now?.size)), background, now);
      lacks?.({ ...unplacedLabels(names, placed, positions, project, width, height, camera.clip()), chains });
    }
    if (caption) drawCaption(context, caption, camera, width, height, inkOf(figureFontPx(height)));
  };
}

/** The labels' overlay: draws the residue labels over the view's canvas. */
export interface LabelOverlay {
  /**
   * Draw these lists of labels (the residue labels, the interactions' distances, the measures' values), laid out
   * together, at these positions (the installed scene's, as shown) for the camera, in ink chosen from the look's background (sRGB, 0..1):
   * redrawn only when the camera, a list (by identity), the positions, the canvas's box, the background or the font
   * changed, or `caption`, the orbital's name (null for none; by identity too), or what is drawn of the scene, its colours
   * or the labels' size (`now`), that they are placed among and drawn by. Called on every animation frame.
   */
  draw(lists: readonly (readonly Label[])[], positions: Float32Array | null, camera: Camera,
       background: readonly [number, number, number], caption: Caption | null, now?: LabelScene | null): void;
}

/**
 * Create the labels' overlay: a 2D canvas `#labels` just after the view's canvas, over its own box (placed and sized by
 * this code, following it), with pointer-events none, so clicks and drags reach the view. The text is the UI's
 * sans-serif (the skin's --font-ui) at LABEL_FONT_PX CSS pixels, or `label size`'s; dark with a light halo on a light
 * background, light with a dark halo on a dark one. While the view turns, each keeps its place until another is clearly
 * better. Labels show only where `label` made them: never on hover.
 */
export function createLabelOverlay(canvas: HTMLCanvasElement): LabelOverlay {
  const overlay = document.createElement("canvas");
  overlay.id = "labels";
  overlay.setAttribute("aria-hidden", "true");
  const style = overlay.style;
  style.position = "absolute";
  style.pointerEvents = "none";
  style.right = "auto";
  style.bottom = "auto";
  style.margin = "0";
  style.padding = "0";
  style.border = "0";
  canvas.after(overlay);
  const context = overlay.getContext("2d");
  let box = "";
  let drawnLists: readonly (readonly Label[])[] = [];
  let drawnPositions: Float32Array | null = null;
  let drawnCaption: Caption | null = null;
  let drawnVersion = -1;
  let drawnKey = "";
  let shown = false;
  let drawnNow: LabelScene | null = null;
  /** The places the labels had when drawn last. */
  const kept = new Map<string, number>();
  const sameScene = (now: LabelScene | null) => now?.scene === drawnNow?.scene && now?.radii === drawnNow?.radii
    && now?.colors === drawnNow?.colors && now?.size === drawnNow?.size && now?.dots === drawnNow?.dots;
  /** Whether the lists are those drawn last, list by list (by identity). */
  const sameLists = (lists: readonly (readonly Label[])[]) =>
    lists.length === drawnLists.length && lists.every((labels, k) => labels === drawnLists[k]);
  return {
    draw: (lists, positions, camera, background, caption, now = null) => {
      const labelled = positions !== null && lists.some((labels) => labels.length > 0);
      // Over the canvas's own box (inside its border), in its offset parent, as it is now.
      const left = canvas.offsetLeft + canvas.clientLeft, top = canvas.offsetTop + canvas.clientTop;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      const place = `${left} ${top} ${width} ${height}`;
      if (place !== box) {
        box = place;
        style.left = `${left}px`;
        style.top = `${top}px`;
        style.width = `${width}px`;
        style.height = `${height}px`;
      }
      if (!context) return;
      if (!labelled && !caption && !shown) return; // nothing drawn, nothing to draw
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
      const family = labelFamily(overlay);
      const dark = darkBackground(background);
      const key = `${w} ${h} ${dpr} ${family} ${background.join(" ")}`;
      if (sameLists(lists) && positions === drawnPositions && camera.version === drawnVersion &&
        key === drawnKey && caption === drawnCaption && sameScene(now)) return;
      if (now?.scene !== drawnNow?.scene) kept.clear(); // another scene's labels start afresh
      drawnNow = now;
      drawnLists = [...lists];
      drawnPositions = positions;
      drawnCaption = caption;
      drawnVersion = camera.version;
      drawnKey = key;
      if (overlay.width !== w || overlay.height !== h) {
        overlay.width = w;
        overlay.height = h;
      }
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, w, h);
      shown = caption !== null;
      const inkOf = (size: number): CaptionInk => ({ family, fontPx: size * dpr, lineWidth: 3 * dpr * size / LABEL_FONT_PX, dark });
      if (labelled) {
        const { placed } = drawLabels(context, lists, positions, camera, w, h, inkOf(now?.size ?? LABEL_FONT_PX), background, now, kept);
        shown ||= placed.length > 0;
      }
      if (caption) drawCaption(context, caption, camera, w, h, inkOf(LABEL_FONT_PX));
    },
  };
}
