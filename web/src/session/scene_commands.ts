// The commands that open scenes and move through what they hold:
//
//   open NAME|CODE [fresh] [as NEW] · frame N · step N · play · pause · pose N|next|previous ·
//   pose add N [#rrggbb] [as NEW] · orbital N|LABEL · iso V
//
// `open NAME` shows the scene NAME as it was left, when it was opened before and comes back whole (app/opening.ts), else
// from its entry; `fresh` starts it again, with nothing kept of it. NAME may be a session's scene, NAME.vitrall, once
// the session was opened: refused with `fresh` or `as`, since its session starts it again.
// `as NEW` names NEW the object opened or added (object_names.ts says what NEW may be); an opening from the entry replaces
// every object open, so it may take the name one of them has; a scene that comes back has its first object renamed, and
// refuses NEW as `rename` does. `open CODE`, a PDB code (object_names.ts's isPdbCode), opens the
// listed scene of its upper case; when none is listed, the host asks the server to download the entry, answering
// 'downloading CODE from the RCSB PDB', and opens the scene once it has come (app/downloads.ts; the server's refusal
// reaches the status line). A code not listed is refused with `as NEW` (at NEW), and from a line that
// `session open` dispatched (unknown, as any name not listed): a session's lines never wait for a download.
// Numbers count from 1, as the frame label, the pose list and the orbital menu show them; orbital also takes the
// menu's labels (HOMO, LUMO, HOMO-1, LUMO+2…; of an open shell alpha-HOMO, alpha-LUMO, beta-HOMO-1, beta-LUMO+2…), in
// any case, and iso an isovalue from ISO_MIN to ISO_MAX; while another step of an optimization than the orbitals' own,
// its last, is shown, both are held for it, and their answers end with ' · drawn at frame N, its geometry'. Each takes exactly one value (play and pause none; pose add
// its pose number, then an optional colour for its carbons: without one, that of an object added), and acts on the view
// through a host. No DOM and no GPU here; the isovalue field's reading and stepping are pure functions here too
// (isoFieldLine, stepIso).
import { CommandError } from "./grammar.ts";
import { formatCount } from "../core/format.ts";
import { type PoseOrder, poseOrder } from "../core/poses.ts";
import type { CommandResult, Commands } from "./commands.ts";
import { asName, CODE_AS_REFUSAL, entryName, mayDownload, nameRefusal, PDB_CODE_ALTERNATIVE, sceneOrCode, type TypedName }
  from "./object_names.ts";
import { entryOf, type Origin, poseHolder } from "./origin.ts";
import { dockingObject, keepRefusal, keptPoseName } from "./pose_browser.ts";

/** What the opening of a scene overtaken by a newer one rejects with: nothing of it was installed. */
export class Superseded extends Error {
  constructor(name: string) {
    super(`opening ${name} was superseded`);
  }
}

/** What the scene commands need of the view. */
export interface SceneHost {
  /** The names of the scenes the server lists, plans excluded. */
  readonly scenes: readonly string[];
  /** The keys of the scenes that sessions made, NAME.vitrall each (none when not given). */
  readonly sessions?: readonly string[];
  /** The objects of the scene `name`, in order, when opening it shows it as it was left; null when it is opened from its
   * entry (when not given, always). */
  returning?(name: string): readonly { readonly name: string; readonly origin: Origin }[] | null;
  /** Open the scene `name` as the scene menu does, its first object named `as` when given, started anew with `fresh`: its
   * errors reach the status line. */
  open(name: string, as?: string, fresh?: boolean): void;
  /** Ask the server to download the PDB entry `code` (upper case), then open it, or add it with `add`, in this view
   * alone (app/downloads.ts); the server's refusal reaches the status line. A host without it never downloads. */
  download?(code: string, add: boolean): void;
  /** Whether the line running was dispatched by `session open`: such a line never downloads (false when not given). */
  fromSession?(): boolean;
  /** The trajectory's playback (the view's Playback). */
  readonly playback: {
    /** The trajectory open, or null. */
    readonly trajectory: { readonly stream: { readonly frames: number } } | null;
    /** Show frame k (from 0), as the slider does; rejects if the seek fails. */
    seekTo(k: number): Promise<unknown>;
    /** Seek `by` frames on, as the step buttons do. */
    step(by: number): void;
    /** Start or stop playing. */
    setPlaying(on: boolean): void;
  };
  /** The pose browser (the view's Poses). */
  readonly poses: {
    /** The browser open, or null: its docking's entry, its poses' rows, and the pose last asked for (a file
     * index). */
    readonly browser: { readonly name: string; readonly list: { readonly poses: readonly { score: number | null }[] };
      readonly requested: number } | null;
    /** The order the list shows the poses in. */
    readonly order: PoseOrder;
    /** Start showing pose k (a file index), as a click on its row does. */
    start(k: number): void;
    /** Add pose k (a file index) as an object of its own, its carbons in `colour` (#rrggbb) when given, else in the
     * colour an object added gets (core/objects.ts's addedColor), named `as` when given, else NAME-N, once the work queued before is done: resolves with
     * its name and atoms; rejects, changing nothing, if refused then. */
    add(k: number, colour?: string, as?: string): Promise<{ name: string; atoms: number }>;
  };
  /** The objects open, in order (the Session's objects): the docking's, while its browser is open, and each pose
   * added. */
  readonly objects: readonly { readonly name: string; readonly kind: string; readonly origin: Origin }[];
  /** The labels of the orbital menu's entries, in its order; null without an orbital scene. */
  orbitals(): readonly string[] | null;
  /** The frame (from 1) the orbitals are of while another is shown: what is chosen is drawn once it is back. Null, or
   * not given, when they are drawn on what is shown. */
  readonly orbitalFrame?: number | null;
  /** Choose the orbital menu's entry k (from 0), and refresh as its change does. */
  chooseOrbital(k: number): void;
  /** Set the isovalue field to v, and refresh as its change does. */
  chooseIso(v: number): void;
  /** Report an error (on the status line). */
  error(e: unknown): void;
}

/** 'a', 'a or b', 'a, b or c'. */
function alternatives(values: readonly string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
}

/** The end of the line's first word (the command's name), or 0 for a blank line. */
function nameEnd(line: string): number {
  const word = /\S+/.exec(line);
  return word ? word.index + word[0].length : 0;
}

/** Throw a CommandError at the start of what follows `from` in the line, if anything does. */
function nothingAfter(line: string, from: number, message: (rest: string) => string): void {
  const after = line.slice(from);
  const rest = after.trim();
  if (rest) throw new CommandError(message(rest), from + (after.length - after.trimStart().length));
}

/** A value read from a line, and where it starts. */
interface Value<V> {
  value: V;
  position: number;
}

/**
 * The single value of a line 'NAME VALUE', as read from its text and position (read throws a CommandError if it is
 * not one); throws a CommandError placed in the line if it is missing (at the line's length, saying what the command
 * needs) or followed by more (at the start of what follows).
 */
function oneValue<V>(line: string, name: string, needs: string, read: (text: string, position: number) => V): Value<V> {
  const value = /\S+/g;
  value.lastIndex = nameEnd(line);
  const found = value.exec(line);
  if (!found) throw new CommandError(`'${name}' needs ${needs}`, line.length);
  const result = read(found[0], found.index);
  nothingAfter(line, found.index + found[0].length, (rest) => `'${name}' takes one value, found '${rest}'`);
  return { value: result, position: found.index };
}

/** A line 'NAME' alone; throws a CommandError at the start of anything after the name. */
function noValue(line: string, name: string): void {
  nothingAfter(line, nameEnd(line), (rest) => `'${name}' takes no value, found '${rest}'`);
}

/** A whole number, written in decimal digits with an optional sign; else a CommandError at its start. */
function wholeNumber(text: string, position: number): number {
  if (!/^[+-]?\d+$/.test(text)) throw new CommandError(`'${text}' is not a whole number`, position);
  return Number(text);
}

/** A positive decimal number; else a CommandError at its start. */
function positiveNumber(text: string, position: number): number {
  const v = Number(text);
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(text) || !(v > 0) || !Number.isFinite(v)) {
    throw new CommandError(`'${text}' is not a positive number`, position);
  }
  return v;
}

/** Throw a CommandError at `position` unless 1 <= n <= count: 'there is no WHAT n: 1 to count'. */
function inRange(n: number, count: number, what: string, position: number): void {
  if (n < 1 || n > count) throw new CommandError(`there is no ${what} ${n}: 1 to ${count}`, position);
}

/** The isovalues iso takes: from ISO_MIN to ISO_MAX, both included. */
export const ISO_MIN = 0.001;
export const ISO_MAX = 1;
/** The isovalue field's arrows step to multiples of ISO_STEP, never below it. */
export const ISO_STEP = 0.005;

/** An isovalue from ISO_MIN to ISO_MAX; else a CommandError at its start. */
function isovalue(text: string, position: number): number {
  const v = positiveNumber(text, position);
  if (v < ISO_MIN || v > ISO_MAX) {
    throw new CommandError(`isovalue ${text} out of range: ${ISO_MIN} to ${ISO_MAX}`, position);
  }
  return v;
}

/** The iso line the isovalue field's text stands for: trimmed, each comma read as a dot ('0,05' is 'iso 0.05'). */
export function isoFieldLine(text: string): string {
  return `iso ${text.trim().replace(/,/g, ".")}`;
}

/**
 * The isovalue the field's ArrowUp (up) or ArrowDown steps to from v: the next multiple of ISO_STEP above v (below v),
 * never below ISO_STEP. Multiples are found to 1e-9 of a step, so 0.05 is one and goes to 0.055 (0.045).
 */
export function stepIso(v: number, up: boolean): number {
  const k = Math.round((v / ISO_STEP) * 1e9) / 1e9;
  const next = up ? Math.floor(k) + 1 : Math.ceil(k) - 1;
  return Number((Math.max(next, 1) * ISO_STEP).toFixed(3));
}

/** The line that starts the scene of this key again, as when it was first opened: a session's (one of `sessions`) is
 * opened by its session. */
export function againLine(key: string, sessions: readonly string[]): string {
  return sessions.includes(key) ? `session open ${key.replace(/\.vitrall$/, "")}` : `open ${key} fresh`;
}

/** The word `fresh`, in any case, first in what follows `from` in the line: its place and its end; null for another. */
function freshWord(line: string, from: number): { position: number; end: number } | null {
  const found = /^\s+(fresh)(?=\s|$)/i.exec(line.slice(from));
  if (!found) return null;
  const end = from + found[0].length;
  return { position: end - found[1].length, end };
}

/** The label of an orbital menu entry: its text up to the first space ('HOMO-1  -0.412 Eh' is 'HOMO-1'). */
export function orbitalLabel(entry: string): string {
  return entry.trim().split(/\s+/)[0] ?? "";
}

const POSE_STEPS = ["next", "previous"] as const;
/** A pose to show (its number, or a step through the list), or one to add (`pose add N [#rrggbb] [as NEW]`). */
type PoseArg = number | (typeof POSE_STEPS)[number] | { add: number; colour?: string; as: TypedName | null };
/** A kept pose's colour, as `pose add N #rrggbb` reads it. */
const POSE_COLOUR = /^#[0-9a-f]{6}$/i;

/** Register open, frame, step, play, pause, pose, orbital and iso, acting on the view through the host. */
export function registerSceneCommands(commands: Commands, host: SceneHost): void {
  const { playback, poses } = host;

  /** The trajectory open; else a CommandError at 0. */
  const trajectory = () => {
    const t = playback.trajectory;
    if (!t) throw new CommandError("no trajectory is open", 0);
    return t;
  };

  /** The scenes listed, as nameRefusal takes them. */
  const listed = () => host.scenes.map((name) => ({ name }));

  commands.register<{ name: string; download: boolean; as: TypedName | null; fresh: boolean }>({
    name: "open",
    usage: "open NAME|CODE [fresh] [as NEW]",
    summary: "Opens the scene NAME that the server lists, in place of the one shown, as it was left when it was opened "
      + "before, or started anew with fresh; its first object is named NEW when given; a PDB code no scene has is "
      + "downloaded from the RCSB PDB, then opened.",
    parse: (line) => {
      // A session's scene, a listed one, or a PDB code (of a listed scene, else downloaded, but never by a session's
      // line, nor with as).
      const known = (text: string, position: number, as: TypedName | null) => {
        if (host.sessions?.includes(text)) return { name: text, download: false };
        const found = sceneOrCode(text, host.scenes), downloads = mayDownload(host);
        if (found && "scene" in found) return { name: found.scene, download: false };
        if (found && downloads) {
          if (as) throw new CommandError(CODE_AS_REFUSAL, as.position);
          return { name: found.code, download: true };
        }
        const listed = downloads ? [...host.scenes, PDB_CODE_ALTERNATIVE] : host.scenes;
        throw new CommandError(`unknown scene '${text}': ${alternatives(listed)}`, position);
      };
      const word = /\S+/g;
      word.lastIndex = nameEnd(line);
      const found = word.exec(line);
      const after = found ? found.index + found[0].length : 0;
      const fresh = found && freshWord(line, after);
      const as = found && asName(line, fresh?.end ?? after);
      if (found && (fresh || as)) {
        const opened = known(found[0], found.index, as);
        if (!as) nothingAfter(line, fresh!.end, (rest) => `'open' takes one value, then fresh or as NEW, found '${rest}'`);
        if (host.sessions?.includes(opened.name)) {
          throw new CommandError(`'${opened.name}' is a session's scene: \`${againLine(opened.name, host.sessions)}\` `
            + "starts it again", fresh?.position ?? as!.position);
        }
        return { ...opened, as, fresh: fresh !== null };
      }
      const read = (text: string, position: number) => known(text, position, null);
      return { ...oneValue(line, "open", alternatives(host.scenes), read).value, as: null, fresh: false };
    },
    run: ({ name, download, as, fresh }) => {
      if (download) {
        host.download?.(name, false);
        return `downloading ${name} from the RCSB PDB`;
      }
      // A scene that comes back has its first object renamed; else (a session's too, always from its entry) every object
      // open gives its place, and its name, to the scene opened.
      const back = fresh || host.fromSession?.() ? null : host.returning?.(name) ?? null;
      if (!as) {
        const own = back ? name : entryName(name, listed());
        host.open(name, undefined, fresh);
        return own === name ? `opening ${name}` : `opening ${name} as ${own}`;
      }
      const refusal = nameRefusal(as.text, { objects: back ?? [], scenes: listed(), entry: back ? entryOf(back[0]) : name });
      if (refusal) throw new CommandError(refusal, as.position);
      host.open(name, as.text, fresh);
      return `opening ${name} as ${as.text}`;
    },
  });
  commands.register<Value<number>>({
    name: "frame",
    usage: "frame N",
    summary: "Shows the trajectory's frame N.",
    parse: (line) => oneValue(line, "frame", "a frame number", wholeNumber),
    run: ({ value: n, position }) => {
      const frames = trajectory().stream.frames;
      inRange(n, frames, "frame", position);
      playback.seekTo(n - 1).catch((e) => host.error(e));
      return `frame ${n} / ${frames}`;
    },
  });
  commands.register<number>({
    name: "step",
    usage: "step N",
    summary: "Moves the trajectory N frames forward, or back for a negative N.",
    parse: (line) => oneValue(line, "step", "a number of frames", wholeNumber).value,
    run: (by) => {
      trajectory();
      playback.step(by);
      return `step ${by}`;
    },
  });
  for (const [name, on] of [["play", true], ["pause", false]] as const) {
    commands.register<null>({
      name,
      usage: name,
      summary: on ? "Plays the trajectory." : "Pauses the trajectory.",
      parse: (line) => {
        noValue(line, name);
        return null;
      },
      run: () => {
        trajectory();
        playback.setPlaying(on);
        return name;
      },
    });
  }
  commands.register<Value<PoseArg>>({
    name: "pose",
    usage: "pose N|next|previous · pose add N [#rrggbb] [as NEW]",
    summary: "Shows the pose N, or the next or previous one in the list; pose add N adds the pose N to the view as an "
      + "object of its own, named NEW when given, kept while other poses are shown, to compare them, its carbons in the "
      + "colour given, else in one no other has while there is one, else in the least used.",
    parse: (line) => {
      // `pose add N [#rrggbb] [as NEW]`: the word add (in any case), then a pose number as `pose N` reads it, then an
      // optional colour for its carbons, then an optional name, and nothing after them.
      const first = /\S+/g;
      first.lastIndex = nameEnd(line);
      const add = first.exec(line);
      if (add && add[0].toLowerCase() === "add") {
        const number = /\S+/g;
        number.lastIndex = add.index + add[0].length;
        const found = number.exec(line);
        if (!found) throw new CommandError("'pose add' needs a pose number", line.length);
        if (!/^[+-]?\d+$/.test(found[0])) throw new CommandError(`'${found[0]}' is not a pose number`, found.index);
        const extra = (rest: string) => `'pose add' takes a pose number and an optional colour #rrggbb, found '${rest}'`;
        const second = /\S+/g;
        second.lastIndex = found.index + found[0].length;
        const given = second.exec(line);
        const colour = given && POSE_COLOUR.test(given[0]) ? given : null;
        const last = colour ?? found, end = last.index + last[0].length;
        const as = asName(line, end);
        if (!as) nothingAfter(line, end, extra);
        return { value: { add: Number(found[0]), colour: colour?.[0].toLowerCase(), as }, position: found.index };
      }
      return oneValue<PoseArg>(line, "pose", "a pose number, next or previous", (text, position) => {
        const word = POSE_STEPS.find((w) => w === text.toLowerCase());
        if (word) return word;
        if (!/^[+-]?\d+$/.test(text)) throw new CommandError(`'${text}' is not a pose number, next or previous`, position);
        return Number(text);
      });
    },
    run: ({ value, position }) => {
      const b = poses.browser;
      if (!b) throw new CommandError("no poses are open", 0);
      if (typeof value === "object") {
        // Pose N added as an object of its own, once the work queued before is done: answered then, with its atoms.
        const { add: n, as } = value;
        inRange(n, b.list.poses.length, "pose", position);
        const held = poseHolder(host.objects, b.name, n - 1) !== null;
        const unnamed = as && !held ? nameRefusal(as.text, { objects: host.objects, scenes: listed() }) : null;
        if (as && unnamed) throw new CommandError(unnamed, as.position);
        const refusal = keepRefusal(host.objects, b, n - 1, as?.text);
        if (refusal) throw new CommandError(refusal, position);
        const name = as?.text ?? keptPoseName(dockingObject(host.objects), n - 1);
        const later = poses.add(n - 1, value.colour, as?.text).then(
          (kept): CommandResult => ({ ok: true, text: `pose add · ${kept.name} · ${formatCount(kept.atoms)} atoms` }),
          (e: unknown): CommandResult => ({ ok: false, position: 0, message: e instanceof Error ? e.message : String(e) }));
        return { text: `adding pose ${n} as ${name}`, later };
      }
      if (typeof value === "number") {
        inRange(value, b.list.poses.length, "pose", position);
        poses.start(value - 1);
        return `pose ${value}`;
      }
      // As the ArrowDown and ArrowUp keys do: in the list's order, from the pose last asked for, staying at the ends
      // (where the selection is the pose already asked for, and still starts).
      const order = poseOrder(b.list.poses, poses.order);
      const from = order.indexOf(b.requested);
      if (from < 0) return `pose ${b.requested + 1}`;
      const to = Math.min(Math.max(from + (value === "next" ? 1 : -1), 0), order.length - 1);
      poses.start(order[to]);
      return `pose ${order[to] + 1}`;
    },
  });

  /** The orbital menu's labels; else a CommandError at 0. */
  const orbitals = () => {
    const labels = host.orbitals();
    if (!labels) throw new CommandError("no orbital is shown", 0);
    return labels;
  };
  /** The end of an answer whose orbital is held for the frame it is of; nothing when it is drawn now. */
  const held = () => {
    const frame = host.orbitalFrame ?? null;
    return frame === null ? "" : ` · drawn at frame ${frame}, its geometry`;
  };
  // A whole number is the menu's entry N; any other word, an entry's label (in any case), looked up once the menu is
  // known: one the menu does not hold is refused at the word, naming the labels of its first and last entries. Either
  // answers 'orbital N · LABEL', the entry's label.
  commands.register<Value<number | string>>({
    name: "orbital",
    usage: "orbital N|LABEL",
    summary: "Shows the orbital numbered N in the menu, or the one with that label.",
    parse: (line) => oneValue<number | string>(line, "orbital", "an orbital number or label",
      (text) => (/^[+-]?\d+$/.test(text) ? Number(text) : text)),
    run: ({ value, position }) => {
      const labels = orbitals();
      let n: number;
      if (typeof value === "number") {
        n = value;
        inRange(n, labels.length, "orbital", position);
      } else {
        n = labels.findIndex((entry) => orbitalLabel(entry).toLowerCase() === value.toLowerCase()) + 1;
        if (n < 1) {
          const first = orbitalLabel(labels[0] ?? ""), last = orbitalLabel(labels[labels.length - 1] ?? "");
          throw new CommandError(`no orbital '${value}': ${first} to ${last}`, position);
        }
      }
      host.chooseOrbital(n - 1);
      return `orbital ${n} · ${orbitalLabel(labels[n - 1] ?? "")}${held()}`;
    },
  });
  commands.register<number>({
    name: "iso",
    usage: "iso V",
    summary: "Sets the orbital's isovalue to V.",
    parse: (line) => oneValue(line, "iso", "a positive number", isovalue).value,
    run: (v) => {
      orbitals();
      host.chooseIso(v);
      return `iso ${v}${held()}`;
    },
  });
}
