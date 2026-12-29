// The ligands of a scene, one by one: each residue with atoms of the category `ligand`, said by name, chain and number, and
// the selection that takes it alone, which `list` writes of any residue (near_commands.ts). With it, how the panels say a
// residue, and whether a name can be written in a selection. Pure: no DOM and no GPU here.
import { atomInfo, objectOf, residueNumber, type Scene } from "../core/scene.ts";
import { NEVER_VALUES } from "../core/select.ts";

/** Whether a chain's, a residue's or an object's name is one value of the selection language that matches that name only:
 * no whitespace or parenthesis, no comma (a line's selection ends there), not ending in '*' (a prefix), and not one of the
 * words that are no value (NEVER_VALUES). */
export function writableName(name: string): boolean {
  return /^[^\s(),]+$/.test(name) && !name.endsWith("*") && !NEVER_VALUES.includes(name.toLowerCase());
}

/** The residue of atom i as the panels say it: 'BEN A 1', 'BEN 1' without a chain, and with several objects open its object
 * after it, 'BEN A 1 · trypsin'. */
export function residueSaid(scene: Scene, i: number): string {
  const { residue, chain } = atomInfo(scene, i), number = residueNumber(scene, scene.residueIndex[i]);
  const said = [residue, chain.trim(), number].filter(Boolean).join(" ");
  const { objects } = scene.header, k = objectOf(scene, i);
  return objects && objects.length > 1 && k >= 0 ? `${said} · ${objects[k]}` : said;
}

/** How many atoms each residue has, and its first one (0 for a residue without any). */
function residueAtoms(scene: Scene): { sizes: Uint32Array; firsts: Uint32Array } {
  const { atoms: n, residues } = scene.header, sizes = new Uint32Array(residues), firsts = new Uint32Array(residues);
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (r < residues && sizes[r]++ === 0) firsts[r] = i;
  }
  return { sizes, firsts };
}

/**
 * A selection of each of these residues, which have atoms: it takes all of the residue's and no other. By its name, chain
 * and number (`resn FAD and chain A and resi 501`, `and object NAME` with several objects), or through its first atom,
 * `byres index N`, when another residue has the same or one of them cannot be written.
 */
export function residueSelections(scene: Scene, wanted: readonly number[], { sizes, firsts } = residueAtoms(scene)): string[] {
  const { residues, names, objects } = scene.header;
  /** What names residue r, or null when a part of it cannot be written. */
  const written = (r: number): string | null => {
    const { residue, chain } = atomInfo(scene, firsts[r]), number = residueNumber(scene, r);
    const object = objects && objects.length > 1 ? objects[objectOf(scene, firsts[r])] ?? "" : null;
    if (scene.insertions?.[r] && !/[A-Za-z]$/.test(number)) return null; // a code `resi` does not read
    if (![residue, chain, ...(object === null ? [] : [object])].every(writableName)) return null;
    return `resn ${residue} and chain ${chain} and resi ${number}${object === null ? "" : ` and object ${object}`}`;
  };
  // How many residues each text names: only those of a number and a name wanted can be named by one.
  const numbers = new Set(wanted.map((r) => scene.residueNumbers[r]));
  const called = new Set(wanted.map((r) => names.residues[scene.residueNames[r]])), times = new Map<string, number>();
  if (wanted.length > 0) {
    for (let r = 0; r < residues; r++) {
      if (!numbers.has(scene.residueNumbers[r]) || sizes[r] === 0 || !called.has(names.residues[scene.residueNames[r]])) continue;
      const by = written(r);
      if (by !== null) times.set(by, (times.get(by) ?? 0) + 1);
    }
  }
  return wanted.map((r) => {
    const by = written(r);
    return by !== null && times.get(by) === 1 ? by : `byres index ${firsts[r]}`;
  });
}

/** A ligand: how it is said, how many atoms its residue has, and the selection that takes them and no other. */
export interface Ligand {
  readonly name: string;
  readonly atoms: number;
  readonly selection: string;
}

/** The ligands of the scene, in the order of its residues, each with its selection (residueSelections). */
export function ligandsOf(scene: Scene): Ligand[] {
  const { atoms: n, residues, categories } = scene.header, category = categories.indexOf("ligand");
  if (category < 0) return [];
  const held = new Uint8Array(residues);
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (r < residues && scene.categories[i] === category) held[r] = 1;
  }
  const found = Array.from(held.keys()).filter((r) => held[r] === 1), of = residueAtoms(scene);
  const selections = residueSelections(scene, found, of);
  return found.map((r, k) => ({ name: residueSaid(scene, of.firsts[r]), atoms: of.sizes[r], selection: selections[k] }));
}
