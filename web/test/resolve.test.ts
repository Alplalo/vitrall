// What is seen of each atom (core/resolve.ts), clause by clause, on a protein (an alanine with its hydrogens, a glycine, a
// proline), a nucleotide, a ligand, an ion and a water.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build, drawAsLicorice, hiddenAtoms } from "../src/core/palette.ts";
import { AWAY, HIDDEN, IN_RIBBON, KIND_OFF, NO_ATOM, resolve, type ResolveOptions, RIBBON_HIDDEN, sameAtoms, SEEN, shownAtoms }
  from "../src/core/resolve.ts";
import type { Scene } from "../src/core/scene.ts";
import { DEFAULT_STYLE, REPRESENTATIONS, type Rule, type RuleSetting, type Style } from "../src/core/style.ts";
import { sceneStyle } from "../src/ui/style_panel.ts";

const RESIDUES: [name: string, category: string, atoms: string[]][] = [
  ["ALA", "protein", ["N", "CA", "C", "O", "CB", "H", "HA"]],
  ["GLY", "protein", ["N", "CA", "C", "O"]],
  ["PRO", "protein", ["N", "CA", "C", "O", "CB", "CD"]],
  ["DA", "nucleic", ["P", "OP1", "O5'", "C4'", "C1'", "N9"]],
  ["BEN", "ligand", ["C1", "N1", "H2"]],
  ["ZN", "ion", ["ZN"]],
  ["HOH", "water", ["O"]],
];
const ATOMS = RESIDUES.flatMap(([resn, category, atoms], residue) => atoms.map((name) => ({ resn, category, residue, name })));
const N = ATOMS.length, CATEGORIES = ["protein", "nucleic", "ligand", "ion", "water"];
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8, P: 15, Z: 30 };
const NAMES = [...new Set(ATOMS.map((a) => a.name))];

/** The scene: each residue's atoms bonded in a row, those alone in theirs without a bond. */
function scene(): Scene {
  const bonds = ATOMS.flatMap((a, i) => (i > 0 && ATOMS[i - 1].residue === a.residue ? [i - 1, i] : []));
  const R = RESIDUES.length;
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: N, bonds: bonds.length / 2, residues: R,
      bounds: [[0, 0, 0], [60, 5, 5]], box: null, categories: CATEGORIES,
      names: { atoms: NAMES, residues: RESIDUES.map(([name]) => name), chains: ["A"] }, arrays: {} },
    positions: Float32Array.from(ATOMS.flatMap((_, i) => [1.5 * i, i % 2, i % 3])),
    elements: Uint8Array.from(ATOMS, (a) => ELEMENTS[a.name[0]]), categories: Uint8Array.from(ATOMS, (a) => CATEGORIES.indexOf(a.category)),
    radii: new Float32Array(N).fill(1.5), residueIndex: Uint32Array.from(ATOMS, (a) => a.residue), bonds: Uint32Array.from(bonds),
    atomNames: Uint16Array.from(ATOMS, (a) => NAMES.indexOf(a.name)), residueNames: Uint16Array.from({ length: R }, (_, r) => r),
    residueChains: new Uint16Array(R), residueNumbers: Int32Array.from({ length: R }, (_, r) => r + 1),
  };
}

/** The atoms of these words, `ALA` or `ALA.CB`. */
const mask = (words: string): Uint8Array => Uint8Array.from(ATOMS, (a) => (words.split(" ").includes(a.resn)
  || words.split(" ").includes(`${a.resn}.${a.name}`) ? 1 : 0));
const rule = (setting: RuleSetting, words: string): Rule => ({ ...setting, text: words, mask: mask(words) });
const show = (words: string) => rule({ kind: "show", value: true }, words);
const hide = (words: string) => rule({ kind: "show", value: false }, words);
const ribbonOn = (words: string) => rule({ kind: "cartoon", value: true }, words);
const ribbonOff = (words: string) => rule({ kind: "cartoon", value: false }, words);
const draw = (how: Style["representation"], words: string) => rule({ kind: "representation", value: how }, words);
const away = (words: string): Rule => ({ ...hide(words), away: true });

const CARTOON: Style = { ...DEFAULT_STYLE, showWater: true, showIons: true };
const LICORICE: Style = { ...CARTOON, representation: "licorice" };
const PROTEIN = "ALA GLY PRO", ALL = "ALA GLY PRO DA BEN ZN HOH";

/** What is said of the scene: each atom's why by its word, and the residues whose ribbon is drawn. */
function said(style: Style, rules: Rule[], options?: ResolveOptions) {
  const { why, how, ball, ribbon } = resolve(scene(), style, rules, options);
  const at = (word: string) => ATOMS.findIndex((a) => `${a.resn}.${a.name}` === word);
  return { why: (word: string) => why[at(word)], how: (word: string) => REPRESENTATIONS[how[at(word)]], ball: (word: string) => ball[at(word)],
    ribbons: RESIDUES.flatMap(([name], r) => (ribbon[r] ? [name] : [])),
    seen: ATOMS.flatMap((a, i) => (why[i] === SEEN ? [`${a.resn}.${a.name}`] : [])) };
}

test("the last show or hide on an atom decides; with none, the switches of water, ions and hydrogens; an off rule none", () => {
  const base = said({ ...LICORICE, showWater: false, showIons: false, showHydrogens: false }, []);
  for (const word of ["ALA.H", "ALA.HA", "BEN.H2", "ZN.ZN", "HOH.O"]) assert.equal(base.why(word), KIND_OFF, word);
  for (const word of ["ALA.N", "DA.P", "BEN.C1"]) assert.equal(base.why(word), SEEN, word);
  const last = said(LICORICE, [show("ALA"), hide("ALA.CB BEN"), show("BEN.C1")]);
  assert.deepEqual([last.why("ALA.CB"), last.why("ALA.N"), last.why("BEN.C1"), last.why("BEN.N1")], [HIDDEN, SEEN, SEEN, HIDDEN]);
  assert.equal(said(LICORICE, [{ ...hide("BEN"), off: true }]).why("BEN.C1"), SEEN);
});

test("show shows waters and ions too, but a hydrogen only while hydrogens are on, unless of such kinds alone", () => {
  const off: Style = { ...LICORICE, showWater: false, showIons: false, showHydrogens: false };
  const all = said(off, [show(ALL)]);
  assert.deepEqual([all.why("ZN.ZN"), all.why("HOH.O"), all.why("BEN.C1")], [SEEN, SEEN, SEEN]);
  assert.deepEqual([all.why("ALA.H"), all.why("BEN.H2")], [KIND_OFF, KIND_OFF]);
  assert.equal(said({ ...off, showHydrogens: true }, [show(ALL)]).why("ALA.H"), SEEN);
  assert.equal(said(off, [show("BEN.H2 ZN HOH")]).why("BEN.H2"), SEEN);
});

test("show of the very atoms of an earlier hide gives each back what was said of it before; one hidden then, its switch", () => {
  const off: Style = { ...LICORICE, showWater: false, showIons: false };
  const back = said(off, [show("ZN"), hide("BEN.C1"), hide(ALL), show(ALL)]);
  assert.deepEqual([back.why("ZN.ZN"), back.why("HOH.O"), back.why("BEN.C1"), back.why("ALA.CB")], [SEEN, KIND_OFF, SEEN, SEEN]);
  // Not of other atoms, nor of an off hide: a show as any other.
  assert.equal(said(off, [hide(ALL), show("ALA GLY PRO DA BEN HOH")]).why("HOH.O"), SEEN);
  assert.equal(said(off, [{ ...hide(ALL), off: true }, show(ALL)]).why("HOH.O"), SEEN);
  // Each of several gives back what its own hide found, not one of other atoms between the same first and last.
  const each = said(off, [show("BEN ZN"), hide("PRO.O ZN HOH"), hide("PRO.O BEN HOH"), hide("PRO.CB"), show("PRO.O ZN HOH")]);
  assert.deepEqual(["PRO.O", "ZN.ZN", "HOH.O", "BEN.C1", "PRO.CB"].map(each.why), [SEEN, SEEN, KIND_OFF, HIDDEN, HIDDEN]);
  // Of waters, ions and hydrogens alone, a show shows them.
  assert.equal(said(off, [hide("HOH"), show("HOH")]).why("HOH.O"), SEEN);
  const rules = [hide(PROTEIN)], s = scene();
  const { atoms, cartoon } = build(s, CARTOON), again = build(s, CARTOON, [...rules, show(PROTEIN)]);
  assert.deepEqual([again.atoms, again.cartoon], [atoms, cartoon]);
});

test("the ribbon is its anchor's layer: the style, draw cartoon and show cartoon put it on, hide cartoon off", () => {
  assert.deepEqual(said(CARTOON, []).ribbons, ["ALA", "GLY", "PRO", "DA"]);
  assert.deepEqual(said(LICORICE, []).ribbons, []);
  assert.deepEqual(said(LICORICE, [draw("cartoon", "ALA"), ribbonOn("GLY.CA DA.P PRO.CB BEN")]).ribbons, ["ALA", "GLY", "DA"]);
  const off = said(CARTOON, [ribbonOff("ALA")]);
  assert.deepEqual(off.ribbons, ["GLY", "PRO", "DA"]);
  assert.deepEqual([off.why("ALA.C"), off.how("ALA.C"), off.why("GLY.C")], [SEEN, "licorice", IN_RIBBON]);
  // Another representation keeps it.
  assert.deepEqual(said(CARTOON, [draw("ballstick", ALL)]).ribbons, ["ALA", "GLY", "PRO", "DA"]);
});

test("hiding the anchor hides the ribbon and brings no sticks; showing it, or show cartoon, gives it back", () => {
  const hidden = said(CARTOON, [draw("licorice", "ALA"), hide("ALA.CA GLY.CA DA.P")]);
  assert.deepEqual(hidden.ribbons, ["PRO"]);
  for (const word of ["ALA.N", "ALA.C", "ALA.H", "GLY.O", "DA.OP1", "DA.O5'"]) assert.equal(hidden.why(word), RIBBON_HIDDEN, word);
  assert.deepEqual([hidden.why("ALA.CA"), hidden.why("DA.P")], [HIDDEN, HIDDEN]);
  assert.deepEqual([hidden.why("ALA.CB"), hidden.why("DA.C1'")], [SEEN, SEEN]); // as they were
  assert.deepEqual(said(CARTOON, [hide("ALA"), show("ALA.CA")]).ribbons, ["ALA", "GLY", "PRO", "DA"]);
  // show cartoon of atoms hidden: the ribbon alone, until they are hidden again.
  const given = said(CARTOON, [hide(ALL), ribbonOn("ALA DA")]);
  assert.deepEqual([given.ribbons, given.seen, given.why("ALA.CB")], [["ALA", "DA"], [], HIDDEN]);
  assert.deepEqual(said(CARTOON, [ribbonOn("ALA"), hide("ALA")]).ribbons, ["GLY", "PRO", "DA"]);
  assert.deepEqual(said(CARTOON, [hide("ALA"), ribbonOn("ALA"), hide("ALA.CA")]).ribbons, ["GLY", "PRO", "DA"]);
});

test("a ribbon replaces the backbone and what is set to cartoon, but not a proline's N nor atoms in spacefill", () => {
  const plain = said(CARTOON, []);
  assert.deepEqual(plain.seen, ["DA.C4'", "DA.C1'", "DA.N9", "BEN.C1", "BEN.N1", "BEN.H2", "ZN.ZN", "HOH.O"]);
  const sides = said(CARTOON, [draw("licorice", "ALA PRO DA")]);
  assert.deepEqual(sides.seen.slice(0, 7), ["ALA.CA", "ALA.CB", "ALA.HA", "PRO.N", "PRO.CA", "PRO.CB", "PRO.CD"]);
  assert.deepEqual([sides.why("ALA.N"), sides.why("DA.P")], [IN_RIBBON, IN_RIBBON]);
  const full = said(CARTOON, [draw("spacefill", ALL)]);
  assert.deepEqual([full.seen.length, full.ribbons.length], [N, 4]);
  // The style spacefill, its ribbon put on and hidden with its CA: no holes either.
  assert.equal(said({ ...CARTOON, representation: "spacefill" }, [ribbonOn(ALL), hide("ALA.CA")]).seen.length, N - 1);
});

test("backbone atoms alone in their last draw rule are drawn, the CA and the hydrogens aside; a whole residue's are not", () => {
  const named = said(CARTOON, [draw("licorice", "ALA.N ALA.CA GLY.C DA.P")]);
  assert.deepEqual([named.why("ALA.N"), named.why("GLY.C"), named.why("DA.P"), named.why("ALA.C")], [SEEN, SEEN, SEEN, IN_RIBBON]);
  assert.equal(named.ribbons.length, 4);
  assert.equal(said(CARTOON, [draw("licorice", "ALA.N"), hide("ALA.CA")]).why("ALA.N"), SEEN);
  // With another atom of the residue, no; nor the whole of it, which for a glycine is its backbone.
  assert.equal(said(CARTOON, [draw("licorice", "ALA.N ALA.CB")]).why("ALA.N"), IN_RIBBON);
  assert.equal(said(CARTOON, [draw("licorice", "GLY")]).why("GLY.N"), IN_RIBBON);
  assert.equal(said(CARTOON, [draw("licorice", "ALA.N ALA.CA ALA.C ALA.O ALA.CB")]).why("ALA.N"), IN_RIBBON);
  // The last rule counts, and draw cartoon asks for the ribbon.
  assert.equal(said(CARTOON, [draw("licorice", "ALA.N"), draw("ballstick", "ALA")]).why("ALA.N"), IN_RIBBON);
  assert.equal(said(CARTOON, [draw("licorice", "ALA"), draw("ballstick", "ALA.N")]).how("ALA.N"), "ballstick");
  // Each atom asks its own last rule, by all that rule took: here N's took CB too, and C's did not.
  const two = said(CARTOON, [draw("licorice", "ALA.N ALA.CB GLY.O"), draw("ballstick", "ALA.CB ALA.HA"), draw("ballstick", "ALA.C")]);
  assert.deepEqual([two.why("ALA.N"), two.why("ALA.C"), two.why("GLY.O"), two.why("ALA.O")], [IN_RIBBON, SEEN, SEEN, IN_RIBBON]);
  assert.equal(said(CARTOON, [draw("cartoon", "ALA.N DA.P")]).why("ALA.N"), IN_RIBBON);
});

test("a ribbon with no geometry is none: its residue's atoms are drawn, and drawAsLicorice draws them so", () => {
  const bare = [1, 0, 0, 0, 0, 0, 0], got = said(CARTOON, [hide("ALA.O")], { bare });
  assert.deepEqual(got.ribbons, ["GLY", "PRO", "DA"]);
  assert.deepEqual(got.seen.slice(0, 7), ["ALA.N", "ALA.CA", "ALA.C", "ALA.CB", "ALA.H", "ALA.HA", "DA.C4'"]);
  const s = scene(), built = build(s, CARTOON, [hide("ALA.O")]);
  drawAsLicorice(s, CARTOON, [hide("ALA.O")], built, bare);
  assert.deepEqual(ATOMS.flatMap((a, i) => (built.atoms[i * 4 + 3] > 0 ? [`${a.resn}.${a.name}`] : [])), got.seen);
  // With partners, and a ribbon hidden with its CA.
  const rules = [draw("ballstick", "ALA.CB"), hide("ALA.CA ALA.O")], partners = mask("ALA.O HOH");
  assert.deepEqual(said(CARTOON, rules, { bare, partners }).seen.slice(0, 6), ["ALA.N", "ALA.C", "ALA.O", "ALA.CB", "ALA.H", "ALA.HA"]);
});

test("an atom no bond names is a ball in every representation but spacefill", () => {
  for (const representation of REPRESENTATIONS) {
    const { ball, how } = said({ ...CARTOON, representation }, []), wanted = representation === "spacefill" ? 0 : 1;
    assert.deepEqual([ball("ZN.ZN"), ball("HOH.O"), ball("BEN.C1")], [wanted, wanted, 0], representation);
    assert.equal(how("BEN.C1"), representation === "cartoon" ? "licorice" : representation);
    const radius = build(scene(), { ...CARTOON, representation, thickness: 2 }).atoms[(N - 2) * 4 + 3];
    assert.equal(radius, Math.fround(1.5 * (wanted ? 0.28 : 1)), representation);
  }
});

test("a partner is seen whatever rule or switch hides it, but never one of a hidden object; no show undoes that", () => {
  const off: Style = { ...CARTOON, showWater: false, showIons: false }, partners = mask("ALA BEN HOH ZN");
  const rules = [hide("BEN ALA.CB"), draw("ballstick", "BEN")];
  const got = said(off, rules, { partners });
  for (const word of ["BEN.C1", "ALA.CB", "HOH.O", "ZN.ZN"]) assert.equal(got.why(word), SEEN, word);
  assert.deepEqual([got.how("BEN.C1"), got.how("ALA.CB")], ["licorice", "licorice"]);
  assert.equal(got.ball("HOH.O"), 1);
  // On its ribbon the backbone stays replaced; hidden with its CA, the whole residue is drawn.
  assert.equal(got.why("ALA.C"), IN_RIBBON);
  const whole = said(off, [hide("ALA.CA")], { partners });
  assert.deepEqual([whole.ribbons.includes("ALA"), whole.why("ALA.CA"), whole.why("ALA.C")], [false, SEEN, SEEN]);
  const gone = said(off, [away("ALA BEN"), show(ALL), ribbonOn(ALL)], { partners });
  for (const word of ["ALA.CA", "ALA.CB", "BEN.C1"]) assert.equal(gone.why(word), AWAY, word);
  assert.deepEqual([gone.ribbons, gone.why("HOH.O")], [["GLY", "PRO", "DA"], SEEN]);
  assert.throws(() => said(off, [], { partners: new Uint8Array(2) }), /partner mask has 2 atoms/);
});

test("shownAtoms is what the style and the rules show; hiddenAtoms, what is neither drawn nor in its ribbon", () => {
  const s = scene();
  s.radii[ATOMS.findIndex((a) => a.name === "H2")] = 0; // a point that is no atom
  assert.equal(resolve(s, CARTOON, []).why[ATOMS.findIndex((a) => a.name === "H2")], NO_ATOM);
  assert.equal(shownAtoms(s, CARTOON, [hide("ALA")]).reduce((sum, v) => sum + v, 0), N - 7 - 1);
  assert.equal(hiddenAtoms(s, CARTOON, [], null), 0);
  assert.equal(hiddenAtoms(s, CARTOON, [hide("GLY.CA")], null), 4); // the glycine, its ribbon hidden with its CA
  assert.equal(hiddenAtoms(s, CARTOON, [hide("GLY.CA")], mask("ALA GLY.N")), 1);
  assert.equal(hiddenAtoms(s, CARTOON, [hide("BEN"), away("ZN")], null, mask("BEN ZN")), 1);
});

test("the panel's scheme (sceneStyle) is that of what is drawn or in a ribbon drawn, not of what a hidden ribbon replaces", () => {
  const s = scene(), colours: Rule[] = [rule({ kind: "scheme", value: "chain" }, "DA BEN ZN HOH")];
  const color = (...rules: Rule[]) => sceneStyle(s, CARTOON, [...colours, ...rules]).color;
  assert.equal(color(), CARTOON.color); // the ribbons', by the base's scheme
  assert.equal(color(hide(PROTEIN)), "chain");
  assert.equal(color(hide("ALA.CA GLY.CA PRO.CA")), "chain"); // the same picture
  assert.equal(color(hide(PROTEIN), ribbonOn(PROTEIN)), CARTOON.color); // the ribbon alone given back
});

test("sameAtoms compares the atoms two masks hold, whatever their bytes", () => {
  assert.equal(sameAtoms([1, 0, 2], [255, 0, 1]), true);
  assert.equal(sameAtoms([1, 0], [1, 1]), false);
  assert.equal(sameAtoms([], [0]), false);
  assert.equal(sameAtoms([1, 0, 1, 0], [0, 0, 1, 1], 1, 3), true); // of those from 1 to before 3
});
