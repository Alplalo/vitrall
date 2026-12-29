import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAR_WIDTH, darkBackground, figureFontPx, type Label, LABEL_GAP, LABEL_PAD, layoutLabelLists, layoutLabels,
  layoutSaid, lostText, type Projection, readableInk, residueLabels, saidLabels, unplacedLabels, viewProjection } from "../src/core/labels.ts";
import type { Scene } from "../src/core/scene.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

type AtomRow = [name: string, residue: string, number: number, chain: string, category: string,
  position: [number, number, number]];

/** A scene of these atoms; a residue is a run of atoms with one chain and number. */
function sceneOf(atoms: AtomRow[]): Scene {
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const chainTable = [...new Set(atoms.map((a) => a[3]))];
  const residues: { name: string; number: number; chain: string }[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    const last = residues[residues.length - 1];
    if (!last || last.number !== a[2] || last.chain !== a[3]) residues.push({ name: a[1], number: a[2], chain: a[3] });
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [1, 1, 1]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a[5])),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r.name))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r.chain))),
    residueNumbers: new Int32Array(residues.map((r) => r.number)),
  };
}

/** HIS 57 (N, CA, C), then the ligand BEN 1 (no CA: three atoms in a line, the middle one off-centre). */
function oneChain(): Scene {
  return sceneOf([
    ["N", "HIS", 57, "A", "protein", [0, 0, 0]],
    ["CA", "HIS", 57, "A", "protein", [1, 0, 0]],
    ["C", "HIS", 57, "A", "protein", [2, 0, 0]],
    ["C1", "BEN", 1, "A", "ligand", [10, 0, 0]],
    ["C2", "BEN", 1, "A", "ligand", [10.4, 0, 0]],
    ["C3", "BEN", 1, "A", "ligand", [13, 0, 0]],
  ]);
}

test("residueLabels: one label per residue with a selected atom, anchored at its CA", () => {
  const scene = oneChain();
  // Only the N of HIS 57 selected: the residue is labelled, at its CA.
  assert.deepEqual(residueLabels(scene, new Uint8Array([1, 0, 0, 0, 0, 0])), [{ anchor: 1, text: "His 57" }]);
  // Every atom of it selected: still one label.
  assert.deepEqual(residueLabels(scene, new Uint8Array([1, 1, 1, 0, 0, 0])), [{ anchor: 1, text: "His 57" }]);
  assert.deepEqual(residueLabels(scene, new Uint8Array(6)), []);
});

test("residueLabels: without a CA, the atom nearest the residue's centroid", () => {
  const scene = oneChain();
  // BEN's centroid is at x = 11.13: C2 (10.4) is nearer than C1 (10) and C3 (13).
  assert.deepEqual(residueLabels(scene, new Uint8Array([0, 0, 0, 0, 0, 1])), [{ anchor: 4, text: "BEN 1" }]);
  // Both residues, in residue order.
  assert.deepEqual(residueLabels(scene, new Uint8Array([0, 0, 1, 1, 0, 0])).map((l) => l.text), ["His 57", "BEN 1"]);
});

/** A projection that keeps x and y as pixels and takes z as the depth in front of the eye. */
const flat: Projection = (x, y, z) => [x, y, z];

test("residueLabels: an amino acid, a nucleotide, a water and a metal ion alone by their names; else as in the file", () => {
  const rows: [string, string, string, number][] = [["CA", "SER", "protein", 6], ["CA", "HIE", "protein", 6], ["CA", "NALA", "protein", 6],
    ["CA", "MSE", "protein", 6], ["C", "ACE", "protein", 6], ["P", "DT", "nucleic", 15], ["P", "U", "nucleic", 15],
    ["O", "HOH", "water", 8], ["MG", "MG", "ion", 12], ["CL", "CL", "ion", 17], ["C1", "NAP", "ligand", 6]];
  const scene = sceneOf(rows.map(([name, residue, category], i) => [name, residue, i + 1, "A", category, [i, 0, 0]]));
  scene.elements.set(rows.map((row) => row[3]));
  assert.deepEqual(residueLabels(scene, new Uint8Array(rows.length).fill(1)).map((l) => l.text),
    ["Ser 1", "Hie 2", "Ala 3", "Mse 4", "ACE 5", "T6", "U7", "water", "Mg", "CL 10", "NAP 11"]);
  // A metal with others in its residue is not alone: the residue as in the file.
  const haem = sceneOf([["NA", "HEM", 1, "A", "ligand", [0, 0, 0]], ["FE", "HEM", 1, "A", "ligand", [1, 0, 0]]]);
  haem.elements.set([7, 26]);
  assert.equal(residueLabels(haem, new Uint8Array([1, 1]))[0].text, "HEM 1");
});

test("saidLabels: the chains only where those in view are of more than one, none for a blank one", () => {
  const scene = sceneOf([["CA", "HIS", 57, "A", "protein", [10, 10, 5]], ["CA", "ALA", 1, "B", "protein", [50, 10, 5]],
    ["O", "HOH", 301, "", "water", [90, 10, 5]], ["CA", "GLY", 2, "A", "protein", [500, 10, 5]]]);
  const said = (width: number, labels = residueLabels(scene, new Uint8Array(4).fill(1))) => {
    const { chains, lists } = saidLabels([labels, []], scene, scene.positions, flat, width, 100);
    return [chains, lists[0].map((l) => l.text)];
  };
  assert.deepEqual(said(40), [false, ["His 57", "Ala 1", "water", "Gly 2"]]);
  assert.deepEqual(said(400), [true, ["His 57 (A)", "Ala 1 (B)", "water", "Gly 2 (A)"]]); // that out of the view too
  const one = residueLabels(scene, new Uint8Array([1, 0, 0, 1]));
  assert.deepEqual(said(600, one), [false, ["His 57", "Gly 2"]]);
  assert.equal(saidLabels([one], scene, scene.positions, flat, 600, 100).lists[0], one); // the very same
});

test("layoutSaid: the chains only where the names that find a place are of more than one", () => {
  const scene = sceneOf([["CA", "SER", 195, "A", "protein", [190, 100, 10]], ["CA", "GLU", 103, "B", "protein", [90, 170, 10]]]);
  const names = residueLabels(scene, new Uint8Array([1, 1])), kept = new Map<string, number>();
  const drawn = { radii: new Float32Array([0, 0, 0, 0.24, 0, 0, 0, 0.24]), sticks: [], glass: null, residues: scene.residueIndex,
    perAngstrom: () => 10, kept };
  const said = (font: number, among?: typeof drawn) => {
    const { placed, lists, chains } = layoutSaid([names, []], scene, scene.positions, flat, 400, 300, font, undefined, among);
    const { room } = unplacedLabels(lists[0], placed, scene.positions, flat, 400, 300);
    return [chains, placed.map((p) => p.label.text).sort(), room.map((l) => l.text)];
  };
  for (const among of [undefined, drawn]) {
    assert.deepEqual(said(10, among), [true, ["Glu 103 (B)", "Ser 195 (A)"], []]);
  }
  // So large that one alone has room: it says no chain, nor does the one left out.
  for (let frame = 0; frame < 3; frame++) assert.deepEqual(said(45, drawn), [false, ["Ser 195"], ["Glu 103"]]);
  assert.deepEqual([...kept.keys()], ["name 0"]);
});

test("saidLabels: more than eight distances in view, each with one decimal and without its unit", () => {
  const scene = sceneOf(Array.from({ length: 10 }, (_, i) => ["CA", "GLY", i + 1, "A", "protein", [10 + i * 2.96, 10, 5]]));
  const measures: Label[] = Array.from({ length: 9 }, (_, i) => ({ anchor: [i, i + 1], text: "2.96 Å" }));
  const angle: Label = { anchor: 3, text: "112.4°" };
  const said = (n: number, width = 100) => saidLabels([[], [], [...measures.slice(0, n), angle]], scene, scene.positions, flat, width, 100)
    .lists[2].map((l) => l.text);
  assert.deepEqual(said(8), [...Array(8).fill("2.96 Å"), "112.4°"]);
  assert.deepEqual(said(9), [...Array(9).fill("3.0"), "112.4°"]);
  assert.deepEqual(said(9, 30), [...Array(9).fill("2.96 Å"), "112.4°"]); // fewer are in view
  // One short already is neither counted nor written again.
  const brief: Label = { anchor: [0, 1], text: "2.9", short: true };
  const beside = (n: number) => saidLabels([[], [], [brief, ...measures.slice(0, n)]], scene, scene.positions, flat, 100, 100).lists[2];
  assert.deepEqual(beside(8), [brief, ...measures.slice(0, 8)]);
  assert.equal(beside(9)[0], brief);
  assert.equal(beside(9)[1].text, "3.0");
});

test("readableInk: darker on a light background, lighter on a dark one, until it reads; one that does is kept", () => {
  const light = (rgb: readonly number[]) => {
    const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: readonly number[], b: readonly number[]) =>
    (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  const white = [1, 1, 1] as const, black = [0, 0, 0] as const, grey = [128 / 255, 128 / 255, 128 / 255] as const;
  const green: [number, number, number] = [0.3, 0.9, 0.4];
  for (const colour of [green, [1, 1, 1], [0, 0, 0], [0.8, 0.12, 0.12], [0.2, 0.2, 1]] as [number, number, number][]) {
    assert.ok(contrast(readableInk(colour, white), white) >= 7 && contrast(readableInk(colour, black), black) >= 7, String(colour));
    assert.ok(contrast(readableInk(colour, grey), grey) >= 4, String(colour));
  }
  const [r, g, b] = readableInk(green, white);
  assert.ok(g > b && b > r, "still green");
  assert.deepEqual(readableInk(green, black), green);
  assert.deepEqual(readableInk([0.1, 0.1, 0.3], white), [0.1, 0.1, 0.3]);
});

const FONT = 10;
const PAD = FONT * LABEL_PAD, GAP = FONT * LABEL_GAP, HEIGHT = FONT + 2 * PAD;
const widthOf = (text: string) => text.length * FONT * CHAR_WIDTH + 2 * PAD;

test("layoutLabels: nudged above right of the anchor; a midpoint anchor is the midpoint of its atoms", () => {
  const positions = new Float32Array([100, 100, 5, 200, 50, 5, 240, 50, 5]);
  const labels: Label[] = [{ anchor: 0, text: "HIS 57" }, { anchor: [1, 2], text: "SER 195" }];
  const placed = layoutLabels(labels, positions, flat, 400, 300, FONT);
  assert.equal(placed.length, 2);
  assert.deepEqual(placed[0], { label: labels[0], x: 100 + GAP, y: 100 - GAP - HEIGHT, width: widthOf("HIS 57"),
    height: HEIGHT });
  assert.equal(placed[1].x, 220 + GAP);
  assert.equal(placed[1].y, 50 - GAP - HEIGHT);
});

test("layoutLabels: an anchor behind the camera, outside the view or missing is skipped", () => {
  const positions = new Float32Array([100, 100, -1, 100, 100, 0, 500, 100, 5, 100, -3, 5, 50, 50, 5]);
  const labels: Label[] = [{ anchor: 0, text: "behind" }, { anchor: 1, text: "at the eye" },
    { anchor: 2, text: "right" }, { anchor: 3, text: "above" }, { anchor: 9, text: "gone" },
    { anchor: 4, text: "shown" }];
  assert.deepEqual(layoutLabels(labels, positions, flat, 400, 300, FONT).map((p) => p.label.text), ["shown"]);
});

/** Whether no two of the boxes overlap. */
function apart(placed: readonly { x: number; y: number; width: number; height: number }[]): boolean {
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i], b = placed[j];
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) return false;
    }
  }
  return true;
}

test("layoutLabelLists: the residue labels and the distances laid out together, no box of one over one of the other",
  () => {
    // A residue label at atom 0 and a distance at the midpoint of atoms 0 and 1, a pixel away: their first boxes would
    // overlap; laid out together, the second goes elsewhere. A distance whose atoms are missing is skipped.
    const positions = new Float32Array([100, 100, 5, 102, 100, 5, 300, 200, 6, 320, 200, 6]);
    const residues: Label[] = [{ anchor: 0, text: "HIS 57" }];
    const distances: Label[] = [{ anchor: [0, 1], text: "2.9 Å" }, { anchor: [2, 3], text: "3.1 Å" },
      { anchor: [2, 9], text: "4.0 Å" }];
    const placed = layoutLabelLists([residues, distances], positions, flat, 400, 300, FONT);
    assert.deepEqual(placed.map((p) => p.label.text), ["HIS 57", "2.9 Å", "3.1 Å"]);
    assert.ok(apart(placed), JSON.stringify(placed));
    // The residue label keeps its place; the distance beside it is tried above left of its anchor.
    assert.deepEqual(placed[0], { label: residues[0], x: 100 + GAP, y: 100 - GAP - HEIGHT, width: widthOf("HIS 57"),
      height: HEIGHT });
    assert.equal(placed[1].x, 101 - GAP - widthOf("2.9 Å"));
    assert.equal(placed[1].y, 100 - GAP - HEIGHT);
    assert.equal(placed[2].x, 310 + GAP);
    // As one list of their labels, in the lists' order; one list alone, or an empty one beside it, is laid out as before.
    assert.deepEqual(placed, layoutLabels([...residues, ...distances], positions, flat, 400, 300, FONT));
    assert.deepEqual(layoutLabelLists([residues, []], positions, flat, 400, 300, FONT),
      layoutLabels(residues, positions, flat, 400, 300, FONT));
    assert.deepEqual(layoutLabelLists([distances], positions, flat, 400, 300, FONT),
      layoutLabels(distances, positions, flat, 400, 300, FONT));
    assert.deepEqual(layoutLabelLists([[], []], positions, flat, 400, 300, FONT), []);
    // A third list, the measures' values: laid out with the other two, after them; empty, the layout is as before.
    assert.deepEqual(layoutLabelLists([residues, distances, []], positions, flat, 400, 300, FONT), placed);
    const measures: Label[] = [{ anchor: [0, 1], text: "3.05 Å" }, { anchor: 3, text: "112.4°" }];
    const three = layoutLabelLists([residues, distances, measures], positions, flat, 400, 300, FONT);
    assert.deepEqual(three, layoutLabels([...residues, ...distances, ...measures], positions, flat, 400, 300, FONT));
    assert.ok(three.some((p) => p.label === measures[1]));
    assert.ok(apart(three), JSON.stringify(three));
  });

test("layoutLabels: an overlap is tried above left, below right and below left, then skipped; nearest first", () => {
  // Five labels on one point: the four places around it, then none; the nearest (smallest depth) placed first.
  const positions = new Float32Array([100, 100, 9, 100, 100, 5, 100, 100, 6, 100, 100, 7, 100, 100, 8]);
  const labels: Label[] = ["E", "A", "B", "C", "D"].map((text, anchor) => ({ anchor, text: `${text}AA 1` }));
  const placed = layoutLabels(labels, positions, flat, 400, 300, FONT);
  const w = widthOf("AAA 1");
  assert.deepEqual(placed.map((p) => [p.label.text, p.x, p.y]), [
    ["AAA 1", 100 + GAP, 100 - GAP - HEIGHT],
    ["BAA 1", 100 - GAP - w, 100 - GAP - HEIGHT],
    ["CAA 1", 100 + GAP, 100 + GAP],
    ["DAA 1", 100 - GAP - w, 100 + GAP],
  ]);
  assert.ok(apart(placed));
});

test("layoutLabels: a label overlapping one placed across grid cells is moved", () => {
  // Two anchors a few pixels apart, their boxes spanning several cells of the grid: the second's above right and above
  // left overlap the first's box, so it goes below right.
  const positions = new Float32Array([100, 100, 5, 130, 104, 6]);
  const labels: Label[] = [{ anchor: 0, text: "ALANINE 100" }, { anchor: 1, text: "GLYCINE 101" }];
  const placed = layoutLabels(labels, positions, flat, 400, 300, FONT);
  assert.deepEqual(placed.map((p) => [p.label.text, p.x, p.y]), [
    ["ALANINE 100", 100 + GAP, 100 - GAP - HEIGHT],
    ["GLYCINE 101", 130 + GAP, 104 + GAP],
  ]);
  assert.ok(apart(placed));
});

test("layoutLabels: anchors outside the clipping planes are skipped, letting a visible one take their place", () => {
  // A clipped anchor (depth 2, nearer than the near plane) and a visible one (depth 10) at the same pixel.
  const positions = new Float32Array([100, 100, 2, 100, 100, 10, 100, 100, 30]);
  const labels: Label[] = [{ anchor: 0, text: "near" }, { anchor: 1, text: "seen" }, { anchor: 2, text: "far" }];
  const placed = layoutLabels(labels, positions, flat, 400, 300, FONT, [5, 20]);
  assert.deepEqual(placed.map((p) => [p.label.text, p.x, p.y]), [["seen", 100 + GAP, 100 - GAP - HEIGHT]]);
  // Without the planes, all three; an empty range (near ≥ far), none.
  assert.equal(layoutLabels(labels, positions, flat, 400, 300, FONT).length, 3);
  assert.deepEqual(layoutLabels(labels, positions, flat, 400, 300, FONT, [150, 80]), []);
});

test("layoutLabels: a box that would leave the view is tried at the other offsets", () => {
  // At the top right corner: only below left keeps the box inside.
  const placed = layoutLabels([{ anchor: 0, text: "HIS 57" }], new Float32Array([399, 2, 5]), flat, 400, 300, FONT);
  assert.deepEqual(placed.map((p) => [p.x, p.y]), [[399 - GAP - widthOf("HIS 57"), 2 + GAP]]);
  // At the bottom left corner: only above right.
  const low = layoutLabels([{ anchor: 0, text: "HIS 57" }], new Float32Array([1, 299, 5]), flat, 400, 300, FONT);
  assert.deepEqual(low.map((p) => [p.x, p.y]), [[1 + GAP, 299 - GAP - HEIGHT]]);
});

test("unplacedLabels: those without room, and those out of the view: behind the eye, beyond the sides, cut by a plane", () => {
  const at: [number, number, number][] = [[100, 100, 5], [100, 100, 6], [100, 100, 7], [100, 100, 8], [100, 100, 9], [200, 200, -1],
    [500, 100, 5], [100, -3, 5], [300, 200, 2], [300, 200, 30], [300, 200, 10]];
  const labels: Label[] = at.map((_, anchor) => ({ anchor, text: `ALA ${anchor}` })), positions = new Float32Array(at.flat());
  const layout = (list: Label[], distances: Label[] = []) => unplacedLabels(list,
    layoutLabelLists([list, distances], positions, flat, 400, 300, FONT, [3, 20]), positions, flat, 400, 300, [3, 20]);
  const texts = ({ room, view }: ReturnType<typeof layout>) => [room, view].map((list) => list.map((l) => l.anchor));
  assert.deepEqual(texts(layout(labels)), [[4], [5, 6, 7, 8, 9]]);
  // A distance nearer takes the room of the farthest label; it is not one of them itself.
  assert.deepEqual(texts(layout(labels.slice(1, 5), [{ anchor: [0, 0], text: "2.9 Å" }])), [[4], []]);
  assert.deepEqual(layout([labels[0], labels[10]]), { room: [], view: [] });
  // In view, but no place around it is inside so small a picture.
  assert.deepEqual(unplacedLabels([labels[0]], layoutLabels([labels[0]], [5, 5, 5], flat, 20, 20, FONT), [5, 5, 5], flat, 20, 20),
    { room: [labels[0]], view: [] });
});

test("lostText: each cause that has any, in its order, naming up to twenty", () => {
  const named = (...texts: string[]): Label[] => texts.map((text, anchor) => ({ anchor, text }));
  const none = { room: [], view: [], hidden: [] };
  assert.equal(lostText(none), null);
  assert.equal(lostText({ hidden: named("HIS 57"), view: named("ILE 73"), room: named("ASP 189", "SER 190") }),
    "labels not drawn: 2 without room (ASP 189, SER 190), 1 out of the view (ILE 73), 1 of hidden atoms (HIS 57)");
  assert.equal(lostText({ ...none, hidden: named("HIS 57") }), "labels not drawn: 1 of hidden atoms (HIS 57)");
  const many = Array.from({ length: 21 }, (_, i) => `ALA ${i + 1}`), twenty = many.slice(0, 20);
  assert.equal(lostText({ ...none, view: named(...twenty) }), `labels not drawn: 20 out of the view (${twenty.join(", ")})`);
  assert.equal(lostText({ ...none, room: named(...many) }), `labels not drawn: 21 without room (${twenty.join(", ")}, …)`);
});

test("layoutLabels: the same input gives the same output", () => {
  const positions = new Float32Array(Array.from({ length: 60 }, (_, i) => (i % 3 === 2 ? 3 + (i % 7) : 40 + (i * 37) % 300)));
  const labels: Label[] = Array.from({ length: 20 }, (_, i) => ({ anchor: i, text: `ALA ${i + 1}` }));
  const first = layoutLabels(labels, positions, flat, 400, 300, 13);
  assert.ok(first.length > 0);
  assert.deepEqual(layoutLabels(labels, positions, flat, 400, 300, 13), first);
  assert.deepEqual(layoutLabels([...labels], new Float32Array(positions), flat, 400, 300, 13), first);
});

/** Whether a and b agree to within 1e-9. */
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test("figureFontPx: 13 px at 900 lines, in proportion for other heights, never below 10", () => {
  assert.equal(figureFontPx(360), 10); // 5.2 in proportion: raised to 10
  assert.equal(figureFontPx(900), 13);
  assert.ok(near(figureFontPx(2160), 31.2), String(figureFontPx(2160)));
  assert.ok(near(figureFontPx(1080), 15.6));
  assert.equal(figureFontPx(480), 10);
  assert.ok(near(figureFontPx(720), 10.4));
  // At another size, in the same proportion; one below 10 is as small as it is asked to be.
  assert.ok(near(figureFontPx(900, 39), 39) && near(figureFontPx(600, 39), 26));
  assert.deepEqual([figureFontPx(300, 20), figureFontPx(300, 6), figureFontPx(900, 6)], [10, 6, 6]);
});

test("darkBackground: light labels on a dark background, dark ones on a light background", () => {
  assert.equal(darkBackground([0, 0, 0]), true);
  assert.equal(darkBackground([1, 1, 1]), false);
  assert.equal(darkBackground([0.1, 0.12, 0.15]), true);
  assert.equal(darkBackground([0.96, 0.96, 0.94]), false);
});

test("layoutLabels at a figure's size: projected for its width and height, the font scaled to its height", () => {
  // The eye at the origin looking down −z (an identity view), a vertical field of view of 90°.
  const view = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const fovY = Math.PI / 2;
  // On the axis, above right of it, and beyond the right edge of a 4:3 figure.
  const positions = new Float32Array([0, 0, -10, 5, 5, -10, 20, 0, -10]);
  const labels: Label[] = [{ anchor: 0, text: "HIS 57" }, { anchor: 1, text: "SER 195" }, { anchor: 2, text: "ASP 102" }];
  for (const [width, height] of [[640, 480], [1600, 900], [2880, 2160]]) {
    const font = figureFontPx(height);
    const project = viewProjection(view, fovY, width, height);
    const [cx, cy, depth] = project(0, 0, -10);
    assert.ok(near(cx, width / 2) && near(cy, height / 2) && near(depth, 10));
    const placed = layoutLabels(labels, positions, project, width, height, font, [1, 100]);
    // The third anchor is outside the figure: not labelled.
    assert.deepEqual(placed.map((p) => p.label.text), ["HIS 57", "SER 195"]);
    const pad = font * LABEL_PAD, gap = font * LABEL_GAP, boxHeight = font + 2 * pad;
    // Each box nudged above right of its anchor, as large as the figure's font makes it.
    const [ax, ay] = project(5, 5, -10);
    assert.ok(near(ax, width / 2 + 5 / (10 * Math.tan(fovY / 2) * width / height) * width / 2));
    assert.ok(near(placed[0].x, width / 2 + gap) && near(placed[0].y, height / 2 - gap - boxHeight));
    assert.ok(near(placed[1].x, ax + gap) && near(placed[1].y, ay - gap - boxHeight));
    assert.ok(near(placed[0].height, boxHeight));
    assert.ok(near(placed[1].width, "SER 195".length * font * CHAR_WIDTH + 2 * pad));
  }
  // At 640 × 480 the anchors sit where they are on a 640 × 480 screen, the font at its floor, 10 px.
  const small = layoutLabels(labels, positions, viewProjection(view, fovY, 640, 480), 640, 480, figureFontPx(480));
  assert.ok(near(small[1].x, 440 + 10 * LABEL_GAP) && near(small[1].y, 120 - 10 * LABEL_GAP - 10 * (1 + 2 * LABEL_PAD)));
});

test("layoutLabels: 50000 anchors lay out well under the time a scan of every placed box takes, without overlaps", () => {
  const n = 50000;
  const positions = new Float32Array(n * 3);
  // A fixed pseudo-random scatter over a 1920 × 1080 view, at depths 1 to 100.
  let seed = 12345;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < n; i++) {
    positions[i * 3] = next() * 1920;
    positions[i * 3 + 1] = next() * 1080;
    positions[i * 3 + 2] = 1 + next() * 99;
  }
  const labels: Label[] = Array.from({ length: n }, (_, i) => ({ anchor: i, text: `HOH ${i + 1}` }));
  layoutLabels(labels, positions, flat, 1920, 1080, 13); // warmed up once
  // The best of three runs, so another process busy beside the tests does not count.
  let took = Infinity;
  let placed: ReturnType<typeof layoutLabels> = [];
  for (let run = 0; run < 3; run++) {
    const start = performance.now();
    placed = layoutLabels(labels, positions, flat, 1920, 1080, 13);
    took = Math.min(took, performance.now() - start);
  }
  // A scan of every placed box for each anchor took about 360 ms here; the grid of screen cells about 60 ms, and up
  // to 145 ms on a machine busy with other work. 300 ms tells the two apart with room for that load. (A ratio of times
  // at two sizes does not: the denser scatter makes more anchors try all four offsets, whatever the layout's cost.)
  assert.ok(took < 300, `took ${took.toFixed(1)} ms`);
  assert.ok(placed.length > 0 && placed.length < n);
  // No two overlap (checked against neighbours in y order, the boxes all one height).
  const sorted = [...placed].sort((a, b) => a.y - b.y);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j].y < sorted[i].y + sorted[i].height; j++) {
      const a = sorted[i], b = sorted[j];
      assert.ok(!(a.x < b.x + b.width && b.x < a.x + a.width), `${a.label.text} and ${b.label.text} overlap`);
    }
  }
});
