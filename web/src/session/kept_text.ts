// A selection's text kept with the atoms it selected: the one place that says whether it still stands for them, and where
// they are once an object has another scene. A rule, a set, the selection, a measure, the interactions followed, the
// surface, a fit and a copy each keep both. Their atoms are carried as objects are added, closed or copied, and those of a
// `within` stay as the frames play, while the text, read again, may select others.
// As a pose is shown, the rules, the sets, the selection and the surface follow one rule, keptAcrossScenes: object by
// object, read again where the text named exactly the atoms held, carried elsewhere.
// What is said of such a text is said by one function, wordsFor: the words that name exactly those atoms, the text or the
// text in the objects that hold them; where there are none, saidText says so (CHOSEN_BEFORE), and what a line reads again
// takes their index ranges (keptText). The check is made as the text is written; what is kept is rewritten only at a move
// (keptAcross: a text whose atoms depend on which object holds them becomes their index ranges). No Session and no DOM
// here.
// A text using `within`, chosen on a trajectory, keeps the frame its atoms were chosen at (framed, framedAll): the
// Session's rules, selection and sets say it so.
import { type Carry, type CarriedObject, carryBetween } from "../core/carry.ts";
import { layoutOf, ownersIn } from "../core/layout.ts";
import type { Scene } from "../core/scene.ts";
import { evaluateSelection, matchTable, parseSelection, type Selection, type SelectionContext } from "../core/select.ts";

/** What keeps the atoms a text chose, with the frame (from 1) they were chosen at when they are fixed in time. */
interface Framed {
  readonly text: string;
  readonly frame?: number;
}

/** The record with that frame, in a copy, when its text uses `within` and it has none; else the very one given (null:
 * no frame, or no record). */
export function framed<T extends Framed>(record: T | null, frame: number | null): T | null {
  if (frame === null || !record || record.frame !== undefined || !usesWithin(record.text)) return record;
  return { ...record, frame };
}

/** The record without its frame (the very one when it has none): its atoms no longer fixed in time. */
export function unframed<T extends Framed>(record: T): T {
  if (record.frame === undefined) return record;
  const { frame: _frame, ...rest } = record;
  return rest as unknown as T;
}

/** The records, each as framed gives it; the very array when none changes. */
export function framedAll<T extends Framed>(records: readonly T[], frame: number | null): readonly T[] {
  if (frame === null || !records.some((r) => r.frame === undefined && usesWithin(r.text))) return records;
  return records.map((r) => framed(r, frame)!);
}

/** The atoms of a mask as the selection language's index ranges: 'index 0-3 7 9-12' (a mask of no atom: 'none'). */
export function indexText(mask: Uint8Array): string {
  const ranges: string[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    let j = i;
    while (j + 1 < mask.length && mask[j + 1]) j++;
    ranges.push(j === i ? String(i) : `${i}-${j}`);
    i = j;
  }
  return ranges.length ? `index ${ranges.join(" ")}` : "none";
}

/** Whether a parsed selection has a term of this kind, alone or inside it. */
function has(s: Selection, kind: Selection["kind"]): boolean {
  if (s.kind === kind) return true;
  if (s.kind === "and" || s.kind === "or") return s.terms.some((term) => has(term, kind));
  return "of" in s && has(s.of, kind);
}

/** Whether a parsed selection has a `within` term, alone or inside it. */
export const hasWithin = (s: Selection): boolean => has(s, "within");

/** Whether a selection's text uses `within`, so that the atoms it chooses depend on positions (false if it does not
 * parse). */
export function usesWithin(text: string): boolean {
  try {
    return hasWithin(parseSelection(text));
  } catch {
    return false;
  }
}

/**
 * Whether the atoms a selection chooses may depend on where the atoms are: `within`; a secondary structure (helix,
 * sheet, coil: computed from positions, and cached with the scene, at the positions it had then); or a name (`selected`,
 * a set) whose atoms were chosen at some frame.
 */
export function dependsOnPositions(s: Selection): boolean {
  switch (s.kind) {
    case "within": case "helix": case "sheet": case "coil": case "selected": case "set": return true;
    case "and": case "or": return s.terms.some(dependsOnPositions);
    default: return "of" in s && dependsOnPositions(s.of);
  }
}

/** What is said after a text that names the atoms kept with it no more, alone or in the objects that hold them. */
export const CHOSEN_BEFORE = "its words name other atoms now";
const CHOSEN_NOTE = ` (${CHOSEN_BEFORE})`;

/** Where a text, read on a scene, names exactly the atoms kept with it: everywhere, in the objects that hold them alone
 * (their indices in the scene's), or not there either. */
type Naming = "everywhere" | readonly number[] | null;

/** Read the text on the scene at its positions now, once, to say where it names the mask's atoms. */
function namingOf(scene: Scene, text: string, mask: Uint8Array): Naming {
  let read: Uint8Array;
  try {
    read = evaluateSelection(parseSelection(text), scene);
  } catch {
    return null;
  }
  return namingBy(scene, read, mask);
}

/** Where a text that reads as `read` on the scene names the mask's atoms. */
function namingBy(scene: Scene, read: Uint8Array, mask: Uint8Array): Naming {
  if (sameAtoms(read, mask)) return "everywhere";
  const { atomOwners: owners, header: { objects } } = scene;
  if (!owners || !objects || read.length !== mask.length) return null;
  const holds = new Uint8Array(objects.length), others = new Uint8Array(objects.length);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) holds[owners[i]] = 1;
    if (!mask[i] !== !read[i]) others[owners[i]] = 1;
  }
  const holding = objects.flatMap((_, k) => (holds[k] ? [k] : []));
  return holding.length > 0 && holding.every((k) => !others[k]) ? holding : null;
}

/** The words for a text that names its atoms there, by the names the objects have now; null when it names them nowhere,
 * or when the language cannot say those names (an object called `OR`). */
function worded(scene: Scene, text: string, naming: Naming): string | null {
  if (naming === null) return null;
  if (naming === "everywhere") return text;
  const objects = scene.header.objects ?? [], field = `object ${naming.map((k) => objects[k]).join(" ")}`;
  try {
    const read = parseSelection(field);
    if (read.kind !== "object") return null;
    const named = matchTable(objects, read.values);
    return objects.every((_, k) => (named[k] !== 0) === naming.includes(k)) ? `(${text}) and ${field}` : null;
  } catch {
    return null;
  }
}

/**
 * The words that name exactly the mask's atoms on the scene, at its positions now: the text; else `(TEXT) and object
 * NAME...`, the objects that hold them; else null (as for a text that is not read any more).
 */
export function wordsFor(scene: Scene, text: string, mask: Uint8Array): string | null {
  return worded(scene, text, namingOf(scene, text, mask));
}

/** What a mask's text was last read to say, on which scene, and, when it uses `within`, how many times objects had been
 * put elsewhere in it (null: whatever their places, it says the same). */
interface Read {
  readonly scene: Scene;
  readonly text: string;
  readonly naming: Naming;
  readonly placed: number | null;
}
const READ = new WeakMap<Uint8Array, Read>();

/** How many times objects were put elsewhere in a scene, its positions written in place. */
const PLACED = new WeakMap<Scene, number>();
const timesPlaced = (scene: Scene): number => PLACED.get(scene) ?? 0;

/** Say that objects were put elsewhere in this very scene (Session.setPlaces): wordsOnce reads each `within` again. */
export function placedAgain(scene: Scene): void {
  PLACED.set(scene, timesPlaced(scene) + 1);
}

/** Keep what the mask's text was just read to say on the scene. */
function remember(scene: Scene, text: string, mask: Uint8Array, naming: Naming): Read {
  const read = { scene, text, naming, placed: usesWithin(text) ? timesPlaced(scene) : null };
  READ.set(mask, read);
  return read;
}

/** wordsFor, the text read once for each mask and scene however often it is asked (by the names the objects have as it is
 * asked), and one using `within` once more as objects are put elsewhere: what the panel shows again at every change. */
export function wordsOnce(scene: Scene, text: string, mask: Uint8Array): string | null {
  const read = READ.get(mask);
  const holds = read && read.scene === scene && read.text === text
    && (read.placed === null || read.placed === timesPlaced(scene));
  return worded(scene, text, (holds ? read : remember(scene, text, mask, namingOf(scene, text, mask))).naming);
}

/** What is said of a text kept with its atoms on the scene: the words that name them (`words`: wordsFor, or wordsOnce);
 * else the text, and that it names other atoms now. Of one fixed at a frame, the text alone: its frame is said. */
export function saidText(scene: Scene, { text, mask, frame }: { readonly text: string; readonly mask: Uint8Array;
  readonly frame?: number | undefined }, words: typeof wordsFor = wordsFor): string {
  return frame !== undefined ? text : words(scene, text, mask) ?? otherwise(text);
}

/** A text said to name other atoms now. */
export const otherwise = (text: string): string => `${text}${CHOSEN_NOTE}`;

/** A text said by saidText, as it is read again: without what is said after it. */
export function unsaid(text: string): string {
  const end = text.trimEnd();
  return end.endsWith(CHOSEN_NOTE) ? end.slice(0, -CHOSEN_NOTE.length) : text;
}

/**
 * The text to write for the mask's atoms, for a line to read again: the words that name exactly them (wordsFor); else
 * their index ranges (for a text that no longer evaluates, or a mask of another size, too). With `otherPositions`, for a
 * line that may be read at other positions, or on a secondary structure computed at others (a copy's, a fit's), a text
 * whose atoms depend on positions gives the ranges as well.
 */
export function keptText(scene: Scene, text: string, mask: Uint8Array,
  { otherPositions = false }: { readonly otherPositions?: boolean } = {}): string {
  if (otherPositions) {
    try {
      if (dependsOnPositions(parseSelection(text))) return indexText(mask);
    } catch {
      return indexText(mask);
    }
  }
  return wordsFor(scene, text, mask) ?? indexText(mask);
}

/** Whether two masks are of one size and mark the same atoms (any mark but 0 is one). */
export function sameAtoms(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if ((a[i] !== 0) !== (b[i] !== 0)) return false;
  return true;
}

/** The atoms of a text on the scene shown now, and whether every object was read again (else some were carried). */
export interface KeptAtoms {
  readonly mask: Uint8Array;
  readonly again: boolean;
}

/** Where the atoms a text was kept with on one scene are on the next. */
export type KeepAtoms = (text: string, mask: Uint8Array) => KeptAtoms;

/** What `make` gives, made the first time it is asked. */
function once<T>(make: () => T): () => T {
  let made: { readonly value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

/** A text as keptAcrossScenes reads it: whether it names places, and what it takes before and after (null: not read). */
interface Reading {
  readonly places: boolean;
  readonly was: Uint8Array | null;
  readonly now: () => Uint8Array | null;
}

/**
 * How texts are kept with their atoms as an object's scene is replaced (a pose shown): `was` and `now`, the scenes
 * composed of the objects `before` and `after`. Object by object, by id: where the text, read on `was`, names exactly the
 * atoms held there, none included, it is read again on `now`, so that a pocket follows its ligand; elsewhere they are
 * carried, by identity, so that what was chosen before an object came takes nothing of it.
 * A text with an `index` term names places: its atoms are carried by place, and it is read again only in the one object
 * that holds them all, while that object starts at the same atom. One that is not read any more is carried.
 */
export function keptAcrossScenes(was: Scene, before: readonly CarriedObject[], now: Scene,
                                 after: readonly CarriedObject[]): KeepAtoms {
  const byIdentity = once((): Carry => carryBetween(before, after, "atom"));
  const byPlace = once((): Carry => carryBetween(before, after, "place"));
  const owners = once(() => ownersIn(was, before)), ownersNow = once(() => ownersIn(now, after));
  /** Per object of `after`, its place in `before` (-1: not there). */
  const from = after.map((o) => before.findIndex(({ id }) => id === o.id));
  /** Whether the k-th object of `before` is, before and after, one run of atoms from the same one on. */
  const laid = once(() => layoutOf(before).places), laidNow = once(() => layoutOf(after).places);
  const stays = (k: number): boolean => {
    const j = from.indexOf(k), start = laid()[k].atomStart;
    return j >= 0 && start >= 0 && start === laidNow()[j].atomStart;
  };
  const read = new Map<string, Reading>(); // rules on one text are many
  const reading = (text: string): Reading => {
    const known = read.get(text);
    if (known) return known;
    let made: Reading = { places: false, was: null, now: () => null };
    try {
      const parsed = parseSelection(text);
      const on = (scene: Scene): Uint8Array | null => {
        try {
          return evaluateSelection(parsed, scene);
        } catch {
          return null;
        }
      };
      made = { places: has(parsed, "index"), was: on(was), now: once(() => on(now)) };
    } catch {
      // not a selection: carried
    }
    read.set(text, made);
    return made;
  };
  return (text, mask) => {
    const { places, was: named, now: next } = reading(text);
    const carried = (held = mask): Uint8Array => (places ? byPlace() : byIdentity()).mask(held);
    if (!named) return { mask: carried(), again: false };
    /** Per object of `before`, whether it is read again. */
    let again = before.map(() => true);
    if (!sameAtoms(named, mask)) {
      if (named.length !== mask.length) return { mask: carried(), again: false };
      const of = owners();
      for (let i = 0; i < mask.length; i++) if (!mask[i] !== !named[i]) again[of[i]] = false;
    }
    if (places) {
      const of = owners(), first = mask.findIndex((v) => v !== 0), holder = first < 0 ? -1 : of[first];
      const alone = holder >= 0 && mask.every((v, i) => v === 0 || of[i] === holder) && stays(holder);
      again = again.map((exact, k) => exact && alone && k === holder);
    }
    const taken = again.includes(true) ? next() : null;
    if (!taken) return { mask: carried(), again: false };
    /** The mask, what its text names there known (wordsOnce): it was just read. */
    const known = (kept: Uint8Array): Uint8Array => {
      remember(now, text, kept, namingBy(now, taken, kept));
      return kept;
    };
    if (!again.includes(false)) return { mask: known(taken.slice()), again: true };
    const rest = mask.slice(), held = owners(); // only what is not read again is carried
    for (let i = 0; i < rest.length; i++) if (again[held[i]]) rest[i] = 0;
    const out = carried(rest), of = ownersNow(), readAgain = from.map((k) => k >= 0 && again[k]);
    for (let i = 0; i < out.length; i++) if (readAgain[of[i]]) out[i] = taken[i];
    return { mask: known(out), again: false };
  };
}

/** A text kept with its atoms: their mask, and what its names `selected` and sets stand for, when it has any (asked
 * only when the text is evaluated). */
export interface Held {
  readonly mask: Uint8Array;
  readonly context?: () => SelectionContext;
}

/**
 * A text kept across a move (Session.move: the same atoms at the same indices and positions, only their owners
 * changed), `text` written by the names after it: itself while, evaluated on `after`, it selects exactly the atoms held
 * (their mask, not another evaluation: a text that no longer selected them before the move does not pass); else their
 * index ranges, which no later frame or pose of the same atoms moves (a `byobject`, a `bymol` across the cut). A text
 * that no longer evaluates gives the ranges too; one held on another scene (a mask of another size) is `text`.
 */
export function keptAcross(after: Scene, text: string, held: Held): string {
  const { mask } = held;
  if (mask.length !== after.header.atoms) return text;
  try {
    if (sameAtoms(evaluateSelection(parseSelection(text), after, held.context?.() ?? {}), mask)) return text;
  } catch {
    // no longer read: its atoms by their indices
  }
  return indexText(mask);
}
