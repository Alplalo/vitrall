// A run played without the water nobody sees. Its frames are read from two streams: the whole one, and a dry one, whose
// frames have the atoms that are no water alone (`atoms=dry`), several times lighter. Which one a frame is read from
// follows what is needed at that moment; a whole one that is there already is used all the same. A frame that came dry
// has every atom, the water's without a place (NaN): never another frame's, nor zeros, so that nothing can take them for
// real. Who shows it asks `lacks` and gets the water with `read`. No DOM or GPU here: the tests run it.
import { type Frames, FrameStream, type FrameStreamOptions } from "./frames.ts";

/** What is needed of a frame: every atom, or those that are no water. */
export type Part = "whole" | "dry";

/** A run whose atoms that are no water are more than these tenths of all is always read whole: little would be saved. */
export const MOST_DRY = 7;

/** The atoms that are no water (`water`, its category; below 0, there is none), in their order: what the server sends
 * with `atoms=dry`. Null when there are none, or they are over MOST_DRY tenths of all: the run is then read whole. */
export function dryAtoms(categories: Uint8Array, water: number): Uint32Array | null {
  let count = 0;
  for (let i = 0; i < categories.length; i++) if (categories[i] !== water) count++;
  if (count === 0 || 10 * count > MOST_DRY * categories.length) return null; // whole numbers: exact
  const atoms = new Uint32Array(count);
  for (let i = 0, n = 0; i < categories.length; i++) if (categories[i] !== water) atoms[n++] = i;
  return atoms;
}

/** What is needed of the frames: `whole` while an atom of water is drawn (its radius in `radii`, one per atom, is above 0)
 * or is in one of the masks `used` (one entry per atom: what a measure, a surface or a fit is made of); else `dry`. */
export function partNeeded(categories: Uint8Array, water: number, radii: ArrayLike<number>, used: readonly ArrayLike<number>[]): Part {
  for (let i = 0; i < categories.length; i++) {
    if (categories[i] !== water) continue;
    if (radii[i] > 0) return "whole";
    for (const mask of used) if (mask[i]) return "whole";
  }
  return "dry";
}

/** Numbers for the GPU: those of an atom without a place (NaN) at the origin. A copy, or the very array when every atom
 * has its place, or `inPlace`. */
export function atOrigin(values: Float32Array, inPlace = false): Float32Array {
  let out = values;
  for (let i = 0; i < values.length; i++) {
    if (!Number.isNaN(values[i])) continue;
    if (out === values && !inPlace) out = values.slice();
    out[i] = 0;
  }
  return out;
}

/** A FrameStream's options, `atoms` being all of them, and what the parts need. */
export interface PartsOptions extends Omit<FrameStreamOptions, "dry" | "stored"> {
  /** The atoms that are no water (dryAtoms), or null: every frame is then read whole. */
  readonly dry: Uint32Array | null;
  /** What is needed of a frame now. */
  needed(): Part;
}

/** The frames of a run, whole or without their water, with the face of a FrameStream. */
export class Parts implements Frames {
  readonly name: string;
  /** Every atom's count: a frame that came dry has them all. */
  readonly atoms: number;
  readonly frames: number;
  readonly #whole: FrameStream;
  /** The stream without water and the atoms it gives; null for a run always read whole. */
  readonly #dry: { readonly stream: FrameStream; readonly atoms: Uint32Array } | null;
  readonly #needed: () => Part;
  /** The frames given without their water. */
  readonly #lacking = new WeakSet<Float32Array>();

  constructor({ dry, needed, ...options }: PartsOptions) {
    this.name = options.name;
    this.atoms = options.atoms;
    this.frames = options.frames;
    this.#needed = needed;
    this.#whole = new FrameStream(dry ? { ...options, stored: (b) => this.#share(this.#whole, b) } : options);
    this.#dry = dry && { atoms: dry, stream: new FrameStream({ ...options, atoms: dry.length, dry: true,
      stored: (b) => this.#share(this.#dry!.stream, b) }) };
  }

  /** Block b has come to the stream `to`: the two together keep one budget, as a stream alone does. Over it, the blocks of
   * the one not asked of now go first, then the other's, each's least recently used first; b stays. */
  #share(to: FrameStream, b: number): void {
    if (!this.#dry) return;
    const whole = this.#whole, dry = this.#dry.stream, now = this.#now, other = now === dry ? whole : dry;
    for (const [stream, beside] of [[other, now], [now, other]]) {
      stream.evict(whole.budget - beside.cachedBytes, stream === to ? b : undefined);
    }
  }

  /** The stream blocks are asked of now. */
  get #now(): FrameStream {
    return this.#dry && this.#needed() === "dry" ? this.#dry.stream : this.#whole;
  }

  /** Whether frame k is there whole, on a run that may be read dry. */
  #at(k: number): boolean {
    return this.#dry !== null && this.#whole.has(k);
  }

  /** The blocks' size in the stream they are asked of now: as large as its atoms allow. */
  get blockSize(): number {
    return this.#now.blockSize;
  }

  get cachedBytes(): number {
    return this.#whole.cachedBytes + (this.#dry?.stream.cachedBytes ?? 0);
  }

  /** The positions of frame k, of every atom, the water's NaN when it came dry (`lacks`); do not modify them. Sought dry,
   * but needed whole by now, it is read on its own. */
  async frame(k: number): Promise<Float32Array> {
    const now = this.#now;
    if (this.#at(k)) return this.#whole.frame(k);
    if (!this.#dry) return now.frame(k);
    if (now === this.#whole) return this.#whole.read(k);
    const { atoms } = this.#dry, dry = await now.frame(k);
    const positions = new Float32Array(this.atoms * 3).fill(NaN);
    for (let n = 0; n < atoms.length; n++) {
      const i = 3 * atoms[n];
      positions[i] = dry[3 * n];
      positions[i + 1] = dry[3 * n + 1];
      positions[i + 2] = dry[3 * n + 2];
    }
    this.#lacking.add(positions);
    return positions;
  }

  /** Have frame k there, with its block, unless it is there whole. */
  async ready(k: number): Promise<void> {
    if (!this.#at(k)) await this.#now.ready(k);
  }

  /** As a FrameStream's, in the stream of what is needed now; what the seeks by hand asked the other for is let go. */
  async sought(k: number): Promise<void> {
    const now = this.#now;
    if (now === this.#whole) {
      this.#dry?.stream.letGo();
    } else {
      this.#whole.letGo();
      // There whole: nothing to ask for, nor a block for staying there; nor is what the seek before asked for of use.
      if (this.#at(k)) return this.#dry?.stream.letGo();
    }
    await now.sought(k);
  }

  atHand(k: number): boolean {
    return this.#at(k) || this.#now.atHand(k);
  }

  /** Frame k whole, on its own: no seek is let go, and its block is not asked for. */
  read(k: number): Promise<Float32Array> {
    return this.#whole.read(k);
  }

  /** Whether these positions, given by frame(k), are without the water's. */
  lacks(positions: Float32Array): boolean {
    return this.#lacking.has(positions);
  }

  /** Whether they are without it while it is needed: they are not to be shown. */
  wants(positions: Float32Array): boolean {
    return this.lacks(positions) && this.#needed() === "whole";
  }

  time(k: number): number | null {
    return this.#told((stream) => stream.time(k));
  }

  cell(k: number): readonly number[] | null {
    return this.#told((stream) => stream.cell(k));
  }

  /** What either stream knows of a frame: it came with it, whole or dry. The error of a frame that has not come is that of
   * a FrameStream. */
  #told<T>(ask: (stream: FrameStream) => T): T {
    if (!this.#dry) return ask(this.#whole);
    try {
      return ask(this.#dry.stream);
    } catch {
      return ask(this.#whole);
    }
  }

  prefetch(k: number): void {
    this.#now.prefetch(k);
  }

  letGo(): void {
    this.#dry?.stream.letGo();
    this.#whole.letGo();
  }

  rest(): void {
    this.#dry?.stream.rest();
    this.#whole.rest();
  }

  dispose(): void {
    this.#dry?.stream.dispose();
    this.#whole.dispose();
  }
}
