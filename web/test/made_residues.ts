// Scenes of residues made by hand, for the tests of the sequence: sequence.test.ts, sequence_strip.test.ts. No test of its own.
import type { Scene } from "../src/core/scene.ts";

/** A residue: its name, letter and number (with its insertion code), whether its backbone goes on from the one before, its
 * object, and how far (Å) from its place it is put. Protein, but a name of LIGANDS or of IONS; one of CAPS has no CA. */
export interface Made { name: string; letter?: string; number: number; code?: string; follows?: boolean; object?: number;
  away?: number }
const LIGANDS = ["HEM", "BEN"], IONS = ["ZN"], CAPS = ["ACE", "NME"];

/** A run of glycines, or of `name`: from one number to another, each joined to the one before. */
export const run = (letter: string, from: number, to: number, more: Partial<Made> = {}): Made[] =>
  Array.from({ length: to - from + 1 }, (_, k) => ({ name: "GLY", letter, number: from + k, follows: k > 0, ...more }));

/** A scene of these, three atoms each (N, CA or a cap's CH3, C), 3.8 Å apart. */
export function sceneOf(made: Made[], objects?: string[]): Scene {
  const n = made.length * 3, tables = { atoms: ["N", "CA", "C", "CH3"], residues: [...new Set(made.map((r) => r.name))],
    chains: [...new Set(made.map((r) => r.letter ?? ""))] };
  const bonds = made.flatMap((r, k) => [k * 3, k * 3 + 1, k * 3 + 1, k * 3 + 2, ...(r.follows ? [k * 3 - 1, k * 3] : [])]);
  const category = ({ name }: Made) => (LIGANDS.includes(name) ? 2 : IONS.includes(name) ? 3 : 1);
  return {
    header: { format: "vitrall-scene", version: 2, title: "made", atoms: n, bonds: bonds.length / 2, residues: made.length,
      bounds: [[0, 0, 0], [1, 1, 1]], box: null, categories: ["other", "protein", "ligand", "ion"], names: tables, arrays: {},
      ...(objects ? { objects } : {}) },
    positions: Float32Array.from({ length: n * 3 }, (_, k) => (k % 3 === 0 ? k / 9 * 3.8 + (made[Math.floor(k / 9)].away ?? 0) : 0)),
    elements: Uint8Array.from({ length: n }, (_, i) => (i % 3 === 0 ? 7 : 6)),
    categories: Uint8Array.from({ length: n }, (_, i) => category(made[Math.floor(i / 3)])),
    radii: new Float32Array(n).fill(1.7), residueIndex: Uint32Array.from({ length: n }, (_, i) => Math.floor(i / 3)),
    bonds: Uint32Array.from(bonds),
    atomNames: Uint16Array.from({ length: n }, (_, i) => (i % 3 === 1 && CAPS.includes(made[Math.floor(i / 3)].name) ? 3 : i % 3)),
    residueNames: Uint16Array.from(made, (r) => tables.residues.indexOf(r.name)),
    residueChains: Uint16Array.from(made, (r) => tables.chains.indexOf(r.letter ?? "")),
    residueNumbers: Int32Array.from(made, (r) => r.number),
    ...(made.some((r) => r.code) ? { insertions: Uint8Array.from(made, (r) => r.code?.charCodeAt(0) ?? 0) } : {}),
    ...(objects ? { residueOwners: Uint16Array.from(made, (r) => r.object ?? 0),
      atomOwners: Uint16Array.from({ length: n }, (_, i) => made[Math.floor(i / 3)].object ?? 0) } : {}),
  } as Scene;
}
