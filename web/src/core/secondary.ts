// Secondary structure of a scene's protein residues, after Kabsch & Sander's DSSP (1983): backbone hydrogen bonds by
// their electrostatic energy, n-turns and helices from them, then bridges and the ladders they make.
//
// One code per residue: 0 none (not protein, or missing backbone), 1 helix (α, 3₁₀ or π), 2 sheet, 3 coil.
//
// - Backbone: a residue's N, CA, C and O are its atoms of those names (the first of each name); a residue with an atom
//   of the category protein but lacking any of them, or with one whose position is not finite, is code 0, as is every
//   residue with no protein atom.
// - Peptide links: residues i−1 and i (in the scene's order of residues), both with a backbone, are linked when
//   C(i−1)–N(i) < 2.5 Å.
// - Hydrogens: the amide H of a linked residue i is at N(i) + unit(C(i−1) − O(i−1)); an unlinked residue has no H and
//   donates no hydrogen bond.
// - Hydrogen bond from C=O(i) to N–H(j), |i − j| ≥ 2: E = 0.084 · 332 · (1/r(O,N) + 1/r(C,H) − 1/r(O,H) − 1/r(C,N))
//   kcal/mol, a bond when E < −0.5. Candidates are pairs with r(O,N) < 5.2 Å, found through a cell grid of the O atoms
//   searched around each N; only atoms with finite positions take part.
// - n-turn at i (n = 3, 4, 5): a bond from C=O(i) to N–H(i+n), with i … i+n all linked.
// - Helices: consecutive 4-turns at i−1 and i make i … i+3 α-helix; then two consecutive 3-turns make i … i+2 3₁₀-helix,
//   when none of those residues is α yet; then two consecutive 5-turns make i … i+4 π-helix, when none of those is α
//   or 3₁₀ yet. All three are code 1.
// - Bridges between i and j, |i − j| ≥ 3:
//   parallel when Hbond(i−1 → j) and Hbond(j → i+1), or Hbond(j−1 → i) and Hbond(i → j+1);
//   antiparallel when Hbond(i → j) and Hbond(j → i), or Hbond(i−1 → j+1) and Hbond(j−1 → i+1);
//   Hbond(a → b) is C=O(a) to N–H(b). The neighbours i−1, i+1 (j−1, j+1) a pattern names are the residues linked to
//   i (j): across a break in the chain there is no neighbour, and a pattern that needs one does not hold.
// - Ladders: consecutive bridges of the same kind, (i, j) and (i+1, j+1) parallel, (i, j) and (i+1, j−1)
//   antiparallel, the neighbours again linked ones. The residues of ladders of two or more bridges are sheet (code 2), unless already helix; an isolated
//   bridge is coil.
// - Coil: every other protein residue with a backbone is code 3.
// - Objects: in a composed scene (header.blocks), residues of two blocks are never linked and never hydrogen-bonded:
//   each object's structure is its own, so an object laid over another (a copy over its source) changes neither.
//
// The result is computed once per scene object (from the positions it has then) and cached. A session's compositions
// keep their residues' codes by block (KeptStructure): a block's codes are computed once, when first read, on the scene
// its atoms were first in, whole (the object's own scene, its codes if read before), else from its own atoms' positions,
// and kept with its id (the id of the object its atoms were first in, core/layout.ts), each residue's by the index it
// was first at there; every composition after, an object added, closed or copied, a move, takes for each residue of a
// block the code kept for it, whatever frame is shown then; a block computed reads no other block's positions. A scene
// reads the codes kept as it was taken. They are computed again only when that object's scene is replaced (forget: a
// pose shown), never for a frame; a move reads them first, so that none is computed on a fragment left.
import { type LaidObject, layoutOf, NONE } from "./layout.ts";
import type { Block, Scene } from "./scene.ts";

/** The codes of secondaryStructure. */
export const SS_NONE = 0, SS_HELIX = 1, SS_SHEET = 2, SS_COIL = 3;

/** In a KeptStructure: a residue of no code kept. */
const UNKNOWN = 0xff;

/** Each scene's codes, computed once per scene. */
const CODES = new WeakMap<Scene, Uint8Array>();

/** Each scene a store took (KeptStructure.take): its codes are read through that store, block by block. */
const KEPT = new WeakMap<Scene, KeptStructure>();

/** 0.084 · 332 kcal/mol Å: DSSP's charges (±0.42e, ±0.20e) times the electrostatic factor. */
const ENERGY = 0.084 * 332;
/** A hydrogen bond: E below this (kcal/mol). */
const BOND = -0.5;
/** Candidate pairs: O–N closer than this (Å). */
const CUTOFF = 5.2;
/** Peptide link: C(i−1)–N(i) closer than this (Å). */
const LINK = 2.5;
/** Cells of the grid at most this many: a larger grid gets larger cells. */
const MAX_CELLS = 1 << 21;

/** The backbone atoms, in this order, as slots of a residue. */
const BACKBONE = ["N", "CA", "C", "O"] as const;
const N = 0, C = 2, O = 3;

/** One code per residue of the scene: 0 none, 1 helix, 2 sheet, 3 coil (see the comment at the top). */
export function secondaryStructure(scene: Scene): Uint8Array {
  const cached = CODES.get(scene);
  if (cached) return cached;
  const codes = KEPT.get(scene)?.codesOf(scene) ?? compute(scene);
  CODES.set(scene, codes);
  return codes;
}

/**
 * The codes of a session's residues, kept by the id of the object their atoms were first in (a block's id,
 * core/layout.ts), so that they follow their residues from one composition to the next. Pure of the session: it knows
 * scenes and ids only.
 */
export class KeptStructure {
  /** Per id, per index a residue was first at in that object, the code kept for it (UNKNOWN: none yet). */
  readonly #codes = new Map<number, Uint8Array>();
  /** The objects of each scene taken, when given. */
  readonly #objects = new WeakMap<Scene, readonly LaidObject[]>();
  /** Per scene taken, the codes kept by id as it was taken: what it reads, even read after an id was forgotten. */
  readonly #taken = new WeakMap<Scene, ReadonlyMap<number, Uint8Array>>();
  /** The scene taken last: only reading its codes keeps those of a block computed (an earlier one is no longer shown). */
  #latest: Scene | null = null;

  /**
   * Have the scene's codes, when first read, be for each residue of a block of an id the code kept for where it was
   * first (its index in the object of that id) when the scene was taken, whatever is forgotten since; a block with a
   * residue of none kept, or of no id, has its codes computed then (#fresh): on the scene its atoms were first in,
   * whole, when an object holds its own atoms (its own scene, read before or now), else from the block's own atoms'
   * positions alone; those of the residues with none kept are kept. `objects`, the objects composed into it
   * (core/layout.ts), say where each residue was first; the scene of a single object holding its own atoms (one
   * installed as it came, whatever its blocks) is that object's one block. Codes already cached for the scene are kept
   * now for the residues that have none.
   */
  take(scene: Scene, objects?: readonly LaidObject[]): void {
    this.#latest = scene;
    KEPT.set(scene, this);
    if (objects) this.#objects.set(scene, objects);
    const cached = CODES.get(scene), parts = cached && this.#parts(scene);
    if (parts) this.#keep(parts, cached);
    this.#taken.set(scene, new Map(this.#codes));
  }

  /** Forget the codes kept for that id (its object's scene replaced): computed again when a scene with its block is
   * first read. */
  forget(id: number): void {
    this.#codes.delete(id);
  }

  /** The codes of a scene taken, as take says (what secondaryStructure reads for it): computed as any scene's when its
   * blocks do not cover its residues. */
  codesOf(scene: Scene): Uint8Array {
    const parts = this.#parts(scene);
    if (!parts) return compute(scene);
    const codes = new Uint8Array(scene.header.residues), taken = this.#taken.get(scene) ?? this.#codes;
    for (const { block, firsts } of parts) {
      const kept = block.id === undefined ? undefined : taken.get(block.id);
      let fresh: Uint8Array | null = null; // the block's own, computed once when a residue of it has none kept
      firsts.forEach((f, r) => {
        const code = kept && f < kept.length ? kept[f] : UNKNOWN;
        codes[block.residueStart + r] = code !== UNKNOWN ? code : (fresh ??= this.#fresh(scene, block, firsts))[r];
      });
    }
    if (scene === this.#latest) this.#keep(parts, codes);
    return codes;
  }

  /** The codes of the block's residues, computed: on the scene its atoms were first in, whole, when an object of the
   * scene holds its own atoms first there (the scene itself, for a single one installed as it came; else its own
   * scene, its codes cached if read before); else on the block alone. */
  #fresh(scene: Scene, block: Block, firsts: Uint32Array): Uint8Array {
    const own = this.#objects.get(scene)?.find((o) => o.id === block.id && !o.firstIn);
    if (!own) return compute(scene, block);
    const whole = own.scene === scene ? compute(scene) : secondaryStructure(own.scene);
    return Uint8Array.from(firsts, (f) => whole[f] ?? SS_NONE);
  }

  /** The scene's blocks, each with where its residues were first (their indices in the object of its id); null when
   * the blocks do not cover its residues. A single object holding its own atoms is one block, of its id. */
  #parts(scene: Scene): { block: Block; firsts: Uint32Array }[] | null {
    const { residues: R, atoms } = scene.header, objects = this.#objects.get(scene);
    const own = objects?.length === 1 && !objects[0].firstIn && objects[0].scene.header.atoms === atoms
      && objects[0].scene.header.residues === R ? objects[0] : null;
    const blocks = own ? [{ start: 0, atoms, residueStart: 0, residues: R, id: own.id }] : scene.header.blocks ?? [];
    if (blocks.length === 0 || blocks.reduce((sum, b) => sum + b.residues, 0) !== R) return null;
    // Per residue of the scene, the index it was first at, when an object holds atoms first in another (a move).
    let firsts: Uint32Array | null = null;
    if (objects?.some((o) => o.firstIn)) {
      const layout = layoutOf(objects);
      if (layout.residues !== R) return null;
      const at = firsts = new Uint32Array(R);
      objects.forEach((o, k) => {
        for (let r = 0; r < o.scene.header.residues; r++) {
          const c = layout.residueOf(k, r);
          if (c !== NONE) at[c] = o.firstIn ? o.firstIn.residues.indices[r] : r;
        }
      });
    }
    return blocks.map((block) => ({ block, firsts: firsts
      ? firsts.subarray(block.residueStart, block.residueStart + block.residues)
      : new Uint32Array(block.residues).map((_, r) => r) }));
  }

  /** Keep the codes of the residues of the blocks' ids that have none kept. */
  #keep(parts: readonly { block: Block; firsts: Uint32Array }[], codes: Uint8Array): void {
    for (const { block, firsts } of parts) {
      if (block.id === undefined) continue;
      const old = this.#codes.get(block.id);
      const length = firsts.reduce((m, f) => Math.max(m, f + 1), old?.length ?? 0);
      const kept = old && old.length === length ? old : new Uint8Array(length).fill(UNKNOWN);
      if (kept !== old) {
        if (old) kept.set(old);
        this.#codes.set(block.id, kept);
      }
      firsts.forEach((f, r) => { if (kept[f] === UNKNOWN) kept[f] = codes[block.residueStart + r]; });
    }
  }
}

/** The codes of the scene's residues; with a block, of its residues alone, from its own atoms alone (the same codes:
 * residues of two blocks are never linked or bonded). */
function compute(scene: Scene, block?: Block): Uint8Array {
  const r0 = block?.residueStart ?? 0, R = block?.residues ?? scene.header.residues;
  const a0 = block?.start ?? 0, n = block ? block.start + block.atoms : scene.header.atoms;
  const p = scene.positions, index = scene.residueIndex;
  const codes = new Uint8Array(R);
  if (R === 0) return codes;

  // The protein residues, and the first atom of each backbone name in each residue.
  const ids = BACKBONE.map((name) => scene.header.names.atoms.indexOf(name));
  const proteinCategory = scene.header.categories.indexOf("protein");
  const protein = new Uint8Array(R);
  const atomOf = new Int32Array(R * 4).fill(-1);
  for (let i = a0; i < n; i++) {
    const r = index[i] - r0;
    if (r < 0 || r >= R) continue;
    if (proteinCategory >= 0 && scene.categories[i] === proteinCategory) protein[r] = 1;
    const name = scene.atomNames[i];
    for (let s = 0; s < 4; s++) {
      if (name === ids[s] && atomOf[r * 4 + s] < 0) atomOf[r * 4 + s] = i;
    }
  }
  /** Coordinate k of the backbone atom in slot s of residue r. */
  const at = (r: number, s: number, k: number) => p[atomOf[r * 4 + s] * 3 + k];
  const finite = (r: number, s: number) =>
    Number.isFinite(at(r, s, 0)) && Number.isFinite(at(r, s, 1)) && Number.isFinite(at(r, s, 2));
  // A backbone: all four atoms present, at finite positions.
  const backbone = new Uint8Array(R);
  for (let r = 0; r < R; r++) {
    let complete = protein[r] === 1;
    for (let s = 0; s < 4 && complete; s++) complete = atomOf[r * 4 + s] >= 0 && finite(r, s);
    backbone[r] = complete ? 1 : 0;
  }

  // Each residue's block, in a composed scene (all 0 otherwise, or for a block alone): residues of two blocks are never
  // linked or bonded.
  const objectOf = new Int32Array(R);
  if (!block) (scene.header.blocks ?? []).forEach((b, k) => objectOf.fill(k, b.residueStart, Math.min(b.residueStart + b.residues, R)));

  // Peptide links (linked[i]: residues i−1 and i) and the amide hydrogens of linked residues.
  const linked = new Uint8Array(R);
  const hydrogen = new Float64Array(R * 3).fill(NaN);
  const donor = new Uint8Array(R);
  for (let r = 1; r < R; r++) {
    if (!backbone[r] || !backbone[r - 1] || objectOf[r] !== objectOf[r - 1]) continue;
    const dx = at(r - 1, C, 0) - at(r, N, 0), dy = at(r - 1, C, 1) - at(r, N, 1), dz = at(r - 1, C, 2) - at(r, N, 2);
    if (!(dx * dx + dy * dy + dz * dz < LINK * LINK)) continue;
    linked[r] = 1;
    const ux = at(r - 1, C, 0) - at(r - 1, O, 0), uy = at(r - 1, C, 1) - at(r - 1, O, 1);
    const uz = at(r - 1, C, 2) - at(r - 1, O, 2);
    const length = Math.hypot(ux, uy, uz);
    const hx = at(r, N, 0) + ux / length, hy = at(r, N, 1) + uy / length, hz = at(r, N, 2) + uz / length;
    if (Number.isFinite(hx) && Number.isFinite(hy) && Number.isFinite(hz)) {
      hydrogen[r * 3] = hx;
      hydrogen[r * 3 + 1] = hy;
      hydrogen[r * 3 + 2] = hz;
      donor[r] = 1;
    }
  }

  // The hydrogen bonds: acceptors (C=O) in a grid of their O, each donor (N–H) looking around its N.
  const acceptors: number[] = [];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let r = 0; r < R; r++) {
    if (!backbone[r] || !finite(r, O) || !finite(r, C)) continue;
    acceptors.push(r);
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], at(r, O, k));
      hi[k] = Math.max(hi[k], at(r, O, k));
    }
  }
  const bonds: number[] = []; // pairs acceptor, donor
  const bonded = new Set<number>(); // acceptor * R + donor
  if (acceptors.length > 0) {
    let cell = CUTOFF * (1 + 1e-6);
    const dims = () => [0, 1, 2].map((k) => Math.floor((hi[k] - lo[k]) / cell) + 1);
    let [nx, ny, nz] = dims();
    while (nx * ny * nz > MAX_CELLS) {
      cell *= 1.25;
      [nx, ny, nz] = dims();
    }
    const cellOf = (v: number, k: number) => Math.floor((v - lo[k]) / cell);
    // The acceptors sorted by cell (a counting sort): cell c holds sorted[start[c] .. start[c + 1]).
    const start = new Int32Array(nx * ny * nz + 1);
    const cells = acceptors.map((r) => (cellOf(at(r, O, 0), 0) * ny + cellOf(at(r, O, 1), 1)) * nz + cellOf(at(r, O, 2), 2));
    for (const c of cells) start[c + 1]++;
    for (let c = 0; c < nx * ny * nz; c++) start[c + 1] += start[c];
    const fill = start.slice(0, -1), sorted = new Int32Array(acceptors.length);
    acceptors.forEach((r, k) => (sorted[fill[cells[k]]++] = r));

    for (let j = 0; j < R; j++) {
      if (!donor[j] || !finite(j, N)) continue;
      const x = at(j, N, 0), y = at(j, N, 1), z = at(j, N, 2);
      if (!(x >= lo[0] - CUTOFF && x <= hi[0] + CUTOFF && y >= lo[1] - CUTOFF && y <= hi[1] + CUTOFF &&
        z >= lo[2] - CUTOFF && z <= hi[2] + CUTOFF)) continue;
      const hx = hydrogen[j * 3], hy = hydrogen[j * 3 + 1], hz = hydrogen[j * 3 + 2];
      const cx = cellOf(x, 0), cy = cellOf(y, 1), cz = cellOf(z, 2);
      const x0 = Math.max(cx - 1, 0), x1 = Math.min(cx + 1, nx - 1);
      const y0 = Math.max(cy - 1, 0), y1 = Math.min(cy + 1, ny - 1);
      const z0 = Math.max(cz - 1, 0), z1 = Math.min(cz + 1, nz - 1);
      for (let a = x0; a <= x1; a++) {
        for (let b = y0; b <= y1; b++) {
          const row = (a * ny + b) * nz;
          for (let k = start[row + z0], e = start[row + z1 + 1]; k < e; k++) {
            const i = sorted[k];
            if (Math.abs(i - j) < 2 || objectOf[i] !== objectOf[j]) continue;
            const ox = at(i, O, 0), oy = at(i, O, 1), oz = at(i, O, 2);
            const on = Math.hypot(ox - x, oy - y, oz - z);
            if (!(on < CUTOFF)) continue;
            const ccx = at(i, C, 0), ccy = at(i, C, 1), ccz = at(i, C, 2);
            const ch = Math.hypot(ccx - hx, ccy - hy, ccz - hz);
            const oh = Math.hypot(ox - hx, oy - hy, oz - hz);
            const cn = Math.hypot(ccx - x, ccy - y, ccz - z);
            const energy = ENERGY * (1 / on + 1 / ch - 1 / oh - 1 / cn);
            if (energy < BOND) {
              bonds.push(i, j);
              bonded.add(i * R + j);
            }
          }
        }
      }
    }
  }
  /** Hbond(a → b): a bond from C=O(a) to N–H(b). */
  const hbond = (a: number, b: number) => a >= 0 && b >= 0 && a < R && b < R && bonded.has(a * R + b);

  // n-turns: turn[n][i] for a bond C=O(i) → N–H(i+n) with i … i+n all linked.
  const turn: Record<number, Uint8Array> = { 3: new Uint8Array(R), 4: new Uint8Array(R), 5: new Uint8Array(R) };
  for (let b = 0; b < bonds.length; b += 2) {
    const i = bonds[b], span = bonds[b + 1] - i;
    if (span < 3 || span > 5) continue;
    let chained = true;
    for (let k = i + 1; k <= i + span && chained; k++) chained = linked[k] === 1;
    if (chained) turn[span][i] = 1;
  }

  // Helices: α first, then 3₁₀ and π on the residues not yet assigned.
  const helix = new Uint8Array(R); // 0 none, else the n of its turns
  for (let i = 1; i < R; i++) {
    if (turn[4][i - 1] && turn[4][i]) for (let k = i; k <= i + 3; k++) helix[k] = 4;
  }
  for (const [span, free] of [[3, [0, 3]], [5, [0, 5]]] as [number, number[]][]) {
    for (let i = 1; i < R; i++) {
      if (!turn[span][i - 1] || !turn[span][i]) continue;
      let empty = true;
      for (let k = i; k < i + span && empty; k++) empty = free.includes(helix[k]);
      if (empty) for (let k = i; k < i + span; k++) helix[k] = span;
    }
  }

  /** The residue before r and the one after it in the chain: the linked neighbour, or −1 across a break or an end. */
  const before = (r: number) => (r >= 1 && r < R && linked[r] ? r - 1 : -1);
  const after = (r: number) => (r >= 0 && r + 1 < R && linked[r + 1] ? r + 1 : -1);

  // Bridges, from the pairs the bonds can make (each pattern has at least one bond, and is symmetric in i and j).
  const parallel = new Set<number>(), antiparallel = new Set<number>();
  const consider = (a: number, b: number) => {
    const i = Math.min(a, b), j = Math.max(a, b);
    if (j - i < 3 || i < 0 || j >= R) return;
    const key = i * R + j;
    const i0 = before(i), i1 = after(i), j0 = before(j), j1 = after(j);
    if ((hbond(i0, j) && hbond(j, i1)) || (hbond(j0, i) && hbond(i, j1))) parallel.add(key);
    if ((hbond(i, j) && hbond(j, i)) || (hbond(i0, j1) && hbond(j0, i1))) antiparallel.add(key);
  };
  /** Whether the pair (a, b), in either order, is in this set of bridges (false when either is −1). */
  const bridged = (set: Set<number>, a: number, b: number) =>
    a >= 0 && b >= 0 && set.has(Math.min(a, b) * R + Math.max(a, b));
  for (let b = 0; b < bonds.length; b += 2) {
    const a = bonds[b], d = bonds[b + 1];
    consider(a + 1, d); // Hbond(i−1 → j), or Hbond(j−1 → i)
    consider(a, d); // Hbond(i → j)
    consider(a + 1, d - 1); // Hbond(i−1 → j+1)
  }

  // Ladders: a bridge with a consecutive bridge of its kind, along the links; their residues are sheet.
  const sheet = new Uint8Array(R);
  for (const key of parallel) {
    const i = Math.floor(key / R), j = key - i * R;
    if (bridged(parallel, after(i), after(j)) || bridged(parallel, before(i), before(j))) sheet[i] = sheet[j] = 1;
  }
  for (const key of antiparallel) {
    const i = Math.floor(key / R), j = key - i * R;
    if (bridged(antiparallel, after(i), before(j)) || bridged(antiparallel, before(i), after(j))) {
      sheet[i] = sheet[j] = 1;
    }
  }

  for (let r = 0; r < R; r++) {
    if (!backbone[r]) continue;
    codes[r] = helix[r] ? SS_HELIX : sheet[r] ? SS_SHEET : SS_COIL;
  }
  return codes;
}
