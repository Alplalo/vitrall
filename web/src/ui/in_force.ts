// What is in force, as Style shows it: the Style rules section's base row and clipping plane row; and, for the menu View's
// ticks, whether the water, the ions and the hydrogens are shown (the base's switch, and the show and hide rules that touch
// the kind). Pure: no DOM.
import { type ColorMode, REPRESENTATION_NAMES, type Rule, SCHEME_NAMES, type Style } from "../core/style.ts";
import type { Scene } from "../core/scene.ts";

/**
 * A scheme rule's setting, as the base row and the rules list name it: 'colour ' and its name in the menu in lower
 * case ('colour chain', 'colour molecule type', 'colour rainbow n→c'), or 'colour default'.
 */
export function schemeText(scheme: ColorMode | "default"): string {
  return `colour ${scheme === "default" ? scheme : SCHEME_NAMES[scheme].toLowerCase()}`;
}

/**
 * The base row: 'base · cartoon · element', the base representation's name as the Draw as buttons write it
 * and the colour scheme's as the menu under Colour does, in lower case as the rule rows name theirs; with ' · sticks F×'
 * when the stick thickness F is not 1 ('base · licorice · element · sticks 2×').
 */
export function baseText(style: Style): string {
  const representation = REPRESENTATION_NAMES[style.representation].toLowerCase();
  const base = `base · ${representation} · ${SCHEME_NAMES[style.color].toLowerCase()}`;
  return style.thickness === 1 ? base : `${base} · sticks ${String(style.thickness)}×`;
}

/**
 * A rule's row, its setting named as the rule list names it: 'hide · protein', 'colour #f0962c · resn UNL'; a rule
 * fixed in time (on a trajectory, a text using `within`, chosen at frame F) ends with ' · at frame F'.
 */
export function ruleText(setting: string, rule: { readonly text: string; readonly frame?: number }): string {
  return rule.frame === undefined ? `${setting} · ${rule.text}` : `${setting} · ${rule.text} · at frame ${rule.frame}`;
}

/** The plane row: 'clipping plane · 4.0 Å in front of the centre', or null while no front clipping plane is set. */
export function clipText(front: number | null): string | null {
  return front === null ? null : `clipping plane · ${front.toFixed(1)} Å in front of the centre`;
}

/** The kinds of atoms the base style shows or not, each named as its command. */
export type AtomKind = "water" | "ions" | "hydrogens";

/** The base's switch of a kind: style.showWater, showIons, showHydrogens. */
export function baseShows(style: Style, kind: AtomKind): boolean {
  return kind === "water" ? style.showWater : kind === "ions" ? style.showIons : style.showHydrogens;
}

/**
 * Whether a rule touches a kind: a show or hide rule whose mask holds an atom of it on the scene (water and ions by
 * molecule category, hydrogens by element 1); an off rule touches nothing. While one does, the tick of the kind in the
 * menu View is mixed. False without a scene, or on a scene with no category of the kind.
 */
export function kindRuled(scene: Scene | null, rules: readonly Rule[], kind: AtomKind): boolean {
  if (!scene) return false;
  const category = kind === "water" ? scene.header.categories.indexOf("water")
    : kind === "ions" ? scene.header.categories.indexOf("ion") : -1;
  if (kind !== "hydrogens" && category < 0) return false;
  return rules.some(({ kind: sets, off, mask }) => sets === "show" && !off
    && mask.some((v, i) => v !== 0 && (kind === "hydrogens" ? scene.elements[i] === 1 : scene.categories[i] === category)));
}
