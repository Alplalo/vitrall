// The commands that add, close, rename, hide, show, copy and list the objects open:
//
//   add NAME|CODE [as NEW] · close NAME · rename OLD, NEW · object NAME on|off · object NAME = SEL · objects
//
// `add CODE`, a PDB code (object_names.ts's isPdbCode), adds the listed scene of its upper case; when none is listed,
// the host asks the server to download the entry, answering 'downloading CODE from the RCSB PDB', and adds it to the scene
// the line was run on once it has come (app/downloads.ts). A code not listed is refused with `as NEW` (at NEW), and from a line that
// `session open` dispatched (unknown, as any name not listed).
//
// Object names are compared exactly (in case too). `add NAME as NEW` names NEW what it adds, so that a scene can be open
// twice. `rename OLD, NEW`, split at its last comma, gives the object OLD, of any kind, the name NEW, at once. What NEW
// may be is object_names.ts's one question, asked of NEW and of the NAME of `object NAME = SEL`. Only structures and
// trajectories can be added (one trajectory open at a time), beside structures, trajectories and a docking, not to an
// orbital, for now (joining.ts).
//
// `object NAME = SEL` (the spaces around '=' optional) copies the atoms SEL selects, at the positions shown, into a new
// object NAME after the others; the atoms copied do not change. SEL is read and evaluated as `define` does. It answers at
// once 'copying A atoms to NAME' and, once made, 'object NAME · A atoms copied from F', F the objects they came from.
// Refused: no name before '=', a name it cannot have (object_names.ts), no selection after '=', an orbital open, a
// docking or a trajectory still opening (no pose or frame shown yet), a selection of no atoms. The object keeps what it
// was made from (origin.ts's MadeFrom): SEL's text when it selects those very atoms and they do not depend on positions,
// else their index ranges (kept_text.ts); the objects open; the lines that put back the pose and the frame shown.
// `object NAME = SEL, move` (the word last, after a comma, in any case) is read and refused as the copy is, and moves
// SEL's atoms out of their object into NAME (Session.move), nothing seen changing: it answers 'moving A atoms to NAME',
// then 'object NAME · A atoms moved from F', F the objects they left joined by ', '. Atoms of two objects or more are
// refused at SEL (moving.ts's oneObjectRefusal), so that `object A` written `object A NAME` selects what it did;
// Session.move's refusals are its own, at SEL. It is queued as the copy is, and evaluated at its turn, on the scene
// installed then: its atoms, its text and what it was made from (kept as a copy's) are those of its turn, refused then
// as now.
// `objects` says of each, after its atoms, what its file has and is not shown: 'lyso (structure, 2203 atoms, 697 more at
// other locations)', 'cage (structure, 304 atoms, model 1 / 38)', between the two how many of its atoms cannot be read and
// the line of the first; then its frame or its pose, and whether it is hidden.
// They act on the view through a host. No DOM and no GPU here.
import { formatCount } from "../core/format.ts";
import type { Scene } from "../core/scene.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import type { CommandResult, Commands, LaterAnswer } from "./commands.ts";
import { addRefusal } from "./joining.ts";
import { keptText } from "./kept_text.ts";
import { oneObjectRefusal } from "./moving.ts";
import { asName, CODE_AS_REFUSAL, entryName, mayDownload, nameRefusal, PDB_CODE_ALTERNATIVE, restOf, sceneOrCode,
  type TypedName } from "./object_names.ts";
import { entryOf, type MadeFrom, type Origin } from "./origin.ts";
import { type Chosen, selectionAt } from "./selection_commands.ts";

/** What the object commands need of the view. */
export interface ObjectsHost {
  /** The scenes the server lists, plans excluded: their names and kinds. */
  readonly scenes: readonly { name: string; kind: string }[];
  /** The objects open, in order (the Session's objects). */
  readonly objects: readonly {
    readonly id: number;
    readonly name: string;
    readonly kind: string;
    readonly visible: boolean;
    readonly scene: { readonly header: Pick<Scene["header"], "atoms" | "models" | "elsewhere" | "unread"> };
    readonly origin: Origin;
  }[];
  /** Add the scene `name` as an object, named `as` when given. */
  add(name: string, as?: string): void;
  /** Ask the server to download the PDB entry `code` (upper case), then open it, or add it with `add`, in this view
   * alone (app/downloads.ts); the server's refusal reaches the status line. A host without it never downloads. */
  download?(code: string, add: boolean): void;
  /** Whether the line running was dispatched by `session open`: such a line never downloads (false when not given). */
  fromSession?(): boolean;
  /** Close the object `name`. */
  close(name: string): void;
  /** Give the object `name` the name `to`, at once. */
  rename(name: string, to: string): void;
  /** Show or hide the object `name`. */
  setVisible(name: string, visible: boolean): void;
  /** The frame shown (from 0) of the trajectory open, and its number of frames; null when none is open. */
  frame(): { shown: number; frames: number } | null;
  /** The pose shown (a file index, from 0) of the pose browser open, and its number of poses; null when none is open. */
  pose(): { shown: number; count: number } | null;
  /** The atoms a selection picks on the installed scene, and their text holding no name (selection_commands' chosen). */
  choose(selection: CommandSelection): Chosen;
  /** The lines that put back the places of the objects that have one, the pose shown and the frame shown, with its fit;
   * none without places, poses or frames. */
  context(): string[];
  /** Copy the atoms of the mask (on `scene`, the one installed), at the positions they have as this is called (those
   * `made`'s context puts back), into a new object `name`, once the work queued before is done: its atoms and the names of the objects they came from; rejects, changing nothing, if refused. */
  copy(name: string, mask: Uint8Array, made: MadeFrom, scene: Scene): Promise<{ atoms: number; from: string[] }>;
  /** The names of the objects that hold atoms of the mask (on `scene`, the one installed), in order. */
  holders(mask: Uint8Array, scene: Scene): string[];
  /** Move the atoms `pick` gives, called as its turn comes (on the scene installed then; it throws to refuse), out of
   * their object into a new object `name`, once the work queued before is done: its atoms and the names of the objects
   * they left; rejects, changing nothing, if refused. */
  move(name: string, pick: () => Moving): Promise<{ atoms: number; from: string[] }>;
}

/** What a move takes, as its turn comes: the atoms of the mask (on the scene installed) and what it is made from. */
export interface Moving {
  readonly mask: Uint8Array;
  readonly made: MadeFrom;
}

/** A host that copies nothing: on it, `object NAME = SEL` is refused. */
type HostWithoutCopies = Omit<ObjectsHost, "choose" | "context" | "copy" | "holders" | "move">;

/** 'a', 'a or b', 'a, b or c' (or with another word before the last). */
function alternatives(values: readonly string[], word = "or"): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} ${word} ${values[values.length - 1]}`;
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

/** A word read from a line, and where it starts. */
type Word = TypedName;

/** Throw a CommandError at the name unless an object, of that entry if any, can be given it now (nameRefusal). */
function mayName(host: HostWithoutCopies, { text, position }: Word, entry: string | null = null): void {
  const refusal = nameRefusal(text, { objects: host.objects, scenes: host.scenes, entry });
  if (refusal) throw new CommandError(refusal, position);
}

/** The next word of the line from `from`, or null if none is left. */
function wordAfter(line: string, from: number): Word | null {
  const word = /\S+/g;
  word.lastIndex = from;
  const found = word.exec(line);
  return found ? { text: found[0], position: found.index } : null;
}

/**
 * The single word of a line 'NAME VALUE' (check throws a CommandError if it is not one); throws a CommandError placed
 * in the line if it is missing (at the line's length, saying what the command needs) or followed by more (at the start
 * of what follows).
 */
function oneWord(line: string, name: string, needs: () => string, check: (word: Word) => void = () => {}): Word {
  const word = wordAfter(line, nameEnd(line));
  if (!word) throw new CommandError(`'${name}' needs ${needs()}`, line.length);
  check(word);
  nothingAfter(line, word.position + word.text.length, (rest) => `'${name}' takes one value, found '${rest}'`);
  return word;
}

/** The names of the objects open, in order. */
function objectNames(host: HostWithoutCopies): string[] {
  return host.objects.map((o) => o.name);
}

/** The object of the word's name among those open; a CommandError at the word when none has it. */
export function openObject<T extends { readonly name: string }>(objects: readonly T[], { text, position }: Word): T {
  const open = objects.find((o) => o.name === text);
  if (open) return open;
  const names = objects.map((o) => o.name);
  const listed = names.length ? `: ${alternatives(names)}` : "";
  throw new CommandError(`no object '${text}' is open${listed}`, position);
}

const SWITCHES = ["on", "off"] as const;

/** A line `object NAME on|off`, or `object NAME = SEL[, move]`. */
type ObjectArgs = { word: Word; on: boolean } | { word: Word; selection: CommandSelection; move: boolean };

/** The word `move` last, after a comma, in any case. */
const MOVE = /,\s*move\s*$/i;

/** Read a line `object NAME = SEL[, move]`, its first '=' at `equals`; a CommandError at what is wrong. */
function parseCopy(line: string, equals: number): ObjectArgs {
  const start = nameEnd(line), before = line.slice(start, equals), name = before.trim();
  if (!name) throw new CommandError("'object' needs a name before '='", equals);
  const position = start + (before.length - before.trimStart().length);
  const refusal = nameRefusal(name, { objects: [], scenes: [] }); // whatever is open: asked whole as the line runs
  if (refusal) throw new CommandError(refusal, position);
  const rest = line.slice(equals + 1), moving = MOVE.exec(rest);
  const after = moving ? rest.slice(0, moving.index) : rest, text = after.trim();
  if (!text) {
    throw new CommandError("'object' needs a selection after '='", moving ? equals + 1 + moving.index : line.length);
  }
  return { word: { text: name, position }, move: moving !== null,
    selection: selectionAt(text, equals + 1 + (after.length - after.trimStart().length)) };
}

/** Read a line `rename OLD, NEW`, split at its last comma; a CommandError where a name is missing. */
function parseRename(line: string): { old: Word; to: Word } {
  const start = nameEnd(line), comma = line.lastIndexOf(",");
  const old = restOf(line.slice(0, comma < start ? line.length : comma), start);
  if (!old.text) {
    throw new CommandError("'rename' needs an object name, a comma and its new name", comma < start ? line.length : comma);
  }
  const to = comma < start ? null : restOf(line, comma + 1);
  if (!to?.text) throw new CommandError(`'rename' needs a comma and a new name after '${old.text}'`, line.length);
  return { old, to };
}

/** Copy the selection's atoms into a new object of that name, or move them there: the answer now, and the one once it
 * is made (a move's failure at SEL, a copy's at 0). */
function makeCopy(host: ObjectsHost, word: Word, selection: CommandSelection, move: boolean): LaterAnswer {
  // A copy never takes a scene's name: `add` and the menu + Add go by the names open, and would take it for that scene.
  mayName(host, word);
  const name = word.text;
  const orbital = host.objects.find((o) => o.kind === "orbital");
  if (orbital) {
    throw new CommandError(`objects cannot be made beside an orbital for now; '${orbital.name}' is one`, 0);
  }
  // A docking or a trajectory whose pose browser or playback is not open yet has no pose or frame shown to write in
  // made.context: copying waits until it is shown.
  const opening = host.objects.find((o) => (o.kind === "poses" && !host.pose()) || (o.kind === "trajectory" && !host.frame()));
  if (opening) throw new CommandError(`'${opening.name}' is still opening: copy once it is shown`, 0);
  /** SEL's atoms on the scene installed now, refused when none (or, for a move, of two objects or more), and what they
   * are made from. */
  const pick = () => {
    const picked = host.choose(selection);
    if (picked.atoms === 0) throw new CommandError(`'${selection.text}' selects no atoms`, selection.position);
    const refusal = move ? oneObjectRefusal(selection.text, host.holders(picked.mask, picked.scene)) : null;
    if (refusal) throw new CommandError(refusal, selection.position);
    // A session reads the line on the same objects, but maybe on a secondary structure computed at another frame.
    const text = keptText(picked.scene, picked.text, picked.mask, { otherPositions: true });
    const made: MadeFrom = { text, before: host.objects.map(({ id, name }) => ({ id, name })), context: host.context() };
    return { ...picked, made };
  };
  const picked = pick();
  const failed = (e: unknown): CommandResult =>
    ({ ok: false, position: move ? selection.position : 0, message: e instanceof Error ? e.message : String(e) });
  if (move) {
    // Evaluated again at its turn: a move queued before it may have taken some of its atoms, or all.
    const later = host.move(name, pick).then(({ atoms, from }): CommandResult =>
      ({ ok: true, text: `object ${name} · ${formatCount(atoms)} atoms moved from ${from.join(", ")}` }), failed);
    return { text: `moving ${formatCount(picked.atoms)} atoms to ${name}`, later };
  }
  const { made } = picked;
  const later = host.copy(name, picked.mask, made, picked.scene).then(
    ({ atoms, from }): CommandResult =>
      ({ ok: true, text: `object ${name} · ${formatCount(atoms)} atoms copied from ${alternatives(from, "and")}` }),
    failed);
  return { text: `copying ${formatCount(picked.atoms)} atoms to ${name}`, later };
}

/**
 * Register add, close, rename, object and objects, acting on the view through the host; on a host without choose,
 * context and copy, `object NAME = SEL` is refused at 0.
 */
export function registerObjectCommands(commands: Commands, host: ObjectsHost | HostWithoutCopies): void {
  const sceneNames = () => alternatives(host.scenes.map((s) => s.name));

  commands.register<{ word: Word; kind: string | null; as: Word | null }>({
    name: "add",
    usage: "add NAME|CODE [as NEW]",
    summary: "Adds the scene NAME to the view as another object, named NEW when given; a PDB code no scene has is "
      + "downloaded from the RCSB PDB, then added.",
    parse: (line) => {
      const word = wordAfter(line, nameEnd(line));
      if (!word) throw new CommandError(`'add' needs a scene name: ${sceneNames()}`, line.length);
      const { text, position } = word;
      // A listed scene, or a PDB code (of a listed scene, else downloaded, but never by a session's line, nor with as).
      const names = host.scenes.map((s) => s.name), found = sceneOrCode(text, names), downloads = mayDownload(host);
      const scene = found && "scene" in found ? host.scenes.find((s) => s.name === found.scene) : undefined;
      const code = found && "code" in found && downloads ? found.code : null;
      if (!scene && code === null) {
        const listed = downloads ? [...names, PDB_CODE_ALTERNATIVE] : names;
        throw new CommandError(`unknown scene '${text}': ${alternatives(listed)}`, position);
      }
      const end = position + text.length, as = asName(line, end);
      if (!as) nothingAfter(line, end, (rest) => `'add' takes one value, found '${rest}'`);
      if (scene) return { word: { text: scene.name, position }, kind: scene.kind, as };
      if (as) throw new CommandError(CODE_AS_REFUSAL, as.position);
      return { word: { text: code ?? text, position }, kind: null, as };
    },
    run: ({ word: { text: name, position }, kind, as }) => {
      if (kind === null) {
        host.download?.(name, true);
        return `downloading ${name} from the RCSB PDB`;
      }
      if (as) mayName(host, as, name);
      const own = as?.text ?? entryName(name, host.scenes), refusal = addRefusal(host.objects, { name, kind }, own);
      if (refusal) throw new CommandError(refusal.message, refusal.at === "name" ? position : 0);
      host.add(name, as?.text);
      return as || own !== name ? `adding ${name} as ${own}` : `adding ${name}`;
    },
  });

  commands.register<Word>({
    name: "close",
    usage: "close NAME",
    summary: "Closes the object NAME.",
    parse: (line) => oneWord(line, "close", () => {
      const names = objectNames(host);
      return `an object name: ${names.length ? alternatives(names) : "none is open"}`;
    }),
    run: (word) => {
      openObject(host.objects, word);
      const name = word.text;
      if (host.objects.length === 1) {
        throw new CommandError(`'${name}' is the only object; open another scene in its place`, word.position);
      }
      host.close(name);
      return `closed ${name}`;
    },
  });

  commands.register<{ old: Word; to: Word }>({
    name: "rename",
    usage: "rename OLD, NEW",
    summary: "Gives the object OLD the name NEW; the rules, the selections and every text that says it follow.",
    parse: parseRename,
    run: ({ old, to }) => {
      mayName(host, to, entryOf(openObject(host.objects, old)));
      host.rename(old.text, to.text);
      return `rename · ${old.text} → ${to.text}`;
    },
  });

  commands.register<ObjectArgs>({
    name: "object",
    usage: "object NAME on|off · object NAME = SEL[, move]",
    summary: "Shows or hides the object NAME, or copies the atoms SEL selects into a new object NAME (with ', move', "
      + "moves them there).",
    parse: (line) => {
      const equals = line.indexOf("=", nameEnd(line));
      if (equals >= 0) return parseCopy(line, equals);
      const word = wordAfter(line, nameEnd(line));
      if (!word) throw new CommandError("'object' needs an object name and on or off", line.length);
      const value = wordAfter(line, word.position + word.text.length);
      if (!value) throw new CommandError("'object' needs on or off after the name", line.length);
      const on = SWITCHES.find((s) => s === value.text.toLowerCase());
      if (!on) throw new CommandError(`'${value.text}' is not on or off`, value.position);
      nothingAfter(line, value.position + value.text.length, (rest) => `'object' takes two values, found '${rest}'`);
      return { word, on: on === "on" };
    },
    run: (args) => {
      const { word } = args;
      if ("selection" in args) {
        if (!("copy" in host)) throw new CommandError("objects cannot be copied here", 0);
        return makeCopy(host, word, args.selection, args.move);
      }
      const { on } = args;
      openObject(host.objects, word);
      host.setVisible(word.text, on);
      return `${word.text} ${on ? "shown" : "hidden"}`;
    },
  });

  commands.register<null>({
    name: "objects",
    usage: "objects",
    summary: "Lists the objects open, with their kinds, their atoms, what their files have and is not shown, and whether "
      + "they are hidden.",
    parse: (line) => {
      nothingAfter(line, nameEnd(line), (rest) => `'objects' takes no value, found '${rest}'`);
      return null;
    },
    run: () => {
      if (!host.objects.length) return "no objects are open";
      const shown = host.frame();
      const pose = host.pose();
      return host.objects.map((o) => {
        const frame = o.kind === "trajectory" && shown ? `, frame ${shown.shown + 1} / ${shown.frames}` : "";
        const posed = o.kind === "poses" && pose ? `, pose ${pose.shown + 1} / ${pose.count}` : "";
        const hidden = o.visible ? "" : ", hidden";
        // What the file has besides, said of its entry alone: a copy's header says it of the scene it was copied from.
        const { atoms, models, elsewhere, unread } = o.scene.header, ofFile = entryOf(o) !== null;
        const more = (ofFile && elsewhere ? `, ${formatCount(elsewhere)} more at other locations` : "")
          + (ofFile && unread ? `, ${formatCount(unread[0])} not read, the first at line ${unread[1]}` : "");
        const model = ofFile && models ? `, model 1 / ${models}` : "";
        return `${o.name} (${o.kind}, ${formatCount(atoms)} atoms${more}${model}${frame}${posed}${hidden})`;
      }).join(", ");
    },
  });
}
