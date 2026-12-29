import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE, type Rule, type RuleSetting } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { baseShows, baseText, clipText, kindRuled, ruleText, schemeText } from "../src/ui/in_force.ts";

test("a scheme rule's setting is 'colour' and the Colour button's label in lower case", () => {
  assert.equal(schemeText("category"), "colour molecule type");
  assert.equal(schemeText("chain"), "colour chain");
});

test("a rule's row names its setting and its text, and the frame a rule fixed in time was chosen at", () => {
  assert.equal(ruleText("hide", { text: "protein" }), "hide · protein");
  assert.equal(ruleText("colour #f0962c", { text: "resn UNL and elem C" }), "colour #f0962c · resn UNL and elem C");
  assert.equal(ruleText("hide", { text: "not (byres within 5 of index 0)", frame: 3 }),
    "hide · not (byres within 5 of index 0) · at frame 3");
});

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: ALA 1 (N, H); 2-4: WAT 2 (O, H1, H2); 5-6: WAT 3 (O, H1); 7: NA 4, an ion; 8: UNL 5, a carbon. */
function sample(): Scene {
  const atoms: [string, string, number, number, string][] = [
    ["N", "ALA", 1, 7, "protein"], ["H", "ALA", 1, 1, "protein"],
    ["O", "WAT", 2, 8, "water"], ["H1", "WAT", 2, 1, "water"], ["H2", "WAT", 2, 1, "water"],
    ["O", "WAT", 3, 8, "water"], ["H1", "WAT", 3, 1, "water"],
    ["NA", "NA", 4, 11, "ion"],
    ["C1", "UNL", 5, 6, "ligand"],
  ];
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const residues: number[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) residues.push(a[2]);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [1, 1, 1]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(n * 3),
    elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((_, r) => residueTable.indexOf(atoms[residueIndex.indexOf(r)][1]))),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues),
  };
}

/** A rule on the atoms listed. */
const rule = (setting: RuleSetting, atoms: number[], text = "sel"): Rule =>
  ({ ...setting, text, mask: Uint8Array.from({ length: 9 }, (_, i) => (atoms.includes(i) ? 1 : 0)) }) as Rule;
const WATER = [2, 3, 4, 5, 6];
const show = (atoms: number[]) => rule({ kind: "show", value: true }, atoms);
const hide = (atoms: number[]) => rule({ kind: "show", value: false }, atoms);
/** A colour rule on every atom: not a show or hide rule. */
const color = () => rule({ kind: "color", value: [1, 2, 3] }, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
const ballstick = (atoms: number[]) => rule({ kind: "representation", value: "ballstick" }, atoms);

test("the base row names the base representation as its button does and the colour scheme", () => {
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "cartoon" }), "base · cartoon · element");
  assert.equal(baseText(DEFAULT_STYLE), "base · cartoon · element");
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "spacefill" }), "base · spacefill · element");
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "ballstick", color: "category" }),
    "base · ball & stick · molecule type");
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "cartoon", color: "chain" }), "base · cartoon · chain");
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "cartoon", color: "ss" }),
    "base · cartoon · secondary structure");
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "spacefill", color: "rainbow" }),
    "base · spacefill · rainbow n→c");
});

test("the base row names the stick thickness when it is not 1", () => {
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "licorice", thickness: 1 }), "base · licorice · element");
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "licorice", thickness: 2 }),
    "base · licorice · element · sticks 2×");
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "cartoon", color: "chain", thickness: 1.5 }),
    "base · cartoon · chain · sticks 1.5×");
  assert.equal(baseText({ ...DEFAULT_STYLE, representation: "spacefill", thickness: 0.5 }),
    "base · spacefill · element · sticks 0.5×");
});

test("the plane row shows only while a front clipping plane is set, to one decimal", () => {
  assert.equal(clipText(null), null);
  assert.equal(clipText(4), "clipping plane · 4.0 Å in front of the centre");
  assert.equal(clipText(-2.345), "clipping plane · -2.3 Å in front of the centre");
});

test("the base shows a kind as its switch says", () => {
  assert.equal(baseShows(DEFAULT_STYLE, "water"), false);
  assert.equal(baseShows(DEFAULT_STYLE, "ions"), false);
  assert.equal(baseShows(DEFAULT_STYLE, "hydrogens"), true);
  const turned = { ...DEFAULT_STYLE, showWater: true, showIons: true, showHydrogens: false };
  assert.equal(baseShows(turned, "water"), true);
  assert.equal(baseShows(turned, "ions"), true);
  assert.equal(baseShows(turned, "hydrogens"), false);
});

test("with no show or hide rule on some of it, a kind is touched by none", () => {
  const scene = sample();
  assert.equal(kindRuled(scene, [], "water"), false);
  assert.equal(kindRuled(scene, [color(), ballstick(WATER)], "water"), false);
  assert.equal(kindRuled(scene, [show([0, 8])], "water"), false);
  assert.equal(kindRuled(scene, [show([0, 8])], "ions"), false);
  assert.equal(kindRuled(scene, [show([0, 2, 5, 7, 8])], "hydrogens"), false);
  assert.equal(kindRuled(null, [show(WATER)], "water"), false);
});

test("`show water` touches the water, and the hydrogens (the water's)", () => {
  const scene = sample();
  const rules = [hide([0]), show(WATER)];
  assert.deepEqual((["water", "ions", "hydrogens"] as const).map((kind) => kindRuled(scene, rules, kind)), [true, false, true]);
});

test("show and hide rules alike touch a kind, whatever the base and whatever later rules do", () => {
  const scene = sample();
  assert.equal(kindRuled(scene, [hide([2]), color(), show([5]), hide(WATER), ballstick(WATER)], "water"), true);
  assert.equal(kindRuled(scene, [show([5])], "water"), true);
  // Only the oxygens: no hydrogen touched.
  assert.equal(kindRuled(scene, [hide([2, 5])], "hydrogens"), false);
  // The protein's hydrogen, by element 1.
  assert.equal(kindRuled(scene, [hide([1])], "hydrogens"), true);
});

test("an off rule touches no kind", () => {
  const scene = sample();
  const off = (r: Rule): Rule => ({ ...r, off: true });
  assert.equal(kindRuled(scene, [off(hide([2])), color(), show([5])], "water"), true);
  assert.equal(kindRuled(scene, [off(hide(WATER))], "water"), false);
  assert.equal(kindRuled(scene, [off(hide([1])), hide([3])], "hydrogens"), true);
});

test("ions, by category; on a scene with no such category none is touched", () => {
  const scene = sample();
  assert.equal(kindRuled(scene, [show([7])], "ions"), true);
  const noIons: Scene = { ...scene, header: { ...scene.header, categories: CATEGORIES.filter((c) => c !== "ion") } };
  assert.equal(kindRuled(noIons, [show([7])], "ions"), false);
});
