// The looks (LOOKS, which gpu/renderer.ts draws and re-exports), and the figure's modifiers over them: the background,
// the outline and the shadows (the occlusion), each the look's own while null. applyModifiers gives the look drawn,
// on screen and in figures; pure, no DOM and no GPU here (the looks applyModifiers takes are given, never LOOKS read).

/** An sRGB colour, each channel 0..1. */
export type Rgb = [number, number, number];

/** What the modifiers read and change of a look: the renderer's Look has them. */
export interface ModifiableLook {
  background: Rgb;
  ao: { radius: number; intensity: number; bias: number };
  outline: { width: number; strength: number; step: number };
}

/**
 * How what is drawn fades into the background, up to `amount` of it: by its depth, from `start` to `end` of the clipping
 * range; or, with `around`, the ribbon and the surface alone, by their distance to the camera's target, from and to so
 * many halves of the picture's height there. A ribbon's glass then keeps its form (gpu/shaders/translucent.wgsl).
 */
export type Fog = { start: number; end: number; amount: number } | { around: [number, number]; amount: number };

/** A look the renderer draws: the modifiers' part, outline width in pixels at 1080 lines, ao radius and bias in Å. */
export interface Look extends ModifiableLook {
  label: string;
  /** The look button's title, when it has one. */
  title?: string;
  fog: Fog;
  shade: { ambient: number; diffuse: number; specular: number; shininess: number };
  flatness: number;
  saturation: number;
  exposure: number;
  /**
   * False: the last pass (edge smoothing, gpu/shaders/smooth.wgsl) is left out of the view; absent, it is drawn. A
   * figure is smoothed whatever this says (`smoothing`).
   */
  smooth?: boolean;
  /**
   * The engraving's hatching (Engraving's only): the composite draws ink lines whose density follows the light over
   * the paper washed by the colours. Absent, no hatching: the composite takes the path it takes without it.
   */
  hatch?: Hatch;
}

/**
 * The hatching of an engraving, every constant of it (gpu/shaders/composite.wgsl's `engrave` reads them, through
 * `hatchUniform`). The tone is the lit luminance of a white surface under the look's shading and occlusion (and the
 * modifiers: shadows off, no occlusion), 0 dark to about 1 lit; the colours go to the wash, the tone to the lines.
 */
export interface Hatch {
  /**
   * The lines' spacing, centre to centre, in pixels at 1080 lines: scaled with the frame's height (`hatchSpacing`), as
   * the outline's width is, so a figure at any size or dpi looks as the view does.
   */
  spacing: number;
  /** The three families' angles, in degrees from the screen's horizontal: fixed on the screen, whatever the turn. */
  angles: [number, number, number];
  /**
   * How far each family's lines are shifted across, as a fraction of the spacing: a family at another's angle shifted
   * by half lies between its lines, doubling the density (Engraving's third, in the darkest).
   */
  offsets: [number, number, number];
  /**
   * The tone under which each family appears: the first family under the first, the second (crossing it) under the
   * second, the third in the darkest under the third.
   */
  thresholds: [number, number, number];
  /**
   * How far under its threshold the tone falls for a family's lines to reach their full width: they grow linearly from
   * nothing over it, so the tone has no bands.
   */
  ramp: number;
  /** A line's full width, as a fraction of the spacing. */
  width: number;
  /** The ink, sRGB: a near-black warm colour. */
  ink: Rgb;
  /**
   * The paper the wash is laid on, sRGB: the look's background, kept under the wash when the background modifier
   * changes the background (and in a transparent figure, where only the background is left out).
   */
  paper: Rgb;
  /** The wash: how far the paper is mixed toward the colour (lightened), 0 the bare paper, 1 the colour. */
  wash: number;
  /** How far the colour is lightened toward white before it is laid on the paper. */
  lighten: number;
}

/** Engraving's paper, sRGB: a warm off-white (#f5f0e4). */
const PAPER: Rgb = [0xf5 / 255, 0xf0 / 255, 0xe4 / 255];

/** Engraving's ink, sRGB: a near-black warm brown (#2b2119). */
const INK: Rgb = [0x2b / 255, 0x21 / 255, 0x19 / 255];

/**
 * The looks, in the order of their buttons. Swift is the light one, for moving freely on a modest computer: with no
 * occlusion and no outline, the renderer leaves their passes out (no occlusion pass, no accumulation of refined frames,
 * no outline sampling: gpu/renderer.ts's `render`), and the view's edge smoothing too (kept only if it costs under a
 * tenth of a Swift frame: tools/plans/swift.json times it on and off; measured 6% on the membrane but 42% on trypsin).
 * Only the view is light: a figure under Swift is smoothed (`smoothing`) and takes the samples it is asked for
 * wherever more than one improves it (`figureSamples`). Clear, warm and night are for the picture of a page: the ribbon
 * and the surface fade about its middle, and the atoms do not.
 */
export const LOOKS: Record<string, Look> = {
  studio: {
    label: "Studio", background: [1, 1, 1], ao: { radius: 6, intensity: 1.7, bias: 0.25 },
    outline: { width: 1.2, strength: 0.75, step: 0.012 }, fog: { start: 0.55, end: 1.0, amount: 0.3 },
    shade: { ambient: 0.5, diffuse: 0.7, specular: 0.18, shininess: 48 }, flatness: 0.1, saturation: 1.0, exposure: 1.0,
  },
  illustration: {
    label: "Illustration", background: [1, 1, 1], ao: { radius: 8, intensity: 1.1, bias: 0.35 },
    outline: { width: 2.2, strength: 1.0, step: 0.006 }, fog: { start: 0.6, end: 1.0, amount: 0.2 },
    shade: { ambient: 0.6, diffuse: 0.6, specular: 0.0, shininess: 16 }, flatness: 0.9, saturation: 0.9, exposure: 1.0,
  },
  swift: {
    label: "Swift",
    title: "Swift: plain light, no shadows or outlines; light on the GPU, to move freely on a modest computer",
    background: [1, 1, 1], ao: { radius: 0, intensity: 0, bias: 0 },
    outline: { width: 1.0, strength: 0.0, step: 0.01 }, fog: { start: 0.5, end: 1.0, amount: 0.0 },
    shade: { ambient: 0.45, diffuse: 0.65, specular: 0.2, shininess: 40 }, flatness: 0.0, saturation: 1.0, exposure: 1.0,
    smooth: false,
  },
  engraving: {
    label: "Engraving",
    title: "Engraving: ink hatching on paper, as an old scientific plate; the colours a light wash",
    background: [...PAPER], ao: { radius: 7, intensity: 1.4, bias: 0.3 },
    outline: { width: 1.6, strength: 1.0, step: 0.008 }, fog: { start: 0.6, end: 1.0, amount: 0.15 },
    shade: { ambient: 0.45, diffuse: 0.75, specular: 0.15, shininess: 24 }, flatness: 0.0, saturation: 1.0,
    exposure: 1.0,
    hatch: {
      spacing: 8, angles: [45, -45, 45], offsets: [0, 0, 0.5], thresholds: [1.05, 0.75, 0.5], ramp: 0.3, width: 0.5,
      ink: [...INK], paper: [...PAPER], wash: 0.65, lighten: 0.2,
    },
  },
  clear: {
    label: "Clear",
    title: "Clear: a picture for a white page; the ribbon and the surface fade about the middle, the atoms stand out",
    background: [1, 1, 1], ao: { radius: 6, intensity: 1.5, bias: 0.25 },
    outline: { width: 1.2, strength: 0, step: 0.012 }, fog: { around: [0.65, 1.95], amount: 0.92 },
    shade: { ambient: 0.62, diffuse: 0.55, specular: 0.10, shininess: 40 }, flatness: 0.15, saturation: 1.0,
    exposure: 1.0,
  },
  warm: {
    label: "Warm",
    title: "Warm: a picture on warm paper, in soft light; the ribbon and the surface fade about the middle, not the atoms",
    background: [0.98, 0.965, 0.935], ao: { radius: 6, intensity: 1.4, bias: 0.25 },
    outline: { width: 1.2, strength: 0, step: 0.012 }, fog: { around: [0.65, 1.95], amount: 0.95 },
    shade: { ambient: 0.64, diffuse: 0.52, specular: 0.05, shininess: 30 }, flatness: 0.35, saturation: 1.0,
    exposure: 1.0,
  },
  night: {
    label: "Night",
    title: "Night: a picture on a dark ground; the ribbon and the surface fade about the middle, the atoms stand out",
    background: [0.055, 0.075, 0.115], ao: { radius: 6, intensity: 1.6, bias: 0.25 },
    outline: { width: 1.2, strength: 0, step: 0.012 }, fog: { around: [0.65, 1.95], amount: 0.95 },
    shade: { ambient: 0.42, diffuse: 0.75, specular: 0.25, shininess: 50 }, flatness: 0, saturation: 1.0,
    exposure: 1.0,
  },
};

/**
 * The frame's `fog` (common.wgsl) for the look seen from this camera: [from, to, amount, 0], from and to in fractions of
 * the clipping range; or, about the target, [from, to (Å), amount, the target's distance], which is never 0.
 */
export function fogUniform({ fog }: Pick<Look, "fog">, { distance, fovY }: { distance: number; fovY: number }):
  [number, number, number, number] {
  if (!("around" in fog)) return [fog.start, fog.end, fog.amount, 0];
  const half = distance * Math.tan(fovY / 2);
  return [fog.around[0] * half, fog.around[1] * half, fog.amount, distance];
}

/** The hatching's spacing in pixels in a frame `height` pixels high: the look's, at 1080 lines, scaled with it. */
export function hatchSpacing(hatch: Pick<Hatch, "spacing">, height: number): number {
  return hatch.spacing * height / 1080;
}

/** The floats of the hatching in the frame's uniform (common.wgsl's `hatch` to `hatchShift`), all 0 without it. */
export const HATCH_FLOATS = 24;

/**
 * The look's hatching as the composite reads it, for a frame `height` pixels high: [spacing (px), ramp, wash, lighten],
 * [the three thresholds, 1], [the three angles (radians), width], [ink (linear), 0], [paper (linear), 0], [the three
 * offsets, 0]; all 0 for a
 * look without (the composite never reads them then).
 */
export function hatchUniform(look: Pick<Look, "hatch">, height: number): Float32Array {
  const out = new Float32Array(HATCH_FLOATS);
  const h = look.hatch;
  if (!h) return out;
  const linear = (c: Rgb) => c.map((v) => v ** 2.2);
  out.set([hatchSpacing(h, height), h.ramp, h.wash, h.lighten, ...h.thresholds, 1,
    ...h.angles.map((a) => (a * Math.PI) / 180), h.width, ...linear(h.ink), 0, ...linear(h.paper), 0,
    ...h.offsets, 0]);
  return out;
}

/** Whether the look draws occlusion (its intensity above 0): without, no occlusion pass and nothing to refine. */
export function occludes(look: Pick<ModifiableLook, "ao">): boolean {
  return look.ao.intensity > 0;
}

/**
 * Whether a frame is drawn with the edge smoothing: a figure (`figure`: an image captured, `png`, Save PNG) always, a
 * figure never being drawn the cheap way; the view as its look says (Swift's `smooth` false leaves it out there).
 */
export function smoothing(look: Pick<Look, "smooth">, figure: boolean): boolean {
  return figure || look.smooth !== false;
}

/**
 * The frames a figure draws for `samples` asked: all of them wherever more than one improves it (the look draws
 * occlusion, which they refine), else one (without occlusion every sample would give the same image).
 */
export function figureSamples(look: Pick<ModifiableLook, "ao">, samples: number): number {
  return occludes(look) ? samples : Math.min(samples, 1);
}

/** The modifiers over the look: null, the look's own. */
export interface Modifiers {
  /** The background, sRGB 0..1, in place of the look's. */
  readonly background: Rgb | null;
  /** Off: no outline; on: the look's, or the studio look's where the look has none. */
  readonly outline: boolean | null;
  /** Off: no occlusion; on: the look's, or the studio look's where the look has none. */
  readonly shadows: boolean | null;
  /**
   * The plate's caption: every figure framed by a fine double rule, the caption under it (core/plate.ts).
   * Absent, no plate: `plate off` leaves the key out, so the modifiers are as they were before plates.
   */
  readonly plate?: string;
  /** The labels' size, pixels at 900 lines (`label size N`); absent, LABEL_SIZE. */
  readonly labels?: number;
}

/** The labels' size while none is set. */
export const LABEL_SIZE = 13;

/** The modifiers with the labels' size, its key left out for LABEL_SIZE: a new object. */
export function withLabelSize({ labels: _, ...others }: Modifiers, size: number): Modifiers {
  return size === LABEL_SIZE ? others : { ...others, labels: size };
}

/**
 * The looks that went, by their old names, and the look each now opens as: `look gloss` gives Studio and
 * `look basic` Swift, so sessions saved before replay.
 */
export const RENAMED_LOOKS: Readonly<Record<string, string>> = Object.freeze({ gloss: "studio", basic: "swift" });

/** The look an old name now opens as (RENAMED_LOOKS, in any case), or null for a name that is not an old one. */
export function renamedLook(name: string): string | null {
  const old = name.toLowerCase();
  return Object.hasOwn(RENAMED_LOOKS, old) ? RENAMED_LOOKS[old] : null;
}

/** No modifier: the look as it is. */
export const NO_MODIFIERS: Modifiers = Object.freeze({ background: null, outline: null, shadows: null });

/** The backgrounds by name, in the order the panel lists them. */
export const BACKGROUNDS: Readonly<Record<string, Rgb>> = Object.freeze({
  white: [1, 1, 1],
  black: [0, 0, 0],
  grey: [128 / 255, 128 / 255, 128 / 255],
});

/** A colour as #rrggbb, lower case. */
export function hexOf(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.round(Math.min(Math.max(c, 0), 1) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** The colour of '#RRGGBB' (any case), or null when it is not one. */
export function rgbOf(hex: string): Rgb | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return null;
  return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
}

/** The background's name: 'look' for the look's own, one of BACKGROUNDS' names, else its #rrggbb. */
export function backgroundName(background: Rgb | null): string {
  if (background === null) return "look";
  const hex = hexOf(background);
  for (const [name, rgb] of Object.entries(BACKGROUNDS)) if (hexOf(rgb) === hex) return name;
  return hex;
}

/**
 * The background the panel's select does not list (it lists 'look' and BACKGROUNDS' names), as #rrggbb, or null when
 * it lists it: shown in an option of its own while it is the background.
 */
export function unlistedBackground(background: Rgb | null): string | null {
  const name = backgroundName(background);
  return name.startsWith("#") ? name : null;
}

/** Whether the look drawn has an outline: the modifier, else whether the look's strength is above 0. */
export function outlineOn(look: ModifiableLook, modifiers: Modifiers): boolean {
  return modifiers.outline ?? look.outline.strength > 0;
}

/** Whether the look drawn has shadows: the modifier, else whether the look's occlusion intensity is above 0. */
export function shadowsOn(look: ModifiableLook, modifiers: Modifiers): boolean {
  return modifiers.shadows ?? look.ao.intensity > 0;
}

/**
 * The look drawn: a new look, the one given with the modifiers over it. A background replaces the look's; outline
 * false sets the outline's strength to 0, true keeps the look's, or gives a look whose strength is 0 the studio look's
 * outline; shadows false sets the occlusion's intensity to 0, true keeps the look's, or gives a look whose intensity
 * is 0 the studio look's occlusion. Null keeps the look's own.
 */
export function applyModifiers<L extends ModifiableLook>(look: L, modifiers: Modifiers,
  studio: Pick<ModifiableLook, "ao" | "outline">): L {
  const background: Rgb = modifiers.background ? [...modifiers.background] : [...look.background];
  let outline = { ...look.outline };
  if (modifiers.outline === false) outline = { ...outline, strength: 0 };
  else if (modifiers.outline === true && outline.strength <= 0) outline = { ...studio.outline };
  let ao = { ...look.ao };
  if (modifiers.shadows === false) ao = { ...ao, intensity: 0 };
  else if (modifiers.shadows === true && ao.intensity <= 0) ao = { ...studio.ao };
  return { ...look, background, outline, ao };
}
