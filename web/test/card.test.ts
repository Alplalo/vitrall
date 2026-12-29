// The card of a picture (session/card.ts): each line's forms; and what the app gives it (app/picture_card.ts): the picture's
// own size, the plate's rectangle, the selection it needs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type CardView, hasSelection, pictureCard } from "../src/app/picture_card.ts";
import { Camera } from "../src/core/camera.ts";
import { type Covered, SURFACE } from "../src/core/covered.ts";
import { plateGeometry } from "../src/core/plate.ts";
import type { Scene } from "../src/core/scene.ts";
import { cardLines, type Picture } from "../src/session/card.ts";

const CATEGORIES = ["other", "protein", "water", "ion", "ligand"];
/** A residue of chain A: its name, its number, its category and where its atoms are; carbons, a second name for an element. */
type Residue = [name: string, number: number, category: string, ...atoms: [x: number, y?: number, element?: number][]];

function sceneOf(residues: readonly Residue[]): Scene {
  const atoms = residues.flatMap(([, , , ...own], r) => own.map(([x, y = 0, element = 6]) => ({ r, x, y, element }))), n = atoms.length;
  const names = [...new Set(residues.map(([name]) => name))];
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[-9, -9, -9], [9, 9, 9]], box: null, categories: CATEGORIES, names: { atoms: ["C"], residues: names, chains: ["A"] }, arrays: {} },
    positions: Float32Array.from(atoms.flatMap(({ x, y }) => [x, y, 0])), elements: Uint8Array.from(atoms, ({ element }) => element),
    categories: Uint8Array.from(atoms, ({ r }) => CATEGORIES.indexOf(residues[r][2])), radii: Float32Array.from(atoms, ({ element }) => (element === 0 ? 0 : 1.7)),
    residueIndex: Uint32Array.from(atoms, ({ r }) => r), bonds: new Uint32Array(0), atomNames: new Uint16Array(n),
    residueNames: Uint16Array.from(residues, ([name]) => names.indexOf(name)), residueChains: new Uint16Array(residues.length),
    residueNumbers: Int32Array.from(residues, ([, number]) => number),
  };
}

const ALL: Covered = { width: 212, height: 160, seen: 1, out: 0, by: [], through: 0, glass: 0, opacity: 1 };

interface Given extends Partial<Omit<Picture, "scene" | "mask" | "atoms" | "ribbons" | "own" | "hidden">> {
  /** The residues selected, those of which no atom is drawn, those with a ribbon, and those of an object hidden. */
  selected?: number[];
  undrawn?: number[];
  ribbons?: number[];
  hidden?: number[];
}

/** The lines of a card by their key. */
function card(residues: readonly Residue[], { selected = [0], undrawn = [], ribbons = [], hidden = [], ...rest }: Given = {}): Record<string, string> {
  const scene = sceneOf(residues), index = Array.from(scene.residueIndex);
  const lines = cardLines({ scene, mask: index.map((r) => Number(selected.includes(r))), hidden: index.map((r) => Number(hidden.includes(r))),
    atoms: index.flatMap((r, i) => [0, 0, 0, undrawn.includes(r) || scene.radii[i] === 0 ? 0 : 1]), ribbons: residues.map((_, r) => Number(ribbons.includes(r))),
    own: residues.map((_, r) => Number(ribbons.includes(r) && selected.includes(r))), covered: ALL, cut: false, lobes: false, ...rest });
  const keys = lines.map((line) => line.slice(0, line.indexOf(" · ")));
  assert.deepEqual(keys, ["of", "seen", "beside, not drawn", "others alike"].slice(0, lines.length));
  return Object.fromEntries(lines.map((line, k) => [keys[k], line.slice(keys[k].length + 3)]));
}

const HEM: Residue = ["HEM", 142, "ligand", [0], [1]];
const far = (name: string, number: number, category = "protein"): Residue => [name, number, category, [50 + number]];

test("of: the residues selected, six at most, then how many more, and the atoms", () => {
  assert.equal(card([HEM]).of, "A:HEM 142 · 2 atoms");
  assert.equal(card([["ZN", 9, "ion", [0]]]).of, "A:ZN 9 · 1 atom");
  const many = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => far("GLY", n)), named = "A:GLY 1, A:GLY 2, A:GLY 3, A:GLY 4, A:GLY 5, A:GLY 6";
  assert.equal(card(many, { selected: [0, 1, 2, 3, 4, 5] }).of, `${named} · 6 atoms`);
  assert.equal(card(many, { selected: [0, 1, 2, 3, 4, 5, 6, 7] }).of, `${named} and 2 more · 8 atoms`);
});

test("seen: its share, its size and what covers it, four at most, those under 1% left out", () => {
  const others = [far("VAL", 93), far("HIS", 87), far("ARG", 92), far("PHE", 98), far("LEU", 91)];
  const by = [[1, 0.041], [SURFACE, 0.032], [2, 0.03], [3, 0.02], [4, 0.011], [5, 0.01]].map(([what, share]) => ({ what, share }));
  const said = (covered: Partial<Covered>) => card([HEM, ...others], { covered: { ...ALL, ...covered } }).seen;
  assert.equal(said({}), "100% · 212 × 160 px");
  assert.equal(said({ seen: 0.83, by }),
    "83% · 212 × 160 px · covered by A:VAL 93 4%, a surface 3%, A:HIS 87 3%, A:ARG 92 2% and 2 more");
  assert.equal(said({ seen: 0.89, by: by.slice(0, 4) }), "89% · 212 × 160 px · covered by A:VAL 93 4%, a surface 3%, A:HIS 87 3%, A:ARG 92 2%");
  assert.equal(said({ seen: 0.95, by: [by[0], { what: 5, share: 0.0099 }] }), "95% · 212 × 160 px · covered by A:VAL 93 4%");
  assert.equal(said({ seen: 0.995, by: [{ what: 5, share: 0.005 }] }), "100% · 212 × 160 px");
});

test("seen: then what is out of the picture, through what, how opaque itself, how much is drawn and the lobes, in this order", () => {
  const covered = { ...ALL, seen: 0.6, out: 0.4, through: 0.22, glass: 0.3, opacity: 0.3 };
  const pair: Residue[] = [HEM, ["GLY", 1, "protein", [20], [21], [22]]];
  assert.equal(card(pair, { covered }).seen, "60% · 212 × 160 px · 40% out of the picture · 22% through what is 30% opaque · itself 30% opaque");
  assert.equal(card(pair, { covered, selected: [0, 1], undrawn: [0], ribbons: [1], lobes: true }).seen, "60% · 212 × 160 px · 40% out of the picture"
    + " · 22% through what is 30% opaque · itself 30% opaque · 3 of its 5 atoms drawn, and a ribbon · lobes not counted");
  assert.equal(card(pair, { selected: [0, 1], undrawn: [1] }).seen, "100% · 212 × 160 px · 2 of its 5 atoms drawn");
  assert.equal(card(pair, { selected: [1], undrawn: [1], ribbons: [1] }).seen, "100% · 212 × 160 px · 0 of its 3 atoms drawn, and a ribbon");
  // A point that is no atom (an element of 0 here, of radius 0) is not one of its atoms left undrawn.
  const water: Residue = ["WAT", 2, "water", [30], [31, 0, 1], [30.2, 0, 0]];
  assert.equal(card([water]).seen, "100% · 212 × 160 px");
  assert.equal(card([HEM, water], { selected: [0, 1], undrawn: [0] }).seen, "100% · 212 × 160 px · 2 of its 4 atoms drawn");
  // All its atoms drawn, its ribbon is not said.
  assert.equal(card(pair, { selected: [1], ribbons: [1] }).seen, "100% · 212 × 160 px");
});

test("seen: nothing drawn, out of the picture, before the plane", () => {
  assert.equal(card([HEM], { undrawn: [0], covered: null }).seen, "nothing of it is drawn");
  assert.equal(card([HEM], { covered: { ...ALL, seen: 0, out: 1 }, lobes: true }).seen, "0% · out of the picture");
  assert.equal(card([HEM], { covered: null, cut: true }).seen, "0% · before the clipping plane");
  assert.equal(card([HEM, far("GLY", 1)], { covered: { ...ALL, seen: 0, by: [{ what: 1, share: 1 }] } }).seen,
    "0% · 212 × 160 px · covered by A:GLY 1 100%");
});

test("beside, not drawn: ions first, then the nearest, the waters within 3.5 Å counted, and those by their ribbon alone", () => {
  const ligand: Residue = ["BEN", 1, "ligand", [0]];
  const pocket: Residue[] = [ligand, ["ASP", 189, "protein", [-2.87], [-9]], ["ZN", 901, "ion", [3.5, 0, 30]], ["HOH", 401, "water", [0, 2.84, 8]],
    ["HOH", 402, "water", [0, -3.5, 8]], ["HOH", 403, "water", [0, 3.7, 8]], ["SER", 190, "protein", [2, 2]], ["GLY", 219, "protein", [-2, 2]],
    ["ALA", 220, "protein", [-2, -2]], ["VAL", 221, "protein", [0, 4.1]]];
  const all = [1, 2, 3, 4, 5, 6, 7, 8, 9], beside = (given: Given) => card(pocket, given)["beside, not drawn"];
  assert.equal(beside({ undrawn: all, ribbons: [6, 7] }),
    "A:ZN 901 (3.50 Å), A:ALA 220 (2.83 Å), A:ASP 189 (2.87 Å), 2 waters from 2.84 Å, 2 residues by their ribbon alone");
  assert.equal(beside({ undrawn: [4, 6], ribbons: [6] }), "1 water from 3.50 Å, 1 residue by its ribbon alone");
  assert.equal(beside({ undrawn: [1] }), "A:ASP 189 (2.87 Å)");
  // Drawn, too far (a water past 3.5 Å, a residue past 4), or of an object hidden: none is said.
  const none = "nothing within 4 Å, no water within 3.5 Å";
  assert.equal(beside({}), none);
  assert.equal(beside({ undrawn: [5, 9] }), none);
  assert.equal(beside({ undrawn: all, hidden: all }), none);
  const ring = Array.from({ length: 8 }, (_, k): Residue => ["GLY", k + 1, "protein", [2 + k / 10]]);
  assert.equal(card([ligand, ...ring], { undrawn: [1, 2, 3, 4, 5, 6, 7, 8] })["beside, not drawn"], "A:GLY 1 (2.00 Å), A:GLY 2 (2.10 Å), "
    + "A:GLY 3 (2.20 Å), A:GLY 4 (2.30 Å), A:GLY 5 (2.40 Å), A:GLY 6 (2.50 Å) and 2 more");
});

test("beside, not drawn: by heavy atoms, on both sides", () => {
  const near: Residue[] = [["BEN", 1, "ligand", [0], [1, 0, 1]], ["HOH", 2, "water", [4.2, 0, 8], [3.3, 0, 1]], ["SER", 3, "protein", [-4.5], [-3.6, 0, 1]]];
  assert.equal(card(near, { undrawn: [1, 2] })["beside, not drawn"], "nothing within 4 Å, no water within 3.5 Å");
});

test("others alike: the ligands and ions called as one selected, neither selected nor hidden; no line without either", () => {
  const hems = [148, 149, 150, 151, 152, 153, 154, 155].map((n) => far("HEM", n, "ligand")), zinc = far("ZN", 7, "ion");
  assert.equal(card([HEM, ...hems.slice(0, 2), zinc, far("HEM", 9)])["others alike"], "A:HEM 148, A:HEM 149");
  assert.equal(card([HEM, ...hems])["others alike"], "A:HEM 148, A:HEM 149, A:HEM 150, A:HEM 151, A:HEM 152, A:HEM 153 and 2 more");
  assert.equal(card([HEM, ...hems.slice(0, 3)], { selected: [0, 1], hidden: [2] })["others alike"], "A:HEM 150");
  assert.equal(card([zinc, far("ZN", 8, "ion"), HEM])["others alike"], "A:ZN 8");
  assert.equal(card([HEM, zinc])["others alike"], "none");
  assert.equal(card([far("GLY", 1), far("GLY", 2), HEM])["others alike"], undefined);
  assert.equal(card([["HOH", 1, "water", [0]], far("HOH", 2, "water")])["others alike"], undefined);
});

test("the app's card is of the picture's own size, the plate's rectangle in a plate, and needs a selection of the scene shown", () => {
  const scene = sceneOf([["BEN", 1, "ligand", [0]]]), camera = new Camera();
  Object.assign(camera, { target: [0, 0, 0], distance: 20, extent: 15 });
  const view = (session: object): CardView => ({ session: { installed: scene, hidden: null, drawRules: [], modifiers: {},
    selection: { scene, mask: Uint8Array.of(1), atoms: 1 }, ...session },
  renderer: { uploaded: () => ({ atoms: Float32Array.of(0, 0, 0, 2), sticks: new Float32Array(1) }), cartoon: null, surface: null, lobes: [] },
  } as unknown as CardView);
  const wide = (height: number) => 2 * 2 / Math.sqrt(396) * height / 2 / Math.tan(Math.PI / 12);
  for (const [modifiers, height] of [[{}, 900], [{ plate: "Fig. 1" }, plateGeometry(1600, 900).figure.height]] as const) {
    const lines = pictureCard(view({ modifiers }), camera, 1600, 900), size = /^seen · 100% · (\d+) × (\d+) px$/.exec(lines[1]);
    assert.ok(size, lines[1]);
    for (const side of [size[1], size[2]]) assert.ok(Math.abs(Number(side) - wide(height)) <= 2, `${side}, not ${wide(height)}`);
    assert.deepEqual([lines[0], ...lines.slice(2)],
      ["of · A:BEN 1 · 1 atom", "beside, not drawn · nothing within 4 Å, no water within 3.5 Å", "others alike · none"]);
  }
  // A bond before what is selected covers it, but a metal's, a rod of glass.
  for (const [element, covers] of [[6, true], [30, false]] as const) {
    const held = sceneOf([["BEN", 1, "ligand", [0]], ["LIG", 2, "ligand", [-2, 0, element], [2, 0, 7]]]);
    held.bonds = Uint32Array.of(1, 2);
    const seen = pictureCard({ ...view({ installed: held, selection: { scene: held, mask: Uint8Array.of(1, 0, 0), atoms: 1 } }),
      renderer: { uploaded: () => ({ atoms: Float32Array.of(0, 0, 0, 0.5, -2, 0, 5, 0.3, 2, 0, 5, 0.3), sticks: new Float32Array(3).fill(0.2) }),
        cartoon: null, surface: null, lobes: [] } } as unknown as CardView, camera, 1600, 900)[1];
    assert.equal(/ · covered by A:LIG 2 \d+%$/.test(seen), covers, seen);
    assert.equal(seen.startsWith("seen · 100% · "), !covers, seen);
  }
  const others = [{ selection: null }, { installed: null }, { selection: { scene: sceneOf([HEM]), mask: Uint8Array.of(1, 1), atoms: 2 } },
    { selection: { scene, mask: Uint8Array.of(0), atoms: 0 } }];
  assert.ok(hasSelection(view({}).session));
  for (const session of others) {
    assert.ok(!hasSelection(view(session).session));
    assert.throws(() => pictureCard(view(session), camera, 1600, 900), /a card needs a selection: what the picture is of/);
  }
});
