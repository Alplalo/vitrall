// What a look and a rule are: the colour schemes, the representations, the base style and the styles a scene starts from,
// and what a style rule sets. No colour nor scene array is computed here: which colour each atom has is core/schemes.ts's,
// what each is drawn with, core/palette.ts's.
import type { Scene } from "./scene.ts";

/**
 * The colour schemes. element: carbon by category, the other atoms by element; category: every atom by category;
 * chain, ss and rainbow: as element, but the carbons of protein and nucleic residues by their chain, their secondary
 * structure (a residue without a backbone code as coil) or their place along their chain's polymer residues (N→C).
 */
export type ColorMode = "element" | "category" | "chain" | "ss" | "rainbow";

/** The colour schemes, in the order the commands, the panel and the menus list them. */
export const COLOR_MODES: readonly ColorMode[] = ["element", "category", "chain", "ss", "rainbow"];

/** Each colour scheme's name, as the panel's menu under Colour writes it; the answers and the rules' rows, in lower case. */
export const SCHEME_NAMES: Readonly<Record<ColorMode, string>> = {
  element: "Element", category: "Molecule type", chain: "Chain", ss: "Secondary structure", rainbow: "Rainbow N→C",
};

/** The scheme a text names, by its key or by its name in the menu, in any case; null for any other text. */
export function schemeNamed(text: string): ColorMode | null {
  const name = text.toLowerCase();
  return COLOR_MODES.find((mode) => mode === name || SCHEME_NAMES[mode].toLowerCase() === name) ?? null;
}

export type Representation = "spacefill" | "licorice" | "ballstick" | "cartoon";

/** The representations, in the order the commands, the panel and the menus list them. */
export const REPRESENTATIONS: readonly Representation[] = ["spacefill", "licorice", "ballstick", "cartoon"];

/** Each representation's display name, for the panel and the menus. */
export const REPRESENTATION_NAMES: Readonly<Record<Representation, string>> = {
  spacefill: "Spacefill", licorice: "Licorice", ballstick: "Ball & stick", cartoon: "Cartoon",
};

export interface Style {
  representation: Representation;
  color: ColorMode;
  showWater: boolean;
  showIons: boolean;
  showHydrogens: boolean;
  /**
   * A factor on the stick radius, from THICKNESS_MIN to THICKNESS_MAX (1 by default): licorice, ball & stick's sticks
   * and the atoms drawn over the ribbon; spacefill, ball & stick's balls and the ribbon are unchanged.
   */
  thickness: number;
}

/** The range of Style.thickness. */
export const THICKNESS_MIN = 0.5, THICKNESS_MAX = 2.5;

/**
 * The base style: cartoon in the element scheme. The session starts from it before any scene is open, and `reset`
 * gives it back with no scene shown; a scene opened for the first time starts from openingStyle.
 */
export const DEFAULT_STYLE: Style = {
  representation: "cartoon", color: "element", showWater: false, showIons: false, showHydrogens: true, thickness: 1,
};

/**
 * Per residue, the number of its chain, by which the chain scheme and the surface by chain colour it. The chains of an
 * object alone, and those of the first block of several, have their index in header.names.chains; those of each next
 * block go on from there, in the order they are met, so that two blocks' chains of one name are two, as the rainbow
 * scheme takes them.
 */
export function chainNumbers({ header, residueChains }: Scene): ArrayLike<number> {
  const blocks = header.blocks ?? [];
  if (blocks.length < 2) return residueChains;
  const out = new Uint32Array(header.residues);
  let next = 0;
  blocks.forEach(({ residueStart, residues }, k) => {
    const numbers = new Map<number, number>(), end = Math.min(header.residues, residueStart + residues);
    for (let r = residueStart; r < end; r++) {
      const chain = residueChains[r], number = numbers.get(chain) ?? (k === 0 ? chain : next + numbers.size);
      numbers.set(chain, number);
      out[r] = number;
    }
    for (const number of numbers.values()) next = Math.max(next, number + 1);
  });
  return out;
}

/**
 * How many polymer chains the scene holds: the chains (counted as chainNumbers does, as the chain scheme colours them)
 * with at least one atom of the protein or nucleic category.
 */
export function polymerChains(scene: Scene): number {
  const names = scene.header.categories, numbers = chainNumbers(scene);
  const protein = names.indexOf("protein"), nucleic = names.indexOf("nucleic");
  const residues = scene.header.residues, chains = new Set<number>();
  for (let i = 0; i < scene.header.atoms; i++) {
    const category = scene.categories[i];
    if (category !== protein && category !== nucleic) continue;
    const r = scene.residueIndex[i];
    if (r < residues) chains.add(numbers[r]);
  }
  return chains.size;
}

/**
 * The style a scene opened for the first time starts from, and `reset` gives back on the scene shown: DEFAULT_STYLE
 * (cartoon) in the chain scheme when the scene holds more than one polymer chain (polymerChains), else in the ss
 * scheme (one chain, or none: a small molecule looks as under element). A docking (poses) is no exception: its receptor
 * is a ribbon and its pose, off the ribbon, licorice. Chosen from the scene alone; a new object on every call.
 */
export function openingStyle(scene: Scene): Style {
  return { ...DEFAULT_STYLE, color: polymerChains(scene) > 1 ? "chain" : "ss" };
}

/**
 * The style an orbital's molecule is shown in: ball & stick under spacefill (space-filling atoms would hide the lobes)
 * or cartoon (a molecule has no ribbon to draw), else the style itself.
 */
export function orbitalStyle(style: Style): Style {
  return style.representation === "spacefill" || style.representation === "cartoon"
    ? { ...style, representation: "ballstick" } : style;
}

/** The parts a colour or scheme rule may colour alone: the atoms, the cartoon (the ribbon) or the surface. */
export type ColorPart = "atoms" | "cartoon" | "surface";

/** The parts, in the order the commands list them. */
export const COLOR_PARTS: readonly ColorPart[] = ["atoms", "cartoon", "surface"];

/**
 * What a style rule sets: whether its atoms are drawn, their representation, their colour (r, g, b: 0-255), their
 * colour as a scheme gives it (each atom the colour the base style would give it with that scheme; `default`, the colour
 * it would have with no colour rule, which the base's scheme then reaches), or whether they are on the ribbon layer
 * (cartoon: neither their representation nor whether they are drawn changes). A colour or scheme
 * rule with a part colours that part only (the atoms, the cartoon or the surface); without one (`part` absent, never
 * undefined, so that equal rules stay equal), all three. An opacity rule sets how opaque they are drawn (0.01 to 1,
 * 1 opaque), on its part alone (the atoms, the cartoon or the surface) or, without one, on all three.
 */
export type RuleSetting =
  | { kind: "show"; value: boolean }
  | { kind: "representation"; value: Representation }
  | { kind: "color"; value: [number, number, number]; part?: ColorPart }
  | { kind: "scheme"; value: ColorMode | "default"; part?: ColorPart }
  | { kind: "cartoon"; value: boolean }
  | { kind: "opacity"; value: number; part?: ColorPart };

/**
 * A style rule: its setting, on the atoms of its selection (its text, and its mask: 1 = selected). An off rule
 * (`off: true`) keeps its place and its number in the list but applies nowhere: build, selectionStyle and
 * drawAsLicorice skip it. `away: true` marks the rule that hides the atoms of the objects hidden (Session.drawRules), which
 * no show rule nor partner undoes (core/resolve.ts); no rule of the list has it.
 */
export type Rule = RuleSetting & { text: string; mask: Uint8Array; off?: true; away?: true };
