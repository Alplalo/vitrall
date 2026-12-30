// The lines the sequence sends (ui/sequence_strip.ts): the selection of the residues pressed, as a person would write it,
// `chain A and resi 343-353`, when that takes them and no other; else their atoms' index ranges. Pure, no DOM here.
import { residueNumber, type Scene } from "../core/scene.ts";
import { selectAtoms } from "../core/select.ts";
import { indexText } from "./kept_text.ts";
import { writableName } from "./ligands.ts";

/** What a press does with the selection there is: another in its place, or it with these added or taken away. */
export type Pressed = "select" | "add" | "take";

/** The atoms of the residues. */
function atomsOf(scene: Scene, residues: readonly number[]): Uint8Array {
  const wanted = new Uint8Array(scene.header.residues);
  for (const r of residues) wanted[r] = 1;
  return Uint8Array.from({ length: scene.header.atoms }, (_, i) => wanted[scene.residueIndex[i]]);
}

/** What the atoms are, as the language says it: `protein`, or `(protein or ligand)`. */
function kindsOf(scene: Scene, atoms: Uint8Array): string {
  const { categories } = scene.header, held = new Uint8Array(categories.length);
  for (let i = 0; i < atoms.length; i++) if (atoms[i]) held[scene.categories[i]] = 1;
  const kinds = categories.filter((_, k) => held[k]);
  return kinds.length > 1 ? `(${kinds.join(" or ")})` : kinds.join("");
}

/** Whether the text selects exactly these atoms; false for one that cannot be read. */
function takes(scene: Scene, text: string, atoms: Uint8Array): boolean {
  try {
    return selectAtoms(scene, text).every((v, i) => (v !== 0) === (atoms[i] !== 0));
  } catch {
    return false;
  }
}

/** The selection of these residues, one at least, and of nothing else. */
export function residuesText(scene: Scene, residues: readonly number[]): string {
  const atoms = atomsOf(scene, residues), { names, objects = [] } = scene.header;
  const chains = [...new Set(residues.map((r) => names.chains[scene.residueChains[r]]))];
  const owners = [...new Set(residues.map((r) => scene.residueOwners?.[r] ?? 0))].map((k) => objects[k] ?? "");
  const numbers = residues.map((r) => scene.residueNumbers[r]), low = Math.min(...numbers), high = Math.max(...numbers);
  const resi = residues.length === 1 ? residueNumber(scene, residues[0]) : low === high ? String(low) : `${low}-${high}`;
  const terms = [
    ...(objects.length > 1 ? [`object ${owners.join(" ")}`] : []),
    ...(chains.some((name) => name.trim() !== "") ? [`chain ${chains.join(" ")}`] : []),
    `resi ${resi}`];
  if ([...(objects.length > 1 ? owners : []), ...chains.filter((name) => name.trim() !== "")].every(writableName)) {
    const text = terms.join(" and ");
    for (const tried of [text, `${text} and ${kindsOf(scene, atoms)}`]) if (takes(scene, tried, atoms)) return tried;
  }
  return indexText(atoms);
}

/** The line a press sends: `select SEL`, `select selected or (SEL)` or `select selected and not (SEL)`. */
export function pressedLine(text: string, pressed: Pressed): string {
  if (pressed === "select") return `select ${text}`;
  return `select selected ${pressed === "add" ? "or" : "and not"} (${text})`;
}
