// Docking poses: the receptor and one pose drawn together, the list's order, what its titles have alike, its label and
// its framing.
import { coordinationOf } from "./coordination.ts";
import type { Vec3 } from "./math.ts";
import { componentsOf, indexArray, insertionsOf, type Scene } from "./scene.ts";

/** One pose as /api/poses/NAME lists it. */
export interface PoseInfo {
  index: number;
  title: string;
  score: number | null;
  atoms: number;
  properties: Record<string, unknown>;
}

/** What /api/poses/NAME returns: the poses in file order. */
export interface PoseList {
  name: string;
  count: number;
  receptor: boolean;
  poses: PoseInfo[];
}

export type PoseOrder = "file" | "score";

/** The receptor's atoms then the pose's, as one scene; neither input is modified. */
export function combineScenes(receptor: Scene, pose: Scene): Scene {
  const n = receptor.header.atoms, m = pose.header.atoms;
  const positions = new Float32Array((n + m) * 3);
  positions.set(receptor.positions.subarray(0, n * 3));
  positions.set(pose.positions.subarray(0, m * 3), n * 3);
  const elements = new Uint8Array(n + m);
  elements.set(receptor.elements.subarray(0, n));
  elements.set(pose.elements.subarray(0, m), n);
  const categories = new Uint8Array(n + m);
  categories.set(receptor.categories.subarray(0, n));
  categories.set(pose.categories.subarray(0, m), n);
  const radii = new Float32Array(n + m);
  radii.set(receptor.radii.subarray(0, n));
  radii.set(pose.radii.subarray(0, m), n);
  const residueIndex = new Uint32Array(n + m);
  residueIndex.set(receptor.residueIndex.subarray(0, n));
  const residues = receptor.header.residues;
  for (let i = 0; i < m; i++) residueIndex[n + i] = pose.residueIndex[i] + residues;
  const b = receptor.header.bonds * 2, c = pose.header.bonds * 2;
  const bonds = new Uint32Array(b + c);
  bonds.set(receptor.bonds.subarray(0, b));
  for (let i = 0; i < c; i++) bonds[b + i] = pose.bonds[i] + n;
  const [rlo, rhi] = receptor.header.bounds, [plo, phi] = pose.header.bounds;
  const lo: Vec3 = [0, 1, 2].map((k) => Math.min(rlo[k], plo[k])) as Vec3;
  const hi: Vec3 = [0, 1, 2].map((k) => Math.max(rhi[k], phi[k])) as Vec3;
  // Names: each table is the receptor's, then the pose's names it lacks; the pose's indices point into it.
  const rn = receptor.header.names, pn = pose.header.names;
  const p = pose.header.residues;
  const atomTable = mergeTable(rn.atoms, pn.atoms);
  const residueTable = mergeTable(rn.residues, pn.residues);
  const chainTable = mergeTable(rn.chains, pn.chains);
  const atomNames = concatIndices(atomTable, receptor.atomNames.subarray(0, n), pose.atomNames.subarray(0, m));
  const residueNames = concatIndices(residueTable, receptor.residueNames.subarray(0, residues),
    pose.residueNames.subarray(0, p));
  const residueChains = concatIndices(chainTable, receptor.residueChains.subarray(0, residues),
    pose.residueChains.subarray(0, p));
  const residueNumbers = new Int32Array(residues + p);
  residueNumbers.set(receptor.residueNumbers.subarray(0, residues));
  residueNumbers.set(pose.residueNumbers.subarray(0, p), residues);
  return {
    header: { ...receptor.header, atoms: n + m, bonds: (b + c) / 2, residues: residues + p,
      bounds: [lo, hi], names: { atoms: atomTable.names, residues: residueTable.names, chains: chainTable.names },
      ...componentsOf([receptor, pose]) },
    positions, elements, categories, radii, residueIndex, bonds, atomNames, residueNames, residueChains, residueNumbers,
    ...insertionsOf([receptor, pose], residues + p, (k, r) => (k === 0 ? r : residues + r)),
    ...coordinationOf([receptor, pose], (k, i) => (k === 0 ? i : n + i)),
  };
}

/** The receptor's table followed by the pose's entries it lacks, and where each pose entry went in it. */
function mergeTable(receptor: readonly string[], pose: readonly string[]): { names: string[]; remap: number[] } {
  const names = [...receptor];
  const at = new Map<string, number>();
  names.forEach((name, k) => {
    if (!at.has(name)) at.set(name, k);
  });
  const remap = pose.map((name) => {
    let k = at.get(name);
    if (k === undefined) {
      k = names.length;
      at.set(name, k);
      names.push(name);
    }
    return k;
  });
  return { names, remap };
}

/** The receptor's indices then the pose's remapped, in an array sized for the merged table. */
function concatIndices(table: { names: string[]; remap: number[] }, receptor: Uint16Array | Uint32Array,
                       pose: Uint16Array | Uint32Array): Uint16Array | Uint32Array {
  const out = indexArray(table.names.length, receptor.length + pose.length);
  out.set(receptor);
  for (let i = 0; i < pose.length; i++) out[receptor.length + i] = table.remap[pose[i]];
  return out;
}

/** The file indices of the poses in the list's order: file order, or ascending score with unscored poses last. */
export function poseOrder(poses: readonly { score: number | null }[], mode: PoseOrder): number[] {
  const order = poses.map((_, k) => k);
  if (mode === "score") {
    // Array.prototype.sort is stable: ties keep their file order.
    order.sort((a, b) => {
      const sa = poses[a].score, sb = poses[b].score;
      if (sa === null) return sb === null ? 0 : 1;
      if (sb === null) return -1;
      return sa - sb;
    });
  }
  return order;
}

/** What parts the words of a pose's title. */
const PARTS = " _.-";
/** After the words alike, a number and what follows it: what parts them, and the rest. */
const NUMBERED = /^([ _.-]+)\d+((?:[ _.-].*)?)$/s;

/**
 * How many letters all the titles begin with alike, up to the end of a word: what comes after them tells one from another.
 * Where only a number does, the word before it is not counted, so that it is read with it (' model 3', '_run3_0001'). 0 for
 * one title alone, for none alike, and where all are the same.
 */
export function alikeUntil(titles: readonly string[]): number {
  const [first = ""] = titles;
  if (titles.every((title) => title === first)) return 0;
  let alike = first.length;
  for (const title of titles) while (!title.startsWith(first.slice(0, alike))) alike--;
  /** The last end of a word of every title within its first `n` letters, 0 for none. */
  const lastEnd = (n: number): number => {
    while (n > 0 && (PARTS.includes(first[n - 1]) || titles.some((t) => n < t.length && !PARTS.includes(t[n])))) n--;
    return n;
  };
  const until = lastEnd(alike);
  if (until === 0) return 0;
  const [one, ...others] = titles.map((title) => NUMBERED.exec(title.slice(until)));
  const onlyNumber = one !== null && others.every((other) => other?.[1] === one[1] && other[2] === one[2]);
  return onlyNumber ? lastEnd(until - 1) : until;
}

/** "pose 1 / 9 · title · -6.10", without the title when it is empty and without the score when there is none. */
export function poseLabel(k: number, count: number, pose: { title: string; score: number | null }): string {
  const parts = [`pose ${k + 1} / ${count}`];
  if (pose.title) parts.push(pose.title);
  if (pose.score !== null) parts.push(pose.score.toFixed(2));
  return parts.join(" · ");
}

/** The bounds of all the scene's atoms, grown by pad Å on each side. */
export function poseBox(scene: Scene, pad: number): [Vec3, Vec3] {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < scene.header.atoms; i++) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], scene.positions[i * 3 + k]);
      hi[k] = Math.max(hi[k], scene.positions[i * 3 + k]);
    }
  }
  return [[lo[0] - pad, lo[1] - pad, lo[2] - pad], [hi[0] + pad, hi[1] + pad, hi[2] + pad]];
}
