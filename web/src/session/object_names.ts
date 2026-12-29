// What an object may be named, and `as NEW` read from a line. Every name a person gives an object (`rename OLD, NEW`,
// `open NAME as NEW`, `add NAME as NEW`, `pose add N as NEW`, `object NAME = SEL`) is asked one question, nameRefusal's,
// by the line and again as its turn in the queue comes; what is opened or added without one has entryName's. The word after `open` and `add` is a listed scene's name, or a
// PDB code (isPdbCode): the listed scene of its upper case, else an entry to download (sceneOrCode). No DOM and no GPU
// here.
import { NEVER_VALUES } from "../core/select.ts";
import { CommandError } from "./grammar.ts";

/** A name typed in a line, and where it starts. */
export interface TypedName {
  readonly text: string;
  readonly position: number;
}

/**
 * Why an object cannot be given this name, or null when it can: it has whitespace, '(' or ')'; the selection language
 * cannot say it after `object` (NEVER_VALUES, in any case, or one holding '*', '=' or ','); an object open has it; or a
 * scene of the library has it, but for `entry`, the one the object is of (null for a pose or a copy, of none).
 */
export function nameRefusal(name: string, { objects, scenes, entry = null }: {
  readonly objects: readonly { readonly name: string }[];
  readonly scenes: readonly { readonly name: string }[];
  readonly entry?: string | null;
}): string | null {
  if (name === "" || /[\s()]/.test(name)) return `'${name}' cannot name an object: no whitespace, '(' or ')'`;
  if (NEVER_VALUES.includes(name.toLowerCase()) || /[*=,]/.test(name)) return `'${name}' cannot name an object`;
  if (objects.some((o) => o.name === name)) return `'${name}' is already open`;
  if (name !== entry && scenes.some((s) => s.name === name)) {
    return `'${name}' names a scene of the library: choose another name`;
  }
  return null;
}

/** The name an object of this entry takes when given none: the entry's own; for one called by a word that names no object
 * (NEVER_VALUES: a file OF.pdb), the first of NAME-1, NAME-2, … that no scene of the library has. */
export function entryName(entry: string, scenes: readonly { readonly name: string }[]): string {
  if (!NEVER_VALUES.includes(entry.toLowerCase())) return entry;
  let k = 1;
  while (scenes.some((s) => s.name === `${entry}-${k}`)) k++;
  return `${entry}-${k}`;
}

/** Whether the word is a PDB code: a digit then three letters or digits, case ignored (src/vitrall/pdb_download.py's
 * rule). */
export function isPdbCode(word: string): boolean {
  return /^[0-9][A-Za-z0-9]{3}$/.test(word);
}

/** The alternative an unknown scene's refusal ends with, where a code may be downloaded. */
export const PDB_CODE_ALTERNATIVE = "a PDB code to download from the RCSB PDB";
/** Why `open CODE as NEW` and `add CODE as NEW` are refused, at NEW, for a code no scene has. */
export const CODE_AS_REFUSAL = "a PDB entry opens under its code: open it, then rename it";

/**
 * What the word after `open` or `add` names: a listed scene of that name; else, the word a PDB code, the listed scene
 * of its upper case; else that code, upper case, to download; else null.
 */
export function sceneOrCode(word: string, scenes: readonly string[]): { scene: string } | { code: string } | null {
  if (scenes.includes(word)) return { scene: word };
  if (!isPdbCode(word)) return null;
  const code = word.toUpperCase();
  return scenes.includes(code) ? { scene: code } : { code };
}

/** Whether a host of `open` or `add` downloads a code no scene has now: it can, and the line running is not one that
 * `session open` dispatched (a session's lines must not run on before their scene has opened). */
export function mayDownload(host: { readonly download?: unknown; fromSession?(): boolean }): boolean {
  return host.download !== undefined && host.fromSession?.() !== true;
}

/** The text of the line from `from` on, its blanks around left out, and where it starts; the line's end for none. */
export function restOf(line: string, from: number): TypedName {
  const after = line.slice(from), text = after.trim();
  return { text, position: text ? from + after.length - after.trimStart().length : line.length };
}

/**
 * Read `as NEW` in what follows `from` in the line: NEW, the rest of the line, with its place; null when another word,
 * or nothing, follows. Throws a CommandError at the line's end when no name follows `as`.
 */
export function asName(line: string, from: number): TypedName | null {
  const { text, position } = restOf(line, from);
  if (!/^as(\s|$)/i.test(text)) return null;
  const name = restOf(line, position + 2);
  if (!name.text) throw new CommandError("'as' needs a name after it", line.length);
  return name;
}
