// The bonds drawn in a calculation's scene, found by distance, those half made or half broken (partial, dashed), and its
// pairs of metals side by side, which are drawn as bonds only when asked:
//
//   bonds                     changes nothing
//   bonds metal-metal on|off  draws the pairs of metals as bonds, or leaves them out
//   bonds reset               forgets the bonds the person put or took by hand (bond_edit_commands.ts)
//   bonds caption             a sentence for a figure's caption, true of what is drawn
//
// The first three answer what is drawn then: 'bonds · 6 drawn, 2 partial · 1 Fe-Fe contact (2.70 Å) not drawn', 'bonds · 7
// drawn, 1 Fe-Fe contact (2.70 Å) among them' or, without such pairs, 'bonds · 2 drawn'; ' · 1 changed by hand' at the
// end. A word a line cannot take is refused at it, a missing one at the line's end, and nothing changes; so is every line
// without a calculation's scene, with orbitals or not. All of it is of the geometry shown. What is left out is said without asking too: as the scene opens (openedText) and with a
// figure saved (leftOut). No DOM and no GPU here.
import { contactsText, distancesText, type MetalPairs } from "../core/metal_pairs.ts";
import { METALS } from "../core/overlaps.ts";
import { SYMBOLS } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { CommandError } from "./grammar.ts";

/** The bonds of the calculation shown, at the geometry shown when it has several. */
export interface SceneBonds {
  /** How many the scene is drawn with, whole. */
  readonly drawn: number;
  /** How many more are drawn dashed: half made or half broken. */
  readonly partial: number;
  /** How many pairs of atoms are drawn otherwise than the distances say, as the person asked. */
  readonly byHand: number;
  /** Its pairs of metals, drawn or not, but those changed by hand; null when it has none. */
  readonly pairs: MetalPairs | null;
  /** Its atoms' atomic numbers. */
  readonly elements: readonly number[];
}

/** What the command needs of the view. */
export interface BondHost {
  /** The bonds of the calculation shown, null without one. */
  readonly bonds: SceneBonds | null;
  /** Whether pairs of metals are drawn as bonds, the choice held from one scene to the next. */
  readonly metalMetal: boolean;
  /** Hold this choice, and draw it. */
  choose(metalMetal: boolean): void;
  /** Forget what the person changed by hand, and draw the bonds without it. */
  reset(): void;
}

const TAKES = "'bonds' takes metal-metal on, metal-metal off, reset or caption";

/** What a line asks for: to say what is drawn, to choose whether the pairs of metals are, to forget what was changed by
 * hand, or the caption. */
type Asked = "say" | "reset" | "caption" | { readonly metalMetal: boolean };

/** What a line asks for; throws a CommandError placed in the line if it cannot be taken. */
export function parseBonds(line: string): Asked {
  const words = Array.from(line.matchAll(/\S+/g), (m) => ({ text: m[0].toLowerCase(), position: m.index }));
  const refused = (k: number) => new CommandError(TAKES, words[k]?.position ?? line.length);
  const [, what, value] = words;
  if (!what) return "say";
  if (what.text === "caption" || what.text === "reset") {
    if (value) throw refused(2);
    return what.text;
  }
  if (what.text !== "metal-metal") throw refused(1);
  if (value?.text !== "on" && value?.text !== "off") throw refused(2);
  if (words.length > 3) throw refused(3);
  return { metalMetal: value.text === "on" };
}

/** `1 Fe-Fe contact (2.70 Å)`. */
const pairsText = (pairs: MetalPairs): string => `${contactsText(pairs)} (${distancesText(pairs)})`;

/** What `bonds` answers. */
export function bondsText({ drawn, partial, byHand, pairs }: SceneBonds, metalMetal: boolean): string {
  const among = pairs && metalMetal ? `, ${pairsText(pairs)} among them` : "";
  const dashed = partial ? `, ${partial} partial` : "";
  const left = pairs && !metalMetal ? ` · ${pairsText(pairs)} not drawn` : "";
  return `bonds · ${drawn} drawn${among}${dashed}${left}${byHand ? ` · ${byHand} changed by hand` : ""}`;
}

/** What is left out of the picture, `1 Fe-Fe contact not drawn`; null when nothing is. */
export function leftOut(host: Pick<BondHost, "bonds" | "metalMetal">): string | null {
  const pairs = host.bonds?.pairs;
  return pairs && !host.metalMetal ? `${contactsText(pairs)} not drawn` : null;
}

/** The Console's line as a scene opens, `1 Fe-Fe contact not drawn (2.70 Å) · bonds metal-metal on`: what is left out, and
 * the line that draws it; null when nothing is. */
export function openedText(host: Pick<BondHost, "bonds" | "metalMetal">): string | null {
  const left = leftOut(host), pairs = host.bonds?.pairs;
  return left && pairs ? `${left} (${distancesText(pairs)}) · bonds metal-metal on` : null;
}

/** The elements whose covalent radius depends on the spin: Mn, Fe and Co, taken of low spin. */
const LOW_SPIN = [25, 26, 27];

/** The sentence for a figure's caption: the rule the bonds are found by, what it leaves out of a metal's when there is
 * one (`between_held` of src/vitrall/bonds.py), the rule of the dashed ones when there are any, whether the pairs of
 * metals are drawn, and how many pairs are changed by hand. */
export function captionText({ bonds, metalMetal }: Pick<BondHost, "bonds" | "metalMetal">): string {
  const lowSpin = LOW_SPIN.filter((z) => bonds?.elements.includes(z)).map((z) => SYMBOLS[z]);
  const named = [lowSpin.slice(0, -1).join(", "), ...lowSpin.slice(-1)].filter((part) => part).join(" and ");
  const rule = "Sticks join atoms closer than 1.15 times the sum of their covalent radii (Cordero et al., 2008" +
    `${named ? `; low-spin ${named}` : ""})`;
  const between = bonds?.elements.some((z) => METALS.has(z))
    ? "; a metal is not joined to the atom between two it holds" : "";
  const pairs = bonds?.pairs, byHand = bonds?.byHand ?? 0;
  const dashed = bonds?.partial ? "; dashed ones, non-metals beyond that but within the sum plus 0.4 Å" : "";
  const metals = pairs
    ? `; the ${pairsText(pairs)} ${pairs.count === 1 ? "is" : "are"} ${metalMetal ? "drawn too" : "not drawn"}` : "";
  const changed = byHand ? `; ${byHand} ${byHand === 1 ? "pair is" : "pairs are"} changed by hand` : "";
  return `${rule}${between}${dashed}${metals}${changed}.`;
}

/** Register `bonds`, acting on the view through the host. */
export function registerBondCommands(commands: Commands, host: BondHost): void {
  const shown = (): SceneBonds => {
    if (!host.bonds) throw new CommandError("no orbital is shown", 0);
    return host.bonds;
  };
  commands.register<Asked>({
    name: "bonds",
    usage: "bonds [metal-metal on | metal-metal off | reset | caption]",
    summary: "Says the bonds drawn in a calculation, draws its pairs of metals side by side as bonds or leaves them out, "
      + "forgets the bonds changed by hand, or gives a sentence for a figure's caption.",
    parse: parseBonds,
    run: (asked) => {
      shown();
      if (asked === "caption") return captionText(host);
      if (asked === "reset") host.reset();
      else if (asked !== "say") host.choose(asked.metalMetal);
      return bondsText(shown(), host.metalMetal);
    },
  });
}
