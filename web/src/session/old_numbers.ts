// How a session's file reads its residues' numbers. In one saved before insertion codes were read (core/select.ts), or
// written by hand, `resi 221` is 221 and 221A, as a range of that number is now: its lines are run with `resi 221-221`
// in its place, so that each takes the atoms it took. A file whose first line is LETTERS_READ, as `session save` writes
// it, says `resi 221` for the one without a letter, and is run as written (session_commands.ts). Pure.
import type { Scene } from "../core/scene.ts";
import { FIELDS } from "../core/select.ts";

/** The first line of a session whose `resi 221` is 221 alone: a comment, so that a view of before reads the file too. */
export const LETTERS_READ = "# resi N: the residue without a letter";

/** The commands whose words are a selection, or several and other words between commas. */
const SELECTING = ["show", "hide", "select", "zoom", "orient", "focus", "color", "draw", "opacity", "label", "surface",
  "clip", "interactions", "overlaps", "distance", "angle", "align", "center", "rmsd", "bond", "unbond", "superpose",
  "near", "list"];
/** Those whose selection comes after an '=': `define NAME = SEL`, `object NAME = SEL[, move]`, `rule N = LINE`. */
const NAMING = ["define", "object", "rule"];

/** The numbers that some residue with an insertion code has in the scene: 221 where there is a 221A. */
export function letteredNumbers(scene: Pick<Scene, "residueNumbers" | "insertions"> | null | undefined): Set<number> {
  const numbers = new Set<number>();
  scene?.insertions?.forEach((code, r) => {
    if (code !== 0) numbers.add(scene.residueNumbers[r]);
  });
  return numbers;
}

/** Whether a session's lines are run as they are written: the first that is not blank is LETTERS_READ. */
export function readsLetters(lines: readonly string[]): boolean {
  return lines.find((line) => line.trim() !== "")?.trim() === LETTERS_READ;
}

/**
 * The line with each number alone after `resi` that is one of `lettered` written as the range of that number, `resi 221`
 * as `resi 221-221`. All else stays letter by letter: the other numbers, ranges, values with a letter, the values of the
 * other fields, and a line of a command that takes no selection (`plate`'s text is none).
 */
export function lettersTaken(line: string, lettered: ReadonlySet<number>): string {
  const command = /\S+/.exec(line);
  if (!command || lettered.size === 0) return line;
  const name = command[0].toLowerCase(), equals = line.indexOf("=");
  if (NAMING.includes(name) ? equals < 0 : !SELECTING.includes(name)) return line;
  const from = NAMING.includes(name) ? equals + 1 : command.index + name.length;
  // A field's values go on to the next of these (core/select.ts), or to the comma that ends a selection; a side of
  // `superpose A on B`, to its `on`.
  const ends = ["and", "or", "(", ")", ",", ...(name === "superpose" ? ["on"] : [])];
  let field: string | null = null;
  return line.slice(0, from) + line.slice(from).replace(/[(),]|[^\s(),]+/g, (text) => {
    const word = text.toLowerCase();
    if (ends.includes(word)) field = null;
    else if (field === null) field = (FIELDS as readonly string[]).includes(word) ? word : null;
    else if (field === "resi" && /^-?\d+$/.test(text) && lettered.has(Number(text))) return `${text}-${text}`;
    return text;
  });
}
