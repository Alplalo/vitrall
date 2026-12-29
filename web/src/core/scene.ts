// Reads the binary scene the Python core sends (see src/vitrall/scene.py for the layout).

/**
 * Where atoms were first placed in a composed scene, those first in one object (core/layout.ts): a run of atoms and a
 * run of residues, each following the previous block's. Structure (chains, secondary structure, gradients) reads the
 * blocks; which object an atom is of is its owner (Scene.atomOwners), which may differ.
 */
export interface Block {
  /** Its first atom. */
  start: number;
  atoms: number;
  /** Its first residue. */
  residueStart: number;
  residues: number;
  /** The id of the object its atoms were first in; absent in a scene composed of objects of no known id. */
  id?: number;
}

export interface SceneHeader {
  format: string;
  version: number;
  title: string;
  atoms: number;
  bonds: number;
  residues: number;
  bounds: [[number, number, number], [number, number, number]];
  box: number[] | null;
  categories: string[];
  /** The distinct atom names, residue names and chains, each in order of first appearance. */
  names: { atoms: string[]; residues: string[]; chains: string[] };
  arrays: Record<string, { offset: number; dtype: string; shape: number[] }>;
  /** Present for a file of several models: how many it has. The scene is the first. */
  models?: number;
  /** Present when the file has atoms at other locations than those read: how many of them are not in the scene. */
  elsewhere?: number;
  /** Present when atoms of the file cannot be read: how many are not in the scene, and the line of the first. */
  unread?: [number, number];
  /** Present when the file has a record of a ligand of it: by residue name, how many hydrogens each heavy atom has, by the
   * atom's name, zeros too. It says so of what is drawn without them. */
  components?: Record<string, Record<string, number>>;
  /** Present for a trajectory, whose positions are those of frame 0: its frame count, and the time (ps) of
   * frame 0, null when the file has no times. The other times come with their frames (core/frames.ts). */
  trajectory?: { frames: number; time: number | null };
  /** Present for the scene of a poses entry (its receptor, or its first pose when there is none). */
  poses?: { count: number; receptor: boolean };
  /** Present for the scene of one pose. */
  pose?: { index: number; title: string; score: number | null; properties: Record<string, unknown> };
  /** Present for a composed scene (core/objects.ts): its objects' names, in order. */
  objects?: string[];
  /** Present for a composed scene: its blocks, one per id atoms were first in, in order (core/layout.ts); block k is
   * object k's while every object holds its own atoms. */
  blocks?: Block[];
}

export interface Scene {
  header: SceneHeader;
  positions: Float32Array; // n * 3
  elements: Uint8Array;
  categories: Uint8Array;
  radii: Float32Array;
  residueIndex: Uint32Array;
  bonds: Uint32Array; // m * 2
  /** Present for a structure whose metals are bonded to other residues: their pairs, not among `bonds`, drawn as those
   * are (core/coordination.ts). */
  coordination?: Uint32Array;
  /** Present for a calculation with bonds half made or half broken: their pairs, drawn dashed; not among `bonds`. */
  partial?: Uint32Array;
  /** Present for a calculation with bonds put by hand: their pairs, each in `bonds` or `partial` too, drawn however long. */
  asked?: Uint32Array;
  /** Per atom: its name's index in header.names.atoms. */
  atomNames: Uint16Array | Uint32Array;
  /** Per residue: its name's index in header.names.residues. */
  residueNames: Uint16Array | Uint32Array;
  /** Per residue: its chain's index in header.names.chains. */
  residueChains: Uint16Array | Uint32Array;
  /** Per residue: its number, as the file has it, without its insertion code (residueNumber writes both). */
  residueNumbers: Int32Array;
  /** Present when some residue has an insertion code, the letter after its number (221A): per residue, the code of that
   * character, 0 for none. */
  insertions?: Uint8Array;
  /** Present for a composed scene: per atom, the index in header.objects of the object it is of (its owner). */
  atomOwners?: Uint16Array | Uint32Array;
  /** Present for a composed scene: per residue, the index of the object it is of (a residue is never of two). */
  residueOwners?: Uint16Array | Uint32Array;
}

/** The names of an atom and of its residue. */
export interface AtomInfo {
  atom: string;
  residue: string;
  /** Without its insertion code: what is written is residueNumber's. */
  number: number;
  chain: string;
}

const VERSION = 2;

function view<T>(buffer: ArrayBuffer, header: SceneHeader, name: string, kind: string,
                 make: (b: ArrayBuffer, offset: number, length: number) => T): T {
  const spec = header.arrays[name];
  if (!spec) throw new Error(`scene has no array ${name}`);
  if (spec.dtype !== kind) throw new Error(`scene array ${name} is ${spec.dtype}, expected ${kind}`);
  const length = spec.shape.reduce((a, b) => a * b, 1);
  return make(buffer, spec.offset, length);
}

/** An index array: u2 or u4, as the header says. */
function indices(buffer: ArrayBuffer, header: SceneHeader, name: string): Uint16Array | Uint32Array {
  const spec = header.arrays[name];
  if (!spec) throw new Error(`scene has no array ${name}`);
  if (spec.dtype === "u2") return view(buffer, header, name, "u2", (b, o, n) => new Uint16Array(b, o, n));
  if (spec.dtype === "u4") return view(buffer, header, name, "u4", (b, o, n) => new Uint32Array(b, o, n));
  throw new Error(`scene array ${name} is ${spec.dtype}, expected u2 or u4`);
}

/** An index array of this length into a table of this many entries: u2 up to 65535 entries, u4 beyond. */
export function indexArray(entries: number, length: number): Uint16Array | Uint32Array {
  return entries <= 65535 ? new Uint16Array(length) : new Uint32Array(length);
}

/** Residue r's number as its file writes it, its insertion code after it: '221', '221A'. The one place that joins them. */
export function residueNumber(scene: Pick<Scene, "residueNumbers" | "insertions">, r: number): string {
  const code = scene.insertions?.[r];
  return code ? `${scene.residueNumbers[r]}${String.fromCharCode(code)}` : String(scene.residueNumbers[r]);
}

/**
 * The insertion codes of a scene made of others, as a field to spread into it (none without any): residue r of the k-th
 * part being residue `at(k, r)` of its `residues`, or left out when that is none of them.
 */
export function insertionsOf(parts: readonly Scene[], residues: number,
                             at: (part: number, residue: number) => number): Pick<Scene, "insertions"> {
  const insertions = new Uint8Array(residues);
  parts.forEach(({ header, insertions: codes }, k) => {
    for (let r = 0; codes && r < header.residues; r++) {
      const to = at(k, r);
      if (to >= 0 && to < residues) insertions[to] = codes[r];
    }
  });
  return insertions.some((code) => code !== 0) ? { insertions } : {};
}

/**
 * The records of the ligands of a scene made of others, as a field to spread into its header (none without any): those of
 * every part, but a name whose records differ, which two ligands have, is left out.
 */
export function componentsOf(parts: readonly Scene[]): Pick<SceneHeader, "components"> {
  const records = new Map<string, Record<string, number>>(), differ = new Set<string>();
  /** A record as a text, whatever the order of its atoms. */
  const text = (record: Record<string, number>) => JSON.stringify(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
  for (const { header } of parts) {
    for (const [name, record] of Object.entries(header.components ?? {})) {
      const before = records.get(name);
      if (before && text(before) !== text(record)) differ.add(name);
      records.set(name, before ?? record);
    }
  }
  if (records.size === 0) return {};
  return { components: Object.fromEntries([...records].filter(([name]) => !differ.has(name))) };
}

/** The names of atom i and of its residue. */
export function atomInfo(scene: Scene, i: number): AtomInfo {
  const names = scene.header.names;
  const r = scene.residueIndex[i];
  return {
    atom: names.atoms[scene.atomNames[i]],
    residue: names.residues[scene.residueNames[r]],
    number: scene.residueNumbers[r],
    chain: names.chains[scene.residueChains[r]],
  };
}

/** The index in scene.header.objects of the object atom i is of (its owner); -1 when the scene has no objects or i is
 * out of range. */
export function objectOf(scene: Scene, i: number): number {
  const owners = scene.atomOwners;
  if (!owners || !Number.isInteger(i) || i < 0 || i >= scene.header.atoms || i >= owners.length) return -1;
  return owners[i];
}

/** A mask of the scene's atoms, 1 on those of object k (header.objects[k]); all 0 when the scene has no objects. */
export function objectAtoms(scene: Scene, k: number): Uint8Array {
  const n = scene.header.atoms, mask = new Uint8Array(n), owners = scene.atomOwners;
  if (owners) for (let i = 0; i < n; i++) mask[i] = owners[i] === k ? 1 : 0;
  return mask;
}

/** A mask of the scene's residues, 1 on those of object k; all 0 when the scene has no objects. */
export function objectResidues(scene: Scene, k: number): Uint8Array {
  const n = scene.header.residues, mask = new Uint8Array(n), owners = scene.residueOwners;
  if (owners) for (let r = 0; r < n; r++) mask[r] = owners[r] === k ? 1 : 0;
  return mask;
}

/** "A:CYS 145 · SG": the residue of atom i as residueLabel writes it, then the atom's name. */
export function atomLabel(scene: Scene, i: number): string {
  return `${residueLabel(scene, i)} · ${atomInfo(scene, i).atom}`;
}

/**
 * The residue of atom i as the answers name it, "A:CYS 145": chain, residue name and number; no "A:" when the chain is
 * empty. When the scene has two or more objects, the atom's object name and a slash come first: "cage/A:TRP 6".
 */
export function residueLabel(scene: Scene, i: number): string {
  const { residue, chain } = atomInfo(scene, i);
  const label = `${chain ? `${chain}:` : ""}${residue} ${residueNumber(scene, scene.residueIndex[i])}`;
  const objects = scene.header.objects;
  if (!objects || objects.length < 2) return label;
  const k = objectOf(scene, i);
  return k >= 0 ? `${objects[k]}/${label}` : label;
}

export function decodeScene(buffer: ArrayBuffer): Scene {
  const bytes = new Uint8Array(buffer);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== "VTRL") throw new Error("not a vitrall scene");
  const words = new DataView(buffer);
  const version = words.getUint32(4, true);
  if (version !== VERSION) throw new Error(`scene version ${version}, expected ${VERSION}`);
  const size = words.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + size))) as SceneHeader;
  return {
    header,
    positions: view(buffer, header, "positions", "f4", (b, o, n) => new Float32Array(b, o, n)),
    elements: view(buffer, header, "elements", "u1", (b, o, n) => new Uint8Array(b, o, n)),
    categories: view(buffer, header, "categories", "u1", (b, o, n) => new Uint8Array(b, o, n)),
    radii: view(buffer, header, "radii", "f4", (b, o, n) => new Float32Array(b, o, n)),
    residueIndex: view(buffer, header, "residue_index", "u4", (b, o, n) => new Uint32Array(b, o, n)),
    bonds: view(buffer, header, "bonds", "u4", (b, o, n) => new Uint32Array(b, o, n)),
    ...(header.arrays.coordination
      ? { coordination: view(buffer, header, "coordination", "u4", (b, o, n) => new Uint32Array(b, o, n)) } : {}),
    atomNames: indices(buffer, header, "atom_names"),
    residueNames: indices(buffer, header, "residue_names"),
    residueChains: indices(buffer, header, "residue_chains"),
    residueNumbers: view(buffer, header, "residue_numbers", "i4", (b, o, n) => new Int32Array(b, o, n)),
    ...(header.arrays.insertions
      ? { insertions: view(buffer, header, "insertions", "u1", (b, o, n) => new Uint8Array(b, o, n)) } : {}),
  };
}
