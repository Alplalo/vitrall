// What a residue's name says: the amino acid it is, or comes from (force fields rename them: HIE, CYX, NALA), and its
// one-letter code; the base of a nucleotide. Used by the surface's colourings (surface_color.ts) and by the alignment of
// two chains (matching.ts). Pure.

/** The twenty amino acids' one-letter codes, by their three-letter names. */
export const AMINO_LETTERS: ReadonlyMap<string, string> = new Map([
  ["ALA", "A"], ["ARG", "R"], ["ASN", "N"], ["ASP", "D"], ["CYS", "C"], ["GLN", "Q"], ["GLU", "E"], ["GLY", "G"],
  ["HIS", "H"], ["ILE", "I"], ["LEU", "L"], ["LYS", "K"], ["MET", "M"], ["PHE", "F"], ["PRO", "P"], ["SER", "S"],
  ["THR", "T"], ["TRP", "W"], ["TYR", "Y"], ["VAL", "V"],
]);

/**
 * A residue name as its amino acid's: Amber's terminal names (NLYS, CALA: N or C before one of the twenty) as the
 * three-letter name they carry, as the readers take them (residue_templates.py); any other name as it is.
 */
export function aminoAcid(name: string): string {
  if (name.length === 4 && (name[0] === "N" || name[0] === "C") && AMINO_LETTERS.has(name.slice(1))) {
    return name.slice(1);
  }
  return name;
}

/** The force-field variants the readers recognise (kinds.py's _AMINO, residue_templates.py's _VARIANTS) → parent. */
const VARIANTS = new Map<string, string>([
  ["HID", "HIS"], ["HIE", "HIS"], ["HIP", "HIS"], ["HSD", "HIS"], ["HSE", "HIS"], ["HSP", "HIS"],
  ["CYX", "CYS"], ["CYM", "CYS"], ["ASH", "ASP"], ["GLH", "GLU"], ["LYN", "LYS"],
  ["MSE", "MET"], ["SEP", "SER"], ["TPO", "THR"], ["PTR", "TYR"],
]);

/**
 * A residue name as its parent amino acid's: a force-field variant (HID, HIE, HIP, HSD, HSE, HSP → HIS; CYX, CYM →
 * CYS; ASH → ASP; GLH → GLU; LYN → LYS; MSE → MET; SEP → SER; TPO → THR; PTR → TYR) as its parent; Amber's terminal
 * forms (a four-letter N… or C… whose last three letters name an amino acid or one of these variants: NHID, CHIE, NALA,
 * CLYS) the same way; any other name as it is.
 */
export function parentAminoAcid(name: string): string {
  const variant = VARIANTS.get(name);
  if (variant !== undefined) return variant;
  if (name.length === 4 && (name[0] === "N" || name[0] === "C")) {
    const rest = name.slice(1);
    if (AMINO_LETTERS.has(rest)) return rest;
    const parent = VARIANTS.get(rest);
    if (parent !== undefined) return parent;
  }
  return name;
}

/** The base of a nucleotide's name: DA, RA, A and Amber's 5' and 3' ends (DA5, RA3) → A; undefined for no nucleotide. */
export function nucleotideLetter(name: string): string | undefined {
  return /^[DR]?([ACGTU])[53]?$/.exec(name)?.[1];
}
