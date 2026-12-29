// The levels of the Orbital section as an image (`levels png NAME`): the same diagram, the count of the electrons above it,
// dark ink on white, 3 pixels for each of the panel's; two spins side by side, each level's arrows over its line, the
// level shown on the panel's amber, and the energies' unit once, at the foot.
import { apart, type Column, countText, type Electrons, energyText } from "../core/levels.ts";
import { type Context, drawWords } from "./arrows.ts";

/** Pixels of the image for each of the panel's, in which every length below is. */
const SCALE = 3;
const MARGIN = 16;
const FONT = 13;
/** The arrows' height, on a level and in a line of words. */
const ARROW = 17;
const WORD_ARROW = 10;
/** The height of a line of words, of a level, and of the gap between the empty levels and the filled. */
const LINE = 20;
const ROW = 28;
const GAP = 12;
/** A level's line: its length, its thickness, and what parts it from the name and the energy. */
const LEVEL = 96;
const STROKE = 1;
const BESIDE = 14;
/** Between two columns, how far a level's mark goes past its words, and the least width of the image. */
const BETWEEN = 40;
const MARK = 8;
const LEAST = 240;

const PAPER = "#ffffff";
const INK = "#1b1b1b";
const SHOWN = "#f2b640";

/** Draw the levels with the count of the electrons, the one at `current` of the menu marked, in this font family: a PNG. */
export function levelsImage(columns: readonly Column[], electrons: Electrons, current: number, family: string): Promise<Blob> {
  const canvas = new OffscreenCanvas(1, 1);
  const context: Context | null = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to encode the image");
  const write = (text: string, x: number, y: number, arrow = WORD_ARROW, paint: "fill" | null = "fill") =>
    drawWords(context, text, x, y, { font: FONT, arrow }, paint);
  const font = `${FONT}px ${family}`;
  context.font = font;
  const wide = (text: string) => write(text, 0, 0, WORD_ARROW, null);
  const levels = columns.flatMap((column) => column.levels);
  const names = Math.max(0, ...levels.map(({ name }) => wide(name)));
  const energies = Math.max(0, ...levels.map(({ energy }) => wide(energyText(energy))));
  const across = names + BESIDE + LEVEL + BESIDE + energies;
  const all = columns.length * across + Math.max(0, columns.length - 1) * BETWEEN;
  const count = countText(electrons), unit = "energies in Eh";
  const heads = columns.some(({ head }) => head) ? LINE : 0;
  const tall = Math.max(0, ...columns.map((column) =>
    column.levels.reduce((sum, _, k) => sum + ROW + (apart(column.levels, k) ? GAP : 0), 0)));
  const width = Math.max(LEAST, all + 2 * MARGIN, wide(count) + 2 * MARGIN);
  const top = MARGIN + LINE + 8 + heads, height = top + tall + 8 + LINE + MARGIN;

  canvas.width = Math.ceil(width * SCALE);
  canvas.height = Math.ceil(height * SCALE);
  context.fillStyle = PAPER;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(SCALE, SCALE);
  context.font = font; // a canvas given a size forgets it
  context.fillStyle = INK;
  const left = (width - all) / 2, baseline = 14; // of a line of words, from its top
  // Over the levels' left edge, or as far before it as a count wider than them needs to end within the margin.
  write(count, Math.min(left, width - MARGIN - wide(count)), MARGIN + baseline);
  columns.forEach(({ head, levels: own }, c) => {
    const x = left + c * (across + BETWEEN), line = x + names + BESIDE;
    write(head, x, top - LINE + baseline);
    let y = top;
    own.forEach(({ name, index, held, energy }, k) => {
      if (apart(own, k)) y += GAP;
      if (index === current) {
        context.fillStyle = SHOWN;
        context.fillRect(x - MARK, y, across + 2 * MARK, ROW);
        context.fillStyle = INK;
        context.fillRect(x - MARK, y, 3, ROW);
      }
      const on = y + 18, said = energyText(energy);
      write(name, x, on);
      write(held, line + (LEVEL - write(held, 0, 0, ARROW, null)) / 2, on, ARROW);
      context.fillRect(line, y + 24, LEVEL, STROKE);
      write(said, x + across - wide(said), on);
      y += ROW;
    });
  });
  write(unit, left, top + tall + 8 + baseline);
  return canvas.convertToBlob({ type: "image/png" });
}
