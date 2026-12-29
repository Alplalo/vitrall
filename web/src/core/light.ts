// The selection light: an ink rim and an amber band drawn outward from the selected atoms' silhouette in the view
// (never in a figure), and an outer ink rim on a light background; while some atom drawn is not selected, the
// unselected atoms dimmed (`marks dim D`). In the view it fades in after the selection changes or the marks turn on.
// Distances are in pixels at 1080 lines, scaled like the looks' `outline.width`. No DOM and no GPU here.

export const LIGHT = {
  /** The inner rim, in the look's outline ink: up to this distance from the nearest selected pixel. */
  inner: 1.25,
  /** The band, in `colour`: beyond the inner rim, up to this distance. */
  band: 4.25,
  /** The outer rim, in ink: beyond the band, up to this distance, only on a light background. */
  outer: 5.25,
  /** The band's colour, sRGB: the skins' `--sel`. */
  colour: "#F2B640",
  /** The outer rim is drawn only when the background's luminance is over this. */
  luminance: 0.5,
  /** The dimming D (0 to 1) of the unselected atoms unless `marks dim` sets another; 0 is no dimming. */
  dim: 0.5,
  /** The unselected atoms' saturation is multiplied by 1 − desaturate·D (mixed toward the pixel's luminance)… */
  desaturate: 0.6,
  /** …then mixed this times D toward the look's background. */
  toBackground: 0.3,
  /** The light (band, rims and dimming together) ramps from 0 to full over this many milliseconds, in the view. */
  fade: 120,
} as const;

/** The sRGB components (0..1) of a colour written #RRGGBB. */
export function srgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`not a colour: ${hex}`);
  return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
}
