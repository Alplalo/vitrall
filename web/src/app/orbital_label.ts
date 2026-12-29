// The name of the orbital drawn, with its electrons, under the molecule (`lobes label on`): `HOMO ↑↓`, `LUMO`,
// `HOMO 1.37 e`. app/loop.ts draws it with the labels, on the view's overlay and over a figure's pixels. It is never put
// inside a lobe: all the lobes are one orbital, and its electrons are in all of them.
import type { Camera } from "../core/camera.ts";
import { type LevelOrbital, orbitalText } from "../core/levels.ts";
import type { LobeLook } from "../core/lobes.ts";
import { transformPoint, type Vec3 } from "../core/math.ts";
import { type Context, drawWords } from "./arrows.ts";
import type { Loaded } from "./content.ts";

/** The name's size over the labels'. */
export const CAPTION_SCALE = 2.2;
/** How far past the farthest atom the sphere the name goes under reaches, in Å. */
const ATOM_REACH = 1.5;
/** From the sphere to the name, and the least from the name to the picture's edges, over the name's size. */
const GAP = 0.3;
const EDGE = 0.4;

/** The name, and the sphere about the molecule and the lobes that it is put under. */
export interface Caption {
  readonly text: string;
  readonly center: Vec3;
  /** In Å. */
  readonly radius: number;
}

/** What the name is read from: the opening (app/opening.ts). */
export interface CaptionSource {
  readonly loaded: Loaded | null;
  readonly lobes: LobeLook;
  readonly orbitalFrame: number | null;
  /** False while there are no lobes, those of the orbital held being built. */
  readonly lobesDrawn?: boolean;
}

/** How the labels are written: their font's family and size, the width of their halo's stroke, and whether they are over a
 * dark background, in light ink. */
export interface CaptionInk {
  readonly family: string;
  readonly fontPx: number;
  readonly lineWidth: number;
  readonly dark: boolean;
}

/** Set a context to write in this ink: light with a dark halo over a dark background, dark with a light one over another. */
export function setInk(context: Context, { family, fontPx, lineWidth, dark }: CaptionInk): void {
  context.font = `${fontPx}px ${family}`;
  context.lineJoin = "round";
  context.lineWidth = lineWidth;
  context.strokeStyle = dark ? "rgba(0, 0, 0, 0.85)" : "rgba(255, 255, 255, 0.9)";
  context.fillStyle = dark ? "#f2f2f2" : "#1b1b1b"; // a label's own colour, where it has one, is set after
}

/** The sphere about the middle of the box of the atoms' positions that reaches 1.5 Å past the farthest atom, and as far as
 * the box `bounds`, the lobes', along each axis. */
export function captionSphere(positions: ArrayLike<number>, bounds: readonly [Vec3, Vec3]): Pick<Caption, "center" | "radius"> {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], positions[i]);
    hi[i % 3] = Math.max(hi[i % 3], positions[i]);
  }
  const center = lo.map((v, k) => (v + hi[k]) / 2) as Vec3;
  let farthest = 0;
  for (let i = 0; i < positions.length; i += 3) {
    farthest = Math.max(farthest, Math.hypot(...center.map((c, k) => positions[i + k] - c)));
  }
  return { center, radius: Math.max(farthest + ATOM_REACH,
    ...center.map((c, k) => Math.max(c - bounds[0][k], bounds[1][k] - c))) };
}

/** What gives the name to be drawn now, the same object while nothing of it changes: of the orbital whose lobes are drawn,
 * not of one chosen and still to be. Null while it is off, on a scene without an orbital, while another frame of an
 * optimization than the orbitals' own is shown, and until the lobes being built are drawn. */
export function orbitalCaption(opening: CaptionSource): () => Caption | null {
  let last: { orbital: LevelOrbital; bounds: Loaded["bounds"]; caption: Caption } | null = null;
  return () => {
    const { loaded } = opening;
    if (!loaded?.orbital || !opening.lobes.label || opening.orbitalFrame !== null) return null;
    if (opening.lobesDrawn === false) return null;
    const { bounds } = loaded, orbital = loaded.orbital.data.orbitals[loaded.orbital.current];
    if (last?.orbital !== orbital || last.bounds !== bounds) { // each drawing of lobes gives new bounds
      last = { orbital, bounds, caption: { text: orbitalText(orbital), ...captionSphere(loaded.scene.positions, bounds) } };
    }
    return last.caption;
  };
}

/** Where a name `wide` pixels wide and `high` high goes in a picture of width × height: its top left corner. It is centred
 * under the sphere as the camera sees it, and never past the picture's edges. */
export function captionPlace({ center, radius }: Caption, camera: Camera, width: number, height: number, wide: number,
                             high: number): [number, number] {
  const [x, y, z] = transformPoint(camera.view(), center);
  const depth = -z, tan = Math.tan(camera.fovY / 2), away = Math.hypot(y, depth);
  // The lowest line of sight that touches the sphere, as an angle; none in front of an eye inside the sphere or past it.
  const lowest = depth > 0 && away > radius ? Math.atan2(y, depth) - Math.asin(radius / away) : -Math.PI / 2;
  const under = lowest > -Math.PI / 2 ? (1 - Math.tan(lowest) / tan) / 2 * height : Infinity;
  const middle = depth > 0 ? (x / (depth * tan * width / height) + 1) / 2 * width : width / 2;
  const within = (at: number, most: number) => Math.max(EDGE * high, Math.min(at, most - EDGE * high));
  return [within(middle - wide / 2, width - wide), within(under + GAP * high, height - high)];
}

/** Draw the name on a picture of width × height, in the labels' ink and font, CAPTION_SCALE times their size; smaller where
 * the picture has no room for it. */
export function drawCaption(context: Context, caption: Caption, camera: Camera, width: number, height: number, ink: CaptionInk): void {
  /** The context set to write the name `scale` times the labels' size, and its size then. */
  const at = (scale: number) => {
    const fontPx = ink.fontPx * scale;
    setInk(context, { ...ink, fontPx, lineWidth: ink.lineWidth * scale });
    return { font: fontPx, arrow: fontPx };
  };
  let size = at(CAPTION_SCALE), wide = drawWords(context, caption.text, 0, 0, size, null);
  const fit = Math.min(width / (wide + 2 * EDGE * size.font), height / ((1 + 2 * EDGE) * size.font));
  if (fit < 1) {
    size = at(CAPTION_SCALE * fit);
    wide = drawWords(context, caption.text, 0, 0, size, null);
  }
  const [x, y] = captionPlace(caption, camera, width, height, wide, size.font);
  const baseline = y + 0.85 * size.font; // the arrows, as high as the font's size, fill the box: they are centred in it
  drawWords(context, caption.text, x, baseline, size, "stroke");
  drawWords(context, caption.text, x, baseline, size, "fill");
}
