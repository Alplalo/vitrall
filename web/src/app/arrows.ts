// Electrons' arrows as shapes on a 2D canvas, the same in any font: one drawing for the levels' image
// (app/levels_image.ts) and for the orbital's name in the view and its figures (app/orbital_label.ts). In the panel they
// are text.

/** The 2D contexts drawn on: a canvas of the page's, or the one that encodes an image. */
export type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** An arrow's shape, over its height: its head's width and height, its shaft's width, and from one arrow to the next. */
const HEAD_WIDTH = 0.46;
const HEAD_HEIGHT = 0.4;
const SHAFT_WIDTH = 0.13;
const PITCH = 0.64;
/** The middle of the capitals above the baseline, over the font's size: arrows among words are centred there. */
const CAPITALS_MIDDLE = 0.35;

/** Make these arrows (`↑↓`) the context's path, to be filled or stroked: each `height` high, centred at the height y, the
 * first one's left edge at x. */
export function arrowsPath(context: Context, arrows: string, x: number, y: number, height: number): void {
  context.beginPath();
  Array.from(arrows).forEach((arrow, k) => {
    const middle = x + (k * PITCH + HEAD_WIDTH / 2) * height, way = arrow === "↑" ? -1 : 1;
    const tip = y + way * height / 2, tail = y - way * height / 2, neck = tip - way * HEAD_HEIGHT * height;
    const head = HEAD_WIDTH * height / 2, shaft = SHAFT_WIDTH * height / 2;
    context.moveTo(middle, tip);
    context.lineTo(middle + head, neck);
    context.lineTo(middle + shaft, neck);
    context.lineTo(middle + shaft, tail);
    context.lineTo(middle - shaft, tail);
    context.lineTo(middle - shaft, neck);
    context.lineTo(middle - head, neck);
    context.closePath();
  });
}

/** How wide these arrows are, `height` high. */
export function arrowsWidth(arrows: string, height: number): number {
  return arrows ? ((arrows.length - 1) * PITCH + HEAD_WIDTH) * height : 0;
}

/** The sizes of words with arrows among them, in the context's units: the font's, as set on it, and the arrows' height. */
export interface WordSize {
  readonly font: number;
  readonly arrow: number;
}

/** Draw a text, its arrows as shapes, from x on the baseline y, in the context's font: filled, or stroked (a halo); with
 * null nothing is drawn. Returns its width. */
export function drawWords(context: Context, text: string, x: number, y: number, size: WordSize,
                          paint: "fill" | "stroke" | null): number {
  context.textAlign = "left";
  context.textBaseline = "alphabetic";
  let at = x;
  for (const run of text.match(/[↑↓]+|[^↑↓]+/g) ?? []) {
    if (/[↑↓]/.test(run)) {
      if (paint) arrowsPath(context, run, at, y - CAPITALS_MIDDLE * size.font, size.arrow);
      if (paint === "fill") context.fill();
      else if (paint === "stroke") context.stroke();
      at += arrowsWidth(run, size.arrow);
    } else {
      if (paint === "fill") context.fillText(run, at, y);
      else if (paint === "stroke") context.strokeText(run, at, y);
      at += context.measureText(run).width;
    }
  }
  return at - x;
}
