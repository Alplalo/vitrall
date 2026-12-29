// Small scenes made by hand, for the tests of `figure`: figure_view.test.ts, contacts.test.ts, figure_ribbon.test.ts.
import type { Scene } from "../src/core/scene.ts";

export const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8, P: 15, S: 16, Fe: 26 };

/** An atom: its name, its element and where it is. */
export type Atom = [name: string, element: string, x: number, y: number, z?: number];
/** A residue: its name, its number, its category and its atoms. */
export type Residue = [name: string, number: number, category: string, ...atoms: Atom[]];
/** Two atoms by their places in the scene. */
export type Pair = [number, number];

/** A scene of these residues, all in chain A but those of `chains`. */
export function sceneOf(residues: readonly Residue[], bonds: readonly Pair[] = [], coordination: readonly Pair[] = [], chains: readonly string[] = []): Scene {
  const atoms = residues.flatMap(([, , category, ...own], r) => own.map(([name, element, x, y, z = 0]) => ({ r, category, name, element, at: [x, y, z] })));
  const names = [...new Set(atoms.map(({ name }) => name))], kinds = [...new Set(residues.map(([name]) => name))], n = atoms.length;
  const letters = [...new Set(["A", ...chains])];
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: bonds.length, residues: residues.length,
      bounds: [[-50, -50, -50], [50, 50, 50]], box: null, categories: CATEGORIES,
      names: { atoms: names, residues: kinds, chains: letters }, arrays: {} },
    positions: Float32Array.from(atoms.flatMap(({ at }) => at)), elements: Uint8Array.from(atoms, ({ element }) => ELEMENTS[element]),
    categories: Uint8Array.from(atoms, ({ category }) => CATEGORIES.indexOf(category)), radii: new Float32Array(n).fill(1.5),
    residueIndex: Uint32Array.from(atoms, ({ r }) => r), bonds: Uint32Array.from(bonds.flat()),
    atomNames: Uint16Array.from(atoms, ({ name }) => names.indexOf(name)),
    residueNames: Uint16Array.from(residues, ([name]) => kinds.indexOf(name)),
    residueChains: Uint16Array.from(residues, (_, r) => letters.indexOf(chains[r] ?? "A")),
    residueNumbers: Int32Array.from(residues, ([, number]) => number),
    ...(coordination.length > 0 ? { coordination: Uint32Array.from(coordination.flat()) } : {}),
  };
}
