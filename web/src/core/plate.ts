// A figure's plate, as in an old scientific atlas: a fine double rule (an outer line and a thinner inner one
// a little inside it) at a margin around the figure, the molecule inside the inner rule, and under the frame a centred
// caption in the display serif, small caps. Every length is one constant fraction of the figure's height, so a plate
// looks the same at any size or dpi; the rules are snapped to whole pixels, each at least 1 px, so they are crisp.
// Pure: no DOM and no GPU here; app/figure_render.ts draws it.
import type { Look, Rgb } from "./figure.ts";
import { readableInk } from "./labels.ts";

/** The longest caption, in characters: `plate TEXT` refuses a longer one. */
export const PLATE_MAX = 120;

/** The caption the Figure tab sends when its field is empty, and the field's placeholder. */
export const PLATE_DEFAULT = "Fig. 1";

/** The plate's ink where the look has none of its own (Engraving's): a near-black warm brown, #2a221c. */
export const PLATE_INK: Rgb = [0x2a / 255, 0x22 / 255, 0x1c / 255];

/** The caption's family: the page's display serif (Fraunces, the skin's), then its fallbacks. */
export const PLATE_FONT = "\"Fraunces\", Georgia, serif";

/** The paper left around the frame, outside its outer rule (and under the caption), over the figure's height. */
export const PLATE_MARGIN = 0.04;
/** The outer rule's width over the figure's height: 2 px at 900 lines. */
export const PLATE_RULE = 0.0022;
/** The inner rule's width over the figure's height, half the outer's: 1 px at 900 lines. */
export const PLATE_FINE_RULE = 0.0011;
/** The paper between the two rules over the figure's height: the inner rule "a little inside" the outer one. */
export const PLATE_RULE_GAP = 0.005;
/** The paper between the inner rule and the molecule's image over the figure's height, so it never touches the rule. */
export const PLATE_PADDING = 0.012;
/** The caption's font size, in pixels, over the figure's height: 23 px at 900 lines. */
export const PLATE_CAPTION = 0.026;
/** The paper between the frame's bottom and the caption's line over the figure's height. */
export const PLATE_CAPTION_GAP = 0.014;
/** The caption's line height over its font size: the caption is centred in it. */
export const PLATE_LEADING = 1.5;

/** A rectangle in pixels, from its top left corner. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a plate's parts go in a figure, in whole pixels. */
export interface PlateGeometry {
  /** The paper around the frame. */
  margin: number;
  /** The outer rule's outer edge, and its width. */
  outer: Rect;
  rule: number;
  /** The inner rule's outer edge, and its width. */
  inner: Rect;
  fineRule: number;
  /** Where the molecule's image goes: inside the inner rule, past the padding. */
  figure: Rect;
  /** The caption's line, under the frame, as wide as it: the caption is centred in it. */
  caption: Rect;
  /** The caption's font size, in pixels. */
  fontPx: number;
}

/** The rectangle `d` pixels inside `r` on every side, at least 1 px wide and high. */
function inset(r: Rect, d: number): Rect {
  return { x: r.x + d, y: r.y + d, width: Math.max(r.width - 2 * d, 1), height: Math.max(r.height - 2 * d, 1) };
}

/**
 * The plate of a figure `width` × `height` pixels: each length its constant times the height, rounded to whole pixels
 * (the margin, the rules, the gap between them and the font at least 1). The outer rule is `margin` in from the top,
 * left and right; its bottom leaves room under it for the caption's gap and line, then the margin.
 */
export function plateGeometry(width: number, height: number): PlateGeometry {
  const px = (fraction: number) => Math.round(fraction * height);
  const least = (fraction: number) => Math.max(1, px(fraction));
  const margin = least(PLATE_MARGIN);
  const rule = least(PLATE_RULE);
  const fineRule = least(PLATE_FINE_RULE);
  const gap = least(PLATE_RULE_GAP);
  const fontPx = least(PLATE_CAPTION);
  const line = Math.max(1, Math.round(fontPx * PLATE_LEADING));
  const captionGap = px(PLATE_CAPTION_GAP);
  const outer: Rect = { x: margin, y: margin, width: Math.max(width - 2 * margin, 1),
    height: Math.max(height - 2 * margin - captionGap - line, 1) };
  const inner = inset(outer, rule + gap);
  const figure = inset(inner, fineRule + px(PLATE_PADDING));
  const caption: Rect = { x: outer.x, y: outer.y + outer.height + captionGap, width: outer.width, height: line };
  return { margin, outer, rule, inner, fineRule, figure, caption, fontPx };
}

/**
 * The plate's ink: the look's own (Engraving's hatching ink) where it has one, else PLATE_INK, which the looks of a
 * picture (their fog about the middle) bring lighter on a dark ground, night's, until it reads.
 */
export function plateInk(look: Pick<Look, "background" | "fog" | "hatch">): Rgb {
  if (look.hatch) return look.hatch.ink;
  return "around" in look.fog ? readableInk(PLATE_INK, look.background) : PLATE_INK;
}

/** The four bands of a rule `width` pixels wide along the inside of `edge`: top, bottom, left, right. */
export function ruleBands(edge: Rect, width: number): Rect[] {
  const side = Math.max(edge.height - 2 * width, 0);
  return [
    { x: edge.x, y: edge.y, width: edge.width, height: width },
    { x: edge.x, y: edge.y + edge.height - width, width: edge.width, height: width },
    { x: edge.x, y: edge.y + width, width, height: side },
    { x: edge.x + edge.width - width, y: edge.y + width, width, height: side },
  ];
}
