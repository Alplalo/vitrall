import assert from "node:assert/strict";
import { test } from "node:test";
import { build, CATEGORY, CHAIN_COLORS, DEFAULT_STYLE, drawAsLicorice, partOpacities, REPRESENTATION_NAMES,
  REPRESENTATIONS, type Rule, type RuleSetting, selectionStyle, SS_COLORS, type Style } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { secondaryStructure, SS_HELIX, SS_SHEET } from "../src/core/secondary.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** Atoms of a small scene: element, category, position and radius; each its own residue. */
const ATOMS: { elem: number; category: string; at: [number, number, number]; radius: number }[] = [
  { elem: 6, category: "protein", at: [0, 0, 0], radius: 1.7 }, // 0: protein carbon
  { elem: 7, category: "protein", at: [1.4, 0, 0], radius: 1.55 }, // 1: protein nitrogen
  { elem: 1, category: "protein", at: [-1, 0, 0], radius: 1.1 }, // 2: protein hydrogen
  { elem: 8, category: "water", at: [10, 0, 0], radius: 1.52 }, // 3: water oxygen
  { elem: 11, category: "ion", at: [0, -10, 0], radius: 2.27 }, // 4: sodium
  { elem: 6, category: "ligand", at: [0, 0, 5], radius: 1.7 }, // 5: ligand carbon
  { elem: 7, category: "ligand", at: [0, 1.3, 5], radius: 1.55 }, // 6: ligand nitrogen
];

function scene(): Scene {
  const n = ATOMS.length;
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 2, residues: n,
      bounds: [[-100, -100, -100], [100, 100, 100]], box: null, categories: CATEGORIES,
      names: { atoms: ATOMS.map((_, i) => `A${i}`), residues: ["RES"], chains: [""] }, arrays: {},
    },
    positions: new Float32Array(ATOMS.flatMap((a) => a.at)),
    elements: new Uint8Array(ATOMS.map((a) => a.elem)),
    categories: new Uint8Array(ATOMS.map((a) => CATEGORIES.indexOf(a.category))),
    radii: new Float32Array(ATOMS.map((a) => a.radius)),
    residueIndex: new Uint32Array(ATOMS.map((_, i) => i)),
    bonds: new Uint32Array([0, 1, 5, 6]),
    atomNames: new Uint16Array(ATOMS.map((_, i) => i)),
    residueNames: new Uint16Array(n),
    residueChains: new Uint16Array(n),
    residueNumbers: new Int32Array(ATOMS.map((_, i) => i + 1)),
  };
}

/** A rule on the atoms listed. */
function rule(setting: RuleSetting, atoms: number[], text = "test"): Rule {
  const mask = new Uint8Array(ATOMS.length);
  for (const i of atoms) mask[i] = 1;
  return { ...setting, text, mask };
}

const radii = (atoms: Float32Array) => Array.from({ length: atoms.length / 4 }, (_, i) => atoms[i * 4 + 3]);
const f = Math.fround, LONE = [2, 3, 4]; // the atoms no bond names: balls in every representation but spacefill
const ballOf = (i: number) => f(f(ATOMS[i].radius) * 0.28), pack = (r: number, g: number, b: number) => (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0;
/** The default style as spacefill, the representation these tests take as the base. */
const SPACEFILL: Style = { ...DEFAULT_STYLE, representation: "spacefill" };
const ALL: Style = { ...SPACEFILL, showWater: true, showIons: true };

test("without rules, each representation gives its radii, sticks and the style's own stick radius", () => {
  const s = scene();
  const vdw = ATOMS.map((a) => f(a.radius));
  const spacefill = build(s, ALL);
  assert.deepEqual(radii(spacefill.atoms), vdw);
  assert.deepEqual(Array.from(spacefill.sticks), [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(spacefill.bondRadius, 0);
  const ballstick = build(s, { ...ALL, representation: "ballstick" });
  assert.deepEqual(radii(ballstick.atoms), ATOMS.map((a) => f(f(a.radius) * 0.28)));
  assert.deepEqual(Array.from(ballstick.sticks), ATOMS.map(() => f(0.16)));
  assert.equal(ballstick.bondRadius, 0.16);
  const licorice = build(s, { ...ALL, representation: "licorice" });
  assert.deepEqual(radii(licorice.atoms), ATOMS.map((_, i) => (LONE.includes(i) ? ballOf(i) : f(0.24))));
  assert.deepEqual(Array.from(licorice.sticks), ATOMS.map(() => f(0.24)));
  assert.equal(licorice.bondRadius, 0.24);
  // Positions are those of the scene; an empty list of rules is no rules.
  for (let i = 0; i < ATOMS.length; i++) {
    assert.deepEqual(Array.from(spacefill.atoms.subarray(i * 4, i * 4 + 3)), ATOMS[i].at.map(f));
  }
  for (const style of [DEFAULT_STYLE, ALL, { ...DEFAULT_STYLE, representation: "licorice" as const, color: "category" as const }]) {
    assert.deepEqual(build(s, style, []), build(s, style));
  }
});

test("the thickness scales the sticks: licorice at 2 is twice its radius at 1; spacefill and the balls are unchanged", () => {
  const s = scene();
  const one = build(s, { ...ALL, representation: "licorice" });
  const two = build(s, { ...ALL, representation: "licorice", thickness: 2 });
  assert.deepEqual(radii(two.atoms), radii(one.atoms).map((r, i) => (LONE.includes(i) ? r : f(r * 2))));
  assert.deepEqual(Array.from(two.sticks), Array.from(one.sticks).map((r) => f(r * 2)));
  assert.deepEqual(radii(two.atoms), ATOMS.map((_, i) => (LONE.includes(i) ? ballOf(i) : f(0.48))));
  assert.equal(two.bondRadius, 0.48);
  // Spacefill: the radii, sticks and bounds of thickness 1.
  const spacefill = build(s, ALL);
  for (const thickness of [0.5, 2, 2.5]) {
    const thick = build(s, { ...ALL, thickness });
    assert.deepEqual(radii(thick.atoms), radii(spacefill.atoms));
    assert.deepEqual(Array.from(thick.sticks), Array.from(spacefill.sticks));
    assert.deepEqual(thick.bounds, spacefill.bounds);
  }
  // Ball and stick: the balls as at 1, the sticks scaled.
  const ballstick = build(s, { ...ALL, representation: "ballstick", thickness: 2 });
  assert.deepEqual(radii(ballstick.atoms), ATOMS.map((a) => f(f(a.radius) * 0.28)));
  assert.deepEqual(Array.from(ballstick.sticks), ATOMS.map(() => f(0.32)));
  // A licorice rule on a spacefill base: its atoms' sticks scaled too.
  const ruled = build(s, { ...ALL, thickness: 1.5 }, [rule({ kind: "representation", value: "licorice" }, [5, 6])]);
  assert.deepEqual(radii(ruled.atoms), [...ATOMS.slice(0, 5).map((a) => f(a.radius)), f(0.36), f(0.36)]);
});

test("without rules, the toggles hide water, ions and hydrogens: no radius, no sticks, outside the bounds", () => {
  const s = scene();
  const built = build(s, { ...DEFAULT_STYLE, representation: "licorice", showHydrogens: false });
  assert.deepEqual(radii(built.atoms), [0.24, 0.24, 0, 0, 0, 0.24, 0.24].map(f));
  assert.deepEqual(Array.from(built.sticks), [0.24, 0.24, 0, 0, 0, 0.24, 0.24].map(f));
  // Atoms 0, 1, 5 and 6, each grown by 0.24.
  const [lo, hi] = built.bounds;
  [[-0.24, -0.24, -0.24], [1.4 + 0.24, 1.3 + 0.24, 5.24]].forEach((want, k) => {
    const got = k === 0 ? lo : hi;
    for (let j = 0; j < 3; j++) assert.ok(Math.abs(got[j] - want[j]) < 1e-6, `bounds ${lo} ${hi}`);
  });
});

test("show overrides the water, ion and hydrogen toggles, both ways", () => {
  const s = scene();
  const style: Style = { ...SPACEFILL, showHydrogens: false }; // water, ions and hydrogens hidden
  const built = build(s, style, [rule({ kind: "show", value: true }, [2, 3]), rule({ kind: "show", value: false }, [0])]);
  assert.deepEqual(radii(built.atoms), [0, f(1.55), f(1.1), f(1.52), 0, f(1.7), f(1.55)]);
  const shown = build(s, ALL, [rule({ kind: "show", value: false }, [3, 4])]);
  assert.deepEqual(radii(shown.atoms), [f(1.7), f(1.55), f(1.1), 0, 0, f(1.7), f(1.55)]);
  // Sticks follow: hidden atoms have none.
  const sticks = build(s, { ...style, representation: "ballstick" }, [rule({ kind: "show", value: true }, [3]),
    rule({ kind: "show", value: false }, [1])]);
  assert.deepEqual(Array.from(sticks.sticks), [0.16, 0, 0, 0.16, 0, 0.16, 0.16].map(f));
});

test("rules apply in order: a later rule wins on the atoms it shares with an earlier one", () => {
  const s = scene();
  const built = build(s, ALL, [
    rule({ kind: "color", value: [255, 0, 0] }, [0, 1, 5]),
    rule({ kind: "color", value: [0, 0, 255] }, [1]),
    rule({ kind: "show", value: false }, [5, 6]),
    rule({ kind: "show", value: true }, [6]),
    rule({ kind: "representation", value: "licorice" }, [0, 1]),
    rule({ kind: "representation", value: "ballstick" }, [1]),
  ]);
  const base = build(s, ALL).colors;
  assert.deepEqual(Array.from(built.colors), [pack(255, 0, 0), pack(0, 0, 255), base[2], base[3], base[4], pack(255, 0, 0),
    base[6]]);
  assert.deepEqual(radii(built.atoms), [f(0.24), f(f(1.55) * 0.28), f(1.1), f(1.52), f(2.27), 0, f(1.55)]);
  assert.deepEqual(Array.from(built.sticks), [0.24, 0.16, 0, 0, 0, 0, 0].map(f));
});

test("representation sets each atom's own radius and sticks, and colour sets its colour, hidden or not", () => {
  const s = scene();
  const style: Style = { ...DEFAULT_STYLE, representation: "licorice" }; // water and ions hidden
  const built = build(s, style, [
    rule({ kind: "representation", value: "spacefill" }, [5]),
    rule({ kind: "representation", value: "ballstick" }, [6, 3]),
    rule({ kind: "color", value: [240, 150, 44] }, [3, 6]),
  ]);
  // Atom 3 is a hidden water: its representation and colour change, but it stays hidden.
  assert.deepEqual(radii(built.atoms), [f(0.24), f(0.24), ballOf(2), 0, 0, f(1.7), f(f(1.55) * 0.28)]);
  assert.deepEqual(Array.from(built.sticks), [0.24, 0.24, 0.24, 0, 0, 0, 0.16].map(f));
  const base = build(s, style).colors;
  assert.deepEqual(Array.from(built.colors), [base[0], base[1], base[2], pack(240, 150, 44), base[4], base[5],
    pack(240, 150, 44)]);
  // The style's own stick radius stays the style's.
  assert.equal(built.bondRadius, 0.24);
  // Shown by a later rule, the water is drawn in ball and stick and in its colour.
  const shown = build(s, style, [rule({ kind: "representation", value: "ballstick" }, [3]),
    rule({ kind: "color", value: [1, 2, 3] }, [3]), rule({ kind: "show", value: true }, [3])]);
  assert.equal(shown.atoms[3 * 4 + 3], f(f(1.52) * 0.28));
  assert.equal(shown.sticks[3], f(0.16));
  assert.equal(shown.colors[3], pack(1, 2, 3));
});

test("bounds are those of the atoms drawn, with the radii the rules give", () => {
  const s = scene();
  const style: Style = { ...DEFAULT_STYLE, representation: "licorice" };
  // Everything hidden but the water, shown and space-filling.
  const built = build(s, style, [rule({ kind: "show", value: false }, [0, 1, 2, 5, 6]), rule({ kind: "show", value: true }, [3]),
    rule({ kind: "representation", value: "spacefill" }, [3])]);
  const r = f(1.52);
  assert.deepEqual(built.bounds, [[10 - r, -r, -r], [10 + r, r, r]]);
  // Nothing drawn: the scene's own bounds.
  const none = build(s, ALL, [rule({ kind: "show", value: false }, [0, 1, 2, 3, 4, 5, 6])]);
  assert.deepEqual(radii(none.atoms), [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(none.bounds, s.header.bounds);
});

test("a rule whose mask is not on the scene is refused", () => {
  const s = scene();
  assert.throws(() => build(s, ALL, [{ kind: "show", value: false, text: "protein", mask: new Uint8Array(3) }]),
    /the rule on 'protein' has 3 atoms, the scene 7/);
});

const EVERY = [0, 1, 2, 3, 4, 5, 6];
/** A mask on the atoms listed of the small scene. */
const maskOf = (atoms: number[]) => rule({ kind: "show", value: true }, atoms).mask;

test("a scheme rule on every atom gives the colours build gives with that scheme as the base", () => {
  const s = scene();
  for (const scheme of ["chain", "category"] as const) {
    const ruled = build(s, ALL, [rule({ kind: "scheme", value: scheme }, EVERY)]).colors;
    assert.deepEqual(Array.from(ruled), Array.from(build(s, { ...ALL, color: scheme }).colors), scheme);
    assert.notDeepEqual(Array.from(ruled), Array.from(build(s, ALL).colors), scheme);
  }
});

test("scheme and colour rules apply in order: the later wins on the atoms they share", () => {
  const s = scene();
  const base = build(s, ALL).colors, category = build(s, { ...ALL, color: "category" }).colors;
  const scheme = rule({ kind: "scheme", value: "category" }, [0, 1, 5]);
  const color = rule({ kind: "color", value: [1, 2, 3] }, [1, 6]);
  assert.deepEqual(Array.from(build(s, ALL, [scheme, color]).colors),
    [category[0], pack(1, 2, 3), base[2], base[3], base[4], category[5], pack(1, 2, 3)]);
  assert.deepEqual(Array.from(build(s, ALL, [color, scheme]).colors),
    [category[0], category[1], base[2], base[3], base[4], category[5], pack(1, 2, 3)]);
  // The base's own scheme after a colour rule gives the base colour back.
  const back = build(s, ALL, [color, rule({ kind: "scheme", value: "element" }, [1])]).colors;
  assert.equal(back[1], base[1]);
});

test("selectionStyle: the representation and the scheme every atom of the mask shares, else null", () => {
  const s = scene();
  const style: Style = { ...ALL, representation: "licorice", color: "chain" };
  const mask = maskOf([0, 1]);
  assert.deepEqual(selectionStyle(s, style, [], mask), { representation: "licorice", color: "chain" });
  const ballstick = (atoms: number[]) => rule({ kind: "representation", value: "ballstick" }, atoms);
  assert.deepEqual(selectionStyle(s, style, [ballstick([0, 1, 5])], mask), { representation: "ballstick", color: "chain" });
  assert.equal(selectionStyle(s, style, [ballstick([0])], mask).representation, null);
  const color = rule({ kind: "color", value: [1, 2, 3] }, [1]);
  assert.equal(selectionStyle(s, style, [color], mask).color, null);
  assert.equal(selectionStyle(s, style, [color, rule({ kind: "scheme", value: "ss" }, [0, 1])], mask).color, "ss");
  assert.deepEqual(selectionStyle(s, style, [ballstick([0])], maskOf([])), { representation: null, color: null });
});

test("an off rule changes nothing in build and selectionStyle, whatever its kind; on again, it applies", () => {
  const s = scene();
  const off = (r: Rule): Rule => ({ ...r, off: true });
  const rules = [
    rule({ kind: "show", value: false }, [0, 1]),
    rule({ kind: "representation", value: "licorice" }, EVERY),
    rule({ kind: "color", value: [1, 2, 3] }, [5, 6]),
    rule({ kind: "scheme", value: "category" }, EVERY),
    rule({ kind: "cartoon", value: true }, EVERY),
  ];
  const plain = build(s, ALL);
  for (const r of rules) {
    const built = build(s, ALL, [off(r)]);
    assert.deepEqual(radii(built.atoms), radii(plain.atoms), r.kind);
    assert.deepEqual(Array.from(built.colors), Array.from(plain.colors), r.kind);
    assert.deepEqual(Array.from(built.sticks), Array.from(plain.sticks), r.kind);
    assert.deepEqual(built.bounds, plain.bounds, r.kind);
    assert.deepEqual(Array.from(built.cartoon), Array.from(plain.cartoon), r.kind);
  }
  // Off among others: what the others alone give; on again, as before.
  const others = [rules[1], rules[2]];
  const withOff = build(s, ALL, [off(rules[0]), ...others]), alone = build(s, ALL, others);
  assert.deepEqual(radii(withOff.atoms), radii(alone.atoms));
  assert.deepEqual(Array.from(withOff.colors), Array.from(alone.colors));
  assert.notDeepEqual(radii(build(s, ALL, [rules[0], ...others]).atoms), radii(alone.atoms));
  // An off rule's mask is not read, so not checked either.
  assert.doesNotThrow(() => build(s, ALL, [{ kind: "show", value: false, text: "x", mask: new Uint8Array(3), off: true }]));
  // selectionStyle skips it as build does.
  const style: Style = { ...ALL, representation: "licorice", color: "chain" };
  const mask = maskOf([0, 1]);
  const ballstick = rule({ kind: "representation", value: "ballstick" }, [0, 1]);
  const color = rule({ kind: "color", value: [1, 2, 3] }, [0, 1]);
  assert.deepEqual(selectionStyle(s, style, [off(ballstick), off(color)], mask),
    { representation: "licorice", color: "chain" });
  assert.deepEqual(selectionStyle(s, style, [ballstick, off(color)], mask), { representation: "ballstick", color: "chain" });
  assert.deepEqual(selectionStyle(s, style, [ballstick, color], mask), { representation: "ballstick", color: null });
});

test("the representations, in order, with their display names", () => {
  assert.deepEqual(REPRESENTATIONS, ["spacefill", "licorice", "ballstick", "cartoon"]);
  assert.deepEqual(REPRESENTATIONS.map((r) => REPRESENTATION_NAMES[r]), ["Spacefill", "Licorice", "Ball & stick", "Cartoon"]);
});

// Cartoon: a scene of residues, each its atoms' names, category and positions.
type Vec = [number, number, number];
interface ResidueSpec { category: string; atoms: { name: string; at: Vec }[]; resn?: string }
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8 };

/**
 * A scene of these residues, in order (named RES unless given); an atom's element is its name's first letter. Each
 * atom is bonded to the one before it in its residue: an atom alone in its residue has no bond.
 */
function sceneOf(residues: ResidueSpec[]): Scene {
  const atoms = residues.flatMap((r, k) => r.atoms.map((a) => ({ ...a, residue: k, category: r.category })));
  const n = atoms.length;
  const names = [...new Set(atoms.map((a) => a.name))];
  const resns = [...new Set(residues.map((r) => r.resn ?? "RES"))];
  const bonds = atoms.flatMap((a, i) => i > 0 && atoms[i - 1].residue === a.residue ? [i - 1, i] : []);
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: bonds.length / 2, residues: residues.length,
      bounds: [[-100, -100, -100], [100, 100, 100]], box: null, categories: CATEGORIES,
      names: { atoms: names, residues: resns, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a.at)),
    elements: new Uint8Array(atoms.map((a) => ELEMENTS[a.name[0]] ?? 0)),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a.category))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex: new Uint32Array(atoms.map((a) => a.residue)),
    bonds: new Uint32Array(bonds),
    atomNames: new Uint16Array(atoms.map((a) => names.indexOf(a.name))),
    residueNames: new Uint16Array(residues.map((r) => resns.indexOf(r.resn ?? "RES"))),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues.map((_, k) => k + 1)),
  };
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const deg = Math.PI / 180;

/** The atom D from internal coordinates: |CD| = bond, angle BCD, dihedral ABCD (degrees). */
function place(a: Vec, b: Vec, c: Vec, bond: number, angle: number, dihedral: number): Vec {
  const bc = unit(sub(c, b)), nrm = unit(cross(sub(b, a), bc)), m = cross(nrm, bc);
  const d0 = -bond * Math.cos(angle * deg);
  const d1 = bond * Math.sin(angle * deg) * Math.cos(dihedral * deg);
  const d2 = bond * Math.sin(angle * deg) * Math.sin(dihedral * deg);
  return [0, 1, 2].map((k) => c[k] + d0 * bc[k] + d1 * m[k] + d2 * nrm[k]) as Vec;
}

/** An ideal α-helix (φ −57°, ψ −47°) of alanines from standard geometry: N, CA, C, O and a CB each. */
function helix(count: number): ResidueSpec[] {
  const out: ResidueSpec[] = [];
  let n: Vec = [0, 0, 0], ca: Vec = [1.458, 0, 0];
  let c: Vec = [1.458 - 1.525 * Math.cos(111.2 * deg), 1.525 * Math.sin(111.2 * deg), 0];
  for (let k = 0; k < count; k++) {
    if (k > 0) {
      const next = place(n, ca, c, 1.329, 116.2, -47);
      const nextCa = place(ca, c, next, 1.458, 121.7, 180);
      const nextC = place(c, next, nextCa, 1.525, 111.2, -57);
      [n, ca, c] = [next, nextCa, nextC];
    }
    const o = place(n, ca, c, 1.231, 120.5, -47 + 180);
    const cb = place(c, n, ca, 1.53, 110.5, -122.5);
    out.push({ category: "protein", atoms: [{ name: "N", at: n }, { name: "CA", at: ca }, { name: "C", at: c },
      { name: "O", at: o }, { name: "CB", at: cb }] });
  }
  return out;
}

/**
 * A helix of 12 residues (atoms 0–59, five each, the CA second), then a ligand (atoms 60, 61), a water (62) and a
 * protein residue without a backbone (63 its CA, 64 its CB): residues 0–11, 12, 13 and 14.
 */
function cartoonScene(): Scene {
  return sceneOf([...helix(12),
    { category: "ligand", atoms: [{ name: "C1", at: [20, 0, 0] }, { name: "N1", at: [21.3, 0, 0] }] },
    { category: "water", atoms: [{ name: "OW", at: [0, 20, 0] }] },
    { category: "protein", atoms: [{ name: "CA", at: [0, 0, 20] }, { name: "CB", at: [1.5, 0, 20] }] }]);
}
const HELIX = 12, CA = (r: number) => r * 5 + 1;

/** A rule on the atoms listed of the cartoon scene's 65. */
function on(setting: RuleSetting, atoms: number[]): Rule {
  const mask = new Uint8Array(65);
  for (const i of atoms) mask[i] = 1;
  return { ...setting, text: "test", mask };
}

test("cartoon on a helix hides the protein's atoms and marks its residues", () => {
  const s = cartoonScene();
  const built = build(s, { ...ALL, representation: "cartoon" });
  assert.deepEqual(Array.from(built.cartoon), [...Array(HELIX).fill(1), 0, 0, 0]);
  const r = radii(built.atoms);
  // Every atom of the helix is hidden; the ligand and the residue without a backbone draw as licorice, the water (no
  // bond) as a ball of 0.28 times its radius.
  const ball = 1.5 * 0.28;
  assert.deepEqual(r, [...Array(HELIX * 5).fill(0), f(0.24), f(0.24), f(ball), f(0.24), f(0.24)]);
  assert.deepEqual(Array.from(built.sticks), [...Array(HELIX * 5).fill(0), ...Array(5).fill(f(0.24))]);
  assert.equal(built.bondRadius, 0.24);
  // Each residue's colour is its CA's; the water has no CA.
  const colors = Array.from(built.colors);
  assert.deepEqual(Array.from(built.cartoonColors), [...Array.from({ length: HELIX }, (_, k) => colors[CA(k)]), 0, 0,
    colors[63]]);
  // Bounds: the helix's CAs padded by 1.6 Å, and the atoms drawn grown by their radius.
  const lo: Vec = [Infinity, Infinity, Infinity], hi: Vec = [-Infinity, -Infinity, -Infinity];
  const grow = (i: number, pad: number) => {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], s.positions[i * 3 + k] - pad);
      hi[k] = Math.max(hi[k], s.positions[i * 3 + k] + pad);
    }
  };
  for (let k = 0; k < HELIX; k++) grow(CA(k), 1.6);
  for (let i = 60; i < 65; i++) grow(i, i === 62 ? ball : 0.24);
  assert.deepEqual(built.bounds, [lo, hi]);
  // Only the helix: the bounds are its CAs', padded.
  const helixScene = sceneOf(helix(HELIX));
  const alone = build(helixScene, { ...ALL, representation: "cartoon" });
  const cas = Array.from({ length: HELIX }, (_, k) => Array.from(helixScene.positions.subarray(CA(k) * 3, CA(k) * 3 + 3)));
  for (let k = 0; k < 3; k++) {
    assert.equal(alone.bounds[0][k], Math.min(...cas.map((p) => p[k] - 1.6)));
    assert.equal(alone.bounds[1][k], Math.max(...cas.map((p) => p[k] + 1.6)));
  }
});

test("cartoon on a ligand draws it as licorice, and the other representations mark no residue", () => {
  const s = cartoonScene();
  const ligand = [60, 61];
  const built = build(s, ALL, [on({ kind: "representation", value: "cartoon" }, ligand)]);
  const r = radii(built.atoms);
  assert.deepEqual(r.slice(60, 62), [f(0.24), f(0.24)]);
  assert.deepEqual(Array.from(built.sticks).slice(60, 62), [f(0.24), f(0.24)]);
  assert.deepEqual(r.slice(0, 60), Array(60).fill(f(1.5)));
  assert.deepEqual(Array.from(built.cartoon), Array(15).fill(0));
  // The same as licorice on it.
  const licorice = build(s, ALL, [on({ kind: "representation", value: "licorice" }, ligand)]);
  assert.deepEqual(built.atoms, licorice.atoms);
  assert.deepEqual(built.sticks, licorice.sticks);
  for (const representation of ["spacefill", "licorice", "ballstick"] as const) {
    assert.deepEqual(Array.from(build(s, { ...ALL, representation }).cartoon), Array(15).fill(0));
  }
});

test("a residue is cartoon only while its CA is visible and on the ribbon layer; another representation keeps it", () => {
  const s = cartoonScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  // Residue 3's CA hidden, residue 5's CA drawn as ballstick, residue 7's N alone as spacefill.
  const built = build(s, style, [on({ kind: "show", value: false }, [CA(3)]),
    on({ kind: "representation", value: "ballstick" }, [CA(5)]), on({ kind: "representation", value: "spacefill" }, [35])]);
  const cartoon = Array(15).fill(0);
  for (let k = 0; k < HELIX; k++) cartoon[k] = k === 3 ? 0 : 1;
  assert.deepEqual(Array.from(built.cartoon), cartoon);
  const r = radii(built.atoms);
  // Residue 3: its ribbon hidden with its CA, its other atoms set to cartoon do not come out.
  assert.deepEqual(r.slice(15, 20), [0, 0, 0, 0, 0]);
  // Residue 5 stays ribbon: its CA in ball and stick over it, the others hidden.
  assert.deepEqual(r.slice(25, 30), [0, f(f(1.5) * 0.28), 0, 0, 0]);
  // Residue 7 is cartoon: its N, in spacefill, is drawn over the ribbon, the rest hidden.
  assert.deepEqual(r.slice(35, 40), [f(1.5), 0, 0, 0, 0]);
  // Under licorice, a ballstick CA takes no ribbon: no atom is on the layer.
  const licorice = build(s, { ...ALL, representation: "licorice" }, [on({ kind: "representation", value: "ballstick" },
    [CA(5)])]);
  assert.deepEqual(Array.from(licorice.cartoon), Array(15).fill(0));
});

/**
 * The helix with side chains: residue 4 gains an H on its N and a CG, residue 6 is a proline (CG and CD), the last
 * residue an OXT; then a ligand. Its atoms found by residue and name.
 */
function sideChainScene(): { s: Scene; at: (residue: number, name: string) => number; residue: (k: number) => number[] } {
  const residues: ResidueSpec[] = helix(HELIX);
  const near = (k: number, name: string, d: Vec): { name: string; at: Vec } => {
    const a = residues[k].atoms.find((x) => x.name === name)!.at;
    return { name: "", at: [a[0] + d[0], a[1] + d[1], a[2] + d[2]] };
  };
  residues[4].atoms.push({ ...near(4, "N", [0, 0, -1]), name: "H" }, { ...near(4, "CB", [0, 0, 1.5]), name: "CG" });
  residues[6] = { ...residues[6], resn: "PRO" };
  residues[6].atoms.push({ ...near(6, "CB", [0, 0, 1.5]), name: "CG" }, { ...near(6, "N", [0, 0, 1.5]), name: "CD" });
  residues[HELIX - 1].atoms.push({ ...near(HELIX - 1, "C", [0, 0, 1.2]), name: "OXT" });
  residues.push({ category: "ligand", resn: "BEN",
    atoms: [{ name: "C1", at: [20, 0, 0] }, { name: "N1", at: [21.3, 0, 0] }] });
  const s = sceneOf(residues);
  const names = s.header.names.atoms;
  const at = (residue: number, name: string) => {
    for (let i = 0; i < s.header.atoms; i++) {
      if (s.residueIndex[i] === residue && names[s.atomNames[i]] === name) return i;
    }
    throw new Error(`no ${name} in residue ${residue}`);
  };
  const residue = (k: number) => Array.from({ length: s.header.atoms }, (_, i) => i).filter((i) => s.residueIndex[i] === k);
  return { s, at, residue };
}

/** A rule on the atoms listed of this scene. */
function over(s: Scene, setting: RuleSetting, atoms: number[]): Rule {
  const mask = new Uint8Array(s.header.atoms);
  for (const i of atoms) mask[i] = 1;
  return { ...setting, text: "test", mask };
}

test("the ribbon is a layer: another representation draws a ribbon residue's side chain and CA, and keeps it", () => {
  const { s, at, residue } = sideChainScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  const n = s.header.atoms, ligand = residue(HELIX);
  const base = build(s, style);
  assert.deepEqual(Array.from(base.cartoon), [...Array(HELIX).fill(1), 0]);
  const licorice = over(s, { kind: "representation", value: "licorice" }, residue(4));
  const built = build(s, style, [licorice]);
  // Residue 4 stays ribbon, with the same colours.
  assert.deepEqual(built.cartoon, base.cartoon);
  assert.deepEqual(built.cartoonColors, base.cartoonColors);
  const r = radii(built.atoms), sticks = Array.from(built.sticks);
  // Its CA and side chain at licorice radius; N, C, O and the H on N hidden under the ribbon.
  for (const name of ["CA", "CB", "CG"]) {
    assert.equal(r[at(4, name)], f(0.24), name);
    assert.equal(sticks[at(4, name)], f(0.24), name);
  }
  for (const name of ["N", "C", "O", "H"]) {
    assert.equal(r[at(4, name)], 0, name);
    assert.equal(sticks[at(4, name)], 0, name);
  }
  // Every other protein atom stays hidden; the ligand is unchanged.
  const drawn = new Set(["CA", "CB", "CG"].map((name) => at(4, name)));
  for (let i = 0; i < n; i++) {
    if (drawn.has(i) || ligand.includes(i)) continue;
    assert.equal(r[i], 0, `atom ${i}`);
  }
  for (const i of ligand) {
    assert.equal(built.atoms[i * 4 + 3], base.atoms[i * 4 + 3]);
    assert.equal(built.sticks[i], base.sticks[i]);
    assert.equal(built.colors[i], base.colors[i]);
  }
  // The bounds take in the side chain drawn.
  const cg = at(4, "CG");
  for (let k = 0; k < 3; k++) {
    assert.ok(built.bounds[0][k] <= s.positions[cg * 3 + k] - f(0.24) + 1e-6);
    assert.ok(built.bounds[1][k] >= s.positions[cg * 3 + k] + f(0.24) - 1e-6);
  }
  // A proline keeps its N, whose ring closes on it; its C and O are hidden; the last residue's OXT too.
  const pro = build(s, style, [over(s, { kind: "representation", value: "licorice" }, [...residue(6),
    ...residue(HELIX - 1)])]);
  const p = radii(pro.atoms);
  assert.equal(pro.cartoon[6], 1);
  for (const name of ["N", "CA", "CB", "CG", "CD"]) assert.equal(p[at(6, name)], f(0.24), name);
  for (const name of ["C", "O"]) assert.equal(p[at(6, name)], 0, name);
  for (const name of ["N", "C", "O", "OXT"]) assert.equal(p[at(HELIX - 1, name)], 0, name);
  assert.equal(p[at(HELIX - 1, "CA")], f(0.24));
  // Drawn as cartoon again, residue 4's atoms are hidden again: as without the rules.
  const again = build(s, style, [licorice, over(s, { kind: "representation", value: "cartoon" }, residue(4))]);
  assert.deepEqual(again.atoms, base.atoms);
  assert.deepEqual(again.sticks, base.sticks);
  assert.deepEqual(again.cartoon, base.cartoon);
  assert.deepEqual(again.bounds, base.bounds);
  // Hiding the CA hides the ribbon: the side chain stays, the backbone it replaced does not come out.
  const hidden = build(s, style, [licorice, over(s, { kind: "show", value: false }, [at(4, "CA")])]);
  assert.equal(hidden.cartoon[4], 0);
  const h = radii(hidden.atoms);
  for (const name of ["CA", "N", "C", "O", "H"]) assert.equal(h[at(4, name)], 0, name);
  for (const name of ["CB", "CG"]) assert.equal(h[at(4, name)], f(0.24), name);
  for (const i of ligand) assert.equal(hidden.atoms[i * 4 + 3], base.atoms[i * 4 + 3]);
});

test("under licorice, cartoon on the chain then ballstick on a residue: its ribbon, a ball-and-stick side chain", () => {
  const { s, at, residue } = sideChainScene();
  const style: Style = { ...ALL, representation: "licorice" };
  const n = s.header.atoms, ligand = residue(HELIX);
  const chain = Array.from({ length: n }, (_, i) => i); // chain A: every atom, the ligand among them
  const base = build(s, style);
  assert.deepEqual(Array.from(base.cartoon), Array(HELIX + 1).fill(0));
  const built = build(s, style, [over(s, { kind: "representation", value: "cartoon" }, chain),
    over(s, { kind: "representation", value: "ballstick" }, residue(4))]);
  assert.deepEqual(Array.from(built.cartoon), [...Array(HELIX).fill(1), 0]);
  const r = radii(built.atoms), sticks = Array.from(built.sticks);
  for (const name of ["CA", "CB", "CG"]) {
    assert.equal(r[at(4, name)], f(f(1.5) * 0.28), name);
    assert.equal(sticks[at(4, name)], f(0.16), name);
  }
  for (const name of ["N", "C", "O", "H"]) assert.equal(r[at(4, name)], 0, name);
  for (let k = 0; k < HELIX; k++) {
    if (k === 4) continue;
    for (const i of residue(k)) assert.equal(r[i], 0, `atom ${i}`);
  }
  // The ligand, set to cartoon, draws as licorice: as without the rules.
  for (const i of ligand) {
    assert.equal(built.atoms[i * 4 + 3], base.atoms[i * 4 + 3]);
    assert.equal(built.sticks[i], base.sticks[i]);
  }
});

test("the cartoon rule off takes the layer away and keeps each atom's representation and visibility", () => {
  const { s, at, residue } = sideChainScene();
  const n = s.header.atoms, all = Array.from({ length: n }, (_, i) => i);
  const off = (atoms: number[]) => over(s, { kind: "cartoon", value: false }, atoms);
  // Without the layer, spacefill and ballstick draw as they did; no residue is marked.
  for (const representation of ["spacefill", "licorice", "ballstick"] as const) {
    const style: Style = { ...ALL, representation };
    const built = build(s, style, [off(all)]);
    const base = build(s, style);
    assert.deepEqual(built.atoms, base.atoms, representation);
    assert.deepEqual(built.sticks, base.sticks, representation);
    assert.deepEqual(Array.from(built.cartoon), Array(HELIX + 1).fill(0), representation);
  }
  // Ball and stick on residue 4 of a cartoon protein, then the layer off on it: ball and stick, backbone included.
  const cartoon: Style = { ...ALL, representation: "cartoon" };
  const ballstick = build(s, cartoon, [over(s, { kind: "representation", value: "ballstick" }, residue(4)),
    off(residue(4))]);
  assert.equal(ballstick.cartoon[4], 0);
  for (const i of residue(4)) assert.equal(ballstick.atoms[i * 4 + 3], f(f(1.5) * 0.28), `atom ${i}`);
  // A hidden atom stays hidden; the layer on shows none.
  const hidden = build(s, cartoon, [over(s, { kind: "show", value: false }, [at(4, "CB")]), off(residue(4)),
    over(s, { kind: "cartoon", value: true }, [at(4, "CB")])]);
  assert.equal(hidden.atoms[at(4, "CB") * 4 + 3], 0);
  assert.equal(hidden.sticks[at(4, "CB")], 0);
});

test("the cartoon rule off on a cartoon base draws licorice, backbone included; on all, the figure of licorice", () => {
  const { s, at, residue } = sideChainScene();
  const n = s.header.atoms, all = Array.from({ length: n }, (_, i) => i), ligand = residue(HELIX);
  const cartoon: Style = { ...ALL, representation: "cartoon" };
  const base = build(s, cartoon);
  const built = build(s, cartoon, [over(s, { kind: "cartoon", value: false }, residue(4))]);
  // Residue 4 loses its ribbon; the others keep theirs, with the same colours.
  assert.deepEqual(Array.from(built.cartoon), [...Array.from({ length: HELIX }, (_, k) => k === 4 ? 0 : 1), 0]);
  assert.deepEqual(built.cartoonColors, base.cartoonColors);
  // Every atom of residue 4 draws as licorice: N, C, O and the H on N with the side chain and the CA.
  for (const name of ["N", "CA", "C", "O", "H", "CB", "CG"]) {
    assert.equal(built.atoms[at(4, name) * 4 + 3], f(0.24), name);
    assert.equal(built.sticks[at(4, name)], f(0.24), name);
  }
  // Every other protein atom stays hidden under the ribbon; the ligand is unchanged.
  for (let k = 0; k < HELIX; k++) {
    if (k === 4) continue;
    for (const i of residue(k)) assert.equal(built.atoms[i * 4 + 3], 0, `atom ${i}`);
  }
  for (const i of ligand) assert.equal(built.atoms[i * 4 + 3], base.atoms[i * 4 + 3]);
  // Then ball and stick on it: ball and stick, backbone included.
  const ballstick = build(s, cartoon, [over(s, { kind: "cartoon", value: false }, residue(4)),
    over(s, { kind: "representation", value: "ballstick" }, residue(4))]);
  assert.equal(ballstick.cartoon[4], 0);
  for (const i of residue(4)) {
    assert.equal(ballstick.atoms[i * 4 + 3], f(f(1.5) * 0.28), `atom ${i}`);
    assert.equal(ballstick.sticks[i], f(0.16), `atom ${i}`);
  }
  // Off on every atom: what licorice draws, the bounds and stick radius included, and no residue marked.
  const none = build(s, cartoon, [over(s, { kind: "cartoon", value: false }, all)]);
  const licorice = build(s, { ...ALL, representation: "licorice" });
  assert.deepEqual(none.atoms, licorice.atoms);
  assert.deepEqual(none.sticks, licorice.sticks);
  assert.deepEqual(none.bounds, licorice.bounds);
  assert.equal(none.bondRadius, licorice.bondRadius);
  assert.deepEqual(Array.from(none.cartoon), Array(HELIX + 1).fill(0));
});

test("cartoon rules on and off apply in order with the others", () => {
  const { s, residue } = sideChainScene();
  const n = s.header.atoms, all = Array.from({ length: n }, (_, i) => i);
  const style: Style = { ...ALL, representation: "licorice" };
  const on = over(s, { kind: "cartoon", value: true }, all);
  const off = over(s, { kind: "cartoon", value: false }, residue(4));
  // On, then off on residue 4: every residue a ribbon but residue 4, all of whose atoms draw in licorice.
  const onOff = build(s, style, [on, off]);
  assert.deepEqual(Array.from(onOff.cartoon), [...Array.from({ length: HELIX }, (_, k) => k === 4 ? 0 : 1), 0]);
  for (const i of residue(4)) assert.equal(onOff.atoms[i * 4 + 3], f(0.24), `atom ${i}`);
  // Off, then on: the later rule wins, every residue a ribbon, as the layer on alone.
  const offOn = build(s, style, [off, on]);
  const onAlone = build(s, style, [on]);
  assert.deepEqual(Array.from(offOn.cartoon), [...Array(HELIX).fill(1), 0]);
  assert.deepEqual(offOn.atoms, onAlone.atoms);
  // The layer on keeps the representation: licorice draws the side chains and CAs over the ribbon, the ligand as before.
  assert.deepEqual(onAlone.atoms[residue(HELIX)[0] * 4 + 3], build(s, style).atoms[residue(HELIX)[0] * 4 + 3]);
  // A representation rule to cartoon after the layer off puts it back on.
  const back = build(s, { ...ALL, representation: "cartoon" }, [off, over(s, { kind: "representation", value: "cartoon" },
    residue(4))]);
  assert.deepEqual(back.atoms, build(s, { ...ALL, representation: "cartoon" }).atoms);
  assert.equal(back.cartoon[4], 1);
});

test("a colour rule on a cartoon residue's CA colours cartoonColors", () => {
  const s = cartoonScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  const base = build(s, style);
  const built = build(s, style, [on({ kind: "color", value: [240, 150, 44] }, [CA(4), CA(6)]),
    on({ kind: "color", value: [1, 2, 3] }, [CA(6) - 1, CA(6) + 1, CA(6) + 3])]);
  const want = Array.from(base.cartoonColors);
  want[4] = want[6] = pack(240, 150, 44);
  assert.deepEqual(Array.from(built.cartoonColors), want);
  assert.deepEqual(built.cartoon, base.cartoon);
  assert.notEqual(base.cartoonColors[4], pack(240, 150, 44));
});

test("a colour or scheme rule on one part colours that part alone: the atoms, the cartoon or the surface", () => {
  const s = cartoonScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  const base = build(s, style);
  const orange = pack(240, 150, 44);
  const at = [CA(4), CA(6)];
  const atoms = build(s, style, [on({ kind: "color", value: [240, 150, 44], part: "atoms" }, at)]);
  assert.equal(atoms.colors[CA(4)], orange);
  assert.equal(atoms.colors[CA(6)], orange);
  assert.deepEqual(atoms.cartoonColors, base.cartoonColors);
  assert.deepEqual(atoms.surfaceColors, base.colors);
  const cartoon = build(s, style, [on({ kind: "color", value: [240, 150, 44], part: "cartoon" }, at)]);
  assert.deepEqual(cartoon.colors, base.colors);
  assert.deepEqual(cartoon.surfaceColors, base.colors);
  const want = Array.from(base.cartoonColors);
  want[4] = want[6] = orange;
  assert.deepEqual(Array.from(cartoon.cartoonColors), want);
  const surface = build(s, style, [on({ kind: "color", value: [240, 150, 44], part: "surface" }, at)]);
  assert.deepEqual(surface.colors, base.colors);
  assert.deepEqual(surface.cartoonColors, base.cartoonColors);
  const wantSurface = Array.from(base.colors);
  wantSurface[CA(4)] = wantSurface[CA(6)] = orange;
  assert.deepEqual(Array.from(surface.surfaceColors), wantSurface);
  // A scheme rule on one part: the chain scheme on the ribbon only.
  const chain = build(s, { ...style, color: "chain" });
  const ribbonChain = build(s, style, [on({ kind: "scheme", value: "chain", part: "cartoon" }, at)]);
  assert.deepEqual(ribbonChain.colors, base.colors);
  assert.equal(ribbonChain.cartoonColors[4], chain.cartoonColors[4]);
  assert.notEqual(ribbonChain.cartoonColors[4], base.cartoonColors[4]);
  assert.deepEqual(ribbonChain.surfaceColors, base.colors);
  // Everything else is the build without the rule.
  for (const b of [atoms, cartoon, surface, ribbonChain]) {
    assert.deepEqual(b.atoms, base.atoms);
    assert.deepEqual(b.cartoon, base.cartoon);
  }
});

test("the three parts together colour as the rule without a part; the last rule on an atom wins in each", () => {
  const s = cartoonScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  const at = [CA(2), CA(4), CA(4) + 1, 63];
  const colour = (part?: "atoms" | "cartoon" | "surface") =>
    on(part === undefined ? { kind: "color", value: [1, 2, 3] } : { kind: "color", value: [1, 2, 3], part }, at);
  const scheme = (part?: "atoms" | "cartoon" | "surface") =>
    on(part === undefined ? { kind: "scheme", value: "rainbow" } : { kind: "scheme", value: "rainbow", part }, [CA(4)]);
  const whole = build(s, style, [colour(), scheme()]);
  const parts = build(s, style, [colour("atoms"), colour("cartoon"), colour("surface"), scheme("surface"),
    scheme("atoms"), scheme("cartoon")]);
  assert.deepEqual(parts.colors, whole.colors);
  assert.deepEqual(parts.cartoonColors, whole.cartoonColors);
  assert.deepEqual(parts.surfaceColors, whole.surfaceColors);
  // A rule without a part after a part's rule wins on every part; a part's rule after it, on its part alone.
  const before = build(s, style, [on({ kind: "color", value: [9, 9, 9], part: "cartoon" }, [CA(4)]),
    on({ kind: "color", value: [1, 2, 3] }, [CA(4)])]);
  assert.equal(before.cartoonColors[4], pack(1, 2, 3));
  assert.equal(before.colors[CA(4)], pack(1, 2, 3));
  assert.equal(before.surfaceColors[CA(4)], pack(1, 2, 3));
  const after = build(s, style, [on({ kind: "color", value: [1, 2, 3] }, [CA(4)]),
    on({ kind: "color", value: [9, 9, 9], part: "cartoon" }, [CA(4)])]);
  assert.equal(after.cartoonColors[4], pack(9, 9, 9));
  assert.equal(after.colors[CA(4)], pack(1, 2, 3));
  assert.equal(after.surfaceColors[CA(4)], pack(1, 2, 3));
});

test("with no rule naming a part, the surface's colouring is the atoms' very array", () => {
  const s = cartoonScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  const none = build(s, style);
  assert.equal(none.surfaceColors, none.colors);
  const ruled = build(s, style, [on({ kind: "color", value: [1, 2, 3] }, [CA(4)]),
    on({ kind: "scheme", value: "chain" }, [CA(5)])]);
  assert.equal(ruled.surfaceColors, ruled.colors);
  // A rule on the cartoon leaves the surface the atoms' array; one on the surface or the atoms makes it a copy.
  const ribbon = build(s, style, [on({ kind: "color", value: [1, 2, 3], part: "cartoon" }, [CA(4)])]);
  assert.equal(ribbon.surfaceColors, ribbon.colors);
  for (const part of ["surface", "atoms"] as const) {
    const b = build(s, style, [on({ kind: "color", value: [1, 2, 3], part }, [CA(4)])]);
    assert.notEqual(b.surfaceColors, b.colors);
  }
  // An off rule on a part names none.
  const off = build(s, style, [{ ...on({ kind: "color", value: [1, 2, 3], part: "surface" }, [CA(4)]), off: true }]);
  assert.equal(off.surfaceColors, off.colors);
  assert.deepEqual(off.colors, none.colors);
});

test("selectionStyle reads the atoms' colouring: a rule on the cartoon or the surface colours no atom", () => {
  const s = cartoonScene();
  const style: Style = { ...ALL, representation: "licorice", color: "chain" };
  const at = [CA(4), CA(5)];
  const mask = new Uint8Array(65);
  for (const i of at) mask[i] = 1;
  for (const part of ["cartoon", "surface"] as const) {
    assert.equal(selectionStyle(s, style, [on({ kind: "color", value: [1, 2, 3], part }, at)], mask).color, "chain");
    assert.equal(selectionStyle(s, style, [on({ kind: "scheme", value: "ss", part }, at)], mask).color, "chain");
  }
  assert.equal(selectionStyle(s, style, [on({ kind: "color", value: [1, 2, 3], part: "atoms" }, at)], mask).color, null);
  assert.equal(selectionStyle(s, style, [on({ kind: "scheme", value: "ss", part: "atoms" }, at)], mask).color, "ss");
  assert.equal(selectionStyle(s, style, [on({ kind: "scheme", value: "ss", part: "atoms" }, at),
    on({ kind: "color", value: [1, 2, 3], part: "cartoon" }, at)], mask).color, "ss");
});

// The chain, ss and rainbow schemes.
const packHex = (h: string) => pack(parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16));
/** A packed colour's hue in degrees (0 ≤ h < 360). */
function hue(c: number): number {
  const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  assert.ok(d > 0, `grey ${r} ${g} ${b}`);
  const h = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  return h >= 360 ? h - 360 : h;
}

/**
 * Two antiparallel strands of six residues each, flat in z = 50: N, CA, C and O, the C=O of every other residue
 * facing the other strand (N–O 2.9 Å), so that DSSP finds a ladder.
 */
function sheet(): ResidueSpec[] {
  const out: ResidueSpec[] = [];
  const residue = (x: number, y: number, dir: number, o: number): ResidueSpec => ({ category: "protein", atoms: [
    { name: "N", at: [x, y, 50] }, { name: "CA", at: [x + 1.1 * dir, y, 50] }, { name: "C", at: [x + 2.2 * dir, y, 50] },
    { name: "O", at: [x + 2.2 * dir, y + o, 50] }] });
  for (let k = 0; k < 6; k++) out.push(residue(3.4 * k, 0, 1, k % 2 === 0 ? 1.23 : -1.23));
  for (let m = 0; m < 6; m++) out.push(residue(19.2 - 3.4 * m, 4.13, -1, m % 2 === 1 ? -1.23 : 1.23));
  return out;
}

test("chain colours the carbons of each chain's protein residues by its chain; N and O keep the element colours", () => {
  const s = cartoonScene();
  s.header.names.chains = ["A", "B"];
  for (let r = 6; r < HELIX; r++) s.residueChains[r] = 1;
  const style: Style = { ...ALL, representation: "cartoon" };
  const element = build(s, style), chain = build(s, { ...style, color: "chain" });
  // Residue 2 is chain A, residue 8 chain B: their CA, C and CB (atoms 1, 2, 4 of five) take their chain's colour.
  for (const [r, want] of [[2, CHAIN_COLORS[0]], [8, CHAIN_COLORS[1]]] as const) {
    for (const k of [1, 2, 4]) assert.equal(chain.colors[r * 5 + k], packHex(want), `residue ${r} atom ${k}`);
    for (const k of [0, 3]) assert.equal(chain.colors[r * 5 + k], element.colors[r * 5 + k], `residue ${r} atom ${k}`);
  }
  assert.notEqual(chain.colors[CA(2)], chain.colors[CA(8)]);
  // The ribbon follows its CA.
  assert.equal(chain.cartoonColors[2], packHex(CHAIN_COLORS[0]));
  assert.equal(chain.cartoonColors[8], packHex(CHAIN_COLORS[1]));
  // Chain indices past the list's end cycle.
  s.residueChains[8] = CHAIN_COLORS.length + 1;
  assert.equal(build(s, { ...style, color: "chain" }).colors[CA(8)], packHex(CHAIN_COLORS[1]));
  // Colour rules still apply on top.
  const ruled = build(s, { ...style, color: "chain" }, [on({ kind: "color", value: [1, 2, 3] }, [CA(2)])]);
  assert.equal(ruled.colors[CA(2)], pack(1, 2, 3));
  assert.equal(ruled.cartoonColors[2], pack(1, 2, 3));
});

test("ss colours a helix's, a sheet's and a coil's carbons apart; a residue without a backbone code takes coil", () => {
  const s = sceneOf([...helix(HELIX), ...sheet()]);
  const codes = secondaryStructure(s);
  assert.equal(codes[5], SS_HELIX);
  assert.equal(codes[HELIX + 2], SS_SHEET);
  const built = build(s, { ...ALL, color: "ss" });
  const helixCa = CA(5), sheetCa = 5 * HELIX + 4 * 2 + 1;
  assert.equal(built.colors[helixCa], packHex(SS_COLORS.helix));
  assert.equal(built.colors[sheetCa], packHex(SS_COLORS.sheet));
  assert.notEqual(built.colors[helixCa], built.colors[sheetCa]);
  // The protein residue without a backbone (code 0) takes the coil colour; its N-less CA is a carbon.
  const c = build(cartoonScene(), { ...ALL, color: "ss" });
  assert.equal(c.colors[63], packHex(SS_COLORS.coil));
  assert.equal(c.colors[64], packHex(SS_COLORS.coil));
});

test("rainbow runs each chain's polymer residues from blue at the first to red at the last", () => {
  const s = sceneOf(helix(HELIX));
  const built = build(s, { ...ALL, representation: "cartoon", color: "rainbow" });
  const hues = Array.from({ length: HELIX }, (_, k) => hue(built.colors[CA(k)]));
  assert.ok(Math.abs(hues[0] - 240) < 1, `first ${hues[0]}`);
  assert.ok(hues[HELIX - 1] < 1, `last ${hues[HELIX - 1]}`);
  for (let k = 1; k < HELIX; k++) assert.ok(hues[k] < hues[k - 1], `hues ${hues}`);
  assert.deepEqual(Array.from(built.cartoonColors), Array.from({ length: HELIX }, (_, k) => built.colors[CA(k)]));
  // A chain of one polymer residue takes the middle colour (green); the other chain runs over its own residues.
  const one = cartoonScene();
  one.header.names.chains = ["A", "B"];
  one.residueChains[14] = 1;
  const b = build(one, { ...ALL, color: "rainbow" });
  assert.ok(Math.abs(hue(b.colors[63]) - 120) < 1, `${hue(b.colors[63])}`);
  assert.ok(Math.abs(hue(b.colors[CA(0)]) - 240) < 1);
  assert.ok(hue(b.colors[CA(HELIX - 1)]) < 1);
});

test("rainbow restarts in each block of a composed scene, even when two share a chain name", () => {
  // Two blocks of six helix residues each, both chain A (index 0): each runs from blue to red, whoever owns them now
  // (here every atom the first object's, as if moved to it).
  const s = sceneOf(helix(HELIX));
  const half = HELIX / 2;
  s.header.objects = ["one", "two"];
  s.header.blocks = [
    { start: 0, atoms: half * 5, residueStart: 0, residues: half },
    { start: half * 5, atoms: half * 5, residueStart: half, residues: half },
  ];
  s.atomOwners = new Uint16Array(s.header.atoms);
  s.residueOwners = new Uint16Array(s.header.residues);
  const built = build(s, { ...ALL, color: "rainbow" });
  for (const first of [0, half]) {
    const hues = Array.from({ length: half }, (_, k) => hue(built.colors[CA(first + k)]));
    assert.ok(Math.abs(hues[0] - 240) < 1, `object at ${first}: first ${hues[0]}`);
    assert.ok(hues[half - 1] < 1, `object at ${first}: last ${hues[half - 1]}`);
    for (let k = 1; k < half; k++) assert.ok(hues[k] < hues[k - 1], `object at ${first}: hues ${hues}`);
  }
});

test("a ligand's carbons keep the ligand colour, and the water its element colour, in chain, ss and rainbow", () => {
  const s = cartoonScene();
  const element = build(s, ALL);
  assert.equal(element.colors[60], packHex(CATEGORY.ligand));
  for (const color of ["chain", "ss", "rainbow"] as const) {
    const built = build(s, { ...ALL, color });
    assert.equal(built.colors[60], packHex(CATEGORY.ligand), color);
    for (const i of [61, 62]) assert.equal(built.colors[i], element.colors[i], `${color} atom ${i}`);
  }
});

/** A partner mask on the atoms listed of a scene of n atoms. */
function partnersOf(n: number, atoms: number[]): Uint8Array {
  const mask = new Uint8Array(n);
  for (const i of atoms) mask[i] = 1;
  return mask;
}

test("the partner mask, after the rules, draws atoms the style or a rule hides as licorice; the others keep theirs", () => {
  const s = scene();
  // The water (3) and the ion (4) hidden by the style, the ligand's carbon (5) by a rule.
  const rules = [rule({ kind: "show", value: false }, [5])];
  const base = build(s, SPACEFILL, rules);
  assert.deepEqual(radii(base.atoms).slice(3, 6), [0, 0, 0]);
  const built = build(s, SPACEFILL, rules, partnersOf(s.header.atoms, [0, 3, 4, 5]));
  const r = radii(built.atoms);
  // The hidden partners as licorice, those with no bond as balls; the visible one (0) in its spacefill.
  for (const i of [3, 4, 5]) {
    assert.equal(r[i], LONE.includes(i) ? ballOf(i) : f(0.24), `atom ${i}`);
    assert.equal(built.sticks[i], f(0.24), `atom ${i}`);
  }
  assert.equal(r[0], f(ATOMS[0].radius));
  assert.equal(built.sticks[0], 0);
  // The other atoms, the colours and the style's stick radius as without the mask; the bounds take the partners in.
  for (const i of [1, 2, 6]) assert.equal(built.atoms[i * 4 + 3], base.atoms[i * 4 + 3]);
  assert.deepEqual(built.colors, base.colors);
  assert.equal(built.bondRadius, base.bondRadius);
  assert.equal(built.bounds[1][0], 10 + f(1.52) * 0.28);
  assert.equal(built.bounds[0][1], -10 - f(2.27) * 0.28);
  // An empty mask changes nothing; the rules are not touched.
  assert.deepEqual(build(s, SPACEFILL, rules, new Uint8Array(s.header.atoms)), base);
  assert.equal(rules.length, 1);
  assert.throws(() => build(s, SPACEFILL, rules, new Uint8Array(2)), /partner mask has 2 atoms/);
});

test("the partner mask on a cartoon residue draws it as licorice over its ribbon, which stays", () => {
  const { s, at, residue } = sideChainScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  const n = s.header.atoms;
  const base = build(s, style);
  const partners = build(s, style, [], partnersOf(n, residue(4)));
  // The ribbon stays, with its colours: the figure of a licorice rule on the residue.
  assert.deepEqual(partners.cartoon, base.cartoon);
  assert.deepEqual(partners.cartoonColors, base.cartoonColors);
  const licorice = build(s, style, [over(s, { kind: "representation", value: "licorice" }, residue(4))]);
  assert.deepEqual(partners.atoms, licorice.atoms);
  assert.deepEqual(partners.sticks, licorice.sticks);
  assert.deepEqual(partners.bounds, licorice.bounds);
  const r = radii(partners.atoms);
  for (const name of ["CA", "CB", "CG"]) assert.equal(r[at(4, name)], f(0.24), name);
  for (const name of ["N", "C", "O", "H"]) assert.equal(r[at(4, name)], 0, name);
  // A partner residue whose atoms a rule hides, its CA among them, is drawn as licorice without a ribbon of its own
  // (the ribbon is decided before the mask), backbone included.
  const hide = over(s, { kind: "show", value: false }, residue(4));
  const hidden = build(s, style, [hide], partnersOf(n, residue(4)));
  assert.equal(hidden.cartoon[4], 0);
  const h = radii(hidden.atoms);
  for (const name of ["N", "CA", "C", "O", "H", "CB", "CG"]) assert.equal(h[at(4, name)], f(0.24), name);
});

// Nucleic acids: the tube replaces the phosphate backbone; the sugar and the base stay.

/** The names a nucleotide's tube replaces, and those it keeps (the sugar ring and part of a purine base). */
const NUCLEIC_REPLACED = ["P", "OP1", "OP2", "O5'", "C5'", "O3'"];
const NUCLEIC_KEPT = ["C4'", "O4'", "C3'", "C2'", "C1'", "N9", "C8", "N7"];

/**
 * Three nucleotides along x, 6.5 Å apart (so their P atoms are), with these names (a 5' end without its P unless
 * withFirstP), then a ligand; its atoms found by residue and name.
 */
function nucleicScene(withFirstP = false, names = [...NUCLEIC_REPLACED, ...NUCLEIC_KEPT]) {
  const residues: ResidueSpec[] = [0, 1, 2].map((k) => ({ category: "nucleic", resn: "DA",
    atoms: names.filter((name) => withFirstP || k > 0 || name !== "P")
      .map((name, j) => ({ name, at: [6.5 * k + 0.3 * j, 0.5 * j, 0] as Vec })) }));
  residues.push({ category: "ligand", resn: "BEN", atoms: [{ name: "C1", at: [5, 20, 0] }] });
  const s = sceneOf(residues);
  const at = (residue: number, name: string) => {
    for (let i = 0; i < s.header.atoms; i++) {
      if (s.residueIndex[i] === residue && s.header.names.atoms[s.atomNames[i]] === name) return i;
    }
    throw new Error(`no ${name} in residue ${residue}`);
  };
  return { s, at };
}

test("cartoon on nucleic acids: the tube replaces the phosphate backbone, the sugar and base draw as licorice", () => {
  const { s, at } = nucleicScene();
  const built = build(s, { ...ALL, representation: "cartoon" });
  // The 5' end is drawn too, by its C4'.
  assert.deepEqual(Array.from(built.cartoon), [1, 1, 1, 0]);
  const r = radii(built.atoms);
  for (let k = 0; k < 3; k++) {
    for (const name of NUCLEIC_REPLACED) if (k > 0 || name !== "P") assert.equal(r[at(k, name)], 0, `${k} ${name}`);
    for (const name of NUCLEIC_KEPT) {
      assert.equal(r[at(k, name)], f(0.24), `${k} ${name}`);
      assert.equal(built.sticks[at(k, name)], f(0.24), `${k} ${name}`);
    }
  }
  // The ligand set to cartoon, one atom with no bond, draws as a ball of 0.28 times its radius.
  assert.equal(r[at(3, "C1")], f(1.5 * 0.28));
  // The bounds reach each guide atom grown by the cartoon's pad: the 5' end's C4' along x, the hidden P atoms along y.
  assert.ok(Math.abs(built.bounds[0][0] - (s.positions[at(0, "C4'") * 3] - 1.6)) < 1e-5, `${built.bounds[0]}`);
  assert.ok(Math.abs(built.bounds[0][1] - (s.positions[at(1, "P") * 3 + 1] - 1.6)) < 1e-5, `${built.bounds[0]}`);
  // A representation rule on a base draws it in that representation over the tube; the tube stays.
  const ballstick = build(s, { ...ALL, representation: "cartoon" },
    [over(s, { kind: "representation", value: "ballstick" }, [at(1, "N9"), at(1, "P")])]);
  assert.deepEqual(Array.from(ballstick.cartoon), [1, 1, 1, 0]);
  assert.equal(radii(ballstick.atoms)[at(1, "N9")], f(1.5 * 0.28));
  assert.equal(radii(ballstick.atoms)[at(1, "P")], 0);
});

test("a nucleotide is cartoon while its guide atom (P, else C4') is visible and on the ribbon layer", () => {
  const { s, at } = nucleicScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  // Only the P atoms visible: the residues with a P are drawn as a tube, and every atom hidden; the 5' end is not.
  const notP = Array.from({ length: s.header.atoms }, (_, i) => i).filter((i) => s.header.names.atoms[s.atomNames[i]] !== "P");
  const onlyP = build(s, style, [over(s, { kind: "show", value: false }, notP)]);
  assert.deepEqual(Array.from(onlyP.cartoon), [0, 1, 1, 0]);
  assert.ok(radii(onlyP.atoms).every((radius) => radius === 0));
  // The 5' end's C4' hidden: no tube, its backbone not coming out. Its layer off: its atoms as licorice where set to cartoon.
  const hidden = build(s, style, [over(s, { kind: "show", value: false }, [at(0, "C4'")])]);
  assert.deepEqual(Array.from(hidden.cartoon), [0, 1, 1, 0]);
  assert.equal(radii(hidden.atoms)[at(0, "O5'")], 0);
  const off = build(s, style, [over(s, { kind: "cartoon", value: false }, [at(2, "P")])]);
  assert.deepEqual(Array.from(off.cartoon), [1, 1, 0, 0]);
  assert.equal(radii(off.atoms)[at(2, "P")], f(0.24));
  // A licorice base with a cartoon rule on the strand: the tube, the bases as licorice.
  const strand = Array.from({ length: s.header.atoms }, (_, i) => i).filter((i) => s.residueIndex[i] < 3);
  const layer = build(s, { ...ALL, representation: "licorice" }, [over(s, { kind: "cartoon", value: true }, strand)]);
  assert.deepEqual(Array.from(layer.cartoon), [1, 1, 1, 0]);
  assert.equal(radii(layer.atoms)[at(1, "OP1")], 0);
  assert.equal(radii(layer.atoms)[at(1, "C8")], f(0.24));
  // Without the cartoon, nothing is replaced; the ligand's one atom, with no bond, is a ball.
  assert.ok(radii(build(s, { ...ALL, representation: "licorice" }).atoms).every((r, i) => r === f(i === at(3, "C1") ? 1.5 * 0.28 : 0.24)));
});

test("old files' names: the backbone with * for ' is replaced too, and C4* guides a 5' end", () => {
  const names = [...NUCLEIC_REPLACED, ...NUCLEIC_KEPT, "OP3", "O1P", "O2P", "O3P"].map((n) => n.replace("'", "*"));
  const { s, at } = nucleicScene(false, names);
  const built = build(s, { ...ALL, representation: "cartoon" });
  assert.deepEqual(Array.from(built.cartoon), [1, 1, 1, 0]);
  const r = radii(built.atoms);
  for (const name of ["P", "OP1", "OP2", "O5*", "C5*", "O3*", "OP3", "O1P", "O2P", "O3P"]) {
    assert.equal(r[at(1, name)], 0, name);
  }
  for (const name of ["C4*", "O4*", "C3*", "C2*", "C1*", "N9", "C8"]) assert.equal(r[at(1, name)], f(0.24), name);
});

test("a nucleotide's cartoon colour is its C4''s after the rules, not its P's; without a C4', its guide atom's", () => {
  const { s, at } = nucleicScene(true);
  const style: Style = { ...ALL, representation: "cartoon" };
  const nucleicCarbon = packHex(CATEGORY.nucleic);
  const plain = build(s, style);
  assert.deepEqual(Array.from(plain.cartoonColors).slice(0, 3), [nucleicCarbon, nucleicCarbon, nucleicCarbon]);
  const red: RuleSetting = { kind: "color", value: [200, 10, 20] };
  const ruled = build(s, style, [over(s, red, [at(1, "C4'")]), over(s, { kind: "color", value: [1, 2, 3] }, [at(2, "P")])]);
  assert.equal(ruled.cartoonColors[1], pack(200, 10, 20));
  assert.equal(ruled.cartoonColors[2], nucleicCarbon);
  // The chain scheme colours the tube as the carbons.
  assert.equal(build(s, { ...style, color: "chain" }).cartoonColors[0], packHex(CHAIN_COLORS[0]));
  // Without a C4': its P's colour.
  const { s: noC4 } = nucleicScene(true, ["P", "OP1", "O5'", "C1'", "N9"]);
  const pColor = build(noC4, style, [over(noC4, { kind: "color", value: [9, 8, 7] }, [0])]);
  assert.equal(pColor.cartoonColors[0], pack(9, 8, 7));
  assert.equal(pColor.cartoon[0], 1);
});

test("the default style is cartoon, coloured by element, water and ions hidden, hydrogens shown, sticks 1×", () => {
  assert.deepEqual(DEFAULT_STYLE, { representation: "cartoon", color: "element", showWater: false, showIons: false,
    showHydrogens: true, thickness: 1 });
});

test("under cartoon, a ligand draws as licorice and an atom with no bond as a ball of 0.28 × its radius, bounds too", () => {
  const s = scene(); // no ribbon: atoms 0–1 and 5–6 bonded, the hydrogen (2), the water (3) and the ion (4) not
  const style: Style = { ...DEFAULT_STYLE, showWater: true, showIons: true };
  const built = build(s, style);
  const ball = (i: number) => f(f(ATOMS[i].radius) * 0.28);
  assert.deepEqual(radii(built.atoms), [f(0.24), f(0.24), ball(2), ball(3), ball(4), f(0.24), f(0.24)]);
  assert.deepEqual(Array.from(built.cartoon), Array(7).fill(0));
  // The bounds take the balls in: the water's along +x, the ion's along −y.
  assert.equal(built.bounds[1][0], 10 + f(1.52) * 0.28);
  assert.equal(built.bounds[0][1], -10 - f(2.27) * 0.28);
  // The thickness scales the licorice, not the balls.
  const thick = build(s, { ...style, thickness: 2 });
  assert.deepEqual(radii(thick.atoms), [f(0.48), f(0.48), ball(2), ball(3), ball(4), f(0.48), f(0.48)]);
  // In licorice, an atom with no bond is a ball too; under the default style, the water and the ion are hidden.
  assert.deepEqual(radii(build(s, { ...style, representation: "licorice" }).atoms), radii(built.atoms));
  assert.deepEqual(radii(build(s, DEFAULT_STYLE).atoms), [f(0.24), f(0.24), ball(2), 0, 0, f(0.24), f(0.24)]);
  // Shown with `ions on`, the ion is a ball; so is a partner hidden by the style.
  assert.equal(build(s, { ...DEFAULT_STYLE, showIons: true }).atoms[4 * 4 + 3], ball(4));
  assert.equal(build(s, DEFAULT_STYLE, [], partnersOf(7, [4])).atoms[4 * 4 + 3], ball(4));
});

test("no opacity rule: no opacity array, for the ribbon nor for the surface; other rules make none either", () => {
  const s = cartoonScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  for (const rules of [[], [on({ kind: "color", value: [1, 2, 3], part: "surface" }, [CA(2)]),
    on({ kind: "show", value: false }, [0])]]) {
    const b = build(s, style, rules);
    assert.equal(b.cartoonOpacities, null);
    assert.equal(b.surfaceOpacities, null);
  }
  // Off, an opacity rule applies nowhere.
  const off = build(s, style, [{ ...on({ kind: "opacity", value: 0.4 }, [CA(2)]), off: true }]);
  assert.equal(off.cartoonOpacities, null);
  assert.equal(off.surfaceOpacities, null);
  assert.equal(partOpacities(s, [], "surface"), null);
});

test("opacity rules: per part, in order, the last on an atom winning; the ribbon reads its CA's", () => {
  const s = cartoonScene();
  const style: Style = { ...ALL, representation: "cartoon" };
  const base = build(s, style);
  const built = build(s, style, [
    on({ kind: "opacity", value: 0.4 }, [CA(2), CA(3), CA(4) - 1, 0]), // both parts
    on({ kind: "opacity", value: 0.7, part: "cartoon" }, [CA(3)]), // the ribbon alone, after
    on({ kind: "opacity", value: 0.25, part: "surface" }, [CA(4) - 1, 64]), // the surface alone
  ]);
  // The ribbon: per residue, its CA's (residue 4's N at 0.4 does not count: its CA is opaque).
  const ribbon = Array<number>(base.cartoon.length).fill(1);
  ribbon[2] = f(0.4);
  ribbon[3] = f(0.7);
  assert.deepEqual(Array.from(built.cartoonOpacities!), ribbon);
  // The surface: per atom.
  const surface = Array<number>(65).fill(1);
  surface[0] = surface[CA(2)] = surface[CA(3)] = f(0.4);
  surface[CA(4) - 1] = surface[64] = f(0.25);
  assert.deepEqual(Array.from(built.surfaceOpacities!), surface);
  const later = partOpacities(s, [on({ kind: "opacity", value: 0.4 }, [CA(2)]),
    on({ kind: "opacity", value: 0.9 }, [CA(2)])], "cartoon");
  assert.equal(later![CA(2)], f(0.9));
  // Nothing else changes.
  assert.deepEqual(built.colors, base.colors);
  assert.deepEqual(built.cartoonColors, base.cartoonColors);
  assert.deepEqual(built.atoms, base.atoms);
  assert.deepEqual(built.cartoon, base.cartoon);
  // A rule on the surface alone gives the ribbon no array, and one on the ribbon alone the surface none.
  assert.equal(build(s, style, [on({ kind: "opacity", value: 0.4, part: "surface" }, [CA(2)])]).cartoonOpacities, null);
  assert.equal(build(s, style, [on({ kind: "opacity", value: 0.4, part: "cartoon" }, [CA(2)])]).surfaceOpacities, null);
});

test("the atoms' opacities: per atom, for sticks, balls and the side chains drawn over the ribbon; null with no rule",
  () => {
    const s = cartoonScene();
    const style: Style = { ...ALL, representation: "cartoon" };
    // Residue 2's side chain drawn over its ribbon as licorice; the ligand (60, 61) as licorice, the water (62) a ball.
    const sideChain = [CA(2), CA(2) + 3];
    const licorice = on({ kind: "representation", value: "licorice" }, [CA(2) - 1, ...sideChain, CA(2) + 2]);
    const built = build(s, style, [
      licorice,
      on({ kind: "opacity", value: 0.4, part: "atoms" }, [...sideChain, 60, 62]),
      on({ kind: "opacity", value: 0.7, part: "surface" }, [61]), // the surface alone: not the atoms
      on({ kind: "opacity", value: 0.5 }, [63]), // no part: the atoms too
      on({ kind: "opacity", value: 0.25, part: "cartoon" }, [64]), // the ribbon alone: not the atoms
    ]);
    const expected = Array<number>(65).fill(1);
    for (const i of [...sideChain, 60, 62]) expected[i] = f(0.4);
    expected[63] = f(0.5);
    assert.deepEqual(Array.from(built.atomOpacities!), expected);
    // Those atoms are drawn: the side chain over the ribbon and the ligand with sticks, the water as a ball.
    for (const i of [...sideChain, 60, 61]) assert.ok(built.atoms[i * 4 + 3] > 0 && built.sticks[i] > 0, `${i}`);
    assert.ok(built.atoms[62 * 4 + 3] > 0);
    // The ligand's bond (60–61) joins a translucent atom and an opaque one: each half takes its own atom's.
    assert.deepEqual([built.atomOpacities![60], built.atomOpacities![61]], [f(0.4), 1]);
    // Nothing else changes.
    const base = build(s, style, [licorice]);
    assert.deepEqual(built.atoms, base.atoms);
    assert.deepEqual(built.sticks, base.sticks);
    assert.deepEqual(built.colors, base.colors);
    assert.equal(base.atomOpacities, null);
    // A rule on the ribbon or the surface alone gives the atoms no array; an off one none either.
    for (const part of ["cartoon", "surface"] as const) {
      assert.equal(build(s, style, [on({ kind: "opacity", value: 0.4, part }, [60])]).atomOpacities, null);
    }
    const off: Rule = { ...on({ kind: "opacity", value: 0.4, part: "atoms" }, [60]), off: true };
    assert.equal(build(s, style, [off]).atomOpacities, null);
  });

test("a residue drawn as licorice for want of a ribbon draws its atom with no bond as a ball, in the bounds too", () => {
  const s = scene();
  const built = build(s, DEFAULT_STYLE);
  for (const i of [2, 5]) built.atoms[i * 4 + 3] = 0; // as if both were under a ribbon
  drawAsLicorice(s, DEFAULT_STYLE, [], built, [0, 0, 1, 0, 0, 1, 0]);
  assert.equal(built.atoms[2 * 4 + 3], f(f(1.1) * 0.28));
  assert.equal(built.atoms[5 * 4 + 3], f(0.24));
  assert.equal(built.bounds[0][0], -1 - f(1.1) * 0.28);
});
