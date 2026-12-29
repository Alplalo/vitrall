// The card of a picture, `png NAME … card`: what it shows of the selection, in words, a line for each fact, after `png`'s:
//
//   of · A:HEM 142 · 43 atoms
//   seen · 83% · 212 × 160 px · covered by A:VAL 93 4%, A:HIS 87 3%, A:ARG 92 3%, A:PHE 98 2% and 2 more
//   beside, not drawn · A:ZN 901 (2.01 Å), 3 waters from 2.84 Å, 9 residues by their ribbon alone
//   others alike · B:HEM 148, C:HEM 142, D:HEM 148
//
// Each is a fact of that very picture, and none a verdict. What is seen is of all the selection shows alone with that
// camera (core/covered.ts); what is beside, by its heavy atoms, as `near` has it, without the objects hidden. Pure: the
// app gives what the renderer holds as the picture's render starts (app/picture_card.ts). No DOM here.
import { type Covered, SURFACE } from "../core/covered.ts";
import { nearResidues, WATER_BESIDE, watersBeside } from "../core/near.ts";
import { residueLabel, type Scene } from "../core/scene.ts";

/** What a card is written from. */
export interface Picture {
  readonly scene: Scene;
  /** The atoms selected, not 0 each, and those of objects hidden. */
  readonly mask: ArrayLike<number>;
  readonly hidden: ArrayLike<number> | null;
  /** The atoms drawn: four floats each, the fourth the radius, 0 when hidden. */
  readonly atoms: ArrayLike<number>;
  /** The residues drawn as ribbons, and those of them whose ribbon is the selection's, not 0 each; null for none. */
  readonly ribbons: ArrayLike<number> | null;
  readonly own: ArrayLike<number> | null;
  /** What is seen of it, null when the planes leave nothing; whether the front plane cuts. */
  readonly covered: Covered | null;
  readonly cut: boolean;
  /** Whether an orbital's lobes are drawn. */
  readonly lobes: boolean;
}

/** How far what is beside is looked for (Å). */
export const BESIDE = 4;
/** The most residues a line names, and the most that `covered by` does, none of a smaller share than LEAST. */
const NAMED = 6, COVERS = 4, LEAST = 0.01;

const percent = (share: number): string => `${Math.round(share * 100)}%`;
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

/** The first `most` of these, then how many more there are. */
function some(texts: readonly string[], most: number): string {
  const more = texts.length - most;
  return `${texts.slice(0, most).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** What is known of each residue of the scene. */
interface Residues {
  /** Its first atom, by which it is named; -1 without any. */
  readonly firsts: Int32Array;
  /** Whether an atom of it is selected, is drawn, is of an object hidden. */
  readonly selected: Uint8Array;
  readonly drawn: Uint8Array;
  readonly hidden: Uint8Array;
}

function residuesOf({ scene, mask, atoms, hidden }: Picture): Residues {
  const { atoms: n, residues } = scene.header, { residueIndex } = scene;
  const of: Residues = { firsts: new Int32Array(residues).fill(-1), selected: new Uint8Array(residues),
    drawn: new Uint8Array(residues), hidden: new Uint8Array(residues) };
  for (let i = 0; i < n; i++) {
    const r = residueIndex[i];
    if (of.firsts[r] < 0) of.firsts[r] = i;
    if (mask[i]) of.selected[r] = 1;
    if (atoms[i * 4 + 3] > 0) of.drawn[r] = 1;
    if (hidden?.[i]) of.hidden[r] = 1;
  }
  return of;
}

/** How much of the selection is seen. */
function seen({ scene, mask, atoms, own, covered, cut, lobes }: Picture, { firsts }: Residues): string {
  let all = 0, drawn = 0;
  for (let i = 0; i < scene.header.atoms; i++) {
    if (!mask[i] || scene.radii[i] === 0) continue; // a point that is no atom is not one left undrawn
    all++;
    if (atoms[i * 4 + 3] > 0) drawn++;
  }
  let ribbon = false;
  for (let r = 0; own && r < own.length && !ribbon; r++) ribbon = own[r] !== 0;
  if (drawn === 0 && !ribbon) return "nothing of it is drawn";
  if (!covered) return cut ? "0% · before the clipping plane" : "0% · out of the picture";
  if (covered.out === 1) return "0% · out of the picture";
  const by = covered.by.filter(({ share }) => share >= LEAST)
    .map(({ what, share }) => `${what === SURFACE ? "a surface" : residueLabel(scene, firsts[what])} ${percent(share)}`);
  /** A share said when it comes to 1% at least. */
  const part = (share: number, words: string) => (Math.round(share * 100) > 0 ? [`${percent(share)} ${words}`] : []);
  return [percent(covered.seen), `${covered.width} × ${covered.height} px`,
    ...(by.length > 0 ? [`covered by ${some(by, COVERS)}`] : []),
    ...part(covered.out, "out of the picture"),
    ...part(covered.through, `through what is ${percent(covered.glass)} opaque`),
    ...(covered.opacity < 1 ? [`itself ${percent(covered.opacity)} opaque`] : []),
    ...(drawn < all ? [`${drawn} of its ${count(all, "atom")} drawn${ribbon ? ", and a ribbon" : ""}`] : []),
    ...(lobes ? ["lobes not counted"] : [])].join(" · ");
}

/** What is beside the selection of which nothing is drawn, or its ribbon alone. */
function beside({ scene, mask, hidden, ribbons }: Picture, { drawn }: Residues): string {
  const { categories } = scene, water = scene.header.categories.indexOf("water"), ion = scene.header.categories.indexOf("ion");
  const found = nearResidues(scene, mask, BESIDE, { hidden }).filter(({ residue }) => !drawn[residue]);
  const alone = found.filter(({ residue }) => ribbons?.[residue]), left = found.filter(({ residue }) => !ribbons?.[residue]);
  const waters = watersBeside(scene, left), residues = left.filter(({ atom }) => categories[atom] !== water);
  const isIon = ({ atom }: { readonly atom: number }) => categories[atom] === ion;
  const named = [...residues.filter(isIon), ...residues.filter((near) => !isIon(near))]
    .map(({ atom, distance }) => `${residueLabel(scene, atom)} (${distance.toFixed(2)} Å)`);
  const said = [...(named.length > 0 ? [some(named, NAMED)] : []),
    ...(waters.length > 0 ? [`${count(waters.length, "water")} from ${waters[0].distance.toFixed(2)} Å`] : []),
    ...(alone.length > 0 ? [`${count(alone.length, "residue")} by ${alone.length === 1 ? "its" : "their"} ribbon alone`] : [])];
  return said.length > 0 ? said.join(", ") : `nothing within ${BESIDE} Å, no water within ${WATER_BESIDE} Å`;
}

/** The ligands and ions called as one selected, neither selected nor of an object hidden; null when none is selected. */
function alike({ scene }: Picture, { firsts, selected, hidden }: Residues): string | null {
  const { categories } = scene.header, kinds = ["ligand", "ion"].map((kind) => categories.indexOf(kind));
  const candidates = Array.from(firsts.keys()).filter((r) => firsts[r] >= 0 && kinds.includes(scene.categories[firsts[r]]));
  const names = new Set(candidates.filter((r) => selected[r]).map((r) => scene.residueNames[r]));
  if (names.size === 0) return null;
  const others = candidates.filter((r) => !selected[r] && !hidden[r] && names.has(scene.residueNames[r]));
  return others.length > 0 ? some(others.map((r) => residueLabel(scene, firsts[r])), NAMED) : "none";
}

/** The lines of a picture's card. */
export function cardLines(picture: Picture): string[] {
  const { scene, mask } = picture, residues = residuesOf(picture);
  const own = Array.from(residues.firsts.keys()).filter((r) => residues.selected[r]);
  let atoms = 0;
  for (let i = 0; i < scene.header.atoms; i++) if (mask[i]) atoms++;
  const others = alike(picture, residues);
  return [`of · ${some(own.map((r) => residueLabel(scene, residues.firsts[r])), NAMED)} · ${count(atoms, "atom")}`,
    `seen · ${seen(picture, residues)}`, `beside, not drawn · ${beside(picture, residues)}`,
    ...(others === null ? [] : [`others alike · ${others}`])];
}
