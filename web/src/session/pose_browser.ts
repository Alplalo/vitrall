// The pose browser: one pose drawn at a time (with the receptor, if any), chosen in the list or with the arrow keys;
// a pose added beside it (`pose add N`, keepPose) is an object of its own, which a pose shown leaves in place.
// Pose changes run through the Stage's queue; it acts on the view through a host, and emits events, synchronously,
// for what the pose list shows. No DOM and no GPU here.
import type { Camera } from "../core/camera.ts";
import type { Loaded } from "../app/content.ts";
import { carryBetween } from "../core/carry.ts";
import { formatCount } from "../core/format.ts";
import { ownBlock, ownersIn } from "../core/layout.ts";
import type { Built } from "../core/palette.ts";
import { nameObject } from "../core/objects.ts";
import { combineScenes, poseBox, type PoseList, type PoseOrder } from "../core/poses.ts";
import type { Scene } from "../core/scene.ts";
import type { Rule, RuleSetting, Style } from "../core/style.ts";
import { indexText, keptText, unframed } from "./kept_text.ts";
import { poseHolder } from "./origin.ts";
import type { Session, SessionObject } from "./session.ts";
import type { Stage } from "./stage.ts";

/** Carbon's atomic number, as a scene's elements give it. */
const CARBON = 6;

/** The pose browser of the poses scene open in the view. */
export interface PoseBrowser {
  /** The docking's entry: what its poses are fetched by. The object's own name is dockingObject's. */
  name: string;
  list: PoseList;
  /** The receptor's scene, drawn with every pose; null when the entry has none. */
  receptor: Scene | null;
  /** The scenes of the poses fetched so far, by file index. */
  scenes: Map<number, Scene>;
  /** The pose last asked for, and the pose shown (file indices). */
  requested: number;
  shown: number;
  loaded: Loaded;
}

/** What the Poses need of the view. */
export interface PosesHost {
  /** The opening queue and interlocks: pose changes run in its queue, and install their scene through it. */
  readonly stage: Stage;
  /** The session: a pose's scene replaces the poses object's, the rules kept onto the installed scene. */
  readonly session: Session;
  readonly camera: Camera;
  /** The aspect ratio of the canvas, as shown. */
  aspect(): number;
  /** Fetch the scene of pose k (a file index) of the poses scene `name`. */
  fetchPose(name: string, k: number): Promise<Scene>;
  /** Build the atoms of the scene in the style with the rules and put them on the GPU; returns what was built. */
  drawAtoms(scene: Scene, style: Style, rules: readonly Rule[]): Built;
  /** Keep what was built for the scene in the style with the rules (its radii, for picking and bounds). */
  keepDrawn(scene: Scene, style: Style, rules: readonly Rule[], atoms: Float32Array): void;
  /** Point the camera at what was loaded, from its current direction. */
  frame(loaded: Loaded): void;
  /** Run what evaluates selections in its turn (Commands.inTurn), on a frame of the trajectory beside that has its water:
   * null, not run, when there is nothing to wait for; not given, there never is. */
  inTurn?(run: () => void): Promise<void> | null;
  /** The figure that holds the pose shown until it is taken (Opening.holding): the one asked for since waits for it. Null,
   * or not given, when there is none. */
  holding?(): Promise<unknown> | null;
  /** Say something on the status line. */
  status(text: string): void;
  /** Report an error (on the status line). */
  error(e: unknown): void;
}

/**
 * What changed: a browser opened, the browser dropped (emitted on every drop(), open or not), a pose shown, the
 * list's order set.
 */
export type PosesEvent = "open" | "drop" | "pose" | "order";

export type PosesListener = () => void;

/** Grow camera.extent to the farthest corner of these bounds from camera.target. */
export function reachBounds(camera: Camera, [lo, hi]: Scene["header"]["bounds"]): void {
  const t = camera.target;
  let reach = 0;
  for (let i = 0; i < 8; i++) {
    reach = Math.max(reach, Math.hypot((i & 1 ? hi[0] : lo[0]) - t[0], (i & 2 ? hi[1] : lo[1]) - t[1],
      (i & 4 ? hi[2] : lo[2]) - t[2]));
  }
  camera.extent = Math.max(camera.extent, reach);
}

/** A pose added beside the one shown (`pose add N`): its object's name and its atoms. */
export interface KeptPose {
  name: string;
  atoms: number;
}

/** The object of the docking open, found by its kind as a trajectory's is (one at most is open, and while a pose browser
 * is open its docking is). Throws when none is. */
export function dockingObject<T extends { readonly kind: string }>(objects: readonly T[]): T {
  const docking = objects.find((o) => o.kind === "poses");
  if (!docking) throw new Error("no docking is open");
  return docking;
}

/** The name pose k (a file index) is added as, from the docking's object: NAME-N, N counted from 1 ('dock-2'). */
export function keptPoseName(docking: { readonly name: string }, k: number): string {
  return `${docking.name}-${k + 1}`;
}

/**
 * Why pose k (a file index) of the browser cannot be added beside these objects, or null when it can: an object holds
 * it already, whatever its name, or another object has the name it would take (`as`, else keptPoseName's). Asked by
 * `pose add`, by the panel's Keep this pose and by keepPose.
 */
export function keepRefusal(objects: readonly Pick<SessionObject, "name" | "kind" | "origin">[],
  b: { readonly name: string }, k: number, as?: string): string | null {
  const holder = poseHolder(objects, b.name, k);
  if (holder) return `pose ${k + 1} is already in the view as ${holder.name}`;
  const name = as ?? keptPoseName(dockingObject(objects), k);
  return objects.some((o) => o.name === name) ? `'${name}' is already open` : null;
}

/** The colours carbonsRule gave, each the very value of its rule's setting, which every copy of that rule shares (carried,
 * kept onto another pose, turned off or moved) and no rule a person wrote does. */
const GIVEN = new WeakSet<object>();

/** Whether a rule is the colour an object or a pose was given as it came, its atoms said by their indices (carbonsRule):
 * its text says where these are as poses are shown, where a person's `index` stays as it was written. */
const givenByIndex = (rule: Rule): boolean =>
  rule.kind === "color" && GIVEN.has(rule.value) && rule.text.startsWith("index ");

/** What gives the carbons of the object added last a colour (#rrggbb) of their own: a rule's setting, those very atoms on
 * the scene installed, and the text that selects them: `object NAME and elem C`, or their index ranges when that does
 * not (keptText: a name the language cannot say after `object`), which a pose shown
 * moves with their atoms (givenByIndex). */
export function carbonsRule(session: Session, colour: string): { setting: RuleSetting; text: string; mask: Uint8Array } {
  const value: [number, number, number] = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)) as
    [number, number, number];
  const { objects } = session, scene = session.installed!, last = objects.length - 1;
  const owners = ownersIn(scene, objects), mask = new Uint8Array(scene.header.atoms);
  for (let i = 0; i < mask.length; i++) mask[i] = owners[i] === last && scene.elements[i] === CARBON ? 1 : 0;
  const text = keptText(scene, `object ${objects[last].name} and elem C`, mask);
  GIVEN.add(value);
  return { setting: { kind: "color", value }, text, mask };
}

/**
 * Add pose k (a file index) of the browser, its scene `pose` alone (not the receptor), as an object of its own, named
 * `as` (else keptPoseName), of kind 'pose', after the others, with one rule colouring its carbons `colour` (#rrggbb),
 * carbonsRule's, remembered as that object's own (Session.markPoseRule). A pose without carbons takes no rule, unless a
 * session's line adds it (`replayed`): the lines after it count on one (object_lines.ts). Its origin holds the docking's
 * entry, the pose and the colour, and its place, if any, is the docking's. Throws, changing nothing, when keepRefusal
 * refuses it. The scene given (the browser's cached one) is not changed: the object's scene shares its arrays, with a
 * header of its own.
 */
export function keepPose(session: Session, b: PoseBrowser, k: number, pose: Scene, colour: string,
  as?: string, replayed = false): KeptPose {
  const refusal = keepRefusal(session.objects, b, k, as);
  if (refusal) throw new Error(refusal);
  const docking = dockingObject(session.objects), { place } = docking, name = as ?? keptPoseName(docking, k);
  const scene = nameObject({ ...pose, header: { ...pose.header } }, name);
  const origin = { kind: "pose", docking: b.name, pose: k, colour } as const;
  session.add({ name, kind: "pose", scene, origin, ...(place ? { place } : {}) });
  const { setting, text, mask } = carbonsRule(session, colour);
  if (replayed || mask.includes(1)) {
    session.addRule(setting, text, mask);
    // That very rule object is the pose's own (a session leaves it out: `pose add` makes it again).
    session.markPoseRule(session.rules[session.rules.length - 1], session.objects[session.objects.length - 1].id);
  }
  return { name, atoms: scene.header.atoms };
}

export class Poses {
  readonly #host: PosesHost;
  #browser: PoseBrowser | null = null;
  #order: PoseOrder;
  #poseId = 0;
  /** Settles the latest pose selection with null: called as it is overtaken, replaced or its browser dropped. */
  #settlePose: ((k: null) => void) | null = null;
  #lastSelection: Promise<number | null> | null = null;
  #coming: Promise<void> | null = null;
  readonly #listeners = new Map<PosesEvent, Set<{ listener: PosesListener }>>();

  constructor(host: PosesHost, order: PoseOrder = "file") {
    this.#host = host;
    this.#order = order;
  }

  /** The pose browser open, or null. */
  get browser(): PoseBrowser | null {
    return this.#browser;
  }

  /** The order the list shows the poses in. */
  get order(): PoseOrder {
    return this.#order;
  }

  /** The selection the latest click or key started (by start()), for `vitrall check`. */
  get lastSelection(): Promise<number | null> | null {
    return this.#lastSelection;
  }

  /** The pose asked for last while it is on its way, ended once it is drawn or never will be; null when none is. */
  get coming(): Promise<void> | null {
    return this.#coming;
  }

  /** Forget the last selection started. */
  clearLastSelection(): void {
    this.#lastSelection = null;
  }

  /** Call listener after each change of this kind; returns the function that unsubscribes it. */
  on(event: PosesEvent, listener: PosesListener): () => void {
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

  #emit(event: PosesEvent): void {
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const entry of [...set]) entry.listener();
  }

  /** Set the order the list shows the poses in. Emits 'order'. */
  setOrder(order: PoseOrder): void {
    this.#order = order;
    this.#emit("order");
  }

  /** Open the browser of a poses scene just installed, its pose `shown` drawn. Emits 'open'. */
  open(browser: PoseBrowser): void {
    this.#browser = browser;
    this.#emit("open");
  }

  /** The browser open, kept with its scene, which is left: what is returned opens it again at the pose that was installed,
   * drawn by then or not, with the poses fetched so far. Emits 'open' then; nothing when none was open. */
  keep(): () => void {
    const b = this.#browser;
    if (!b) return () => undefined;
    return () => {
      b.requested = b.shown; // a pose on its way as it was left was never installed
      this.open(b);
    };
  }

  /** The pose asked for and not installed yet, if any, never is: another scene is asked for in this one's place, whose
   * turn comes after that pose's, and the pose installed is the one this scene is left at. Its selection ends with null as
   * its turn ends. */
  overtake(): void {
    const b = this.#browser;
    if (!b || b.requested === b.shown) return;
    this.#poseId++;
    b.requested = b.shown;
  }

  #dropSettle(): void {
    this.#settlePose?.(null);
    this.#settlePose = null;
  }

  /** Settle the selection in flight with null and drop the browser. Emits 'drop', open or not. */
  drop(): void {
    this.#poseId++; // nor is it shown should its browser be opened again (keep)
    this.#dropSettle();
    this.#browser = null;
    this.#emit("drop");
  }

  /** Frame the pose shown, if a browser is open (with a receptor, its box grown by 8 Å; else as any structure). */
  frame(): void {
    const b = this.#browser;
    if (b) this.#framePose(b);
  }

  /** Frame the pose shown (with a receptor, its box grown by 8 Å; else as any structure), clipping nothing drawn. */
  #framePose(b: PoseBrowser): void {
    const { camera } = this.#host;
    const pose = this.#poseShown(b);
    if (b.receptor && pose) {
      const [lo, hi] = poseBox(pose, 8);
      camera.frame(lo, hi, this.#host.aspect());
    } else {
      this.#host.frame(b.loaded);
    }
    this.#clipNothing(b);
    camera.version++;
  }

  /** The pose shown, its atoms where the installed scene has them (the docking may have a place): the last of the
   * docking's block, after the receptor's. */
  #poseShown(b: PoseBrowser): Scene | undefined {
    const pose = b.scenes.get(b.shown), { installed, objects } = this.#host.session;
    if (!pose || !installed) return pose;
    const block = ownBlock(installed, dockingObject(objects).id);
    if (!block || block.atoms < pose.header.atoms) return pose;
    const end = block.start + block.atoms;
    return { ...pose, positions: installed.positions.subarray((end - pose.header.atoms) * 3, end * 3) };
  }

  /** Grow camera.extent to the farthest corner of the drawn scene's bounds from camera.target, so nothing is clipped. */
  #clipNothing(b: PoseBrowser): void {
    reachBounds(this.#host.camera, b.loaded.scene.header.bounds);
  }

  /** The scene of pose k (a file index) of the browser: the one cached, else fetched and cached (the pose alone). */
  async poseScene(b: PoseBrowser, k: number): Promise<Scene> {
    let pose = b.scenes.get(k);
    if (!pose) {
      pose = await this.#host.fetchPose(b.name, k);
      b.scenes.set(k, pose);
    }
    return pose;
  }

  /** Show pose k (a file index) after what is queued before it; resolves with k once drawn, or null if it never is. */
  select(k: number): Promise<number | null> {
    const b = this.#browser;
    if (b) b.requested = k;
    const id = ++this.#poseId;
    this.#dropSettle(); // the selection this one overtakes is not waited on
    const selection = new Promise<number | null>((resolve, reject) => {
      const run = this.#host.stage.enqueue(() => this.#changePose(b, k, id, resolve));
      run.catch((e) => {
        if (id === this.#poseId && b && b === this.#browser) {
          b.requested = b.shown;
          this.#host.error(e);
        }
        reject(e);
      });
    });
    const ended = () => {
      if (this.#coming === coming) this.#coming = null;
    };
    const coming: Promise<void> = selection.then(ended, ended);
    this.#coming = coming;
    return selection;
  }

  async #changePose(b: PoseBrowser | null, k: number, id: number, resolve: (k: number | null) => void): Promise<void> {
    const { stage, session } = this.#host;
    const current = () => id === this.#poseId && b !== null && b === this.#browser;
    if (!b || !current()) return resolve(null);
    if (k === b.shown) {
      // Already shown, so nothing changes; if it is installed but not drawn yet, this resolves once it is drawn.
      if (!stage.whenDrawn(() => resolve(k))) return resolve(k);
      this.#settlePose = resolve;
      return;
    }
    const pose = await this.poseScene(b, k);
    if (!current()) return resolve(null);
    let changed = false;
    const change = () => {
      // Begun by a line that waited before this, in the same go: it is waited for too, and this asked again.
      if (stage.capturing || stage.refreshing || this.#host.holding?.()) return;
      changed = true;
      if (!current()) return resolve(null);
      // The poses object's scene, under the name the object has.
      const { name } = dockingObject(session.objects);
      const scene = nameObject(b.receptor ? combineScenes(b.receptor, pose) : pose, name);
      // Only the poses object's scene is replaced, the other objects kept. Every rule stays, on the atoms the session
      // keeps for its text and its own (kept_text.ts's keptAcrossScenes, as for the selection); a pick named an atom of the
      // scene installed before. A rule all read again is as one chosen now (its frame the session's to say); one carried
      // keeps its frame. A kept pose's own rule is still its own (Session.markPoseRule) while it holds the very atoms it
      // held, carried onto the new composition (carryBetween): one whose atoms changed, which its `pose add` would not
      // give it, is written by a session as any other rule. An off rule stays off. A colour given as an object came, by
      // the indices of its carbons, has its text say where they are now (givenByIndex). Each is a copy of the rule it was
      // (Session.copyOf): the next `focus` takes back those of the last one.
      const held = session.rules, before = session.objects;
      const carry = carryBetween(before, before.map((o) => (o.name === name ? { ...o, scene } : o)), "atom");
      const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => !v === !b[i]);
      session.replace(name, scene, (_installed, keep) => held.map((rule) => {
        const { mask, again } = keep(rule.text, rule.mask), id = session.poseRuleOf(rule);
        const text = givenByIndex(rule) ? indexText(mask) : rule.text;
        const next = session.copyOf(rule, { ...(again ? unframed(rule) : rule), mask, text });
        return id !== null && same(mask, carry.mask(rule.mask)) ? session.markPoseRule(next, id) : next;
      }));
      const installed = session.installed!;
      const { style, drawRules } = session; // the rules, and the hiding of the objects not visible
      const { atoms, bounds } = this.#host.drawAtoms(installed, style, drawRules);
      this.#dropSettle(); // an earlier pose installed and not yet drawn never will be
      stage.install(name, () => resolve(k)); // the export is unavailable until it is drawn
      this.#settlePose = resolve;
      this.#host.keepDrawn(installed, style, drawRules, atoms);
      b.loaded.scene = installed;
      b.loaded.atomBounds = bounds;
      b.loaded.bounds = bounds;
      this.#clipNothing(b); // the camera stays where it is; only its clipping grows to take in the new pose
      b.shown = k;
      this.#emit("pose");
      this.#host.status(`${scene.header.title}: ${formatCount(scene.header.atoms)} atoms`);
    };
    // Installed as soon as no export or refresh is in progress, before a refresh waiting its turn can start; and in its
    // turn, the rules being evaluated then: a trajectory beside may have gone on since the line, to a frame without its
    // water. A figure of the pose shown is taken first.
    while (!changed) {
      const held = this.#host.holding?.();
      if (held) await held.catch(() => undefined);
      await stage.quiet(() => (current() ? this.#host.inTurn?.(change) : null) ?? change());
    }
  }

  /** Start showing pose k, as a click or a key does: an error goes to the host; kept as the last selection. */
  start(k: number): void {
    const selection = this.select(k);
    selection.catch(() => undefined); // the status shows the error
    this.#lastSelection = selection;
  }
}
