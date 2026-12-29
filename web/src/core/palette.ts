// What each atom is drawn with: a style and its rules turned into spheres, sticks, colours and opacities, the residues
// drawn as cartoon, and what the atoms of a mask share. What a look and a rule are is core/style.ts's; which colour each
// atom has under a scheme, core/schemes.ts's; what is seen of each atom, and in which representation, core/resolve.ts's.
import { nucleotideAtoms } from "./cartoon.ts";
import { IN_RIBBON, NO_ATOM, resolve, SEEN } from "./resolve.ts";
import type { Scene } from "./scene.ts";
import { onceEach, ruleMask, rulesOver, schemeAtomColors } from "./schemes.ts";
import { COLOR_MODES, COLOR_PARTS, type ColorMode, type ColorPart, type Representation, REPRESENTATIONS, type Rule,
  type Style } from "./style.ts";

export { shownAtoms } from "./resolve.ts";

/**
 * Per atom, how opaque `part` is drawn after the opacity rules: 1, then each rule reaching the part (no part, or that
 * part; an off one skipped) in order, the last on an atom winning. Null, 1 everywhere with no array made, while none
 * reaches it.
 */
export function partOpacities(scene: Scene, rules: readonly Rule[], part: ColorPart): Float32Array | null {
  const n = scene.header.atoms;
  let out: Float32Array | null = null;
  for (const rule of rules) {
    if (rule.off || rule.kind !== "opacity" || (rule.part !== undefined && rule.part !== part)) continue;
    const mask = ruleMask(rule, n);
    out ??= new Float32Array(n).fill(1);
    for (let i = 0; i < n; i++) if (mask[i]) out[i] = rule.value;
  }
  return out;
}

export interface Built {
  atoms: Float32Array; // x, y, z, radius per atom; radius 0 when hidden
  colors: Uint32Array; // packed RGBA: the atoms' colouring
  sticks: Float32Array; // the radius of the sticks of each atom; 0 when hidden
  bondRadius: number; // the style's own stick radius
  bounds: [[number, number, number], [number, number, number]]; // of the visible atoms and the cartoon residues' CAs
  cartoon: Uint8Array; // per residue: 1 when drawn as cartoon (its atoms then hidden, but those drawn over the ribbon)
  // per residue: its CA's packed colour, after the rules; a nucleotide's, its C4''s, else its guide atom's (0 without)
  cartoonColors: Uint32Array;
  // the surface's colouring, per atom (packed RGBA): the very array `colors` while no rule names a part
  surfaceColors: Uint32Array;
  // per residue: its CA's opacity (read as cartoonColors reads its colour); null, 1 everywhere, while no rule reaches it
  cartoonOpacities: Float32Array | null;
  // per atom: the surface's opacity (partOpacities); null, 1 everywhere, while no opacity rule reaches the surface
  surfaceOpacities: Float32Array | null;
  // per atom: its own opacity, its sphere's and its sticks' (partOpacities); null, 1 everywhere, while no opacity rule
  // reaches the atoms
  atomOpacities: Float32Array | null;
}

// By representation, in REPRESENTATIONS' order: the scale of the atom's radius (0: the stick's radius instead), and the
// stick's radius, times the style's thickness; cartoon's are licorice's.
const SCALE = [1, 0, 0.28, 0];
const STICK = [0, 0.24, 0.16, 0.24];
/** The scale of ball & stick's ball, the thickness not applied: an atom no bond names (Resolved.ball) is drawn as one. */
const BALL = SCALE[REPRESENTATIONS.indexOf("ballstick")];
/** How far the bounds reach around the CA of a residue drawn as cartoon (Å). */
export const CARTOON_PAD = 1.6;

/** How many atoms of the mask (null: of the scene) are neither drawn nor in the ribbon drawn for them, as resolve() says it
 * of the rules to draw with (Session.drawRules: the objects hidden among them) and the partners; no point (radius 0) counts. */
export function hiddenAtoms(scene: Scene, style: Style, rules: readonly Rule[], mask: Uint8Array | null,
                            partners: Uint8Array | null = null): number {
  const { why } = resolve(scene, style, rules, { partners });
  let count = 0;
  for (let i = 0; i < why.length; i++) {
    if ((!mask || mask[i]) && why[i] !== SEEN && why[i] !== IN_RIBBON && why[i] !== NO_ATOM) count++;
  }
  return count;
}

/**
 * What the renderer draws for a scene in a style, with the rules applied in order on top of it (an off rule skipped).
 *
 * The colours: each atom's is the style's scheme's (schemeAtomColors), then the colour and scheme rules' in order, the
 * last on an atom winning (rulesOver): a colour rule gives its atoms its colour, a scheme rule each atom the colour its
 * scheme gives that atom as the base would, or `default` the base's again (each scheme's colours built once per build,
 * only for the schemes the rules use).
 * There are three colourings, each the base scheme's with the colour and scheme rules applied in order: `colors`, the
 * atoms', of the rules with no part or the part atoms; the cartoon's (cartoonColors read from it), of those with no
 * part or the part cartoon; `surfaceColors`, of those with no part or the part surface. With no rule naming a part they
 * are one array, built once; a colouring that no part rule changes is the atoms' array itself, one that a part rule
 * changes (a rule on that part, or on the atoms) another. The opacities (partOpacities): `surfaceOpacities` per atom,
 * `cartoonOpacities` per residue, its CA's (a nucleotide's read as its colour is), `atomOpacities` per atom (its sphere
 * and its sticks, each bond's half its atom's), each null while no rule reaches it.
 *
 * What is seen, resolve() says (core/resolve.ts): which atoms are drawn, the others of radius 0 and stick 0; each one's
 * representation, licorice for one set to cartoon and drawn (a ligand, a nucleotide's sugar and base over its tube); and
 * the residues whose ribbon is drawn. An atom no bond names is ball & stick's ball but in spacefill (0.28 times its van der
 * Waals radius, the thickness not applied): an ion or a water without hydrogens is seen, where licorice would draw a dot.
 * The bounds take in the atoms drawn, that ball too, and the anchor of each ribbon. A nucleotide's colour in cartoonColors
 * is its C4''s after the rules, else its guide atom's.
 *
 * The partner mask: one byte per atom, non-zero a partner of the interactions, which resolve() takes after the rules.
 */
export function build(scene: Scene, style: Style, rules: readonly Rule[] = [],
                      partners: Uint8Array | null = null): Built {
  const n = scene.header.atoms;
  const atoms = new Float32Array(n * 4);
  const sticks = new Float32Array(n);
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const rule of rules) if (!rule.off) ruleMask(rule, n); // whatever it sets
  // The base colours, the style's scheme's, and those of the schemes the rules use, each built once.
  const schemeColors = onceEach((mode) => schemeAtomColors(scene, mode)), base = schemeColors(style.color);
  const colors = rulesOver(base, rules, "atoms", schemeColors);
  // The cartoon's and the surface's colourings: the atoms' array itself, unless a colour or scheme rule on the atoms or
  // on that part makes them differ.
  const parted = (part: ColorPart): boolean => rules.some((rule) => !rule.off
    && (rule.kind === "color" || rule.kind === "scheme") && (rule.part === "atoms" || rule.part === part));
  const colorsOf = (part: ColorPart) => (parted(part) ? rulesOver(base, rules, part, schemeColors) : colors);
  const ribbonColors = colorsOf("cartoon"), surfaceColors = colorsOf("surface");
  // The opacities: of the ribbon (read per residue below) and of the surface, each null while no rule reaches it.
  const ribbonOpacities = partOpacities(scene, rules, "cartoon");
  const cartoonOpacities = ribbonOpacities ? new Float32Array(scene.header.residues).fill(1) : null;
  // The residues drawn as cartoon, and each residue's colour: its CA's, a nucleotide's C4''s, else its guide atom's.
  const { why, how, ball, ribbon: cartoon, anchor } = resolve(scene, style, rules, { partners });
  const residues = scene.header.residues, cartoonColors = new Uint32Array(residues), { c4 } = nucleotideAtoms(scene);
  for (let r = 0; r < residues; r++) {
    const at = c4[r] >= 0 ? c4[r] : anchor[r];
    if (at < 0) continue;
    cartoonColors[r] = ribbonColors[at];
    if (cartoonOpacities) cartoonOpacities[r] = ribbonOpacities![at];
  }
  const { positions } = scene, thick = STICK.map((radius) => radius * style.thickness); // each representation's stick
  for (let i = 0; i < n; i++) {
    atoms[i * 4] = positions[i * 3];
    atoms[i * 4 + 1] = positions[i * 3 + 1];
    atoms[i * 4 + 2] = positions[i * 3 + 2];
    if (why[i] !== SEEN) continue; // of radius 0 and stick 0
    const stick = thick[how[i]], radius = radiusOf(scene, i, how[i], ball[i], stick);
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], positions[i * 3 + k] - radius);
      hi[k] = Math.max(hi[k], positions[i * 3 + k] + radius);
    }
    atoms[i * 4 + 3] = radius;
    sticks[i] = stick;
  }
  for (let r = 0; r < residues; r++) {
    if (!cartoon[r]) continue;
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], scene.positions[anchor[r] * 3 + k] - CARTOON_PAD);
      hi[k] = Math.max(hi[k], scene.positions[anchor[r] * 3 + k] + CARTOON_PAD);
    }
  }
  const bounds: Built["bounds"] = lo[0] <= hi[0] ? [lo, hi] : scene.header.bounds;
  const bondRadius = STICK[REPRESENTATIONS.indexOf(style.representation)] * style.thickness;
  return { atoms, colors, sticks, bondRadius, bounds, cartoon, cartoonColors,
    surfaceColors, cartoonOpacities, surfaceOpacities: partOpacities(scene, rules, "surface"),
    atomOpacities: partOpacities(scene, rules, "atoms") };
}

/** What the atoms of a mask share after the base style and the rules: see selectionStyle. */
export interface SelectionStyle {
  representation: Representation | null;
  color: ColorMode | null;
}

/**
 * The state of the atoms of the mask (one byte per atom, non-zero selected) after the base style and the rules, as
 * build() gives them before the interactions' partners: `representation` the one every atom of the mask has (the
 * style's, then the representation rules' in order), else null; `color` the scheme every atom of the mask takes its
 * colour from, else null. An atom takes its colour from the style's scheme unless a colour or scheme rule covers it;
 * then from the last such rule's scheme when it is a scheme rule (`default`: the style's), from no scheme when it is a
 * colour rule. It reads the colouring of `part`, the atoms' unless told: a colour or scheme rule on another part does not
 * reach it. Both are null for a mask of no atoms. An off rule is skipped, as build() skips it.
 */
export function selectionStyle(scene: Scene, style: Style, rules: readonly Rule[], mask: Uint8Array,
                               part: ColorPart = "atoms"): SelectionStyle {
  const n = scene.header.atoms;
  const base = REPRESENTATIONS.indexOf(style.representation);
  const representation = new Int8Array(n).fill(base);
  // Each atom's scheme, by its index in COLOR_MODES; −1 for a colour rule's.
  const source = new Int8Array(n).fill(COLOR_MODES.indexOf(style.color));
  for (const rule of rules) {
    if (rule.off) continue;
    const covered = rule.mask;
    if (rule.kind === "representation") {
      const r = REPRESENTATIONS.indexOf(rule.value);
      for (let i = 0; i < n; i++) if (mask[i] && covered[i]) representation[i] = r;
    } else if ((rule.kind === "scheme" || rule.kind === "color")
      && (rule.part === undefined || rule.part === part)) {
      const s = rule.kind === "color" ? -1 : COLOR_MODES.indexOf(rule.value === "default" ? style.color : rule.value);
      for (let i = 0; i < n; i++) if (mask[i] && covered[i]) source[i] = s;
    }
  }
  let r = -2, s = -2; // −2: no atom seen yet; −3: the atoms differ
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    r = r === -2 || r === representation[i] ? representation[i] : -3;
    s = s === -2 || s === source[i] ? source[i] : -3;
  }
  return { representation: r >= 0 ? REPRESENTATIONS[r] : null, color: s >= 0 ? COLOR_MODES[s] : null };
}

/**
 * The opacity, a whole percent, the atoms of the mask share for `part` (all: each of the three parts): on each atom the
 * last opacity rule reaching the part (partOpacities: an off one skipped), 100 where none does. Null where they differ,
 * and for a mask of no atoms.
 */
export function sharedOpacity(scene: Scene, rules: readonly Rule[], mask: Uint8Array, part: ColorPart | "all"):
  number | null {
  let shared = -1; // −1: no atom seen yet
  for (const p of part === "all" ? COLOR_PARTS : [part]) {
    const values = partOpacities(scene, rules, p);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const v = values ? Math.round(values[i] * 100) : 100;
      if (shared === -1) shared = v;
      else if (v !== shared) return null;
    }
  }
  return shared === -1 ? null : shared;
}

/** The radius an atom seen is drawn with, given its representation, whether it is a ball and its stick's radius. */
function radiusOf({ radii }: Scene, i: number, how: number, ball: number, stick: number): number {
  return ball ? radii[i] * BALL : SCALE[how] > 0 ? radii[i] * SCALE[how] : stick;
}

/**
 * Draw the atoms of the residues marked (one byte per residue, non-zero marked) without their ribbon, in place in what
 * build() gave for this scene, style and rules: each atom of theirs that is seen once they have none (resolve()'s `bare`)
 * is drawn as build() draws it, and the bounds grow to take it in; the others stay hidden. The partner mask is that build()
 * was given, if any. The view does this for a residue drawn as cartoon that got no geometry (a piece of one residue).
 */
export function drawAsLicorice(scene: Scene, style: Style, rules: readonly Rule[], built: Built,
                               residues: ArrayLike<number>, partners: Uint8Array | null = null): void {
  const n = scene.header.atoms, R = scene.header.residues, residueIndex = scene.residueIndex;
  let any = false;
  for (let r = 0; r < R && !any; r++) any = Boolean(residues[r]);
  if (!any) return;
  const { why, how, ball } = resolve(scene, style, rules, { partners, bare: residues });
  const lo: [number, number, number] = [...built.bounds[0]];
  const hi: [number, number, number] = [...built.bounds[1]];
  let grown = false;
  for (let i = 0; i < n; i++) {
    if (why[i] !== SEEN || residueIndex[i] >= R || !residues[residueIndex[i]]) continue;
    const stick = STICK[how[i]] * style.thickness, radius = radiusOf(scene, i, how[i], ball[i], stick);
    built.atoms[i * 4 + 3] = radius;
    built.sticks[i] = stick;
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], scene.positions[i * 3 + k] - radius);
      hi[k] = Math.max(hi[k], scene.positions[i * 3 + k] + radius);
    }
    grown = true;
  }
  if (grown) built.bounds = [lo, hi];
}

// For web/src/check and the tests, and for them alone: the names that moved, still found here.
export * from "./style.ts";
export * from "./schemes.ts";
