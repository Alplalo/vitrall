// Figures for print: the PNG's physical size (a pHYs chunk saying its dpi) and the transparent background (the alpha
// from two captures over two backgrounds). Pure: no DOM, no GPU, no library.

// ---- pHYs -------------------------------------------------------------------------------------------------------

/** The CRC-32 table (the polynomial 0xEDB88320, as PNG and zlib use). */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** The CRC-32 of the bytes, as a PNG chunk carries it (over its type and its data). */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Dots per inch as pixels per metre, rounded (300 dpi: 11811). */
export function pixelsPerMetre(dpi: number): number {
  return Math.round(dpi / 0.0254);
}

/** The PNG signature's eight bytes. */
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/**
 * The PNG with a pHYs chunk saying `dpi` (pixels per metre, rounded, the same on both axes; unit 1, the metre), its
 * CRC computed here: put right after IHDR, any pHYs it had left out. Throws if the bytes are not a PNG starting with
 * its IHDR.
 */
export function withPhys(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const type = (at: number) => String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
  if (png.length < 33 || SIGNATURE.some((b, i) => png[i] !== b) || type(8) !== "IHDR") throw new Error("not a PNG");
  const chunk = new Uint8Array(21);
  const out = new DataView(chunk.buffer);
  const ppm = pixelsPerMetre(dpi);
  out.setUint32(0, 9);
  chunk.set([112, 72, 89, 115], 4); // pHYs
  out.setUint32(8, ppm);
  out.setUint32(12, ppm);
  chunk[16] = 1;
  out.setUint32(17, crc32(chunk.subarray(4, 17)));
  const parts: Uint8Array[] = [];
  let at = 8;
  while (at + 12 <= png.length) {
    const end = at + 12 + view.getUint32(at);
    if (type(at) !== "pHYs") parts.push(png.subarray(at, end));
    if (type(at) === "IHDR") parts.push(chunk);
    at = end;
  }
  const bytes = new Uint8Array(8 + parts.reduce((sum, p) => sum + p.length, 0));
  bytes.set(SIGNATURE);
  let to = 8;
  for (const p of parts) {
    bytes.set(p, to);
    to += p.length;
  }
  return bytes;
}

// ---- transparent ------------------------------------------------------------------------------------------------

/** An sRGB colour, each channel 0..1. */
export type Rgb = [number, number, number];

/** The other background a transparent figure is captured over: black or white, whichever is farther from `background`. */
export function otherBackground(background: Rgb): Rgb {
  const luma = 0.2126 * background[0] + 0.7152 * background[1] + 0.0722 * background[2];
  return luma > 0.5 ? [0, 0, 0] : [1, 1, 1];
}

/** An sRGB colour (0..1) as bytes, rounded. */
const bytesOf = (colour: Rgb) => colour.map((c) => Math.round(Math.min(Math.max(c, 0), 1) * 255));

/** Whether the pixel at `i` of `image` is within one byte per channel of `colour`. */
const near = (image: ArrayLike<number>, i: number, colour: readonly number[]) =>
  Math.abs(image[i] - colour[0]) <= 1 && Math.abs(image[i + 1] - colour[1]) <= 1
  && Math.abs(image[i + 2] - colour[2]) <= 1;

/**
 * The backgrounds the two captures actually have (the GPU may round a nominal byte one way or the other, 25 or 26):
 * among the pixels where each capture is within one byte per channel of its nominal background, the most common pair
 * of colours. None such: the nominal ones.
 */
export function seenBackgrounds(over: ArrayLike<number>, under: ArrayLike<number>, background: readonly number[],
  other: readonly number[]): [number[], number[]] {
  const counts = new Map<number, number>();
  let best = -1, most = 0;
  for (let i = 0; i + 3 < over.length; i += 4) {
    if (!near(over, i, background) || !near(under, i, other)) continue;
    // Each channel's offset from the nominal byte, -1..1, as a base-3 digit: one key per pair of colours.
    let key = 0;
    for (let k = 0; k < 3; k++) key = key * 9 + (over[i + k] - background[k] + 1) * 3 + (under[i + k] - other[k] + 1);
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (n > most) {
      most = n;
      best = key;
    }
  }
  if (best < 0) return [[...background], [...other]];
  const b = [0, 0, 0], o = [0, 0, 0];
  for (let k = 2; k >= 0; k--) {
    const digit = best % 9;
    best = (best - digit) / 9;
    b[k] = background[k] + Math.floor(digit / 3) - 1;
    o[k] = other[k] + (digit % 3) - 1;
  }
  return [b, o];
}

/**
 * A transparent image (RGBA, straight alpha) from two captures of the same figure (RGBA bytes, the same size): `over`
 * over the look's background `background`, `under` over `other` (sRGB 0..1 each). A pixel where each capture is within
 * one byte per channel of its own background (the nominal one, or the one the captures actually have, seenBackgrounds:
 * whatever rounding the GPU did) is the background, alpha 0. Else its alpha is 1 minus how much of the change of
 * background it follows (1 where it does not change), raised where it must be for its colour to stay within 0..255;
 * its colour is the one that, laid over the background `over` has at that alpha, gives `over`'s pixel back (within
 * rounding).
 */
export function unmix(over: ArrayLike<number>, under: ArrayLike<number>, background: Rgb, other: Rgb):
  Uint8ClampedArray<ArrayBuffer> {
  const nominal = bytesOf(background), nominalOther = bytesOf(other);
  const [b, o] = seenBackgrounds(over, under, nominal, nominalOther);
  const d = o.map((c, k) => c - b[k]);
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const out = new Uint8ClampedArray(over.length);
  for (let i = 0; i + 3 < over.length; i += 4) {
    if ((near(over, i, nominal) && near(under, i, nominalOther)) || (near(over, i, b) && near(under, i, o))) continue;
    let follows = 0, least = 0;
    for (let k = 0; k < 3; k++) {
      follows += (under[i + k] - over[i + k]) * d[k];
      const off = over[i + k] - b[k];
      if (off > 0) least = Math.max(least, off / (255 - b[k]));
      else if (off < 0) least = Math.max(least, -off / b[k]);
    }
    const alpha = Math.max(Math.round((dd > 0 ? 1 - follows / dd : 1) * 255), Math.ceil(least * 255 - 1e-6), 0);
    const a = Math.min(alpha, 255);
    out[i + 3] = a;
    if (a === 0) continue;
    for (let k = 0; k < 3; k++) out[i + k] = Math.round(b[k] + ((over[i + k] - b[k]) * 255) / a);
  }
  return out;
}
