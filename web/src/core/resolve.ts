// What is seen of each atom, and why not: the one place where the style, the rules, the ribbon and the partners meet.
// core/palette.ts turns what it says into spheres, sticks and colours.
//
// - Seen or not: the last `show` or `hide` rule on an atom decides; with none, the base's switches of water, ions and
//   hydrogens. `show SEL` shows all of SEL, but a hydrogen only while hydrogens are on; where SEL is of waters, ions and
//   hydrogens alone, all of it, whatever the switches. A `show` of exactly the atoms of an earlier `hide` (the last such;
//   not of waters, ions and hydrogens alone, which are shown) gives each back what was said of it before that `hide`; one
//   hidden then too goes back to its switch. The rule of the hidden objects (Rule.away) no show rule or partner undoes.
// - The ribbon is the layer of its anchor: a protein residue's CA, a nucleotide's guide atom. The style cartoon,
//   `draw cartoon` and `show cartoon` put it on; `hide cartoon` takes it off. Hidden with its anchor, it is given back as
//   the anchor is shown, or by `show cartoon` of it, the atoms staying hidden.
// - On the layer, drawn or hidden with its anchor, the ribbon replaces the backbone atoms (and, a protein's, every atom set
//   to cartoon): so hiding never brings sticks. But not those in spacefill, nor those whose last `draw` rule took, of
//   their residue, backbone atoms alone (its anchor aside) and not the whole residue (hydrogens aside): they were named. A
//   `draw cartoon` names none: what it sets is the ribbon itself.
// - The partners (the interactions', not a rule) are shown whatever rule or switch hides them, as licorice where hidden or
//   set to cartoon; a ribbon drawn still replaces their backbone, one hidden does not.
import { nucleotideAtoms } from "./cartoon.ts";
import type { Scene } from "./scene.ts";
import { secondaryStructure, SS_COIL, SS_HELIX } from "./secondary.ts";
import { REPRESENTATIONS, type Rule, type Style } from "./style.ts";

/** Why an atom is seen or not (Resolved.why): it is drawn; the ribbon drawn replaces it; a rule hides it; its kind (water,
 * ions, hydrogens) is off; the ribbon that replaces it is hidden with its anchor; its object is hidden; it is a point that
 * is no atom (radius 0). */
export const SEEN = 0, IN_RIBBON = 1, HIDDEN = 2, KIND_OFF = 3, RIBBON_HIDDEN = 4, AWAY = 5, NO_ATOM = 6;

/** What is seen of a scene: per atom and per residue. */
export interface Resolved {
  /** Per atom: SEEN, or why it is not (IN_RIBBON, HIDDEN, KIND_OFF, RIBBON_HIDDEN, AWAY, NO_ATOM). */
  why: Uint8Array;
  /** Per atom: the representation it is drawn in, by its index in REPRESENTATIONS; licorice for cartoon. */
  how: Uint8Array;
  /** Per atom: 1 when it is drawn as ball & stick's ball instead: no bond names it, and it is not in spacefill. */
  ball: Uint8Array;
  /** Per residue: 1 when its ribbon is drawn. */
  ribbon: Uint8Array;
  /** Per residue: the atom its ribbon stands for (its first CA, a nucleotide's guide atom); −1 without one. */
  anchor: Int32Array;
}

/** What resolve is given besides the style and the rules. */
export interface ResolveOptions {
  /** Per atom, non-zero a partner of the interactions; null: none. */
  partners?: Uint8Array | null;
  /** Per residue, non-zero where the ribbon got no geometry (a piece of one residue): drawn as if it had none. */
  bare?: ArrayLike<number> | null;
}

const CARTOON = REPRESENTATIONS.indexOf("cartoon");
const LICORICE = REPRESENTATIONS.indexOf("licorice");
const SPACEFILL = REPRESENTATIONS.indexOf("spacefill");

/** The backbone atoms a ribbon replaces (N but in proline, whose ring closes on it): C, O, OXT and the H on N. */
export const RIBBON_BACKBONE: readonly string[] = ["N", "C", "O", "OXT", "H", "HN", "H1", "H2", "H3"];
/** The phosphate backbone a nucleotide's tube replaces, with the same names in * for ' (old files). */
export const NUCLEIC_BACKBONE: readonly string[] =
  ["P", "OP1", "OP2", "OP3", "O1P", "O2P", "O3P", "O5'", "C5'", "O3'", "O5*", "C5*", "O3*"];
/** What an atom is of its residue's backbone (Parts.backbone): replaced by the ribbon; or a proline's N, never replaced. */
const REPLACED = 1, KEPT = 2;

/** A scene's residues as the ribbon takes them. */
interface Parts {
  /** Per residue: a nucleotide's guide atom, −1 for the others. */
  guide: Int32Array;
  anchor: Int32Array;
  /** The residues that have an anchor, in order: few of a scene in water. */
  anchored: Int32Array;
  /** Per atom: REPLACED or KEPT for one of the backbone, else 0. */
  backbone: Uint8Array;
  /** Residue r's atoms are members[starts[r]] to members[starts[r + 1] - 1]. */
  members: Uint32Array;
  starts: Uint32Array;
}

const PARTS = new WeakMap<Scene, Parts>();

/** The scene's anchors, backbone and each residue's atoms, cached per scene (positions are not read). */
function partsOf(scene: Scene): Parts {
  const cached = PARTS.get(scene);
  if (cached) return cached;
  const { atoms: n, residues, names } = scene.header, { residueIndex, atomNames, residueNames } = scene;
  const { guide } = nucleotideAtoms(scene), anchor = guide.slice(), backbone = new Uint8Array(n);
  const members = new Uint32Array(n), starts = new Uint32Array(residues + 1);
  const inProtein = Uint8Array.from(names.atoms, (name) => (RIBBON_BACKBONE.includes(name) ? REPLACED : 0));
  const inNucleic = Uint8Array.from(names.atoms, (name) => (NUCLEIC_BACKBONE.includes(name) ? REPLACED : 0));
  const ca = names.atoms.indexOf("CA"), nitrogen = names.atoms.indexOf("N"), proline = names.residues.indexOf("PRO");
  for (let i = 0; i < n; i++) {
    const r = residueIndex[i], name = atomNames[i];
    if (r >= residues) continue;
    starts[r + 1]++;
    if (guide[r] >= 0) backbone[i] = inNucleic[name];
    else {
      if (name === ca && anchor[r] < 0) anchor[r] = i;
      backbone[i] = name === nitrogen && residueNames[r] === proline ? KEPT : inProtein[name];
    }
  }
  const anchored = anchor.map((at, r) => (at < 0 ? -1 : r)).filter((r) => r >= 0);
  for (let r = 0; r < residues; r++) starts[r + 1] += starts[r];
  const next = starts.slice(0, residues);
  for (let i = 0; i < n; i++) if (residueIndex[i] < residues) members[next[residueIndex[i]]++] = i;
  const parts = { guide, anchor, anchored, backbone, members, starts };
  PARTS.set(scene, parts);
  return parts;
}

/** Per residue, the atom its ribbon stands for (Resolved.anchor), whatever the style and the rules; cached per scene. */
export const anchorsOf = (scene: Scene): Int32Array => partsOf(scene).anchor;

/** What the rules say of an atom: nothing (its switch decides), shown, shown while hydrogens are on, hidden, its object is. */
const UNSAID = 0, SHOW = 1, SHOW_LIGHT = 2, HIDE = 3, GONE = 4;

/** Whether two masks hold the same atoms, of those from `from` to before `to` (all of them without). */
export function sameAtoms(a: ArrayLike<number>, b: ArrayLike<number>, from = 0, to = a.length): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = from; i < to; i++) if (a[i] !== b[i] && (a[i] === 0 || b[i] === 0)) return false;
  return true;
}

/** Where a mask's atoms lie: its first, and one past its last. Masks of other spans are of other atoms, and are not
 * compared; and what else a rule asks is read there alone: most take a few atoms of the scene. */
function spanOf(mask: Uint8Array): [from: number, to: number] {
  let from = 0, to = mask.length;
  while (from < to && !mask[from]) from++;
  while (to > from && !mask[to - 1]) to--;
  return [from, to];
}

/** Per atom, SEEN or why the style and the show rules, in order, do not show it (HIDDEN, KIND_OFF, AWAY, NO_ATOM). */
function whyOf(scene: Scene, style: Style, rules: readonly Rule[]): Uint8Array {
  const { elements, categories, radii } = scene, n = scene.header.atoms, names = scene.header.categories;
  const water = names.indexOf("water"), ion = names.indexOf("ion"), on = rules.filter((rule) => !rule.off && rule.kind === "show");
  /** Whether a mask, of this span, is of waters, ions and hydrogens alone. */
  const small = (mask: Uint8Array, from: number, to: number): boolean => {
    for (let i = from; i < to; i++) if (mask[i] && elements[i] !== 1 && categories[i] !== water && categories[i] !== ion) return false;
    return true;
  };
  // What was said over the span of each `hide` before it, the last first.
  const said = new Uint8Array(n), hides: { mask: Uint8Array; from: number; to: number; before: Uint8Array }[] = [];
  for (const { value, mask, away } of on) {
    if (away) continue;
    const [from, to] = spanOf(mask);
    if (!value) {
      hides.unshift({ mask, from, to, before: said.slice(from, to) });
      for (let i = from; i < to; i++) if (mask[i]) said[i] = HIDE;
      continue;
    }
    const all = small(mask, from, to), before = all ? undefined : hides.find((hide) => hide.from === from && hide.to === to
      && sameAtoms(hide.mask, mask, from, to))?.before;
    if (before) for (let i = from; i < to; i++) if (mask[i]) said[i] = before[i - from] === HIDE ? UNSAID : before[i - from];
    if (!before) for (let i = from; i < to; i++) if (mask[i]) said[i] = all || elements[i] !== 1 ? SHOW : SHOW_LIGHT;
  }
  for (const { mask, away } of on) if (away) for (let i = 0; i < n; i++) if (mask[i]) said[i] = GONE;
  // What was said becomes why, in the same array; a switch as the category or the element it turns off (−1: none).
  const noWater = style.showWater ? -1 : water, noIon = style.showIons ? -1 : ion, noElement = style.showHydrogens ? -1 : 1;
  for (let i = 0; i < n; i++) {
    const s = said[i], category = categories[i];
    if (radii[i] === 0) said[i] = NO_ATOM;
    else if (s === GONE) said[i] = AWAY;
    else if (s === HIDE) said[i] = HIDDEN;
    else if (s !== SHOW && elements[i] === noElement) said[i] = KIND_OFF;
    else said[i] = s === UNSAID && (category === noWater || category === noIon) ? KIND_OFF : SEEN;
  }
  return said;
}

/** Per atom, 1 when the style and the rules show it: the ribbon that may stand for it, and the partners, aside. */
export function shownAtoms(scene: Scene, style: Style, rules: readonly Rule[]): Uint8Array {
  return whyOf(scene, style, rules).map((why) => (why === SEEN ? 1 : 0));
}

/** What a residue's ribbon is: none (off the layer, or no backbone), drawn, or hidden with its anchor. */
const NONE = 0, DRAWN = 1, VEILED = 2;

/** Per residue, its ribbon: NONE, DRAWN or VEILED. */
function ribbonsOf(scene: Scene, style: Style, rules: readonly Rule[], { guide, anchor, anchored }: Parts,
  why: Uint8Array): Uint8Array {
  const residues = scene.header.residues, layer = new Uint8Array(residues).fill(style.representation === "cartoon" ? 1 : 0);
  // The ribbons `show cartoon` gave since their anchor was last hidden: drawn, the anchor hidden still.
  const given = new Uint8Array(residues), out = new Uint8Array(residues);
  for (const { kind, value, mask, off, away } of rules) {
    const on = kind === "cartoon" ? value : kind === "representation" && value === "cartoon";
    if (off || away || !(on || kind === "cartoon" || (kind === "show" && !value))) continue;
    for (const r of anchored) {
      if (!mask[anchor[r]]) continue;
      if (kind !== "show") layer[r] = on ? 1 : 0;
      if (kind !== "representation") given[r] = on ? 1 : 0;
    }
  }
  if (!layer.includes(1)) return out;
  const codes = secondaryStructure(scene);
  for (const r of anchored) {
    if (!layer[r] || !(guide[r] >= 0 || (codes[r] >= SS_HELIX && codes[r] <= SS_COIL))) continue;
    const seen = why[anchor[r]];
    out[r] = seen === SEEN || (given[r] && (seen === HIDDEN || seen === KIND_OFF)) ? DRAWN : VEILED;
  }
  return out;
}

/** Whether the mask takes, of residue r, backbone atoms alone, its anchor aside, and not the whole of it, hydrogens aside. */
function backboneAlone({ elements, radii }: Scene, { anchor, backbone, members, starts }: Parts, r: number, mask: Uint8Array): boolean {
  let left = false; // whether it leaves a heavy atom of the residue
  for (let k = starts[r]; k < starts[r + 1]; k++) {
    const i = members[k];
    if (radii[i] === 0) continue;
    if (!mask[i]) left ||= elements[i] !== 1;
    else if (!backbone[i] && i !== anchor[r]) return false;
  }
  return left;
}

/** Per atom, the representation the style, then the `draw` rules set (`how`); and, where there is a ribbon to replace it,
 * whether the last such rule on it `named` it: took of its residue backboneAlone. */
function representationsOf(scene: Scene, style: Style, rules: readonly Rule[], parts: Parts, ribbons: Uint8Array):
  { how: Uint8Array; named: Uint8Array } {
  const n = scene.header.atoms, { anchored, backbone, members, starts } = parts;
  // The `draw` rules' masks and what each sets, from 1 on; at 0 the style's. Per atom, the last on it, by its place there.
  const masks: Uint8Array[] = [new Uint8Array(0)], sets = [REPRESENTATIONS.indexOf(style.representation)];
  const last = new Uint32Array(n);
  for (const { kind, value, mask, off } of rules) {
    if (off || kind !== "representation") continue;
    const place = masks.push(mask) - 1;
    sets.push(REPRESENTATIONS.indexOf(value));
    for (let i = 0; i < n; i++) if (mask[i]) last[i] = place;
  }
  const how = new Uint8Array(n), named = new Uint8Array(n);
  for (let i = 0; i < n; i++) how[i] = sets[last[i]];
  if (masks.length > 1) for (const r of anchored) {
    if (ribbons[r] === NONE) continue;
    let asked = 0, alone = false; // of the rule asked last: mostly one takes them all
    for (let k = starts[r]; k < starts[r + 1]; k++) {
      const i = members[k];
      if (!backbone[i] || last[i] === 0) continue;
      if (last[i] !== asked) {
        asked = last[i];
        alone = sets[asked] !== CARTOON && backboneAlone(scene, parts, r, masks[asked]);
      }
      if (alone) named[i] = 1;
    }
  }
  return { how, named };
}

/** The atoms bonded, by the list of bonds: a scene's is replaced, never changed; with the radii they were found with. */
const BONDED = new WeakMap<Uint32Array, { radii: Float32Array; bonded: Uint8Array }>();

/** Per atom, 1 when some bond of the scene joins it to another atom, which a point that is none (radius 0) is not. */
function bondedAtoms({ header, bonds, radii }: Scene): Uint8Array {
  const known = BONDED.get(bonds);
  if (known?.radii === radii && known.bonded.length === header.atoms) return known.bonded;
  const bonded = new Uint8Array(header.atoms);
  for (let k = 0; k < bonds.length; k++) if (radii[bonds[k ^ 1]] !== 0) bonded[bonds[k]] = 1;
  BONDED.set(bonds, { radii, bonded });
  return bonded;
}

/** What is seen of each atom of the scene, why not, and how it is drawn (the head of this file). Pure; off rules skipped. */
export function resolve(scene: Scene, style: Style, rules: readonly Rule[],
  { partners = null, bare = null }: ResolveOptions = {}): Resolved {
  const n = scene.header.atoms, { residueIndex } = scene;
  if (partners && partners.length !== n) throw new Error(`the partner mask has ${partners.length} atoms, the scene ${n}`);
  const parts = partsOf(scene), { guide, anchor, backbone } = parts, bonded = bondedAtoms(scene);
  const why = whyOf(scene, style, rules), ribbons = ribbonsOf(scene, style, rules, parts, why);
  if (bare) for (let r = 0; r < ribbons.length; r++) if (bare[r]) ribbons[r] = NONE;
  const { how, named } = representationsOf(scene, style, rules, parts, ribbons);
  const ball = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const partner = partners !== null && partners[i] !== 0 && why[i] !== AWAY && why[i] !== NO_ATOM;
    if (partner) {
      if (why[i] !== SEEN || how[i] === CARTOON) how[i] = LICORICE;
      why[i] = SEEN;
    }
    const res = residueIndex[i], ribbon = ribbons[res], set = how[i] === CARTOON;
    if (set) how[i] = LICORICE;
    if (ribbon && why[i] === SEEN
      && ((set && guide[res] < 0) || (backbone[i] === REPLACED && how[i] !== SPACEFILL && !named[i]))) {
      if (ribbon === DRAWN) why[i] = IN_RIBBON;
      else if (!partner) why[i] = RIBBON_HIDDEN;
    }
    if (!bonded[i] && how[i] !== SPACEFILL) ball[i] = 1;
  }
  return { why, how, ball, ribbon: ribbons.map((ribbon) => (ribbon === DRAWN ? 1 : 0)), anchor };
}
