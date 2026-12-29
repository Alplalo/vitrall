// The stage: what the view's openings, pose changes, exports and orbital refreshes must wait for, and the scene
// installed but not yet drawn. Openings and pose changes run one at a time through its queue; a scene installed by
// one is presented by the render loop once that work has ended. No DOM and no GPU here.

/** The scene installed but not yet drawn. */
export interface Incoming {
  readonly name: string;
  /** Whether the work that installed it has ended: the next drawing presents it. */
  readonly ready: boolean;
  /** Called by present() as it presents the scene, if given. */
  readonly drawn?: () => void;
}

/** What the Stage needs of the view. */
export interface StageHost {
  /** Have the scene drawn again (the work that installed a scene ended: the next drawing presents it). */
  redraw(): void;
}

/** What changed: the export became available or unavailable (emitted on every install() and present()). */
export type StageEvent = "export";

export type StageListener = () => void;

export class Stage {
  readonly #host: StageHost;
  /** The queue of openings and pose changes: settled once the last work queued ended, whatever its outcome. */
  #opening: Promise<unknown> = Promise.resolve();
  #capturing: Promise<unknown> | null = null;
  #refreshing: Promise<unknown> | null = null;
  #installing = false;
  #incoming: { name: string; ready: boolean; drawn?: () => void } | null = null;
  #presented = "";
  readonly #listeners = new Map<StageEvent, Set<{ listener: StageListener }>>();

  constructor(host: StageHost) {
    this.#host = host;
  }

  /** An export in progress: frames and scene changes wait for it, so it captures the frame shown. */
  get capturing(): Promise<unknown> | null {
    return this.#capturing;
  }

  /** An orbital refresh in progress: refreshes run one at a time, and a scene is installed only after it. */
  get refreshing(): Promise<unknown> | null {
    return this.#refreshing;
  }

  /** A scene is being installed (from replacing the renderer's buffers until the work that installs it ends). */
  get installing(): boolean {
    return this.#installing;
  }

  /** The scene installed but not yet drawn: exports wait until it is drawn. */
  get incoming(): Incoming | null {
    return this.#incoming;
  }

  /** The name of the scene drawn on the canvas, for the exported file ("" before any). */
  get presented(): string {
    return this.#presented;
  }

  /** Whether an export may start: no scene is installed and not yet drawn. */
  get exportable(): boolean {
    return this.#incoming === null;
  }

  /** Call listener after each change of this kind; returns the function that unsubscribes it. */
  on(event: StageEvent, listener: StageListener): () => void {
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

  #emit(event: StageEvent): void {
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const entry of [...set]) entry.listener();
  }

  /** Run work after everything queued before it, whatever their outcome; returns its own outcome. */
  enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#opening.then(() => this.#queued(work));
    this.#opening = run.catch(() => undefined);
    return run;
  }

  /** Runs what the queue holds (openings, pose changes): if it installed a scene, the next drawing presents it. */
  async #queued<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } finally {
      // They run one at a time: if this one installed its scene, the next drawing presents it (and lets exports go on).
      if (this.#installing) {
        this.#installing = false;
        if (this.#incoming) this.#incoming.ready = true;
        this.#host.redraw();
      }
    }
  }

  /**
   * Wait while an export or an orbital refresh is in progress (they work on the scene shown), then run then(), if
   * given, at once: nothing (a refresh waiting its turn, say) can start between the last check and it. With nothing
   * in progress, then() runs before quiet() returns. Returns its outcome.
   */
  async quiet(): Promise<void>;
  async quiet<T>(then: () => T): Promise<T>;
  async quiet<T>(then?: () => T): Promise<T | void> {
    while (this.#capturing || this.#refreshing) await (this.#capturing ?? this.#refreshing)!.catch(() => undefined);
    return then?.();
  }

  /**
   * A scene named `name` is being installed: it is incoming, not ready, until the queued work installing it ends;
   * the render loop calls `drawn`, if given, as it presents it. From here until it is drawn, the renderer no longer
   * holds what the canvas shows: the export becomes unavailable. Emits 'export'.
   */
  install(name: string, drawn?: () => void): void {
    this.#installing = true;
    this.#incoming = { name, ready: false, drawn };
    this.#emit("export");
  }

  /** The object `name` is named `to` now: so is the scene presented, or incoming, under its name. Emits 'export'. */
  rename(name: string, to: string): void {
    if (this.#presented === name) this.#presented = to;
    if (this.#incoming?.name === name) this.#incoming.name = to;
    this.#emit("export");
  }

  /** Have fn called as the scene installed and not yet drawn is presented, in place of its own; false if none. */
  whenDrawn(fn: () => void): boolean {
    if (!this.#incoming) return false;
    this.#incoming.drawn = fn;
    return true;
  }

  /**
   * Called by the render loop once it has drawn: if the scene incoming is ready, it is on the canvas now, what an
   * export captures and names; its drawn() is called and the export becomes available again (emits 'export').
   * Returns whether it presented one.
   */
  present(): boolean {
    const incoming = this.#incoming;
    if (!incoming?.ready) return false;
    this.#presented = incoming.name;
    incoming.drawn?.();
    this.#incoming = null;
    this.#emit("export");
    return true;
  }

  /** Hold job as the export in progress for its duration (cleared only if still this job); returns its outcome. */
  async capture<T>(job: Promise<T>): Promise<T> {
    this.#capturing = job;
    try {
      return await job;
    } finally {
      if (this.#capturing === job) this.#capturing = null;
    }
  }

  /** Hold job as the orbital refresh in progress for its duration (cleared only if still this job); returns its outcome. */
  async refresh<T>(job: Promise<T>): Promise<T> {
    this.#refreshing = job;
    try {
      return await job;
    } finally {
      if (this.#refreshing === job) this.#refreshing = null;
    }
  }
}
