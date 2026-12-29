// The frames of a trajectory, streamed from the server in blocks and cached, those sought by hand
// each on its own first; and the rule that a seek overtaken by a newer one is never shown. No DOM
// or GPU here: the tests run it.

/** Bytes of positions one block aims at: B frames of natom * 12 bytes each. */
export const BLOCK_BYTES = 32 * 1024 * 1024;
/** Bytes of positions up to which a whole block is asked for at once, also for a frame sought by hand. */
export const SMALL_BLOCK = 1024 * 1024;
/** How long (ms) the seeks by hand stay in one block before the whole of it is asked for. */
export const STAY_MS = 150;
/** The most frames the server hands out per request. */
export const MAX_BLOCK_FRAMES = 64;
/** Bytes of positions the cache keeps by default. */
export const CACHE_BYTES = 512 * 1024 * 1024;
/** How many of the frames read on their own (`read`) are kept. */
export const READS_KEPT = 4;

/** Frames per block for a system of natom atoms: B = max(1, min(64, floor(32 MiB / (natom * 12)))). */
export function blockSize(natom: number): number {
  return Math.max(1, Math.min(MAX_BLOCK_FRAMES, Math.floor(BLOCK_BYTES / (natom * 12))));
}

/** The positions of frame k as they are; an Error when an atom has none (a coordinate NaN or infinite), as a run that blew
 * up writes them. Run for every frame drawn: one pass over the numbers, the atoms counted only when one is wrong. */
export function placed(k: number, positions: Float32Array): Float32Array {
  for (let i = 0; i < positions.length; i++) if (!Number.isFinite(positions[i])) throw blownUp(k, positions);
  return positions;
}

/** Why `placed` refuses frame k. */
function blownUp(k: number, positions: Float32Array): Error {
  let lost = 0;
  for (let i = 0; i < positions.length; i += 3) {
    if (!Number.isFinite(positions[i]) || !Number.isFinite(positions[i + 1]) || !Number.isFinite(positions[i + 2])) lost++;
  }
  return new Error(`frame ${k + 1}: no position for ${lost} of its ${positions.length / 3} atoms: the run blew up`);
}

/** What the stream needs of fetch; the browser's by default, a fake one in the tests. */
export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export interface FrameStreamOptions {
  name: string;
  /** How many atoms a frame gives. */
  atoms: number;
  /** Whether they are those that are no water, asked for with `atoms=dry` (core/parts.ts); else every atom. */
  dry?: boolean;
  frames: number;
  /** Frame 0's time (ps), as the scene's header has it: null, or not given, for a file without times. */
  time?: number | null;
  /** Frame 0's cell, a, b, c (Å), alpha, beta, gamma (degrees), as the scene's header has it (its box): null, or not
   * given, for a file without a cell. */
  cell?: readonly number[] | null;
  fetch?: FetchLike;
  /** Bytes of positions to cache (CACHE_BYTES unless a test asks for less). */
  budget?: number;
  /** Called once block b is cached, to let blocks go (`evict`) in the stream's place: of the two that share a budget
   * (core/parts.ts). Not given, the stream keeps to its own. */
  stored?: (b: number) => void;
}

/** The number a header's text says, NaN when it says none. */
const numberIn = (text: string): number => text.trim() === "" ? NaN : Number(text); // Number("") is 0

/** The times (ps) in an answer's X-Vitrall-Times, `expected` finite numbers; else why it is refused. */
function readTimes(header: string | null, expected: number): Float64Array | string {
  if (header === null) return `the server sent no times, expected ${expected}`;
  const texts = header.split(",");
  if (texts.length !== expected) return `the server sent ${texts.length} times, expected ${expected}`;
  const times = Float64Array.from(texts, numberIn);
  const bad = times.findIndex((time) => !Number.isFinite(time));
  return bad < 0 ? times : `the server sent '${texts[bad]}' for a time`;
}

/** The numbers of a cell: a, b, c, alpha, beta, gamma. */
const CELL = 6;

/** The cells in an answer's X-Vitrall-Cells, six numbers for each of `expected` frames, one after another; else why it
 * is refused. What is no finite number is kept as such (NaN, an infinity): that frame has no cell to draw. */
function readCells(header: string | null, expected: number): Float64Array | string {
  if (header === null) return `the server sent no cells, expected ${expected}`;
  const texts = header.split(",");
  if (texts.length !== expected * CELL) {
    return `the server sent ${texts.length} numbers for the cells, expected ${expected * CELL}`;
  }
  return Float64Array.from(texts, numberIn);
}

/** What an answer brings of the frames asked for: null times or cells for a file without them. */
interface Answer {
  readonly positions: Float32Array;
  readonly times: Float64Array | null;
  readonly cells: Float64Array | null;
}

/** A block on its way. */
interface ComingBlock {
  readonly block: Promise<Float32Array>;
  readonly abort: AbortController;
  /** Whether anyone but the seeks by hand staying in it asked for it: then it always comes whole. */
  wanted: boolean;
}

/** A frame on its way on its own. */
interface ComingFrame {
  readonly k: number;
  readonly abort: AbortController;
  /** Settled once the frame is there, on its own or with its block, or let go; rejected when neither brings it. */
  there: Promise<void>;
  /** Settle `there`: the frame is let go, or came with its block. */
  readonly end: () => void;
}

/** The block the seeks by hand are in. */
interface Stay {
  readonly b: number;
  /** The frame sought last. */
  k: number;
  readonly timer: ReturnType<typeof setTimeout>;
  /** Whether they have been in it for STAY_MS. */
  long: boolean;
}

/** What the view reads a trajectory's frames from: a FrameStream, or the two of a run that may be played without its water
 * (core/parts.ts's Parts). */
export type Frames = Pick<FrameStream, "name" | "atoms" | "frames" | "blockSize" | "cachedBytes" | "frame" | "ready"
  | "sought" | "atHand" | "read" | "time" | "cell" | "prefetch" | "letGo" | "rest" | "dispose" | "lacks" | "wants">;

/**
 * The positions of one trajectory, frame by frame, and the times and the cells that come with them. They are fetched in
 * whole blocks aligned to the block size; but a frame sought by hand (`sought`) is asked for on its own, one at a time,
 * and its block only once the seeks stay in it.
 */
export class FrameStream {
  readonly name: string;
  readonly atoms: number;
  readonly frames: number;
  readonly blockSize: number;
  readonly budget: number;
  private fetch: FetchLike;
  /** Blocks by index, least recently used first. */
  private cache = new Map<number, Float32Array>();
  private inFlight = new Map<number, ComingBlock>();
  /** Frame 0's time and cell, there from the start; null for a file without them. */
  private readonly firstTime: number | null;
  private readonly firstCell: readonly number[] | null;
  /** The times and the cells of the blocks that have come, by block, kept when the cache lets the block go. */
  private times = new Map<number, Float64Array>();
  private cells = new Map<number, Float64Array>();
  /** Those of the frames that came on their own, by frame, kept too. */
  private loneTimes = new Map<number, number>();
  private loneCells = new Map<number, Float64Array>();
  /** The frame on its way on its own, and the last one that came so. */
  private alone: ComingFrame | null = null;
  private lone: { readonly k: number; readonly positions: Float32Array } | null = null;
  /** The frames being read on their own (`read`), what aborts them, and the last ones read so, the latest last. */
  private reading = new Map<number, Promise<Float32Array>>();
  private closing = new AbortController();
  private kept = new Map<number, Float32Array>();
  private readonly dry: boolean;
  private readonly stored: (b: number) => void;
  private stay: Stay | null = null;
  private bytes = 0;
  private disposed = false;

  constructor(options: FrameStreamOptions) {
    this.name = options.name;
    this.atoms = options.atoms;
    this.dry = options.dry ?? false;
    this.frames = options.frames;
    this.blockSize = blockSize(options.atoms);
    this.budget = options.budget ?? CACHE_BYTES;
    this.stored = options.stored ?? ((b) => this.evict(this.budget, b));
    this.firstTime = options.time ?? null;
    this.firstCell = options.cell ?? null;
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
  }

  /** Bytes of positions held in the cache. */
  get cachedBytes(): number {
    return this.bytes;
  }

  /** The blocks in the cache, least recently used first. */
  get cachedBlocks(): number[] {
    return [...this.cache.keys()];
  }

  /** The positions of frame k (natom * 3 floats, x y z per atom); do not modify them. Rejects when an atom has none
   * (`placed`), as read(k) does. */
  async frame(k: number): Promise<Float32Array> {
    const b = this.blockOf(k);
    const alone = this.lone?.k === k ? this.lone.positions : this.kept.get(k);
    if (alone && !this.cache.has(b)) return placed(k, alone);
    const block = await this.load(b);
    const per = this.atoms * 3;
    const offset = (k - b * this.blockSize) * per;
    return placed(k, block.subarray(offset, offset + per));
  }

  /** Load the block holding frame k into the cache, keeping nothing of it: frame(k) takes the frame from there. */
  async ready(k: number): Promise<void> {
    await this.load(this.blockOf(k));
  }

  /**
   * As ready(k), for a frame sought by hand: one not at hand is asked for on its own, and this ends once it is there,
   * or its block, if that comes first. What another seek asked for on its own is let go, which ends that seek without
   * an error; the block follows once the seeks stay in it (askStay).
   */
  async sought(k: number): Promise<void> {
    const b = this.blockOf(k);
    if (this.disposed || this.blocksAtHand) return this.ready(k);
    if (this.alone?.k !== k) this.leaveAlone();
    this.stayIn(b, k);
    if (this.atHand(k)) return this.ready(k);
    const kept = this.kept.get(k);
    if (kept && this.lone?.k !== k) this.lone = { k, positions: kept };
    if (this.lone?.k === k) this.askStay(); // it is there already
    else await (this.alone?.there ?? this.askAlone(k));
  }

  /** Whether frame k is there now, with its block or on its own. */
  has(k: number): boolean {
    return this.cache.has(this.blockOf(k)) || this.lone?.k === k || this.kept.has(k);
  }

  /** Frame k on its own, as frame(k) gives it, whatever is sought: no seek is let go, and its block is not asked for. */
  async read(k: number): Promise<Float32Array> {
    if (this.has(k)) return this.frame(k);
    const coming = this.reading.get(k);
    if (coming) return coming;
    const asked = this.readAlone(k);
    this.reading.set(k, asked);
    try {
      return await asked;
    } finally {
      if (this.reading.get(k) === asked) this.reading.delete(k); // not one asked for since a rest
    }
  }

  private async readAlone(k: number): Promise<Float32Array> {
    const { signal } = this.closing, answer = await this.request(k, 1, signal);
    this.note(k, answer);
    if (!signal.aborted) this.kept.set(k, answer.positions);
    if (this.kept.size > READS_KEPT) this.kept.delete(this.kept.keys().next().value!); // the first read of them
    return placed(k, answer.positions);
  }

  /** Keep the time and the cell of a frame that came on its own. */
  private note(k: number, { times, cells }: Answer): void {
    if (times) this.loneTimes.set(k, times[0]);
    if (cells) this.loneCells.set(k, cells);
  }

  /** Whether the positions of a frame it gave are without the water's: never here (core/parts.ts). */
  lacks(_positions: Float32Array): boolean {
    return false;
  }

  /** Whether they are without it while it is needed: never here. */
  wants(_positions: Float32Array): boolean {
    return false;
  }

  /** Whether a frame sought by hand comes with its block, not on its own: the block is in the cache, or any block is
   * small or a single frame. */
  atHand(k: number): boolean {
    return this.blocksAtHand || this.cache.has(Math.floor(k / this.blockSize));
  }

  /** Whether a whole block is as good as one frame. */
  private get blocksAtHand(): boolean {
    return this.blockSize === 1 || this.blockSize * this.atoms * 12 <= SMALL_BLOCK;
  }

  /**
   * Frame k's time (ps), null for a file without times. Frame 0's is there from the start, any other's once it or its
   * block has come, for good; before that it throws: a time is never guessed.
   */
  time(k: number): number | null {
    const b = this.blockOf(k); // throws when k is not one of the frames
    if (this.firstTime === null || k === 0) return this.firstTime;
    const time = this.times.get(b)?.[k - b * this.blockSize] ?? this.loneTimes.get(k);
    if (time === undefined) throw new Error(`trajectory ${this.name}: the time of frame ${k} has not come`);
    return time;
  }

  /**
   * Frame k's cell, a, b, c (Å), alpha, beta, gamma (degrees), as the file has it (a value may be no finite number);
   * null for a file without one. It is there when its time is, and before that it throws: never another frame's.
   */
  cell(k: number): readonly number[] | null {
    const b = this.blockOf(k);
    if (this.firstCell === null || k === 0) return this.firstCell;
    const at = (k - b * this.blockSize) * CELL;
    const cell = this.cells.get(b)?.subarray(at, at + CELL) ?? this.loneCells.get(k);
    if (!cell) throw new Error(`trajectory ${this.name}: the cell of frame ${k} has not come`);
    return Array.from(cell);
  }

  /** The block holding frame k, which must be one of the trajectory's frames. */
  private blockOf(k: number): number {
    if (!Number.isInteger(k) || k < 0 || k >= this.frames) {
      throw new Error(`trajectory ${this.name}: frame ${k} is not in 0..${this.frames - 1}`);
    }
    return Math.floor(k / this.blockSize);
  }

  /** Start loading the block holding frame k, if it is not cached; one on its way for a seek by hand comes whole now. */
  prefetch(k: number): void {
    if (this.disposed || !Number.isInteger(k) || k < 0 || k >= this.frames) return;
    const b = Math.floor(k / this.blockSize);
    if (!this.cache.has(b)) this.load(b).catch(() => undefined);
  }

  /** The seeks by hand are over, overtaken by what is none (Play, another trajectory): the frame on its way on its own is
   * let go, and the block they stayed in left. A block anyone else wants by now still comes: Play asks for its own first. */
  letGo(): void {
    this.leaveAlone();
    this.leaveStay();
  }

  /** Abort what is on its way and let every frame held go; the times and the cells stay. What is sought afterwards is
   * read again. */
  rest(): void {
    this.letGo();
    for (const { abort } of this.inFlight.values()) abort.abort();
    this.closing.abort();
    this.closing = new AbortController();
    this.reading.clear();
    this.kept.clear();
    this.inFlight.clear();
    this.cache.clear();
    this.lone = null;
    this.bytes = 0;
  }

  /** Rest, for good: the stream serves nothing afterwards. */
  dispose(): void {
    this.disposed = true;
    this.rest();
  }

  /** Ask for frame k on its own; the promise is the ComingFrame's `there`. */
  private askAlone(k: number): Promise<void> {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const alone: ComingFrame = { k, abort: new AbortController(), there: ended, end };
    this.alone = alone;
    alone.there = Promise.race([ended, this.bringAlone(alone)]);
    return alone.there;
  }

  /** Keep the frame once it comes, unless it was let go meanwhile. If its request fails, its block may still bring it,
   * when that is on its way. */
  private async bringAlone(alone: ComingFrame): Promise<void> {
    const { k } = alone;
    try {
      const answer = await this.request(k, 1, alone.abort.signal);
      if (this.alone !== alone) return;
      this.lone = { k, positions: answer.positions };
      this.note(k, answer);
    } catch (e) {
      await this.inFlight.get(this.blockOf(k))?.block.catch(() => undefined);
      if (this.alone !== alone) return; // let go, or there with its block
      this.alone = null;
      throw e;
    }
    this.alone = null;
    this.askStay();
  }

  /** Let the frame on its way on its own go: its request is aborted, and who waits for it goes on, without an error. */
  private leaveAlone(): void {
    const alone = this.alone;
    if (!alone) return;
    this.alone = null;
    alone.abort.abort();
    alone.end();
  }

  /** The seeks by hand are in block b, now at its frame k: the time they stay counts from the first of them there. */
  private stayIn(b: number, k: number): void {
    if (this.stay?.b === b) {
      this.stay.k = k;
      return;
    }
    this.leaveStay();
    const timer = setTimeout(() => {
      stay.long = true;
      this.askStay();
    }, STAY_MS);
    const stay: Stay = { b, k, timer, long: false };
    this.stay = stay;
  }

  /** Ask for the whole block the seeks by hand are in, once they have stayed and the frame sought last is there, which
   * the block would only delay. Its failure is no one's: the frames of it still come on their own. */
  private askStay(): void {
    const { stay } = this;
    if (!stay?.long || this.lone?.k !== stay.k || this.cache.has(stay.b)) return;
    this.load(stay.b, false).catch(() => undefined);
  }

  /** The seeks by hand leave their block: its request is aborted, unless anyone else wants it. */
  private leaveStay(): void {
    const { stay } = this;
    if (!stay) return;
    clearTimeout(stay.timer);
    this.stay = null;
    const coming = this.inFlight.get(stay.b);
    if (!coming || coming.wanted) return;
    this.inFlight.delete(stay.b); // who asks for it from now on gets a request of its own
    coming.abort.abort();
  }

  /** Block b, from the cache (now the most recently used) or from one shared request; `wanted` but for the seeks by
   * hand staying in it, which may let it go. */
  private load(b: number, wanted = true): Promise<Float32Array> {
    const cached = this.cache.get(b);
    if (cached) {
      this.cache.delete(b);
      this.cache.set(b, cached);
      return Promise.resolve(cached);
    }
    const coming = this.inFlight.get(b);
    if (coming) {
      coming.wanted ||= wanted;
      return coming.block;
    }
    const abort = new AbortController();
    const asked: ComingBlock = { block: this.bringBlock(b, abort.signal), abort, wanted };
    this.inFlight.set(b, asked);
    const settle = () => {
      if (this.inFlight.get(b) === asked) this.inFlight.delete(b);
    };
    asked.block.then(settle, settle);
    return asked.block;
  }

  private async bringBlock(b: number, signal: AbortSignal): Promise<Float32Array> {
    const { positions, times, cells } = await this.request(b * this.blockSize, this.blockSize, signal);
    if (times) this.times.set(b, times);
    if (cells) this.cells.set(b, cells);
    if (signal.aborted) return positions; // let go as it came: nothing of it is held
    this.store(b, positions);
    if (this.alone && this.blockOf(this.alone.k) === b) this.leaveAlone(); // its frame is there
    return positions;
  }

  /** The `count` frames from `start`, or as many as there are: an answer that is not whole, and right, is an error. */
  private async request(start: number, count: number, signal: AbortSignal): Promise<Answer> {
    const expected = Math.min(count, this.frames - start);
    const fail = (reason: string) =>
      new Error(`trajectory ${this.name}: frames ${start}..${start + expected - 1}: ${reason}`);
    if (this.disposed) throw fail("the stream was closed");
    let body: ArrayBuffer;
    let sent: string | null, saidTimes: string | null, saidCells: string | null;
    try {
      const response = await this.fetch(`/api/frames/${encodeURIComponent(this.name)}?start=${start}&count=${count}${
        this.dry ? "&atoms=dry" : ""}`, { signal });
      if (!response.ok) throw fail(`the server answered ${response.status}`);
      sent = response.headers.get("X-Vitrall-Frames");
      saidTimes = response.headers.get("X-Vitrall-Times");
      saidCells = response.headers.get("X-Vitrall-Cells");
      body = await response.arrayBuffer();
    } catch (e) {
      if (e instanceof Error && e.message.startsWith(`trajectory ${this.name}:`)) throw e;
      throw fail(this.disposed ? "the stream was closed" : `request failed (${e instanceof Error ? e.message : String(e)})`);
    }
    if (this.disposed) throw fail("the stream was closed");
    if (signal.aborted) throw fail("let go");
    if (sent !== String(expected)) throw fail(`the server sent ${sent ?? "no"} frames, expected ${expected}`);
    const bytes = expected * this.atoms * 12;
    if (body.byteLength !== bytes) throw fail(`the server sent ${body.byteLength} bytes, expected ${bytes}`);
    const times = this.firstTime === null ? null : readTimes(saidTimes, expected);
    if (typeof times === "string") throw fail(times);
    const cells = this.firstCell === null ? null : readCells(saidCells, expected);
    if (typeof cells === "string") throw fail(cells);
    return { positions: new Float32Array(body), times, cells };
  }

  /** Keep a block as the most recently used, then evict the least recently used over the budget. */
  private store(b: number, block: Float32Array): void {
    const old = this.cache.get(b);
    if (old) {
      this.cache.delete(b);
      this.bytes -= old.byteLength;
    }
    this.cache.set(b, block);
    this.bytes += block.byteLength;
    this.stored(b);
  }

  /** Let the least recently used blocks go until the cache holds `most` bytes at most; block `but`, the one just stored,
   * stays, even when it alone is over them. */
  evict(most: number, but?: number): void {
    for (const [index, held] of this.cache) {
      if (this.bytes <= most) break;
      if (index === but) continue;
      this.cache.delete(index);
      this.bytes -= held.byteLength;
    }
  }
}

/** A time given in ps, as the label says it: `990.0 ps`, and from 1000 ps on in ns, `1.000 ns`. */
export function timeText(ps: number): string {
  return Math.abs(ps) < 1000 ? `${ps.toFixed(1)} ps` : `${(ps / 1000).toFixed(3)} ns`;
}

/** The playback bar's label for frame k (0-based) of n, at `time` ps: `frame K / N · TIME` (timeText); for a frame without
 * a time but with an energy (hartree), a step of an optimization, `frame K / N · E Eh`; with neither, `frame K / N` alone. */
export function frameLabel(k: number, n: number, time: number | null, energy: number | null = null): string {
  const frame = `frame ${k + 1} / ${n}`;
  if (time !== null) return `${frame} · ${timeText(time)}`;
  return energy === null ? frame : `${frame} · ${energy.toFixed(5)} Eh`;
}

/** The least room (px) from a frame numbered under the slider to the next, and from the first, whose number starts the
 * rule, to the second. */
const NUMBER_ROOM = 64, FIRST_ROOM = 48;

/** The frames, from 1, numbered on a rule `width` px long over the n of a run: the first, then the multiples of the least
 * round step (1, 2 or 5 and zeros) that leaves each its room, but for those too near the first. */
export function numberedFrames(n: number, width: number): number[] {
  const numbered = [1];
  if (!(width > 0)) return numbered;
  const each = width / (n - 1); // px from a frame to the next
  let step = 1;
  for (let i = 1; step * each < NUMBER_ROOM; i++) step = [1, 2, 5][i % 3] * 10 ** Math.floor(i / 3);
  for (let k = step; k <= n; k += step) if ((k - 1) * each >= FIRST_ROOM) numbered.push(k);
  return numbered;
}

/**
 * Frame k for a seek that a newer seek may supersede meanwhile (`current` then turns false): the block holding
 * the frame is loaded into the stream's cache (`byHand`, the frame alone may come first: `sought`), `wait` is
 * awaited (until the frame is due, until an export ends), and only then, if the seek is still current, is the
 * frame taken, from the stream or fetched again if the cache evicted it meanwhile. Until then the seek keeps
 * nothing of the block. Superseded at any point, it stops there, loads nothing more and gives null; a frame taken
 * by a seek superseded since is dropped by the Seeker.
 */
export async function seekFrame(stream: Frames, k: number, current: () => boolean,
                                wait: () => Promise<void>, byHand = false): Promise<Float32Array | null> {
  await (byHand ? stream.sought(k) : stream.ready(k));
  if (!current()) return null;
  await wait();
  if (!current()) return null;
  return stream.frame(k);
}

/**
 * Seeks to frames that take time to load: each seek shows its frame once loaded, unless a newer
 * seek started (or cancel() was called) in the meantime, in which case it is never shown.
 * Showing may itself wait (for the next drawing): `show` gets the seek's id, and whoever draws
 * checks current(id) again just before, so a seek overtaken in that gap is not drawn either.
 */
export class Seeker {
  private latest = 0;

  /**
   * Load frame k, then show it if this is still the latest seek; resolves true if it was handed to show.
   * The load gets whether its seek is still the latest, so it can stop once overtaken, giving null: nothing to show.
   */
  async seek<T>(k: number, load: (k: number, current: () => boolean) => Promise<T | null>,
                show: (k: number, value: T, id: number) => void): Promise<boolean> {
    const mine = ++this.latest;
    const current = () => mine === this.latest;
    let value: T | null;
    try {
      value = await load(k, current);
    } catch (e) {
      if (!current()) return false;
      throw e;
    }
    if (!current() || value === null) return false;
    show(k, value, mine);
    return true;
  }

  /** Whether the seek with this id is still the latest one (none newer, no cancel() since). */
  current(id: number): boolean {
    return id === this.latest;
  }

  /** Supersede every seek on its way: none of them is shown. */
  cancel(): void {
    this.latest++;
  }
}
