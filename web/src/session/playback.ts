// Trajectory playback: frames streamed, shown by seeks (the slider, the steps) or by playing. It acts on the
// view through a host, and emits events, synchronously, for what the playback bar shows. No DOM and no GPU here.
// A frame may be shown without its water (core/parts.ts), when nobody sees it: it gets it, on its own, once it has stayed
// REST_MS with nothing playing, or as soon as someone who reads its positions holds it (`hold`).
import { type Frames, seekFrame, Seeker } from "../core/frames.ts";
import type { Scene } from "../core/scene.ts";

/** The trajectory open in the view. */
export interface Trajectory {
  stream: Frames;
  scene: Scene;
  /** The frame the latest seek asked for, and the frame shown. */
  requested: number;
  shown: number;
  /** The latest seek, settled whatever its outcome. */
  pending: Promise<unknown>;
  /** Each frame's energy (hartree), null for one without, when the frames are the steps of an optimization, on an orbital
   * scene; the orbitals are the last frame's. Absent on a trajectory. */
  readonly energies?: readonly (number | null)[];
}

/** What the Playback needs of the view. */
export interface PlaybackHost {
  /** Put frame k's positions on the GPU and have it drawn (the occlusion restarts as when the camera moves). The
   * trajectory's `shown` is still the frame before; or k itself, whose water has come. */
  showPositions(positions: Float32Array, k: number): void;
  /** The export in progress, if any: frames wait for it, so it captures the frame shown. */
  capturing(): Promise<unknown> | null;
  /** The figure of the frame shown that is not taken yet, if any, though it waits for something else first (a pose): no other
   * frame is shown until it is, but this one's water comes, which what it waits for may need. Not given, there is none. */
  keeping?(): Promise<unknown> | null;
  /** The frames per second chosen to play at. */
  fps(): number;
  /** Report an error (on the status line). */
  error(e: unknown): void;
  /** A frame loaded may be there to be shown (takeStaged): it was just staged, its water has come, or what held it up is
   * over. For a window whose render loop is stopped (app/loop.ts). */
  ready?(): void;
}

/**
 * What changed: a trajectory opened, the trajectory closed (emitted on every close(), open or not), a frame shown,
 * playing started or stopped, a failed seek set the requested frame back to the frame shown.
 */
export type PlaybackEvent = "open" | "close" | "frame" | "playing" | "revert";

export type PlaybackListener = () => void;

/** A frame taken by the render loop: it calls drawn() once it has drawn it. */
export interface TakenFrame {
  readonly k: number;
  drawn(): void;
}

/** A frame loaded for a seek and waiting for the next render callback. */
interface Staged {
  t: Trajectory;
  k: number;
  positions: Float32Array;
  id: number;
  resolve: (k: number | null) => void;
  /** Its seek fails: its water, needed since it was loaded, does not come. */
  fail: (e: unknown) => void;
  /** Whether that water is on its way. */
  reading: boolean;
}

/** The water of the frame shown, on its way. */
interface Filling {
  readonly t: Trajectory;
  readonly k: number;
  readonly done: Promise<void>;
}

/** A seek by hand waiting for the frame of the one before it to be drawn. */
interface Waiting {
  readonly t: Trajectory;
  readonly k: number;
  readonly resolve: (k: number | null) => void;
  readonly reject: (e: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** How long (ms), since it was asked for, a frame sought by hand holds up those sought after it, to be seen on the way. */
const CARRY_MS = 250;

/** How long (ms) a frame shown without its water stays, with nothing playing, before it is asked for. */
const REST_MS = 150;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Playback {
  readonly #host: PlaybackHost;
  readonly #seeker = new Seeker();
  #trajectory: Trajectory | null = null;
  /** The trajectory kept (keep) and not closed since. */
  #kept: Trajectory | null = null;
  #playing = false;
  #playRun = 0;
  #lastSeekByPlay = false;
  #shownAt = 0;
  /**
   * A frame loaded for a seek and waiting for the next render callback, which puts it on the GPU and
   * draws it only if its seek is still the latest; resolve gets the frame drawn, or null if it never is.
   */
  #staged: Staged | null = null;
  #drawnWhilePlaying = 0;
  /** Settles the latest seek with null: called as a newer seek (or a cancel) supersedes it, so no one waits on it. */
  #settleSeek: ((k: null) => void) | null = null;
  /** The seek by hand whose frame is asked for and not drawn yet, since when, and the latest one waiting for it. */
  #coming: { readonly since: number } | null = null;
  #waiting: Waiting | null = null;
  /** Whether the frame shown is without its water, that water on its way, and when it is to be asked for. */
  #lacking = false;
  #filling: Filling | null = null;
  #rest: ReturnType<typeof setTimeout> | undefined;
  /** How many hold the frame shown until it has its water: no other is shown meanwhile. */
  #holds = 0;
  readonly #listeners = new Map<PlaybackEvent, Set<{ listener: PlaybackListener }>>();

  constructor(host: PlaybackHost) {
    this.#host = host;
  }

  /** The trajectory open, or null. */
  get trajectory(): Trajectory | null {
    return this.#trajectory;
  }

  /** Whether it is playing. */
  get playing(): boolean {
    return this.#playing;
  }

  /** The seek to a frame asked for (the slider, a step, a command) and not shown yet, settled whatever its outcome; null
   * without one: the next frame of playing was asked for by no one. */
  get seeking(): Promise<unknown> | null {
    const t = this.#trajectory;
    return t && !this.#lastSeekByPlay && t.requested !== t.shown ? t.pending : null;
  }

  /** Whether a frame asked for (never the next one of playing) is loaded, and waits for takeStaged to show it. */
  get awaited(): boolean {
    return this.#staged !== null && !this.#lastSeekByPlay;
  }

  /** Frames drawn while playing. */
  get drawnWhilePlaying(): number {
    return this.#drawnWhilePlaying;
  }

  /** Whether the frame shown is without its water: its atoms of water have no place (NaN). */
  get lacking(): boolean {
    return this.#lacking;
  }

  /**
   * The frame shown stays, playing or sought another, until it has its water; null when it has it. What is run as soon as
   * this ends, before the next drawing, reads that frame whole. Rejects, the frame let go on, when the water does not come.
   */
  hold(): Promise<void> | null {
    if (!this.#trajectory || !this.#lacking) return null;
    this.#holds++;
    return this.#fill(this.#trajectory).finally(() => {
      this.#holds--;
      this.#host.ready?.();
    });
  }

  /** The export or the figure that another frame waits for, if any. */
  #taking(): Promise<unknown> | null {
    return this.#host.capturing() ?? this.#host.keeping?.() ?? null;
  }

  /** The water of the frame shown put in its place once it comes, unless another frame is shown by then. */
  #fill(t: Trajectory): Promise<void> {
    const k = t.shown, coming = this.#filling;
    if (coming?.t === t && coming.k === k) return coming.done;
    const fill = async () => {
      const positions = await t.stream.read(k);
      let capturing: Promise<unknown> | null;
      while ((capturing = this.#host.capturing())) await capturing.catch(() => undefined);
      if (t !== this.#trajectory) throw new Error("the trajectory was closed");
      if (t.shown === k && this.#lacking) this.#put(t, k, positions);
    };
    const filling: Filling = { t, k, done: fill() };
    this.#filling = filling;
    const ended = () => {
      if (this.#filling === filling) this.#filling = null;
    };
    filling.done.then(ended, ended);
    return filling.done;
  }

  /** Frame k's positions, as read, become those of the trajectory's scene and go to the GPU. */
  #put(t: Trajectory, k: number, positions: Float32Array): void {
    t.scene.positions.set(positions); // a style change rebuilds from these, and keeps the frame
    this.#lacking = t.stream.lacks(positions);
    this.#host.showPositions(positions, k);
  }

  /** The time the frame shown stays counts from now, if it is without its water and nothing plays. */
  #restAnew(): void {
    clearTimeout(this.#rest);
    const t = this.#trajectory;
    if (!t || !this.#lacking || this.#playing) return;
    // Its failure is no one's: nothing needs that water yet, and who does asks for it again.
    this.#rest = setTimeout(() => { this.#fill(t).catch(() => undefined); }, REST_MS);
  }

  /** Call listener after each change of this kind; returns the function that unsubscribes it. */
  on(event: PlaybackEvent, listener: PlaybackListener): () => void {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    const entry = { listener };
    set.add(entry);
    return () => {
      set.delete(entry);
    };
  }

  #emit(event: PlaybackEvent): void {
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const entry of [...set]) entry.listener();
  }

  /** Open a trajectory (what the opening does when the scene has one), the frame its scene holds shown: frame 0, the
   * last step of an optimization, or the one it was left at (keep), `lacking` when that is without its water. Emits
   * 'open'. */
  open(trajectory: Trajectory, lacking = false): void {
    this.#supersedeSeeks(); // on another trajectory, if any: none of its frames is shown, nor waited for
    this.#trajectory?.stream.letGo();
    this.#trajectory = trajectory;
    this.#lacking = lacking;
    this.#restAnew();
    this.#emit("open");
  }

  /** The trajectory open, kept with its scene, which is left: its stream rests as it is closed next, instead of being
   * disposed. What is returned opens it again, stopped, at the frame that was drawn, with whether that lacks its water:
   * nothing is read. Emits 'open' then; nothing when none was open. */
  keep(): () => void {
    const t = this.#trajectory, lacking = this.#lacking;
    if (!t) return () => undefined;
    this.#kept = t;
    return () => {
      t.requested = t.shown; // a frame on its way as it was left was never drawn
      this.open(t, lacking);
    };
  }

  /** Stop playing, supersede every seek, and drop the trajectory and its stream, which rests if it was kept (keep), else
   * is disposed. Emits 'close', open or not. */
  close(): void {
    this.setPlaying(false);
    this.#supersedeSeeks();
    const t = this.#trajectory;
    if (t && t === this.#kept) t.stream.rest();
    else t?.stream.dispose();
    this.#trajectory = null;
    this.#kept = null;
    this.#filling = null;
    this.#lacking = false;
    this.#restAnew();
    this.#dropStaged();
    this.#emit("close");
  }

  #dropStaged(): void {
    this.#staged?.resolve(null);
    this.#staged = null;
  }

  /** The seek waiting, if any, is never asked for. */
  #dropWaiting(): void {
    const waiting = this.#waiting;
    if (!waiting) return;
    this.#waiting = null;
    clearTimeout(waiting.timer);
    waiting.resolve(null);
  }

  /** No seek is the latest any more, neither the one on its way nor the one waiting: both end with null. What they asked
   * the stream for is let go by who overtakes them (its letGo). */
  #supersedeSeeks(): void {
    this.#dropWaiting();
    this.#coming = null;
    this.#seeker.cancel();
    this.#settleSeek?.(null);
    this.#settleSeek = null;
    this.#dropStaged(); // its seek is no longer the latest: it would never be drawn
  }

  #showFrame(t: Trajectory, k: number, positions: Float32Array): void {
    this.#put(t, k, positions);
    t.shown = k;
    this.#emit("frame");
    this.#shownAt = performance.now();
    this.#restAnew();
  }

  /** The staged frame came without its water, which is needed by now: it is staged with it, once that comes. */
  #fetchWater(s: Staged): void {
    if (s.reading) return;
    s.reading = true;
    s.t.stream.read(s.k).then((positions) => {
      s.positions = positions;
      this.#host.ready?.();
    }, (e) => {
      if (this.#staged !== s) return; // overtaken: nothing is said
      this.#staged = null;
      s.fail(e);
    });
  }

  /**
   * Called by the render loop: put the staged frame on the GPU if its seek is still current; returns it, or null.
   * The render loop calls its drawn() once it has drawn it. Emits 'frame' when it shows one.
   */
  takeStaged(): TakenFrame | null {
    const s = this.#staged;
    // During an export the staged frame waits, and so it does while the one shown is held.
    if (!s || this.#holds > 0 || this.#taking()) return null;
    const current = s.t === this.#trajectory && this.#seeker.current(s.id);
    if (current && s.t.stream.wants(s.positions)) {
      this.#fetchWater(s);
      return null;
    }
    this.#staged = null;
    if (!current) {
      s.resolve(null);
      return null;
    }
    this.#showFrame(s.t, s.k, s.positions);
    return {
      k: s.k,
      drawn: () => {
        if (this.#playing) this.#drawnWhilePlaying++;
        s.resolve(s.k);
      },
    };
  }

  /**
   * Show frame k once loaded (and not before `due`), unless a newer seek came; resolves with the frame drawn, or null.
   * A failed latest seek sets the requested frame back to the frame shown, and emits 'revert'.
   * Sought by hand while the frame of another seek by hand is on its way, one not at hand waits until that is drawn, or
   * for CARRY_MS at most since it was asked for: so a slider dragged shows frames on its way. Only the latest waits.
   */
  seekTo(k: number, due = 0, byPlay = false): Promise<number | null> {
    const t = this.#trajectory;
    if (!t) return Promise.resolve(null);
    t.requested = k;
    this.#lastSeekByPlay = byPlay;
    this.#dropWaiting();
    const coming = byPlay || t.stream.atHand(k) ? null : this.#coming;
    const wait = coming ? coming.since + CARRY_MS - performance.now() : 0;
    const result = wait <= 0 ? this.#seek(t, k, due, byPlay) : new Promise<number | null>((resolve, reject) => {
      this.#waiting = { t, k, resolve, reject, timer: setTimeout(() => this.#seekWaiting(), wait) };
    });
    t.pending = result.catch(() => null);
    return result;
  }

  /** The seek waiting, if any, waits no more: its frame is asked for, and one still on its way is overtaken. */
  #seekWaiting(): void {
    const waiting = this.#waiting;
    if (!waiting) return;
    this.#waiting = null;
    clearTimeout(waiting.timer);
    this.#seek(waiting.t, waiting.k, 0, false).then(waiting.resolve, waiting.reject);
  }

  /** The seek itself, which supersedes the one before (seekTo). */
  #seek(t: Trajectory, k: number, due: number, byPlay: boolean): Promise<number | null> {
    this.#settleSeek?.(null); // the seek this one supersedes is never shown: whoever awaits it goes on now
    this.#dropStaged(); // nor is a frame it staged, which is let go now rather than at the next drawing
    const coming = byPlay ? null : { since: performance.now() };
    this.#coming = coming;
    const result = new Promise<number | null>((resolve, reject) => {
      this.#settleSeek = resolve;
      const fail = (e: unknown) => {
        // Another seek waits for this one, and goes on (below): this one is as overtaken, and nothing is said.
        if (this.#waiting && this.#coming === coming) return resolve(null);
        // The latest seek failed: step and play go on from the frame shown, so the next step retries its neighbour.
        if (t === this.#trajectory && this.#settleSeek === resolve) {
          t.requested = t.shown;
          this.#emit("revert");
        }
        reject(e);
      };
      // The frame is taken only once due and no export is in progress, and only if this seek is still the latest:
      // until then it holds nothing of its block, so seeks overtaken during an export keep no block alive.
      this.#seeker.seek(k, (k, current) => seekFrame(t.stream, k, current, async () => {
        const wait = due - performance.now();
        if (wait > 0) await delay(wait);
        let capturing: Promise<unknown> | null;
        while ((capturing = this.#taking()) && current()) await capturing.catch(() => undefined);
      }, !byPlay), (k, positions, id) => {
        this.#dropStaged();
        this.#staged = { t, k, positions, id, resolve, fail, reading: false };
        this.#host.ready?.();
      }).then((handed) => {
        if (!handed) resolve(null);
      }, fail);
    });
    const settled = () => {
      if (!coming || this.#coming !== coming) return;
      this.#coming = null;
      this.#seekWaiting();
    };
    result.then(settled, settled);
    return result;
  }

  /** Play from the frame after the one shown; or from `sought`, itself drawn first, when Play overtook its seek. */
  async #playLoop(run: number, sought: number | null): Promise<void> {
    let first = sought;
    // When the frame shown was due. Each frame is due one period after the one before, not after its draw, so the
    // wait for the display's next refresh does not add up frame after frame.
    let deadline = performance.now();
    while (this.#playing && run === this.#playRun && this.#trajectory) {
      const t = this.#trajectory;
      // A slider or step seek made while playing: let it settle, and any that replaced it meanwhile, then go on from the
      // frame drawn.
      if (first === null && !this.#lastSeekByPlay) {
        let latest: Promise<unknown>;
        do {
          latest = t.pending;
          await latest;
          if (run !== this.#playRun || t !== this.#trajectory) return;
        } while (latest !== t.pending);
        deadline = Math.max(deadline, this.#shownAt); // rebased on the sought frame
      }
      const n = t.stream.frames, b = t.stream.blockSize;
      const k = first ?? (t.shown + 1) % n;
      t.stream.prefetch(((Math.floor(k / b) + 1) * b) % n); // the next block, before the playhead reaches it
      const period = 1000 / this.#host.fps();
      const due = first === null ? deadline + period : deadline; // the frame sought is due at once
      first = null;
      const drawing = this.seekTo(k, due, true);
      t.stream.letGo(); // the seeks by hand are over, now that Play wants its blocks: one on its way for both goes on
      const drawn = await drawing;
      if (run !== this.#playRun) return;
      // Drawn more than a period late, the frame waited for loading: go on from it rather than rush the frames after it.
      if (drawn !== null) deadline = this.#shownAt - due > period ? this.#shownAt : due;
      // Otherwise a slider or step seek overtook this frame: the next turn waits for it.
    }
  }

  /** Start or stop playing (starting needs a trajectory). Emits 'playing' when it changes. Started, it overtakes the seeks
   * by hand on their way, and plays from the frame sought last. */
  setPlaying(on: boolean): void {
    if (on === this.#playing || (on && !this.#trajectory)) return;
    this.#playing = on;
    this.#playRun++;
    this.#emit("playing");
    if (on) {
      const run = this.#playRun;
      const sought = this.#coming && this.#trajectory ? this.#trajectory.requested : null;
      if (sought !== null) this.#supersedeSeeks();
      this.#playLoop(run, sought).catch((e) => {
        if (run === this.#playRun) this.setPlaying(false);
        this.#host.error(e);
      });
    } else if (this.#lastSeekByPlay && this.#trajectory) {
      this.#supersedeSeeks(); // the frame playing was waiting for is not shown
      this.#trajectory.requested = this.#trajectory.shown;
    }
    this.#restAnew();
  }

  /** Play if paused, pause if playing. */
  toggle(): void {
    this.setPlaying(!this.#playing);
  }

  /** Seek `by` frames from the frame shown or asked for, within the trajectory; an error goes to the host. What it returns
   * ends once that frame is drawn, and rejects when it never is: with the seek's error, or saying so when another took its
   * place. Null when it seeks none: nothing is open, or it is at that end already. */
  step(by: number): Promise<number> | null {
    const t = this.#trajectory;
    if (!t) return null;
    // From the frame shown if the outstanding seek is playback's next frame; else from the latest step or slider target.
    const from = this.#lastSeekByPlay ? t.shown : t.requested;
    const k = Math.min(Math.max(from + by, 0), t.stream.frames - 1);
    if (k === from) return null;
    const seek = this.seekTo(k);
    seek.catch((e) => this.#host.error(e));
    const drawn = seek.then((shown) => {
      if (shown === null) throw new Error(`frame ${k + 1} was not shown`);
      return shown;
    });
    drawn.catch(() => undefined); // a key's or a button's: no one waits for it
    return drawn;
  }
}
