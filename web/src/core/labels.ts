// Labels in the view: what they say, where they are anchored, and where on the screen each is drawn. Pure: no DOM.
//
// A label has an anchor and a text. The anchor is an atom index of the installed scene, or two atom indices whose
// midpoint is the anchor. residueLabels gives one label per residue with a selected atom, anchored at its CA (else at
// the atom nearest its centroid), saying 'His 57' (residueText). layoutSaid lays them out as a picture says them
// (saidLabels): with their chains where it shows more than one, and many distances shortened.
// layoutLabels places them on the screen, or on a figure, without overlaps: among what is drawn when it is told
// (label_place.ts), else each nudged just off its anchor (layoutLabelLists, several lists together: the residue labels and
// the interactions' distances); viewProjection projects for it, figureFontPx gives a figure's font size, darkBackground the
// ink's side and readableInk a name's colour. lostText says the labels a picture lacks, those the layout did not place
// (unplacedLabels) among them.
import { LABEL_SIZE } from "./figure.ts";
import { atomsDrawn, type DrawnScene, MOST_ATOMS, MOST_LABELS, placeLabels, PlacedGrid } from "./label_place.ts";
import { METALS } from "./overlaps.ts";
import { aminoAcid, AMINO_LETTERS, nucleotideLetter, parentAminoAcid } from "./residues.ts";
import { residueNumber, type Scene } from "./scene.ts";
import { SYMBOLS } from "./select.ts";

/** An atom index, or two whose midpoint is the anchor. */
export type LabelAnchor = number | readonly [number, number];

export interface Label {
  readonly anchor: LabelAnchor;
  readonly text: string;
  /** A distance's short number, '2.8' (`distance A, B, short`): by what is seen of its line or not written (label_place.ts). It
   * says no unit, so saidLabels neither counts nor shortens it. */
  readonly short?: boolean;
}

/** The atoms measured, by the measure's label. */
const MEASURED = new WeakMap<Label, readonly number[]>();

/** The label, of the measure of these atoms, in its order (an angle's vertex second): so it is not taken for another one at
 * its anchor, an interaction's of the same two atoms or another angle's at that vertex, as it is placed from frame to frame. */
export function measureLabel(label: Label, atoms: readonly number[]): Label {
  MEASURED.set(label, atoms);
  return label;
}

/** A label as drawn: its box's top-left corner, width and height (pixels); the text starts at x + pad, centred in y. */
export interface PlacedLabel {
  readonly label: Label;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A point projected on the screen: its pixel x and y, and its depth in front of the eye (≤ 0: behind the camera). */
export type Projection = (x: number, y: number, z: number) => readonly [number, number, number];

/** The width of a character, as a share of the font's size: an estimate for a sans-serif's capitals and digits. */
export const CHAR_WIDTH = 0.62;
/** The padding around the text, as a share of the font's size (room for its halo). */
export const LABEL_PAD = 0.25;
/** How far off its anchor a label is nudged, as a share of the font's size. */
export const LABEL_GAP = 0.35;

/** The labels' font size on screen, in CSS pixels, but for `label size N`; in a figure, in pixels at FIGURE_FONT_LINES lines. */
export const LABEL_FONT_PX = LABEL_SIZE;
/** The figure height (lines) at which a figure's labels are LABEL_FONT_PX pixels high. */
export const FIGURE_FONT_LINES = 900;
/** The smallest font size of a figure's labels, in pixels, but for a smaller one asked for. */
export const FIGURE_FONT_MIN_PX = 10;
/** A number's size, a distance's or an angle's, over the names'. */
export const NUMBER_SCALE = 0.82;

/** The labels' font size in a figure `height` lines high: `size` at 900 lines, in proportion, never below 10 (or `size`,
 * when that is less). */
export function figureFontPx(height: number, size = LABEL_FONT_PX): number {
  return Math.max(Math.min(FIGURE_FONT_MIN_PX, size), size * height / FIGURE_FONT_LINES);
}

/**
 * A camera's projection on an image of width × height pixels: `view` its view matrix (column-major), `fovY` its
 * vertical field of view (radians); a point's pixel x and y (y down) and its depth in front of the eye.
 */
export function viewProjection(view: ArrayLike<number>, fovY: number, width: number, height: number): Projection {
  const tan = Math.tan(fovY / 2), aspect = width / height;
  return (x, y, z) => {
    const cx = view[0] * x + view[4] * y + view[8] * z + view[12];
    const cy = view[1] * x + view[5] * y + view[9] * z + view[13];
    const depth = -(view[2] * x + view[6] * y + view[10] * z + view[14]);
    return [(cx / (depth * tan * aspect) + 1) / 2 * width, (1 - cy / (depth * tan)) / 2 * height, depth];
  };
}

/** Whether a background (sRGB, 0..1) is dark: the labels are then light with a dark halo, else dark with a light one. */
export function darkBackground(background: readonly [number, number, number]): boolean {
  const [r, g, b] = background;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
}

/** The contrast a name is brought to with the background (WCAG's ratio), or, on a grey that allows less, the share of the
 * most there can be. */
const READS = 7, READS_SHARE = 0.8;

/** A colour's relative luminance (sRGB, 0..1). */
function luminance(rgb: readonly number[]): number {
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The colour (sRGB, 0..1), brought darker on a light background and lighter on a dark one until it reads on it. */
export function readableInk(rgb: readonly [number, number, number], background: readonly [number, number, number]):
  [number, number, number] {
  const under = luminance(background), end = darkBackground(background) ? 1 : 0;
  const contrast = (l: number) => (Math.max(l, under) + 0.05) / (Math.min(l, under) + 0.05);
  const least = Math.min(READS, READS_SHARE * contrast(end));
  let out: [number, number, number] = [...rgb];
  for (let step = 1; step <= 25; step++) {
    const l = luminance(out);
    if ((end ? l > under : l < under) && contrast(l) >= least) break;
    out = rgb.map((c) => c + (end - c) * step / 25) as [number, number, number];
  }
  return out;
}

/** Whether a label is a number, a distance's (between two atoms) or an angle's, and not a residue's name. */
export function isNumber({ anchor, text }: Label): boolean {
  return typeof anchor !== "number" || text.endsWith("°");
}

/**
 * Residue r's name, i one of its atoms: 'Ser 195' for an amino acid, 'T19' for a nucleotide (DT 19), 'water' for a water,
 * 'Mg' for a metal ion alone; else as in the file, 'NAP 301'.
 */
export function residueText(scene: Scene, r: number, i: number): string {
  const name = scene.header.names.residues[scene.residueNames[r]], number = residueNumber(scene, r);
  if (scene.header.categories[scene.categories[i]] === "water") return "water";
  const alone = scene.residueIndex[i - 1] !== r && scene.residueIndex[i + 1] !== r;
  if (alone && METALS.has(scene.elements[i])) return SYMBOLS[scene.elements[i]];
  const letter = nucleotideLetter(name);
  if (letter) return `${letter}${number}`;
  if (!AMINO_LETTERS.has(parentAminoAcid(name))) return `${name} ${number}`;
  const amino = aminoAcid(name);
  return `${amino[0]}${amino.slice(1).toLowerCase()} ${number}`;
}

/** The text of the residue holding atom i, as residueText writes it; null when the scene has no atom i. */
export function atomResidueText(scene: Scene, i: number): string | null {
  if (!Number.isInteger(i) || i < 0 || i >= scene.residueIndex.length) return null;
  const r = scene.residueIndex[i];
  return r < scene.residueNumbers.length ? residueText(scene, r, i) : null;
}

/** The residue's label saying its chain, 'Ser 195 (A)': the label itself for a blank one, and for one of two atoms. */
export function withChain(scene: Scene, label: Label): Label {
  const chain = typeof label.anchor === "number"
    ? scene.header.names.chains[scene.residueChains[scene.residueIndex[label.anchor]]] : "";
  return chain ? { anchor: label.anchor, text: `${label.text} (${chain})` } : label;
}

/** The most distances in view that say their unit, and two decimals where they have them. */
export const MOST_DISTANCES = 8;

/** The lists of labels as a picture says them, and whether the residues' say their chains. */
export interface SaidLabels {
  readonly lists: readonly (readonly Label[])[];
  readonly chains: boolean;
}

/**
 * The lists (the residues' labels first) as a picture says them: the residues' with their chains when those in view are of
 * more than one (never without `named`), and the distances, when more than MOST_DISTANCES are in view, each with one decimal
 * and without 'Å'.
 */
export function saidLabels(lists: readonly (readonly Label[])[], scene: Scene, positions: ArrayLike<number>, project: Projection,
                           width: number, height: number, clip?: readonly [number, number], named = true): SaidLabels {
  const seen = ({ anchor }: Label) => anchorSeen(anchor, positions, project, width, height, clip) !== null;
  const isDistance = ({ anchor, text }: Label) => typeof anchor !== "number" && text.endsWith(" Å");
  const { residueChains, residueIndex } = scene, names = lists[0] ?? [];
  let first = -1;
  const chains = named && residueChains.some((chain) => chain !== residueChains[0]) && names.some((label) => {
    if (typeof label.anchor !== "number" || !seen(label)) return false;
    const chain = residueChains[residueIndex[label.anchor]];
    if (first < 0) first = chain;
    return chain !== first;
  });
  const many = lists.reduce((n, list) => n + list.filter((label) => isDistance(label) && seen(label)).length, 0) > MOST_DISTANCES;
  if (!chains && !many) return { lists, chains };
  const short = (label: Label): Label => {
    const { anchor } = label;
    if (typeof anchor === "number" || !isDistance(label)) return label;
    const [a, b] = anchor.map((i) => [0, 1, 2].map((k) => positions[i * 3 + k]));
    const long = Math.sqrt(a.reduce((sum, v, k) => sum + (v - b[k]) ** 2, 0));
    if (!Number.isFinite(long)) return label;
    const said = { anchor, text: long.toFixed(1) }, atoms = MEASURED.get(label);
    return atoms ? measureLabel(said, atoms) : said;
  };
  return { chains, lists: lists.map((list, k) => {
    const said = chains && k === 0 ? list.map((label) => withChain(scene, label)) : list;
    return many ? said.map(short) : said;
  }) };
}

/**
 * One label per residue with an atom set in the mask, in residue order: anchored at the residue's CA when it has one,
 * else at the atom nearest the centroid of its atoms (the first of those as near); the text as residueText writes it.
 */
export function residueLabels(scene: Scene, mask: ArrayLike<number>): Label[] {
  const n = Math.min(scene.header.atoms, scene.residueIndex.length);
  const residues = scene.residueNumbers.length;
  const wanted = new Uint8Array(residues);
  let any = false;
  for (let i = 0; i < n && i < mask.length; i++) {
    if (mask[i]) {
      wanted[scene.residueIndex[i]] = 1;
      any = true;
    }
  }
  if (!any) return [];
  const caName = scene.header.names.atoms.indexOf("CA");
  // Each wanted residue's CA, its centroid's sums and its atom count.
  const ca = new Int32Array(residues).fill(-1);
  const sums = new Float64Array(residues * 3);
  const counts = new Uint32Array(residues);
  const p = scene.positions;
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (!wanted[r]) continue;
    if (caName >= 0 && scene.atomNames[i] === caName && ca[r] < 0) ca[r] = i;
    sums[r * 3] += p[i * 3];
    sums[r * 3 + 1] += p[i * 3 + 1];
    sums[r * 3 + 2] += p[i * 3 + 2];
    counts[r]++;
  }
  // The atom nearest each centroid, for the residues with no CA.
  const nearest = new Int32Array(residues).fill(-1);
  const best = new Float64Array(residues).fill(Infinity);
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (!wanted[r] || ca[r] >= 0) continue;
    const c = counts[r];
    const d = (p[i * 3] - sums[r * 3] / c) ** 2 + (p[i * 3 + 1] - sums[r * 3 + 1] / c) ** 2
      + (p[i * 3 + 2] - sums[r * 3 + 2] / c) ** 2;
    if (d < best[r]) {
      best[r] = d;
      nearest[r] = i;
    }
  }
  const labels: Label[] = [];
  for (let r = 0; r < residues; r++) {
    if (!wanted[r] || counts[r] === 0) continue;
    const anchor = ca[r] >= 0 ? ca[r] : nearest[r];
    labels.push({ anchor, text: residueText(scene, r, anchor) });
  }
  return labels;
}

/** The anchor's atoms. */
export function anchorAtoms(anchor: LabelAnchor): readonly number[] {
  return typeof anchor === "number" ? [anchor] : anchor;
}

/** Whether atom i is among the positions. */
function present(i: number, positions: ArrayLike<number>): boolean {
  return Number.isInteger(i) && i >= 0 && i * 3 + 2 < positions.length;
}

/**
 * The label's anchor projected (its pixel x, y and depth), or null when it is out of the view: behind the eye, outside
 * width × height pixels, or, with `clip` (the near and far planes' depths), nearer than the near plane or beyond the far
 * one (every one when near ≥ far, an empty range); or when one of its atoms is not among the positions.
 */
function anchorSeen(anchor: LabelAnchor, positions: ArrayLike<number>, project: Projection, width: number, height: number,
                    clip?: readonly [number, number]): readonly [number, number, number] | null {
  let px: number, py: number, pz: number;
  if (typeof anchor === "number") {
    if (!present(anchor, positions)) return null;
    px = positions[anchor * 3];
    py = positions[anchor * 3 + 1];
    pz = positions[anchor * 3 + 2];
  } else {
    const [a, b] = anchor;
    if (!present(a, positions) || !present(b, positions)) return null;
    px = positions[a * 3] / 2 + positions[b * 3] / 2;
    py = positions[a * 3 + 1] / 2 + positions[b * 3 + 1] / 2;
    pz = positions[a * 3 + 2] / 2 + positions[b * 3 + 2] / 2;
  }
  const at = project(px, py, pz), [x, y, depth] = at;
  if (!(depth > 0) || !(x >= 0 && x <= width && y >= 0 && y <= height)) return null;
  return clip && !(clip[0] < clip[1] && depth >= clip[0] && depth <= clip[1]) ? null : at;
}

/**
 * What to draw: each label's box, nudged just off its anchor (above right of it). Labels whose anchor is behind the
 * camera, outside the view (width × height pixels) or, when `clip` (the near and far planes' depths) is given, nearer
 * than the near plane or beyond the far one (every one when near ≥ far, an empty range) are skipped. The nearest
 * anchors are placed first; a label whose box would overlap one already placed or leave the view is tried above left,
 * below right and below left of its anchor, then skipped. The boxes placed are indexed in a grid of screen cells, so
 * each try checks only those in the cells it covers. The text's width is estimated from its length (CHAR_WIDTH), so
 * the same input always gives the same output. With what is drawn (`drawn`), up to MOST_ATOMS atoms and with up to
 * MOST_LABELS labels in view, those in view are placed among it instead (label_place.ts's placeLabels), the numbers'
 * boxes NUMBER_SCALE as large. A short number is never nudged so: past those limits too it is placed among what is drawn,
 * before the others, and without `drawn`, what is seen of its line unknown, it is left out.
 */
export function layoutLabels(labels: readonly Label[], positions: ArrayLike<number>, project: Projection,
                             width: number, height: number, fontPx: number,
                             clip?: readonly [number, number], drawn?: DrawnScene): PlacedLabel[] {
  // Each label's anchor projected (its pixel x, y and depth), for those in view; then the nearest first, in order.
  const n = labels.length;
  const xs = new Float64Array(n), ys = new Float64Array(n), depths = new Float64Array(n);
  const seen = new Uint32Array(n);
  let count = 0;
  for (let index = 0; index < n; index++) {
    const at = anchorSeen(labels[index].anchor, positions, project, width, height, clip);
    if (!at) continue;
    [xs[index], ys[index], depths[index]] = at;
    seen[count++] = index;
  }
  const order = seen.subarray(0, count).sort((a, b) => depths[a] - depths[b] || a - b);
  /** Those of these indices placed among what is drawn. */
  const among = (indices: Uint32Array, scene: DrawnScene): PlacedLabel[] => {
    const wanted = Array.from(indices, (index) => {
      const label = labels[index], number = isNumber(label), font = number ? NUMBER_SCALE * fontPx : fontPx;
      return { label, number, measured: MEASURED.get(label), x: xs[index], y: ys[index], width: font * (label.text.length * CHAR_WIDTH + 2 * LABEL_PAD),
        height: font * (1 + 2 * LABEL_PAD), fontPx: font, gap: font * LABEL_GAP };
    });
    const pairs = labels.flatMap(({ anchor }) =>
      (typeof anchor !== "number" && anchor.every((i) => present(i, positions)) ? [anchor] : []));
    return placeLabels(wanted, pairs, positions, project, width, height, scene, clip);
  };
  if (drawn && count > 0 && count <= MOST_LABELS && atomsDrawn(drawn) <= MOST_ATOMS) return among(order, drawn);
  const pad = fontPx * LABEL_PAD, gap = fontPx * LABEL_GAP;
  const boxHeight = fontPx + 2 * pad;
  // A short number is by what is seen of its line however much is drawn, or not written: these first, the others off them.
  const short = order.filter((index) => labels[index].short === true);
  const placed: PlacedLabel[] = drawn && short.length > 0 ? among(short, drawn) : [];
  // Cells two boxes high: a box covers at most two rows of them, and a few columns.
  const grid = new PlacedGrid(width, height, Math.max(1, 2 * boxHeight));
  for (const box of placed) grid.add(box);
  for (let k = 0; k < count; k++) {
    const index = order[k];
    const label = labels[index], x = xs[index], y = ys[index];
    if (label.short) continue;
    const boxWidth = label.text.length * fontPx * CHAR_WIDTH + 2 * pad;
    const left = x - gap - boxWidth, right = x + gap, above = y - gap - boxHeight, below = y + gap;
    // Above right, above left, below right, below left.
    for (let t = 0; t < 4; t++) {
      const bx = t % 2 === 0 ? right : left, by = t < 2 ? above : below;
      if (bx < 0 || by < 0 || bx + boxWidth > width || by + boxHeight > height) continue;
      if (grid.overlaps(bx, by, boxWidth, boxHeight)) continue;
      const box: PlacedLabel = { label, x: bx, y: by, width: boxWidth, height: boxHeight };
      grid.add(box);
      placed.push(box);
      break;
    }
  }
  return placed;
}

/**
 * Several lists of labels (the residue labels, the interactions' distances) laid out together by layoutLabels, as one
 * list of their labels in the lists' order: no box of one list overlaps a box of another.
 */
export function layoutLabelLists(lists: readonly (readonly Label[])[], positions: ArrayLike<number>,
                                 project: Projection, width: number, height: number, fontPx: number,
                                 clip?: readonly [number, number], drawn?: DrawnScene): PlacedLabel[] {
  const labels = lists.length === 1 ? lists[0] : lists.flat();
  return layoutLabels(labels, positions, project, width, height, fontPx, clip, drawn);
}

/**
 * The lists (the residues' labels first) as a picture says them (saidLabels), and laid out (layoutLabelLists): the residues'
 * say their chains only where those that find a place are of more than one. Where the chains' own room leaves those of one
 * alone, and without them there would be two again, only that one's are laid out: the others are without room.
 */
export function layoutSaid(lists: readonly (readonly Label[])[], scene: Scene, positions: ArrayLike<number>, project: Projection,
                           width: number, height: number, fontPx: number, clip?: readonly [number, number],
                           drawn?: DrawnScene): SaidLabels & { readonly placed: readonly PlacedLabel[] } {
  const kept = drawn?.kept, before = [...(kept ?? [])];
  const chainOf = ({ anchor }: Label) => (typeof anchor === "number" ? scene.residueChains[scene.residueIndex[anchor]] : -1);
  const lay = (from: readonly (readonly Label[])[], named: boolean) => {
    kept?.clear(); // each try from the places of the frame before
    for (const [name, place] of before) kept?.set(name, place);
    const said = saidLabels(from, scene, positions, project, width, height, clip, named);
    const placed = layoutLabelLists(said.lists, positions, project, width, height, fontPx, clip, drawn), names = new Set(said.lists[0]);
    return { ...said, placed, of: [...new Set(placed.filter(({ label }) => names.has(label)).map(({ label }) => chainOf(label)))] };
  };
  const full = lay(lists, true);
  if (!full.chains || full.of.length > 1) return full;
  const bare = lay(lists, false);
  if (bare.of.length < 2) return bare;
  const only = full.of[0] ?? bare.of[0], [names, ...others] = lists;
  return { ...lay([names.filter((label) => chainOf(label) === only), ...others], false), lists: bare.lists };
}

/** The labels a layout found no place for. */
export interface UnplacedLabels {
  /** In view, each place around their anchors taken or beyond the picture. */
  readonly room: readonly Label[];
  /** Their anchors out of the view: behind the eye, beyond the picture's sides or cut by a clipping plane. */
  readonly view: readonly Label[];
  /** Whether the picture's names say their chains (saidLabels), as those named beside them then do. */
  readonly chains?: boolean;
}

/** The labels of the list that its layout (layoutLabelLists, given the same) did not place, by cause, in order. */
export function unplacedLabels(labels: readonly Label[], placed: readonly PlacedLabel[], positions: ArrayLike<number>,
                               project: Projection, width: number, height: number,
                               clip?: readonly [number, number]): UnplacedLabels {
  const drawn = new Set(placed.map((p) => p.label)), room: Label[] = [], view: Label[] = [];
  for (const label of labels) {
    if (!drawn.has(label)) (anchorSeen(label.anchor, positions, project, width, height, clip) ? room : view).push(label);
  }
  return { room, view };
}

/** The labels a picture lacks: those unplaced, and those of residues with nothing drawn, never laid out. */
export interface LostLabels extends UnplacedLabels {
  readonly hidden: readonly Label[];
}

/** The most labels named for each cause: `…` stands for the others. */
export const LOST_NAMED = 20;

/** 'labels not drawn: 2 without room (Asp 189, Ser 190), 1 out of the view (Ile 73), 1 of hidden atoms (His 57)', each
 * cause only if it has any; null when the picture lacks none. */
export function lostText({ room, view, hidden }: LostLabels): string | null {
  const causes = ([[room, "without room"], [view, "out of the view"], [hidden, "of hidden atoms"]] as const)
    .filter(([labels]) => labels.length > 0).map(([labels, why]) => {
      const names = labels.slice(0, LOST_NAMED).map((label) => label.text);
      return `${labels.length} ${why} (${[...names, ...(labels.length > LOST_NAMED ? ["…"] : [])].join(", ")})`;
    });
  return causes.length > 0 ? `labels not drawn: ${causes.join(", ")}` : null;
}
