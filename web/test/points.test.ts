// The points of a scene that are no atom, of radius 0 (a four-point water's EP, a halogen's): what core/palette.ts draws
// and counts of them, nothing, whatever the style, the rules or the partners.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build, DEFAULT_STYLE, drawAsLicorice, hiddenAtoms, REPRESENTATIONS, type Rule, shownAtoms, type Style } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";

const f = Math.fround;
const CATEGORIES = ["water", "ligand"];
/** A water with its point; a chlorine with one; an oxygen with a point alone; an atom of no element. Each a residue. */
const ATOMS: [residue: number, element: number, radius: number, x: number][] = [
  [0, 8, 1.52, 0], [0, 1, 1.1, 1], [0, 0, 0, 50], [1, 17, 1.75, 5], [1, 0, 0, -50], [2, 8, 1.52, 10], [2, 0, 0, 10.2], [3, 0, 1.5, 15]];
const POINTS = [2, 4, 6], N = ATOMS.length;

function scene(): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: N, bonds: 4, residues: 4,
      bounds: [[-60, 0, 0], [60, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: ["A"], residues: ["RES"], chains: [""] }, arrays: {} },
    positions: Float32Array.from(ATOMS.flatMap(([, , , x]) => [x, 0, 0])), elements: Uint8Array.from(ATOMS, ([, z]) => z),
    categories: Uint8Array.from(ATOMS, ([r]) => (r === 0 || r === 2 ? 0 : 1)), radii: Float32Array.from(ATOMS, ([, , radius]) => radius),
    residueIndex: Uint32Array.from(ATOMS, ([r]) => r), bonds: Uint32Array.of(0, 1, 0, 2, 3, 4, 5, 6), atomNames: new Uint16Array(N),
    residueNames: new Uint16Array(4), residueChains: new Uint16Array(4), residueNumbers: Int32Array.of(1, 2, 3, 4),
  };
}

const all = new Uint8Array(N).fill(1);
const SHOWN: Style = { ...DEFAULT_STYLE, showWater: true, showIons: true, showHydrogens: true };
const show: Rule = { kind: "show", value: true, text: "all", mask: all };
const radii = (atoms: Float32Array) => Array.from({ length: N }, (_, i) => atoms[i * 4 + 3]);

test("a point is drawn in no representation, nor by a show rule, a representation rule or the partners; its bounds neither", () => {
  const s = scene();
  assert.deepEqual(Array.from(shownAtoms(s, SHOWN, [show])), ATOMS.map(([, , radius]) => (radius === 0 ? 0 : 1)));
  for (const representation of REPRESENTATIONS) {
    const set: Rule = { kind: "representation", value: representation, text: "all", mask: all };
    for (const [rules, partners] of [[[], null], [[show], null], [[show, set], null], [[], all]] as [Rule[], Uint8Array | null][]) {
      const built = build(s, { ...SHOWN, representation }, rules, partners), r = radii(built.atoms);
      for (let i = 0; i < N; i++) assert.equal(r[i] === 0, POINTS.includes(i), `${representation}, atom ${i}`);
      for (const i of POINTS) assert.equal(built.sticks[i], 0);
      assert.ok(built.bounds[0][0] > -10 && built.bounds[1][0] < 20);
    }
  }
});

test("a residue drawn as licorice for want of a ribbon draws no point, a partner or not", () => {
  const s = scene(), style: Style = { ...SHOWN, representation: "cartoon" };
  for (const partners of [null, all]) {
    const built = build(s, style, [], partners);
    drawAsLicorice(s, style, [], built, [1, 1, 1, 1], partners);
    assert.deepEqual(radii(built.atoms).flatMap((r, i) => (r === 0 ? [i] : [])), POINTS);
    assert.ok(built.bounds[1][0] < 20);
  }
});

test("an oxygen bonded to its point alone is one with no bond: a ball where the style is cartoon", () => {
  const r = radii(build(scene(), { ...SHOWN, representation: "cartoon" }).atoms);
  assert.deepEqual([r[0], r[5], r[7]], [f(0.24), f(f(1.52) * 0.28), f(1.5 * 0.28)]);
});

test("a point is counted hidden by nothing: the style, the rules, its object", () => {
  const s = scene(), hide: Rule = { ...show, value: false } as Rule, away: Rule = { ...hide, away: true };
  assert.equal(hiddenAtoms(s, SHOWN, [], null), 0);
  assert.equal(hiddenAtoms(s, { ...SHOWN, showWater: false }, [], null), 3);
  assert.equal(hiddenAtoms(s, SHOWN, [hide], null), N - POINTS.length);
  assert.equal(hiddenAtoms(s, SHOWN, [away], null), N - POINTS.length);
  assert.equal(hiddenAtoms(s, SHOWN, [away], null, all), N - POINTS.length);
  assert.equal(hiddenAtoms(s, SHOWN, [hide], Uint8Array.from(all, (_, i) => (POINTS.includes(i) ? 1 : 0))), 0);
});
