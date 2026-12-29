// The view's session: the objects open and the scene installed (their composition), the style, the look and the
// figure's modifiers over it (background, outline, shadows), the style rules, the selection (with the selections it
// replaced, to go back to), the named sets and the pick. The objects, open and closed, are a list of their own
// (object_list.ts), which it keeps and replaces; what it carries onto a new composition is its own. It changes only
// through its methods, and each call emits its events synchronously once the change is made, even when a value stays
// the same: the page re-renders from them. No DOM and no GPU here.
// A named set is a selection with a name (`define NAME = SEL`), saved as the selection is, and it follows the
// selection's paths: install takes them, an object added or closed carries them, a replace keeps them as kept_text.ts's
// keptAcrossScenes says, closing the last object clears them. Neither the selection nor the sets are undo steps.
// On a trajectory, a selection, set or rule whose text uses `within` is chosen once, at the frame shown, and its atoms
// stay as the frames play: it records that frame (fixedFrame), which the page shows. The app tells the session the
// frame shown (followFrames), so that it stays free of playback.
import { carryBetween } from "../core/carry.ts";
import { type Modifiers, NO_MODIFIERS } from "../core/figure.ts";
import { blocksWithIds, ownersIn, placeObjects } from "../core/layout.ts";
import { composeScenes, nameObject, renameObject, subScene } from "../core/objects.ts";
import type { Rule, RuleSetting, Style } from "../core/style.ts";
import { placedBounds } from "../core/place.ts";
import { renameObjects } from "../core/rename_objects.ts";
import type { Scene } from "../core/scene.ts";
import { KeptStructure, secondaryStructure } from "../core/secondary.ts";
import { parseSelection, selectionSummary } from "../core/select.ts";
import { framed, framedAll, hasWithin, type Held, keptAcross, keptAcrossScenes, type KeepAtoms, placedAgain, unframed,
  usesWithin } from "./kept_text.ts";
import { holderNames, maskAtoms, moveOut } from "./moving.ts";
import { type ClosedObject, ObjectList, type ObjectPart, type Places, placesOf, type SessionObject } from "./object_list.ts";
import { madeSaid } from "./laid.ts";
import type { MadeFrom } from "./origin.ts";

export type { ClosedObject, ObjectPart, SessionObject } from "./object_list.ts";

/** The mask of the last successful evaluation, on the scene it was evaluated on, with the text it evaluated. */
export interface SessionSelection {
  readonly scene: Scene;
  readonly mask: Uint8Array;
  /** How many atoms and residues it selects. */
  readonly atoms: number;
  readonly residues: number;
  readonly text: string;
  /**
   * The frame (from 1, as playback numbers frames for the person) shown when it was chosen, for a text using `within`
   * on a trajectory: its atoms stay those as the frames play. Absent otherwise.
   */
  readonly frame?: number;
}

/**
 * A named set: a selection with a name, saved as the selection is (its mask on the installed scene, its counts, its
 * self-contained text, its frame when fixed). Its name is matched in any case.
 */
export type SessionSet = SessionSelection & { readonly name: string };

/** A style rule on the installed scene, with the frame (from 1) its atoms were chosen at, as a selection's frame. */
export type SessionRule = Rule & { readonly frame?: number };

/** What changed: the objects, the scene installed, the style, the look, the rules, the selection, the pick, the sets. */
export type SessionEvent = "objects" | "scene" | "style" | "look" | "rules" | "selection" | "pick" | "sets";

export type SessionListener = () => void;

/** Told of an object renamed, atoms moved or an object closed, with the function that writes a selection's text by the
 * names now, and the one that writes a text kept with its atoms (at a move, keptAcross's: maybe their index ranges). */
export type RenameListener = (rewrite: (text: string) => string, kept: (text: string, held: Held) => string) => void;

/** How many selections replaced the session keeps, to go back to. */
export const SELECTION_HISTORY = 20;

type KeptFrom = { readonly was: Scene | null; readonly keep: KeepAtoms }; // Session.keptFrom

const anySet = (mask: Uint8Array): boolean => mask.some((v) => v !== 0);

/** Whether two selections are on the same scene, with the same text and the same atoms. */
function sameSelection(a: SessionSelection, b: SessionSelection): boolean {
  if (a.scene !== b.scene || a.text !== b.text || a.mask.length !== b.mask.length) return false;
  for (let i = 0; i < a.mask.length; i++) if ((a.mask[i] !== 0) !== (b.mask[i] !== 0)) return false;
  return true;
}

export class Session {
  /** The objects open and the closed ones kept, replaced as a whole at each change (object_list.ts). */
  #list = new ObjectList();
  #places: Places = new Map(); // as `places` gave them last
  #installed: Scene | null = null;
  /** The secondary structure of the objects' residues, by the ids their atoms were first in, since the install. */
  #structure = new KeptStructure();
  #style: Style;
  #look: string;
  #modifiers: Modifiers = NO_MODIFIERS;
  #rules: readonly SessionRule[] = [];
  #selection: SessionSelection | null = null;
  #sets: readonly SessionSet[] = [];
  #history: readonly (SessionSelection | null)[] = [];
  #picked: number | null = null;
  #hidden: { objects: readonly SessionObject[]; installed: Scene | null; value: Uint8Array | null } | null = null;
  #drawRules: { rules: readonly Rule[]; hidden: Uint8Array | null; value: readonly Rule[] } | null = null;
  #frameShown: () => number | null = () => null;
  #library: () => readonly string[] = () => [];
  /** The frame (or null: not fixed) the atoms of each mask were chosen at, as chosenAt said. */
  readonly #chosenAt = new WeakMap<Uint8Array, number | null>();
  /** The rules `pose add` made (keepPose), by identity, and the copies of them carried onto another composition,
   * turned off or on, or moved: each with the id of the object it was made for. */
  readonly #poseRules = new WeakMap<object, number>();
  readonly #firsts = new WeakMap<object, object>(); // each rule copied to the rule it is a copy of, first (firstOf)
  readonly #moved = new WeakMap<Scene, object>(); // a token shared by scenes moves and places alone made (keepsAtomsOf)
  #kept: KeptFrom | null = null; // while the events of a scene made from another are told
  readonly #listeners = new Map<SessionEvent, Set<{ listener: SessionListener }>>();
  readonly #renames = new Set<{ listener: RenameListener }>();

  constructor(style: Style, look: string) {
    this.#style = style;
    this.#look = look;
  }

  /**
   * The objects open, in order (their atoms follow each other in the installed scene); the array is replaced, never
   * changed. Empty before any install.
   */
  get objects(): readonly SessionObject[] {
    return this.#list.objects;
  }

  /**
   * The objects closed since the scene was opened that those open still need (ObjectList.closed: one a copy was made
   * beside, a kept pose's docking); the array is replaced, never changed. An install forgets them all; nothing else is
   * kept of the objects closed.
   */
  get closed(): readonly ClosedObject[] {
    return this.#list.closed;
  }

  /** Where the objects open that have a place are, by their ids: the very same map until one is put elsewhere (or opened,
   * or closed), which undo and redo tell by. */
  get places(): Places {
    return (this.#places = placesOf(this.#list.objects, this.#places));
  }

  /** The scene whose atoms are in the renderer's buffers (set as it is installed, before its load finishes). Its
   * positions are where things are, each object's own put where its place says (core/place.ts): what reads a position
   * reads it here. */
  get installed(): Scene | null {
    return this.#installed;
  }

  /** Whether the installed scene holds that one's very atoms at their indices: it, or moves alone, or a lone object's
   * first place, made it from it. */
  keepsAtomsOf(scene: Scene): boolean {
    const kin = this.#installed ? this.#moved.get(this.#installed) : undefined;
    return scene === this.#installed || (kin !== undefined && kin === this.#moved.get(scene));
  }

  /** The base style: the very object last given to setStyle (styles are compared by identity). */
  get style(): Style {
    return this.#style;
  }

  /** The name of the look. */
  get look(): string {
    return this.#look;
  }

  /**
   * The figure's modifiers over the look (null fields: the look's own): the very object last given to setModifiers
   * (compared by identity), NO_MODIFIERS first. They stay when the look changes.
   */
  get modifiers(): Modifiers {
    return this.#modifiers;
  }

  /**
   * The style rules on the installed scene, in the order they apply (each mask is on that scene), an off one kept in
   * its place but applied nowhere. The array is replaced, never changed, whenever a rule is added, turned off or on,
   * moved or replaced, or they are reset, re-evaluated or dropped; the off flag is carried wherever the rules are
   * (recomposed, re-evaluated, framed).
   */
  get rules(): readonly SessionRule[] {
    return this.#rules;
  }

  /** The last successful selection, or null. */
  get selection(): SessionSelection | null {
    return this.#selection;
  }

  /**
   * The named sets of the installed scene, in the order defined (each mask on that scene). The array is replaced, never
   * changed.
   */
  get sets(): readonly SessionSet[] {
    return this.#sets;
  }

  /** The set of that name, in any case, or null. */
  setNamed(name: string): SessionSet | null {
    const key = name.toLowerCase();
    return this.#sets.find((s) => s.name.toLowerCase() === key) ?? null;
  }

  /**
   * Name the selection: a set of that name (in any case) is replaced in its place, taking the new spelling; else the set
   * is added after the others. A selection without a frame whose atoms are fixed is kept with that frame, as
   * setSelection keeps one. Not an undo step, as the selection is not. Emits 'sets'.
   */
  defineSet(name: string, given: SessionSelection): void {
    const frame = given.frame === undefined ? this.#frameOf(given.text, given.mask) : null;
    const set: SessionSet = frame === null ? { ...given, name } : { ...given, frame, name };
    const key = name.toLowerCase();
    const k = this.#sets.findIndex((s) => s.name.toLowerCase() === key);
    this.#sets = k < 0 ? [...this.#sets, set] : this.#sets.map((s, j) => (j === k ? set : s));
    this.#emit("sets");
  }

  /** Remove the set of that name, in any case, and return true (emitting 'sets'); false, changing nothing, when none. */
  undefineSet(name: string): boolean {
    const key = name.toLowerCase();
    if (!this.#sets.some((s) => s.name.toLowerCase() === key)) return false;
    this.#sets = this.#sets.filter((s) => s.name.toLowerCase() !== key);
    this.#emit("sets");
    return true;
  }

  /**
   * The selections that setSelection and clearSelection replaced (null for no selection), the last one last, at most
   * SELECTION_HISTORY; emptied whenever another scene is installed. The array is replaced, never changed.
   */
  get history(): readonly (SessionSelection | null)[] {
    return this.#history;
  }

  /** The atom picked (an index into the installed scene), or null. */
  get picked(): number | null {
    return this.#picked;
  }

  /**
   * A mask on the installed scene, 1 on the atoms of the objects not visible; null when every object is visible or
   * nothing is installed. The very same array until the objects or the installed scene change.
   */
  get hidden(): Uint8Array | null {
    const objects = this.#list.objects, installed = this.#installed;
    const memo = this.#hidden;
    if (memo && memo.objects === objects && memo.installed === installed) return memo.value;
    let value: Uint8Array | null = null;
    if (installed && objects.some((o) => !o.visible)) {
      // One pass over the owners: each atom hidden when its object is.
      const mask = new Uint8Array(installed.header.atoms), owners = ownersIn(installed, objects);
      const hiddenObject = new Uint8Array(objects.map((o) => (o.visible ? 0 : 1)));
      for (let i = 0; i < mask.length; i++) mask[i] = hiddenObject[owners[i]];
      value = mask;
    }
    this.#hidden = { objects, installed, value };
    return value;
  }

  /**
   * The rules to draw with: the rules on (an off rule left out, so that nothing drawn reads it), followed, when hidden
   * is not null, by a rule hiding its atoms (Rule.away). The rules themselves while none is off and no object is hidden; the very
   * same array until the rules, the objects or the installed scene change.
   */
  get drawRules(): readonly Rule[] {
    const rules = this.#rules, hidden = this.hidden;
    // The cache first; every result is cached, the rules themselves too (all on, none hidden), so that it never holds
    // a previous scene's rules and masks.
    const memo = this.#drawRules;
    if (memo && memo.rules === rules && memo.hidden === hidden) return memo.value;
    const someOff = rules.some((r) => r.off);
    const on = someOff ? rules.filter((r) => !r.off) : rules;
    const value: readonly Rule[] = hidden === null ? on
      : [...on, { kind: "show", value: false, text: "hidden objects", mask: hidden, away: true }];
    this.#drawRules = { rules, hidden, value };
    return value;
  }

  /**
   * Read the frame shown from `frameShown`: its number from 1 while the installed scene has trajectory frames, else
   * null (the default, before it is called).
   */
  followFrames(frameShown: () => number | null): void {
    this.#frameShown = frameShown;
  }

  /** Read the names of the library's scenes from `names` (none, the default, before it is called): no closed object
   * kept is renamed to one (ObjectList). */
  followLibrary(names: () => readonly string[]): void {
    this.#library = names;
  }

  /**
   * The frame a selection or rule of this text, chosen now, is fixed at: the frame shown while the installed scene has
   * trajectory frames, when the text uses `within`; null otherwise.
   */
  fixedFrame(text: string): number | null {
    const frame = this.#frameShown();
    return frame !== null && usesWithin(text) ? frame : null;
  }

  /**
   * Say that the atoms of this very mask were chosen at this frame (null: not fixed in time), whatever its text: a
   * selection or rule then set on it records that frame. The selection commands say it for each mask they evaluate (a
   * text with `selected` and no `within` of its own keeps the saved selection's frame), the selection field for its own.
   */
  chosenAt(mask: Uint8Array, frame: number | null): void {
    this.#chosenAt.set(mask, frame);
  }

  /**
   * The frame the atoms of this text and mask, chosen now, are fixed at: as chosenAt said for that very mask; else the
   * selection's own when they are its very text and mask (`selected`, chosen when it was), or when the text is made
   * from '(SAVED TEXT)' and terms without `within` (widen, a Shift+click: the saved atoms, not chosen again); else
   * fixedFrame's.
   */
  #frameOf(text: string, mask: Uint8Array): number | null {
    const known = this.#chosenAt.get(mask);
    if (known !== undefined) return known;
    const current = this.#selection;
    if (current && current.mask === mask && current.text === text) return current.frame ?? null;
    const saved = current ? `(${current.text})` : null;
    if (current && saved && text.includes(saved)) {
      try {
        if (!hasWithin(parseSelection(text.split(saved).join("selected")))) return current.frame ?? null;
      } catch {
        // not made from the saved text: read as any other
      }
    }
    return this.fixedFrame(text);
  }

  /** Call listener after each change of this kind; returns the function that unsubscribes it. */
  on(event: SessionEvent, listener: SessionListener): () => void {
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

  #emit(event: SessionEvent): void {
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const entry of [...set]) entry.listener();
  }

  /**
   * Install a scene with these rules (each mask on that scene; the array is kept as given, but on a trajectory those
   * using `within` without a frame get frame 1, its positions', in a copy): the pick, which named an atom of the scene
   * before, is cleared, and the selection becomes `selection` (on that scene; none by default; fixed at frame 1 in a
   * copy as a rule is), the history of selections emptied; the sets become `sets` (on that scene; none by default; each
   * fixed at frame 1 as the selection is). The objects are the parts, each visible, when given (it throws, changing nothing,
   * when their atoms do not add up to the scene's or a name is given twice); else one visible 'structure', the scene
   * itself, named after its single object, or 'scene'. Emits 'objects', 'scene', 'pick', 'selection', 'rules' and
   * 'sets'.
   */
  install(scene: Scene, rules: readonly Rule[] = [], parts?: readonly ObjectPart[],
          selection: SessionSelection | null = null, sets: readonly SessionSet[] = []): void {
    const own = scene.header.objects, name = own?.length === 1 ? own[0] : "scene";
    const list = this.#list.opening(parts ?? [{ name, kind: "structure", scene }]);
    const atoms = parts?.reduce((sum, p) => sum + p.scene.header.atoms, 0) ?? scene.header.atoms;
    if (atoms !== scene.header.atoms) throw new Error(`the parts have ${atoms} atoms, the scene ${scene.header.atoms}`);
    blocksWithIds(scene, list.objects);
    // A trajectory is installed with the positions of its first frame: rules and a selection using `within`, evaluated
    // on it (restored by their texts), are fixed at frame 1.
    const frame = scene.header.trajectory ? 1 : null;
    this.#list = list;
    this.#installed = scene;
    (this.#structure = new KeptStructure()).take(scene, list.objects); // its codes kept from here, by its blocks' ids
    this.#rules = framedAll(rules, frame);
    this.#picked = null;
    this.#selection = framed(selection, frame);
    this.#sets = framedAll(sets, frame);
    this.#history = [];
    this.#emitAll();
  }

  /**
   * Open the part as a visible object after the others (throws, changing nothing, when an object of that name is
   * open): the installed scene becomes their composition, and the rules, the selection, the sets and the pick are
   * carried onto it, the new object's atoms in none of them; a closed one of its name renamed first (ObjectList). Emits
   * 'objects', 'scene', 'pick', 'selection', 'rules' and 'sets'. */
  add(part: ObjectPart): void {
    if (this.#list.isOpen(part.name)) throw new Error(`an object named '${part.name}' is open`);
    this.#recompose(this.#list.adding(part, this.#library()));
  }

  /**
   * Copy the atoms of the mask (on the installed scene), at the positions it has now, into a new visible object of kind
   * 'structure', after the others, that remembers what it was made from. Everything is carried as add carries it, but
   * each rule holds the copy's atoms as it holds the atoms they were copied from (an off rule stays off, a kept pose's
   * own its own); the selection, the sets and the pick hold none of them. The atoms copied keep their secondary structure
   * (#recompose), the copy's is computed from its own positions. With `taken`, the mask's atoms as subScene gave
   * them on this very scene earlier, the copy is made of it, at the positions the atoms had then (a frame or a fit may
   * have moved them since). Returns the copy's atom count and the names of the objects its atoms came from, in order.
   * Throws, changing nothing, when nothing is installed, the mask is not the installed scene's size or holds no atom,
   * `taken` has another number of atoms, an object of that name is open, or the name is no object's (nameObject). Emits
   * as add. */
  copy(name: string, mask: Uint8Array, made: MadeFrom, taken?: Scene): { atoms: number; from: string[] } {
    const installed = this.#installed;
    if (!installed) throw new Error("no scene is shown");
    // The mask checked as subScene checks it, its atoms counted: the scene is built once, here only without `taken`.
    const count = maskAtoms(installed, mask);
    if (count === 0) throw new Error("no atoms to copy");
    const copied = taken ?? subScene(installed, mask);
    if (copied.header.atoms !== count) {
      throw new Error(`the atoms taken are ${copied.header.atoms}, the mask's ${count}`);
    }
    if (this.#list.isOpen(name)) throw new Error(`'${name}' is already open`);
    const scene = nameObject(copied, name), objects = this.#list.objects;
    const from = holderNames(objects, ownersIn(installed, objects), mask);
    // What it was made from said by the names now: renamed, maybe, while it waited.
    const part = { name, kind: "structure", scene, origin: { kind: "copy" as const, made: madeSaid(made, objects) },
      from: objects.filter((o) => from.includes(o.name)).map((o) => o.id) };
    this.#recompose(this.#list.adding(part, this.#library()), mask);
    return { atoms: scene.header.atoms, from };
  }

  /**
   * Move the mask's atoms (on the installed scene) out of their objects into a new visible object of kind 'structure'
   * after the others, its origin a copy's saying the objects they left (moving.ts): no atom nor residue changes its
   * index, only their owners (keepsAtomsOf); the bonds between one moved and one left go. The rules, the selection and
   * those before it, the sets and the pick keep their very atoms; each text kept is written as rename writes it, each
   * object left becoming itself and `name`, then checked against its atoms (keptAcross: their index ranges when it no
   * longer selects them), onRename's listeners told first. With `taken`, as copy. Returns the atom count and the names
   * of the objects left. Throws, changing nothing, as copy and for moveRefusal's. Emits as copy.
   */
  move(name: string, mask: Uint8Array, made: MadeFrom, taken?: Scene): { atoms: number; from: string[] } {
    const installed = this.#installed;
    if (!installed) throw new Error("no scene is shown");
    const before = this.#list.objects, out = moveOut(this.#list, installed, name, mask, made.text, taken);
    secondaryStructure(installed); // every block's codes, computed on the whole of it before any is left shorter
    const origin = { kind: "copy" as const, made: madeSaid(made, before), left: [...out.left.keys()] };
    const part = { name, kind: "structure", scene: out.scene, origin, firstIn: out.firstIn };
    const list = this.#list.moving(out.left, part, this.#library()), scene = composeScenes(list.objects);
    this.#installKin(installed, scene, list);
    const names = before.map((o) => ({ name: o.name, becomes: out.left.has(o.id) ? [o.name, name] : [o.name] }));
    const rewrite = (text: string) => renameObjects(text, names);
    this.#rewrite(rewrite, (text, held) => keptAcross(scene, rewrite(text), held));
    this.#emitAll();
    return { atoms: out.scene.header.atoms, from: out.from };
  }

  /** Keep this list and its scene, which holds the very atoms of the one installed at their indices (keepsAtomsOf): the
   * selection, those before it and the sets, their very masks, are on it. */
  #installKin(installed: Scene, scene: Scene, list: ObjectList): void {
    this.#structure.take(scene, list.objects);
    const kin = this.#moved.get(installed) ?? {}; // a token, never a scene: none kept alive by those made after it
    this.#moved.set(installed, kin).set(scene, kin);
    const on = <T extends SessionSelection>(s: T): T => (s.scene === installed ? { ...s, scene } : s);
    [this.#list, this.#installed, this.#sets] = [list, scene, this.#sets.map(on)];
    this.#selection = this.#selection && on(this.#selection);
    this.#history = this.#history.map((s) => s && on(s));
  }

  /**
   * Put each object open where `places` says, by its id, one it says nothing of where its own scene has it: the installed
   * scene's positions of those that change, and its bounds, are written anew, in place, every index, mask and text the
   * very same; false, changing and emitting nothing, when each is there already. A lone object whose scene is the
   * installed one gets first an installed scene apart, with the very other arrays (keepsAtomsOf); back where its scene has
   * it, that one shares its positions again: a frame is then written once. Emits 'objects', and, with a scene set apart,
   * all that copy emits. What is drawn from the positions is the caller's to have follow (app/places.ts).
   */
  setPlaces(places: Places): boolean {
    const installed = this.#installed, before = this.#list.objects, list = this.#list.placing(places), { objects } = list;
    if (!installed || list === this.#list) return false;
    const { hidden } = this, own = before.some((o) => o.scene.header === installed.header), [first] = objects;
    const scene = own ? { ...installed, header: { ...installed.header } } : installed;
    if (objects.length === 1 && !first.place && !first.firstIn) scene.positions = first.scene.positions;
    else {
      if (before.some((o) => o.scene.positions === scene.positions)) scene.positions = scene.positions.slice();
      placeObjects(scene, objects, objects.flatMap((o, k) => (o === before[k] ? [] : [k])));
    }
    scene.header.bounds = placedBounds(objects);
    placedAgain(scene); // what a `within` was read to say there is read again
    if (own) this.#installKin(installed, scene, list);
    this.#list = list;
    this.#hidden = { objects, installed: scene, value: hidden }; // the same atoms hidden
    if (own) this.#emitAll();
    else this.#emit("objects");
    return true;
  }

  /**
   * Close the object of that name (throws when there is none): the texts kept no longer name it (onRename's listeners
   * told first), so that none means an object later given its name; the installed scene becomes the composition of the
   * others, the rules, the selection, the sets and the pick carried onto it (a set left with no atoms dropped); closing
   * the last one leaves nothing installed, ruled, selected, named or picked. The closed ones become those the objects
   * left need, this one among them while they do, with how many objects had been made (closed). Emits as copy.
   */
  remove(name: string): void {
    const list = this.#list.closing(name);
    if (list.objects.length === 0) {
      this.#list = list;
      this.#installed = null;
      this.#rules = [];
      this.#selection = null;
      this.#sets = [];
      this.#history = [];
      this.#picked = null;
      this.#emitAll();
      return;
    }
    const names = this.#list.objects.map((o) => ({ name: o.name, becomes: o.name === name ? [] : [o.name] }));
    this.#rewrite((text) => renameObjects(text, names));
    this.#recompose(list);
  }

  /**
   * Give the object of that name this scene (throws, changing nothing, when there is none), keeping its id, its kind,
   * its visibility, its origin and its place, in the list and in space: the installed scene becomes the scene given when it is
   * the only object (as install keeps it) and has no place, else the composition of the objects, in order. The selection
   * and the sets hold what keptAcrossScenes gives for their texts and atoms, and so do the rules, which become what `rules`
   * returns, given the new installed scene and that function (the very array, when no rule gets a frame): one all read
   * again is fixed at the frame shown when it uses `within`, one carried keeps the frame it has; a set left with no atoms
   * goes, a selection stays. The pick, which named an atom of the scene before, and the history of selections are cleared.
   * Its secondary structure is computed again, the others' kept. Emits 'objects', 'scene', 'pick', 'selection', 'rules'
   * and 'sets'.
   */
  replace(name: string, scene: Scene, rules: (installed: Scene, keep: KeepAtoms) => readonly Rule[]): void {
    const list = this.#list.withScene(name, scene), objects = list.objects, was = this.#installed!;
    const installed = objects.length === 1 && !objects[0].place ? scene : composeScenes(objects);
    if (installed === scene) blocksWithIds(scene, objects);
    this.#structure.forget(list.named(name)!.id); // its codes computed again, on its new scene; the others' kept
    this.#structure.take(installed, objects); // before a text (`helix`) reads them
    const across = keptAcrossScenes(was, this.#list.objects, installed, objects), frame = this.#frameShown();
    const carried = new Set<Uint8Array>(); // the masks not all read again
    const keep: KeepAtoms = (text, mask) => {
      const kept = across(text, mask);
      if (!kept.again) carried.add(kept.mask);
      return kept;
    };
    const given: readonly SessionRule[] = rules(installed, keep);
    const next = given.map((rule) => (carried.has(rule.mask) ? rule : this.#sameOwner(rule, framed(rule, frame)!)));
    const held = <T extends SessionSelection>(record: T): T => {
      const { mask, again } = keep(record.text, record.mask);
      const kept = { ...record, scene: installed, mask, ...selectionSummary(installed, mask) };
      return again ? framed(unframed(kept), frame)! : kept;
    };
    this.#selection = this.#selection && held(this.#selection);
    this.#sets = this.#sets.map(held).filter((set) => set.atoms > 0);
    [this.#list, this.#installed, this.#picked, this.#history] = [list, installed, null, []];
    this.#rules = next.some((rule, k) => rule !== given[k]) ? next : given;
    this.#emitAll({ was, keep });
  }

  /** Show or hide the object of that name (throws when there is none). Emits 'objects', even when it is the same. */
  setVisible(name: string, visible: boolean): void {
    this.#list = this.#list.showing(name, visible);
    this.#emit("objects");
  }

  /**
   * Give the object of that name the name `to` (throws, changing nothing, when there is none, when `to` is open or
   * when no object can have it). Nothing is drawn or carried: the scenes stay the very ones, the name changed in place
   * in their headers; the masks stay, and the texts of the rules, the selection and those before it, the sets and what
   * the copies were made from are written so that each selects the objects it selected (renameObjects). A closed one
   * named `to` is renamed first (ObjectList): the list so is the session's as the other modules' texts are given to the
   * listeners of onRename, the one renamed after. Emits 'objects' alone: the page shows the names and texts again.
   */
  rename(name: string, to: string): void {
    const library = this.#library(), list = this.#list.renaming(name, to, library), object = this.#list.named(name)!;
    const hidden = this.hidden;
    for (const scene of new Set([object.scene, this.#installed ?? object.scene])) renameObject(scene, name, to);
    // Once `to` is known to be a name: the objects told by their ids from here.
    const names = this.#list.objects.map((o) => ({ name: o.name, becomes: [o.id === object.id ? to : o.name] }));
    this.#list = this.#list.freeing(to, library); // a closed one named `to` renamed first, as the listeners are told
    this.#rewrite((text) => renameObjects(text, names));
    this.#list = list;
    this.#hidden = { objects: list.objects, installed: this.#installed, value: hidden }; // the same atoms hidden
    this.#emit("objects");
  }

  /** Give the listeners of onRename this rewrite, then write the session's own texts kept with their atoms with `kept`
   * (the rewrite, but at a move): the rules, the selection and those before it, the sets (a record changed, a copy). */
  #rewrite(rewrite: (text: string) => string, kept: (text: string, held: Held) => string = rewrite): void {
    for (const { listener } of [...this.#renames]) listener(rewrite, kept);
    const said = <T extends { readonly text: string; readonly mask: Uint8Array }>(record: T): T => {
      const text = kept(record.text, record);
      return text === record.text ? record : { ...record, text };
    };
    if (this.#rules.some((r) => said(r) !== r)) this.#rules = this.#rules.map((r) => this.#sameOwner(r, said(r)));
    this.#selection = this.#selection && said(this.#selection);
    this.#history = this.#history.map((s) => s && said(s));
    this.#sets = this.#sets.map(said);
  }

  /** Call listener as an object is renamed, atoms moved or an object closed (RenameListener): what each module that
   * keeps texts of selections passes them through, before the session's own texts and objects change. Returns the
   * function that unsubscribes it. */
  onRename(listener: RenameListener): () => void {
    const entry = { listener };
    this.#renames.add(entry);
    return () => {
      this.#renames.delete(entry);
    };
  }

  /**
   * Keep this list and install the composition of its objects, carrying the rules, the selection, the sets and the pick
   * with carryBetween from the objects open before (a rule, the selection or a set left with no atoms dropped; an off
   * rule carried off). When none of the objects has trajectory frames (the trajectory closed), the rules, the selection
   * and the sets carried keep their masks and texts but lose their frames: no frame is shown, and their atoms no longer
   * move. With `copied` (a mask on the installed scene), the last object is the copy of its atoms, in order: each rule
   * takes it with the bits of the atoms copied. Each block keeps the secondary structure kept for its id (KeptStructure),
   * at whatever frame it was computed.
   */
  #recompose(list: ObjectList, copied?: Uint8Array): void {
    const before = this.#list.objects, objects = list.objects;
    const scene = composeScenes(objects);
    this.#structure.take(scene, objects);
    const carry = carryBetween(before, objects, "place");
    // With no object open a mask is on no atom, whatever its length: nothing of it is carried.
    const moved = (mask: Uint8Array): Uint8Array =>
      (before.length > 0 ? carry.mask(mask) : new Uint8Array(scene.header.atoms));
    const frames = objects.some((o) => o.scene.header.trajectory);
    const rules: SessionRule[] = [];
    for (const rule of this.#rules) {
      const mask = moved(rule.mask);
      if (copied) {
        let k = copied.length; // the copy's first atom: it follows those the mask copied is on
        for (let i = 0; i < copied.length; i++) if (copied[i]) mask[k++] = rule.mask[i];
      }
      if (!anySet(mask)) continue;
      const carried = frames ? { ...rule, mask } : { ...unframed(rule), mask };
      rules.push(this.#sameOwner(rule, carried));
    }
    // The selection and each set carried as one: none when left with no atoms.
    const carried = <T extends SessionSelection>(held: T): T[] => {
      const mask = moved(held.mask), summary = selectionSummary(scene, mask);
      return summary.atoms === 0 ? [] : [{ ...(frames ? held : unframed(held)), scene, mask, ...summary }];
    };
    const was = this.#installed, picked = this.#picked === null ? null : carry.atom(this.#picked);
    this.#selection = (this.#selection && carried(this.#selection)[0]) ?? null;
    this.#sets = this.#sets.flatMap(carried);
    [this.#list, this.#installed, this.#rules, this.#history, this.#picked] = [list, scene, rules, [], picked];
    this.#emitAll({ was, keep: (_text, mask) => ({ mask: moved(mask), again: false }) });
  }

  /** How texts kept with their atoms on that scene are kept on the one installed in its place, while the events of the
   * change are told: as an object's scene is replaced, keptAcrossScenes; as one is added, copied or closed, carried. Null
   * when the installed scene was not made from that one. For what keeps atoms apart from the session (the surface). */
  keptFrom(scene: Scene): KeepAtoms | null {
    return this.#kept?.was === scene ? this.#kept.keep : null;
  }

  /**
   * What the session holds of the scene shown: the objects, the scene installed and its secondary structure, the style,
   * the look, the modifiers, the rules, the selection and those before it, the sets and the pick. The function returned
   * puts those very values back, nothing evaluated again (an object made after has an id no scene shown since gave).
   * Emits then every event.
   */
  keep(): () => void {
    const list = this.#list, installed = this.#installed, structure = this.#structure;
    const style = this.#style, look = this.#look, modifiers = this.#modifiers, rules = this.#rules;
    const selection = this.#selection, history = this.#history, sets = this.#sets, picked = this.#picked;
    const hidden = this.#hidden, drawRules = this.#drawRules;
    return () => {
      [this.#list, this.#installed, this.#structure] = [list.after(this.#list.made), installed, structure];
      [this.#style, this.#look, this.#modifiers, this.#rules] = [style, look, modifiers, rules];
      [this.#selection, this.#history, this.#sets, this.#picked] = [selection, history, sets, picked];
      [this.#hidden, this.#drawRules] = [hidden, drawRules];
      this.#emitAll();
      this.#emit("style");
      this.#emit("look");
    };
  }

  /** Emit every event of a scene installed, `kept` being how atoms are kept from the one before (keptFrom), if they are. */
  #emitAll(kept: KeptFrom | null = null): void {
    this.#kept = kept;
    try {
      for (const event of ["objects", "scene", "pick", "selection", "rules", "sets"] as const) this.#emit(event);
    } finally {
      this.#kept = null; // nor the scene before kept alive
    }
  }

  /** Set the base style, keeping the very object given. Emits 'style'. */
  setStyle(style: Style): void {
    this.#style = style;
    this.#emit("style");
  }

  /** Set the look by name. Emits 'look'. */
  setLook(name: string): void {
    this.#look = name;
    this.#emit("look");
  }

  /** Set the modifiers as a whole, keeping the very object given (a new one for each change). Emits 'look'. */
  setModifiers(modifiers: Modifiers): void {
    this.#modifiers = modifiers;
    this.#emit("look");
  }

  /**
   * Add a rule on the atoms of the mask, with the text that selected them, after the others; with the frame they were
   * chosen at when they are fixed (the selection's, on its very text and mask; else fixedFrame's). Emits 'rules'.
   */
  addRule(setting: RuleSetting, text: string, mask: Uint8Array): void {
    const frame = this.#frameOf(text, mask);
    this.#rules = [...this.#rules, frame === null ? { ...setting, text, mask } : { ...setting, text, mask, frame }];
    this.#emit("rules");
  }

  /**
   * Remember this rule object as the one `pose add` made for the object of that id (a kept pose's own colour rule),
   * returning it: a session leaves it out while that object is open, its `pose add` line making it again. Told apart
   * by identity: a person's own rule of the same text is not one; the copies carried onto another composition are, as
   * are those a pose change keeps with the atoms they held (pose_browser.ts marks them) and those turned off,
   * on or moved (setRuleOff, moveRule); one replaced (replaceRule) is not.
   */
  markPoseRule<R extends object>(rule: R, id: number): R {
    this.#poseRules.set(rule, id);
    return rule;
  }

  /** The id of the object `pose add` made this rule object, or the one it is a copy of, for (markPoseRule), open still
   * or not; null for any other rule. */
  poseRuleOf(rule: object): number | null {
    return this.#poseRules.get(rule) ?? null;
  }

  /** The rule this one is a copy of, first (copyOf: carried, rewritten, evaluated again, turned off or on, moved); else
   * itself. */
  firstOf(rule: object): object { return this.#firsts.get(rule) ?? rule; }

  /** Remember this rule as a copy of that one (firstOf), returning it. */
  copyOf<R extends object>(rule: object, copy: R): R {
    if (copy !== rule) this.#firsts.set(copy, this.firstOf(rule));
    return copy;
  }

  /** The copy of a rule, returned: a kept pose's own when the rule is; a copy of the rule's first (firstOf). */
  #sameOwner(rule: SessionRule, copy: SessionRule): SessionRule {
    const id = this.poseRuleOf(rule);
    return id === null ? this.copyOf(rule, copy) : this.markPoseRule(this.copyOf(rule, copy), id);
  }

  /** Remove the k-th rule (from 0), in a new array (with the same rules if there is no k-th). Emits 'rules'. */
  removeRule(k: number): void {
    this.#rules = this.#rules.filter((_, j) => j !== k);
    this.#emit("rules");
  }

  /** A copy of the rule, off or on as asked; a kept pose's own rule's copy is its own too (markPoseRule). */
  #copyRule(rule: SessionRule, off: boolean): SessionRule {
    const { off: _off, ...rest } = rule;
    return this.#sameOwner(rule, off ? { ...rest, off: true } : rest);
  }

  /**
   * Turn the k-th rule (from 0) off (kept in its place, applied nowhere) or on again: a new rule object, in a new array,
   * a kept pose's own rule staying its own. Nothing changes, and nothing is emitted, when it already is so or there is
   * no k-th. Emits 'rules'.
   */
  setRuleOff(k: number, off: boolean): void {
    const rule = this.#rules[k];
    if (!rule || (rule.off === true) === off) return;
    const copy = this.#copyRule(rule, off);
    this.#rules = this.#rules.map((r, j) => (j === k ? copy : r));
    this.#emit("rules");
  }

  /**
   * Move the k-th rule (from 0) to place `to` (from 0), the others keeping their order: a new rule object, in a new
   * array, off or on as it was, a kept pose's own rule staying its own. Nothing changes, and nothing is emitted, when
   * `to` is k or either place is not in the list. Emits 'rules'.
   */
  moveRule(k: number, to: number): void {
    const rule = this.#rules[k];
    if (!rule || to === k || to < 0 || to >= this.#rules.length) return;
    const rules = this.#rules.filter((_, j) => j !== k);
    rules.splice(to, 0, this.#copyRule(rule, rule.off === true));
    this.#rules = rules;
    this.#emit("rules");
  }

  /**
   * Put a rule on the atoms of the mask, with the text that selected them, in the k-th rule's place (from 0), on, with
   * the frame its atoms were chosen at as addRule gives it, in a new array; nothing changes, and nothing is emitted,
   * when there is no k-th. The new rule is a person's own, never a kept pose's. Emits 'rules'.
   */
  replaceRule(k: number, setting: RuleSetting, text: string, mask: Uint8Array): void {
    if (k < 0 || k >= this.#rules.length) return;
    const frame = this.#frameOf(text, mask);
    const rule: SessionRule = frame === null ? { ...setting, text, mask } : { ...setting, text, mask, frame };
    this.#rules = this.#rules.map((r, j) => (j === k ? rule : r));
    this.#emit("rules");
  }

  /** Set the rules to the very array given (each mask on the installed scene): what undo and redo put back. Emits
   * 'rules'. */
  setRules(rules: readonly Rule[]): void {
    this.#rules = rules;
    this.#emit("rules");
  }

  /** Drop every rule. Emits 'rules'. */
  resetRules(): void {
    this.#rules = [];
    this.#emit("rules");
  }

  /** Keep the selection (or null) in the history, the oldest dropped past SELECTION_HISTORY. */
  #remember(selection: SessionSelection | null): void {
    this.#history = [...this.#history, selection].slice(-SELECTION_HISTORY);
  }

  /**
   * Set the selection, keeping the one it replaces (or null) in the history, unless that one is the same (the same
   * scene, text and atoms). A record without a frame whose atoms are fixed (the selection's very text and mask, fixed;
   * else as fixedFrame says) is kept with that frame, in a copy; any other is kept as given. Emits 'selection'.
   */
  setSelection(given: SessionSelection): void {
    const frame = given.frame === undefined ? this.#frameOf(given.text, given.mask) : null;
    const selection = frame === null ? given : { ...given, frame };
    const current = this.#selection;
    if (!(current && sameSelection(current, selection))) this.#remember(current);
    this.#selection = selection;
    this.#emit("selection");
  }

  /** Forget the selection, keeping it in the history when there was one. Emits 'selection'. */
  clearSelection(): void {
    if (this.#selection !== null) this.#remember(this.#selection);
    this.#selection = null;
    this.#emit("selection");
  }

  /**
   * Restore the last selection of the history (no selection, when that is null), taking it off the history, and
   * return true; return false, changing nothing and emitting nothing, when the history is empty. Emits 'selection'.
   */
  back(): boolean {
    const history = this.#history;
    if (history.length === 0) return false;
    this.#selection = history[history.length - 1];
    this.#history = history.slice(0, -1);
    this.#emit("selection");
    return true;
  }

  /** Pick atom i of the installed scene, or nothing. Emits 'pick'. */
  setPick(i: number | null): void {
    this.#picked = i;
    this.#emit("pick");
  }
}
