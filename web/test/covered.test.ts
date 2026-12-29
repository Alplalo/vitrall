// How much of a selection a picture shows and what covers it (core/covered.ts), against areas known by hand: a ball's outline
// is a disc of slope r / √(d² - r²) from the eye, a stick's a strip, a triangle's its own over its depth squared.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { type Covered, covered, type Drawn, SURFACE } from "../src/core/covered.ts";

/** A ball: its residue, its radius and where it is, z towards the eye, which is at 20. */
type Ball = [residue: number, radius: number, x: number, y: number, z: number];
type Corner = [x: number, y: number, z: number];

interface Given extends Partial<Pick<Drawn, "bonds" | "partial" | "asked" | "ribbon" | "surface" | "opacities">> {
  /** The radius of the sticks of all the atoms. */
  stick?: number;
  front?: number;
  size?: [width: number, height: number];
  /** How far the eye is, when not at 20. */
  distance?: number;
  /** How large the scene is, for the near plane: a tenth of the way to the target when not given. */
  extent?: number;
  /** The residues whose ribbon is the selection's. */
  ribbons?: number[];
}

const EYE = 20, SIZE: [number, number] = [1600, 1000];

/** What a picture shows of residue 0. */
function look(balls: readonly Ball[], { stick = 0, front, size = SIZE, distance = EYE, extent = 0.75 * distance, ribbons = [], ...given }: Given = {}): Covered | null {
  const camera = new Camera();
  Object.assign(camera, { target: [0, 0, 0], distance, extent });
  if (front !== undefined) camera.setFront(front);
  const own = new Uint8Array(10);
  for (const r of ribbons) own[r] = 1;
  return covered({ atoms: balls.flatMap(([, r, x, y, z]) => [x, y, z, r]), sticks: balls.map(() => stick), opacities: null,
    residueIndex: balls.map(([r]) => r), bonds: [], ribbon: null, surface: null, ...given },
  { atoms: balls.map(([r]) => (r === 0 ? 1 : 0)), ribbons: own }, camera, ...size);
}

function sees(balls: readonly Ball[], given: Given = {}): Covered {
  const got = look(balls, given);
  assert.ok(got);
  return got;
}

/** One triangle of a mesh, of residue `residue`, its vertices this opaque. */
const triangle = (corners: readonly Corner[], residue: number, ...opacities: number[]): NonNullable<Drawn["ribbon"]> => ({
  positions: Float32Array.from(corners.flat()), residues: new Uint32Array(3).fill(residue), indices: Uint32Array.of(0, 1, 2),
  ...(opacities.length === 0 ? {} : { opacities: Float32Array.from(opacities) }),
});

const slope = (radius: number, depth: number): number => radius / Math.sqrt(depth * depth - radius * radius);
/** Pixels of a slope, in a picture this high. */
const pixels = (s: number, height = SIZE[1]): number => s * height / 2 / Math.tan(Math.PI / 12);
const near = (got: number, wanted: number, by: number, what = ""): void =>
  assert.ok(Math.abs(got - wanted) <= by, `${what} ${got}, not ${wanted}`);
const covers = (got: Covered): number[] => got.by.map(({ what }) => what);

const BALL: Ball = [0, 2, 0, 0, 0], WIDE = slope(2, EYE);
/** The share of BALL's disc in a strip across its middle, `h` its half height as a slope. */
const strip = (h: number): number => 2 * (h * Math.sqrt(WIDE * WIDE - h * h) + WIDE * WIDE * Math.asin(h / WIDE)) / (Math.PI * WIDE * WIDE);

test("a ball alone is all seen, and as large as its disc; one behind it covers nothing", () => {
  for (const others of [[], [[1, 2, 0, 0, -6]]] as Ball[][]) {
    const got = sees([BALL, ...others]);
    assert.deepEqual([got.seen, got.out, got.by, got.through, got.opacity], [1, 0, [], 0, 1]);
    near(got.width, 2 * pixels(WIDE), 1);
    near(got.height, 2 * pixels(WIDE), 1);
  }
});

test("a sphere before another covers its disc's share of it, in a picture of any size", () => {
  const share = (slope(0.5, 10) / WIDE) ** 2; // 24.8%
  for (const size of [SIZE, [160, 100], [8000, 5000]] as [number, number][]) {
    const got = sees([BALL, [1, 0.5, 0, 0, 10]], { size });
    near(got.by[0].share, share, 0.012, `${size}`);
    near(got.seen, 1 - share, 0.012, `${size}`);
    near(got.width, 2 * pixels(WIDE, size[1]), Math.max(1, size[1] / 500), `${size}`);
    assert.deepEqual(covers(got), [1]);
  }
});

test("each point is counted once, for what is nearest the eye; the most first", () => {
  assert.deepEqual(covers(sees([BALL, [1, 0.5, 0, 0, 8], [2, 0.6, 0, 0, 10]])), [2]);
  const beside = sees([BALL, [1, 0.3, -0.5, 0, 10], [2, 0.5, 0.5, 0, 10]]);
  assert.deepEqual(covers(beside), [2, 1]);
  near(beside.seen + beside.by[0].share + beside.by[1].share, 1, 1e-9);
});

test("a stick before a ball covers a strip of it, each half its own atom's", () => {
  const ends: Ball[] = [[1, 0.3, -2.9, 0, 10], [2, 0.3, 2.9, 0, 10]], share = strip(slope(0.3, 10));
  const got = sees([BALL, ...ends], { stick: 0.3, bonds: [1, 2] });
  assert.deepEqual(covers(got).sort(), [1, 2]);
  for (const { share: half } of got.by) near(half, share / 2, 0.012);
  near(got.seen, 1 - share, 0.012);
  assert.equal(sees([BALL, ...ends], { stick: 0.3 }).seen, 1); // no bond, no stick
});

test("the selection's half of a stick is its own, and as large as it is", () => {
  const ends: Ball[] = [[0, 0.3, -2, 0, 10], [1, 0.3, 2, 0, 10]], got = sees(ends, { stick: 0.3, bonds: [0, 1] });
  assert.equal(got.seen, 1);
  near(got.width, pixels((20 + 0.3 * Math.sqrt(4 + 99.91)) / 99.91), 2);
  near(got.height, 2 * pixels(slope(0.3, 10)), 2);
});

test("a stick longer than 6 Å is drawn only when put by hand", () => {
  const far: Ball[] = [BALL, [1, 0.3, -3.5, 0, 10], [2, 0.3, 3.5, 0, 10]];
  assert.equal(sees(far, { stick: 0.3, bonds: [1, 2] }).seen, 1);
  near(sees(far, { stick: 0.3, bonds: [1, 2], asked: [2, 1] }).seen, 1 - strip(slope(0.3, 10)), 0.012);
});

test("a partial bond covers with its dashes alone", () => {
  const ends: Ball[] = [BALL, [1, 0.1, -2, 0, 10], [2, 0.1, 2, 0, 10]];
  const whole = 1 - sees(ends, { stick: 0.1, bonds: [1, 2] }).seen, dashed = 1 - sees(ends, { stick: 0.1, partial: [1, 2] }).seen;
  // Seven a half, 0.15 Å and 0.12 Å between, stretched to 2 Å: 0.55 Å of the 1.005 before the ball on each side.
  near(dashed / whole, 0.55, 0.05);
});

/** A right triangle of legs 1.2 Å, 10 Å from the eye, within the ball's disc; its share of it. */
const CORNERS: Corner[] = [[-0.6, -0.6, 10], [0.6, -0.6, 10], [-0.6, 0.6, 10]], SHARE = 0.5 * 0.12 ** 2 / (Math.PI * WIDE * WIDE);

test("a triangle before a ball covers its area: a ribbon as its residue, a surface as one, whichever way it is turned", () => {
  for (const corners of [CORNERS, [...CORNERS].reverse()]) {
    for (const [given, what] of [[{ ribbon: triangle(corners, 3) }, 3], [{ surface: triangle(corners, 0) }, SURFACE]] as const) {
      const got = sees([BALL], given);
      assert.deepEqual(covers(got), [what]);
      near(got.by[0].share, SHARE, 0.012);
      near(got.seen, 1 - SHARE, 0.012);
    }
  }
});

test("a ribbon of the selection is seen without any atom", () => {
  const got = sees([[0, 0, 0, 0, 0]], { ribbon: triangle(CORNERS, 0), ribbons: [0] });
  assert.equal(got.seen, 1);
  near(got.width, pixels(0.12), 2);
  near(got.height, pixels(0.12), 2);
  assert.equal(look([[0, 0, 0, 0, 0]], { ribbon: triangle(CORNERS, 0) }), null); // drawn, and another's
});

test("what is translucent covers nothing: what is seen through it is said, with the most opaque; the selection's own too", () => {
  const share = (slope(0.5, 10) / WIDE) ** 2;
  const got = sees([BALL, [1, 0.5, 0, 0, 10], [2, 0.3, 0, 0, 12]], { opacities: [1, 0.3, 0.2] });
  assert.deepEqual([got.seen, got.by, got.glass, got.opacity], [1, [], 0.3, 1]);
  near(got.through, share, 0.012);
  assert.equal(sees([BALL, [1, 0.5, 0, 0, -9]], { opacities: [1, 0.3] }).through, 0); // behind it
  const surface = sees([BALL], { surface: triangle(CORNERS, 1, 0.5, 0.5, 0.5) });
  near(surface.through, SHARE, 0.012);
  near(surface.glass, 0.5, 1e-6);
  assert.equal(sees([BALL], { opacities: [0.25] }).opacity, 0.25);
});

test("between residues of other opacities a ribbon's triangle is as opaque as its first vertex, a surface's runs across it", () => {
  const opaque = sees([BALL], { ribbon: triangle(CORNERS, 3, 1, 0.3, 0.3) });
  assert.deepEqual([covers(opaque), opaque.through], [[3], 0]);
  near(opaque.seen, 1 - SHARE, 0.012);
  const clear = sees([BALL], { ribbon: triangle(CORNERS, 3, 0.3, 1, 1) });
  assert.deepEqual([clear.seen, clear.by], [1, []]);
  near(clear.through, SHARE, 0.012);
  near(clear.glass, 0.3, 1e-6);
  const surface = sees([BALL], { surface: triangle(CORNERS, 3, 1, 0.3, 0.3) });
  assert.deepEqual([surface.seen, surface.by], [1, []]);
  assert.ok(surface.glass > 0.9 && surface.glass < 1, `${surface.glass}`); // by the first vertex
});

test("of atoms far apart each counts by its area, however little of the picture they are", () => {
  // Two alike, one behind a ball: half of it is seen. The last are 0.4 px wide, 1000 px apart.
  for (const [far, size] of [[1, [1600, 900]], [1, [3840, 2160]], [10, [1600, 900]]] as [number, [number, number]][]) {
    const distance = 200 * far, before = 1 - 5 / distance;
    const pair: Ball[] = [[0, 0.24, -60 * far, -5 * far, 0], [0, 0.24, 60 * far, 5 * far, 0]];
    const got = sees([...pair, [1, 1.7, -60 * far * before, -5 * far * before, 5]], { distance, size });
    assert.deepEqual(covers(got), [1]);
    near(got.seen, 0.5, 0.01, `${far}, ${size}`);
    near(got.width, (120 * far + 0.48) / distance * pixels(1, size[1]), 2, `${far}, ${size}`);
  }
  // A ball and an ion far from it: its share is its area's.
  const got = sees([[0, 1.7, -50, 0, 0], [0, 0.5, 50, 0, 0], [1, 1.5, 48.75, 0, 5]], { distance: 200 });
  near(1 - got.seen, 0.25 / (0.25 + 1.7 ** 2), 0.01);
});

test("the plane through a sphere: what is left of it is the disc cut, of radius √(r² - h²) at the plane", () => {
  const got = sees([BALL], { front: -1 });
  assert.equal(got.seen, 1);
  near(got.width, 2 * pixels(Math.sqrt(3) / 21), 2);
  near(got.height, 2 * pixels(Math.sqrt(3) / 21), 2);
  // One that covers, cut open, covers by its cut face; before the plane, by nothing.
  const cut = sees([BALL, [1, 0.5, 0, 0, 10]], { front: 9.6 });
  near(1 - cut.seen, (0.3 / 10.4 / WIDE) ** 2, 0.012);
  assert.deepEqual(covers(cut), [1]);
  assert.equal(sees([BALL, [1, 0.5, 0, 0, 10]], { front: 9 }).seen, 1);
});

/** The selection's balls alone, counted by hand: the picture's plane point by point, `step` pixels apart, as far as `reach` from
 * its middle; what is there is of a ball whose back is beyond the plane. */
function counted(balls: readonly Ball[], front: number, reach: number, step: number, [width, height] = SIZE) {
  const near = EYE - front, lens = pixels(1, height);
  let all = 0, within = 0, left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (let py = -reach + step / 2; py < reach; py += step) {
    for (let px = -reach + step / 2; px < reach; px += step) {
      const u = px / lens, v = -py / lens, a = u * u + v * v + 1;
      const there = balls.some(([, r, x, y, z]) => {
        const w = EYE - z, b = u * x + v * y + w, h = b * b - a * (x * x + y * y + w * w - r * r);
        return h >= 0 && (b + Math.sqrt(h)) / a > near;
      });
      if (!there) continue;
      all++;
      if (Math.abs(px) < width / 2 && Math.abs(py) < height / 2) within++;
      left = Math.min(left, px);
      right = Math.max(right, px);
      top = Math.min(top, py);
      bottom = Math.max(bottom, py);
    }
  }
  return { share: within / all, width: right - left + step, height: bottom - top + step };
}

test("what the plane takes away whole lays no point: the rest is measured as without it, however near the eye that is", () => {
  // Two at the picture's sides, one the plane cuts, one behind them; then three all before it, 12 Å from the eye.
  const left: Ball[] = [[0, 1.5, 8.5, 0, 0], [0, 1, -8.6, 3, -2], [0, 1.2, 2, 1, 8.5], [0, 0.4, 0, -4.9, 1]];
  const before: Ball[] = [[0, 0.9, 0.3, 0.2, 19], [0, 2, -1, 1, 14], [0, 1.5, 1.4, 0, 19.5]];
  const hand = counted(left, 8, 1100, 2), got = sees([...left, ...before], { front: 8 });
  assert.ok(hand.share > 0.3 && hand.share < 0.9, `${hand.share}`);
  near(got.seen, hand.share, 0.01);
  near(got.out, 1 - hand.share, 0.01);
  near(got.width, hand.width, 6);
  near(got.height, hand.height, 6);
  assert.deepEqual(got, sees(left, { front: 8 }));
  // Without the plane, one all of whose front is before the near plane, 2 Å from the eye, is not drawn, nor one centred there.
  const around: Ball[] = [[0, 1.7, 0.2, 0, 17.5], [0, 1.2, 0.3, 0, 18.5]];
  assert.deepEqual(sees([...left, ...around]), sees(left));
  // Of a stick whose other half alone is past the plane, nothing.
  assert.equal(look([[0, 0.3, 0, 0, 11], [1, 0.3, 0, 3, 7]], { stick: 0.3, bonds: [0, 1], front: 8 }), null);
});

test("no small piece is left out: two far apart are as large as from one to the other, one by a large one too", () => {
  const two: Ball[] = [[0, 0.05, -50, -5, 0], [0, 0.05, 50, 5, 0]], wide = 100.1 / 200, high = 10.1 / 200;
  for (const [balls, front] of [[two, undefined], [[...two, [0, 1, 0, 0, 198]], 10]] as [Ball[], number | undefined][]) {
    const got = sees(balls, { distance: 200, front });
    assert.equal(got.seen, 1);
    near(got.width, pixels(wide), 1);
    near(got.height, pixels(high), 1);
  }
  // One of them behind another's ball: half of it all is covered.
  near(sees([...two, [1, 1, 49.5, 4.95, 2]], { distance: 200 }).seen, 0.5, 0.01);
  // Less than a thousandth of the other's width.
  const got = sees([[0, 3, -3, 0, 0], [0, 0.002, 45, 0, 0]], { distance: 200 });
  near(got.width, pixels((45 + 6) / 200), 2);
  near(got.height, 2 * pixels(slope(3, 200)), 2);
});

/** The haems of 4HHB (or their irons) about a target, those of the elements in `radii`. */
function haems([x, y, z]: Corner, radii: Record<string, number>): Ball[] {
  const text = readFileSync(new URL("../../tests/data/pdb/4HHB.pdb", import.meta.url), "utf8");
  return text.split("\n").filter((line) => line.startsWith("HETATM") && line.slice(17, 20) === "HEM" && radii[line.slice(76, 78).trim()])
    .map((line) => [0, radii[line.slice(76, 78).trim()], Number(line.slice(30, 38)) - x, Number(line.slice(38, 46)) - y, Number(line.slice(46, 54)) - z]);
}

test("the four haems of 4HHB cut by a near plane, two of them before it; their irons alone", () => {
  // Counted pixel by pixel apart from this code: 143420 of 296757 in the picture, 1447 × 1082.
  const size: [number, number] = [1600, 900], balls = haems([18.362, 18.488, 23.755], { C: 1.7, N: 1.55, O: 1.52, FE: 2 });
  assert.equal(balls.length, 4 * 43);
  const got = sees(balls, { size, distance: 40, front: 8 });
  near(got.seen, 0.483, 0.01);
  near(got.out, 0.517, 0.01);
  near(got.width, 1447, 8);
  near(got.height, 1082, 8);
  const irons = sees(haems([8, 11, 24], { FE: 0.24 }), { size, distance: 34.1, front: 8 });
  assert.equal(irons.seen, 1);
  near(irons.width, 1010, 10);
  near(irons.height, 700, 10);
});

/** The area of a ball's outline in a picture this high, in square pixels: the cone about it cut across the eye's axis. */
function outline([, r, x, y, z]: Ball, distance: number, height: number): number {
  const w = distance - z;
  return Math.PI * r * r * Math.sqrt(x * x + y * y + w * w - r * r) / (w * w - r * r) ** 1.5 * pixels(1, height) ** 2;
}

test("what is small within the picture is found, whatever is large beyond its sides, and counts by its area", () => {
  // The irons of 4HHB, one of them 0.7 Å from the eye: two are in the picture, 24 px wide each.
  const irons = haems([8, 11, 24], { FE: 0.24 }), specks: Ball[] = [[0, 0.21, -60, -20, 0], [0, 0.21, 50, 30, 0]];
  // One far larger than the picture beside two of 4 px; one whose box alone, and not its disc, comes into a corner of it.
  const wide: Ball = [0, 79, 250, 0, 100], corner: Ball = [0, 141, 235, 190, 0];
  const cases: [balls: Ball[], inside: Ball[], distance: number, size: [number, number]][] = [
    [irons, [irons[0], irons[3]], 34.2, [1600, 900]], [irons, [irons[0], irons[3]], 34.2, [3200, 1800]],
    [[...specks, wide], specks, 200, SIZE], [[specks[0], corner], [specks[0]], 200, SIZE]];
  for (const [balls, inside, distance, size] of cases) {
    const area = (some: readonly Ball[]) => some.reduce((sum, ball) => sum + outline(ball, distance, size[1]), 0);
    for (const front of [undefined, distance - 0.4]) {
      const got = sees(balls, { distance, size, front, extent: distance }), share = area(inside) / area(balls);
      near(got.seen / share, 1, 0.05, `${balls.length} at ${distance}, ${size}`);
      near(got.seen + got.out, 1, 1e-9);
      assert.ok(got.out < 1 && got.width > size[0] / 2, `${got.out}, ${got.width}`);
    }
  }
  // Another's ball before one of the two, and a translucent one before the other.
  const before: Ball[] = [[1, 1, -57, -19, 10], [2, 1, 47.5, 28.5, 10]];
  const got = sees([...specks, wide, ...before], { distance: 200, extent: 200, opacities: [1, 1, 1, 1, 0.3] });
  assert.deepEqual([covers(got), got.glass], [[1], 0.3]);
  near(got.by[0].share / got.seen, 1, 0.05);
  near(got.through, got.seen, 1e-12);
  // Nothing of it there but a box: out of the picture.
  assert.equal(sees([corner], { distance: 200, extent: 200 }).out, 1);
  // The most opaque of the selection is so, however small.
  assert.equal(sees([...specks, wide], { distance: 200, extent: 200, opacities: [1, 0.3, 0.3] }).opacity, 1);
});

test("thousands of specks, most of them beyond the picture's sides, count each by its area", () => {
  let seed = 1;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  const wide = 200 * Math.tan(Math.PI / 12), off = [1000, 1000, 600, 600, 300, 300].map((side) => {
    const specks = Array.from({ length: 5000 }, (): Ball => [0, 0.1, (random() - 0.5) * side, (random() - 0.5) * side, 0]);
    const inside = specks.filter(([, , x, y]) => Math.abs(x) < 1.6 * wide && Math.abs(y) < wide);
    const area = (some: readonly Ball[]) => some.reduce((sum, ball) => sum + outline(ball, 200, SIZE[1]), 0);
    return Math.abs(sees(specks, { distance: 200 }).seen - area(inside) / area(specks));
  });
  assert.ok(Math.max(...off) < 0.005, `${off}`);
});

test("the plane past a stick takes it away, through it leaves it cut open; past all the selection, nothing is left", () => {
  const ends: Ball[] = [BALL, [1, 0.3, -2.9, 0, 10], [2, 0.3, 2.9, 0, 10]], sticks = { stick: 0.3, bonds: [1, 2] };
  assert.equal(sees(ends, { ...sticks, front: 9 }).seen, 1);
  near(1 - sees(ends, { ...sticks, front: 10 }).seen, strip(0.03), 0.012);
  assert.equal(look([BALL], { front: -3 }), null);
  assert.equal(sees([BALL], { ribbon: triangle(CORNERS, 3), front: 9 }).seen, 1);
});

test("what is beyond the picture's sides is out, whatever is before it", () => {
  const edge = 200 * Math.tan(Math.PI / 12) / 500, at = edge * EYE, size: [number, number] = [400, 1000];
  const half = sees([[0, 2, at, 0, 0]], { size });
  near(half.out, 0.5, 0.012);
  near(half.seen + half.out, 1, 1e-9);
  near(half.width, 2 * pixels(WIDE), 4); // the size of it all
  const covered = sees([[0, 2, at, 0, 0], [1, 4, at / 2, 0, 10]], { size });
  assert.equal(covered.seen, 0);
  near(covered.out, 0.5, 0.012);
  assert.equal(sees([[0, 2, 12, 0, 0]], { size }).out, 1);
});

test("a ligand in 500,000 atoms with their sticks takes less than 0.5 s", () => {
  const side = 55, waters = side ** 3, own = 43, n = own + 3 * waters; // 499,168 atoms
  const atoms = new Float32Array(4 * n), residueIndex = new Uint32Array(n), bonds = new Uint32Array(4 * waters);
  for (let i = 0; i < own; i++) atoms.set([(i % 7) * 1.4 - 4, Math.floor(i / 7) * 1.4 - 4, 0, 0.4], i * 4);
  for (let w = 0; w < waters; w++) {
    const x = 3.1 * (w % side) - 85, y = 3.1 * (Math.floor(w / side) % side) - 85, z = 3.1 * Math.floor(w / side / side) - 85;
    const first = own + 3 * w;
    for (let k = 0; k < 3; k++) {
      atoms.set([x + (k === 1 ? 0.96 : 0), y + (k === 2 ? 0.96 : 0), z, 0.4], (first + k) * 4);
      residueIndex[first + k] = 1 + w;
    }
    bonds.set([first, first + 1, first, first + 2], w * 4);
  }
  const mask = Uint8Array.from({ length: n }, (_, i) => (i < own ? 1 : 0)), camera = new Camera();
  Object.assign(camera, { target: [0, 0, 0], distance: 300, extent: 150 });
  const drawn: Drawn = { atoms, sticks: new Float32Array(n).fill(0.15), opacities: null, residueIndex, bonds, ribbon: null, surface: null };
  const took = [1, 2, 3].map(() => {
    const from = performance.now(), got = covered(drawn, { atoms: mask, ribbons: [] }, camera, 1600, 900);
    assert.ok(got && got.by.length > 0);
    return performance.now() - from;
  });
  assert.ok(Math.min(...took) < 500, `${took.map(Math.round).join(", ")} ms`);
});
