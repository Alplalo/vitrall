// The molecular surface coloured by a property: per-atom or per-vertex values and their colours, as packed colours
// (r | g << 8 | b << 16 | a << 24, the mesh's format). Pure: nothing here draws.
//
// - Charges (atomCharges, groupCharges): formal charges from residue and atom names. Each charged group's charge is
//   spread evenly over its atoms (those the scene has): Lys NZ +1; Arg NE, NH1, NH2 +1 in all; Asp OD1, OD2 −1 in all;
//   Glu OE1, OE2 −1 in all; a protein chain's (a run of protein residues of one chain and object) first N +1, its last
//   residue's O and OXT −1 in all; a nucleotide's OP1, OP2 (O1P, O2P) −1 in all; ions (an atom of the category ion,
//   or alone in its residue) by element: Na, K +1; Mg, Ca, Zn, Mn, Fe +2; Cl, Br −1. His is neutral. Only the atoms in
//   the mask carry theirs.
// - Chain colouring (the default; core/schemes.ts's surfaceChainColors): each atom its chain's colour, lightened, then
//   the colour and scheme rules that reach the surface.
// - Charge colouring: each atom takes its group's charge (not the atom's share): +1 full blue, −1 full red, 0 neutral
//   (clamped to ±1).
// - The per-atom colourings (chain, atoms, charge, hydrophobicity) are blended over each vertex's atoms
//   (core/surface.ts's blendColors); the potential is per vertex already.
// - Potential colouring: at each vertex moved SURFACE_COLOR.probe (1.4 Å) out along its normal,
//   φ = 140 · Σ qᵢ / rᵢ² in kT/e: Coulomb's law with a distance-dependent dielectric ε = 4r at 298 K
//   (332 / (4 · 0.593) ≈ 140), rᵢ held at 2 Å or more. For its colour each is clamped to ±R before it is divided
//   by R, so a tiny R still gives the ramp's ends.
// - Hydrophobicity colouring: an amino acid's atoms take their residue's Kyte–Doolittle value, a force-field name
//   read as its parent amino acid's (residues.ts's parentAminoAcid: HIE, NHID, CYX, MSE…); other atoms by element: C, S
//   and halogens +2.0, N and O −3.5, others 0; clamped to ±4.5.
// - The ramps are diverging, through a warm off-white at 0, linear in each half.
// Amber's terminal residue names (NLYS, CALA) are read as their amino acid's (residues.ts's aminoAcid) for the side
// chains; their termini are found by the chain, as any other's.
import { aminoAcid, parentAminoAcid } from "./residues.ts";
import { blendColors, type SurfaceMesh } from "./surface.ts";
import type { Scene } from "./scene.ts";

/** The surface's colourings: chain (the default), as the atoms, or by a property. */
export type SurfaceColoring = "chain" | "atoms" | "charge" | "potential" | "hydrophobicity";

/** The colourings, in the order the refusals and help name them. */
export const SURFACE_COLORINGS: readonly SurfaceColoring[] = ["chain", "atoms", "charge", "potential",
  "hydrophobicity"];

/** The colourings' constants (lengths in Å, potentials in kT/e). */
export const SURFACE_COLOR = {
  /** How far out along its normal a vertex's potential is taken. */
  probe: 1.4,
  /** 332 / (4 · 0.593): Coulomb's constant in kcal·Å/(mol·e²) over ε = 4r, in kT at 298 K. */
  coulomb: 140,
  /** The least distance a charge is taken at. */
  nearest: 2,
  /** The potential's default range R (±R). */
  range: 10,
  /** The Kyte–Doolittle scale's reach (±). */
  hydrophobicity: 4.5,
} as const;

/** A diverging ramp: its negative end, its middle (at 0) and its positive end, as #rrggbb. */
export interface Ramp {
  negative: string;
  middle: string;
  positive: string;
}

/** The warm off-white at 0. */
const MIDDLE = "#f2efe8";

/** The ramps: charge and potential, and hydrophobicity. */
export const RAMPS: { readonly charge: Ramp; readonly hydrophobicity: Ramp } = {
  charge: { negative: "#c0392b", middle: MIDDLE, positive: "#2e5fb0" },
  hydrophobicity: { negative: "#2a8a8a", middle: MIDDLE, positive: "#c8902a" },
};

/** The channels of a #rrggbb colour. */
function channels(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** A packed, opaque colour. */
function pack(r: number, g: number, b: number): number {
  return (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0;
}

/** The ramp's packed colour at t, clamped to −1..1: its negative end at −1, its middle at 0, its positive end at 1. */
export function rampColor(ramp: Ramp, t: number): number {
  const s = Number.isFinite(t) ? Math.max(-1, Math.min(1, t)) : 0;
  const mid = channels(ramp.middle), end = channels(s < 0 ? ramp.negative : ramp.positive);
  const f = Math.abs(s);
  const at = (k: number) => Math.round(mid[k] + (end[k] - mid[k]) * f);
  return pack(at(0), at(1), at(2));
}

/** Each value / scale on the ramp, as packed colours. */
export function rampColors(values: ArrayLike<number>, scale: number, ramp: Ramp): Uint32Array {
  const out = new Uint32Array(values.length);
  for (let i = 0; i < out.length; i++) out[i] = rampColor(ramp, values[i] / scale);
  return out;
}

/** Ions' charges by atomic number: Na, K +1; Mg, Ca, Zn, Mn, Fe +2; Cl, Br −1. */
const ION_CHARGES = new Map<number, number>([[11, 1], [19, 1], [12, 2], [20, 2], [30, 2], [25, 2], [26, 2], [17, -1],
  [35, -1]]);

/** The amino acids' side-chain groups: residue name → its group's atom names and charge. */
const SIDE_CHAINS = new Map<string, { atoms: readonly string[]; charge: number }>([
  ["LYS", { atoms: ["NZ"], charge: 1 }],
  ["ARG", { atoms: ["NE", "NH1", "NH2"], charge: 1 }],
  ["ASP", { atoms: ["OD1", "OD2"], charge: -1 }],
  ["GLU", { atoms: ["OE1", "OE2"], charge: -1 }],
]);

/** A nucleotide's phosphate oxygens. */
const PHOSPHATE = new Set(["OP1", "OP2", "O1P", "O2P"]);

/** The charges: each atom's share of its group's, and its group's whole charge (0 for an atom of no group). */
interface Charges {
  share: Float32Array;
  group: Float32Array;
}

/** The formal charges of the scene's atoms in the mask (one byte per atom): each atom's share and its group's. */
function charges(scene: Scene, mask: ArrayLike<number>): Charges {
  const n = scene.header.atoms, residues = scene.header.residues;
  const names = scene.header.names, categories = scene.header.categories;
  const protein = categories.indexOf("protein"), nucleic = categories.indexOf("nucleic");
  const ion = categories.indexOf("ion");
  // Each residue's category (its first atom's) and atom count.
  const category = new Int32Array(residues).fill(-1), count = new Uint32Array(residues);
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (r >= residues) continue;
    if (category[r] < 0) category[r] = scene.categories[i];
    count[r]++;
  }
  // The first residue of each block: a chain does not run across blocks (where objects' atoms were first placed).
  const objectStart = new Uint8Array(residues);
  for (const { residueStart: r } of scene.header.blocks ?? []) if (r < residues) objectStart[r] = 1;
  const isProtein = (r: number) => r >= 0 && r < residues && protein >= 0 && category[r] === protein;
  const sameChain = (a: number, b: number) => isProtein(a) && isProtein(b)
    && scene.residueChains[a] === scene.residueChains[b] && objectStart[Math.max(a, b)] === 0;
  // Per atom, its group's key (atoms of one group share it) and charge; groups counted by their atoms in the scene.
  const key = new Float64Array(n).fill(-1), charge = new Float32Array(n);
  const members = new Map<number, number>();
  const join = (i: number, k: number, q: number) => {
    key[i] = k;
    charge[i] = q;
    members.set(k, (members.get(k) ?? 0) + 1);
  };
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (r >= residues) continue;
    const atom = names.atoms[scene.atomNames[i]], residue = aminoAcid(names.residues[scene.residueNames[r]]);
    // Groups are keyed by residue and kind: 0 side chain, 1 N-terminus, 2 C-terminus, 3 phosphate, 4 + atom an ion.
    const side = SIDE_CHAINS.get(residue);
    if (side && side.atoms.includes(atom)) {
      join(i, 5 * r, side.charge);
    } else if (isProtein(r) && atom === "N" && !sameChain(r - 1, r)) {
      join(i, 5 * r + 1, 1);
    } else if (isProtein(r) && (atom === "O" || atom === "OXT") && !sameChain(r, r + 1)) {
      join(i, 5 * r + 2, -1);
    } else if (nucleic >= 0 && category[r] === nucleic && PHOSPHATE.has(atom)) {
      join(i, 5 * r + 3, -1);
    } else if (ION_CHARGES.has(scene.elements[i]) && ((ion >= 0 && scene.categories[i] === ion) || count[r] === 1)) {
      join(i, 5 * residues + i, ION_CHARGES.get(scene.elements[i]) ?? 0);
    }
  }
  const share = new Float32Array(n), group = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (key[i] < 0 || !mask[i]) continue;
    group[i] = charge[i];
    share[i] = charge[i] / (members.get(key[i]) ?? 1);
  }
  return { share, group };
}

/** Per atom, its formal charge (its share of its group's) when in the mask (one byte per atom), else 0. */
export function atomCharges(scene: Scene, mask: ArrayLike<number>): Float32Array {
  return charges(scene, mask).share;
}

/** Per atom, its group's whole formal charge when in the mask (one byte per atom), else 0. */
export function groupCharges(scene: Scene, mask: ArrayLike<number>): Float32Array {
  return charges(scene, mask).group;
}

/**
 * Per vertex, the potential in kT/e (not clamped) at the vertex moved SURFACE_COLOR.probe out along its normal, of
 * the atoms' charges (one per atom) at `positions`: 140 · Σ qᵢ / rᵢ², rᵢ held at SURFACE_COLOR.nearest or more.
 */
export function surfacePotentials(mesh: SurfaceMesh, positions: ArrayLike<number>,
                                  atomCharge: ArrayLike<number>): Float32Array {
  const charged: number[] = [];
  for (let i = 0; i < atomCharge.length; i++) if (atomCharge[i] !== 0) charged.push(i);
  const m = charged.length;
  const cx = new Float64Array(m), cy = new Float64Array(m), cz = new Float64Array(m), cq = new Float64Array(m);
  charged.forEach((i, k) => {
    cx[k] = positions[3 * i];
    cy[k] = positions[3 * i + 1];
    cz[k] = positions[3 * i + 2];
    cq[k] = atomCharge[i];
  });
  const vertices = mesh.positions.length / 3;
  const out = new Float32Array(vertices);
  const least = SURFACE_COLOR.nearest * SURFACE_COLOR.nearest, probe = SURFACE_COLOR.probe;
  for (let v = 0; v < vertices; v++) {
    let nx = mesh.normals[3 * v], ny = mesh.normals[3 * v + 1], nz = mesh.normals[3 * v + 2];
    const length = Math.hypot(nx, ny, nz);
    if (length > 0) {
      nx /= length;
      ny /= length;
      nz /= length;
    }
    const x = mesh.positions[3 * v] + probe * nx, y = mesh.positions[3 * v + 1] + probe * ny;
    const z = mesh.positions[3 * v + 2] + probe * nz;
    let phi = 0;
    for (let k = 0; k < m; k++) {
      const dx = x - cx[k], dy = y - cy[k], dz = z - cz[k];
      phi += cq[k] / Math.max(least, dx * dx + dy * dy + dz * dz);
    }
    out[v] = SURFACE_COLOR.coulomb * phi;
  }
  return out;
}

/** The Kyte–Doolittle hydropathy of the amino acids. */
const KYTE_DOOLITTLE = new Map<string, number>([
  ["ILE", 4.5], ["VAL", 4.2], ["LEU", 3.8], ["PHE", 2.8], ["CYS", 2.5], ["MET", 1.9], ["ALA", 1.8], ["GLY", -0.4],
  ["THR", -0.7], ["SER", -0.8], ["TRP", -0.9], ["TYR", -1.3], ["PRO", -1.6], ["HIS", -3.2], ["GLU", -3.5],
  ["GLN", -3.5], ["ASP", -3.5], ["ASN", -3.5], ["LYS", -3.9], ["ARG", -4.5],
]);

/** By atomic number, for atoms of no amino acid: C, S and the halogens +2.0, N and O −3.5. */
const BY_ELEMENT = new Map<number, number>([[6, 2], [16, 2], [9, 2], [17, 2], [35, 2], [53, 2], [85, 2], [7, -3.5],
  [8, -3.5]]);

/**
 * Per atom, its hydrophobicity: its (parent) amino acid's Kyte–Doolittle value, else its element's; clamped to ±4.5.
 */
export function atomHydrophobicity(scene: Scene): Float32Array {
  const n = scene.header.atoms, names = scene.header.names, out = new Float32Array(n);
  const reach = SURFACE_COLOR.hydrophobicity;
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    const residue = r < scene.header.residues ? names.residues[scene.residueNames[r]] : undefined;
    const value = (residue !== undefined ? KYTE_DOOLITTLE.get(parentAminoAcid(residue)) : undefined)
      ?? BY_ELEMENT.get(scene.elements[i]) ?? 0;
    out[i] = Math.max(-reach, Math.min(reach, value));
  }
  return out;
}

/** The least and greatest of the values; both 0 when there are none. */
export function valueRange(values: ArrayLike<number>): [number, number] {
  if (values.length === 0) return [0, 0];
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (values[i] < lo) lo = values[i];
    if (values[i] > hi) hi = values[i];
  }
  return [lo, hi];
}

/**
 * The mesh coloured by its atoms' groups' charges (`group`, one per atom; ±1 the ramp's ends): each atom's colour on
 * the ramp, blended over the vertex's atoms (core/surface.ts's blendColors).
 */
export function chargeColors(mesh: SurfaceMesh, group: ArrayLike<number>): Uint32Array {
  const colors = new Uint32Array(group.length);
  for (let i = 0; i < colors.length; i++) colors[i] = rampColor(RAMPS.charge, group[i]);
  return blendColors(mesh, colors);
}

/**
 * The vertices' potentials (one per vertex) on the charge ramp, each clamped to ±range before it is divided by range,
 * so a tiny positive range still gives the ramp's ends.
 */
export function potentialColors(potentials: ArrayLike<number>, range: number): Uint32Array {
  const out = new Uint32Array(potentials.length);
  for (let i = 0; i < out.length; i++) {
    out[i] = rampColor(RAMPS.charge, Math.max(-range, Math.min(range, potentials[i])) / range);
  }
  return out;
}

/**
 * The mesh coloured by its atoms' hydrophobicity (`values`, one per atom; ±4.5 the ramp's ends): each atom's colour on
 * the ramp, blended over the vertex's atoms (core/surface.ts's blendColors).
 */
export function hydrophobicityColors(mesh: SurfaceMesh, values: ArrayLike<number>): Uint32Array {
  const colors = new Uint32Array(values.length);
  for (let i = 0; i < colors.length; i++) {
    colors[i] = rampColor(RAMPS.hydrophobicity, values[i] / SURFACE_COLOR.hydrophobicity);
  }
  return blendColors(mesh, colors);
}
