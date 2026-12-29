// What an answer adds once its line has run: what of its atoms is not in sight, and why. It reads what is drawn now, as the
// host gives it (DrawnNow), and core/resolve.ts for why an atom is not; it decides nothing of its own and changes nothing.
// Without a DrawnNow, or with no scene, it adds nothing. No DOM here.
//
// - A rule's line (ruleAnswer), after 'SETTING · N atoms':
//     show, draw           ' · 8 in the ribbon, 4 hidden, 62 with water off, 1 with ions off, 9 with hydrogens off, 5 in an
//                          object hidden', what is 0 left out; 'none drawn: ' before them when no atom of SEL is drawn (nor,
//                          for show, a ribbon)
//     hide                 ' · 12 drawn still, partners of the interactions'; then, where the surface drawn has atoms of
//                          SEL, ' · the surface stays: `surface off` removes it'
//     show, draw cartoon   ' · no ribbon there', when no ribbon drawn has its anchor in SEL
//     hide cartoon         ' · 1629 drawn in its place': the atoms drawn of the residues of SEL that may have a ribbon
//     color, opacity       on a part that is not there, that it is not: ' · no surface there', ' · no ribbon there', the counts
//                          when no atom is drawn; a colour, of the surface, ' · the surface is coloured by charge' when no
//                          rule's colour reaches it; on all three parts, the counts when none of SEL is there to take it
// - The base's: ' · nothing changes: rules are over it' (styleAnswer); ' · 62 hidden by rules', ' · 62 shown by rules' and
//   ' · none here' (switchAnswer).
// - `reset`'s (resetAnswer): where a surface is drawn, that it stays, as hide's.
import { cartoonMesh, nucleotideAtoms } from "../core/cartoon.ts";
import { sticksOf } from "../core/coordination.ts";
import { build, type Built, drawAsLicorice } from "../core/palette.ts";
import { AWAY, HIDDEN, IN_RIBBON, KIND_OFF, resolve, type Resolved, RIBBON_HIDDEN, SEEN } from "../core/resolve.ts";
import type { Scene } from "../core/scene.ts";
import { secondaryStructure } from "../core/secondary.ts";
import type { ColorPart, Rule, RuleSetting, Style } from "../core/style.ts";
import type { SurfaceMesh } from "../core/surface.ts";
import type { SurfaceColoring } from "../core/surface_color.ts";
import type { Session } from "./session.ts";

const NO_SURFACE = " · no surface there";
const NO_RIBBON = " · no ribbon there";
const NOTHING_CHANGES = " · nothing changes: rules are over it";
const NONE_HERE = " · none here";
const SURFACE_STAYS = " · the surface stays: `surface off` removes it";

/** Where the atoms not in sight are, in the order they are said; RIBBON to AWAY_WITH index them. */
const PLACES = ["in the ribbon", "hidden", "with water off", "with ions off", "with hydrogens off", "in an object hidden"];
const RIBBON = 0, BY_RULE = 1, WATER = 2, IONS = 3, HYDROGENS = 4, AWAY_WITH = 5;

/** What is drawn now of the installed scene, as the renderer was given it. */
export interface DrawnNow {
  /** Four floats per atom, the fourth its radius: 0 when it is not drawn (an atom in a ribbon among them). */
  atoms(scene: Scene): Float32Array;
  /** Per residue, non-zero where its ribbon is drawn; null when none is. */
  ribbons(scene: Scene): Uint8Array | null;
  /** The surface: its mesh, null when none is drawn, the atoms it is made of, those buried in it too, and what colours it. */
  readonly surface: { readonly mesh: Pick<SurfaceMesh, "blendAtoms" | "blendWeights"> | null;
    readonly atoms?: Uint8Array | null; readonly coloring: SurfaceColoring };
  /** The interactions' partners drawn, or null. */
  partners(): { readonly scene: Scene; readonly mask: Uint8Array } | null;
}

/** What the answers need of a commands' host. */
export interface AnswersHost {
  readonly session: Session;
  /** What is drawn now; without it the answers add nothing. */
  readonly drawn?: DrawnNow;
}

/** The installed scene as it is drawn now: its radii, its ribbons, and why each atom is seen or not. */
interface Sight {
  scene: Scene;
  style: Style;
  rules: readonly Rule[];
  drawn: DrawnNow;
  radii: Float32Array;
  ribbons: Uint8Array | null;
  resolved: Resolved;
}

/** The partners' mask on the scene, or null. */
function partnersOn(drawn: DrawnNow, scene: Scene): Uint8Array | null {
  const partners = drawn.partners();
  return partners?.scene === scene ? partners.mask : null;
}

/** Per residue, 1 where the ribbon asked for gets geometry: a piece of one residue gets none, and is drawn by its atoms. */
const shaped = (scene: Scene, asked: Uint8Array): Uint8Array => (asked.includes(1)
  ? cartoonMesh(scene, scene.positions, secondaryStructure(scene), asked, new Uint32Array(asked.length)).drawn : asked);

/** Per residue, 1 where a ribbon asked for is not among those drawn. */
const bareOf = (asked: Uint8Array, ribbons: Uint8Array | null): Uint8Array =>
  asked.map((on, r) => (on && !ribbons?.[r] ? 1 : 0));

/** resolve() as the view draws: the residues left without their ribbon as if they had none. */
function resolvedAs(scene: Scene, style: Style, rules: readonly Rule[], ribbons: Uint8Array | null,
  partners: Uint8Array | null): Resolved {
  const resolved = resolve(scene, style, rules, { partners }), bare = bareOf(resolved.ribbon, ribbons);
  return bare.includes(1) ? resolve(scene, style, rules, { partners, bare }) : resolved;
}

function sightOf({ session, drawn }: AnswersHost): Sight | null {
  const { installed: scene, style, drawRules: rules } = session;
  if (!drawn || !scene) return null;
  const ribbons = drawn.ribbons(scene);
  return { scene, style, rules, drawn, radii: drawn.atoms(scene), ribbons,
    resolved: resolvedAs(scene, style, rules, ribbons, partnersOn(drawn, scene)) };
}

const isDrawn = ({ radii }: Sight, i: number): boolean => radii[i * 4 + 3] > 0;

/** How many atoms are such. */
function countOf({ scene }: Sight, such: (i: number) => boolean): number {
  let count = 0;
  for (let i = 0; i < scene.header.atoms; i++) if (such(i)) count++;
  return count;
}

/** Whether a residue drawn as ribbon has its atom of `at` (one per residue, −1 for none) in the mask. */
const ribbonOf = ({ ribbons }: Sight, at: ArrayLike<number>, mask: Uint8Array): boolean =>
  ribbons !== null && ribbons.some((on, r) => on !== 0 && at[r] >= 0 && mask[at[r]] !== 0);

/** Whether the surface drawn blends the colour of an atom of the mask: one buried in it colours nothing. */
function surfaceOf({ drawn }: Sight, mask: Uint8Array): boolean {
  const { mesh } = drawn.surface;
  return mesh !== null && mesh.blendAtoms.some((atom, k) => mesh.blendWeights[k] !== 0 && mask[atom] !== 0);
}

/** The atoms of the mask not in sight, counted by where they are (PLACES), after 'none drawn: ' when `alone` and none of the
 * mask is drawn; empty when all are in sight. */
function outOfSight(sight: Sight, mask: Uint8Array, alone: boolean): string {
  const { scene, style, rules, resolved: { why } } = sight, { categories, elements } = scene;
  const water = scene.header.categories.indexOf("water"), ion = scene.header.categories.indexOf("ion");
  let lit: Uint8Array | null = null; // why, were hydrogens on
  /** The switch that keeps atom i out: a water's hydrogen, the water's while it would be out with hydrogens on too. */
  const switchOf = (i: number): number => {
    const kind = categories[i] === water ? WATER : categories[i] === ion ? IONS : HYDROGENS;
    if (kind === HYDROGENS || elements[i] !== 1 || style.showHydrogens) return kind;
    lit ??= resolve(scene, { ...style, showHydrogens: true }, rules).why;
    return lit[i] === KIND_OFF ? kind : HYDROGENS;
  };
  const counts = PLACES.map(() => 0);
  let none = true;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    if (isDrawn(sight, i)) none = false;
    else if (why[i] === IN_RIBBON) counts[RIBBON]++;
    else if (why[i] === HIDDEN || why[i] === RIBBON_HIDDEN) counts[BY_RULE]++;
    else if (why[i] === KIND_OFF) counts[switchOf(i)]++;
    else if (why[i] === AWAY) counts[AWAY_WITH]++;
  }
  const said = counts.flatMap((count, place) => (count > 0 ? [`${count} ${PLACES[place]}`] : [])).join(", ");
  return said && ` · ${none && alone ? "none drawn: " : ""}${said}`;
}

/** What `hide cartoon` says: the atoms drawn of the residues with their anchor in the mask that may have a ribbon, those the
 * style cartoon would give one with no rule. */
function inItsPlace(sight: Sight, mask: Uint8Array): string {
  const { scene, style, resolved: { anchor } } = sight;
  const may = shaped(scene, resolve(scene, { ...style, representation: "cartoon" }, []).ribbon);
  const count = countOf(sight, (i) => {
    const r = scene.residueIndex[i];
    return isDrawn(sight, i) && may[r] === 1 && mask[anchor[r]] !== 0;
  });
  return count > 0 ? ` · ${count} drawn in its place` : "";
}

/** What a colour or an opacity says, on its part, or on all three: whether anything of the mask is there to take it. */
function takenBy(sight: Sight, mask: Uint8Array, part: ColorPart | undefined, colour: boolean): string {
  const { scene, resolved: { anchor }, drawn: { surface: { coloring } } } = sight;
  const property = colour && coloring !== "chain" && coloring !== "atoms";
  if (part === "surface") {
    if (!surfaceOf(sight, mask)) return NO_SURFACE;
    return property ? ` · the surface is coloured by ${coloring}` : "";
  }
  // A ribbon takes its colour and its opacity from its CA, a nucleotide's from its C4' while it has one (build()).
  const { c4 } = nucleotideAtoms(scene), ribbon = () => ribbonOf(sight, anchor.map((at, r) => (c4[r] >= 0 ? c4[r] : at)), mask);
  if (part === "cartoon") return ribbon() ? "" : NO_RIBBON;
  if (mask.some((on, i) => on !== 0 && isDrawn(sight, i))) return "";
  if (part === undefined && (ribbon() || (!property && surfaceOf(sight, mask)))) return "";
  return outOfSight(sight, mask, true);
}

/** What the answer of a line that added this rule on the atoms of the mask adds, the rule in and drawn. */
export function ruleAnswer(host: AnswersHost, setting: RuleSetting, mask: Uint8Array): string {
  const sight = sightOf(host);
  if (!sight) return "";
  const ribbon = () => ribbonOf(sight, sight.resolved.anchor, mask);
  if (setting.kind === "show" && !setting.value) {
    const still = countOf(sight, (i) => mask[i] !== 0 && isDrawn(sight, i));
    const stays = sight.drawn.surface.atoms?.some((on, i) => on !== 0 && mask[i] !== 0);
    return `${still > 0 ? ` · ${still} drawn still, partners of the interactions` : ""}${stays ? SURFACE_STAYS : ""}`;
  }
  if (setting.kind === "show") return outOfSight(sight, mask, !ribbon());
  if (setting.kind === "cartoon" && !setting.value) return inItsPlace(sight, mask);
  if (setting.kind === "cartoon" || (setting.kind === "representation" && setting.value === "cartoon")) {
    return ribbon() ? "" : NO_RIBBON;
  }
  if (setting.kind === "representation") return outOfSight(sight, mask, true);
  return takenBy(sight, mask, setting.part, setting.kind !== "opacity");
}

/** What the answer of `reset` adds. */
export const resetAnswer = ({ drawn }: AnswersHost): string => (drawn?.surface.mesh ? SURFACE_STAYS : "");

/** What is drawn in a style with rules, the residues left without a ribbon drawn as the view does; without the ribbons drawn
 * given, those that would get geometry. */
function pictureOf(scene: Scene, style: Style, rules: readonly Rule[], partners: Uint8Array | null,
  ribbons?: Uint8Array | null): Built {
  const built = build(scene, style, rules, partners);
  const bare = bareOf(built.cartoon, ribbons === undefined ? shaped(scene, built.cartoon) : ribbons);
  drawAsLicorice(scene, style, rules, built, bare, partners);
  built.cartoon = built.cartoon.map((on, r) => (bare[r] ? 0 : on));
  return built;
}

/** Whether two pictures of a scene show the same atoms, sticks, ribbons and colours, the surface's too while it takes the
 * atoms'. A stick is a bond's, as thin as the thinner of its two atoms': the width of an atom with none is not seen. */
function samePicture(scene: Scene, a: Built, b: Built, { mesh, coloring }: DrawnNow["surface"]): boolean {
  for (let i = 0; i < a.colors.length; i++) {
    if (a.atoms[i * 4 + 3] !== b.atoms[i * 4 + 3]) return false;
    if (a.atoms[i * 4 + 3] > 0 && a.colors[i] !== b.colors[i]) return false;
  }
  for (const pairs of [sticksOf(scene), scene.partial ?? []]) {
    for (let k = 0; k < pairs.length; k += 2) {
      const i = pairs[k], j = pairs[k + 1];
      // An atom not drawn has a stick of 0 in both.
      if (Math.min(a.sticks[i], a.sticks[j]) !== Math.min(b.sticks[i], b.sticks[j])) return false;
    }
  }
  for (let r = 0; r < a.cartoon.length; r++) {
    if (a.cartoon[r] !== b.cartoon[r] || (a.cartoon[r] && a.cartoonColors[r] !== b.cartoonColors[r])) return false;
  }
  return !mesh || coloring !== "atoms"
    || mesh.blendAtoms.every((atom, k) => mesh.blendWeights[k] === 0 || a.surfaceColors[atom] === b.surfaceColors[atom]);
}

/**
 * What the answer of `style` or `scheme` adds, asked before the base style becomes `next`; the function returned says it once
 * it has: that nothing drawn changed, where without the rules (the objects hidden still so) it would have.
 */
export function styleAnswer({ session, drawn }: AnswersHost, next: Style): () => string {
  const { installed: scene, style, drawRules: rules } = session, away = rules.filter((rule) => rule.away);
  const same = style.representation === next.representation && style.color === next.color;
  if (!drawn || !scene || same || away.length === rules.length) return () => "";
  const partners = partnersOn(drawn, scene), before = pictureOf(scene, style, rules, partners, drawn.ribbons(scene));
  return () => {
    const { surface } = drawn;
    if (!samePicture(scene, before, pictureOf(scene, next, rules, partners, drawn.ribbons(scene)), surface)) return "";
    const plain = (base: Style) => pictureOf(scene, base, away, partners);
    return samePicture(scene, plain(style), plain(next), surface) ? "" : NOTHING_CHANGES;
  };
}

/** What the answer of `water`, `ions` or `hydrogens` adds, once it is on or off: what the rules keep hidden, or shown. */
export function switchAnswer(host: AnswersHost, name: "water" | "ions" | "hydrogens", on: boolean): string {
  const sight = sightOf(host);
  if (!sight) return "";
  const { scene, style, rules, resolved } = sight, { categories, elements, radii } = scene;
  const category = scene.header.categories.indexOf(name === "ions" ? "ion" : "water");
  const isKind = (i: number) => radii[i] > 0 && (name === "hydrogens" ? elements[i] === 1 : categories[i] === category);
  if (countOf(sight, isKind) === 0) return NONE_HERE;
  if (on) {
    const { why } = resolved;
    const hidden = countOf(sight, (i) => isKind(i) && !isDrawn(sight, i) && (why[i] === HIDDEN || why[i] === RIBBON_HIDDEN));
    return hidden > 0 ? ` · ${hidden} hidden by rules` : "";
  }
  // The partners aside: what they alone show, no rule does.
  const { why } = resolvedAs(scene, style, rules, sight.ribbons, null);
  const shown = countOf(sight, (i) => isKind(i) && isDrawn(sight, i) && why[i] === SEEN);
  return shown > 0 ? ` · ${shown} shown by rules` : "";
}
