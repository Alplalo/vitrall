// An object put somewhere else as one rigid body, its file's coordinates untouched (core/place.ts):
//
//   place NAME                       'place · NAME · X Y Z · QX QY QZ QW', or 'place · NAME · where its file has it'
//   place NAME X Y Z QX QY QZ QW     puts it there: x' = R x + t, t = X Y Z (Å), R that of the quaternion, made a unit one
//   place NAME off                   puts it back where its file has it, exactly
//
// Each answers as the first does, the numbers as `view` writes its own (view_line.ts); the camera stays. A docking takes
// the poses kept from it along (object_list.ts's placesWith). Refused: a name no object has; a calculation, whose
// orbitals are not moved; a word that is no finite number, at it; more or fewer than seven; a quaternion of no length, at
// QX. After the numbers, ` on OTHER` says that it lies there on another object open, as `superpose` left it (laid.ts): a
// session's line; refused at OTHER when it is not open, or is NAME. One step of undo. No DOM and no GPU here.
import type { Quat, Vec3 } from "../core/math.ts";
import { type Place, placeOf } from "../core/place.ts";
import type { Commands } from "./commands.ts";
import { CommandError } from "./grammar.ts";
import { openObject } from "./object_commands.ts";
import { exact, fixed } from "./view_line.ts";

/** What `place` needs of the view. */
export interface PlaceHost {
  /** The objects open, in order. */
  readonly objects: readonly { readonly id: number; readonly name: string; readonly kind: string;
    readonly place?: Place }[];
  /** Put the object of this id there, or, with null, back where its file has it. */
  place(id: number, place: Place | null): void;
}

/** A word of the line, and where it starts. */
interface Word {
  readonly text: string;
  readonly position: number;
}

/** A line read: `to` absent, `place NAME` alone; null, `off`; `on`, the name of what it lies on there, if said. */
interface PlaceArgs {
  readonly word: Word;
  readonly to?: Place | null;
  readonly on?: Word;
}

/** A finite decimal number, signed or not. */
const NUMBER = /^[-+−]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i;
const TAKES = "'place' takes X Y Z QX QY QZ QW after the name, off, or nothing";

/** Where an object is, as `place` answers it. */
export function placeAnswer(name: string, place: Place | undefined): string {
  if (!place) return `place · ${name} · where its file has it`;
  const { translation, rotation } = place;
  return `place · ${name} · ${translation.map((v) => fixed(v, 3)).join(" ")} · ${
    rotation.map((v) => fixed(v, 5)).join(" ")}`;
}

/** The line that puts the object there, its numbers in full: read again, the very same place. `on`: the name of what it
 * lies on there, if any. */
export function placeLine(name: string, place: Place | undefined, on?: string): string {
  if (!place) return `place ${name} off`;
  return `place ${name} ${[...place.translation, ...place.rotation].map(exact).join(" ")}${on ? ` on ${on}` : ""}`;
}

/** Why a calculation is not put elsewhere. */
export function calculationRefusal(name: string): string {
  return `${name} is a calculation: its orbitals are where it was calculated`;
}

/** Read a place line; a CommandError at what is wrong. */
export function parsePlace(line: string): PlaceArgs {
  const [, word, ...rest] = Array.from(line.matchAll(/\S+/g), (m): Word => ({ text: m[0], position: m.index }));
  if (!word) throw new CommandError("'place' needs an object name", line.length);
  if (rest.length === 0) return { word };
  if (rest.length === 1 && rest[0].text.toLowerCase() === "off") return { word, to: null };
  const [says, on, extra] = rest[7]?.text.toLowerCase() === "on" ? rest.splice(7) : [];
  const numbers = rest.map(({ text, position }, k) => {
    const value = NUMBER.test(text) ? Number(text.replace("−", "-")) : NaN;
    if (!Number.isFinite(value) || k >= 7) throw new CommandError(TAKES, position);
    return value;
  });
  if (numbers.length < 7) throw new CommandError(TAKES, line.trimEnd().length);
  const to = placeOf(numbers.slice(0, 3) as Vec3, numbers.slice(3) as Quat);
  if (!to) throw new CommandError("a rotation of zero length", rest[3].position);
  if (!says) return { word, to };
  if (!on) throw new CommandError("'on' needs the name of the object it lies on", line.trimEnd().length);
  if (extra) throw new CommandError(TAKES, extra.position);
  return { word, to, on };
}

/** Register `place NAME [X Y Z QX QY QZ QW [on OTHER] | off]`. */
export function registerPlaceCommand(commands: Commands, host: PlaceHost): void {
  commands.register<PlaceArgs>({
    name: "place",
    usage: "place NAME [X Y Z QX QY QZ QW [on OTHER]|off]",
    summary: "Puts the object NAME somewhere else as one rigid body (a translation in Å and a quaternion), back where "
      + "its file has it, or says where it is.",
    parse: parsePlace,
    run: ({ word, to, on }) => {
      const { id, name, kind } = openObject(host.objects, word);
      if (kind === "orbital") throw new CommandError(calculationRefusal(name), word.position);
      const under = on && openObject(host.objects, on);
      if (on && under?.id === id) throw new CommandError(`${name} does not lie on itself`, on.position);
      if (to !== undefined) host.place(id, to && under ? { ...to, laid: { on: under.id } } : to);
      return placeAnswer(name, host.objects.find((o) => o.id === id)?.place);
    },
  });
}
