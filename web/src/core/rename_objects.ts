// A selection's text written by the names its objects have now: what a rename, a move and a close do to every text kept
// (the Session's, and each module's through Session.onRename), and an opening to a scene's saved ones. Pure.
import { matchTable, NEVER_VALUES, parse, SELECTION_WORDS, type Token } from "./select.ts";

/** An object a text's names are read among, and the names it becomes: its own still, another, several, or none (gone). */
export interface ObjectRenamed {
  readonly name: string;
  readonly becomes: readonly string[];
}

/**
 * The text with the names after each `object` written as what they become, so that it selects the objects it selected
 * before. `objects` are all the objects its names are read among, in order.
 *
 * The objects a field's values match say which names it wants. A value that is an object's name is written as what it
 * becomes; one ending in '*' stays while it matches, among all the names there are after, only names wanted, else the
 * names its objects become are written in its place; one that is no object's stays, unless an object takes that name. A
 * name wanted that nothing written matches is added. A word of the language after another name has an `object` of its own.
 * A field wanting none, whose values match something before or after, is written `none`. All else stays letter by letter;
 * a text that is not a selection is returned as it is.
 */
export function renameObjects(text: string, objects: readonly ObjectRenamed[]): string {
  const fields: { word: Token; values: readonly Token[] }[] = [];
  try {
    parse(text, (word, values) => {
      if (word.text.toLowerCase() === "object") fields.push({ word, values });
    });
  } catch {
    return text;
  }
  const before = objects.map((o) => o.name), after = [...new Set(objects.flatMap((o) => o.becomes))];
  /** The names that what these values match before becomes; and the names after that they match. */
  const wantedBy = (values: readonly string[]) => {
    const matched = matchTable(before, values);
    return objects.flatMap((o, j) => (matched[j] ? o.becomes : []));
  };
  const matchedAfter = (values: readonly string[]) => {
    const matched = matchTable(after, values);
    return after.filter((_, j) => matched[j]);
  };
  const end = (t: Token) => t.position + t.text.length;
  let out = "", from = 0;
  for (const { word, values } of fields) {
    const said = values.map((v) => v.text), wanted = new Set(wantedBy(said));
    out += text.slice(from, word.position);
    from = end(values[values.length - 1]);
    if (wanted.size === 0) {
      const matches = matchTable(before, said).includes(1) || matchedAfter(said).length > 0;
      out += matches ? "none" : text.slice(word.position, from);
      continue;
    }
    const written: string[] = [];
    let field = word.text, at = end(word);
    for (const v of values) {
      const stays = v.text.endsWith("*") ? matchedAfter([v.text]).every((name) => wanted.has(name))
        : !before.includes(v.text) && !after.includes(v.text);
      const names = stays ? [v.text] : wantedBy([v.text]).map(sayable);
      if (names.length > 0) field += text.slice(at, v.position) + names.join(" ");
      written.push(...names);
      at = end(v);
    }
    for (const name of wanted) {
      if (matchTable([name], written)[0]) continue;
      written.push(sayable(name));
      field += ` ${sayable(name)}`;
    }
    const own = (name: string, k: number) => k > 0 && SELECTION_WORDS.includes(name.toLowerCase());
    const apart = written.filter(own), together = written.filter((name, k) => !own(name, k)).join(" ");
    if (apart.length > 0) field = `(${[together, ...apart].map((names) => `${word.text} ${names}`).join(" or ")})`;
    // Only a name that sayable had to write with a '*' can match more than is wanted.
    const more = matchedAfter(written).filter((name) => !wanted.has(name));
    out += more.length > 0 ? `(${field}${more.map((name) => ` and not object ${name}`).join("")})` : field;
  }
  return out + text.slice(from);
}

/** The value that says an object's name after `object`: the name; with a '*' for an entry named by one of NEVER_VALUES. */
function sayable(name: string): string {
  return NEVER_VALUES.includes(name.toLowerCase()) ? `${name}*` : name;
}
