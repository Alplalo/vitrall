// Where the labels go among what is drawn (core/label_place.ts), on scenes made for each rule, and how long it takes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type DrawnScene, MOST_ATOMS, MOST_LABELS } from "../src/core/label_place.ts";
import type { Point } from "../src/core/interaction_lines.ts";
import { type Label, layoutLabels, measureLabel, type PlacedLabel, type Projection, viewProjection } from "../src/core/labels.ts";

type Spot = [x: number, y: number, radius: number, residue: number];

/** x and y are pixels, and 1 Å is 10 of them at any depth. */
const flat: Projection = (x, y, z) => [x, y, z];
const W = 400, H = 300, FONT = 10;

/** Atoms at a depth of 10, drawn with those radii (Å, 0 hidden), and the sticks between them, those of `rods` a metal's. */
function sceneOf(spots: Spot[], sticks: [number, number][] = [], rods: number[] = []) {
  const drawn: DrawnScene & { kept?: Map<string, number> } = {
    radii: new Float32Array(spots.flatMap(([x, y, r]) => [x, y, 10, r])), sticks: new Uint32Array(sticks.flat()),
    glass: rods.length > 0 ? Uint8Array.from(sticks, (_, k) => (rods.includes(k) ? 1 : 0)) : null,
    residues: spots.map((s) => s[3]), perAngstrom: () => 10 };
  return { drawn, positions: new Float32Array(spots.flatMap(([x, y]) => [x, y, 10])) };
}

type Made = ReturnType<typeof sceneOf>;
const place = ({ drawn, positions }: Made, labels: Label[], kept?: Map<string, number>) =>
  layoutLabels(labels, positions, flat, W, H, FONT, undefined, { ...drawn, kept });
const middle = (p: PlacedLabel) => [p.x + p.width / 2, p.y + p.height / 2];
const over = (a: PlacedLabel, b: PlacedLabel) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** From the box to an atom's disc: below 0 where it goes over it. */
function gap(p: PlacedLabel, [x, y, r]: Spot): number {
  return Math.hypot(Math.max(p.x - x, 0, x - p.x - p.width), Math.max(p.y - y, 0, y - p.y - p.height)) - r * 10;
}

test("a number is on its own line where enough of it stays in sight at both ends, else beside it", () => {
  const long = sceneOf([[100, 150, 0.3, 0], [260, 150, 0.3, 1]]), distance: Label = { anchor: [0, 1], text: "2.90 Å" };
  const [on] = place(long, [distance]);
  assert.deepEqual(middle(on).map(Math.round), [180, 150]);
  assert.ok(on.height < FONT * 1.5 && on.height > FONT); // smaller than a name
  const short = sceneOf([[180, 150, 0.3, 0], [215, 150, 0.3, 1]]), [beside] = place(short, [distance]);
  assert.ok(beside.y + beside.height <= 150 || beside.y >= 150, JSON.stringify(beside));
  assert.ok(Math.abs(middle(beside)[1] - 150) < 2 * FONT);
  // What is covered by large atoms is not in sight.
  const large = sceneOf([[100, 150, 6, 0], [260, 150, 6, 1]]), [off] = place(large, [distance]);
  assert.ok(off.y + off.height <= 150 || off.y >= 150);
});

test("between two parallel distances, each number is nearer its own line", () => {
  // Lines 16 pixels apart and too short to hold their numbers: the places nearest each are partly on the other's side.
  for (const [upper, lower] of [[140, 156], [150, 166]]) {
    const scene = sceneOf([[180, upper, 0.2, 0], [212, upper, 0.2, 1], [180, lower, 0.2, 0], [212, lower, 0.2, 1]]);
    const labels: Label[] = [{ anchor: [0, 1], text: "2.90 Å" }, { anchor: [2, 3], text: "3.10 Å" }];
    for (const list of [labels, [...labels].reverse()]) {
      const placed = place(scene, list);
      assert.equal(placed.length, 2);
      for (const p of placed) {
        const [, y] = middle(p), up = p.label === labels[0];
        assert.ok(up ? y < upper : y > lower, `${p.label.text} at ${y}, between ${upper} and ${lower}`);
      }
    }
  }
  // Nothing drawn is in the way above the short one, only the long one's line, its atoms far off: below it all the same.
  const scene = sceneOf([[180, 150, 0.2, 0], [212, 150, 0.2, 1], [100, 138, 0.2, 2], [300, 138, 0.2, 3]]);
  const [short, long] = place(scene, [{ anchor: [0, 1], text: "2.90 Å" }, { anchor: [2, 3], text: "9.10 Å" }]);
  assert.ok(middle(short)[1] > 150, JSON.stringify(short));
  assert.ok(Math.abs(middle(long)[1] - 138) < 1, JSON.stringify(long));
});

test("a line with no number is another's all the same; an angle's own two are not", () => {
  const scene = sceneOf([[180, 150, 0.24, 0], [212, 150, 0.24, 1], [196, 190, 0.24, 2]]), label: Label = { anchor: [0, 1], text: "2.90 Å" };
  const own = { a: [212, 150, 10] as Point, b: [180, 150, 10] as Point };
  const among = (lines: DrawnScene["lines"], list = [label]) => place({ ...scene, drawn: { ...scene.drawn, lines } }, list);
  const [alone] = among([own]);
  assert.deepEqual([alone], place(scene, [label])); // its own line, whichever way it is drawn
  assert.ok(middle(alone)[1] < 150);
  // Between the centres of two groups, say: a line and no label.
  const [read] = among([own, { a: [156, 141, 10], b: [236, 141, 10] }]);
  assert.ok(middle(read)[1] > 150, JSON.stringify(read));
  const angle = measureLabel({ anchor: 1, text: "53.1°" }, [0, 1, 2]), arms = [own, { a: [212, 150, 10] as Point, b: [196, 190, 10] as Point }];
  assert.deepEqual(among(arms, [angle]), place(scene, [angle]));
});

/** A distance from one atom to another right behind it, among these other lines: where the middle of its number is. */
function endOn(lines: [from: [number, number], to: [number, number]][]): number[] {
  const { drawn, positions } = sceneOf([[200, 150, 0.1, 0], [200, 150, 0.1, 1]]);
  positions[5] = 14;
  const others = lines.map(([a, b]) => ({ a: [...a, 10] as Point, b: [...b, 10] as Point }));
  return middle(place({ drawn: { ...drawn, lines: others }, positions }, [{ anchor: [0, 1], text: "2.90 Å" }])[0]);
}

test("the number of a line seen end-on, between two others, goes to the side where neither is", () => {
  // One goes up from just above it, the other down from just below: at either, the number would be read as theirs.
  const [x, y] = endOn([[[200, 139], [200, 60]], [[200, 161], [200, 240]]]);
  assert.ok(Math.abs(x - 200) < Math.min(Math.hypot(x - 200, y - 139), Math.hypot(x - 200, y - 161)), `${x} ${y}`);
  assert.ok(Math.abs(y - 150) < 1 && Math.abs(x - 200) < 3 * FONT, `${x} ${y}`);
});

test("of two places both nearer another line, a number takes the one less so", () => {
  // Two lines all across the picture, above and below: no place is nearer its own, and those off the farther are the least bad.
  for (const [upper, lower] of [[141, 162], [138, 159]]) {
    const [x, y] = endOn([[[0, upper], [W, upper]], [[0, lower], [W, lower]]]), mine = Math.hypot(x - 200, y - 150);
    assert.ok(Math.min(Math.abs(y - upper), Math.abs(y - lower)) < mine, `${y}`);
    assert.ok(lower - 150 > 150 - upper ? y > 150 : y < 150,`${y}, between ${upper} and ${lower}`);
  }
});

test("with a front plane that cuts nothing, a line with an end before it is not drawn, and is in no number's way", () => {
  const { drawn, positions } = sceneOf([[180, 150, 0.24, 0], [212, 150, 0.24, 1]]), label: Label = { anchor: [0, 1], text: "2.90 Å" };
  const among = (lines: DrawnScene["lines"], cut?: boolean) => layoutLabels([label], positions, flat, W, H, FONT, [8, 20], { ...drawn, lines, cut });
  for (const [a, b] of [[5, 15], [15, 5]]) {
    const line = { a: [156, 141, a] as Point, b: [236, 141, b] as Point };
    assert.ok(middle(among([line])[0])[1] > 150, "cut, what is left of it is in the way");
    assert.deepEqual(among([line], false), among([]));
  }
});

test("only what is seen of a line counts: cut by the front plane, or by the picture's side", () => {
  // The front plane goes through the middle of the line, at x = 800: its left half is cut away.
  const project = viewProjection([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1], Math.PI / 6, 1600, 900);
  const scene = sceneOf([[0, 0, 0.24, 0], [0, 0, 0.24, 1]]), lines = 450 / Math.tan(Math.PI / 12), perAngstrom = (depth: number) => lines / depth;
  const positions = [-3, 0, 1, 3, 0, -1], label: Label = { anchor: [0, 1], text: "6.32 Å" }, end = project(3, 0, -1)[0];
  const seen = (clip: [number, number]) => layoutLabels([label], positions, project, 1600, 900, 13, clip, { ...scene.drawn, perAngstrom })[0];
  const [x] = middle(seen([40, 60])), cut = seen([50, 60]);
  assert.ok(Math.abs(x - 800) < 6, String(x));
  assert.ok(Math.abs(middle(cut)[1] - 450) < 1 && cut.x > 800 + 0.5 * perAngstrom(51)
    && cut.x + cut.width < end - 0.7 * perAngstrom(51), JSON.stringify([cut, end]));
  // Its first atom is left of the picture: in the middle of what is in it.
  const [side] = place(sceneOf([[-100, 150, 0.24, 0], [240, 150, 0.24, 1]]), [label]);
  assert.deepEqual(middle(side).map(Math.round), [120, 150]);
});

test("a number beside a metal's rod goes on the other side of its line", () => {
  const spots: Spot[] = [[180, 150, 0.1, 0], [212, 150, 0.1, 1], [180, 136, 0.1, 2], [212, 136, 0.1, 2]];
  const label: Label = { anchor: [0, 1], text: "2.10 Å" };
  const [free] = place(sceneOf(spots.slice(0, 2)), [label]);
  assert.ok(middle(free)[1] < 150, "with nothing there, above it");
  const [rod] = place(sceneOf(spots, [[2, 3]], [0]), [label]);
  assert.ok(middle(rod)[1] > 150);
  // A rod that place does not touch, but is nearer than its own line: it would be read as the rod's. A stick there is not.
  const apart: Spot[] = [...spots.slice(0, 2), [180, 132.2, 0.05, 2], [212, 132.2, 0.05, 2]];
  const [stick] = place(sceneOf(apart, [[2, 3]]), [label]), [read] = place(sceneOf(apart, [[2, 3]], [0]), [label]);
  assert.deepEqual(middle(stick), middle(free));
  assert.ok(middle(read)[1] > 150, JSON.stringify(read));
});

test("a name goes where no atom nor stick is, near its own atom", () => {
  const own: Spot = [200, 150, 0.4, 0], label: Label = { anchor: 0, text: "Ser 195" };
  const [free] = place(sceneOf([own]), [label]);
  assert.ok(gap(free, own) > 0 && gap(free, own) < FONT);
  // Another residue's atom where that is: elsewhere, off it, and nearer its own.
  const [x, y] = middle(free), other: Spot = [x, y, 0.6, 1];
  const [moved] = place(sceneOf([own, other]), [label]);
  assert.ok(gap(moved, other) > 0 && gap(moved, own) > 0 && gap(moved, own) < gap(moved, other), JSON.stringify(moved));
  // A stick through it, its two atoms away from it.
  const crossed = sceneOf([own, [x, y - 60, 0.3, 0], [x, y + 60, 0.3, 0]], [[1, 2]]);
  const [off] = place(crossed, [label]);
  assert.ok(off.x + off.width < x - 2 || off.x > x + 2 || off.y > y + 60 || off.y + off.height < y - 60, JSON.stringify(off));
  // Hidden atoms are not in the way.
  assert.deepEqual(place(sceneOf([own, [x, y, 0, 1]]), [label]), [{ ...free, label }]);
});

test("of two places by its own residue, a name takes the one with room about it", () => {
  const own: Spot = [200, 150, 0.4, 0], label: Label = { anchor: 0, text: "Ser 195" }, [free] = place(sceneOf([own]), [label]);
  // Another residue's atom beyond that place, a pixel farther from it than its own is: free, and by its own, but close.
  const other: Spot = [free.x + free.width + gap(free, own) + 1 + 4, middle(free)[1], 0.4, 1], [moved] = place(sceneOf([own, other]), [label]);
  assert.ok(gap(free, other) > gap(free, own));
  assert.ok(gap(moved, other) >= gap(moved, own) + FONT / 2, JSON.stringify([free, moved]));
  assert.ok(Math.abs(gap(moved, own) - gap(free, own)) < 1);
});

test("an atom whose centre a plane cuts away is in a name's way by its cut face, and a stick from the plane on", () => {
  // The atoms are far from the picture's middle, where a point straight ahead of another is not seen right behind it.
  const project = viewProjection([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1], Math.PI / 6, 1600, 900);
  const lines = 450 / Math.tan(Math.PI / 12), perAngstrom = (depth: number) => lines / depth, label: Label = { anchor: 0, text: "Ser 195" };
  const own = [8, 4, -1], named = (clip: [number, number], cap?: number[], radius = 0, cut?: boolean) =>
    layoutLabels([label], [...own, ...(cap ?? [])], project, 1600, 900, 13, clip, { ...sceneOf([]).drawn, residues: [0, 1], perAngstrom, cut,
      radii: new Float32Array([...own, 0.4, ...(cap ? [...cap, radius] : [])]) })[0];
  for (const [clip, plane, centre] of [[[50, 80], 50, 49], [[20, 52], 52, 53]] as [[number, number], number, number][]) {
    // The middle of the cut, where the name goes with nothing there; its centre an ångström past the plane.
    const free = named(clip), [px, py] = middle(free), at = [(px - 800) * plane / lines, (450 - py) * plane / lines, 50 - centre];
    const moved = named(clip, at, 1.7), face = Math.sqrt(1.7 ** 2 - 1) * lines / plane;
    assert.ok(gap(moved, [px, py, face / 10, 1]) > 0, JSON.stringify([moved, px, py, face]));
    assert.deepEqual(named(clip, at, 0.9), free, "wholly past the plane, it is not drawn");
    // Without the front plane, an atom whose centre is before the near one is not drawn.
    assert.deepEqual(named(clip, at, 1.7, false), plane === 50 ? free : moved);
  }
  // A stick from a depth of 5 to one of 15, the plane at 10: what is seen of it goes through the name's place, or ends before.
  const among = (y0?: number, y1 = 0) => {
    const { drawn, positions } = sceneOf([[200, 150, 0.4, 0], ...(y0 === undefined ? [] : [[x, y0, 0.3, 1], [x, y1, 0.3, 1]] as Spot[])],
      y0 === undefined ? [] : [[1, 2]]);
    positions[5] = 5;
    positions[8] = 15;
    return layoutLabels([label], positions, flat, W, H, FONT, [10, 20], drawn)[0];
  };
  const [x, y] = middle(place(sceneOf([[200, 150, 0.4, 0]]), [label])[0]), clear = among(), off = among(y - 120, y + 80);
  assert.deepEqual(middle(clear), [x, y]);
  assert.deepEqual(among(y - 80, y + 120), clear);
  assert.ok(off.x + off.width < x || off.x > x || off.y + off.height < y - 20, JSON.stringify(off));
});

test("two names that want the same place do not go over each other, the nearest placed first; numbers before names", () => {
  const scene = sceneOf([[200, 150, 0.3, 0], [203, 150, 0.3, 1], [120, 150, 0.3, 2], [290, 150, 0.3, 3]]);
  scene.positions[5] = 5; // the second residue is nearer
  const labels: Label[] = [{ anchor: 0, text: "Ser 195" }, { anchor: 1, text: "His 57" }, { anchor: [2, 3], text: "9.00 Å" }];
  const placed = place(scene, labels);
  assert.deepEqual(placed.map((p) => p.label.text), ["9.00 Å", "His 57", "Ser 195"]);
  for (const [i, a] of placed.entries()) for (const b of placed.slice(i + 1)) assert.ok(!over(a, b), JSON.stringify([a, b]));
});

test("no place inside the picture is no place; a residue drawn as its ribbon alone has its name about its anchor", () => {
  const scene = sceneOf([[5, 5, 0.3, 0]]);
  assert.deepEqual(layoutLabels([{ anchor: 0, text: "Ser 195" }], scene.positions, flat, 20, 20, FONT, undefined, scene.drawn), []);
  const hidden = sceneOf([[200, 150, 0, 0]]), [name] = place(hidden, [{ anchor: 0, text: "Ser 195" }]);
  assert.ok(gap(name, [200, 150, 0, 0]) < FONT);
});

test("a label keeps its place while the view turns, unless another is clearly better; a figure starts afresh", () => {
  const label: Label = { anchor: 0, text: "Ser 195" }, own: Spot = [200, 150, 0.4, 0], kept = new Map<string, number>();
  const [first] = place(sceneOf([own]), [label], kept);
  assert.equal(kept.size, 1);
  // An atom comes a little nearer that place than its own: it stays, where one placed afresh goes elsewhere.
  const [x, y] = middle(first);
  const barred = sceneOf([own, [x, y, 1.2, 1]]), [left] = place(barred, [label], kept);
  assert.notDeepEqual([left.x, left.y], [first.x, first.y]);
  // The atom gone, the place it has is as good, or nearly: it keeps it. Afresh, it is the first again.
  const [stays] = place(sceneOf([own]), [label], kept);
  assert.deepEqual([stays.x, stays.y], [left.x, left.y]);
  const [afresh] = place(sceneOf([own]), [label]);
  assert.deepEqual([afresh.x, afresh.y], [first.x, first.y]);
  // Those no longer there are forgotten.
  place(sceneOf([own]), [], kept);
  place(sceneOf([own, [300, 80, 0.3, 1]]), [{ anchor: 1, text: "Gly 1" }], kept);
  assert.deepEqual([...kept.keys()], ["name 1"]);
});

test("measures of one anchor keep their own places from frame to frame", () => {
  const scene = sceneOf([[100, 150, 0.2, 0], [260, 150, 0.2, 1], [180, 60, 0.2, 2], [180, 240, 0.2, 3]]);
  const steady = (labels: Label[], kept = new Map<string, number>()) => {
    const boxes = () => new Map(place(scene, labels, kept).map((p) => [p.label.text, [p.x, p.y]] as const)), first = boxes();
    assert.equal(first.size, labels.length);
    for (let frame = 0; frame < 4; frame++) assert.deepEqual(boxes(), first);
    return first;
  };
  // Two angles at one vertex, told apart by their atoms, or else by their order.
  const angles: Label[] = [{ anchor: 0, text: "109.4°" }, { anchor: 0, text: "108.1°" }];
  steady(angles);
  const kept = new Map<string, number>(), measured = [measureLabel(angles[0], [2, 0, 1]), measureLabel(angles[1], [1, 0, 3])];
  const both = steady(measured, kept);
  const [left] = place(scene, [measured[1]], kept); // the first gone, the second does not take its place
  assert.deepEqual([left.x, left.y], both.get("108.1°"));
  // An interaction measured by hand too, which stays where it is while the interactions are asked for again.
  const asked = new Map<string, number>(), hand = measureLabel({ anchor: [0, 1], text: "2.90 Å" }, [0, 1]);
  const pair = steady([{ anchor: [0, 1], text: "2.9 Å" }, hand], asked), [stays] = place(scene, [hand], asked);
  assert.deepEqual([stays.x, stays.y], pair.get("2.90 Å"));
});

test("a number stays on its side of a line that turns past the vertical", () => {
  const label: Label = { anchor: [0, 1], text: "2.00 Å" };
  for (const down of [20, -20]) {
    const kept = new Map<string, number>(), at = (x: number) => place(sceneOf([[200, 140, 0.24, 0], [x, 140 + down, 0.24, 1]]), [label], kept)[0].x;
    const first = at(200.05);
    for (const x of [199.95, 200, 200.05, 199.95]) assert.ok(Math.abs(at(x) - first) < 1, `${x}: ${at(x)}, not ${first}`);
  }
});

/** A distance's label, and the same one short. */
const PLAIN: Label = { anchor: [0, 1], text: "20.00 Å" }, SHORT: Label = { anchor: [0, 1], text: "20.0", short: true };

test("a short number is by the longest part seen of its line, on it where it fits, with nothing taken off for its own atoms", () => {
  // A large atom in front of the first half: what is seen goes from 212 to 296, or so.
  const half = sceneOf([[100, 150, 0.3, 0], [300, 150, 0.3, 1], [160, 150, 5, 2]]), [short] = place(half, [SHORT]);
  assert.ok(Math.abs(middle(short)[0] - 254) < 4 && Math.abs(middle(short)[1] - 150) < 1, JSON.stringify(short));
  assert.notDeepEqual(middle(place(half, [PLAIN])[0]), middle(short));
  // A part with 0.1 Å to spare at each end holds it, where a plain one needs half an ångström past its two atoms.
  const text = "2.9", spots: Spot[] = [[180, 150, 0.3, 0], [215, 150, 0.3, 1]];
  assert.ok(Math.abs(middle(place(sceneOf(spots), [{ ...SHORT, text }])[0])[1] - 150) < 1);
  assert.ok(Math.abs(middle(place(sceneOf(spots), [{ ...PLAIN, text }])[0])[1] - 150) > 5);
});

test("a short number is not written when less than 0.4 Å of its line is seen, or its best place costs too much, and keeps none", () => {
  const written = (spots: Spot[], label: Label) => place(sceneOf(spots), [label]).length;
  const behind: Spot[] = [[150, 150, 0.3, 0], [250, 150, 0.3, 1], [200, 150, 8, 2]];
  assert.deepEqual([written(behind, PLAIN), written(behind, SHORT)], [1, 0]);
  // Between its own two atoms, 5 px or so of the line are seen; then 1.
  for (const [r, many] of [[1.4, 1], [1.65, 0]]) assert.equal(written([[180, 150, r, 0], [215, 150, r, 1]], { ...SHORT, text: "3.5" }), many);
  // Half an ångström seen, all about it covered.
  const walled: Spot[] = [[100, 150, 6, 0], [227, 150, 6, 1], [163, 118, 2.8, 2], [163, 182, 2.8, 2]];
  assert.deepEqual([written(walled, PLAIN), written(walled, SHORT)], [1, 0]);
  // Neither a place on the picture nor one from frame to frame is kept for it.
  const scene = sceneOf([...behind, [200, 60, 0.3, 3]]), name: Label = { anchor: 3, text: "Ser 195" }, kept = new Map<string, number>();
  assert.deepEqual(place(scene, [SHORT, name], kept), place(scene, [name]));
  assert.deepEqual([...kept.keys()], ["name 3"]);
});

test("a short number is tried no farther than a height of the text from its line", () => {
  // The first three distances are covered on every side, by a wide band of small atoms; past it there is room.
  const around: Spot[] = [];
  for (let x = 140; x <= 260; x += 6) for (let y = 114; y <= 186; y += 6) if (Math.abs(y - 150) > 5) around.push([x, y, 0.3, 2]);
  const scene = sceneOf([[193, 150, 0.1, 0], [207, 150, 0.1, 1], ...around]);
  assert.deepEqual(place(scene, [{ ...SHORT, text: "1.4" }]), []);
  assert.ok(Math.abs(middle(place(scene, [{ ...PLAIN, text: "1.40 Å" }])[0])[1] - 150) > 30);
});

test("another line counts for a short number by what is seen of it, and one not seen for nothing", () => {
  // An atom below: with nothing else there the number goes above, past a stick right over another line.
  const spots: Spot[] = [[186, 150, 0.24, 0], [206, 150, 0.24, 1], [196, 196, 4, 2], [150, 141, 0.05, 3], [242, 141, 0.05, 3]];
  const line = { a: [156, 141, 10] as Point, b: [236, 141, 10] as Point }, short: Label = { ...SHORT, text: "2.0" };
  const among = (sticks: [number, number][], lines: DrawnScene["lines"], label = short) => {
    const scene = sceneOf(spots, sticks);
    return place({ ...scene, drawn: { ...scene.drawn, lines } }, [label]);
  };
  const [free] = among([], []), [hidden] = among([[3, 4]], [line]);
  assert.ok(middle(free)[1] < 145 && middle(hidden)[1] < 145, JSON.stringify([free, hidden]));
  assert.notDeepEqual(among([], [line]), [free]); // seen, it would be read as that one's
  assert.deepEqual([hidden], among([[3, 4]], []));
  assert.notDeepEqual(among([[3, 4]], [line], { ...PLAIN, text: "2.0" }), among([[3, 4]], [], { ...PLAIN, text: "2.0" }));
});

test("without a short number among them, the labels go where they went", () => {
  const { positions, project, drawn, labels } = crowd(20, 12, 5), all = (list: Label[]) =>
    layoutLabels(list, positions, project, 1600, 900, 13, undefined, { ...drawn, kept: new Map() }).map(({ label, x, y }) => [label.text, x, y]);
  const before = all(labels);
  assert.deepEqual(all(labels.map((label) => ({ ...label, short: false }))), before);
  // Pinned: how many are placed, and their corners' x and y, each summed. What a short number needs changes none of them.
  const sum = (k: number) => Math.round(before.reduce((total, place) => total + Number(place[k]), 0));
  assert.deepEqual([before.length, sum(1), sum(2)], [16, 12422, 9466]);
  // The line of two atoms bonded is under their stick: its short number is not written.
  assert.ok(!all([...labels, { anchor: [0, 1], text: "1.5", short: true }]).some(([text]) => text === "1.5"));
});

test("with too many atoms drawn, or too many labels in view, the labels are laid out as without what is drawn", () => {
  const many = Array.from({ length: MOST_ATOMS + 1 }, (_, i): Spot => [i % W, (i * 7) % H, 0.1, i]), labels: Label[] = [{ anchor: 0, text: "A 1" }];
  const laid = ({ positions }: Made, list: Label[]) => layoutLabels(list, positions, flat, W, H, FONT);
  const scene = sceneOf(many), fewer = sceneOf(many.slice(0, 300));
  assert.deepEqual(place(scene, labels), laid(scene, labels));
  const names = Array.from({ length: MOST_LABELS + 1 }, (_, i): Label => ({ anchor: i, text: `A ${i}` }));
  assert.deepEqual(place(fewer, names), laid(fewer, names));
  assert.notDeepEqual(place(fewer, names.slice(1)), laid(fewer, names.slice(1)));
});

test("a short number is by what is seen of its line, or not written, with too many atoms or labels too", () => {
  // Away from the lines, as many atoms as make too many; or names, one more than there may be, on atoms along the bottom.
  const crowded = Array.from({ length: MOST_ATOMS + 1 }, (_, i): Spot => [i % W, 250 + i % 40, 0.1, 9]);
  const names = Array.from({ length: MOST_LABELS + 1 }, (_, i): Label => ({ anchor: 3 + i, text: "A" }));
  const half: Spot[] = [[100, 150, 0.3, 0], [300, 150, 0.3, 1], [160, 150, 5, 2]], hidden: Spot[] = [...half.slice(0, 2), [200, 150, 11, 2]];
  const few = place(sceneOf(half), [SHORT]);
  for (const [spots, others] of [[crowded, []], [crowded.slice(0, 300), names]] as [Spot[], Label[]][]) {
    const written = (own: Spot[], list: Label[]) => place(sceneOf([...own, ...spots]), [...others, ...list]);
    const shorts = (own: Spot[], list = [SHORT]) => written(own, list).filter(({ label }) => label.short);
    // As with few, half its line hidden; and none with all of it hidden, or with its two atoms' discs over it.
    assert.deepEqual(shorts(half), few);
    assert.deepEqual(shorts(hidden), []);
    assert.deepEqual(shorts([[180, 150, 1.7, 0], [195, 150, 1.7, 1], [20, 20, 0.1, 2]]), []);
    // One not written keeps no place from the others; one written does, and the others are where they went but for it.
    const name: Label = { anchor: 0, text: "Ser 195" };
    assert.deepEqual(written(hidden, [SHORT, name]), written(hidden, [name]));
    const near: Label = { anchor: 0, text: "a long name, over its line" }, both = written(half, [near, SHORT]);
    const [number] = both.filter(({ label }) => label.short);
    assert.deepEqual(number, few[0]);
    assert.ok(both.every((p) => p === number || !over(p, number)), JSON.stringify(number));
  }
  // Without what is drawn, what is seen of its line is not known.
  assert.deepEqual(layoutLabels([SHORT], sceneOf(half).positions, flat, W, H, FONT), []);
});

/** Residues of eight atoms in a ball, their atoms about 1.5 Å apart, seen from in front; the names of the first and the
 * distances between others. */
function crowd(residues: number, names: number, distances: number) {
  let seed = 7;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const reach = 2.2 * Math.cbrt(residues * 8 / 4), positions: number[] = [], radii: number[] = [], sticks: number[] = [];
  for (let r = 0; r < residues; r++) {
    const at = [0, 1, 2].map(() => (next() - 0.5) * 2 * reach);
    for (let k = 0; k < 8; k++) {
      const p = at.map((v) => v + (next() - 0.5) * 3);
      positions.push(...p);
      radii.push(...p, 0.24);
      if (k > 0) sticks.push(r * 8 + k - 1, r * 8 + k);
    }
  }
  const project = viewProjection([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -4 * reach, 1], Math.PI / 6, 1600, 900);
  const drawn = (): DrawnScene => ({ radii: Float32Array.from(radii), sticks, glass: null, kept: new Map(),
    residues: Array.from({ length: residues * 8 }, (_, i) => i >> 3), perAngstrom: (depth) => 450 / Math.tan(Math.PI / 12) / depth });
  const step = Math.floor(residues / names);
  const labels: Label[] = [...Array.from({ length: names }, (_, k) => ({ anchor: k * step * 8 + 2, text: `Ser ${k + 100}` })),
    ...Array.from({ length: distances }, (_, k) => ({ anchor: [k * 24, k * 24 + 13] as const, text: "2.90 Å" }))];
  return { positions, project, drawn: drawn(), labels };
}

/** The median time of a frame, in ms, what is drawn staying the same from one to the next, after the first 60, in which the
 * code is compiled. */
function took({ positions, project, drawn, labels }: ReturnType<typeof crowd>): number {
  const times: number[] = [];
  for (let run = -60; run < 40; run++) {
    const start = performance.now();
    layoutLabels(labels, positions, project, 1600, 900, 13, undefined, drawn);
    if (run >= 0) times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[20];
}

test("200 labels over 4,800 atoms take under 16 ms a frame, a ligand and its pocket under 2 (three times as much allowed)", (t) => {
  const many = crowd(600, 150, 50), pocket = crowd(20, 12, 5), times = [took(many), took(pocket)];
  const said = `medians ${times.map((ms) => ms.toFixed(2)).join(" and ")} ms`;
  t.diagnostic(said);
  assert.equal(many.positions.length, 4800 * 3);
  assert.ok(times[0] < 48 && times[1] < 6, said);
});
