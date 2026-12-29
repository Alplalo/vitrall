// What a named set may be called (`define NAME = SEL`, selection_commands.ts). Pure.
import { SELECTION_WORDS, SET_NAME } from "../core/select.ts";

/** The most characters a set's name has. */
export const SET_NAME_MAX = 32;

/** The words the commands took last, the parts a rule can be on (but `cartoon`, one long since), `only` and the interactions'
 * `possible`: no set is named by one, but those of a session saved before, which opens with them (`define`). */
export const LATER_WORDS: readonly string[] = ["atoms", "surface", "only", "possible"];

/**
 * The words a command reads in place of a selection (`select back`, `clip off`, `box on`, `surface color …`,
 * `show cartoon`, `show only SEL`, `color red, atoms`, `interactions partners on`): no set is named by one, so a set's name
 * never changes what a command line means.
 */
export const COMMAND_WORDS: readonly string[] = ["back", "off", "on", "color", "cartoon", "partners",
  "distances", ...LATER_WORDS];

/** Why a word cannot name a set, or null when it can. */
export function badSetName(name: string): string | null {
  if (!/^[A-Za-z]/.test(name)) return "a name starts with a letter";
  if (!SET_NAME.test(name)) return "a name holds only letters, digits and '_'";
  if (name.length > SET_NAME_MAX) return `a name has at most ${SET_NAME_MAX} characters`;
  if (SELECTION_WORDS.includes(name.toLowerCase())) return "it is a word of the selection language";
  if (COMMAND_WORDS.includes(name.toLowerCase())) return "a command reads it in place of a selection";
  return null;
}
