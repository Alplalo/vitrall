// A figure's render, the figure command's export path (session/figure_commands.ts's FigureView.render), on the
// capture's copy of the camera (the view's framing): with `transparent` two captures, over the look's background and
// over black or white, the alpha from their difference (core/print.ts's unmix), so the figure laid over the look's
// background gives back the opaque one. Without it, the one capture as before.
// With a plate (`plate TEXT`, the modifiers'), the figure keeps its size: the molecule is rendered inside the plate's
// inner rule (core/plate.ts's geometry) with the same camera, so it shows the vertical extent the view shows, on the
// paper (the look's background as drawn; left out, alpha 0, with `transparent`), the double rule and the caption in
// opaque ink over it, the caption in the page's display serif, loaded before it is drawn.
import type { Camera } from "../core/camera.ts";
import { hexOf } from "../core/figure.ts";
import { PLATE_FONT, plateGeometry, plateInk, ruleBands } from "../core/plate.ts";
import { otherBackground, unmix } from "../core/print.ts";
import type { CaptureOverlay, Look, Renderer } from "../gpu/renderer.ts";
import type { FigureOptions } from "../session/figure_commands.ts";

/**
 * Render a figure on `shot` (the capture's copy of the camera) in the look, `overlay` the labels drawn over it: a PNG.
 * `plate`, when given, is the plate's caption: the figure is framed and captioned (renderPlate).
 */
export async function renderFigure(renderer: Renderer, shot: Camera, look: Look, width: number, height: number,
  samples: number, overlay: CaptureOverlay | undefined, options: FigureOptions, plate?: string): Promise<Blob> {
  if (plate !== undefined) return renderPlate(renderer, shot, look, width, height, samples, overlay, options, plate);
  if (!options.transparent) {
    return overlay ? renderer.capture(shot, look, width, height, samples, overlay)
      : renderer.capture(shot, look, width, height, samples);
  }
  const canvas = await transparentImage(renderer, shot, look, width, height, samples, overlay);
  return canvas.convertToBlob({ type: "image/png" });
}

/** The figure without its background: two captures, the alpha unmixed from them, on a 2D canvas. */
async function transparentImage(renderer: Renderer, shot: Camera, look: Look, width: number, height: number,
  samples: number, overlay: CaptureOverlay | undefined): Promise<OffscreenCanvas> {
  const other = otherBackground(look.background);
  const over = await renderer.captureImage(shot, look, width, height, samples, overlay);
  const under = await renderer.captureImage(shot, { ...look, background: other }, width, height, samples, overlay);
  const pixels = unmix(over.context.getImageData(0, 0, width, height).data,
    under.context.getImageData(0, 0, width, height).data, look.background, other);
  over.context.putImageData(new ImageData(pixels, width, height), 0, 0);
  return over.canvas;
}

/**
 * A figure width × height on its plate: the paper (none with `transparent`), the molecule (and its labels) rendered
 * in the plate's figure rectangle, the outer and inner rules as whole-pixel bands of ink, and the caption centred
 * under the frame in small caps (squeezed to the frame's width should it be wider). A PNG.
 */
async function renderPlate(renderer: Renderer, shot: Camera, look: Look, width: number, height: number,
  samples: number, overlay: CaptureOverlay | undefined, options: FigureOptions, caption: string): Promise<Blob> {
  const plate = plateGeometry(width, height);
  const { figure } = plate;
  const image = options.transparent
    ? await transparentImage(renderer, shot, look, figure.width, figure.height, samples, overlay)
    : (await renderer.captureImage(shot, look, figure.width, figure.height, samples, overlay)).canvas;
  const font = `small-caps 400 ${plate.fontPx}px ${PLATE_FONT}`;
  // The page's Fraunces, loaded before the caption is drawn; should it fail, the caption takes the fallbacks.
  await document.fonts.load(font, caption).catch(() => []);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to encode the image");
  if (!options.transparent) {
    context.fillStyle = hexOf(look.background);
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(image, figure.x, figure.y);
  context.fillStyle = hexOf(plateInk(look));
  for (const band of [...ruleBands(plate.outer, plate.rule), ...ruleBands(plate.inner, plate.fineRule)]) {
    context.fillRect(band.x, band.y, band.width, band.height);
  }
  context.font = font;
  context.textAlign = "center";
  context.textBaseline = "middle";
  const line = plate.caption;
  context.fillText(caption, line.x + line.width / 2, line.y + line.height / 2, line.width);
  return canvas.convertToBlob({ type: "image/png" });
}
