// The cartoon's geometry on the CPU: a protein's backbone and its secondary structure as one triangle mesh, a round tube
// for coil, a band on a cylinder for helices, a flat ribbon ending in an arrow for strands, each ending in a flat wall
// where the next begins. Nothing here draws it.
//
// - Pieces: a run of consecutive residues (in the scene's order) that are included, have code 1–3 and a CA atom (the
//   first atom named CA), share a chain, and whose consecutive CAs are closer than CARTOON.maxStep. In a composed scene
//   a piece also ends at each block's first and last residue (scene.header.blocks): two objects' chains never join,
//   even with the same label. A piece of one residue gets no geometry: its drawn stays 0.
// - Path (cartoon_path.ts): each piece's guide curve through its CAs (from `positions`), CARTOON.subdivisions segments
//   per residue step, residue k of the piece (from 0) at u = k, ring j at u = j / subdivisions, so a piece of m
//   residues has (m − 1) · subdivisions + 1 path rings; at each the curve's point, its unit tangent T and the unit side
//   S (from the residues' C→O, their first atoms named C and O, or a helix's axis); N = T × S.
// - Residues: residue k owns u in [k − ½, k + ½) (the last residue also the curve's end): the nearest CA along the
//   curve. A ring's vertices take that residue's index and colour; each cap, its end residue's.
// - Profiles, in the S–N plane, centred on the curve: a rectangle of width w along S and thickness h along N, its
//   corners rounded with radius ρ (a circle when w = h = 2ρ). A ring is four corners of ringPoints / 4 points, corner q
//   (from 0) turning from the angle θ = 90° q to 90° (q + 1) from S towards N, both included: its points lie
//   ρ (cos θ, sin θ) from the corner's centre (±(w/2 − ρ), ±(h/2 − ρ)), with the normal cos θ S + sin θ N. So the sides
//   between corners are flat and shaded flat; vertices 0 and ringPoints/2 − 1 face each other across the width,
//   ringPoints/4 − 1 and 3·ringPoints/4 across the thickness (a circle's corners meet, their ends at one place).
//   - All are 0.5 Å thick, so that each fits in the next: coil a tube of radius coilRadius (0.25 Å); helix 2.7 Å wide,
//     its edges round (ρ half its thickness); sheet 2.7 Å wide, its corners' radius sheetCorner (0.1 Å).
//   - Arrow: over the last residue of each sheet run (its span [k − ½, k + ½], clipped to the piece's [0, m − 1] when
//     the residue starts or ends the piece), w goes linearly from arrowBase (4.2 Å) to arrowTip (0.5 Å, the loop's) and
//     ρ from the sheet's to the loop's, so its tip is the loop's own tube. Its normals look forward as much as it
//     narrows: |cos θ| times the narrowing of its half-width per Å of curve is added to them along T.
// - Meetings: the shape changes half way between two residues, at u = k + ½, and nowhere else. Where the two profiles
//   there differ (walled), four rings stand at that point: the first residue's last one, two of a flat wall from the one
//   profile to the other (their normals along T, away from the larger, whose residue owns them), and the next residue's
//   first one. Where they do not (one code, or an arrow's tip and a loop), one ring, the next residue's.
// - Caps: each piece's two ends are closed by a fan from a centre vertex on the curve, over a copy of the end ring's
//   vertices, all with the normal −T at the start and +T at the end.
// - Layout, per piece: its rings' vertices (ring by ring, ringPoints each), then the start cap (centre, then its
//   ringPoints rim vertices) and the end cap. Triangles, one fixed winding: for consecutive rings a and b, and
//   consecutive vertices i and i+1 (mod ringPoints), (a_i, a_i+1, b_i+1) and (a_i, b_i+1, b_i), but between a wall's two
//   rings and the rings that copy them (one place: nothing to join); then the start fan (c, rim_i+1, rim_i) and the end
//   fan (c, rim_i, rim_i+1). Since vertex i turns from S towards N = T × S, these wind counter-clockwise seen from
//   outside on an undistorted tube or ribbon, and on a wall. No triangle is ever flipped on its own, so
//   neighbouring triangles traverse each shared edge in opposite directions everywhere, even where a tight bend (a 3₁₀
//   helix) folds a ribbon's edge over: the view draws the cartoon without back-face culling and turns each normal
//   toward the viewer, so a fold shows no hole.
// - Nucleic pieces: a nucleotide is a residue of the nucleic category; its guide atom is its P (the first atom named
//   P), else (a 5' end) its C4' (C4* in old files; nucleotideAtoms). A nucleic piece is a run of consecutive included
//   nucleotides with a guide atom, of one chain (and one object, as above), whose consecutive guide atoms are closer
//   than CARTOON.nucleicMaxStep; it ends where a protein residue or a gap comes. It is a round tube of radius
//   CARTOON.nucleicRadius, with its caps, around the guide curve through its guide atoms (cartoon_path.ts). Its frames
//   come from the curve alone (there is no C→O): parallel transport (cartoon_path.ts). Residues own their spans, and
//   so take colours, picking and the selection's alphas, as for proteins. In the layout the nucleic pieces come after
//   all the protein pieces, so a protein's mesh is as it was without them.
// - Picking (pickCartoon): the nearest triangle a ray hits (Möller–Trumbore), and the residue of its vertex nearest
//   the hit. The selection (selectionAlphas): a vertex is selected when any atom of its residue is.
import { piecePath } from "./cartoon_path.ts";
import type { Scene } from "./scene.ts";

/** The cartoon's constants (lengths in Å). */
export const CARTOON = {
  /** Curve segments per residue step: even, so that a ring stands half way between two residues. */
  subdivisions: 12,
  /** Vertices per ring: four corners' (a multiple of 4). */
  ringPoints: 16,
  /** Consecutive residues join one piece when their CAs are closer than this. */
  maxStep: 4.2,
  /** Coil: a circle of this radius. */
  coilRadius: 0.25,
  /** Helix: a band with round edges, this wide (along S) and this thick (along N). */
  helixWidth: 2.7,
  helixThickness: 0.5,
  /** Sheet: a flat ribbon this wide and this thick, its corners of this radius. */
  sheetWidth: 2.7,
  sheetThickness: 0.5,
  sheetCorner: 0.1,
  /** The arrow over a sheet run's last residue: this wide at the residue's start, this wide at its end (a loop's). */
  arrowBase: 4.2,
  arrowTip: 0.5,
  /** Consecutive nucleotides join one piece when their guide atoms (P, else C4') are closer than this. */
  nucleicMaxStep: 8,
  /** A nucleic piece: a round tube of this radius. */
  nucleicRadius: 0.9,
} as const;

/** Per residue of a scene: its nucleotide atoms (atom indices; −1 for none, and for a residue not nucleic). */
export interface NucleotideAtoms {
  /** The guide atom: the first atom named P, else the first named C4' (or C4*). */
  guide: Int32Array;
  /** The first atom named C4' (or C4*). */
  c4: Int32Array;
}

const NUCLEOTIDES = new WeakMap<Scene, NucleotideAtoms>();

/**
 * Each nucleotide's guide atom and C4' (a nucleotide: a residue whose atoms are of the nucleic category), −1 for the
 * other residues and for a nucleotide without one. Cached per scene (it reads names and categories, not positions).
 */
export function nucleotideAtoms(scene: Scene): NucleotideAtoms {
  const cached = NUCLEOTIDES.get(scene);
  if (cached) return cached;
  const R = scene.header.residues, n = scene.header.atoms;
  const guide = new Int32Array(R).fill(-1), c4 = new Int32Array(R).fill(-1), p = new Int32Array(R).fill(-1);
  const nucleic = scene.header.categories.indexOf("nucleic");
  const names = scene.header.names.atoms;
  const idP = names.indexOf("P"), idC4 = names.indexOf("C4'"), idC4Old = names.indexOf("C4*");
  if (nucleic >= 0) {
    for (let i = 0; i < n; i++) {
      const r = scene.residueIndex[i];
      if (r >= R || scene.categories[i] !== nucleic) continue;
      const name = scene.atomNames[i];
      if (name === idP) {
        if (p[r] < 0) p[r] = i;
      } else if (name === idC4 || name === idC4Old) {
        if (c4[r] < 0) c4[r] = i;
      }
    }
  }
  for (let r = 0; r < R; r++) guide[r] = p[r] >= 0 ? p[r] : c4[r];
  const out = { guide, c4 };
  NUCLEOTIDES.set(scene, out);
  return out;
}

export interface CartoonMesh {
  /** Per vertex: xyz. */
  positions: Float32Array;
  /** Per vertex: the unit normal, xyz. */
  normals: Float32Array;
  /** Per vertex: its residue's packed colour. */
  colors: Uint32Array;
  /** Per vertex: the residue it belongs to. */
  residues: Uint32Array;
  /** Three vertices per triangle. */
  indices: Uint32Array;
  /** Per residue: 1 when it got geometry. */
  drawn: Uint8Array;
  /** Per atom of the scene: its residue (the scene's residueIndex, shared): a selection's residues are read from it. */
  atomResidues: Uint32Array;
  /**
   * Per vertex: how opaque it is drawn, 0 to 1 (below 1 in the renderer's translucent pass); absent, never undefined,
   * while no opacity rule reaches the mesh (every vertex opaque).
   */
  opacities?: Float32Array;
}

/**
 * The mesh with these opacities (one per vertex), or, with null, without any: the mesh itself when it has none, else a
 * copy without them.
 */
export function withOpacities<M extends CartoonMesh>(mesh: M, opacities: Float32Array | null): M {
  if (opacities !== null) return { ...mesh, opacities };
  if (mesh.opacities === undefined) return mesh;
  const out = { ...mesh };
  delete out.opacities;
  return out;
}

/**
 * The ribbon's opacities: each vertex its residue's in `residues` (Built.cartoonOpacities: its CA's, as its colour);
 * the mesh without any while that is null.
 */
export function ribbonOpacities<M extends CartoonMesh>(mesh: M, residues: ArrayLike<number> | null): M {
  if (residues === null) return withOpacities(mesh, null);
  const opacities = new Float32Array(mesh.residues.length);
  for (let v = 0; v < opacities.length; v++) opacities[v] = residues[mesh.residues[v]] ?? 1;
  return withOpacities(mesh, opacities);
}

/** A cartoon vertex's colour alpha while its residue is selected: a selected atom's. */
export const SELECTED_ALPHA = 255;
/** A cartoon vertex's colour alpha otherwise: an unselected atom's. */
export const UNSELECTED_ALPHA = 64;

/**
 * The selection's alpha per vertex of the mesh: SELECTED_ALPHA for a vertex whose residue has any atom selected in the
 * mask (one byte per atom, non-zero selected), UNSELECTED_ALPHA for the others. A null mask, or one whose length is
 * not the scene's atom count, selects none.
 */
export function selectionAlphas(mesh: Pick<CartoonMesh, "residues" | "atomResidues">,
                                mask: Uint8Array | null): Uint8Array {
  const out = new Uint8Array(mesh.residues.length).fill(UNSELECTED_ALPHA);
  const atoms = mesh.atomResidues;
  if (!mask || mask.length !== atoms.length) return out;
  let residues = 0;
  for (let i = 0; i < atoms.length; i++) residues = Math.max(residues, atoms[i] + 1);
  const selected = new Uint8Array(residues);
  let any = false;
  for (let i = 0; i < atoms.length; i++) {
    if (mask[i] !== 0) {
      selected[atoms[i]] = 1;
      any = true;
    }
  }
  if (!any) return out;
  for (let v = 0; v < out.length; v++) if (selected[mesh.residues[v]]) out[v] = SELECTED_ALPHA;
  return out;
}

/** A hit on the cartoon: the residue picked and how far along the ray. */
export interface CartoonHit {
  residue: number;
  distance: number;
}

/** Below this, a ray is parallel to a triangle's plane (Möller–Trumbore's determinant). */
const PARALLEL = 1e-12;

/**
 * The nearest triangle of the mesh the ray (origin, unit direction) hits in front of its origin, by a Möller–Trumbore
 * test over every triangle, and the residue of the hit triangle's vertex nearest the hit point; null when none is hit.
 * The distance is along the ray (in Å with a unit direction). Hits nearer than minDistance (a near plane's, along the
 * ray) are skipped, so a triangle behind them is still found. On a tie the first triangle wins.
 */
export function pickCartoon(mesh: CartoonMesh, origin: ArrayLike<number>, direction: ArrayLike<number>,
                            minDistance = 0): CartoonHit | null {
  const p = mesh.positions, idx = mesh.indices;
  const ox = origin[0], oy = origin[1], oz = origin[2];
  const dx = direction[0], dy = direction[1], dz = direction[2];
  let bestT = Infinity, bestTriangle = -1;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const e1x = p[b] - ax, e1y = p[b + 1] - ay, e1z = p[b + 2] - az;
    const e2x = p[c] - ax, e2y = p[c + 1] - ay, e2z = p[c + 2] - az;
    // P = D × E2; det = E1 · P.
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < PARALLEL) continue;
    const inv = 1 / det;
    const sx = ox - ax, sy = oy - ay, sz = oz - az;
    const u = (sx * px + sy * py + sz * pz) * inv;
    if (u < 0 || u > 1) continue;
    // Q = S × E1.
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const distance = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (!(distance > 0) || distance < minDistance || distance >= bestT) continue;
    bestT = distance;
    bestTriangle = t;
  }
  if (bestTriangle < 0) return null;
  // The hit point, and the triangle's vertex nearest it (the first on a tie).
  const hx = ox + bestT * dx, hy = oy + bestT * dy, hz = oz + bestT * dz;
  let nearest = idx[bestTriangle], nearestD2 = Infinity;
  for (let j = 0; j < 3; j++) {
    const w = idx[bestTriangle + j], o = w * 3;
    const d2 = (p[o] - hx) ** 2 + (p[o + 1] - hy) ** 2 + (p[o + 2] - hz) ** 2;
    if (d2 < nearestD2) {
      nearestD2 = d2;
      nearest = w;
    }
  }
  return { residue: mesh.residues[nearest], distance: bestT };
}

/** A ring's shape: a rectangle this wide along S and this thick along N, its corners rounded with this radius. */
export interface Profile {
  width: number;
  thickness: number;
  corner: number;
}

/** A round tube's profile. */
const round = (radius: number): Profile => ({ width: 2 * radius, thickness: 2 * radius, corner: radius });
const COIL = round(CARTOON.coilRadius), TUBE = round(CARTOON.nucleicRadius);
const HELIX: Profile = { width: CARTOON.helixWidth, thickness: CARTOON.helixThickness,
  corner: CARTOON.helixThickness / 2 };
const SHEET: Profile = { width: CARTOON.sheetWidth, thickness: CARTOON.sheetThickness, corner: CARTOON.sheetCorner };
/** Per code (0 none, 1 helix, 2 sheet, 3 coil): its profile. */
const PROFILES = [COIL, HELIX, SHEET, COIL];
const SHEET_CODE = 2;

/** Whether a flat wall stands where a ring of the one profile meets a ring of the other: when they differ. */
export function walled(before: Profile, after: Profile): boolean {
  return Math.abs(before.width - after.width) > 1e-6 || Math.abs(before.thickness - after.thickness) > 1e-6 ||
    Math.abs(before.corner - after.corner) > 1e-6;
}

/** The area of a profile. */
const area = (p: Profile) => p.width * p.thickness - (4 - Math.PI) * p.corner * p.corner;

/** Whether residue k of the piece of m residues from `first` is an arrow: the last of its sheet run. */
const isArrow = (codes: ArrayLike<number>, first: number, m: number, k: number) =>
  codes[first + k] === SHEET_CODE && (k === m - 1 || codes[first + k + 1] !== SHEET_CODE);

/** The span of u residue k owns in a piece of m residues: a whole step, or the half the piece's end leaves. */
const spanStart = (k: number) => Math.max(k - 0.5, 0), spanEnd = (k: number, m: number) => Math.min(k + 0.5, m - 1);

/** Residue k's profile at u, in the protein piece of m residues from `first` of these codes (one per residue). */
function profileAt(codes: ArrayLike<number>, first: number, m: number, k: number, u: number): Profile {
  if (!isArrow(codes, first, m, k)) return PROFILES[codes[first + k]];
  const lo = spanStart(k), f = Math.min(Math.max((u - lo) / (spanEnd(k, m) - lo), 0), 1);
  return { width: (1 - f) * CARTOON.arrowBase + f * CARTOON.arrowTip, thickness: CARTOON.sheetThickness,
    corner: (1 - f) * CARTOON.sheetCorner + f * CARTOON.coilRadius };
}

/** How many walls that piece has. */
function wallsOf(codes: ArrayLike<number>, first: number, m: number): number {
  let walls = 0;
  for (let k = 1; k < m; k++) {
    if (walled(profileAt(codes, first, m, k - 1, k - 0.5), profileAt(codes, first, m, k, k - 0.5))) walls++;
  }
  return walls;
}

/** Per vertex of a ring: its normal's cosine and sine (exact zeros on the axes), and its corner's side of S and of N. */
const COS = new Float64Array(CARTOON.ringPoints), SIN = new Float64Array(CARTOON.ringPoints);
const SIDE_S = new Float64Array(CARTOON.ringPoints), SIDE_N = new Float64Array(CARTOON.ringPoints);
for (let i = 0; i < CARTOON.ringPoints; i++) {
  const each = CARTOON.ringPoints / 4, corner = Math.floor(i / each);
  const angle = (Math.PI / 2) * (corner + (i % each) / (each - 1)), c = Math.cos(angle), s = Math.sin(angle);
  COS[i] = Math.abs(c) < 1e-12 ? 0 : c;
  SIN[i] = Math.abs(s) < 1e-12 ? 0 : s;
  SIDE_S[i] = corner === 0 || corner === 3 ? 1 : -1;
  SIDE_N[i] = corner < 2 ? 1 : -1;
}

/**
 * The cartoon of the included protein residues and nucleotides: `positions` the atoms' (perhaps a trajectory frame's),
 * and per residue `ss` its code (secondaryStructure), `include` 1 to draw it, `colors` its packed RGBA. See the comment
 * at the top.
 */
export function cartoonMesh(scene: Scene, positions: ArrayLike<number>, ss: ArrayLike<number>,
                            include: ArrayLike<number>, colors: ArrayLike<number>): CartoonMesh {
  const R = scene.header.residues, atoms = scene.header.atoms;
  const SUB = CARTOON.subdivisions, P = CARTOON.ringPoints;
  const drawn = new Uint8Array(R);

  // The first CA, C and O of each residue.
  const names = scene.header.names.atoms;
  const idCA = names.indexOf("CA"), idC = names.indexOf("C"), idO = names.indexOf("O");
  const caOf = new Int32Array(R).fill(-1), cOf = new Int32Array(R).fill(-1), oOf = new Int32Array(R).fill(-1);
  for (let i = 0; i < atoms; i++) {
    const r = scene.residueIndex[i];
    if (r >= R) continue;
    const name = scene.atomNames[i];
    if (name === idCA) {
      if (caOf[r] < 0) caOf[r] = i;
    } else if (name === idC) {
      if (cOf[r] < 0) cOf[r] = i;
    } else if (name === idO) {
      if (oOf[r] < 0) oOf[r] = i;
    }
  }

  // The pieces: [start, end) runs of two residues or more.
  const usable = (r: number) => include[r] === 1 && ss[r] >= 1 && ss[r] <= 3 && caOf[r] >= 0;
  // Each block's first residue, and the residue after its last, start a new piece.
  const objectEdge = new Uint8Array(R + 1);
  for (const block of scene.header.blocks ?? []) {
    for (const r of [block.residueStart, block.residueStart + block.residues]) {
      if (Number.isInteger(r) && r >= 0 && r <= R) objectEdge[r] = 1;
    }
  }
  const joined = (r: number) => {
    if (objectEdge[r] || scene.residueChains[r] !== scene.residueChains[r - 1]) return false;
    const a = caOf[r - 1] * 3, b = caOf[r] * 3;
    const d = Math.hypot(positions[b] - positions[a], positions[b + 1] - positions[a + 1],
      positions[b + 2] - positions[a + 2]);
    return d < CARTOON.maxStep;
  };
  const pieces: number[] = [];
  let start = -1;
  for (let r = 0; r <= R; r++) {
    const ok = r < R && usable(r);
    if (ok && start >= 0 && joined(r)) continue;
    if (start >= 0 && r - start >= 2) pieces.push(start, r);
    start = ok ? r : -1;
  }
  // The nucleic pieces, after all the protein ones: runs of included nucleotides with a guide atom.
  const proteinPieces = pieces.length;
  const guideOf = nucleotideAtoms(scene).guide;
  const usableNucleic = (r: number) => include[r] === 1 && guideOf[r] >= 0;
  const joinedNucleic = (r: number) => {
    if (objectEdge[r] || scene.residueChains[r] !== scene.residueChains[r - 1]) return false;
    const a = guideOf[r - 1] * 3, b = guideOf[r] * 3;
    const d = Math.hypot(positions[b] - positions[a], positions[b + 1] - positions[a + 1],
      positions[b + 2] - positions[a + 2]);
    return d < CARTOON.nucleicMaxStep;
  };
  start = -1;
  for (let r = 0; r <= R; r++) {
    const ok = r < R && usableNucleic(r);
    if (ok && start >= 0 && joinedNucleic(r)) continue;
    if (start >= 0 && r - start >= 2) pieces.push(start, r);
    start = ok ? r : -1;
  }

  // Sizes.
  let vertexCount = 0, indexCount = 0, maxResidues = 0;
  for (let p = 0; p < pieces.length; p += 2) {
    const m = pieces[p + 1] - pieces[p], rings = (m - 1) * SUB + 1;
    // A wall: three rings more than the one at its place, and one strip between two of them.
    const walls = p >= proteinPieces ? 0 : wallsOf(ss, pieces[p], m);
    vertexCount += (rings + 3 * walls) * P + 2 * (P + 1);
    indexCount += (rings - 1 + walls) * P * 6 + 2 * P * 3;
    maxResidues = Math.max(maxResidues, m);
  }
  const outPositions = new Float32Array(vertexCount * 3), outNormals = new Float32Array(vertexCount * 3);
  const outColors = new Uint32Array(vertexCount), outResidues = new Uint32Array(vertexCount);
  const indices = new Uint32Array(indexCount);

  // Scratch, for the largest piece.
  const guidePoints = new Float64Array(maxResidues * 3), carbonyls = new Float64Array(maxResidues * 3);
  const code = new Uint8Array(maxResidues);

  let v = 0, x = 0; // the next vertex, the next index
  /** Writes triangle (a, b, c) as given: the winding is fixed by the caller, never flipped here. */
  const triangle = (a: number, b: number, c: number) => {
    indices[x++] = a;
    indices[x++] = b;
    indices[x++] = c;
  };
  for (let p = 0; p < pieces.length; p += 2) {
    const first = pieces[p], m = pieces[p + 1] - first, rings = (m - 1) * SUB + 1;
    const tube = p >= proteinPieces; // a nucleic piece
    const guides = tube ? guideOf : caOf;
    for (let k = 0; k < m; k++) drawn[first + k] = 1;

    // The path: through the CAs (a nucleic piece's guide atoms), its sides from a protein piece's C→O.
    for (let k = 0; k < m; k++) {
      const r = first + k, a = guides[r] * 3, c = cOf[r] * 3, o = oOf[r] * 3;
      for (let i = 0; i < 3; i++) {
        guidePoints[k * 3 + i] = positions[a + i];
        carbonyls[k * 3 + i] = tube || c < 0 || o < 0 ? NaN : positions[o + i] - positions[c + i];
      }
      code[k] = ss[r];
    }
    const { curve, tangents: tangent, sides: side } = piecePath({ points: guidePoints.subarray(0, m * 3),
      carbonyls: tube ? null : carbonyls.subarray(0, m * 3), codes: code.subarray(0, m), subdivisions: SUB });
    /**
     * Writes a ring of this profile at the path's ring j, for residue `owner` of the piece, joined to the ring written
     * before it by a strip of triangles or not. A wall's (facing 1 or −1): its normals along T or against it.
     */
    const ring = (j: number, shape: Profile, owner: number, facing: number, join: boolean) => {
      const residue = first + owner, color = colors[residue], o = j * 3;
      const rho = shape.corner, a = shape.width / 2 - rho, b = shape.thickness / 2 - rho;
      const cx = curve[o], cy = curve[o + 1], cz = curve[o + 2];
      const tx = tangent[o], ty = tangent[o + 1], tz = tangent[o + 2];
      const sx = side[o], sy = side[o + 1], sz = side[o + 2];
      const nx = ty * sz - tz * sy, ny = tz * sx - tx * sz, nz = tx * sy - ty * sx;
      const narrowing = facing || tube || !isArrow(code, 0, m, owner) ? 0 : narrowingAt(j, owner);
      if (join) {
        for (let i = 0; i < P; i++) {
          const b0 = v + i, b1 = v + (i + 1 === P ? 0 : i + 1);
          triangle(b0 - P, b1 - P, b1);
          triangle(b0 - P, b1, b0);
        }
      }
      for (let i = 0; i < P; i++) {
        const c = COS[i], s = SIN[i], along = SIDE_S[i] * a + rho * c, across = SIDE_N[i] * b + rho * s;
        outPositions[v * 3] = cx + along * sx + across * nx;
        outPositions[v * 3 + 1] = cy + along * sy + across * ny;
        outPositions[v * 3 + 2] = cz + along * sz + across * nz;
        // The normal's parts along S, N and T.
        const forward = Math.abs(c) * narrowing, unit = facing ? 0 : 1 / Math.sqrt(1 + forward * forward);
        const onS = c * unit, onN = s * unit, onT = facing || forward * unit;
        outNormals[v * 3] = onS * sx + onN * nx + onT * tx;
        outNormals[v * 3 + 1] = onS * sy + onN * ny + onT * ty;
        outNormals[v * 3 + 2] = onS * sz + onN * nz + onT * tz;
        outColors[v] = color;
        outResidues[v] = residue;
        v++;
      }
    };
    /** How much the half-width of the arrow of residue `owner` narrows per Å of curve, at the path's ring j. */
    const narrowingAt = (j: number, owner: number): number => {
      const q = Math.max(j - 1, 0) * 3, n = Math.min(j + 1, rings - 1) * 3;
      const length = Math.hypot(curve[n] - curve[q], curve[n + 1] - curve[q + 1], curve[n + 2] - curve[q + 2]);
      const steps = ((n - q) / 3 / SUB) / (spanEnd(owner, m) - spanStart(owner)); // of the arrow's span
      return length > 1e-6 ? (steps * (CARTOON.arrowBase - CARTOON.arrowTip)) / 2 / length : 0;
    };

    // The rings, and the walls where two residues of different profiles meet.
    const base = v;
    for (let j = 0; j < rings; j++) {
      const u = j / SUB, owner = Math.min(Math.floor(u + 0.5), m - 1);
      const shape = tube ? TUBE : profileAt(code, 0, m, owner, u);
      let join = j > 0;
      if (!tube && owner > 0 && u === owner - 0.5) {
        const before = profileAt(code, 0, m, owner - 1, u);
        if (walled(before, shape)) {
          const larger = area(before) > area(shape) ? owner - 1 : owner, facing = larger < owner ? 1 : -1;
          ring(j, before, owner - 1, 0, true);
          ring(j, before, larger, facing, false);
          ring(j, shape, larger, facing, true);
          join = false;
        }
      }
      ring(j, shape, owner, 0, join);
    }
    const endRing = v - P;

    // The caps: a centre and a copy of the end ring, facing −T at the start and +T at the end.
    for (const end of [0, 1]) {
      const j = end ? rings - 1 : 0, ring = end ? endRing : base, sign = end ? 1 : -1;
      const residue = end ? first + m - 1 : first, color = colors[residue];
      const nx = sign * tangent[j * 3], ny = sign * tangent[j * 3 + 1], nz = sign * tangent[j * 3 + 2];
      const centre = v;
      for (let i = -1; i < P; i++) {
        for (let c = 0; c < 3; c++) {
          outPositions[v * 3 + c] = i < 0 ? curve[j * 3 + c] : outPositions[(ring + i) * 3 + c];
        }
        outNormals[v * 3] = nx;
        outNormals[v * 3 + 1] = ny;
        outNormals[v * 3 + 2] = nz;
        outColors[v] = color;
        outResidues[v] = residue;
        v++;
      }
      for (let i = 0; i < P; i++) {
        const rim = centre + 1 + i, rimNext = centre + 1 + ((i + 1) % P);
        triangle(centre, end ? rim : rimNext, end ? rimNext : rim);
      }
    }
  }

  return { positions: outPositions, normals: outNormals, colors: outColors, residues: outResidues, indices, drawn,
    atomResidues: scene.residueIndex };
}
