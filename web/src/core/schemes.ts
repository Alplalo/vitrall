// Vitrall's own colours, and which one each atom has under a scheme: by element, category, chain, secondary structure or
// place along its chain; the surface's own colouring by chain; and the colour and scheme rules laid over the colours a
// part has without them (rulesOver). The schemes' names are core/style.ts's.
import type { Scene } from "./scene.ts";
import { secondaryStructure, SS_HELIX, SS_SHEET } from "./secondary.ts";
import { chainNumbers, type ColorMode, type ColorPart, type Rule } from "./style.ts";
import { RAMPS } from "./surface_color.ts";

const hex = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// Element colours follow the usual conventions (O red, N blue, S yellow) with Vitrall's own values.
const ELEMENT: Record<number, string> = {
  1: "#f1efe9", 6: "#8e9196", 7: "#3f6fd8", 8: "#e1483d", 9: "#8ccf6a", 11: "#9668d8", 12: "#5fb98a",
  15: "#f0962c", 16: "#e8c23c", 17: "#4ebf78", 19: "#8458c8", 20: "#9aa1a8", 26: "#d4732e", 29: "#c98a4a",
  30: "#7b83b8", 35: "#a3442f", 53: "#7a3e9e",
};
const OTHER_ELEMENT = "#d68fb6";

// Carbon takes the colour of what it belongs to: protein, nucleic acid, lipid, ligand.
export const CATEGORY: Record<string, string> = {
  other: "#b9b4a8", protein: "#86a6c9", nucleic: "#c99ad0", lipid: "#e3cf9a", water: "#9cc9ec",
  ion: "#b58be0", ligand: "#6cc35d",
};

/**
 * The chain scheme's colours, Vitrall's own, by chain number (chainNumbers; cycling past the end). The first six are at least 40°
 * apart in hue (215, 35, 125, 345, 275, 170), each with saturation at least 0.35 and value at least 0.55.
 */
export const CHAIN_COLORS: readonly string[] = [
  "#4c87d9", "#e09d3f", "#5bbd63", "#d65676", "#a96bd6", "#4cc7b2", "#c9b84a", "#c7784f",
];

/** The ss scheme's colours, Vitrall's own: helix, sheet and coil (hues 334, 41 and 198). */
export const SS_COLORS = { helix: "#d9508c", sheet: "#e8b23a", coil: "#5fa8c8" } as const;

/** The rainbow scheme's saturation and value; its hue runs from 240° (blue, N) to 0° (red, C). */
const RAINBOW_SATURATION = 0.75, RAINBOW_VALUE = 0.9;

export const pack = ([r, g, b]: [number, number, number]): number => (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0;

/** The colour of hue h (degrees), saturation s and value v (0-1), as r, g, b (0-255). */
function hsv(h: number, s: number, v: number): [number, number, number] {
  const f = (k: number) => {
    const x = (k + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(x, 4 - x, 1))));
  };
  return [f(5), f(3), f(1)];
}

/** Per residue, 1 where one of its atoms is of the protein or nucleic category. */
function polymerResidues(scene: Scene): Uint8Array {
  const names = scene.header.categories, protein = names.indexOf("protein"), nucleic = names.indexOf("nucleic");
  const polymer = new Uint8Array(scene.header.residues);
  for (let i = 0; i < scene.header.atoms; i++) {
    const r = scene.residueIndex[i], category = scene.categories[i];
    if (r < polymer.length && (category === protein || category === nucleic)) polymer[r] = 1;
  }
  return polymer;
}

/**
 * Per residue, the colour the chain, ss or rainbow scheme gives the carbons of its protein and nucleic atoms (packed),
 * computed once per build.
 */
function schemeColors(scene: Scene, mode: "chain" | "ss" | "rainbow", polymer: Uint8Array): Uint32Array {
  const residues = scene.header.residues;
  const out = new Uint32Array(residues);
  if (mode === "chain") {
    const palette = CHAIN_COLORS.map((c) => pack(hex(c))), numbers = chainNumbers(scene);
    for (let r = 0; r < residues; r++) out[r] = palette[numbers[r] % palette.length];
  } else if (mode === "ss") {
    const codes = secondaryStructure(scene);
    const helix = pack(hex(SS_COLORS.helix)), sheet = pack(hex(SS_COLORS.sheet)), coil = pack(hex(SS_COLORS.coil));
    for (let r = 0; r < residues; r++) out[r] = codes[r] === SS_HELIX ? helix : codes[r] === SS_SHEET ? sheet : coil;
  } else {
    // Within each block (the whole scene without blocks), each chain's polymer residues, counted, then placed in
    // residue order: t from 0 (first) to 1 (last). Two objects sharing a chain name each get their own gradient.
    const ranges = scene.header.blocks?.length
      ? scene.header.blocks.map((b) => [b.residueStart, Math.min(residues, b.residueStart + b.residues)])
      : [[0, residues]];
    for (const [start, end] of ranges) {
      const count = new Map<number, number>();
      for (let r = start; r < end; r++) {
        if (polymer[r]) count.set(scene.residueChains[r], (count.get(scene.residueChains[r]) ?? 0) + 1);
      }
      const seen = new Map<number, number>();
      for (let r = start; r < end; r++) {
        if (!polymer[r]) continue;
        const chain = scene.residueChains[r];
        const total = count.get(chain) ?? 1, k = seen.get(chain) ?? 0;
        seen.set(chain, k + 1);
        const t = total > 1 ? k / (total - 1) : 0.5;
        out[r] = pack(hsv(240 * (1 - t), RAINBOW_SATURATION, RAINBOW_VALUE));
      }
    }
  }
  return out;
}

/**
 * Every atom's colour (packed) under a scheme, as the base style colours it: with category, every atom by its category;
 * else heteroatoms by element, and carbons by category, those of protein and nucleic residues by the chain, ss or
 * rainbow scheme's colour of their residue (schemeColors) under those schemes. A new array on every call.
 */
export function schemeAtomColors(scene: Scene, mode: ColorMode): Uint32Array {
  const n = scene.header.atoms;
  const colors = new Uint32Array(n);
  const names = scene.header.categories;
  const elementColor = new Map<number, number>();
  const categoryColor = names.map((c) => pack(hex(CATEGORY[c] ?? CATEGORY.other)));
  const carbonByCategory = names.map((c) => pack(hex(c === "other" ? ELEMENT[6] : CATEGORY[c] ?? ELEMENT[6])));
  // The chain, ss and rainbow schemes: the protein and nucleic categories, and each residue's colour for their carbons.
  const protein = names.indexOf("protein"), nucleic = names.indexOf("nucleic");
  const isPolymer = (category: number) => category === protein || category === nucleic;
  const byResidue = mode === "chain" || mode === "ss" || mode === "rainbow"
    ? schemeColors(scene, mode, polymerResidues(scene)) : null;
  for (let i = 0; i < n; i++) {
    const z = scene.elements[i];
    const category = scene.categories[i];
    if (mode === "category") {
      colors[i] = categoryColor[category];
    } else if (z === 6) {
      const r = scene.residueIndex[i];
      colors[i] = byResidue !== null && isPolymer(category) && r < byResidue.length ? byResidue[r]
        : carbonByCategory[category];
    } else {
      let c = elementColor.get(z);
      if (c === undefined) {
        c = pack(hex(ELEMENT[z] ?? OTHER_ELEMENT));
        elementColor.set(z, c);
      }
      colors[i] = c;
    }
  }
  return colors;
}

/** A rule's mask, one byte per atom of a scene of that many; one of another size is refused. */
export function ruleMask({ mask, text }: Rule, atoms: number): Uint8Array {
  if (mask.length !== atoms) throw new Error(`the rule on '${text}' has ${mask.length} atoms, the scene ${atoms}`);
  return mask;
}

/** What `make` gives for a scheme, made once, the first time it is asked for. */
export function onceEach(make: (mode: ColorMode) => Uint32Array): (mode: ColorMode) => Uint32Array {
  const made = new Map<ColorMode, Uint32Array>();
  return (mode) => {
    const colors = made.get(mode) ?? make(mode);
    made.set(mode, colors);
    return colors;
  };
}

/**
 * A part's colours, per atom (packed): those it has with no colour rule (`base`), then, in order, the colour and scheme
 * rules that reach it (no part, or that part; an off rule skipped), the last on an atom winning. A colour rule gives its
 * atoms its colour; a scheme rule, each the colour `schemeColors` gives it for that scheme, or its own of `base` again
 * for `default`. The very array `base`, never written, while no rule reaches the part; else a new one.
 */
export function rulesOver(base: Uint32Array, rules: readonly Rule[], part: ColorPart,
  schemeColors: (mode: ColorMode) => Uint32Array): Uint32Array {
  let colors = base;
  for (const rule of rules) {
    if (rule.off || (rule.kind !== "color" && rule.kind !== "scheme")) continue;
    if (rule.part !== undefined && rule.part !== part) continue;
    const mask = ruleMask(rule, base.length);
    if (colors === base) colors = base.slice();
    if (rule.kind === "color") {
      const c = pack(rule.value);
      for (let i = 0; i < mask.length; i++) if (mask[i]) colors[i] = c;
    } else {
      const from = rule.value === "default" ? base : schemeColors(rule.value);
      for (let i = 0; i < mask.length; i++) if (mask[i]) colors[i] = from[i];
    }
  }
  return colors;
}

/** How far the surface's chain colouring lightens each chain's colour toward the ramps' neutral (#f2efe8). */
export const SURFACE_CHAIN_LIGHTEN = 0.25;

/** The ramps' neutral, r, g, b. */
const NEUTRAL = hex(RAMPS.charge.middle);

/** A colour (packed) lightened SURFACE_CHAIN_LIGHTEN of the way toward the ramps' neutral. */
function lightened(color: number): number {
  const channel = (k: number) => {
    const from = (color >> (8 * k)) & 255;
    return Math.round(from + (NEUTRAL[k] - from) * SURFACE_CHAIN_LIGHTEN);
  };
  return pack([channel(0), channel(1), channel(2)]);
}

/**
 * Every atom's colour (packed) on a surface under the chain, ss or rainbow scheme: one colour a residue, that the scheme
 * gives its carbons, lightened. By chain, a residue of no polymer (a ligand, an ion) has its own chain's the same way; by
 * the others, its category's (its first atom's).
 */
function surfaceResidueColors(scene: Scene, mode: "chain" | "ss" | "rainbow"): Uint32Array {
  const n = scene.header.atoms, residues = scene.header.residues, polymer = polymerResidues(scene);
  const byResidue = schemeColors(scene, mode, polymer).map(lightened);
  const byCategory = scene.header.categories.map((c) => lightened(pack(hex(CATEGORY[c] ?? CATEGORY.other))));
  const firstChain = lightened(pack(hex(CHAIN_COLORS[0])));
  const colors = new Uint32Array(n), said = mode === "chain" ? polymer.fill(1) : polymer;
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i], own = byCategory[scene.categories[i]];
    if (r < residues && !said[r]) {
      byResidue[r] = own;
      said[r] = 1;
    }
    colors[i] = r < residues ? byResidue[r] : mode === "chain" ? firstChain : own;
  }
  return colors;
}

/**
 * The surface's chain colouring, per atom (packed): each atom its chain's colour (CHAIN_COLORS by the chain's number, as
 * the chain scheme gives it), lightened; then the colour and scheme rules that reach the surface (rulesOver). Under a
 * scheme rule by chain it is as with no rule, by ss or rainbow of one colour a residue (surfaceResidueColors), and by
 * element or category the atoms' (schemeAtomColors). The base style's scheme does not reach it. A new array on every call.
 */
export function surfaceChainColors(scene: Scene, rules: readonly Rule[] = []): Uint32Array {
  const base = surfaceResidueColors(scene, "chain");
  return rulesOver(base, rules, "surface", onceEach((mode) => mode === "chain" ? base
    : mode === "ss" || mode === "rainbow" ? surfaceResidueColors(scene, mode) : schemeAtomColors(scene, mode)));
}
