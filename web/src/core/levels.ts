// The electrons of a calculation's orbitals and their spin: the arrows of one, the levels of the menu as the columns of a
// diagram, and the words that say them. An orbital with a spin of its own (`alpha-HOMO`) holds 1 electron at most, any
// other 2, one of each spin. An occupation that is no whole number of electrons (natural orbitals, a smearing) has no
// arrows: it is said as it is. An alpha level is never paired with a beta one, they are different orbitals. The core
// counts the electrons of the whole file by the same rules (`electrons` of src/vitrall/readers/orbitals.py). Pure.
import { lobeKind } from "./lobes.ts";

/** What the arrows and the levels need of an orbital of the menu. */
export interface LevelOrbital {
  /** `HOMO`, `LUMO+1`; of a calculation with beta orbitals, with its spin: `alpha-HOMO`, `beta-LUMO`. */
  readonly label: string;
  /** In hartree. */
  readonly energy: number;
  readonly occupation: number;
}

/** An orbital's electrons, each an arrow; or its occupation, where that is no whole number of them. */
export type Arrows = "↑↓" | "↑" | "↓" | "" | number;

/** The electrons of the file's orbitals: of each spin, or together where the occupations tell no spins. */
export type Electrons = { readonly alpha: number; readonly beta: number } | { readonly total: number };

/** How far from a whole number an occupation may be and still be one: 0.001, that far itself included. */
const SLACK = 0.001 + 1e-9;
/** The spin a label begins with. */
const SPIN = /^(alpha|beta)-/;

/** The electrons an orbital holds. */
export function arrowsOf(orbital: LevelOrbital): Arrows {
  const { occupation } = orbital, spin = SPIN.exec(orbital.label)?.[1];
  const whole = Math.round(occupation);
  if (Math.abs(occupation - whole) > SLACK || occupation < 0 || occupation > (spin ? 1 : 2)) return occupation;
  if (whole === 0) return "";
  if (whole === 2) return "↑↓";
  return spin === "beta" ? "↓" : "↑";
}

/** The electrons an orbital holds, in words: its arrows, or `1.37 e`. */
export function heldText(orbital: LevelOrbital): string {
  const arrows = arrowsOf(orbital);
  return typeof arrows === "number" ? `${arrows.toFixed(2).replace("-0.00", "0.00")} e` : arrows;
}

/** An orbital with its electrons, as the figure names it: `HOMO ↑↓`, `alpha-HOMO ↑`, `LUMO`, `HOMO 1.37 e`. */
export function orbitalText(orbital: LevelOrbital): string {
  return `${orbital.label} ${heldText(orbital)}`.trimEnd();
}

/** The electrons counted: `10 electrons: 6 ↑ and 4 ↓, 2 more ↑`, or `10 electrons` without spins. */
export function countText(electrons: Electrons): string {
  const total = "total" in electrons ? Math.round(electrons.total * 100) / 100 : electrons.alpha + electrons.beta;
  const said = `${total} electron${total === 1 ? "" : "s"}`;
  if ("total" in electrons) return said;
  const { alpha, beta } = electrons;
  const more = alpha === beta ? "" : `, ${Math.abs(alpha - beta)} more ${alpha > beta ? "↑" : "↓"}`;
  return `${said}: ${alpha} ↑ and ${beta} ↓${more}`;
}

export interface Level {
  /** Its name in its column: without the spin. */
  readonly name: string;
  /** Its place in the menu, from 0. */
  readonly index: number;
  /** Its electrons, in words (heldText). */
  readonly held: string;
  readonly energy: number;
  /** Whether it counts as occupied, as the names HOMO and LUMO do: more than half an electron. */
  readonly filled: boolean;
}

export interface Column {
  /** `alpha ↑` or `beta ↓`; empty for the one column of orbitals without a spin of their own. */
  readonly head: string;
  /** From the highest energy to the lowest. */
  readonly levels: readonly Level[];
}

/** The levels of the menu's orbitals: one column, or one for each spin, alpha's first. */
export function levelColumns(orbitals: readonly LevelOrbital[]): Column[] {
  const levels = orbitals.map((orbital, index) => ({ spin: SPIN.exec(orbital.label)?.[1] ?? "", index,
    name: orbital.label.replace(SPIN, ""), held: heldText(orbital), energy: orbital.energy,
    filled: lobeKind(orbital.occupation) === "occupied" }));
  levels.sort((a, b) => b.energy - a.energy || b.index - a.index);
  return [["", ""], ["alpha", "alpha ↑"], ["beta", "beta ↓"]].map(([of, head]) => ({ head,
    levels: levels.filter(({ spin }) => spin === of).map(({ spin: _, ...level }) => level) }))
    .filter((column) => column.levels.length > 0);
}

/** Whether a gap parts a column's level k from the one above it: one of them is filled, the other empty. */
export function apart(levels: readonly Level[], k: number): boolean {
  return k > 0 && levels[k].filled !== levels[k - 1].filled;
}

/** An energy as the levels give it, in hartree. */
export function energyText(energy: number): string {
  return energy.toFixed(3);
}
