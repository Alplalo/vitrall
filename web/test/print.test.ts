import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, otherBackground, pixelsPerMetre, type Rgb, seenBackgrounds, unmix, withPhys }
  from "../src/core/print.ts";

const bytes = (text: string) => new Uint8Array([...text].map((c) => c.charCodeAt(0)));

/** A PNG's chunks: [type, data] in order, each one's CRC checked. */
function chunks(png: Uint8Array): [string, Uint8Array][] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out: [string, Uint8Array][] = [];
  for (let at = 8; at + 12 <= png.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    assert.equal(view.getUint32(at + 8 + length), crc32(png.subarray(at + 4, at + 8 + length)), `${type}'s CRC`);
    out.push([type, png.slice(at + 8, at + 8 + length)]);
    at += 12 + length;
  }
  return out;
}

/** A PNG's bytes from chunks, their CRCs computed. */
function png(...parts: [string, number[]][]): Uint8Array {
  const out = [137, 80, 78, 71, 13, 10, 26, 10];
  for (const [type, data] of parts) {
    const body = new Uint8Array([...bytes(type), ...data]);
    const crc = crc32(body);
    const n = data.length;
    out.push(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...body, crc >>> 24, (crc >>> 16) & 255,
      (crc >>> 8) & 255, crc & 255);
  }
  return new Uint8Array(out);
}

const IHDR: [string, number[]] = ["IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]];
const IDAT: [string, number[]] = ["IDAT", [120, 1, 1, 4, 0, 251, 255, 0, 255, 255, 255, 5, 254, 2, 254]];
const IEND: [string, number[]] = ["IEND", []];

test("crc32 is PNG's and zlib's CRC-32", () => {
  assert.equal(crc32(bytes("123456789")), 0xcbf43926);
  assert.equal(crc32(bytes("IEND")), 0xae426082);
  assert.equal(crc32(new Uint8Array()), 0);
});

test("dpi as pixels per metre, rounded", () => {
  assert.equal(pixelsPerMetre(300), 11811);
  assert.equal(pixelsPerMetre(600), 23622);
  assert.equal(pixelsPerMetre(72), 2835);
});

test("withPhys puts a pHYs saying the dpi right after IHDR, replacing one there was, its CRC right", () => {
  const plain = png(IHDR, IDAT, IEND);
  const marked = withPhys(plain, 300);
  assert.equal(marked.length, plain.length + 21);
  const found = chunks(marked);
  assert.deepEqual(found.map(([type]) => type), ["IHDR", "pHYs", "IDAT", "IEND"]);
  assert.deepEqual([...found[1][1]], [0, 0, 0x2e, 0x23, 0, 0, 0x2e, 0x23, 1]); // 11811 on both axes, the metre
  assert.deepEqual(chunks(plain).map(([, d]) => [...d]), found.filter(([t]) => t !== "pHYs").map(([, d]) => [...d]));
  // Again at 600: one pHYs, the new one.
  const again = chunks(withPhys(marked, 600));
  assert.deepEqual(again.map(([type]) => type), ["IHDR", "pHYs", "IDAT", "IEND"]);
  assert.deepEqual([...again[1][1]], [0, 0, 0x5c, 0x46, 0, 0, 0x5c, 0x46, 1]);
  // The input is left as it was.
  assert.deepEqual(chunks(plain).map(([type]) => type), ["IHDR", "IDAT", "IEND"]);
  assert.throws(() => withPhys(new Uint8Array([137, 80, 78, 71]), 300), /not a PNG/);
  assert.throws(() => withPhys(png(IDAT, IHDR, IEND), 300), /not a PNG/);
});

test("the other background is black over a light one and white over a dark one", () => {
  assert.deepEqual(otherBackground([1, 1, 1]), [0, 0, 0]);
  assert.deepEqual(otherBackground([0.03, 0.035, 0.045]), [1, 1, 1]);
  assert.deepEqual(otherBackground([128 / 255, 128 / 255, 128 / 255]), [0, 0, 0]);
});

/** A pixel laid over the background: straight colour times alpha plus the background times the rest. */
const over = (rgba: ArrayLike<number>, at: number, background: number[]) =>
  [0, 1, 2].map((k) => (rgba[at + k] * rgba[at + 3] + background[k] * (255 - rgba[at + 3])) / 255);

/** A colour mixed over another at alpha, rounded as a capture's bytes are. */
const mix = (colour: number[], alpha: number, under: number[]) =>
  colour.map((c, k) => Math.round(c * alpha + under[k] * (1 - alpha)));

test("unmix: the background at alpha 0, what does not change opaque, the edges partial, giving the figure back", () => {
  for (const [look, other] of [[[1, 1, 1], [0, 0, 0]], [[0.03, 0.035, 0.045], [1, 1, 1]],
    [[128 / 255, 128 / 255, 128 / 255], [0, 0, 0]]] as [Rgb, Rgb][]) {
    const bg = look.map((c) => Math.round(c * 255));
    const ot = other.map((c) => Math.round(c * 255));
    // Pixels: the background; an opaque red; a dark ink at 40% over the background; fog: blue at 70%.
    const ink = [4, 4, 5], blue = [20, 40, 200];
    const first = [bg, [200, 30, 30], mix(ink, 0.4, bg), mix(blue, 0.7, bg)];
    const second = [ot, [200, 30, 30], mix(ink, 0.4, ot), mix(blue, 0.7, ot)];
    const a = new Uint8ClampedArray(first.flatMap((p) => [...p, 255]));
    const b = new Uint8ClampedArray(second.flatMap((p) => [...p, 255]));
    const out = unmix(a, b, look, other);
    assert.equal(out[3], 0, "the background");
    assert.deepEqual([...out.subarray(4, 8)], [200, 30, 30, 255], "opaque");
    assert.ok(Math.abs(out[11] - 102) <= 2, `the ink's alpha ${out[11]}`);
    assert.ok(Math.abs(out[15] - 178) <= 2, `the fog's alpha ${out[15]}`);
    for (let i = 0; i < 4; i++) {
      const back = over(out, i * 4, bg);
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(back[k] - a[i * 4 + k]) <= 1, `pixel ${i}: ${back} vs ${a}`);
    }
  }
});

test("unmix keeps the colour within 0..255 by raising the alpha where it must, and gives the figure back", () => {
  // A pixel that did not follow the background's change but is not the background either (smoothed differently).
  const out = unmix(new Uint8ClampedArray([0, 0, 0, 255]), new Uint8ClampedArray([255, 255, 255, 255]),
    [1, 1, 1], [0, 0, 0]);
  assert.equal(out[3], 255);
  assert.deepEqual([...out.subarray(0, 3)], [0, 0, 0]);
});

test("the backgrounds the captures have: the most common pair within one byte of the nominal ones", () => {
  const rgba = (pixels: number[][]) => new Uint8ClampedArray(pixels.flatMap((p) => [...p, 255]));
  const first = rgba([[20, 23, 25], [20, 23, 25], [20, 23, 26], [200, 30, 30]]);
  const second = rgba([[255, 255, 255], [255, 255, 255], [255, 255, 254], [200, 30, 30]]);
  assert.deepEqual(seenBackgrounds(first, second, [20, 23, 26], [255, 255, 255]), [[20, 23, 25], [255, 255, 255]]);
  // None near the nominal ones: those.
  assert.deepEqual(seenBackgrounds(rgba([[200, 30, 30]]), rgba([[200, 30, 30]]), [20, 23, 26], [255, 255, 255]),
    [[20, 23, 26], [255, 255, 255]]);
});

test("unmix over a dark background (#14171a): the background alpha 0 however the GPU rounds its blue (25 or 26), the " +
  "rest given back", () => {
    const basic: Rgb = [0.08, 0.09, 0.1]; // 20.4, 22.95, 25.5: the blue byte 25 or 26, whatever the GPU does
    const other = otherBackground(basic);
    assert.deepEqual(other, [1, 1, 1]);
    const ink = [4, 4, 5], blue = [20, 40, 200], red = [200, 30, 30];
    for (const rounded of [[20, 23, 25], [20, 23, 26], "both"] as (number[] | "both")[]) {
      // The background as captured: one rounding, or both side by side (a pixel each way); white over 254 or 255.
      const bgs: number[][] = rounded === "both" ? [[20, 23, 25], [20, 23, 26]] : [rounded, rounded];
      const whites = [[255, 255, 255], [254, 255, 255]];
      const first = [...bgs, red, mix(ink, 0.4, bgs[0]), mix(blue, 0.7, bgs[0]), mix(red, 0.15, bgs[0])];
      const second = [...whites, red, mix(ink, 0.4, whites[0]), mix(blue, 0.7, whites[0]), mix(red, 0.15, whites[0])];
      const a = new Uint8ClampedArray(first.flatMap((p) => [...p, 255]));
      const b = new Uint8ClampedArray(second.flatMap((p) => [...p, 255]));
      const out = unmix(a, b, basic, other);
      assert.equal(out[3], 0, `${rounded}: the background`);
      assert.equal(out[7], 0, `${rounded}: the background`);
      assert.deepEqual([...out.subarray(8, 12)], [...red, 255], `${rounded}: opaque`);
      assert.ok(out[15] > 0 && out[15] < 255 && out[19] > 0 && out[19] < 255 && out[23] > 0, `${rounded}: edges`);
      // Laid over the background as captured, and over the nominal one, the opaque figure comes back within 3.
      for (const under of [bgs[0], [20, 23, 26]]) {
        for (let i = 0; i < first.length; i++) {
          const back = over(out, i * 4, under);
          for (let k = 0; k < 3; k++) {
            assert.ok(Math.abs(back[k] - a[i * 4 + k]) <= 3, `${rounded}, pixel ${i} over ${under}: ${back}`);
          }
        }
      }
    }
  });
